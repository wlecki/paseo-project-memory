import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { lstat, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  GROUP_ABOUT_MAX,
  GROUP_ID_MAX,
  GROUP_ID_MIN,
  GROUP_NAME_MAX,
  groupId,
  memoryGroup,
  type GroupMember,
  type MemoryGroup,
} from "../shared/groups";
import { oneLine, today } from "./format";
import { isOutdated, newestOf, type ListedProject } from "./project";
import {
  DATA_ROOT,
  MemoryRefusal,
  cleanLine,
  cleanOptionalLine,
  groupFolder,
  withGroupsLock,
  withLock,
  writeAtomic,
  type GroupRef,
  type ProjectRef,
} from "./store";

/** The group was deleted. */
export class GroupGone extends MemoryRefusal {
  constructor() {
    super("This group doesn't exist any more.");
  }
}

/** The group isn't what the user's form shows any more. */
export class GroupChanged extends MemoryRefusal {
  constructor() {
    super("The groups changed in another window. Check them and save again.");
  }
}

export function unreadableMessage(file: string): string {
  return `The group list can't be read: ${file}. Fix or remove the file, then try again.`;
}

export const GROUPS_FILE = path.join(DATA_ROOT, "groups.json");

const groupsFile = z.object({
  version: z.literal(1),
  groups: z
    .array(memoryGroup)
    // Two groups with one id would share a folder, so nobody could say who sees what.
    .refine((groups) => new Set(groups.map((group) => group.id)).size === groups.length, "Two groups have the same id"),
  /** Ids of deleted groups. Never given out again, so an old reference can't open another group. */
  retiredIds: z.array(z.string()).default([]),
});
type GroupsFile = z.infer<typeof groupsFile>;

/** What groups.json says. A missing file reads like one without groups. */
export type GroupsState =
  | { status: "ready" | "missing"; groups: MemoryGroup[]; retiredIds: string[] }
  | { status: "unreadable"; path: string; reason: string };

/** Reads groups.json. Never cached, so a project that left a group loses access at once. */
export async function readGroups(): Promise<GroupsState> {
  try {
    const { groups, retiredIds } = groupsFile.parse(JSON.parse((await readFile(GROUPS_FILE, "utf8")).replace(/^﻿/, "")));
    // Agents see these two lines, so a hand edit can't smuggle in extra lines.
    const lines = groups.map((group) => ({ ...group, name: oneLine(group.name) || group.id, about: oneLine(group.about) }));
    return { status: "ready", groups: lines, retiredIds };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing", groups: [], retiredIds: [] };
    return { status: "unreadable", path: GROUPS_FILE, reason: error instanceof Error ? error.message : String(error) };
  }
}

const changes = new EventEmitter();
changes.setMaxListeners(0);

/** Fires after the plugin writes groups.json: any project may have joined or left a group. */
export function onGroupsChange(listener: () => void): () => void {
  changes.on("change", listener);
  return () => changes.off("change", listener);
}

/**
 * For callers that hold the groups lock and read the file under it. Throws before it writes a file
 * that readGroups can't read, or all projects would lose their group's notes.
 */
async function writeGroups({ groups, retiredIds }: Omit<GroupsFile, "version">): Promise<void> {
  const file = groupsFile.parse({ version: 1, groups, retiredIds });
  await writeAtomic(GROUPS_FILE, `${JSON.stringify(file, null, 2)}\n`);
  changes.emit("change");
}

// Matching

export type GroupMatch =
  | { status: "member"; group: MemoryGroup }
  | { status: "none" }
  /** Its key and id point to different groups, so it gets no group entries. */
  | { status: "unclear" }
  /** groups.json can't be read, so nobody gets group entries. */
  | { status: "unavailable"; path: string };

type ProjectIdentity = Pick<ProjectRef, "key" | "projectId">;

const hasId = (group: MemoryGroup, id: string | undefined) =>
  id !== undefined && group.members.some((member) => member.projectId === id);
const hasKey = (group: MemoryGroup, key: string) => group.members.some((member) => member.projectKey === key);

/** Which group a project is in, by Paseo's project key and id. Never by name. */
export function matchGroup(state: GroupsState, project: ProjectIdentity): GroupMatch {
  if (state.status === "unreadable") return { status: "unavailable", path: state.path };
  const found = state.groups.filter((group) => hasKey(group, project.key) || hasId(group, project.projectId));
  if (found.length > 1) return { status: "unclear" };
  return found.length ? { status: "member", group: found[0] } : { status: "none" };
}

