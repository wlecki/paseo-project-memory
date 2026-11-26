import { createHash } from "node:crypto";
import {
  FRESH_STATUS_DAYS,
  FRESH_STATUS_INJECT_MAX,
  FRESH_STATUS_MAX,
  INJECTED_DECISIONS,
  INJECTED_DECISION_TITLE_MAX,
  INJECTED_DECISION_WHY_MAX,
  INJECT_BUDGET_BYTES,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_TITLE_MAX,
  STALE_STATUS_DAYS,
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
 * up to STALE_STATUS_DAYS old, still shown in full. Stale: older, or without a readable date.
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

/** The status memories shown in full in the block: newest first, fresh before unconfirmed. */
export function statusInFull(doc: MemoryDoc, now: Date): MemoryEntry[] {
  const sorted = sortMemories(doc.memories);
  return [
    ...sorted.filter((memory) => statusAge(memory, now) === "fresh"),
    ...sorted.filter((memory) => statusAge(memory, now) === "unconfirmed"),
  ].slice(0, FRESH_STATUS_MAX);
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

const POLICY: Record<SavePolicy, string> = {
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

/**
 * How agents should use and keep the memory. Kept short; it's sent on every session open and
 * at the end of a full project_memory_read.
 */
export function usage(policy: SavePolicy): string {
  return [
    "How to use it: the user's current instructions override this memory.",
    "Rules (how to build, test, commit, deploy, write code) don't go here: add them to the",
    "project's AGENTS.md. If there is none, create it, and for Claude Code also a CLAUDE.md that",
    "contains `@AGENTS.md`.",
    "Don't save what's already in AGENTS.md, CLAUDE.md or your global instructions, or anything",
    "that isn't specific to this project. Never save secrets, passwords, tokens or other",
    "credentials. Give memories a short name of 2 to 5 words as the title (it becomes the id) and",
    "put the fact in the description.",
    POLICY[policy],
    "If the project keeps its own decision records (for example docs/decisions, ADRs, or notes",
    "linked from AGENTS.md), write the decision there and don't save it here too. Save here only",
    "decisions the project has no place for.",
    "Before adding a memory, check the index and update an existing one (`updates: <id>`) instead",
    "when it covers the topic. Keep status memories current: update them when the state changes.",
    "A status marked \"not confirmed\" or stale may be out of date: check it before you rely on it.",
    "If it's still true, save it again with `updates: <id>` (this resets its date). If the work is",
    "done, remove it.",
    "Subagents can only read.",
  ].join(" ");
}

const TYPE_HEADINGS: Array<[MemoryType, string]> = [
  ["status", "Status"],
  ["context", "Context"],
  ["gotcha", "Gotchas"],
];

/** A decision line in the block, with its why on the next line when it has one. */
interface DecisionLine {
  line: string;
  why: string | null;
}

interface BlockParts {
  head: string[];
  status: string[];
  index: string[];
  /** Heading, then one entry per decision (newest first), then the "older not shown" note. */
  decisions: Array<string | DecisionLine>;
  usage: string[];
}

function parts(doc: MemoryDoc, policy: SavePolicy, now: Date): BlockParts {
  const head = [
    `# Project memory: ${oneLine(doc.name)}`,
    "Titles are not the whole entry. Before you work on something a decision or memory covers, " +
      "read it with project_memory_read.",
  ];

  const status: string[] = [];
  const inFull = statusInFull(doc, now);
  if (inFull.length) {
    status.push("", "## Current status");
    for (const memory of inFull) {
      status.push("", `### [${memory.id}] ${truncate(oneLine(memory.title), MEMORY_TITLE_MAX)} (${ageText(memory, now)})`);
      const body = memory.body.trim();
      status.push(body ? truncateBytes(body, FRESH_STATUS_INJECT_MAX) : truncate(oneLine(memory.description), MEMORY_DESCRIPTION_MAX));
    }
  }

  const index: string[] = [];
  if (doc.memories.length) {
    index.push("", "## Memory index");
    const sorted = sortMemories(doc.memories);
    for (const [type, heading] of TYPE_HEADINGS) {
      const ofType = sorted.filter((memory) => memory.type === type);
      if (!ofType.length) continue;
      index.push(`${heading}:`);
      for (const memory of ofType) {
        const title = truncate(oneLine(memory.title), MEMORY_TITLE_MAX);
        const description = truncate(oneLine(memory.description), MEMORY_DESCRIPTION_MAX);
        const marker = statusMarker(memory, now);
        index.push(`- [${memory.id}] ${title}${description ? `: ${description}` : ""}${marker}`);
      }
    }
  }

  const decisions: Array<string | DecisionLine> = [];
  const active = sortDecisions(doc.decisions.filter((decision) => !decision.supersededBy));
  if (active.length) {
    const shown = active.slice(0, INJECTED_DECISIONS);
    decisions.push("", "## Decisions (newest first)");
    for (const decision of shown) {
      const date = decision.date ? `${oneLine(decision.date)}: ` : "";
      const why = oneLine(decision.why ?? "");
      decisions.push({
        line: `- [${decision.id}] ${date}${truncate(oneLine(decision.title), INJECTED_DECISION_TITLE_MAX)}`,
        why: why ? `  why: ${truncate(why, INJECTED_DECISION_WHY_MAX)}` : null,
      });
    }
    if (active.length > shown.length) {
      decisions.push(`- ${active.length - shown.length} older decisions not shown.`);
    }
  }

  if (!doc.memories.length && !active.length) head.push("", "Nothing recorded yet.");
  return { head, status, index, decisions, usage: ["", usage(policy)] };
}

function join(block: BlockParts): string {
  const decisions = block.decisions.flatMap((item) =>
    typeof item === "string" ? [item] : item.why ? [item.line, item.why] : [item.line],
  );
  return [...block.head, ...block.status, ...block.index, ...decisions, ...block.usage].join("\n");
}

function bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/**
 * Size of the block as the store and the panel count it: the larger of the two policy texts,
 * so the number doesn't depend on the setting.
 */
export function measureBlock(doc: MemoryDoc, now: Date): number {
  return Math.max(bytes(join(parts(doc, "careful", now))), bytes(join(parts(doc, "liberal", now))));
}

const CUT_NOTE = "\n[cut to fit the memory budget]";

/**
 * The block appended to every interactive agent's system prompt in this project. Saves keep it
 * under INJECT_BUDGET_BYTES; hand edits can go past it. Then the block is cut to fit: first the
 * decision whys (oldest first), then the index. If it's still too big, the text is cut at the
 * budget as a last resort.
 */
export function buildInjection(doc: MemoryDoc, policy: SavePolicy, now: Date): string {
  const block = parts(doc, policy, now);
  let text = join(block);
  if (bytes(text) <= INJECT_BUDGET_BYTES) return text;
  for (let i = block.decisions.length - 1; i >= 0 && bytes(text) > INJECT_BUDGET_BYTES; i--) {
    const item = block.decisions[i];
    if (typeof item === "string" || !item.why) continue;
    block.decisions[i] = { ...item, why: null };
    text = join(block);
  }
  if (bytes(text) <= INJECT_BUDGET_BYTES) return text;
  const note = (count: number) => `- ${count} more not shown; call project_memory_read for them.`;
  const index = block.index;
  let dropped = 0;
  while (index.length > 2 && bytes(text) > INJECT_BUDGET_BYTES) {
    const last = index.pop()!;
    if (last.startsWith("- ")) dropped += 1;
    block.index = [...index, note(dropped)];
    text = join(block);
  }
  return bytes(text) <= INJECT_BUDGET_BYTES ? text : truncateBytes(text, INJECT_BUDGET_BYTES, CUT_NOTE);
}

/**
 * Hash of what the block shows, without anything that depends on the clock (ages, freshness),
 * so a status memory ageing out is not a change. Bodies count only for status memories, and
 * decisions only while active, since nothing else reaches the block.
 */
export function contentHash(doc: MemoryDoc): string {
  const memories = doc.memories
    .map((memory) => [
      memory.id,
      memory.type,
      memory.title,
      memory.description,
      memory.type === "status" ? memory.body : "",
      memory.type === "status" ? memory.updated : "",
    ])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const decisions = doc.decisions
    .filter((decision) => !decision.supersededBy)
    .map((decision) => [decision.id, decision.title, decision.why ?? "", decision.date])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return createHash("sha256").update(JSON.stringify([doc.name, memories, decisions])).digest("hex");
}
