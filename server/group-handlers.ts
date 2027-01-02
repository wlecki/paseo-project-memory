import type { RpcInput, RpcOutput, SubscriptionInput } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginSubscriptionContext } from "@getpaseo/plugin/server";
import type {
  GroupCard,
  GroupMemberRow,
  GroupProject,
  MemoryGroup,
  WorkspaceGroup,
  checkGroupEntryRpc,
  createGroupRpc,
  deleteGroupEntryRpc,
  deleteGroupRpc,
  editGroupRpc,
  getWorkspaceGroupRpc,
  groupStillTrueRpc,
  listGroupsRpc,
  reconnectMemberRpc,
  saveGroupEntryRpc,
  undoGroupChangeRpc,
  watchGroupsSubscription,
} from "../shared/groups";
import { sortDecisions, sortMemories } from "./format";
import {
  actingProject,
  checkEntry,
  confirmEntry,
  deleteEntry,
  freshProjects,
  rowsByKey,
  saveEntry,
  shownAudience,
  undoEntryChange,
} from "./group-entries";
import { loadGroup, PROJECT_CHANGED, readGroupsInTime, type GroupLoad } from "./group-load";
import { watchGroups } from "./group-watch";
import {
  GroupChanged,
  GroupGone,
  audienceOf,
  createGroup,
  deleteGroup,
  editGroup,
  groupRefOf,
  groupRevision,
  matchGroup,
  projectsIn,
  readGroups,
  type GroupsState,
} from "./groups";
import { loadForSession } from "./hook";
import { memoryBudget, sessionPrompt } from "./session-prompt";
import { NoProjectError, newestOf, workspaceDirectory, workspaceHint, stillCurrent, type ListedProject } from "./project";
import { oldNoteIds } from "./prompt";
import { cwdAllowed, hookEnabledFor } from "./rollout";
import { readSavePolicy, type MemorySettingsHandle } from "./settings";
import { MemoryRefusal, loadDoc, readRecent, type ProjectRef } from "./store";
import { readUsage } from "./usage";

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// For a workspace

type Member = Extract<WorkspaceGroup, { status: "member" }>;
type Loaded = Extract<GroupLoad, { status: "ready" | "failed" }>;

/** Count the joined prompt here so a slow group can't delay loading or saving project entries. */
async function measureGroup(
  workspaceId: string, project: ProjectRef, directory: string | null, group: Loaded, settings: MemorySettingsHandle,
) {
  if (!hookEnabledFor(project.key) || !cwdAllowed(directory)) return {};
  try {
    const [loaded, policy] = await Promise.all([loadForSession(project), readSavePolicy(settings)]);
    const prompt = sessionPrompt(loaded, group, policy, new Date(), workspaceHint(workspaceId));
    return {
      budget: loaded instanceof MemoryRefusal ? undefined : memoryBudget(loaded, prompt),
      fit: group.status === "ready" ? {
        shown: prompt.entries.filter((entry) => entry.reason === "shared").length,
        total: group.doc.memories.length + group.doc.decisions.length,
      } : undefined,
    };
  } catch (error) {
    console.error("[project-memory] could not tell how many group notes fit", error);
    return {};
  }
}

export function makeGetWorkspaceGroupHandler(settings: MemorySettingsHandle) {
  return async (
    { workspaceId, projectKey }: RpcInput<typeof getWorkspaceGroupRpc>,
    { paseo }: PluginHandlerContext,
  ): Promise<RpcOutput<typeof getWorkspaceGroupRpc>> => {
    const before = await readGroupsInTime();
    // Most users have no groups, so don't ask Paseo for its projects then.
    if (before.status !== "unreadable" && !before.groups.length) return { status: "none" };
    const acting = await actingProject(paseo, workspaceId).catch((error: unknown) => {
      if (error instanceof NoProjectError && projectKey === undefined) return null;
      throw error;
    });
    if (!acting) return { status: "none" };
    const { project, projects } = acting;
    if (projectKey !== undefined && projectKey !== project.key) throw new Error(PROJECT_CHANGED);
    if (before.status === "unreadable") return { status: "unavailable", path: before.path };
    const load = await loadGroup(paseo, project);
    if (!stillCurrent(workspaceId, project)) throw new Error(PROJECT_CHANGED);
    if (load.status === "unreadable") throw new Error(load.reason);
    if (load.status === "none" || load.status === "unclear") return load;

    const { group } = load;
    const directory = await workspaceDirectory(paseo, workspaceId);
    const { budget, fit } = await measureGroup(workspaceId, project, directory, load, settings);
    const notes: Member["notes"] = load.status === "failed" ? { status: "failed", reason: load.reason } : {
      status: "ready",
      memories: sortMemories(load.doc.memories),
      decisions: sortDecisions(load.doc.decisions),
      recent: await readRecent(groupRefOf(group)),
      oldNotes: oldNoteIds(load.doc, new Date()),
      fit,
    };

    // Membership and the workspace key can both change during the file reads.
    const state = await readGroupsInTime();
    if (!stillCurrent(workspaceId, project)) throw new Error(PROJECT_CHANGED);
    const match = matchGroup(state, project);
    if (match.status !== "member") return match;
    if (groupRevision(match.group) !== groupRevision(group)) throw new Error("The group changed while loading its notes. Try again.");
    const { id, name, about } = group;
    return {
      status: "member",
      group: { id, name, about },
      audience: shownAudience(audienceOf(match.group, state, newestOf(projects))),
      notes,
      budget,
    };
  };
}

