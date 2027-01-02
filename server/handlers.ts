import { spawn } from "node:child_process";
import { mkdir, watch } from "node:fs/promises";
import type { RpcInput, RpcOutput, SubscriptionInput } from "@getpaseo/plugin";
import type { PluginSubscriptionContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import {
  DECISION_ID_PATTERN,
  type DecisionEntry,
  type EntryKind,
  type MemoryEntry,
  type deleteEntryRpc,
  type getMemoryRpc,
  type openFolderRpc,
  type previewRpc,
  type stillTrueRpc,
  type undoChangeRpc,
  type updateDecisionRpc,
  type updateMemoryRpc,
  type watchMemorySubscription,
} from "../shared/memory";
import { isMemoryFileId, sortDecisions, sortMemories } from "./format";
import { PROJECT_CHANGED, groupHashOf, loadGroup, loadedGroup } from "./group-load";
import { watchWorkspaceGroup } from "./group-watch";
import { loadForSession } from "./hook";
import { memoryBudget, sessionPrompt } from "./session-prompt";
import { contentHash, oldNoteIds, staleStatusIds, unconfirmedStatusIds } from "./prompt";
import { readText } from "./read";
import { openSessions } from "./refresh";
import { cwdAllowed, hookEnabledFor } from "./rollout";
import { NoProjectError, resolveCurrentProject, resolveForRead, resolveProject, stillCurrent, workspaceDirectory, workspaceHint } from "./project";
import { findSplit } from "./split";
import { readSavePolicy, type MemorySettingsHandle } from "./settings";
import {
  MemoryRefusal,
  amendFromRow,
  loadDoc,
  markStillTrue,
  onProjectChange,
  projectFolder,
  readRecent,
  refreshRowsForEntry,
  removeEntry,
  undoChange,
  updateDecision,
  updateMemory,
  type Actor,
  type ProjectRef,
} from "./store";
import { publishRow } from "./tools";

interface HandlerContext {
  paseo: PaseoApi;
}

const USER: Actor = { agentId: null, agentTitle: null, by: "user" };

/** Turns a refusal into a plain error message for the client toast. */
async function userFacing<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof MemoryRefusal) throw new Error(error.message);
    throw error;
  }
}

/**
 * The project a change from the panel or a chat row is for, asked from Paseo now. Refused when it
 * isn't the project whose notes the user was looking at: ids like d1 exist in every project, so the
 * change would land on another entry.
 */
async function projectSeen(paseo: PaseoApi, workspaceId: string, seenKey: string | undefined): Promise<ProjectRef> {
  const project = await resolveCurrentProject(paseo, workspaceId);
  if (seenKey !== undefined && seenKey !== project.key) {
    throw new MemoryRefusal("This workspace's project changed after its notes were loaded, so nothing was changed. Open the Memory panel again to see the current notes.");
  }
  return project;
}

export async function handleGet(
  { workspaceId }: RpcInput<typeof getMemoryRpc>,
  { paseo }: HandlerContext,
  settings?: MemorySettingsHandle,
): Promise<RpcOutput<typeof getMemoryRpc>> {
  return userFacing(async () => {
    // A workspace without a project is an answer, so the panel can replace what it showed before.
    const project = await resolveForRead(paseo, workspaceId).catch((error: unknown) => {
      if (error instanceof NoProjectError) return error;
      throw error;
    });
    if (project instanceof NoProjectError) return { unavailable: project.reason };
    const doc = await loadDoc(project);
    const hookEnabled = hookEnabledFor(project.key) && cwdAllowed(await workspaceDirectory(paseo, workspaceId));
    // The group query returns the joined prompt size. Project edits never wait for shared files.
    const [split, recent, policy] = await Promise.all([
      findSplit(project, workspaceId, doc),
      readRecent(project),
      settings && hookEnabled ? readSavePolicy(settings) : "careful" as const,
    ]);
    if (!stillCurrent(workspaceId, project)) throw new Error(PROJECT_CHANGED);
    const now = new Date();
    return {
      project: { key: project.key, name: project.name, folder: projectFolder(project) },
      split,
      memories: sortMemories(doc.memories),
      decisions: sortDecisions(doc.decisions),
      recent,
      budget: memoryBudget(doc, hookEnabled ? sessionPrompt(doc, { status: "none" }, policy, now, workspaceHint(workspaceId)) : null),
      staleStatus: staleStatusIds(doc, now),
      unconfirmedStatus: unconfirmedStatusIds(doc, now),
      oldNotes: oldNoteIds(doc, now),
      hookEnabled,
    };
  });
}

