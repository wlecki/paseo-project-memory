/**
 * Texts and steps of the group section and the share, add and edit dialog. No React Native here, so
 * tests/group-panel.ts can run it.
 */
import type { RpcOutput } from "@getpaseo/plugin";
import {
  entryVersion,
  groupEntryRef,
  type GroupAudience,
  type GroupDraft,
  type GroupEntry,
  type WorkspaceGroup,
  type checkGroupEntryRpc,
  type deleteGroupEntryRpc,
  type saveGroupEntryRpc,
} from "../shared/groups";
import type { DecisionEntry, EntryKind, MemoryEntry, TimelineRowData } from "../shared/memory";

// Projects

type Projects = GroupAudience["projects"];

function countProjects(count: number): string {
  return count === 1 ? "1 project" : `${count} projects`;
}

/** Project names, with the path only where two projects have the same name. */
export function projectLabels(projects: Projects): string[] {
  return projects.map(({ name, rootPaths }) => {
    if (projects.filter((other) => other.name === name).length < 2) return name;
    return `${name} (${rootPaths.length ? rootPaths.join(", ") : "not in Paseo any more"})`;
  });
}

export function seeText(projects: Projects): string {
  return `${countProjects(projects.length)} ${projects.length === 1 ? "sees" : "see"} these notes.`;
}

export function willSeeText(projects: Projects): string {
  return `${countProjects(projects.length)} will see it: ${projectLabels(projects).join(", ")}`;
}

export function stopSeeingText(projects: Projects): string {
  return `${countProjects(projects.length)} ${projects.length === 1 ? "stops" : "stop"} seeing it.`;
}

/** Null when every note is in the prompt. */
export function fitText(fit: { shown: number; total: number } | undefined): string | null {
  if (!fit || fit.shown >= fit.total) return null;
  const { shown, total } = fit;
  const rest = total - shown;
  const tail = `Agents find ${shown ? `the other ${rest}` : rest === 1 ? "it" : "them"} only with the read tool.`;
  return `${shown} of ${total} ${total === 1 ? "note fits" : "notes fit"} in the prompt. ${tail}`;
}

/** Why there are no shared notes, for the states that aren't an error. Null for a member. */
export function noGroupText(state: WorkspaceGroup): string | null {
  switch (state.status) {
    case "none":
      return "Not in a group. Groups share notes between projects.";
    case "unclear":
      return "Paseo can't tell which group this project belongs to, so its agents get no shared notes.";
    case "unavailable":
      return `The group list can't be read, so no project gets shared notes: ${state.path}`;
    case "member":
      return null;
  }
}

// Entries

/** Status notes and replaced decisions are only about their own project. */
export function canShareEntry(item: GroupEntry): boolean {
  return item.kind === "memory" ? item.entry.type !== "status" : item.entry.supersededBy === null;
}

/**
 * Whether a chat row shows "Share with group". An edit can turn its note into a status note after
 * the server set `canShare`. The row hides its buttons itself once the change is undone.
 */
export function rowCanShare(row: TimelineRowData): boolean {
  return row.canShare === true && (row.action === "add" || row.action === "update") && row.memoryType !== "status";
}

/** The current text of a chat row's entry, or why it can't be shared. */
export function rowEntry(
  kind: EntryKind,
  id: string,
  entries: { memories: MemoryEntry[]; decisions: DecisionEntry[] },
): GroupEntry | string {
  let item: GroupEntry;
  if (kind === "memory") {
    const entry = entries.memories.find((memory) => memory.id === id);
    if (!entry) return "This memory no longer exists.";
    item = { kind, entry };
  } else {
    const entry = entries.decisions.find((decision) => decision.id === id);
    if (!entry) return "This decision no longer exists.";
    item = { kind, entry };
  }
  if (canShareEntry(item)) return item;
  return kind === "memory" ? "Status notes can't be shared." : "A newer decision replaced this one, so it can't be shared.";
}

