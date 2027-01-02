import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const PLUGIN_ID = "project-memory";
export const TIMELINE_KIND = "project-memory-change";
/** v2 rows carry memory or decision changes; v1 rows (rules era) are no longer rendered. */
export const TIMELINE_VERSION = 2;

// Limits (see DESIGN.md).
/** The always-loaded block may not grow past this many bytes (UTF-8). */
export const INJECT_BUDGET_BYTES = 12 * 1024;
/** Serialized Markdown in one project or group. */
export const PROJECT_MAX_BYTES = 64 * 1024;
export const MEMORY_TITLE_MAX = 80;
export const MEMORY_DESCRIPTION_MAX = 200;
export const MEMORY_BODY_MAX = 2 * 1024;
export const DECISION_TITLE_MAX = 200;
export const DECISION_WHY_MAX = 240;
export const DECISION_DETAILS_MAX = 1024;
/** Status memories updated less than this many days ago are fresh. */
export const FRESH_STATUS_DAYS = 7;
/**
 * Status memories up to this many days old are unconfirmed: eligible for expansion, with a note to
 * check them. Older ones are stale and only listed in the index.
 */
export const STALE_STATUS_DAYS = 30;
/**
 * Context and gotcha memories not updated for more than this many days get "not confirmed since"
 * and their month on their index line, and show up in the panel's Review list. They are never
 * hidden for age.
 */
export const OLD_NOTE_DAYS = 90;
/** At most this many status bodies in the block, fresh ones first. */
export const FRESH_STATUS_MAX = 3;
/** A status body is cut at this many bytes (UTF-8) in the block. */
export const FRESH_STATUS_INJECT_MAX = 1536;
/** Newest active decisions shown with their why. Older ones get title-only lines while there is room. */
export const INJECTED_DECISIONS = 15;
/** At most this many title-only lines for older decisions, and at most this many bytes of them. */
export const INJECTED_TAIL_MAX = 15;
export const INJECTED_TAIL_BYTES = 1536;
export const INJECTED_DECISION_TITLE_MAX = 140;
/** A decision's why is cut at this many characters in the block. */
export const INJECTED_DECISION_WHY_MAX = 160;
/** How many changes the change log keeps per project. */
export const MAX_LOG_ENTRIES = 50;

export const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const DECISION_ID_PATTERN = /^d[1-9][0-9]{0,5}$/;
/** Memory ids are kebab-case slugs; they are also the file names. */
export const MEMORY_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MEMORY_ID_MAX = 60;
export const CHANGE_ID_PATTERN = /^chg_[a-z0-9]{6,40}$/;

export const workspaceId = z.string().regex(WORKSPACE_ID_PATTERN);
export const decisionId = z.string().regex(DECISION_ID_PATTERN);
export const memoryId = z.string().max(MEMORY_ID_MAX).regex(MEMORY_ID_PATTERN);
export const changeId = z.string().regex(CHANGE_ID_PATTERN);

export const memoryType = z.enum(["context", "status", "gotcha"]);
export type MemoryType = z.infer<typeof memoryType>;

export const entryKind = z.enum(["memory", "decision"]);
export type EntryKind = z.infer<typeof entryKind>;

export const memoryEntry = z.object({
  id: memoryId,
  type: memoryType,
  title: z.string(),
  description: z.string(),
  body: z.string(),
  /** YYYY-MM-DD of the last change, or of the last "Still true". Empty until the first write. */
  updated: z.string(),
  created: z.string(),
  /** Agent label like 'claude agent "Fix login"', or "user". */
  by: z.string().nullable(),
  /**
   * Group entries only: where it applies, when that isn't every project in the group. Absent
   * otherwise, never null, and last: Undo compares entries as JSON with the ones in older logs.
   */
  applies: z.string().optional(),
});
export type MemoryEntry = z.infer<typeof memoryEntry>;

export const decisionEntry = z.object({
  id: decisionId,
  title: z.string(),
  why: z.string().nullable(),
  details: z.string().nullable(),
  /** YYYY-MM-DD. Empty until the first write for hand-written entries. */
  date: z.string(),
  by: z.string().nullable(),
  supersedes: z.array(decisionId),
  /** Set when a newer decision replaced this one. Inactive when set. */
  supersededBy: decisionId.nullable(),
  /** Group entries only, same rules as in memoryEntry. */
  applies: z.string().optional(),
});
export type DecisionEntry = z.infer<typeof decisionEntry>;

/** `still-true` resets a memory's age (`updated`) without changing its content. */
export const changeAction = z.enum(["add", "update", "delete", "still-true", "undo"]);
export type ChangeAction = z.infer<typeof changeAction>;

