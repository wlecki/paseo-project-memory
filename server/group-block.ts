import { createHash } from "node:crypto";
import {
  GROUP_ABOUT_MAX,
  GROUP_NAME_MAX,
  GROUP_SECTION_BYTES,
  groupEntryRef,
  type GroupEntry,
  type MemoryGroup,
} from "../shared/groups";
import { oneLine, sortDecisions, sortMemories, truncate, type MemoryDoc } from "./format";
import { groupIndexRow } from "./group-render";
import { GROUP_EMPTY, GROUP_RULES } from "./group-text";
import type { Block } from "./prompt";

type Heading = "Decisions:" | "Context:" | "Gotchas:";

interface GroupLine {
  heading: Heading;
  kind: "memory" | "decision";
  /** With the group: example-sites/d1. */
  id: string;
  /** Day of the last change, for the trim order. */
  date: string;
  number: number;
  text: string;
  shortened: boolean;
  /** UTF-8 size with the newline before it. */
  bytes: number;
}

type GroupInfo = Pick<MemoryGroup, "id" | "name" | "about">;

/** Size of a line with the newline before it. */
function lineBytes(text: string): number {
  return Buffer.byteLength(text, "utf8") + 1;
}

/** Every entry's line, in the order they are shown. */
function groupLines(group: GroupInfo, doc: MemoryDoc, now: Date): GroupLine[] {
  const ref = { groupId: group.id, name: group.name };
  const line = (heading: Heading, item: GroupEntry, date: string): GroupLine => {
    const { id } = item.entry;
    const { text, shortened } = groupIndexRow(ref, item, now);
    return { heading, kind: item.kind, id: groupEntryRef(group.id, id), date, number: Number(id.slice(1)), text, shortened, bytes: lineBytes(text) };
  };
  return [
    ...sortDecisions(doc.decisions).map((entry) => line("Decisions:", { kind: "decision", entry }, entry.date)),
    ...sortMemories(doc.memories).map((entry) =>
      line(entry.type === "gotcha" ? "Gotchas:" : "Context:", { kind: "memory", entry }, entry.updated),
    ),
  ];
}

function moreLine(count: number): string {
  return `- ${count} more not shown; call project_memory_read for them.`;
}

/**
 * How many of the newest entries fit, with their headings and the "more" line. The lines are
 * measured once, so a huge hand-edited group can't hold up a session open.
 */
function countFitting(byAge: GroupLine[], fixedBytes: number, limit: number): number {
  const headings = new Set<Heading>();
  let size = fixedBytes;
  let fitting = 0;
  for (const [index, line] of byAge.entries()) {
    if (!headings.has(line.heading)) size += lineBytes(line.heading);
    headings.add(line.heading);
    size += line.bytes;
    if (size > limit) break;
    const hidden = byAge.length - index - 1;
    if (size + (hidden ? lineBytes(moreLine(hidden)) : 0) <= limit) fitting = index + 1;
  }
  return fitting;
}

/**
 * The group's part of the system prompt, after the project block. `room` is what the project block
 * left of the budget. Over the limit, the oldest entries go first, whatever their type. When none
 * fits, two lines point to the read tool, and when those don't fit either the text is empty. A group
 * without entries gets its name, about line and one sentence, or nothing when that doesn't fit. Like
 * buildBlock, the sizes add up to the text's size.
 */
export function buildGroupSection(group: GroupInfo, doc: MemoryDoc, room: number, now: Date): Block {
  const limit = Math.min(GROUP_SECTION_BYTES, room);
  const lines = groupLines(group, doc, now);
  const title = `# Group memory: ${truncate(oneLine(group.name), GROUP_NAME_MAX)}`;
  const about = truncate(oneLine(group.about), GROUP_ABOUT_MAX);
  const intro = [title, ...(about ? [`About: ${about}`] : [])];
  if (!lines.length) {
    const text = [...intro, GROUP_EMPTY].join("\n");
    const size = Buffer.byteLength(text, "utf8");
    return size <= limit ? { text, entries: [], fixedBytes: size, leftOut: [] } : { text: "", entries: [], fixedBytes: 0, leftOut: [] };
  }
  const head = [...intro, GROUP_RULES].join("\n");
  // Newest first. A missing date counts as oldest.
  const byAge = [...lines].sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : b.number - a.number));
  const shown = new Set(byAge.slice(0, countFitting(byAge, Buffer.byteLength(head, "utf8"), limit)));
  const leftOut = lines.filter((line) => !shown.has(line)).map(({ id, kind }) => ({ id, kind }));

  if (!shown.size) {
    const pointer = `${title}\n${lines.length} shared notes, not shown for space; call project_memory_read for them.`;
    const size = Buffer.byteLength(pointer, "utf8");
    return size <= limit
      ? { text: pointer, entries: [], fixedBytes: size, leftOut }
      : { text: "", entries: [], fixedBytes: 0, leftOut };
  }

  const out = [head];
  const entries: Block["entries"] = [];
  let heading: Heading | null = null;
  for (const line of lines) {
    if (!shown.has(line)) continue;
    if (line.heading !== heading) out.push(line.heading);
    heading = line.heading;
    out.push(line.text);
    entries.push({ id: line.id, kind: line.kind, reason: "shared", bytes: line.bytes, ...(line.shortened && { shortened: true }) });
  }
  if (leftOut.length) out.push(moreLine(leftOut.length));
  const text = out.join("\n");
  const entryBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  return { text, entries, fixedBytes: Buffer.byteLength(text, "utf8") - entryBytes, leftOut };
}

/**
 * Hash of what the group section can show. Like contentHash it leaves out anything that depends on
 * the clock. It also ignores the members and how much fits: otherwise a stored pair being updated,
 * or a save in the project, would look like a group change.
 */
export function groupContentHash(group: GroupInfo, doc: MemoryDoc): string {
  const byId = (a: unknown[], b: unknown[]) => (String(a[0]) < String(b[0]) ? -1 : 1);
  const notes = doc.memories
    .map((note) => [note.id, note.type, note.title, note.description, note.body.trim() !== "", note.applies ?? ""])
    .sort(byId);
  const decisions = doc.decisions
    .map((decision) => [decision.id, decision.title, decision.why ?? "", decision.date, !!decision.details?.trim(), decision.applies ?? ""])
    .sort(byId);
  return createHash("sha256").update(JSON.stringify([group.id, group.name, group.about, notes, decisions])).digest("hex");
}
