import type { PaseoApi } from "@getpaseo/client";
import type { PluginLaunchWrap, PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { INJECT_BUDGET_BYTES, WORKSPACE_ID_PATTERN } from "../shared/memory";
import type { SavePolicy } from "../shared/settings";
import { NoProjectError, listProjects, resolveProject } from "./project";
import type { MemoryDoc } from "./format";
import { buildGroupSection } from "./group-block";
import { GROUP_LOAD_MS, groupHashOf, loadGroup, readGroupsInTime, type GroupLoad } from "./group-load";
import { GROUP_LOAD_FAILED } from "./group-text";
import { updateMembers } from "./groups";
import { buildBlock, type Block } from "./prompt";
import { MemoryRefusal, loadDoc, type ProjectRef } from "./store";
import { makeReadTool, removeMemoryTool, saveToolFor } from "./tools";
import { memoryProvider, type MemoryProvider } from "./providers";
import { contentHash, forgetAgent, recordInjection } from "./refresh";
import { cwdAllowed, hookEnabledFor, hookEnabledWithoutProject } from "./rollout";
import { readHookSettings, type HookSettings, type MemorySettingsHandle } from "./settings";
import { countNewChat, countUntil } from "./usage";

/** The open waits on this hook (30 s limit), so lookups get a tighter budget. */
const LOOKUP_TIMEOUT_MS = 4_000;
/** Claude Code reads this and leaves its own auto-memory off. */
export const CLAUDE_MEMORY_ENV = "CLAUDE_CODE_DISABLE_AUTO_MEMORY";

// The feature flag stops memory jobs and retrieval. Codex 0.177.3 also needs
// generate_memories=false to exclude new threads from later memory jobs.
// Paseo wraps stdio MCP servers too, so pass other commands through unchanged.
const CODEX_MEMORY_WRAP: PluginLaunchWrap = [
  "/bin/sh",
  "-c",
  `for arg do
    if [ "$arg" = app-server ]; then
      exec "$@" --disable memories -c memories.generate_memories=false -c memories.use_memories=false
    fi
  done
  exec "$@"`,
  "project-memory",
];

/** Whole-hook budget; past it the agent opens without memory. */
const HOOK_TIMEOUT_MS = 10_000;
/** Loading the group stops this long before that, so it can't use up the project's time. */
const GROUP_MARGIN_MS = 1_000;
/** Stored group members are compared with Paseo's projects at most this often. */
const MEMBER_UPDATE_GAP_MS = 5 * 60_000;

/** The result, or undefined when it takes longer. */
function inTime<T>(task: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
    timer.unref?.();
  });
  return Promise.race([task, timeout]).finally(() => clearTimeout(timer));
}

/** The project's memory, or the refusal when the folder is too big to load. */
export async function loadForSession(project: ProjectRef): Promise<MemoryDoc | MemoryRefusal> {
  return loadDoc(project).catch((error: unknown) => {
    if (error instanceof MemoryRefusal) return error;
    throw error;
  });
}

/** The project's part of the system prompt. The same with and without a group. */
function sessionBlock(loaded: MemoryDoc | MemoryRefusal, policy: SavePolicy, now: Date): Block {
  if (!(loaded instanceof MemoryRefusal)) return buildBlock(loaded, policy, now);
  const text = `Project memory couldn't load: ${loaded.message}`;
  return fixedBlock(text);
}

function fixedBlock(text: string): Block {
  return { text, entries: [], fixedBytes: Buffer.byteLength(text, "utf8"), leftOut: [] };
}

/** The group's part, or null when there is nothing to add. `room` is what's left of the budget. */
function groupBlock(load: GroupLoad, room: number, now: Date): Block | null {
  if (load.status === "ready") {
    try {
      return buildGroupSection(load.group, load.doc, room, now);
    } catch (error) {
      console.error("[project-memory] could not build the group section", error);
    }
  } else if (load.status !== "failed") return null;
  return Buffer.byteLength(GROUP_LOAD_FAILED, "utf8") <= room ? fixedBlock(GROUP_LOAD_FAILED) : null;
}

export interface SessionPrompt extends Omit<Block, "text"> {
  /** One text for the project, and one for its group when there is something to add. */
  parts: string[];
}

/** What a new session gets in its system prompt. The panel's preview shows the same. */
export function sessionPrompt(
  loaded: MemoryDoc | MemoryRefusal,
  group: GroupLoad,
  policy: SavePolicy,
  now: Date,
): SessionPrompt {
  const { text, ...project } = sessionBlock(loaded, policy, now);
  // Paseo joins the parts with a blank line.
  const room = INJECT_BUDGET_BYTES - Buffer.byteLength(text, "utf8") - 2;
  const shared = groupBlock(group, room, now);
  if (!shared) return { parts: [text], ...project };
  return {
    parts: shared.text ? [text, shared.text] : [text],
    entries: [...project.entries, ...shared.entries],
    fixedBytes: project.fixedBytes + shared.fixedBytes,
    leftOut: [...project.leftOut, ...shared.leftOut],
  };
}