/** matchGroup on the current file. Call it again for every read and write, don't keep the result. */
export async function groupFor(project: ProjectIdentity): Promise<GroupMatch> {
  return matchGroup(await readGroups(), project);
}

export function groupRefOf(group: MemoryGroup): GroupRef {
  return { groupId: group.id, name: group.name };
}

// Audience

export interface AudienceProject {
  projectId: string;
  /** Clones of one repo share it, so count and show projects by key. */
  key: string;
  name: string;
  /** Null for a member Paseo doesn't know any more. */
  rootPath: string | null;
}

export interface Audience {
  projects: AudienceProject[];
  /** Changes when a project joins or leaves, not when a stored key is updated. */
  fingerprint: string;
}

/** Paseo's projects that see the group's entries. */
export function projectsIn(group: MemoryGroup, state: GroupsState, projects: ListedProject[]): ListedProject[] {
  return projects.filter((project) => {
    const match = matchGroup(state, project);
    return match.status === "member" && match.group.id === group.id;
  });
}

/** Who sees a group's entries. `projects` must be fresh from listProjects. */
export function audienceOf(group: MemoryGroup, state: GroupsState, projects: ListedProject[]): Audience {
  const active = projectsIn(group, state, projects);
  const unknown = group.members.filter(
    (member) => !projects.some((project) => project.projectId === member.projectId || project.key === member.projectKey),
  );
  const ids = [...new Set([...active, ...unknown].map((project) => project.projectId))].sort();
  return {
    projects: [
      ...active.map(({ projectId, key, name, rootPath }) => ({ projectId, key, name, rootPath })),
      ...unknown.map(({ projectId, projectKey, name }) => ({ projectId, key: projectKey, name, rootPath: null })),
    ],
    fingerprint: createHash("sha256").update(JSON.stringify(ids)).digest("hex"),
  };
}

// Keeping the stored pairs up to date

/** `lastName` is used when the project has no name, because groups.json needs one. */
function memberOf({ projectId, key, name }: ListedProject, lastName = key): GroupMember {
  return { projectId, projectKey: key, name: name || lastName };
}

/**
 * `member` with its stale half replaced, plus a clone that still needs the old key. Null when there
 * is nothing to do. Only looks at projects that are clearly in this group.
 */
function updatedPair(
  group: MemoryGroup,
  member: GroupMember,
  state: GroupsState,
  projects: ListedProject[],
): GroupMember[] | null {
  const inGroup = projectsIn(group, state, projects);
  if (projects.some((project) => project.projectId === member.projectId)) {
    const current = inGroup.find((project) => project.projectId === member.projectId);
    if (!current) return null;
    const updated = memberOf(current, member.name);
    if (current.key === member.projectKey) return updated.name === member.name ? null : [updated];
    const others = group.members.filter((other) => other !== member);
    const clone = inGroup.find((project) => project.key === member.projectKey);
    const covered = !clone || others.some((other) => other.projectKey === clone.key || other.projectId === clone.projectId);
    return covered ? [updated] : [memberOf(clone), updated];
  }
  const readded = inGroup.find(
    (project) => project.key === member.projectKey && !group.members.some((other) => other.projectId === project.projectId),
  );
  return readded ? [memberOf(readded, member.name)] : null;
}

/**
 * True when no project ends up unclear, in another group or without its group. A project can still
 * join: one that shares the new key is another clone, and it already shares the project's memory.
 */
function keepsAccess(before: GroupsState, after: GroupsState, projects: ListedProject[]): boolean {
  return projects.every((project) => {
    const [from, to] = [matchGroup(before, project), matchGroup(after, project)];
    if (from.status === "none") return to.status === "none" || to.status === "member";
    if (from.status === "member") return to.status === "member" && to.group.id === from.group.id;
    return from.status === to.status;
  });
}

/** The groups with up-to-date pairs, or null when nothing changes. */
function updatedGroups(state: GroupsState, projects: ListedProject[]): MemoryGroup[] | null {
  if (state.status !== "ready") return null;
  let groups = state.groups;
  for (const { id, members } of state.groups) {
    for (const member of members) {
      const group = groups.find((item) => item.id === id)!;
      const replacement = updatedPair(group, member, { ...state, groups }, projects);
      if (!replacement) continue;
      const next = groups.map((item) =>
        item === group ? { ...group, members: group.members.flatMap((other) => (other === member ? replacement : [other])) } : item,
      );
      if (keepsAccess(state, { ...state, groups: next }, projects)) groups = next;
    }
  }
  return groups === state.groups ? null : groups;
}