export const memoryChange = z.object({
  id: changeId,
  at: z.string(),
  action: changeAction,
  kind: entryKind,
  /** A memory id or a decision id, depending on `kind`. */
  entryId: z.string(),
  title: z.string(),
  agentId: z.string().nullable(),
  agentTitle: z.string().nullable(),
  undone: z.boolean(),
});
export type MemoryChange = z.infer<typeof memoryChange>;

export const projectInfo = z.object({
  key: z.string(),
  name: z.string(),
  /** The project's memory folder on the daemon machine. */
  folder: z.string(),
});
export type ProjectInfo = z.infer<typeof projectInfo>;

export const memoryBudget = z.object({
  usedBytes: z.number(),
  limitBytes: z.number(),
  storedBytes: z.number(),
  storageLimitBytes: z.number(),
  shortened: z.number(),
  omitted: z.number(),
});
export type MemoryBudget = z.infer<typeof memoryBudget>;

export const memorySnapshot = z.object({
  project: projectInfo,
  split: z.object({ count: z.number().int().positive(), folder: z.string() }).nullish(),
  /** Sorted by type (status, context, gotcha), then newest `updated` first. */
  memories: z.array(memoryEntry),
  /** Newest first, superseded ones included. */
  decisions: z.array(decisionEntry),
  /** Newest first. */
  recent: z.array(memoryChange),
  /** Project only. The group query supplies the combined size for members. */
  budget: memoryBudget,
  /** Ids of status memories FRESH_STATUS_DAYS or more old (or without a date), for the Review list. */
  staleStatus: z.array(memoryId),
  /**
   * The part of `staleStatus` that is not older than STALE_STATUS_DAYS: still eligible for expansion for
   * agents, but not confirmed for a while. The rest of `staleStatus` is stale.
   */
  unconfirmedStatus: z.array(memoryId).default([]),
  /**
   * Ids of context and gotcha memories updated more than OLD_NOTE_DAYS ago, for the Review list.
   * Memories without a readable date are left out.
   */
  oldNotes: z.array(memoryId).default([]),
  /** False when the session hook skips this project (rollout switches). The panel still works. */
  hookEnabled: z.boolean(),
});
export type MemorySnapshot = z.infer<typeof memorySnapshot>;

/**
 * Why a workspace has no project memory. `no-project`: Paseo says it belongs to no project.
 * `workspace-missing`: Paseo doesn't list it for the plugin, which is also what Paseo 0.22 does with
 * a workspace that has no project. `project-missing`: its project can't be matched to a key.
 */
export const unavailableReason = z.enum(["no-project", "workspace-missing", "project-missing"]);
export type UnavailableReason = z.infer<typeof unavailableReason>;

/**
 * What the panel gets for a workspace: its memory, or why there is none. That is an answer and not
 * an error, so the panel replaces the notes it had instead of keeping them under an error line.
 * The memory itself has the same fields as before, so older rows and tests read it unchanged.
 */
export const memoryState = z.union([memorySnapshot, z.object({ unavailable: unavailableReason })]);
export type MemoryState = z.infer<typeof memoryState>;

/** Why an entry is in the block. The panel has a label for each. */
export const blockReason = z.enum([
  /** Recent status, in full. */
  "status-full",
  /** Recent status, cut at FRESH_STATUS_INJECT_MAX. */
  "status-cut",
  "status-short",
  "status-collapsed",
  "index-compact",
  /** A line in the memory index. */
  "index",
  /** One of the newest decisions, with its why if it has one. */
  "decision",
  /** One of the newest decisions, with its why left out for space. */
  "decision-why-dropped",
  /** An older decision, title only. */
  "decision-title",
  /** A line in the group section. Its id has the group: example-sites/d1. */
  "shared",
]);
export type BlockReason = z.infer<typeof blockReason>;

const leftOutEntry = z.object({
  kind: entryKind,
  /** A memory id or a decision id, depending on `kind`. For a group entry the full example-sites/d1. */
  id: z.string(),
});
export type LeftOutEntry = z.infer<typeof leftOutEntry>;

const blockEntry = leftOutEntry.extend({ reason: blockReason, bytes: z.number(), shortened: z.boolean().optional() });
export type BlockEntry = z.infer<typeof blockEntry>;

/**
 * `current`: opened with today's memory, or it made the changes since. `outdated`: opened with
 * other memory. `tools-only`: the provider may ignore added instructions. `unknown`: the plugin
 * can't tell what the session was opened with.
 */
export const sessionState = z.enum(["current", "outdated", "tools-only", "unknown"]);
export type SessionState = z.infer<typeof sessionState>;

const openSession = z.object({
  agentId: z.string(),
  title: z.string().nullable(),
  provider: z.string(),
  state: sessionState,
});
export type OpenSession = z.infer<typeof openSession>;

