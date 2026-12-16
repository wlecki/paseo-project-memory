import type { PluginLaunchWrap, PluginServerContext } from "@getpaseo/plugin/server";
import { WORKSPACE_ID_PATTERN } from "../shared/memory";
import type { SavePolicy } from "../shared/settings";
import { resolveProject } from "./project";
import type { MemoryDoc } from "./format";
import { buildBlock, type Block } from "./prompt";
import { MemoryRefusal, loadDoc, type ProjectRef } from "./store";
import { makeReadTool, removeMemoryTool, saveToolFor } from "./tools";
import { contentHash, forgetAgent, recordInjection } from "./refresh";
import { cwdAllowed, hookEnabledFor } from "./rollout";
import { readHookSettings, type MemorySettingsHandle } from "./settings";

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

function timeout(ms: number): Promise<undefined> {
  return new Promise((resolve) => setTimeout(() => resolve(undefined), ms).unref?.());
}

/** The project's memory, or the refusal when the folder is too big to load. */
export async function loadForSession(project: ProjectRef): Promise<MemoryDoc | MemoryRefusal> {
  return loadDoc(project).catch((error: unknown) => {
    if (error instanceof MemoryRefusal) return error;
    throw error;
  });
}

/** What a new session gets in its system prompt. The panel's preview shows the same. */
export function sessionBlock(loaded: MemoryDoc | MemoryRefusal, policy: SavePolicy, now: Date): Block {
  if (!(loaded instanceof MemoryRefusal)) return buildBlock(loaded, policy, now);
  const text = `Project memory couldn't load: ${loaded.message}`;
  return { text, entries: [], fixedBytes: Buffer.byteLength(text, "utf8"), leftOut: [] };
}

/**
 * Gives interactive workspace agents the project memory block and tools, hidden (background)
 * agents included unless the backgroundAgents setting is off.
 * A throw here would fail the agent open, so any error just skips this plugin's additions.
 */
export function registerSessionHook(server: PluginServerContext, settings: MemorySettingsHandle): () => void {
  const readTool = makeReadTool(settings);
  return server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    try {
      // History opens never run a turn. Background (hidden) agents are handled below, by setting.
      if (request.purpose !== "interactive") return;
      const workspaceId = request.workspaceId;
      if (!workspaceId || !WORKSPACE_ID_PATTERN.test(workspaceId)) return;
      if (!cwdAllowed(request.cwd)) return;
      const additions = (async () => {
        const project = await resolveProject(paseo, workspaceId, LOOKUP_TIMEOUT_MS);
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
        const block = sessionBlock(doc, savePolicy, new Date()).text;
        return { project, hash: doc instanceof MemoryRefusal ? null : contentHash(doc), hookSettings, tools, block };
      })();
      const result = await Promise.race([additions, timeout(HOOK_TIMEOUT_MS)]);
      if (result === undefined) {
        forgetAgent(request.agentId);
        return;
      }
      const injection = result.block;
      // Hidden agents aren't tracked for idle refresh, so a refresh never reopens an agent you can't see.
      if (result.hash === null || request.background) forgetAgent(request.agentId);
      else {
        recordInjection(paseo, request.agentId, workspaceId, result.project, request.provider, result.hash, request.reason);
      }
      const provider = request.provider.split("/")[0];
      const disableClaude = provider === "claude" && result.hookSettings.turnOffClaudeMemory;
      const disableCodex = provider === "codex" && result.hookSettings.turnOffCodexMemory;
      return {
        ...request,
        env: disableClaude ? { ...request.env, [CLAUDE_MEMORY_ENV]: "1" } : request.env,
        ...(disableCodex ? { wrap: CODEX_MEMORY_WRAP } : {}),
        tools: [...request.tools, ...result.tools],
        appendSystemPrompt: [...(request.appendSystemPrompt ?? []), injection],
      };
    } catch (error) {
      forgetAgent(request.agentId);
      console.error("[project-memory] session hook skipped", error);
      return;
    }
  });
}
