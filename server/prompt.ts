import { createHash } from "node:crypto";
import {
  FRESH_STATUS_DAYS,
  FRESH_STATUS_INJECT_MAX,
  FRESH_STATUS_MAX,
  INJECTED_DECISIONS,
  INJECTED_DECISION_TITLE_MAX,
  INJECTED_DECISION_WHY_MAX,
  INJECTED_TAIL_BYTES,
  INJECTED_TAIL_MAX,
  INJECT_BUDGET_BYTES,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_TITLE_MAX,
  OLD_NOTE_DAYS,
  STALE_STATUS_DAYS,
  type BlockEntry,
  type DecisionEntry,
  type LeftOutEntry,
  type MemoryEntry,
  type MemoryType,
} from "../shared/memory";
import type { SavePolicy } from "../shared/settings";
import {
  addDays,
  ageInDays,
  oneLine,
  sortDecisions,
  sortMemories,
  truncate,
  truncateBytes,
  type MemoryDoc,
} from "./format";

/**
 * How current a status memory is. Fresh: updated less than FRESH_STATUS_DAYS ago. Unconfirmed:
 * up to STALE_STATUS_DAYS old, still eligible for expansion. Stale: older, or without a readable date.
 */
export type StatusAge = "fresh" | "unconfirmed" | "stale";

/** Null for memories that aren't status. */
export function statusAge(memory: MemoryEntry, now: Date): StatusAge | null {
  if (memory.type !== "status") return null;
  const age = ageInDays(memory.updated, now);
  if (age === null) return "stale";
  if (age < FRESH_STATUS_DAYS) return "fresh";
  return age <= STALE_STATUS_DAYS ? "unconfirmed" : "stale";
}

export function isFresh(memory: MemoryEntry, now: Date): boolean {
  return statusAge(memory, now) === "fresh";
}

/** Status memories for the Review list: not fresh (unconfirmed or stale). */
export function staleStatusIds(doc: MemoryDoc, now: Date): string[] {
  return sortMemories(doc.memories)
    .filter((memory) => memory.type === "status" && !isFresh(memory, now))
    .map((memory) => memory.id);
}

/** Status memories that are unconfirmed but not stale yet. */
export function unconfirmedStatusIds(doc: MemoryDoc, now: Date): string[] {
  return sortMemories(doc.memories)
    .filter((memory) => statusAge(memory, now) === "unconfirmed")
    .map((memory) => memory.id);
}

/** Match a complete folder name, allowing spaces in place of slug separators. */
function matchesWorkspace(memory: MemoryEntry, hint?: string): boolean {
  if (!hint) return false;
  const words = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const phrase = words(hint);
  return phrase.length >= 3 && /\p{L}/u.test(phrase) &&
    [memory.id, memory.title, memory.description].some((field) => ` ${words(field)} `.includes(` ${phrase} `));
}

function ageText(memory: MemoryEntry, now: Date): string {
  const age = ageInDays(memory.updated, now);
  if (age === null) return "date unknown";
  if (statusAge(memory, now) === "unconfirmed") return `not confirmed for ${age} days, check before relying on it`;
  if (age <= 0) return "updated today";
  if (age === 1) return "updated yesterday";
  return `updated ${age} days ago`;
}

/** Index marker for a status memory that isn't fresh. */
function statusMarker(memory: MemoryEntry, now: Date): string {
  const state = statusAge(memory, now);
  if (state === "unconfirmed") return ` (not confirmed for ${ageInDays(memory.updated, now)} days)`;
  if (state !== "stale") return "";
  if (ageInDays(memory.updated, now) === null) return " (stale, no date)";
  return ` (stale since ${addDays(memory.updated, STALE_STATUS_DAYS + 1)})`;
}

export const POLICY: Record<SavePolicy, string> = {
  careful:
    "Save policy (careful): decisions only when the user settles one. Context: what the user " +
    "states, plus facts you verified that a future agent needs. Status: the state of work the " +
    "user gave you, when you stop halfway. Gotcha: your own findings, only if verified (you hit " +
    "the problem, it's not a guess) and a future agent would waste time or break something " +
    "without it.",
  liberal:
    "Save policy (liberal): save anything you judge useful for future agents in this project, " +
    "as a decision, context, status or gotcha memory.",
};

