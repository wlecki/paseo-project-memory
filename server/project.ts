import path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { ProjectRef } from "./store";

const PROJECT_LIST_TTL_MS = 30_000;

/** Paseo answered, and the workspace or its project is gone. Other errors mean the lookup failed. */
export class ProjectGoneError extends Error {}

interface WorkspaceInfo {
  projectId: string;
  name: string;
  rootPath: string;
  directory: string;
}

/** A project Paseo has now. Clones of one git remote have the same key but their own ids. */
export interface ListedProject {
  projectId: string;
  key: string;
  /** Display name. */
  name: string;
  rootPath: string;
}

/** A workspace never moves to another project, so this cache never expires. */
const workspaceCache = new Map<string, WorkspaceInfo>();
let projectKeys: { at: number; request: number; keys: Map<string, string>; anyKey: boolean } | null = null;
/** Number of the last project list request. */
let lastRequest = 0;
/** The request each result of listProjects came from. */
const requestOf = new WeakMap<ListedProject[], number>();

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function workspaceInfo(paseo: PaseoApi, workspaceId: string, timeoutMs: number): Promise<WorkspaceInfo> {
  const cached = workspaceCache.get(workspaceId);
  if (cached) return cached;
  const workspace = await withTimeout(paseo.workspaces.ref(workspaceId).refresh(), timeoutMs, "workspace lookup");
  if (!workspace) throw new ProjectGoneError(`Workspace ${workspaceId} not found`);
  const info = {
    projectId: workspace.projectId,
    name: workspace.projectCustomName || workspace.projectDisplayName,
    rootPath: workspace.projectRootPath,
    directory: workspace.workspaceDirectory ?? workspace.projectRootPath,
  };
  workspaceCache.set(workspaceId, info);
  return info;
}

/** Always asks Paseo, and refreshes the key cache unless a later request was answered first. */
async function fetchProjects(paseo: PaseoApi, timeoutMs: number) {
  const request = ++lastRequest;
  const { projects } = await withTimeout(paseo.projects.list(), timeoutMs, "project list");
  const keys = new Map<string, string>();
  for (const project of projects) {
    if (project.projectKey) keys.set(project.projectId, project.projectKey);
  }
  if (!projectKeys || projectKeys.request < request) {
    projectKeys = { at: Date.now(), request, keys, anyKey: keys.size > 0 };
  }
  return { request, projects };
}

/** True when the answer to a later request came in before this list, so its keys can be old. */
export function isOutdated(projects: ListedProject[]): boolean {
  return projectKeys !== null && (requestOf.get(projects) ?? Infinity) < projectKeys.request;
}

/**
 * The projects Paseo has right now, never from a cache, with the same key and name as
 * resolveProject. One without a name gets its folder's name, or its key. A project without a key
 * on a host that has keys is left out, since it gets no memory either.
 */
export async function listProjects(paseo: PaseoApi, timeoutMs = 5_000): Promise<ListedProject[]> {
  const { request, projects } = await fetchProjects(paseo, timeoutMs);
  const anyKey = projects.some((project) => project.projectKey);
  const listed = projects.flatMap((project) => {
    const key = project.projectKey || (anyKey ? null : `path:${project.projectRootPath}`);
    if (!key) return [];
    const name =
      project.projectCustomName || project.projectDisplayName || path.basename(project.projectRootPath ?? "") || key;
    return [{ projectId: project.projectId, key, name, rootPath: project.projectRootPath }];
  });
  requestOf.set(listed, request);
  return listed;
}

/**
 * Returns the project's key. Falls back to null only on hosts that report no keys at all;
 * a host that has keys but not for this project throws, so memory never forks silently.
 */
async function projectKey(paseo: PaseoApi, projectId: string, timeoutMs: number): Promise<string | null> {
  const fresh = projectKeys && Date.now() - projectKeys.at < PROJECT_LIST_TTL_MS;
  if (!fresh || !projectKeys!.keys.has(projectId)) {
    await fetchProjects(paseo, timeoutMs);
  }
  const key = projectKeys!.keys.get(projectId);
  if (key) return key;
  if (projectKeys!.anyKey) throw new ProjectGoneError(`Project ${projectId} has no projectKey in the project list`);
  return null;
}

/**
 * Maps a workspace to its project memory identity. The key is Paseo's projectKey, which
 * stays the same when a project is re-added and is shared by every clone of a git remote.
 * Hosts that don't report one fall back to the project root path.
 */
export async function resolveProject(
  paseo: PaseoApi,
  workspaceId: string,
  timeoutMs = 5_000,
): Promise<ProjectRef> {
  const info = await workspaceInfo(paseo, workspaceId, timeoutMs);
  const key = (await projectKey(paseo, info.projectId, timeoutMs)) ?? `path:${info.rootPath}`;
  return { key, name: info.name, projectId: info.projectId };
}

/** The folder a new agent in this workspace starts in. */
export async function workspaceDirectory(paseo: PaseoApi, workspaceId: string, timeoutMs = 5_000): Promise<string> {
  return (await workspaceInfo(paseo, workspaceId, timeoutMs)).directory;
}

/** Reuse the snapshots that resolveProject just loaded for the panel. */
export function projectContext(workspaceId: string) {
  return {
    rootPath: workspaceCache.get(workspaceId)?.rootPath,
    keys: projectKeys?.keys.values() ?? [],
  };
}