function sameGroups(a: GroupsState, b: GroupsState): boolean {
  return a.status === "ready" && b.status === "ready" && JSON.stringify(a.groups) === JSON.stringify(b.groups);
}

/**
 * Stores the current key, id and name of every member Paseo knows by one of the two. Otherwise a
 * project would drop out of its group when the other half changes too. Call it outside any lock.
 * `before` is readGroups from before you asked for `projects`. When the groups changed since, the
 * list can be older than that change and would undo it, so nothing is written. The same goes when a
 * newer list came in. The next call catches up. It never throws: a failure is only logged.
 */
export async function updateMembers(projects: ListedProject[], before: GroupsState, stopped?: AbortSignal): Promise<void> {
  try {
    // Most calls change nothing, so look before taking the lock.
    if (!updatedGroups(before, projects)) return;
    await withGroupsLock(async () => {
      const state = await readGroups();
      if (stopped?.aborted || !sameGroups(state, before) || isOutdated(projects)) return;
      const groups = updatedGroups(state, projects);
      if (state.status === "ready" && groups) await writeGroups({ groups, retiredIds: state.retiredIds });
    });
  } catch (error) {
    console.error("[project-memory] could not update group members", error);
  }
}

// Creating, editing and deleting. All three take the groups lock, so never call them inside it.

export interface GroupInput {
  name: string;
  about: string;
  /**
   * Every project in the group, by Paseo's project id. A member Paseo doesn't know any more stays
   * when its stored id is listed. Clones share a key, so list or leave out all of them together:
   * one that stays keeps the others in.
   */
  projectIds: string[];
}

/** Changes with the group's name, about line and member ids. See EditGroupInput. */
export function groupRevision({ id, name, about, members }: MemoryGroup): string {
  const ids = members.map((member) => member.projectId).sort();
  return createHash("sha256").update(JSON.stringify([id, name, about, ids])).digest("hex");
}

export interface EditGroupInput extends GroupInput {
  /** groupRevision when the form opened. The edit is refused when the group changed since. */
  revision?: string;
  /** Set it when the user didn't choose the whole list: projects that are only in through a stored key stay too. */
  keepOthers?: boolean;
  /** Projects this edit replaces because Paseo doesn't list them. Refused when one is back. */
  gone?: string[];
}

async function writableGroups() {
  const state = await readGroups();
  if (state.status === "unreadable") throw new MemoryRefusal(unreadableMessage(state.path));
  return state;
}

function cleanGroupFields({ name, about }: GroupInput): Pick<MemoryGroup, "name" | "about"> {
  return {
    name: cleanLine(name, GROUP_NAME_MAX, "The name"),
    about: cleanOptionalLine(about, GROUP_ABOUT_MAX, "The about line") ?? "",
  };
}

/** The members for a list of project ids. `others` are the groups a new member must not be in. */
function membersFor(
  projectIds: string[],
  existing: GroupMember[],
  others: MemoryGroup[],
  projects: ListedProject[],
): GroupMember[] {
  return [...new Set(projectIds)].map((id) => {
    const kept = existing.find((member) => member.projectId === id);
    if (kept) return kept;
    const project = projects.find((item) => item.projectId === id);
    if (!project) throw new MemoryRefusal("One of the projects isn't in Paseo any more. Check the list and save again.");
    // A clone can be in a group by its id while the key stored there is out of date.
    const copies = projects.filter((item) => item.key === project.key);
    const taken = others.find((group) => hasKey(group, project.key) || copies.some((copy) => hasId(group, copy.projectId)));
    if (taken) throw new MemoryRefusal(`${project.name} is already in ${taken.name}. Remove it there first.`);
    return memberOf(project);
  });
}

/**
 * Takes away stored keys that would keep a project in that the user left out. That happens when a
 * member's key is out of date and another project still has the old one. Clones are different: they
 * have the member's current key and share its memory, so they stay in with it.
 */