/** What agents in this project see. It uses the same functions as the session hook and the read tool. */
export function makePreviewHandler(settings: MemorySettingsHandle) {
  return async (
    { workspaceId, projectKey }: RpcInput<typeof previewRpc>,
    { paseo }: HandlerContext,
  ): Promise<RpcOutput<typeof previewRpc>> => {
    const project = await resolveForRead(paseo, workspaceId);
    if (projectKey !== undefined && projectKey !== project.key) throw new Error(PROJECT_CHANGED);
    const nothing = { projectKey: project.key, projectName: project.name, loadError: null, prompt: [], entries: [], fixedBytes: 0, leftOut: [], toolsText: "" };
    if (!hookEnabledFor(project.key) || !cwdAllowed(await workspaceDirectory(paseo, workspaceId))) {
      return { ...nothing, leftOutByRollout: true, sessions: [] };
    }
    let keyNow: string | null = project.key;
    const [loaded, group, policy] = await Promise.all([
      // The hook skips a session on any error that isn't a refusal, so agents get nothing then.
      loadForSession(project).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error)))),
      loadGroup(paseo, project, undefined, (key) => void (keyNow = key)),
      readSavePolicy(settings),
    ]);
    // Paseo said meanwhile that the project has another key or is gone. Don't show the old one's notes.
    if (keyNow !== project.key) throw new Error(PROJECT_CHANGED);
    const hashes = loaded instanceof Error ? null : { project: contentHash(loaded), group: groupHashOf(group) };
    const sessions = await openSessions(paseo, project, hashes).catch((error: unknown) => {
      console.error("[project-memory] listing open sessions failed", error);
      return null;
    });
    if (!stillCurrent(workspaceId, project)) throw new Error(PROJECT_CHANGED);
    if (loaded instanceof Error && !(loaded instanceof MemoryRefusal)) {
      return { ...nothing, leftOutByRollout: false, loadError: loaded.message, sessions };
    }
    const now = new Date();
    const prompt = sessionPrompt(loaded, group, policy, now, workspaceHint(workspaceId));
    const { parts, ...sizes } = prompt;
    const refused = loaded instanceof MemoryRefusal;
    return {
      projectName: project.name,
      projectKey: project.key,
      ...(!refused && { budget: memoryBudget(loaded, prompt) }),
      leftOutByRollout: false,
      loadError: refused ? loaded.message : null,
      prompt: parts,
      ...sizes,
      toolsText: refused ? loaded.message : readText(loaded, {}, policy, now, loadedGroup(group)),
      sessions,
    };
  };
}

/** Re-appends every agent chat row about this entry, so they show the new text. */
async function refreshRows(paseo: PaseoApi, project: ProjectRef, kind: EntryKind, entry: MemoryEntry | DecisionEntry) {
  for (const refresh of await refreshRowsForEntry(project, kind, entry)) {
    if (refresh.agentId) publishRow({ paseo }, refresh.agentId, refresh.row);
  }
}