/** One line per session open for everything that keeps a project from its group's notes. */
function logGroupProblem(project: ProjectRef, load: GroupLoad): void {
  const reason =
    load.status === "unclear" ? "its key and id are in different groups" : "reason" in load ? load.reason : null;
  if (reason) console.error(`[project-memory] no shared notes for ${project.name}: ${reason}`);
}

let lastMemberUpdate = -Infinity;

/** Runs after the hook has answered. Without groups it only looks for groups.json. */
function updateMembersLater(paseo: PaseoApi, stopped: AbortSignal): void {
  setImmediate(async () => {
    try {
      if (stopped.aborted) return;
      const state = await readGroupsInTime();
      if (stopped.aborted) return;
      if (state.status !== "ready" || !state.groups.length) return;
      if (Date.now() - lastMemberUpdate < MEMBER_UPDATE_GAP_MS) return;
      lastMemberUpdate = Date.now();
      await updateMembers(await listProjects(paseo), state, stopped);
    } catch (error) {
      console.error("[project-memory] could not update group members", error);
    }
  });
}

/** The project got another key while its notes were loading. */
const MOVED = Symbol("moved");

/**
 * The request with the provider's own memory turned off where the settings say so. The same
 * request when there is nothing to turn off.
 */
function withNativeMemoryOff(
  request: PluginSessionOpenRequest,
  hookSettings: HookSettings,
  provider: MemoryProvider | undefined,
): PluginSessionOpenRequest {
  const disableClaude = provider?.base === "claude" && hookSettings.turnOffClaudeMemory;
  const disableCodex = provider?.base === "codex" && provider.launchWrap && hookSettings.turnOffCodexMemory;
  if (!disableClaude && !disableCodex) return request;
  return {
    ...request,
    env: disableClaude ? { ...request.env, [CLAUDE_MEMORY_ENV]: "1" } : request.env,
    ...(disableCodex ? { wrap: CODEX_MEMORY_WRAP } : {}),
  };
}

/**
 * For a session in a workspace without project memory: no block and no tools, but the native
 * memory switches still apply. The user turned that memory off for sessions in Paseo, and a
 * workspace without a project is one more place where an agent would use it. Undefined when
 * nothing changes.
 */
async function withoutProject(
  paseo: PaseoApi,
  request: PluginSessionOpenRequest,
  settings: MemorySettingsHandle,
): Promise<PluginSessionOpenRequest | undefined> {
  // A rollout by project key is for those projects only.
  if (!hookEnabledWithoutProject()) return undefined;
  const hookSettings = await readHookSettings(settings);
  if (request.background && !hookSettings.backgroundAgents) return undefined;
  if (!hookSettings.turnOffClaudeMemory && !hookSettings.turnOffCodexMemory) return undefined;
  const changed = withNativeMemoryOff(request, hookSettings, await memoryProvider(paseo, request.provider));
  return changed === request ? undefined : changed;
}

/** Workspaces already logged as having no project, so the log gets one line each and not one per open. */
const loggedWithoutProject = new Set<string>();

/**
 * A workspace without a project gets no block and no tools. That's expected, so it isn't logged as
 * an error. A project Paseo can't match right now is, every time: its agents miss memory they have.
 */
function logNoProject(workspaceId: string, error: NoProjectError): void {
  if (error.reason === "project-missing") {
    console.error(`[project-memory] session hook skipped: ${error.detail}`);
    return;
  }
  if (loggedWithoutProject.has(workspaceId)) return;
  // Workspaces without a project come and go, so don't keep their ids forever.
  if (loggedWithoutProject.size >= 500) loggedWithoutProject.clear();
  loggedWithoutProject.add(workspaceId);
  console.log(`[project-memory] no memory for agents here: ${error.detail}`);
}

/** Counts a chat that starts with the group's list. Hidden agents aren't chats. */
function countIfNew(request: PluginSessionOpenRequest, load: GroupLoad, prompt: SessionPrompt): void {
  if (load.status !== "ready" || request.reason !== "create" || request.background) return;
  if (!prompt.entries.some((entry) => entry.reason === "shared")) return;
  try {
    countNewChat(load.group.id);
  } catch (error) {
    console.error("[project-memory] could not count a new chat", error);
  }
}