/** The one policy line in the block. The save tool description has the rest. */
const POLICY_LINE: Record<SavePolicy, string> = {
  careful:
    "Save policy: careful. Save decisions the user settles, facts you verified, the state of unfinished " +
    "work when you stop, and gotchas you actually hit.",
  liberal: "Save policy: liberal. Save anything you judge useful for future agents in this project.",
};

const OVERRIDE = "The user's current instructions override this memory.";
const RULES =
  "Rules (how to build, test, commit, deploy, write code) don't go here: add them to the project's " +
  "AGENTS.md. If there is none, create it, and for Claude Code also a CLAUDE.md that contains `@AGENTS.md`.";
const SECRETS = "Never save secrets, passwords, tokens or other credentials.";

/**
 * What to save and how to keep it, in full. Goes at the end of a plain project_memory_read. The
 * save tool's description has the policy and a shorter version of the rest.
 */
export function savePolicyText(policy: SavePolicy): string {
  return [
    POLICY[policy],
    "Don't save what's already in AGENTS.md, CLAUDE.md or your global instructions, or anything",
    "that isn't specific to this project. Give memories a short name of 2 to 5 words as the title",
    "(it becomes the id) and put the fact in the description.",
    "If the project keeps its own decision records (for example docs/decisions, ADRs, or notes",
    "linked from AGENTS.md), write the decision there and don't save it here too. Save here only",
    "decisions the project has no place for.",
    "Before adding a memory, check the index and update an existing one (`updates: <id>`) instead",
    "when it covers the topic. Keep status memories current: update them when the state changes.",
    "A status marked \"not confirmed\" or stale may be out of date: check it before you rely on it.",
    "If it's still true, save it again with `updates: <id>` (this resets its date). If the work is",
    "done, remove it. Do the same for a context or gotcha memory marked \"not confirmed since\" a month.",
  ].join(" ");
}

/**
 * The full usage text, at the end of a plain project_memory_read. Agents without the block (ACP
 * providers) only get this.
 */
export function usage(policy: SavePolicy): string {
  return ["How to use it:", OVERRIDE, RULES, SECRETS, savePolicyText(policy), "Subagents can only read."].join(" ");
}

/** The short usage lines in the block. The rest is in the save tool's description. */
export function blockUsage(policy: SavePolicy): string[] {
  return [
    OVERRIDE,
    RULES,
    SECRETS,
    // On its own line so agents find it at a glance.
    `${POLICY_LINE[policy]} Update an entry (\`updates: <id>\`) instead of adding a similar one. ` +
      "Subagents can only read. The project_memory_save description has the rest.",
  ];
}

const TYPE_HEADINGS: Array<[MemoryType, string]> = [
  ["status", "Status"],
  ["context", "Context"],
  ["gotcha", "Gotchas"],
];

/** Index marker for an entry with a body or details to read. */
export const DETAILS_MARKER = " (+ details)";
/** End of a status body cut in the block. */
const BODY_CUT = " (cut, read it for the rest)";
/** The line under the block's heading. */
const READ_HINT =
  "Titles are not the whole entry. Entries marked (+ details) have more to read: before you work on " +
  "their topic, read them with project_memory_read.";

/**
 * Use when the project block leaves no room for its group. Replaces the line under the heading
 * with one that also counts the group's notes. The new line is never longer, so the block still
 * fits and keeps all its entries.
 */
export function withHiddenGroup<T extends Pick<Block, "text" | "fixedBytes">>(block: T, count: number): T {
  const start = block.text.indexOf("\n") + 1;
  if (!block.text.startsWith(READ_HINT, start)) return block;
  const hint =
    "Before you work on a topic, read its (+ details) entries by id. " +
    `${count} shared group ${count === 1 ? "note" : "notes"} not shown: call project_memory_read without args.`;
  const saved = bytes(READ_HINT) - bytes(hint);
  if (saved < 0) return block;
  return {
    ...block,
    text: block.text.slice(0, start) + hint + block.text.slice(start + READ_HINT.length),
    fixedBytes: block.fixedBytes - saved,
  };
}

