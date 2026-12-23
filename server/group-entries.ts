/**
 * What the user does with a group's entries. Every function works for one workspace's project, and
 * only in the group that project is in. Callers get expected outcomes as results, so the dialog can
 * tell them from a crash.
 */
import type { PaseoApi } from "@getpaseo/client";
import type { RpcOutput } from "@getpaseo/plugin";
import {
  parseGroupEntryRef,
  type GroupAudience,
  type GroupDraft,
  type GroupEntry,
  type checkGroupEntryRpc,
  type deleteGroupEntryRpc,
  type groupStillTrueRpc,
  type saveGroupEntryRpc,
  type undoGroupChangeRpc,
} from "../shared/groups";
import type { EntryKind } from "../shared/memory";
import { isGroupNoteId, type MemoryDoc } from "./format";
import { NEW_ENTRY_ID, groupEntryText, groupIndexLine } from "./group-render";
import {
  GroupGone,
  audienceOf,
  groupRefOf,
  matchGroup,
  readGroups,
  unreadableMessage,
  updateMembers,
  withGroup,
  type Audience,
} from "./groups";
import { LINK } from "./links";
import { newestOf, newestProjects, resolveProjectIn, type ListedProject } from "./project";
import { findSimilar } from "./similar";
import {
  EntryChanged,
  MemoryRefusal,
  NO_ACTOR,
  addGroupEntry,
  eraseGroupHistory,
  groupEntryIn,
  kindOfId,
  loadDoc,
  markStillTrue,
  removeGroupEntry,
  tryGroupDraft,
  undoChange,
  updateGroupEntry,
  type GroupRef,
  type ProjectRef,
} from "./store";

/** Paseo's projects right now, with the members in groups.json updated to match. Call it outside locks. */
export async function freshProjects(paseo: PaseoApi): Promise<ListedProject[]> {
  const before = await readGroups();
  // When the answer to a later request came in first, that newer list.
  const projects = await newestProjects(paseo);
  await updateMembers(projects, before);
  return projects;
}

interface Acting {
  project: ProjectRef;
  projects: ListedProject[];
}

/**
 * The workspace's project and the list it's in, both fresh and from one answer of Paseo. So the
 * project that acts and the projects a change is confirmed for can't come from different lists.
 */
export async function actingProject(paseo: PaseoApi, workspaceId: string): Promise<Acting> {
  return resolveProjectIn(paseo, workspaceId, await freshProjects(paseo));
}

/** Items with the same key as one row, sorted by name. Clones of one repo share a key. */
export function rowsByKey<T extends { key: string; name: string; rootPath: string | null }>(items: T[]) {
  const rows = new Map<string, { key: string; name: string; rootPaths: string[]; items: T[] }>();
  for (const item of items) {
    const row = rows.get(item.key) ?? { key: item.key, name: item.name, rootPaths: [], items: [] };
    if (item.rootPath !== null) row.rootPaths.push(item.rootPath);
    row.items.push(item);
    rows.set(item.key, row);
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || (a.key < b.key ? -1 : 1));
}

export function shownAudience({ projects, fingerprint }: Audience): GroupAudience {
  return { projects: rowsByKey(projects).map(({ key, name, rootPaths }) => ({ key, name, rootPaths })), fingerprint };
}

type Left = { status: "left" };
type Refused = { status: "refused"; message: string };
type Changed = { status: "entry-changed"; current: GroupEntry | null };
type AudienceChanged = { status: "audience-changed"; audience: GroupAudience };

const LEFT: Left = { status: "left" };

async function outcome<T>(task: () => Promise<T>): Promise<T | Left | Refused> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof GroupGone) return LEFT;
    if (error instanceof MemoryRefusal) return { status: "refused", message: error.message };
    throw error;
  }
}

/** For an action on an entry the user has seen. */
async function orEntryChanged<T>(task: () => Promise<T>): Promise<T | Changed> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof EntryChanged) return { status: "entry-changed", current: error.current };
    throw error;
  }
}

/**
 * Runs a change after checking, under the groups lock, that the project is still in the group. The
 * answer for any other group is the same whether that group exists or not.
 */
function changeGroup<T>(
  { project, projects }: Acting,
  groupId: string,
  task: (ref: GroupRef, audience: Audience) => Promise<T>,
): Promise<T | Left | Refused> {
  return outcome(() =>
    withGroup<T | Left>(groupId, async (ref, group, state) => {
      // The wait for the lock can be long. When a newer project list came in meanwhile, that one
      // says who is in the group now, for the project that acts and for the ones that will see it.
      const current = newestOf(projects);
      const now = current === projects ? project : current.find((item) => item.projectId === project.projectId);
      if (now?.key !== project.key) return LEFT;
      const match = matchGroup(state, project);
      if (match.status !== "member" || match.group.id !== groupId) return LEFT;
      return task(ref, audienceOf(group, state, current));
    }),
  );
}

/** Like changeGroup, for changes the user confirmed for one list of projects. */
function changeFor<T>(
  acting: Acting,
  groupId: string,
  fingerprint: string,
  task: (ref: GroupRef) => Promise<T>,
): Promise<T | Left | Refused | AudienceChanged> {
  return changeGroup<T | AudienceChanged>(acting, groupId, async (ref, audience) =>
    audience.fingerprint === fingerprint ? task(ref) : { status: "audience-changed", audience: shownAudience(audience) },
  );
}

function textsOf(draft: GroupDraft): string {
  const own = draft.kind === "memory" ? [draft.description, draft.body] : [draft.why, draft.details];
  return [draft.title, ...own, draft.applies].join("\n");
}