export async function handleCheckGroupEntry(
  { workspaceId, groupId, id, version, draft }: RpcInput<typeof checkGroupEntryRpc>,
  { paseo }: PluginHandlerContext,
): Promise<RpcOutput<typeof checkGroupEntryRpc>> {
  return checkEntry(await actingProject(paseo, workspaceId), groupId, { id, version, draft });
}

export async function handleSaveGroupEntry(
  { workspaceId, groupId, id, version, draft, fingerprint, erase }: RpcInput<typeof saveGroupEntryRpc>,
  { paseo }: PluginHandlerContext,
): Promise<RpcOutput<typeof saveGroupEntryRpc>> {
  return saveEntry(await actingProject(paseo, workspaceId), groupId, { id, version, draft, fingerprint, erase });
}

export async function handleDeleteGroupEntry(
  { workspaceId, groupId, id, version, fingerprint, erase }: RpcInput<typeof deleteGroupEntryRpc>,
  { paseo }: PluginHandlerContext,
): Promise<RpcOutput<typeof deleteGroupEntryRpc>> {
  return deleteEntry(await actingProject(paseo, workspaceId), groupId, { id, version, fingerprint, erase });
}

export async function handleGroupStillTrue(
  { workspaceId, groupId, id }: RpcInput<typeof groupStillTrueRpc>,
  { paseo }: PluginHandlerContext,
): Promise<RpcOutput<typeof groupStillTrueRpc>> {
  return confirmEntry(await actingProject(paseo, workspaceId), groupId, id);
}

export async function handleUndoGroupChange(
  { workspaceId, groupId, changeId, fingerprint }: RpcInput<typeof undoGroupChangeRpc>,
  { paseo }: PluginHandlerContext,
): Promise<RpcOutput<typeof undoGroupChangeRpc>> {
  return undoEntryChange(await actingProject(paseo, workspaceId), groupId, { changeId, fingerprint });
}

// For the settings screen

function memberRows(group: MemoryGroup, state: GroupsState, projects: ListedProject[]): GroupMemberRow[] {
  const active = projectsIn(group, state, projects);
  const others = group.members.flatMap((member) => {
    const same = projects.find((project) => project.projectId === member.projectId);
    const known = same ? [same] : projects.filter((project) => project.key === member.projectKey);
    if (known.some((project) => active.includes(project))) return [];
    const status = known.length ? ("unclear" as const) : ("missing" as const);
    // Its stored id, since that's what keeps it in the group.
    return [{ projectId: member.projectId, key: member.projectKey, name: known[0]?.name ?? member.name, rootPath: known[0]?.rootPath ?? null, status }];
  });
  const rows = (status: GroupMemberRow["status"], items: Array<Omit<ListedProject, "rootPath"> & { rootPath: string | null }>) =>
    rowsByKey(items).map(({ key, name, rootPaths, items: clones }) => ({
      key, name, rootPaths, status, projectIds: clones.map((clone) => clone.projectId),
    }));
  return [
    ...rows("active", active),
    ...rows("unclear", others.filter((item) => item.status === "unclear")),
    ...rows("missing", others.filter((item) => item.status === "missing")),
  ];
}

function projectRows(groups: MemoryGroup[], projects: ListedProject[]): GroupProject[] {
  return rowsByKey(projects).map(({ key, name, rootPaths, items }) => {
    const projectIds = items.map((item) => item.projectId);
    // Same rule as createGroup and editGroup: one clone in a group takes the others along.
    const taken = groups.filter((group) =>
      group.members.some((member) => member.projectKey === key || projectIds.includes(member.projectId)),
    );
    return { key, name, rootPaths, projectIds, groups: taken.map((group) => ({ id: group.id, name: group.name })) };
  });
}