/** What agents in a workspace's project see. */
export const memoryPreview = z.object({
  projectName: z.string(),
  projectKey: z.string(),
  budget: memoryBudget.optional(),
  /** True when rollout.json leaves the project out. Agents get nothing, so the rest is empty. */
  leftOutByRollout: z.boolean(),
  /**
   * Why the memory couldn't load, or null. `prompt` then has the one line agents get instead, or
   * is empty when they get no line either.
   */
  loadError: z.string().nullable(),
  /** The texts a new session gets in its system prompt, one per part. */
  prompt: z.array(z.string()),
  /** Entries in the prompt, in order. Their bytes plus `fixedBytes` include the blank line between parts. */
  entries: z.array(blockEntry),
  fixedBytes: z.number(),
  /** Entries left out of the prompt for space. */
  leftOut: z.array(leftOutEntry),
  /** What the read tool returns without arguments. */
  toolsText: z.string(),
  /** Open sessions in the project, without background agents. Null when they couldn't be listed. */
  sessions: z.array(openSession).nullable(),
});
export type MemoryPreview = z.infer<typeof memoryPreview>;

/**
 * The key of the project whose notes the client showed when the user opened the preview or made a change. The server
 * refuses the change when the workspace's project has another key by then. Older clients send none.
 */
const seenProjectKey = z.string().min(1).max(4096).optional();

export const previewRpc = defineRpc({
  name: "memory.preview",
  input: z.object({ workspaceId, projectKey: seenProjectKey }),
  output: memoryPreview,
});

export const getMemoryRpc = defineRpc({
  name: "memory.get",
  input: z.object({ workspaceId }),
  output: memoryState,
});

export const updateMemoryRpc = defineRpc({
  name: "memory.update-memory",
  input: z.object({
    workspaceId,
    projectKey: seenProjectKey,
    id: memoryId,
    title: z.string().min(1).max(MEMORY_TITLE_MAX),
    description: z.string().min(1).max(MEMORY_DESCRIPTION_MAX),
    type: memoryType,
    body: z.string().max(MEMORY_BODY_MAX),
    /** Set when the edit comes from a chat row, so the server refreshes that row too. */
    fromChangeId: changeId.optional(),
  }),
  output: z.object({ entry: memoryEntry, undoSaved: z.boolean().optional() }),
});

export const updateDecisionRpc = defineRpc({
  name: "memory.update-decision",
  input: z.object({
    workspaceId,
    projectKey: seenProjectKey,
    id: decisionId,
    title: z.string().min(1).max(DECISION_TITLE_MAX),
    why: z.string().max(DECISION_WHY_MAX).nullable(),
    details: z.string().max(DECISION_DETAILS_MAX).nullable(),
    fromChangeId: changeId.optional(),
  }),
  output: z.object({ entry: decisionEntry, undoSaved: z.boolean().optional() }),
});

export const deleteEntryRpc = defineRpc({
  name: "memory.delete",
  input: z.object({ workspaceId, projectKey: seenProjectKey, kind: entryKind, id: z.string() }),
  output: z.object({ deleted: z.boolean(), undoSaved: z.boolean().optional() }),
});

export const stillTrueRpc = defineRpc({
  name: "memory.still-true",
  input: z.object({ workspaceId, projectKey: seenProjectKey, id: memoryId }),
  output: z.object({ entry: memoryEntry, undoSaved: z.boolean().optional() }),
});

export const undoChangeRpc = defineRpc({
  name: "memory.undo",
  input: z.object({ workspaceId, projectKey: seenProjectKey, changeId }),
  output: z.object({ undone: z.boolean(), message: z.string(), undoSaved: z.boolean().optional() }),
});

export const openFolderRpc = defineRpc({
  name: "memory.open-folder",
  input: z.object({ workspaceId, old: z.boolean().optional() }),
  output: z.object({ path: z.string() }),
});

export const watchMemorySubscription = defineSubscription({
  name: "memory.watch",
  input: z.object({ workspaceId }),
  event: z.object({ type: z.literal("changed") }),
});

/** Data of the chat row an agent write adds to that agent's chat. */
export const timelineRowData = z.object({
  workspaceId,
  changeId,
  action: changeAction,
  kind: entryKind,
  entryId: z.string(),
  /** Memory type, for memory rows. */
  memoryType: memoryType.nullable(),
  title: z.string(),
  /** Memory description or decision why. */
  summary: z.string().nullable(),
  /** Decision ids this change superseded. */
  replaced: z.array(z.string()),
  projectName: z.string(),
  undoSaved: z.boolean().optional(),
  /**
   * True when the project was in a group at the time of the save, so the row can offer to share the
   * entry. It never says which group. Absent otherwise, as in rows from before groups.
   */
  canShare: z.boolean().optional(),
  undone: z.boolean(),
});
export type TimelineRowData = z.infer<typeof timelineRowData>;
