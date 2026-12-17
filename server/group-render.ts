/** The texts agents get for a group entry. The review step shows the user the same ones, so only build them here. */
import { APPLIES_MAX, groupEntryRef, type GroupEntry } from "../shared/groups";
import {
  INJECTED_DECISION_TITLE_MAX,
  INJECTED_DECISION_WHY_MAX,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_TITLE_MAX,
} from "../shared/memory";
import { oneLine, truncate } from "./format";
import { DETAILS_MARKER, isOldNote } from "./prompt";
import type { GroupRef } from "./store";

/** The id the review shows for an entry that isn't saved yet. */
export const NEW_ENTRY_ID = "new";

function lineText({ kind, entry }: GroupEntry): string {
  if (kind === "memory") {
    const description = truncate(oneLine(entry.description), MEMORY_DESCRIPTION_MAX);
    return `${truncate(oneLine(entry.title), MEMORY_TITLE_MAX)}${description ? `: ${description}` : ""}`;
  }
  const date = entry.date ? `${oneLine(entry.date)}: ` : "";
  const why = truncate(oneLine(entry.why ?? ""), INJECTED_DECISION_WHY_MAX);
  return `${date}${truncate(oneLine(entry.title), INJECTED_DECISION_TITLE_MAX)}${why ? ` (why: ${why})` : ""}`;
}

/** The entry's line in the group section of the prompt. */
export function groupIndexLine(group: GroupRef, item: GroupEntry, now: Date, id = item.entry.id): string {
  const applies = truncate(oneLine(item.entry.applies ?? ""), APPLIES_MAX);
  const details = item.kind === "memory" ? item.entry.body : item.entry.details;
  const old = item.kind === "memory" && isOldNote(item.entry, now);
  return [
    `- [${groupEntryRef(group.groupId, id)}] ${lineText(item)}`,
    applies ? ` (applies to: ${applies})` : "",
    details?.trim() ? DETAILS_MARKER : "",
    old ? ` (not confirmed since ${item.entry.updated.slice(0, 7)})` : "",
  ].join("");
}

/** The whole entry, as the read tool returns it for an id. */
export function groupEntryText(group: GroupRef, { kind, entry }: GroupEntry, id = entry.id): string {
  const lines = [`[${groupEntryRef(group.groupId, id)}] ${entry.title}`];
  const where = `group: ${group.name}${entry.applies ? `, applies to: ${entry.applies}` : ""}`;
  if (kind === "memory") {
    const meta = [`type: ${entry.type}`];
    if (entry.updated) meta.push(`updated: ${entry.updated}`);
    if (entry.created) meta.push(`created: ${entry.created}`);
    lines.push(meta.join(", "), where);
    if (entry.description) lines.push(`description: ${entry.description}`);
    lines.push("", entry.body || "(no body)");
    return lines.join("\n");
  }
  if (entry.why) lines.push(`why: ${entry.why}`);
  if (entry.date) lines.push(entry.date);
  lines.push(where);
  if (entry.details) lines.push("", entry.details);
  return lines.join("\n");
}