/** The totals for a card. Undefined when nothing was counted or the file can't be read. */
async function usageOf(groupId: string): Promise<GroupCard["usage"]> {
  try {
    const usage = await readUsage(groupId);
    if (!usage) return undefined;
    const { since, newChats, opened, found } = usage;
    return { since, newChats, opened, found };
  } catch (error) {
    console.error("[project-memory] could not read a group's usage counts", error);
    return undefined;
  }
}

async function cardOf(group: MemoryGroup, state: GroupsState, projects: ListedProject[]): Promise<GroupCard> {
  const { id, name, about, created } = group;
  const card = {
    id, name, about, created,
    revision: groupRevision(group),
    members: memberRows(group, state, projects),
    usage: await usageOf(id),
  };
  try {
    const doc = await loadDoc(groupRefOf(group));
    return { ...card, entryCount: doc.memories.length + doc.decisions.length, loadError: null };
  } catch (error) {
    return { ...card, entryCount: null, loadError: reasonOf(error) };
  }
}

export async function handleListGroups(
  _input: RpcInput<typeof listGroupsRpc>,
  { paseo }: PluginHandlerContext,
): Promise<RpcOutput<typeof listGroupsRpc>> {
  const projects = await freshProjects(paseo);
  const state = await readGroups();
  if (state.status === "unreadable") return { status: "unavailable", path: state.path };
  return {
    status: "ready",
    groups: await Promise.all(state.groups.map((group) => cardOf(group, state, projects))),
    projects: projectRows(state.groups, projects),
  };
}

type Saved = { status: "saved"; id: string };
type Refused = { status: "refused"; message: string };

async function orRefused<T>(task: () => Promise<T>): Promise<T | Refused> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof MemoryRefusal) return { status: "refused", message: error.message };
    throw error;
  }
}

function orChanged(task: () => Promise<Saved>): Promise<Saved | Refused | { status: "changed"; message: string }> {
  return orRefused(async () => {
    try {
      return await task();
    } catch (error) {
      if (error instanceof GroupChanged || error instanceof GroupGone) return { status: "changed", message: error.message };
      throw error;
    }
  });
}

export async function handleCreateGroup(
  { id, name, about, projectIds }: RpcInput<typeof createGroupRpc>,
  { paseo }: PluginHandlerContext,
): Promise<RpcOutput<typeof createGroupRpc>> {
  const projects = await freshProjects(paseo);
  return orRefused(async () => ({
    status: "saved" as const,
    id: (await createGroup({ id, name, about, projectIds }, projects)).id,
  }));
}

export async function handleEditGroup(
  { id, revision, name, about, projectIds }: RpcInput<typeof editGroupRpc>,
  { paseo }: PluginHandlerContext,
): Promise<RpcOutput<typeof editGroupRpc>> {
  const projects = await freshProjects(paseo);
  return orChanged(async () => {
    await editGroup(id, { name, about, projectIds, revision }, projects);
    return { status: "saved", id };
  });
}

export async function handleReconnectMember(
  { id, revision, from, to }: RpcInput<typeof reconnectMemberRpc>,
  { paseo }: PluginHandlerContext,
): Promise<RpcOutput<typeof reconnectMemberRpc>> {
  const projects = await freshProjects(paseo);
  return orChanged(async () => {
    const state = await readGroups();
    const group = state.status === "unreadable" ? undefined : state.groups.find((item) => item.id === id);
    if (group) {
      const missing = memberRows(group, state, projects).filter((row) => row.status === "missing").flatMap((row) => row.projectIds);
      // It came back, or someone else already replaced it.
      if (!from.every((projectId) => missing.includes(projectId))) throw new GroupChanged();
    }
    const kept = (group?.members ?? []).map((member) => member.projectId).filter((projectId) => !from.includes(projectId));
    // The revision covers a change since the read above. Without a group, editGroup says what's wrong.
    const fields = { name: group?.name ?? id, about: group?.about ?? "" };
    await editGroup(id, { ...fields, projectIds: [...kept, ...to], revision, keepOthers: true, gone: from }, projects);
    return { status: "saved", id };
  });
}

export async function handleDeleteGroup({ id }: RpcInput<typeof deleteGroupRpc>): Promise<RpcOutput<typeof deleteGroupRpc>> {
  return orRefused(async () => ({ status: "deleted" as const, ...(await deleteGroup(id)) }));
}

export function handleWatchGroups(
  _input: SubscriptionInput<typeof watchGroupsSubscription>,
  { push, signal }: Pick<PluginSubscriptionContext<{ type: "changed" }>, "push" | "signal">,
): void {
  watchGroups(signal, () => void push({ type: "changed" }).catch(() => undefined));
}
