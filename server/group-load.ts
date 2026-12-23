import type { PaseoApi } from "@getpaseo/client";
import type { MemoryGroup } from "../shared/groups";
import type { MemoryDoc } from "./format";
import { groupContentHash } from "./group-block";
import { groupRefOf, matchGroup, readGroups, type GroupMatch, type GroupsState } from "./groups";
import { newestProjects } from "./project";
import { MemoryRefusal, loadDoc, type ProjectRef } from "./store";

/** Session opens wait on this, and a group must never cost a project its own block. */
export const GROUP_LOAD_MS = 2_000;

/**
 * A project's group with its entries, or why there are none. `hangs` means that it took too long,
 * or that an earlier read still does.
 */
export type GroupLoad =
  | { status: "ready"; group: MemoryGroup; doc: MemoryDoc }
  | { status: "none" }
  /** Its key and id are in different groups. */
  | { status: "unclear" }
  /** groups.json can't be read or the project's key can't be checked, so its group isn't known. */
  | { status: "unreadable"; reason: string; hangs?: boolean }
  /** It's in this group, but the entries didn't load. */
  | { status: "failed"; group: MemoryGroup; reason: string; hangs?: boolean };

/** The group a project is in right now. `doc` is null when its entries couldn't be loaded. */
export interface LoadedGroup {
  id: string;
  name: string;
  doc: MemoryDoc | null;
}

/** A read or a request didn't end in time. */
class Hangs extends Error {}

/**
 * Runs one read at a time. Reads that hang fill up the threads that project files are read with, so
 * only one may do that, and while it does, new ones fail at once. They aren't shared: an answer from
 * before a project left its group is too old for a session that opens after it.
 */
class ReadLine {
  private last: Promise<unknown> = Promise.resolve();
  private stuck = false;

  run<T>(read: () => Promise<T>, limit: AbortSignal): Promise<T> {
    if (this.stuck) return Promise.reject(new Hangs("an earlier read is still running"));
    const next = this.last.then(() => {
      limit.throwIfAborted();
      return read();
    });
    const late = () => void (this.stuck = true);
    limit.addEventListener("abort", late, { once: true });
    this.last = next
      .catch(() => undefined)
      .then(() => {
        limit.removeEventListener("abort", late);
        this.stuck = false;
      });
    return next;
  }
}

// Two lines, so it's still known which group a project is in while that group's files hang.
const listReads = new ReadLine();
const entryReads = new ReadLine();

