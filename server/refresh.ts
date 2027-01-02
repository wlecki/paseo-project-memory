import { mkdir, watch } from "node:fs/promises";
import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { OpenSession, SessionState } from "../shared/memory";
import type { MemorySettingsHandle } from "./settings";
import { canRefreshPrompt, memoryProvider, providerId, type MemoryProvider } from "./providers";
import { NoProjectError, resolveProject } from "./project";
import { groupHashOf, hasGroups, loadGroup, readGroupsInTime } from "./group-load";
import { matchGroup, onGroupsChange } from "./groups";
import { contentHash } from "./prompt";
import { cwdAllowed } from "./rollout";
import { DATA_ROOT, loadDoc, onAnyChange, onGroupEntriesChange, slugFor, type ProjectRef } from "./store";

export { contentHash };

/** Wait this long after a plugin write or a turn end, so quick follow-ups settle first. */
const SETTLE_MS = 3_000;
/** Editors save often, so hand edits wait for a longer quiet period. */
const FILE_SETTLE_MS = 15_000;
/** A group change can reopen agents in many projects, so it waits until the user is done sharing. */
let groupSettleMs = 60_000;

export function setGroupSettleForTests(ms: number): void {
  groupSettleMs = ms;
}

/** At most one reload per agent in this window, so a failing open can't loop. */
const MIN_RELOAD_GAP_MS = 60_000;

/** What a session was opened with. Two hashes, so an agent's own save never touches the group's. */
export interface SessionHashes {
  project: string;
  /** See groupHashOf. */
  group: string;
}

interface Session {
  workspaceId: string;
  project: ProjectRef;
  provider: string;
  base: MemoryProvider["base"] | undefined;
  hashes: SessionHashes;
  /**
   * A provider can keep the original prompt on resume. Paseo can also run the hook again after
   * a plugin restart without reopening the session.
   */
  hashCertain: boolean;
  /** Set from the first turn end; subagents are never reloaded. */
  isChild: boolean | null;
}

/** Open sessions that got the memory block, by agent id. Rebuilt on plugin start by the open hooks. */
const sessions = new Map<string, Session>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Checks after a group change. Kept apart, so their long wait never delays a check for the project. */
const groupTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Groups whose members are being looked up after a change. More changes don't need another look. */
const groupChecks = new Set<string>();
const lastReload = new Map<string, number>();
/** Reloads run one at a time, so a change doesn't restart every agent at once. */
let queue: Promise<unknown> = Promise.resolve();
/** Reads the "Refresh open agents" setting. Off until settings are registered. */
let autoRefreshEnabled: () => Promise<boolean> = async () => false;
/** The SDK client hooks receive; the same one serves the whole plugin process. */
let api: PaseoApi | null = null;

function sameHashes(a: SessionHashes, b: SessionHashes): boolean {
  return a.project === b.project && a.group === b.group;
}

export function recordInjection(
  paseo: PaseoApi,
  agentId: string,
  workspaceId: string,
  project: ProjectRef,
  provider: string,
  projectHash: string,
  reason: PluginSessionOpenRequest["reason"] = "create",
  groupHash = "none",
  base?: MemoryProvider["base"],
): void {
  api = paseo;
  const hashes = { project: projectHash, group: groupHash };
  const previous = sessions.get(agentId);
  const hashCertain = reason === "refresh"
    ? previous?.hashCertain === true && previous.base === base &&
      providerId(previous.provider) === providerId(provider) && sameHashes(previous.hashes, hashes)
    : reason === "create" || canRefreshPrompt(base);
  sessions.set(agentId, { workspaceId, project, provider, base, hashes, hashCertain, isChild: previous?.isChild ?? null });
}

export function forgetAgent(agentId: string): void {
  sessions.delete(agentId);
  lastReload.delete(agentId);
  clearTimeout(timers.get(agentId));
  timers.delete(agentId);
  clearTimeout(groupTimers.get(agentId));
  groupTimers.delete(agentId);
}