function withoutOldKeys(members: GroupMember[], others: MemoryGroup[], projects: ListedProject[]): GroupMember[] {
  const stays = ({ projectId }: ListedProject) => members.some((member) => member.projectId === projectId);
  return members.map((member) => {
    const current = projects.find((project) => project.projectId === member.projectId)?.key;
    const keepsIn = projects.some((project) => project.key === member.projectKey && !stays(project));
    if (!keepsIn || current === member.projectKey) return member;
    const taken = others.some((group) =>
      projects.some(({ projectId, key }) => key === current && (hasKey(group, key) || hasId(group, projectId))),
    );
    // No project has a key like `id:...`, so only the id counts until updateMembers can store the current key.
    return { ...member, projectKey: current === undefined || taken ? `id:${member.projectId}` : current };
  });
}

async function folderExists(id: string): Promise<boolean> {
  try {
    await lstat(groupFolder(id));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** `projects` must be fresh from listProjects. The group's folder appears with its first entry. */
export async function createGroup(input: GroupInput & { id: string }, projects: ListedProject[]): Promise<MemoryGroup> {
  const fields = cleanGroupFields(input);
  const id = cleanLine(input.id, GROUP_ID_MAX, "The id");
  if (!groupId.safeParse(id).success) {
    throw new MemoryRefusal(
      `The id needs ${GROUP_ID_MIN} to ${GROUP_ID_MAX} lowercase letters or digits, with single dashes between words.`,
    );
  }
  return withGroupsLock(async () => {
    const { groups, retiredIds } = await writableGroups();
    // A folder without a group is left over from a lost groups.json, and its notes aren't this group's.
    if (groups.some((group) => group.id === id) || retiredIds.includes(id) || (await folderExists(id))) {
      throw new MemoryRefusal("This id is taken or was used before. Pick another one.");
    }
    // A newer list can have come in during the wait for the lock. Its keys are the ones to store.
    const group = { id, ...fields, created: today(), members: membersFor(input.projectIds, [], groups, newestOf(projects)) };
    await writeGroups({ groups: [...groups, group], retiredIds });
    return group;
  });
}

function existingGroup(groups: MemoryGroup[], id: string): MemoryGroup {
  const group = groups.find((item) => item.id === id);
  if (!group) throw new GroupGone();
  return group;
}

/**
 * Runs a change to a group's entries: takes the groups lock and reads groups.json again, so the
 * group can't be deleted or get other members meanwhile. `state` is for matchGroup and audienceOf.
 * Inside, call the entry functions in store.ts, not the ones here that write groups.json.
 */
export async function withGroup<T>(
  id: string,
  task: (ref: GroupRef, group: MemoryGroup, state: GroupsState) => Promise<T>,
): Promise<T> {
  return withGroupsLock(async () => {
    const state = await writableGroups();
    const group = existingGroup(state.groups, id);
    return task(groupRefOf(group), group, state);
  });
}

/** The id can't change. `projects` must be fresh from listProjects. */
export async function editGroup(id: string, input: EditGroupInput, projects: ListedProject[]): Promise<MemoryGroup> {
  const fields = cleanGroupFields(input);
  return withGroupsLock(async () => {
    const { groups, retiredIds } = await writableGroups();
    const group = existingGroup(groups, id);
    if (input.revision !== undefined && input.revision !== groupRevision(group)) throw new GroupChanged();
    const others = groups.filter((item) => item !== group);
    const current = newestOf(projects);
    if (input.gone?.some((projectId) => current.some((project) => project.projectId === projectId))) throw new GroupChanged();
    const members = membersFor(input.projectIds, group.members, others, current);
    const edited = { ...group, ...fields, members: input.keepOthers ? members : withoutOldKeys(members, others, current) };
    await writeGroups({ groups: groups.map((item) => (item === group ? edited : item)), retiredIds });
    return edited;
  });
}

/**
 * Deletes a group with all its entries. groups.json goes first, so agents lose access even when
 * the folder can't be removed. Returns that folder's path then, else null.
 */
export async function deleteGroup(id: string): Promise<{ folderLeft: string | null }> {
  return withGroupsLock(async () => {
    const { groups, retiredIds } = await writableGroups();
    const group = existingGroup(groups, id);
    await writeGroups({
      groups: groups.filter((item) => item !== group),
      retiredIds: [...new Set([...retiredIds, id])],
    });
    const folder = groupFolder(id);
    try {
      await withLock(groupRefOf(group), () => rm(folder, { recursive: true, force: true }));
      return { folderLeft: null };
    } catch (error) {
      console.error("[project-memory] could not remove the folder of a deleted group", error);
      return { folderLeft: folder };
    }
  });
}
