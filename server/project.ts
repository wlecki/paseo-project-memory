import path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { UnavailableReason } from "../shared/memory";
import { isProjectKey, type ProjectRef } from "./store";

const PROJECT_LIST_TTL_MS = 30_000;

/** Shown in the panel's toasts and returned to agents, so they are written for people. */
const NO_PROJECT_TEXT: Record<UnavailableReason, string> = {
  "no-project": "This workspace has no project, so it has no project memory.",
  "workspace-missing":
    "Paseo doesn't list this workspace, so it has no project memory. It may have no project, or be archived or removed.",
  "project-missing": "Paseo reports no usable project for this workspace right now, so its memory can't be loaded.",
};

/**
 * Paseo answered, and there is no project to keep memory for. Nothing is remembered about the
 * workspace then, so a later lookup can find one. Any other error means the lookup itself failed (a
 * timeout, a lost connection) and says nothing about the project.
 */
export class NoProjectError extends Error {
  constructor(
    readonly reason: UnavailableReason,
    /** For the plugin log. */
    readonly detail: string,
    /**
     * False when Paseo gave no answer and the request is only refused because its workspace was
     * archived meanwhile. The workspace can be back by now, so this says nothing about it.
     */
    readonly confirmed = true,
  ) {
    super(NO_PROJECT_TEXT[reason]);
    this.name = "NoProjectError";
  }
}

interface WorkspaceInfo {
  projectId: string;
  /** Null when Paseo sent no name. */
  name: string | null;
  /** Null when Paseo sent none. Only a host without project keys needs it, for the path key. */
  rootPath: string | null;
  directory: string | null;
  hint?: string;
}

/** A project Paseo has now. Clones of one git remote have the same key but their own ids. */
export interface ListedProject {
  projectId: string;
  key: string;
  /** Display name. */
  name: string;
  /** Null when Paseo sent none. Such a project always has a real key. */
  rootPath: string | null;
}

/**
 * Workspaces whose project was found. A workspace doesn't move to another project while the daemon
 * runs, so entries don't expire. One is dropped when the workspace is archived (see
 * forgetWorkspace), and when Paseo stops listing its project.
 */
const workspaceCache = new Map<string, WorkspaceInfo>();
/** The calls that are finding each workspace's project right now. */
const underway = new Map<string, Set<object>>();
/** Calls that were underway when their workspace was archived. Their answer is too old to use. */
const tooOld = new WeakSet<object>();
/**
 * Calls that started before another call for the same workspace that has its answer from Paseo
 * already. What they hear about the workspace is older than that answer, so it changes nothing in
 * the cache. A call that only used what was remembered overtakes none: it heard nothing new.
 */
const overtaken = new WeakSet<object>();

/** `call` has its answer. A set keeps the order of its entries, so the ones before it started earlier. */
function overtake(calls: Set<object>, call: object): void {
  for (const other of calls) {
    if (other === call) return;
    overtaken.add(other);
  }
}
/** The last project list, for callers that don't need one from right now. */
let lastList: { at: number; request: number; projects: ListedProject[] } | null = null;
/** Number of the last project list request. */
let lastRequest = 0;
/** The request each result of listProjects came from. */
const requestOf = new WeakMap<ListedProject[], number>();

/**
 * The value when it's a string with something in it. Since Paseo 0.22 a workspace can have no
 * project, and its project fields are null then.
 */
function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** The key of a project on a host that reports no project keys. Only ever built from a real root path. */
function pathKey(rootPath: string): string {
  return `path:${rootPath}`;
}