/** Runs a task that gets a signal for when its time is up. Rejects then, also when the task goes on. */
async function within<T>(limitMs: number, task: (limit: AbortSignal) => Promise<T>): Promise<T> {
  const limit = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Hangs(`it took over ${limitMs} ms`);
      limit.abort(error);
      reject(error);
    }, Math.max(0, limitMs));
  });
  const running = task(limit.signal);
  return Promise.race([running, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The key the project has in Paseo right now. Null when Paseo answers and doesn't list it. Throws
 * when Paseo doesn't say.
 */
async function freshKey(paseo: PaseoApi, project: ProjectRef, timeoutMs: number): Promise<string | null> {
  // Without an id there is nothing to look up, and it must never match a project by accident.
  if (!project.projectId) throw new Error("its id isn't known");
  // Not an answer that a newer one has overtaken: the key in it can be the old one.
  const found = (await newestProjects(paseo, timeoutMs)).find(({ projectId }) => projectId === project.projectId);
  return found?.key ?? null;
}

function knowsId(group: MemoryGroup, { projectId }: ProjectRef): boolean {
  return projectId !== undefined && group.members.some((member) => member.projectId === projectId);
}

/**
 * Finds and loads the project's group within `limitMs`. Never throws, and takes no lock. Asks Paseo
 * only when the project's key is all that puts it in a group: that key is from a cache, and the
 * project may have another one by now. `onFreshKey` gets the key Paseo answered with, or null when
 * Paseo doesn't list the project any more, so the caller can tell that what it loaded for the old
 * key isn't this project's.
 */
export async function loadGroup(
  paseo: PaseoApi,
  project: ProjectRef,
  limitMs = GROUP_LOAD_MS,
  onFreshKey?: (key: string | null) => void,
): Promise<GroupLoad> {
  const deadline = Date.now() + limitMs;
  let current = project;
  let checked = false;
  let group: MemoryGroup | null = null;
  const failure = (reason: string, hangs = false): GroupLoad => {
    const why = { reason, ...(hangs ? { hangs } : {}) };
    return group ? { status: "failed", group, ...why } : { status: "unreadable", ...why };
  };

  const findGroup = async (limit: AbortSignal): Promise<GroupMatch> => {
    const read = () => listReads.run(readGroups, limit);
    const match = matchGroup(await read(), current);
    if (match.status !== "member" || checked || knowsId(match.group, current)) return match;
    limit.throwIfAborted();
    const key = await freshKey(paseo, project, deadline - Date.now());
    checked = true;
    onFreshKey?.(key);
    if (key === null) throw new Error("its key isn't in Paseo's project list");
    current = { ...project, key };
    // Read again: the groups can have changed while Paseo answered.
    return matchGroup(await read(), current);
  };

  try {
    return await within(limitMs, async (limit) => {
      const match = await findGroup(limit);
      if (match.status === "unavailable") return failure(`${match.path} can't be read`);
      if (match.status !== "member") return { status: match.status };
      group = match.group;
      const doc = await entryReads.run(() => loadDoc(groupRefOf(match.group)), limit);
      // The project can have left while its notes were loading.
      const now = await findGroup(limit);
      if (now.status === "member" && now.group.id === match.group.id) return { status: "ready", group: now.group, doc };
      group = null;
      if (now.status === "unavailable") return failure(`${now.path} can't be read`);
      return { status: now.status === "unclear" ? "unclear" : "none" };
    });
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error), error instanceof Hangs);
  }
}

/** readGroups for work in the background: it waits its turn, and rejects when that takes too long. */
export function readGroupsInTime(): Promise<GroupsState> {
  return within(GROUP_LOAD_MS, (limit) => listReads.run(readGroups, limit));
}

/** Whether there is any group. False when groups.json can't be read in time. */
export async function hasGroups(): Promise<boolean> {
  const state = await readGroupsInTime().catch(() => null);
  return state?.status === "ready" && state.groups.length > 0;
}

/** The load as the read tool uses it. Null when there is no group, or it isn't clear which one. */
export function loadedGroup(load: GroupLoad): LoadedGroup | null {
  if (load.status !== "ready" && load.status !== "failed") return null;
  const { id, name } = load.group;
  return { id, name, doc: load.status === "ready" ? load.doc : null };
}

/**
 * The project's own group, matched again on every call. This is the only way the tools get group
 * entries, so an id from an agent never decides which folder is read.
 */
export async function loadGroupOf(paseo: PaseoApi, project: ProjectRef): Promise<LoadedGroup | null> {
  const load = await loadGroup(paseo, project);
  if (load.status === "failed") console.error(`[project-memory] could not load group memory: ${load.reason}`);
  return loadedGroup(load);
}

export const PROJECT_CHANGED = "Paseo reports another project for this workspace than a moment ago, so nothing was read. Try again.";

/**
 * loadGroupOf for a read on request. Refuses when Paseo says meanwhile that the project has another
 * key or isn't listed: what the caller read for the old key isn't this project's then.
 */
export async function loadGroupToRead(paseo: PaseoApi, project: ProjectRef): Promise<LoadedGroup | null> {
  let keyNow: string | null = project.key;
  const load = await loadGroup(paseo, project, GROUP_LOAD_MS, (key) => void (keyNow = key));
  if (keyNow !== project.key) throw new MemoryRefusal(PROJECT_CHANGED);
  if (load.status === "failed") console.error(`[project-memory] could not load group memory: ${load.reason}`);
  return loadedGroup(load);
}

/**
 * What a session saw of its group, to compare later: "none" when it got no text about one, "error"
 * when it was told that the notes didn't load. A group without entries has a hash too: its name and
 * about line are in the text, and the first note changes it.
 */
export function groupHashOf(load: GroupLoad): string {
  if (load.status === "failed") return "error";
  if (load.status !== "ready") return "none";
  return groupContentHash(load.group, load.doc);
}