/** "example-sites/m1 · gotcha · applies to: sites that use the product feed" */
export function entryMeta(groupId: string, { kind, entry }: GroupEntry): string {
  return [
    groupEntryRef(groupId, entry.id),
    kind === "memory" ? entry.type : entry.date,
    entry.applies ? `applies to: ${entry.applies}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The whole text of an entry, to compare with what the user typed. */
export function currentText({ kind, entry }: GroupEntry): string {
  const summary = kind === "memory" ? entry.description : entry.why;
  const body = kind === "memory" ? entry.body : entry.details;
  return [entry.title, summary, body ? `\n${body}` : ""].filter(Boolean).join("\n");
}

/**
 * Why a shared decision's original can't be deleted: the ones it replaced would count again, also
 * for agents. Null when it can be.
 */
export function keepsOriginalText({ kind, entry }: GroupEntry): string | null {
  if (kind === "memory" || !entry.supersedes.length) return null;
  return `The original stays, because it replaced ${entry.supersedes.join(", ")}.`;
}

/** The panel's data with an entry that was just saved, so Edit doesn't open the old text until it loads again. */
export function withSaved(data: WorkspaceGroup | undefined, groupId: string, item: GroupEntry): WorkspaceGroup | undefined {
  if (data?.status !== "member" || data.group.id !== groupId || data.notes.status !== "ready") return data;
  const put = <T extends { id: string }>(entries: T[], saved: T) =>
    entries.some(({ id }) => id === saved.id) ? entries.map((entry) => (entry.id === saved.id ? saved : entry)) : [saved, ...entries];
  const { memories, decisions } = data.notes;
  const changed = item.kind === "memory" ? { memories: put(memories, item.entry) } : { decisions: put(decisions, item.entry) };
  return { ...data, notes: { ...data.notes, ...changed } };
}

// The form

export interface EntryForm {
  kind: EntryKind;
  title: string;
  /** A note's description or a decision's why. */
  summary: string;
  type: "context" | "gotcha";
  /** A note's body or a decision's details. */
  body: string;
  /** Null until the user picks one. A new entry never starts with a choice. */
  scope: "all" | "some" | null;
  applies: string;
}

export const EMPTY_FORM: EntryForm = {
  kind: "memory",
  title: "",
  summary: "",
  type: "context",
  body: "",
  scope: null,
  applies: "",
};

/** The form for a copy of a project's entry. Only the texts come along, so nothing says where it's from. */
export function shareForm(item: GroupEntry): EntryForm {
  const { kind, entry } = item;
  return kind === "memory"
    ? { ...EMPTY_FORM, title: entry.title, summary: entry.description, type: entry.type === "gotcha" ? "gotcha" : "context", body: entry.body }
    : { ...EMPTY_FORM, kind, title: entry.title, summary: entry.why ?? "", body: entry.details ?? "" };
}

export function editForm(item: GroupEntry): EntryForm {
  const { applies } = item.entry;
  return { ...shareForm(item), scope: applies ? "some" : "all", applies: applies ?? "" };
}

export function canReview(form: EntryForm): boolean {
  if (!form.title.trim() || (form.kind === "memory" && !form.summary.trim())) return false;
  return form.scope === "all" || (form.scope === "some" && !!form.applies.trim());
}

/** What to check. Null while the form isn't complete. */
export function draftOf(form: EntryForm): GroupDraft | null {
  if (!canReview(form)) return null;
  const { kind, title, summary, type, body } = form;
  const applies = form.scope === "some" ? form.applies : null;
  return kind === "memory"
    ? { kind, title, description: summary, type, body, applies }
    : { kind, title, why: summary.trim() ? summary : null, details: body.trim() ? body : null, applies };
}

// The dialog

export type DialogMode = "share" | "add" | "edit";

/** Button labels and the verb for the "check it again" message. */
export const DIALOG_WORDS: Record<DialogMode, { save: string; busy: string; anyway: string; again: string }> = {
  share: { save: "Share", busy: "Sharing…", anyway: "Share anyway", again: "share" },
  add: { save: "Add", busy: "Adding…", anyway: "Add anyway", again: "add it" },
  edit: { save: "Save", busy: "Saving…", anyway: "Save anyway", again: "save" },
};

export const SAVE_FAILED = "Could not save. Your text is still here.";

export function listChangedText(verb: string): string {
  return `The list of projects changed. Check it again before you ${verb}.`;
}

/** The list of projects changed at an Undo, and the panel shows the new one. */
export interface ListNotice {
  /** The list the notice is about. */
  fingerprint: string;
  /** When it came up, in ms. */
  at: number;
}

/** Long enough to read the notice. Data often loads again right after the list changed. */
const NOTICE_MS = 3_000;

/** The notice after the panel's data loaded: gone once the user could see that list. */
export function noticeAfterLoad(notice: ListNotice | null, fingerprint: string | undefined, loadedAt: number): ListNotice | null {
  if (!notice || fingerprint === undefined) return null;
  if (notice.fingerprint !== fingerprint) return { fingerprint, at: loadedAt };
  return loadedAt - notice.at < NOTICE_MS ? notice : null;
}

export function entryChangedText(current: GroupEntry | null, action: "save" | "delete"): string {
  if (current) {
    return `This entry changed since you opened it. Check the current text before you ${action === "save" ? "save" : "delete it"}.`;
  }
  return `This entry was deleted meanwhile. ${action === "save" ? "Nothing was saved." : "There is nothing left to delete."}`;
}

export function leftText(done: "saved" | "deleted" | "changed"): string {
  return `This project isn't in that group any more. Nothing was ${done}.`;
}

type CheckResult = RpcOutput<typeof checkGroupEntryRpc>;
type SaveResult = RpcOutput<typeof saveGroupEntryRpc>;
type DeleteResult = RpcOutput<typeof deleteGroupEntryRpc>;
type Review = Extract<CheckResult, { status: "ready" }>;

export interface DialogState {
  step: "text" | "review" | "done";
  form: EntryForm;
  /** The form as it was opened, to tell whether the user typed anything. */
  initial: EntryForm;
  /** Of the entry text the user has seen. A save only goes through while the entry still has it. Not set for a new entry. */
  version: string | undefined;
  /** The entry's text when it changed since the dialog opened, to show next to the form. */
  current: GroupEntry | null;
  /** Also erase the old text. Only for an edit. */
  erase: boolean;
  /** What the server checked. A save sends this, never the form. */
  review: Review | null;
  problem: string | null;
  /** Set on the last step. */
  saved: { ref: string; undoSaved: boolean; notErased: string[] } | null;
  busy: "checking" | "saving" | "deleting" | null;
}

export function startDialog(form: EntryForm, version?: string): DialogState {
  return {
    step: "text", form, initial: form, version, current: null, erase: false, review: null, problem: null, saved: null, busy: null,
  };
}

function isUntouched({ form, initial, erase }: DialogState): boolean {
  return !erase && JSON.stringify(form) === JSON.stringify(initial);
}

/**
 * Opens a dialog again with its draft. Without changes in it, the entry's current text is better.
 * A draft keeps its version, so a change since then still shows up.
 */
export function reopenDialog(previous: DialogState | undefined, fresh: EntryForm, version?: string): DialogState {
  if (previous?.busy) return previous;
  if (!previous || previous.step === "done" || isUntouched(previous)) return startDialog(fresh, version);
  return { ...previous, step: "text", review: null, problem: null };
}

/** Back to the form with what the user typed, and the current text next to it. The next save is for that one. */
function afterEntryChanged(state: DialogState, current: GroupEntry | null): DialogState {
  return {
    ...state,
    step: "text",
    busy: null,
    review: null,
    problem: entryChangedText(current, "save"),
    current,
    version: current ? entryVersion(current) : state.version,
  };
}

/** Replaces what the user typed with the entry's current text. */
export function loadCurrent(state: DialogState): DialogState {
  if (!state.current) return state;
  const form = editForm(state.current);
  return { ...state, form, initial: form, current: null, problem: null };
}

export function afterCheck(state: DialogState, result: CheckResult): DialogState {
  const idle = { ...state, busy: null, problem: null };
  if (result.status === "ready") return { ...idle, step: "review", review: result };
  if (result.status === "entry-changed") return afterEntryChanged(state, result.current);
  return { ...idle, step: "text", review: null, problem: result.status === "left" ? leftText("saved") : result.message };
}

export function afterSave(state: DialogState, mode: DialogMode, groupId: string, result: SaveResult): DialogState {
  const idle = { ...state, busy: null, problem: null };
  switch (result.status) {
    case "saved":
      return {
        ...idle,
        step: "done",
        saved: {
          ref: groupEntryRef(groupId, result.item.entry.id),
          undoSaved: result.undoSaved !== false,
          notErased: result.notErased,
        },
      };
    case "audience-changed":
      // The next press sends the new fingerprint, after the user saw the new list.
      return {
        ...idle,
        review: state.review && { ...state.review, audience: result.audience },
        problem: listChangedText(DIALOG_WORDS[mode].again),
      };
    case "entry-changed":
      return afterEntryChanged(state, result.current);
    case "left":
      return { ...idle, problem: leftText("saved") };
    case "refused":
      return { ...idle, problem: result.message };
  }
}

/** The message after a save, for a toast. A warning when something about it went wrong. */
export function savedText(mode: DialogMode, saved: NonNullable<DialogState["saved"]>): { text: string; warning: boolean } {
  if (saved.notErased.length) return { text: `${notErasedText(saved.notErased)} ${saved.notErased.join(", ")}`, warning: true };
  if (!saved.undoSaved) return { text: "Change saved, but it can't be undone.", warning: true };
  const verb = { share: "Shared as", add: "Added", edit: "Saved" }[mode];
  return { text: `${verb} ${saved.ref}`, warning: false };
}

export function notErasedText(paths: string[]): string {
  return `The old text couldn't be erased everywhere. It may still be in ${paths.length === 1 ? "this file" : "these files"}:`;
}

// Deleting

export interface DeleteState {
  /** The entry as the user sees it in the dialog. */
  item: GroupEntry;
  audience: GroupAudience;
  erase: boolean;
  problem: string | null;
  /** Set when it's deleted but these files may still have the text. */
  notErased: string[] | null;
  /** Set when the dialog can close. */
  message: { text: string; warning: boolean } | null;
}

export function startDelete(item: GroupEntry, audience: GroupAudience): DeleteState {
  return { item, audience, erase: false, problem: null, notErased: null, message: null };
}

export function afterDelete(state: DeleteState, ref: string, result: DeleteResult): DeleteState {
  switch (result.status) {
    case "deleted": {
      if (result.notErased.length) return { ...state, problem: null, notErased: result.notErased };
      const message = state.erase
        ? { text: `Deleted ${ref} and its old text.`, warning: false }
        : result.undoSaved === false
          ? { text: "Change saved, but it can't be undone.", warning: true }
          : { text: `Deleted ${ref}. Undo it under Recent group changes.`, warning: false };
      return { ...state, problem: null, message };
    }
    case "audience-changed":
      return { ...state, audience: result.audience, problem: listChangedText("delete") };
    case "entry-changed":
      return { ...state, item: result.current ?? state.item, problem: entryChangedText(result.current, "delete") };
    case "left":
      return { ...state, problem: leftText("deleted") };
    case "refused":
      return { ...state, problem: result.message };
  }
}