/** Line before the title-only lines for older decisions. */
const TAIL_HEADING = "Older decisions, titles only (read one for its why):";

/** True for a context or gotcha memory updated more than OLD_NOTE_DAYS ago. */
export function isOldNote(memory: MemoryEntry, now: Date): boolean {
  if (memory.type === "status") return false;
  const age = ageInDays(memory.updated, now);
  return age !== null && age > OLD_NOTE_DAYS;
}

/** Context and gotcha memories for the Review list: older than OLD_NOTE_DAYS. */
export function oldNoteIds(doc: MemoryDoc, now: Date): string[] {
  return sortMemories(doc.memories)
    .filter((memory) => isOldNote(memory, now))
    .map((memory) => memory.id);
}

export interface Block {
  text: string;
  entries: BlockEntry[];
  fixedBytes: number;
  leftOut: LeftOutEntry[];
}

type Row = Omit<BlockEntry, "bytes"> & { text: string };
interface NoteRow extends Row {
  memory: MemoryEntry;
  compact: string;
  expanded?: Row & { bodyBytes: number };
}
interface Choice extends Row {
  /** The line without the why. Marked when there is more to read. */
  withoutWhy: string;
}

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const MIN_STATUS_BYTES = 256;
const COMPACT_TITLE_BYTES = 48;
const COMPACT_NAME_BYTES = 256;

function noteRow(memory: MemoryEntry, now: Date): NoteRow {
  const title = truncate(oneLine(memory.title), MEMORY_TITLE_MAX);
  const description = truncate(oneLine(memory.description), MEMORY_DESCRIPTION_MAX);
  const marker = isOldNote(memory, now)
    ? ` (not confirmed since ${memory.updated.slice(0, 7)})`
    : statusMarker(memory, now);
  const prefix = `- [${memory.id}] `;
  const cut = memory.title.length > MEMORY_TITLE_MAX || memory.description.length > MEMORY_DESCRIPTION_MAX;
  const details = memory.body.trim() || cut ? DETAILS_MARKER : "";
  const text = prefix + title + (description ? `: ${description}` : "") + details + marker;
  const short = truncateBytes(title, COMPACT_TITLE_BYTES);
  const compact = prefix + short + (details || description || short !== title ? DETAILS_MARKER : "") + marker;
  return { memory, id: memory.id, kind: "memory", reason: "index", text, compact, shortened: cut };
}

function expandedRow(memory: MemoryEntry, now: Date, limit: number) {
  const body = memory.body.trim();
  const shown = truncateBytes(body, limit, BODY_CUT);
  const cut = shown !== body;
  const title = truncate(oneLine(memory.title), MEMORY_TITLE_MAX);
  const description = truncate(oneLine(memory.description), MEMORY_DESCRIPTION_MAX);
  return {
    id: memory.id,
    kind: "memory",
    reason: !cut ? "status-full" : limit === FRESH_STATUS_INJECT_MAX ? "status-cut" : "status-short",
    shortened: cut || memory.title.length > MEMORY_TITLE_MAX || memory.description.length > MEMORY_DESCRIPTION_MAX,
    text: [
      `### [${memory.id}] ${title} (${ageText(memory, now)})`,
      description,
      shown,
    ].filter(Boolean).join("\n"),
    bodyBytes: bytes(shown),
  } as const;
}

function decisionRow(decision: DecisionEntry, older: boolean): Choice {
  const date = decision.date ? `${oneLine(decision.date)}: ` : "";
  const title = truncate(oneLine(decision.title), INJECTED_DECISION_TITLE_MAX);
  const why = oneLine(decision.why ?? "");
  const reason = older ? "" : truncate(why, INJECTED_DECISION_WHY_MAX);
  const details = decision.details?.trim() ? DETAILS_MARKER : "";
  const titleLine = `- [${decision.id}] ${date}${title}${details}`;
  return {
    id: decision.id, kind: "decision", reason: older ? "decision-title" : "decision",
    withoutWhy: titleLine + (reason && !details ? DETAILS_MARKER : ""), text: titleLine + (reason ? `\n  why: ${reason}` : ""),
    shortened: title !== decision.title || reason !== why,
  };
}