/**
 * Gives interactive workspace agents the project memory block and tools, hidden (background)
 * agents included unless the backgroundAgents setting is off. Agents in a workspace without a
 * project get neither. For them the hook only turns off the provider's own memory, when the
 * settings say so.
 * A throw here would fail the agent open, so any error just skips this plugin's additions.
 */
export function registerSessionHook(server: PluginServerContext, settings: MemorySettingsHandle): () => void {
  const readTool = makeReadTool(settings);
  const unload = new AbortController();
  const stopped = unload.signal;
  countUntil(stopped);
  const remove = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    const started = Date.now();
    try {
      // History opens never run a turn. Background (hidden) agents are handled below, by setting.
      if (request.purpose !== "interactive") return;
      const workspaceId = request.workspaceId;
      if (!workspaceId || !WORKSPACE_ID_PATTERN.test(workspaceId)) return;
      if (!cwdAllowed(request.cwd)) return;
      const groupDeadline = started + HOOK_TIMEOUT_MS - GROUP_MARGIN_MS;
      const load = async (project: ProjectRef) => {
        if (!hookEnabledFor(project.key)) return undefined;
        const [doc, hookSettings] = await Promise.all([
          // A folder too big to load still gets the tools and a short note why it's empty.
          loadForSession(project),
          readHookSettings(settings),
        ]);
        const { savePolicy } = hookSettings;
        if (request.background && !hookSettings.backgroundAgents) return undefined;
        // The save tool's description carries the policy, so it's picked per session open.
        const tools = [readTool, saveToolFor(savePolicy), removeMemoryTool];
        // Only after the project's own files are read, so slow group files can't hold those up.
        let keyNow: string | null = project.key;
        const limitMs = Math.min(GROUP_LOAD_MS, groupDeadline - Date.now());
        const [group, provider] = await Promise.all([
          loadGroup(paseo, project, limitMs, (key) => void (keyNow = key)),
          memoryProvider(paseo, request.provider),
        ]);
        // Paseo just answered without the project, so `doc` isn't this project's any more. Asking
        // again would only cost time.
        if (keyNow === null) {
          throw new NoProjectError("project-missing", `Paseo doesn't list project ${project.projectId} any more`);
        }
        // Or with another key (the git remote changed, for one).
        if (keyNow !== project.key) return MOVED;
        logGroupProblem(project, group);
        const prompt = sessionPrompt(doc, group, savePolicy, new Date());
        return { project, hash: doc instanceof MemoryRefusal ? null : contentHash(doc), group, hookSettings, tools, prompt, provider };
      };
      const additions = (async () => {
        const first = await load(await resolveProject(paseo, workspaceId, LOOKUP_TIMEOUT_MS));
        if (first !== MOVED) return first;
        // The answer that had the new key is what resolveProject uses now, so this costs no request.
        const again = await load(await resolveProject(paseo, workspaceId, LOOKUP_TIMEOUT_MS));
        return again === MOVED ? undefined : again;
      })();
      const result = await inTime(additions, HOOK_TIMEOUT_MS);
      if (result === undefined) {
        forgetAgent(request.agentId);
        return;
      }
      // Hidden agents aren't tracked for idle refresh, so a refresh never reopens an agent you can't see.
      if (result.hash === null || request.background) forgetAgent(request.agentId);
      else if (!stopped.aborted) {
        const groupHash = groupHashOf(result.group);
        recordInjection(
          paseo, request.agentId, workspaceId, result.project, request.provider, result.hash, request.reason, groupHash, result.provider?.base,
        );
      }
      if (!stopped.aborted && result.provider) countIfNew(request, result.group, result.prompt);
      // When the group's files or Paseo hang, asking again right away would only add to it.
      if (!("hangs" in result.group)) updateMembersLater(paseo, stopped);
      return {
        ...withNativeMemoryOff(request, result.hookSettings, result.provider),
        tools: [...request.tools, ...result.tools],
        appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...result.prompt.parts],
      };
    } catch (error) {
      forgetAgent(request.agentId);
      if (!(error instanceof NoProjectError) || !error.confirmed || !request.workspaceId) {
        // The lookup itself failed, so it isn't known what this workspace is. Change nothing.
        console.error("[project-memory] session hook skipped", error);
        return;
      }
      logNoProject(request.workspaceId, error);
      // Within the time the whole hook has. Too late means the session opens as it is.
      const left = started + HOOK_TIMEOUT_MS - Date.now();
      if (left <= 0) return;
      try {
        return await inTime(withoutProject(paseo, request, settings), left);
      } catch (failure) {
        console.error("[project-memory] session hook skipped", failure);
        return;
      }
    }
  });
  return () => {
    unload.abort();
    remove();
  };
}