/** A project's root path, or null when Paseo sent none that a key could be made from. */
function rootOf(value: unknown): string | null {
  const rootPath = text(value);
  return rootPath !== null && isProjectKey(pathKey(rootPath)) ? rootPath : null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Asks Paseo for the workspace's project. Throws NoProjectError when Paseo answers without one, and
 * any other error when the lookup fails.
 */
async function lookUpWorkspace(paseo: PaseoApi, workspaceId: string, timeoutMs: number): Promise<WorkspaceInfo> {
  const workspace = await withTimeout(paseo.workspaces.ref(workspaceId).refresh(), timeoutMs, "workspace lookup");
  // Paseo 0.22 also answers like this for a workspace without a project: it hides those from plugins.
  if (!workspace) throw new NoProjectError("workspace-missing", `workspace ${workspaceId} is not in Paseo's list`);
  // Paseo's client checks that a record has an id, so only a wrong one is looked for here.
  if (workspace.id !== undefined && workspace.id !== workspaceId) {
    throw new Error(`Paseo answered for workspace ${String(workspace.id)} instead of ${workspaceId}`);
  }
  const projectId = text(workspace.projectId);
  if (!projectId) throw new NoProjectError("no-project", `workspace ${workspaceId} has no project`);
  const rootPath = rootOf(workspace.projectRootPath);
  const directory = text(workspace.workspaceDirectory);
  const checkout = workspace.project?.checkout;
  // A worktree folder often names a branch. Only trust its reported source checkout.
  const worktree = workspace.workspaceKind === "worktree" || workspace.worktreeSlug ||
    workspace.gitRuntime?.isPaseoOwnedWorktree || checkout?.isPaseoOwnedWorktree;
  const source = worktree ? text(checkout?.mainRepoRoot) : directory;
  const tree = text(checkout?.worktreeRoot);
  let hint: string | undefined;
  if (workspace.workspaceKind !== "directory" && source && rootPath && directory &&
      path.isAbsolute(source) && path.isAbsolute(rootPath) && path.isAbsolute(directory) &&
      (!worktree || (tree && path.isAbsolute(tree) && path.resolve(tree) === path.resolve(directory)))) {
    const root = path.resolve(rootPath);
    if (path.resolve(directory) !== root && path.resolve(source) !== root) hint = path.basename(source);
  }
  return {
    projectId,
    name: text(workspace.projectCustomName) ?? text(workspace.projectDisplayName),
    rootPath,
    directory: directory ?? rootPath,
    hint,
  };
}

/**
 * Call it when Paseo archives a workspace. Paseo stops listing the workspace then, and without this
 * the plugin would go on answering for it from what it remembered.
 */
export function forgetWorkspace(workspaceId: string): void {
  workspaceCache.delete(workspaceId);
  for (const call of underway.get(workspaceId) ?? []) tooOld.add(call);
}

/** True when the answer to a later request came in before this list, so its keys can be old. */
export function isOutdated(projects: ListedProject[]): boolean {
  return lastList !== null && (requestOf.get(projects) ?? Infinity) < lastList.request;
}

/**
 * The projects Paseo has right now, never from a cache. This is the only place a project gets its
 * key, so memory and groups always agree on it. The key is Paseo's projectKey. A host that reports
 * no keys at all gets `path:` keys made from the root paths. Left out, since they get no memory:
 * a project without an id, one without a key on a host that has keys, one with a key that names no
 * project, and one with neither a key nor a root path. One without a name gets its folder's name,
 * or its key.
 */
export async function listProjects(paseo: PaseoApi, timeoutMs = 5_000): Promise<ListedProject[]> {
  const request = ++lastRequest;
  const { projects } = await withTimeout(paseo.projects.list(), timeoutMs, "project list");
  // Any key at all, also a bad one or one without an id, means this host reports keys.
  const keyed = projects.some(({ projectKey }) => projectKey !== undefined && projectKey !== null && projectKey !== "");
  const listed = projects.flatMap((project) => {
    const projectId = text(project.projectId);
    if (!projectId) return [];
    const rootPath = rootOf(project.projectRootPath);
    const key = keyed ? text(project.projectKey) : rootPath && pathKey(rootPath);
    if (!key || !isProjectKey(key)) return [];
    const name =
      text(project.projectCustomName) ?? text(project.projectDisplayName) ?? ((rootPath && path.basename(rootPath)) || key);
    return [{ projectId, key, name, rootPath }];
  });
  requestOf.set(listed, request);
  if (!lastList || lastList.request < request) lastList = { at: Date.now(), request, projects: listed };
  return listed;
}

/** The list itself, or the newer one when the answer to a later request has come in since. */
export function newestOf(projects: ListedProject[]): ListedProject[] {
  return lastList && isOutdated(projects) ? lastList.projects : projects;
}

/** A list asked for now. When the answer to a later request came in first, that newer list. */
export async function newestProjects(paseo: PaseoApi, timeoutMs = 5_000): Promise<ListedProject[]> {
  return newestOf(await listProjects(paseo, timeoutMs));
}

/** The last list when it's recent and has the project, or else a new one. */
async function recentProjects(paseo: PaseoApi, projectId: string, timeoutMs: number): Promise<ListedProject[]> {
  if (lastList && Date.now() - lastList.at < PROJECT_LIST_TTL_MS) {
    if (lastList.projects.some((project) => project.projectId === projectId)) return lastList.projects;
  }
  return newestProjects(paseo, timeoutMs);
}

/**
 * The workspace's project as one of the listed projects. A workspace record alone is never enough:
 * Paseo can fill in its root path from the workspace's own folder when the project is gone.
 */
function identityIn(workspaceId: string, info: WorkspaceInfo, projects: ListedProject[]): ProjectRef {
  const listed = projects.find((project) => project.projectId === info.projectId);
  if (!listed) {
    throw new NoProjectError(
      "project-missing",
      `workspace ${workspaceId}: project ${info.projectId} is not in Paseo's project list, or has no usable key there`,
    );
  }
  // A path key stands for one folder, so the workspace must not report another one.
  const fromPath = listed.rootPath !== null && listed.key === pathKey(listed.rootPath);
  if (fromPath && info.rootPath !== null && info.rootPath !== listed.rootPath) {
    throw new NoProjectError(
      "project-missing",
      `workspace ${workspaceId}: its project root ${info.rootPath} is not the listed ${listed.rootPath}`,
    );
  }
  return { key: listed.key, name: info.name ?? listed.name, projectId: info.projectId };
}

function archivedMeanwhile(workspaceId: string, confirmed = true): NoProjectError {
  const detail = `workspace ${workspaceId} was archived while its project was looked up`;
  return new NoProjectError("workspace-missing", detail, confirmed);
}

/** At most one workspace lookup, and what `projectsFor` asks. */
async function identify(
  paseo: PaseoApi,
  workspaceId: string,
  timeoutMs: number,
  projectsFor: (projectId: string) => Promise<ListedProject[]>,
): Promise<ProjectRef> {
  const remembered = workspaceCache.get(workspaceId);
  const call = {};
  const calls = underway.get(workspaceId) ?? new Set();
  underway.set(workspaceId, calls.add(call));
  try {
    const info = remembered ?? (await lookUpWorkspace(paseo, workspaceId, timeoutMs));
    const project = identityIn(workspaceId, info, await projectsFor(info.projectId));
    if (tooOld.has(call)) throw archivedMeanwhile(workspaceId);
    // Only a call that asked Paseo about the workspace has something new to remember.
    if (!remembered && !overtaken.has(call)) {
      workspaceCache.set(workspaceId, info);
      overtake(calls, call);
    }
    return project;
  } catch (error) {
    // Paseo has no project for it now. Ask about the workspace itself again next time.
    if (error instanceof NoProjectError) {
      if (remembered) {
        // Unless another call has put a newer answer there meanwhile.
        if (workspaceCache.get(workspaceId) === remembered) workspaceCache.delete(workspaceId);
      } else if (!tooOld.has(call) && !overtaken.has(call)) {
        // Not for a call from before an archive, or one that a later call overtook: that later
        // one may have found the restored workspace by now.
        workspaceCache.delete(workspaceId);
        overtake(calls, call);
      }
    }
    // Also when Paseo didn't answer: a caller that falls back to what is remembered would get the
    // restored workspace's entry for a request from before the archive.
    if (tooOld.has(call) && !(error instanceof NoProjectError)) throw archivedMeanwhile(workspaceId, false);
    throw error;
  } finally {
    calls.delete(call);
    if (!calls.size && underway.get(workspaceId) === calls) underway.delete(workspaceId);
  }
}

/**
 * Maps a workspace to its project memory identity. The key is Paseo's projectKey, which
 * stays the same when a project is re-added and is shared by every clone of a git remote.
 * Hosts that don't report one fall back to the project root path. A workspace without a listed
 * project has no identity and no folder: this throws NoProjectError for it. The project list can be
 * up to 30 seconds old, so this is for session opens and background work, which must not depend on
 * Paseo answering every time.
 */
export function resolveProject(paseo: PaseoApi, workspaceId: string, timeoutMs = 5_000): Promise<ProjectRef> {
  return identify(paseo, workspaceId, timeoutMs, (projectId) => recentProjects(paseo, projectId, timeoutMs));
}

/**
 * resolveProject with a project list asked for now, for everything that writes and for what a
 * person or an agent reads on request. It fails when Paseo doesn't answer, where resolveProject
 * could still use a list from a moment ago.
 */
export function resolveCurrentProject(paseo: PaseoApi, workspaceId: string, timeoutMs = 5_000): Promise<ProjectRef> {
  return identify(paseo, workspaceId, timeoutMs, () => newestProjects(paseo, timeoutMs));
}

/**
 * resolveCurrentProject for what is only read on request. When Paseo doesn't answer, a workspace
 * that is already known is answered from the list of a moment ago, as resolveProject would.
 */
export async function resolveForRead(paseo: PaseoApi, workspaceId: string, timeoutMs = 5_000): Promise<ProjectRef> {
  try {
    return await resolveCurrentProject(paseo, workspaceId, timeoutMs);
  } catch (error) {
    if (error instanceof NoProjectError) throw error;
    const info = workspaceCache.get(workspaceId);
    const recent = lastList && Date.now() - lastList.at < PROJECT_LIST_TTL_MS;
    if (!info || !recent) throw error;
    return identityIn(workspaceId, info, lastList!.projects);
  }
}

/**
 * resolveProject with a list the caller got from listProjects, for callers that read more from the
 * list than the project. Returns the project with the list it was found in, so both are from the
 * same answer. That list is a newer one when one came in before the workspace was looked up.
 */
export async function resolveProjectIn(
  paseo: PaseoApi,
  workspaceId: string,
  projects: ListedProject[],
  timeoutMs = 5_000,
): Promise<{ project: ProjectRef; projects: ListedProject[] }> {
  let used = projects;
  const project = await identify(paseo, workspaceId, timeoutMs, async () => (used = newestOf(projects)));
  return { project, projects: used };
}

/** Presentation only. Never use a workspace name or folder to pick a store. */
export function workspaceHint(workspaceId: string): string | undefined {
  return workspaceCache.get(workspaceId)?.hint;
}

/** Has a more recent lookup or archive invalidated a panel request that's still running? */
export function stillCurrent(workspaceId: string, project: ProjectRef): boolean {
  const info = workspaceCache.get(workspaceId);
  return !!info && info.projectId === project.projectId &&
    lastList?.projects.some((item) => item.projectId === info.projectId && item.key === project.key) === true;
}

/** The folder a new agent in this workspace starts in. Null when Paseo doesn't say. */
export async function workspaceDirectory(paseo: PaseoApi, workspaceId: string, timeoutMs = 5_000): Promise<string | null> {
  const info = workspaceCache.get(workspaceId) ?? (await lookUpWorkspace(paseo, workspaceId, timeoutMs));
  return info.directory;
}

/** Reuse the snapshots that resolveProject just loaded for the panel. */
export function projectContext(workspaceId: string) {
  return {
    rootPath: workspaceCache.get(workspaceId)?.rootPath,
    keys: lastList?.projects.map((project) => project.key) ?? [],
  };
}