export async function handleUpdateMemory(
  { workspaceId, projectKey, id, title, description, type, body, fromChangeId }: RpcInput<typeof updateMemoryRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof updateMemoryRpc>> {
  return userFacing(async () => {
    const project = await projectSeen(paseo, workspaceId, projectKey);
    const fields = { title, description, type, body };
    if (fromChangeId) {
      const amended = await amendFromRow(project, fromChangeId, { kind: "memory", id, fields });
      if (amended?.memory) {
        if (amended.refresh?.agentId) publishRow({ paseo }, amended.refresh.agentId, amended.refresh.row);
        return { entry: amended.memory, undoSaved: amended.undoSaved };
      }
    }
    const { memory, undoSaved } = await updateMemory(project, USER, id, fields);
    if (!memory) throw new Error(`${id} disappeared while saving.`);
    await refreshRows(paseo, project, "memory", memory);
    return { entry: memory, undoSaved };
  });
}

export async function handleUpdateDecision(
  { workspaceId, projectKey, id, title, why, details, fromChangeId }: RpcInput<typeof updateDecisionRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof updateDecisionRpc>> {
  return userFacing(async () => {
    const project = await projectSeen(paseo, workspaceId, projectKey);
    const fields = { title, why, details };
    if (fromChangeId) {
      const amended = await amendFromRow(project, fromChangeId, { kind: "decision", id, fields });
      if (amended?.decision) {
        if (amended.refresh?.agentId) publishRow({ paseo }, amended.refresh.agentId, amended.refresh.row);
        return { entry: amended.decision, undoSaved: amended.undoSaved };
      }
    }
    const { decision, undoSaved } = await updateDecision(project, USER, id, fields);
    if (!decision) throw new Error(`${id} disappeared while saving.`);
    await refreshRows(paseo, project, "decision", decision);
    return { entry: decision, undoSaved };
  });
}

export async function handleDelete(
  { workspaceId, projectKey, kind, id }: RpcInput<typeof deleteEntryRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof deleteEntryRpc>> {
  return userFacing(async () => {
    const valid = kind === "decision" ? DECISION_ID_PATTERN.test(id) : isMemoryFileId(id);
    if (!valid) throw new MemoryRefusal(`"${id}" is not a ${kind} id.`);
    const project = await projectSeen(paseo, workspaceId, projectKey);
    const { undoSaved } = await removeEntry(project, USER, kind, id);
    return { deleted: true, undoSaved };
  });
}

export async function handleStillTrue(
  { workspaceId, projectKey, id }: RpcInput<typeof stillTrueRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof stillTrueRpc>> {
  return userFacing(async () => {
    const project = await projectSeen(paseo, workspaceId, projectKey);
    const { memory, undoSaved } = await markStillTrue(project, USER, id);
    if (!memory) throw new Error(`${id} disappeared while saving.`);
    return { entry: memory, undoSaved };
  });
}

export async function handleUndo(
  { workspaceId, projectKey, changeId }: RpcInput<typeof undoChangeRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof undoChangeRpc>> {
  const project = await userFacing(() => projectSeen(paseo, workspaceId, projectKey));
  const result = await undoChange(project, USER, changeId);
  if (result.row && result.agentId) publishRow({ paseo }, result.agentId, result.row);
  return { undone: result.undone, message: result.message, undoSaved: result.undoSaved };
}

/** Opens a path in the desktop's file manager. Tests replace it so nothing pops up. */
export let launch = (target: string): void => {
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [target], { detached: true, stdio: "ignore" });
  child.on("error", (error: Error) => console.error(`[project-memory] ${command} failed`, error));
  child.unref();
};

export function setLauncherForTests(next: (target: string) => void): void {
  launch = next;
}

export async function handleOpenFolder(
  { workspaceId, old }: RpcInput<typeof openFolderRpc>,
  { paseo }: HandlerContext,
): Promise<RpcOutput<typeof openFolderRpc>> {
  if (process.platform === "win32") throw new Error("Open folder is not supported on Windows daemons yet");
  const project = await resolveCurrentProject(paseo, workspaceId);
  if (old) {
    const split = await findSplit(project, workspaceId);
    if (!split) throw new Error("No older notes found.");
    launch(split.folder);
    return { path: split.folder };
  }
  const folder = projectFolder(project);
  // Create it, so there is something to open before the first save.
  await mkdir(`${folder}/memories`, { recursive: true });
  launch(folder);
  return { path: folder };
}

/** Pushes "changed" for plugin writes and for hand edits in the project's folder and in its group. */
export function handleWatch(
  { workspaceId }: SubscriptionInput<typeof watchMemorySubscription>,
  { push, signal, paseo }: PluginSubscriptionContext<{ type: "changed" }> & HandlerContext,
): void {
  const notify = () => void push({ type: "changed" }).catch(() => undefined);
  void (async () => {
    const project = await resolveProject(paseo, workspaceId);
    if (signal.aborted) return;
    // Only now: a workspace without a project gets no news about groups either.
    watchWorkspaceGroup(paseo, workspaceId, signal, notify);
    const stop = onProjectChange(project, notify);
    signal.addEventListener("abort", stop, { once: true });
    const folder = projectFolder(project);
    await mkdir(`${folder}/memories`, { recursive: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    for await (const event of watch(folder, { recursive: true, signal })) {
      const name = event.filename ?? "";
      if (!name.endsWith(".md")) continue;
      clearTimeout(timer);
      timer = setTimeout(notify, 150);
    }
  })().catch((error: unknown) => {
    // Nothing to watch for a workspace without a project.
    if (error instanceof NoProjectError) return;
    if ((error as { name?: string }).name !== "AbortError") console.error("[project-memory] watch failed", error);
  });
}
