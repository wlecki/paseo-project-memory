import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { changeId, decisionEntry, decisionId, memoryBudget, memoryChange, memoryEntry, memoryId, workspaceId } from "./memory";

// Limits for groups (see shared/memory.ts for the ones groups share with projects).
export const GROUP_ID_MIN = 2;
export const GROUP_ID_MAX = 24;
export const GROUP_NAME_MAX = 60;
export const GROUP_ABOUT_MAX = 140;
/** Where a group entry applies, when that isn't every project in the group. */
export const APPLIES_MAX = 100;
/** The group section of the system prompt, inside the always-loaded budget (INJECT_BUDGET_BYTES). */
export const GROUP_SECTION_BYTES = 3 * 1024;

/** Kebab-case. It's also the folder name in groups/. */
export const GROUP_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Group notes have numbers for ids, so an id can't keep a word that was edited out of the title. */
export const GROUP_NOTE_ID_PATTERN = /^m[1-9][0-9]{0,5}$/;

export const groupId = z.string().min(GROUP_ID_MIN).max(GROUP_ID_MAX).regex(GROUP_ID_PATTERN);

export const groupMember = z.object({
  projectId: z.string().min(1),
  projectKey: z.string().min(1),
  /** Last known display name, only to show a project Paseo no longer has. Never match by it. */
  name: z.string(),
});
export type GroupMember = z.infer<typeof groupMember>;

export const memoryGroup = z.object({
  id: groupId,
  name: z.string(),
  /** One line for the agents. Empty when the user left it out. */
  about: z.string(),
  /** YYYY-MM-DD */
  created: z.string(),
  members: z.array(groupMember),
});
export type MemoryGroup = z.infer<typeof memoryGroup>;

/** How agents and the user refer to a group entry: `example-sites/d1`. */
export function groupEntryRef(group: string, entryId: string): string {
  return `${group}/${entryId}`;
}

/** The parts of a group entry reference, or null when the text doesn't have that shape. */
export function parseGroupEntryRef(ref: string): { groupId: string; entryId: string } | null {
  const [group, entryId, ...rest] = ref.split("/");
  if (rest.length || !groupId.safeParse(group).success || !/^[dm][1-9][0-9]{0,5}$/.test(entryId ?? "")) return null;
  return { groupId: group, entryId };
}

// Entries

/** A group's entry. Both kinds have `applies` when it's only for some projects. */
export const groupEntry = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("memory"), entry: memoryEntry }),
  z.object({ kind: z.literal("decision"), entry: decisionEntry }),
]);
export type GroupEntry = z.infer<typeof groupEntry>;

/**
 * Stands for the text of an entry. An edit or delete sends back the one it was opened with, so it
 * can't overwrite a newer text. Dates don't count: "Still true" is no reason to look again.
 */
export function entryVersion({ kind, entry }: GroupEntry): string {
  const own = kind === "memory" ? [entry.type, entry.description, entry.body] : [entry.why, entry.details];
  const text = JSON.stringify([kind, entry.title, ...own, entry.applies].map((value) => value ?? ""));
  // cyrb53, a small public domain hash. The app has no node:crypto, and this is no secret.
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (b & 2097151) + (a >>> 0)).toString(36);
}

/** What the user shares, adds or edits. The server checks the lengths, so it can say what's wrong. */
export const groupDraft = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("memory"),
    title: z.string(),
    description: z.string(),
    type: z.enum(["context", "gotcha"]),
    body: z.string(),
    /** Null for all projects in the group. An empty text is refused. */
    applies: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("decision"),
    title: z.string(),
    why: z.string().nullable(),
    details: z.string().nullable(),
    applies: z.string().nullable(),
  }),
]);
export type GroupDraft = z.infer<typeof groupDraft>;

/** A project as the user sees it. Clones of one repo share a key and memory, so they are one row. */
const projectRow = z.object({
  key: z.string(),
  name: z.string(),
  /** One for each clone. Empty when Paseo doesn't have the project any more. */
  rootPaths: z.array(z.string()),
});

/** The projects that see a group's entries, sorted by name. Their number is the one to show. */
export const groupAudience = z.object({
  projects: z.array(projectRow),
  /** Send it back with a save, delete or undo, which then only runs if the list is still the same. */
  fingerprint: z.string(),
});
export type GroupAudience = z.infer<typeof groupAudience>;