function moreNotes(count: number): string {
  return `- ${count} more not shown; call project_memory_read for them.`;
}

/** Keep all ids and age labels intact. Only the rendered rows change. */
export function buildBlock(doc: MemoryDoc, policy: SavePolicy, now: Date, hint?: string): Block {
  const notes = sortMemories(doc.memories).map((memory) => noteRow(memory, now));
  const relevant = new Set(notes.filter(({ memory }) => matchesWorkspace(memory, hint)));
  const recent = notes.filter(({ memory }) => memory.type === "status" && statusAge(memory, now) !== "stale");
  // The sort is stable. Within each age and relevance tier keep the usual date and id order.
  recent.sort((a, b) => Number(isFresh(b.memory, now)) - Number(isFresh(a.memory, now))
    || Number(relevant.has(b)) - Number(relevant.has(a)));
  const selected = recent.slice(0, FRESH_STATUS_MAX);
  for (const row of selected) row.expanded = expandedRow(row.memory, now, FRESH_STATUS_INJECT_MAX);

  const active = sortDecisions(doc.decisions.filter((decision) => !decision.supersededBy));
  const decisions = active.slice(0, INJECTED_DECISIONS).map((decision) => decisionRow(decision, false));
  const older = active.slice(INJECTED_DECISIONS);
  const tail: Row[] = [];
  const omitted = new Set<NoteRow>();
  let name = oneLine(doc.name);

  // The first pass, the final pass and the few status changes share all the formatting.
  function render(): Omit<Block, "leftOut"> {
    const lines: string[] = [
      `# Project memory: ${name}`,
      READ_HINT,
    ];
    const entries: BlockEntry[] = [];
    function add({ id, kind, reason, text, shortened }: Row) {
      lines.push(text);
      entries.push({ id, kind, reason, bytes: bytes(text) + 1, ...(shortened && { shortened }) });
    }
    if (!notes.length && !active.length) lines.push("", "Nothing recorded yet.");
    if (selected.some((row) => row.expanded)) lines.push("", "## Current status");
    for (const row of selected) {
      if (!row.expanded) continue;
      lines.push("");
      add(row.expanded);
    }
    if (notes.some((row) => !row.expanded)) {
      lines.push("", "## Memory index");
      for (const [type, heading] of TYPE_HEADINGS) {
        const rows = notes.filter((row) => row.memory.type === type && !row.expanded && !omitted.has(row));
        if (rows.length) lines.push(`${heading}:`);
        rows.forEach(add);
      }
      if (omitted.size) lines.push(moreNotes(omitted.size));
    }
    if (decisions.length) {
      lines.push("", "## Decisions (newest first)");
      decisions.forEach(add);
      if (tail.length) lines.push(TAIL_HEADING);
      tail.forEach(add);
      const hidden = older.length - tail.length;
      if (hidden) lines.push(`- ${hidden} older decisions not shown. Call project_memory_read for the full index.`);
    }
    lines.push("", ...blockUsage(policy));
    const text = lines.join("\n");
    return {
      text, entries,
      fixedBytes: bytes(text) - entries.reduce((sum, entry) => sum + entry.bytes, 0),
    };
  }

  // A hand-edited file can have thousands of older decisions. List their ids only once.
  function finish(block: Omit<Block, "leftOut">): Block {
    const leftOut: LeftOutEntry[] = [...omitted].map(({ id, kind }) => ({ id, kind }));
    for (let i = tail.length; i < older.length; i++) leftOut.push({ id: older[i].id, kind: "decision" });
    return { ...block, leftOut };
  }

  let block = render();
  if (bytes(block.text) <= INJECT_BUDGET_BYTES) {
    // Older titles only use spare room. Keep their original line and byte caps.
    let used = 0;
    for (const decision of older.slice(0, INJECTED_TAIL_MAX)) {
      const row = decisionRow(decision, true);
      used += bytes(row.text) + 1;
      if (used > INJECTED_TAIL_BYTES) break;
      tail.push(row);
      const next = render();
      if (bytes(next.text) > INJECT_BUDGET_BYTES) {
        tail.pop();
        break;
      }
      block = next;
    }
    return finish(block);
  }

  // Bound even a hand-edited heading. The 15 decision titles and instructions then always fit.
  if (bytes(name) > COMPACT_NAME_BYTES) {
    name = truncateBytes(name, COMPACT_NAME_BYTES);
    block = render();
  }
  const leastFirst = [...selected].reverse();
  for (const row of leastFirst) {
    const excess = bytes(block.text) - INJECT_BUDGET_BYTES;
    if (excess <= 0) return finish(block);
    const size = row.expanded!.bodyBytes;
    if (size <= MIN_STATUS_BYTES) continue;
    row.expanded = expandedRow(row.memory, now, Math.max(MIN_STATUS_BYTES, size - excess));
    block = render();
  }
  // Never pick a replacement for a collapsed status.
  for (const row of leastFirst) {
    if (bytes(block.text) <= INJECT_BUDGET_BYTES) return finish(block);
    row.expanded = undefined;
    row.reason = "status-collapsed";
    row.shortened = true;
    block = render();
  }

  // Count deltas instead of rebuilding the whole index for every edit.
  let size = bytes(block.text);
  for (const row of [...decisions].reverse()) {
    if (size <= INJECT_BUDGET_BYTES) return finish(render());
    const saving = bytes(row.text) - bytes(row.withoutWhy);
    // Keep a very short why: the marker would take as much space.
    if (saving <= 0) continue;
    size -= saving;
    row.text = row.withoutWhy;
    row.reason = "decision-why-dropped";
    row.shortened = true;
  }
  if (size <= INJECT_BUDGET_BYTES) return finish(render());

  // Age and id break ties within each tier. Protect warnings that match this checkout.
  const priority = (row: NoteRow) => {
    if (relevant.has(row) && row.memory.type === "gotcha") return 3;
    if (relevant.has(row) && statusAge(row.memory, now) !== "stale") return 2;
    if (selected.includes(row)) return 1;
    return 0;
  };
  const victims = [...notes].sort((a, b) => {
    const rank = priority(a) - priority(b);
    if (rank) return rank;
    if (a.memory.updated !== b.memory.updated) return a.memory.updated < b.memory.updated ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  for (const row of victims) {
    if (size <= INJECT_BUDGET_BYTES) return finish(render());
    const saving = bytes(row.text) - bytes(row.compact);
    if (saving <= 0) continue;
    size -= saving;
    row.text = row.compact;
    if (row.reason === "index") row.reason = "index-compact";
    row.shortened = true;
  }
  const remaining = new Map(TYPE_HEADINGS.map(([type, heading]) => [
    type, { count: notes.filter((row) => row.memory.type === type).length, bytes: bytes(heading + ":") + 1 },
  ]));
  for (const row of victims) {
    const notice = omitted.size ? bytes(moreNotes(omitted.size)) + 1 : 0;
    if (size + notice <= INJECT_BUDGET_BYTES) break;
    omitted.add(row);
    size -= bytes(row.text) + 1;
    const section = remaining.get(row.memory.type)!;
    section.count--;
    if (!section.count) size -= section.bytes;
  }
  return finish(render());
}

export function buildInjection(doc: MemoryDoc, policy: SavePolicy, now: Date, hint?: string): string {
  return buildBlock(doc, policy, now, hint).text;
}

/**
 * Hash the shared content before ranking and compaction. Ignore the clock (ages, freshness),
 * so a status memory ageing out or a context memory getting its "not confirmed since" marker is not a
 * change. Full bodies count only for status memories (others only as "has a body"), and
 * decisions only while active, since nothing else reaches the block.
 */
export function contentHash(doc: MemoryDoc): string {
  const memories = doc.memories
    .map((memory) => [
      memory.id,
      memory.type,
      memory.title,
      memory.description,
      // Other bodies only show as the "(+ details)" marker.
      memory.type === "status" ? memory.body : memory.body.trim() !== "",
      memory.type === "status" ? memory.updated : "",
    ])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const decisions = doc.decisions
    .filter((decision) => !decision.supersededBy)
    .map((decision) => [decision.id, decision.title, decision.why ?? "", decision.date, !!decision.details?.trim()])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return createHash("sha256").update(JSON.stringify([doc.name, memories, decisions])).digest("hex");
}