/** Project content hash the agent was opened with, to compare before and after its own write. */
export function sessionHash(agentId: string): string | null {
  return sessions.get(agentId)?.hashes.project ?? null;
}

/**
 * After an agent changes memory itself, it already knows that change (the tool result is in
 * its context). It only counts as current if nothing else changed since its block was built.
 * Both hashes come from the write itself, so there is no await here: one agent's parallel
 * writes are applied in lock order and each one moves the session along.
 */
export function markFresh(agentId: string, hashBefore: string, hashAfter: string): void {
  const session = sessions.get(agentId);
  if (session && session.hashes.project === hashBefore) session.hashes.project = hashAfter;
}

export async function currentHash(project: ProjectRef): Promise<string> {
  return contentHash(await loadDoc(project));
}

const LIST_PAGE = 200;
const LIST_TIMEOUT_MS = 5_000;

/**
 * Agents that aren't closed. Paseo leaves out archived and background agents by default. A chat not
 * reopened since a daemon restart is listed with its last saved status, so it can be here too.
 */
async function liveAgents(paseo: PaseoApi): Promise<PaseoAgent[]> {
  const agents: PaseoAgent[] = [];
  let cursor: string | undefined;
  do {
    const { entries, pageInfo } = await paseo.agents.list({
      filter: { statuses: ["initializing", "idle", "running", "error"] },
      page: { limit: LIST_PAGE, cursor },
      timeout: LIST_TIMEOUT_MS,
    });
    agents.push(...entries.map((entry) => entry.agent));
    cursor = (pageInfo.hasMore && pageInfo.nextCursor) || undefined;
  } while (cursor);
  return agents.filter((agent) => agent.status !== "closed" && !agent.archivedAt && !agent.background && !agent.internal);
}

async function stateOf(paseo: PaseoApi, agent: PaseoAgent, hashes: SessionHashes | null): Promise<SessionState> {
  if (!cwdAllowed(agent.cwd)) return "unknown";
  const provider = await memoryProvider(paseo, agent.provider);
  if (!provider) return "tools-only";
  const session = sessions.get(agent.id);
  if (!session?.hashCertain || session.base !== provider.base || hashes === null) return "unknown";
  if (providerId(session.provider) !== providerId(agent.provider)) return "unknown";
  return sameHashes(session.hashes, hashes) ? "current" : "outdated";
}

/**
 * The project's open sessions, in any of its workspaces. `hashes` are the current ones, or
 * null when the project's memory can't load. Throws when a workspace can't be looked up. Doesn't depend on the refresh setting: opens are always recorded.
 */
export async function openSessions(
  paseo: PaseoApi,
  project: ProjectRef,
  hashes: SessionHashes | null,
): Promise<OpenSession[]> {
  const agents = await liveAgents(paseo);
  // The list's own project key isn't the one memory uses, so each workspace is looked up.
  const inProject = new Set<string>();
  await Promise.all(
    [...new Set(agents.map((agent) => agent.workspaceId))].map(async (workspaceId) => {
      if (!workspaceId) return;
      const found = await resolveProject(paseo, workspaceId).catch((error: unknown) => {
        // Agents there get no memory either. Any other failure could hide sessions, so it's thrown.
        if (error instanceof NoProjectError) return null;
        throw error;
      });
      if (found?.key === project.key) inProject.add(workspaceId);
    }),
  );
  const here = agents.filter((agent) => agent.workspaceId && inProject.has(agent.workspaceId));
  return Promise.all(here.map(async (agent) => ({
    agentId: agent.id, title: agent.title, provider: agent.provider, state: await stateOf(paseo, agent, hashes),
  })));
}

/** Daemon items that outlive sessions; a reopen doesn't touch them. */
const DAEMON_WORK = /^(heartbeat|daemon):/;

/**
 * How much work a reopen would cancel. Null means unknown (the provider reports no inventory),
 * which is treated as unsafe.
 */