// RPCs for a workspace. Each one only works for the group the workspace's project is in. Expected
// outcomes are results with a `status`. A rejected call is always an unexpected error.

/** The project isn't in that group any more, or the group is gone. Nothing was changed. */
const left = z.object({ status: z.literal("left") });
/** Nothing was changed. `message` is for the user. */
const refused = z.object({ status: z.literal("refused"), message: z.string() });
/** Nothing was changed. Show the new list and let the user confirm again with its fingerprint. */
const audienceChanged = z.object({ status: z.literal("audience-changed"), audience: groupAudience });
/** Nothing was changed, because the entry isn't the one with that version any more. Null when it's gone. */
const entryChanged = z.object({ status: z.literal("entry-changed"), current: groupEntry.nullable() });

const groupInfo = z.object({ id: groupId, name: z.string(), about: z.string() });
const inGroup = z.object({ workspaceId, groupId });
const entryId = z.union([z.string().regex(GROUP_NOTE_ID_PATTERN), decisionId]);
/** entryVersion of the entry the user has seen. Needed with an id: without it the entry counts as changed. */
const version = z.string().optional();

/** What an edit or delete did to the history. */
const writeReport = {
  /** False when the change is saved but can't be undone. Not set when the old text was erased. */
  undoSaved: z.boolean().optional(),
  /** Paths of files that may still have the old text, because erasing it there failed. */
  notErased: z.array(z.string()),
};

export const workspaceGroup = z.discriminatedUnion("status", [
  z.object({ status: z.literal("none") }),
  /** Paseo can't tell which group the project belongs to. */
  z.object({ status: z.literal("unclear") }),
  /** groups.json can't be read, so no project gets shared notes. */
  z.object({ status: z.literal("unavailable"), path: z.string() }),
  z.object({
    status: z.literal("member"),
    group: groupInfo,
    audience: groupAudience,
    /** Includes the project, group and any separator. */
    budget: memoryBudget.optional(),
    notes: z.discriminatedUnion("status", [
      z.object({
        status: z.literal("ready"),
        /** Sorted by type (context, gotcha), then newest `updated` first. */
        memories: z.array(memoryEntry),
        /** Newest first. */
        decisions: z.array(decisionEntry),
        /** Newest first. */
        recent: z.array(memoryChange),
        /** Ids of notes that need "Still true". */
        oldNotes: z.array(memoryId),
        /** How many entries a new session's prompt lists. Not set when it isn't known. */
        fit: z.object({ shown: z.number().int(), total: z.number().int() }).optional(),
      }),
      z.object({ status: z.literal("failed"), reason: z.string() }),
    ]),
  }),
]);
export type WorkspaceGroup = z.infer<typeof workspaceGroup>;

export const getWorkspaceGroupRpc = defineRpc({
  name: "group.get",
  input: z.object({ workspaceId, projectKey: z.string().optional() }),
  output: workspaceGroup,
});

export const checkGroupEntryRpc = defineRpc({
  name: "group.check",
  /** Without an id it's a new entry. */
  input: inGroup.extend({ id: entryId.optional(), version, draft: groupDraft }),
  output: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("ready"),
      /** The cleaned fields, to send with the save. */
      draft: groupDraft,
      /** The entry as agents read it, with `<group>/new` as the id of a new one. */
      text: z.string(),
      /** Its line in every session. */
      line: z.string(),
      audience: groupAudience,
      /** An entry of the group that looks like it. */
      similar: groupEntry.nullable(),
    }),
    entryChanged,
    left,
    refused,
  ]),
});

export const saveGroupEntryRpc = defineRpc({
  name: "group.save",
  /** Without an id it adds an entry. `erase` only matters for an edit. */
  input: inGroup.extend({
    id: entryId.optional(),
    version,
    draft: groupDraft,
    fingerprint: z.string(),
    erase: z.boolean().default(false),
  }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("saved"), item: groupEntry, ...writeReport }),
    entryChanged,
    audienceChanged,
    left,
    refused,
  ]),
});

export const deleteGroupEntryRpc = defineRpc({
  name: "group.delete-entry",
  input: inGroup.extend({ id: entryId, version, fingerprint: z.string(), erase: z.boolean().default(false) }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("deleted"), ...writeReport }),
    entryChanged,
    audienceChanged,
    left,
    refused,
  ]),
});