/** Links can't work in a group. Ids with a number are refused by their shape, without a lookup. */
function refuseLinks(draft: GroupDraft, doc: MemoryDoc): void {
  const links = new Set<string>();
  for (const [link, text] of textsOf(draft).matchAll(LINK)) {
    const id = text.trim();
    const entry = kindOfId(id) === "decision" || isGroupNoteId(id) || parseGroupEntryRef(id) !== null;
    if (entry || doc.memories.some((memory) => memory.id === id)) links.add(link);
  }
  if (!links.size) return;
  throw new MemoryRefusal(
    `Links to this project's notes don't work in the group: ${[...links].join(", ")}. Write what it says instead.`,
  );
}

/** The closest entry of either kind, since a note can say the same as a decision. */
function similarTo(draft: GroupDraft, doc: MemoryDoc, id: string | undefined): GroupEntry | null {
  const words = (title: string, text: string | null) => ({ title, words: `${title} ${text ?? ""}`, text: title });
  const entries = [
    ...doc.memories.map((entry) => ({ id: entry.id, ...words(entry.title, entry.description) })),
    ...doc.decisions.map((entry) => ({ id: entry.id, ...words(entry.title, entry.why) })),
  ].filter((entry) => entry.id !== id);
  const mine = words(draft.title, draft.kind === "memory" ? draft.description : draft.why);
  const [first] = findSimilar(mine.words, mine.title, entries);
  return first ? groupEntryIn(doc, kindOfId(first.id), first.id) : null;
}

/** The review step: everything a save would check, and what agents would see. Writes nothing. */
export async function checkEntry(
  { project, projects }: Acting,
  groupId: string,
  input: { id?: string; version?: string; draft: GroupDraft },
): Promise<RpcOutput<typeof checkGroupEntryRpc>> {
  const state = await readGroups();
  const match = matchGroup(state, project);
  if (match.status === "unavailable") return { status: "refused", message: unreadableMessage(match.path) };
  if (match.status !== "member" || match.group.id !== groupId) return LEFT;
  const ref = groupRefOf(match.group);
  return outcome(() => orEntryChanged(async () => {
    const { draft, item, current } = await tryGroupDraft(ref, input.draft, input.id, input.version);
    refuseLinks(draft, await loadDoc(project));
    const id = input.id ?? NEW_ENTRY_ID;
    return {
      status: "ready" as const,
      draft,
      text: groupEntryText(ref, item, id),
      line: groupIndexLine(ref, item, new Date(), id),
      audience: shownAudience(audienceOf(match.group, state, projects)),
      similar: similarTo(draft, current, input.id),
    };
  }));
}

/** After an erase there is no Undo on purpose, so a lost undo record isn't worth a message then. */
async function report(ref: GroupRef, kind: EntryKind, id: string, erase: boolean, undoSaved: boolean | undefined) {
  return erase ? { notErased: await eraseGroupHistory(ref, kind, id) } : { undoSaved, notErased: [] };
}

/**
 * Shares, adds or edits an entry. It only gets the text: nothing here knows which project entry a
 * shared one came from, so that can't end up in a group file.
 */
export function saveEntry(
  acting: Acting,
  groupId: string,
  input: { id?: string; version?: string; draft: GroupDraft; fingerprint: string; erase: boolean },
): Promise<RpcOutput<typeof saveGroupEntryRpc>> {
  const { id, version, draft, fingerprint, erase } = input;
  return changeFor(acting, groupId, fingerprint, (ref) => orEntryChanged(async () => {
    refuseLinks(draft, await loadDoc(acting.project));
    const { memory, decision, undoSaved } =
      id === undefined ? await addGroupEntry(ref, draft) : await updateGroupEntry(ref, id, draft, version);
    const item: GroupEntry = memory ? { kind: "memory", entry: memory } : { kind: "decision", entry: decision! };
    return {
      status: "saved" as const,
      item,
      ...(await report(ref, item.kind, item.entry.id, erase && id !== undefined, undoSaved)),
    };
  }));
}

export function deleteEntry(
  acting: Acting,
  groupId: string,
  { id, version, fingerprint, erase }: { id: string; version?: string; fingerprint: string; erase: boolean },
): Promise<RpcOutput<typeof deleteGroupEntryRpc>> {
  return changeFor(acting, groupId, fingerprint, (ref) => orEntryChanged(async () => {
    const { undoSaved } = await removeGroupEntry(ref, id, version);
    return { status: "deleted" as const, ...(await report(ref, kindOfId(id), id, erase, undoSaved)) };
  }));
}

/** Only moves the date, so it doesn't matter who sees the note. */
export function confirmEntry(acting: Acting, groupId: string, id: string): Promise<RpcOutput<typeof groupStillTrueRpc>> {
  return changeGroup(acting, groupId, async (ref) => {
    const { memory, undoSaved } = await markStillTrue(ref, NO_ACTOR, id);
    return { status: "saved" as const, entry: memory!, undoSaved };
  });
}

/** Can bring back removed text, so it needs the list of projects the user saw, like a save. */
export function undoEntryChange(
  acting: Acting,
  groupId: string,
  { changeId, fingerprint }: { changeId: string; fingerprint: string },
): Promise<RpcOutput<typeof undoGroupChangeRpc>> {
  return changeFor(acting, groupId, fingerprint, async (ref) => {
    const { undone, message, undoSaved } = await undoChange(ref, NO_ACTOR, changeId);
    return undone ? { status: "undone" as const, message, undoSaved } : { status: "refused" as const, message };
  });
}