async function countBackgroundWork(handle: AgentHandle): Promise<number | null> {
  try {
    const items = await handle.backgroundWork.list();
    return items.filter((item) => !DAEMON_WORK.test(item.id)).length;
  } catch (error) {
    if (error instanceof Error && /unavailable/i.test(error.message)) return null;
    throw error;
  }
}

type AgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;

/** Why the agent's own state doesn't allow a reopen right now, or null when it does. */
async function turnReason(handle: AgentHandle, provider: string): Promise<string | null> {
  const snapshot = (await handle.refresh())?.agent;
  if (!snapshot || snapshot.archivedAt) return "gone";
  if (snapshot.provider && providerId(snapshot.provider) !== providerId(provider)) return "provider changed";
  if (snapshot.status !== "idle" || snapshot.activeTurn) return "busy";
  if (snapshot.pendingPermissions.length) return "waiting for permission";
  return null;
}

/** Why this agent can't be reopened right now, or null when it's safe as far as we can tell. */
async function busyReason(handle: AgentHandle, provider: string): Promise<string | null> {
  const reason = await turnReason(handle, provider);
  if (reason) return reason;
  const background = await countBackgroundWork(handle);
  if (background === null) return "background work unknown";
  if (background > 0) return "background work running";
  // A turn can have started during that call, and a reload would interrupt it.
  return turnReason(handle, provider);
}

/**
 * A group that can't load right now isn't a change: a reopen would only take the shared notes away.
 * A session opened without them heals here once the group loads again.
 */
async function groupChanged(paseo: PaseoApi, session: Session): Promise<boolean> {
  const load = await loadGroup(paseo, session.project);
  return load.status !== "unreadable" && load.status !== "failed" && groupHashOf(load) !== session.hashes.group;
}

/** Reopens the agent's session if its block is out of date and it's safe to do so. */
async function refreshIfStale(paseo: PaseoApi, agentId: string, stopped: AbortSignal): Promise<void> {
  const session = sessions.get(agentId);
  if (stopped.aborted || !session || session.isChild !== false) return;
  if (!canRefreshPrompt(session.base)) return;
  if (!(await autoRefreshEnabled())) return;
  // Its key can be another one since it opened, and so can its group. Without groups that doesn't
  // matter, so Paseo isn't asked then.
  if (await hasGroups()) session.project = await resolveProject(paseo, session.workspaceId);
  const projectChanged = (await currentHash(session.project)) !== session.hashes.project;
  if (!projectChanged && !(await groupChanged(paseo, session))) return;
  if (stopped.aborted) return;
  const sinceLast = Date.now() - (lastReload.get(agentId) ?? 0);
  if (sinceLast < MIN_RELOAD_GAP_MS) {
    // Too soon after the last reload: try again once the gap has passed.
    schedule(paseo, agentId, stopped, MIN_RELOAD_GAP_MS - sinceLast + SETTLE_MS);
    return;
  }
  // Check a named account again only when a reload is due.
  if ((await memoryProvider(paseo, session.provider))?.base !== session.base) return;
  const handle = paseo.agents.ref(agentId);
  const reason = await busyReason(handle, session.provider);
  // It was closed or opened again meanwhile, or the plugin was unloaded. Don't wait for anything
  // between this and the reload.
  if (stopped.aborted || sessions.get(agentId) !== session) return;
  if (reason === "gone") {
    forgetAgent(agentId);
    return;
  }
  // A busy agent is picked up again when its turn ends.
  if (reason) return;
  lastReload.set(agentId, Date.now());
  // The open hook runs again and records the new block.
  await handle.reload();
  const reopened = sessions.get(agentId);
  if (reopened && reopened.base === session.base) reopened.hashCertain = true;
  console.log(`[project-memory] refreshed memory for agent ${agentId}`);
}

function schedule(paseo: PaseoApi, agentId: string, stopped: AbortSignal, delayMs = SETTLE_MS, pending = timers): void {
  if (stopped.aborted) return;
  clearTimeout(pending.get(agentId));
  pending.set(
    agentId,
    setTimeout(() => {
      pending.delete(agentId);
      queue = queue
        .then(() => refreshIfStale(paseo, agentId, stopped))
        .catch((error: unknown) => console.error(`[project-memory] refresh of agent ${agentId} failed`, error));
    }, delayMs),
  );
}