export const groupStillTrueRpc = defineRpc({
  name: "group.still-true",
  input: inGroup.extend({ id: z.string().regex(GROUP_NOTE_ID_PATTERN) }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("saved"), entry: memoryEntry, undoSaved: z.boolean().optional() }),
    left,
    refused,
  ]),
});

export const undoGroupChangeRpc = defineRpc({
  name: "group.undo",
  /** Undo can bring back text that new projects haven't seen, so it needs the fingerprint too. */
  input: inGroup.extend({ changeId, fingerprint: z.string() }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("undone"), message: z.string(), undoSaved: z.boolean().optional() }),
    audienceChanged,
    left,
    refused,
  ]),
});

// RPCs for the Groups settings screen. They show every group.

/** Totals for a group since `since` (YYYY-MM-DD). */
export const groupUsage = z.object({
  since: z.string(),
  newChats: z.number().int(),
  opened: z.number().int(),
  found: z.number().int(),
});
export type GroupUsage = z.infer<typeof groupUsage>;

const projectId = z.string().min(1);
const projectIds = z.array(projectId);

export const groupMemberRow = projectRow.extend({
  /**
   * `active`: sees the notes. `missing`: not in Paseo any more. `unclear`: another group has it too,
   * so its agents get no notes.
   */
  status: z.enum(["active", "missing", "unclear"]),
  /** Send all of them to keep this member, or to reconnect a missing one. */
  projectIds,
});
export type GroupMemberRow = z.infer<typeof groupMemberRow>;

export const groupCard = groupInfo.extend({
  created: z.string(),
  /** Send it back with an edit or reconnect. */
  revision: z.string(),
  members: z.array(groupMemberRow),
  /** Null when the notes can't be loaded, with the reason in `loadError`. */
  entryCount: z.number().int().nullable(),
  loadError: z.string().nullable(),
  usage: groupUsage.optional(),
});
export type GroupCard = z.infer<typeof groupCard>;

/** A project in the picker. */
export const groupProject = projectRow.extend({
  /** Every clone. Send all of them to add the project. */
  projectIds,
  /** Groups that have it. It can join a group when this is empty. More than one means it's unclear. */
  groups: z.array(z.object({ id: groupId, name: z.string() })),
});
export type GroupProject = z.infer<typeof groupProject>;

export const listGroupsRpc = defineRpc({
  name: "groups.list",
  input: z.object({}),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ready"), groups: z.array(groupCard), projects: z.array(groupProject) }),
    z.object({ status: z.literal("unavailable"), path: z.string() }),
  ]),
});

const groupSaved = z.object({ status: z.literal("saved"), id: groupId });
/** The group isn't what the form shows any more, or it's gone. Nothing was changed: list again. */
const groupChanged = z.object({ status: z.literal("changed"), message: z.string() });

/** The server checks these fields too, so it can say what's wrong. */
const groupFields = { name: z.string(), about: z.string(), projectIds };

export const createGroupRpc = defineRpc({
  name: "groups.create",
  input: z.object({ id: z.string(), ...groupFields }),
  output: z.discriminatedUnion("status", [groupSaved, refused]),
});

export const editGroupRpc = defineRpc({
  name: "groups.edit",
  /** `projectIds` is the whole new list. Who isn't on it leaves. */
  input: z.object({ id: groupId, revision: z.string(), ...groupFields }),
  output: z.discriminatedUnion("status", [groupSaved, groupChanged, refused]),
});

export const reconnectMemberRpc = defineRpc({
  name: "groups.reconnect",
  /** `from` are a missing member's projectIds, `to` the ones of the project that takes its place. */
  input: z.object({ id: groupId, revision: z.string(), from: projectIds.min(1), to: projectIds.min(1) }),
  output: z.discriminatedUnion("status", [groupSaved, groupChanged, refused]),
});

export const deleteGroupRpc = defineRpc({
  name: "groups.delete",
  input: z.object({ id: groupId }),
  output: z.discriminatedUnion("status", [
    /** `folderLeft` is the path of the group's folder when it couldn't be removed. */
    z.object({ status: z.literal("deleted"), folderLeft: z.string().nullable() }),
    refused,
  ]),
});

export const watchGroupsSubscription = defineSubscription({
  name: "groups.watch",
  input: z.object({}),
  event: z.object({ type: z.literal("changed") }),
});