function scheduleProject(slug: string, stopped: AbortSignal, delayMs = SETTLE_MS): void {
  const paseo = api;
  if (!paseo) return;
  for (const [agentId, session] of sessions) {
    if (slugFor(session.project.key) === slug) schedule(paseo, agentId, stopped, delayMs);
  }
}

/** After a change to groups.json: any project may have joined or left a group. */
function scheduleAllForGroups(stopped: AbortSignal): void {
  const paseo = api;
  if (!paseo) return;
  for (const agentId of sessions.keys()) schedule(paseo, agentId, stopped, groupSettleMs, groupTimers);
}

/** After a change to a group's entries: checks the sessions of its projects. A failure is only logged. */
function scheduleGroup(groupId: string, stopped: AbortSignal): void {
  const paseo = api;
  if (!paseo || !sessions.size || groupChecks.has(groupId)) return;
  groupChecks.add(groupId);
  void (async () => {
    const state = await readGroupsInTime();
    for (const [agentId, { project }] of sessions) {
      const match = matchGroup(state, project);
      if (match.status === "member" && match.group.id === groupId) schedule(paseo, agentId, stopped, groupSettleMs, groupTimers);
    }
  })()
    .catch((error: unknown) => console.error(`[project-memory] refresh check for group ${groupId} failed`, error))
    .finally(() => groupChecks.delete(groupId));
}

/**
 * Optional (off by default): keeps open sessions' memory blocks current by reopening idle
 * top-level agents after a change. A reopen rebuilds the chat from provider history, which drops
 * plugin rows, and cancels work Paseo doesn't report as background work (Claude Code subagents,
 * workflows, scheduled wakeups), so the setting text warns about both.
 */
export function registerIdleRefresh(server: PluginServerContext, settings: MemorySettingsHandle): () => void {
  autoRefreshEnabled = async () => {
    const state = await settings.read();
    return state.status === "ready" ? state.values.autoRefresh : false;
  };
  const unload = new AbortController();
  const stopped = unload.signal;
  const removers: Array<() => void> = [
    server.addHook("agent.close.after", async ({ agent }) => forgetAgent(agent.id)),
    server.addHook("agent.archive.after", async ({ agent }) => forgetAgent(agent.id)),
    server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
      const session = sessions.get(agent.id);
      if (!session) return;
      session.isChild = agent.parentAgentId !== null;
      schedule(paseo, agent.id, stopped);
    }),
    onAnyChange((slug) => scheduleProject(slug, stopped)),
    onGroupEntriesChange((groupId) => scheduleGroup(groupId, stopped)),
    onGroupsChange(() => scheduleAllForGroups(stopped)),
  ];

  void (async () => {
    await mkdir(DATA_ROOT, { recursive: true });
    // Each project is a folder: <slug>/decisions.md and <slug>/memories/<id>.md. Groups have the
    // same files in groups/<group id>/, and groups.json says who is in them.
    for await (const event of watch(DATA_ROOT, { recursive: true, signal: stopped })) {
      const name = event.filename?.replace(/\\/g, "/");
      if (name === "groups.json") scheduleAllForGroups(stopped);
      if (!name?.endsWith(".md")) continue;
      const [slug, groupId] = name.split("/");
      if (slug === "groups") scheduleGroup(groupId, stopped);
      else if (slug && slug !== name) scheduleProject(slug, stopped, FILE_SETTLE_MS);
    }
  })().catch((error: unknown) => {
    if ((error as { name?: string }).name !== "AbortError") console.error("[project-memory] file watch failed", error);
  });

  return () => {
    unload.abort();
    removers.forEach((remove) => remove());
    for (const pending of [timers, groupTimers]) {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    }
    // The next registration starts from its own opens.
    sessions.clear();
    lastReload.clear();
    groupChecks.clear();
    api = null;
  };
}
