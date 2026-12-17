import type { DecisionEntry, MemoryEntry, MemoryType } from "../shared/memory";
import { groupEntryRef } from "../shared/groups";
import type { SavePolicy } from "../shared/settings";
import { appliesMark, sortDecisions, sortMemories, type MemoryDoc } from "./format";
import type { LoadedGroup } from "./group-load";
import { GROUP_EMPTY, GROUP_LOAD_FAILED, GROUP_RULES } from "./group-text";
import { DETAILS_MARKER, statusAge, usage } from "./prompt";

const TYPE_LABELS = { status: "Status", context: "Context", gotcha: "Gotchas" } as const;

/** `ref` is the id to show: group entries have the group in front. */
export function memoryLine(memory: MemoryEntry, now: Date, ref = memory.id): string {
  const state = statusAge(memory, now);
  const mark = state === "unconfirmed" ? ", not confirmed" : state === "stale" ? ", stale" : "";
  const date = memory.updated ? ` (updated ${memory.updated}${mark})` : "";
  const details = memory.body.trim() ? DETAILS_MARKER : "";
  return `- [${ref}] ${memory.title}${memory.description ? `: ${memory.description}` : ""}${appliesMark(memory)}${details}${date}`;
}

export function decisionLine(decision: DecisionEntry, ref = decision.id): string {
  const details = decision.details?.trim() ? DETAILS_MARKER : "";
  const parts = [`- [${ref}] ${decision.date ? `${decision.date}: ` : ""}${decision.title}${appliesMark(decision)}${details}`];
  if (decision.why) parts.push(`  why: ${decision.why}`);
  if (decision.supersededBy) parts.push(`  superseded by: ${decision.supersededBy}`);
  return parts.join("\n");
}

interface ReadFilter {
  query?: string;
  type?: MemoryType;
  include_superseded?: boolean;
}

function queryWords(input: ReadFilter): string[] {
  return (input.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
}

/** True for a read of the whole index. Only that one ends with the usage text. */
export function isPlainRead(input: ReadFilter): boolean {
  return !queryWords(input).length && !input.type;
}

/** The entries a read without an id lists, in order. */
function listed(doc: MemoryDoc, input: ReadFilter) {
  const words = queryWords(input);
  const matches = (...texts: Array<string | null | undefined>) => {
    const haystack = texts.map((text) => text ?? "").join(" ").toLowerCase();
    return words.every((word) => haystack.includes(word));
  };
  return {
    memories: sortMemories(doc.memories)
      .filter((memory) => !input.type || memory.type === input.type)
      .filter((memory) => matches(memory.id, memory.title, memory.description, memory.body, memory.applies)),
    decisions: input.type
      ? []
      : sortDecisions(doc.decisions)
          .filter((decision) => input.include_superseded || !decision.supersededBy)
          .filter((decision) => matches(decision.id, decision.title, decision.why, decision.details, decision.applies)),
  };
}

/** Groups have no status notes, so a read of only those doesn't need the group. */
export function readsGroup(input: ReadFilter): boolean {
  return input.type !== "status";
}

/** Ids (without the group) of the entries a search found in the group. Empty when it isn't a search. */
export function foundInGroup(group: LoadedGroup | null, input: ReadFilter): string[] {
  if (!group?.doc || !readsGroup(input) || !queryWords(input).length) return [];
  const { memories, decisions } = listed(group.doc, input);
  return [...memories, ...decisions].map((entry) => entry.id);
}

/** The group has no entries at all. Only a plain read says so. */
function emptyGroup(group: LoadedGroup, input: ReadFilter): boolean {
  return !!group.doc && isPlainRead(input) && !group.doc.memories.length && !group.doc.decisions.length;
}

/** The group's part of a read, empty when it has nothing to list. */
function groupLines(group: LoadedGroup, input: ReadFilter, now: Date): string[] {
  if (!group.doc) return [`\n${GROUP_LOAD_FAILED}`];
  const { memories, decisions } = listed(group.doc, input);
  const heading = `\nGroup memory: ${group.name} (shared notes, read only)`;
  if (emptyGroup(group, input)) return [heading, GROUP_EMPTY];
  if (!memories.length && !decisions.length) return [];
  const lines = [heading];
  for (const type of ["context", "gotcha"] as const) {
    const ofType = memories.filter((memory) => memory.type === type);
    if (!ofType.length) continue;
    lines.push(`${TYPE_LABELS[type]}:`, ...ofType.map((memory) => memoryLine(memory, now, groupEntryRef(group.id, memory.id))));
  }
  if (decisions.length) {
    lines.push("Decisions, newest first:", ...decisions.map((decision) => decisionLine(decision, groupEntryRef(group.id, decision.id))));
  }
  return lines;
}

/**
 * What the read tool returns without an id. `policy` only matters for a plain read. `group` comes
 * from group-load.ts.
 */
export function readText(doc: MemoryDoc, input: ReadFilter, policy: SavePolicy, now: Date, group: LoadedGroup | null = null): string {
  const words = queryWords(input);
  const { memories, decisions } = listed(doc, input);
  const sections: string[] = [`Project memory: ${doc.name}`];
  if (words.length) sections.push(`Matches for "${input.query!.trim()}":`);
  for (const type of ["status", "context", "gotcha"] as const) {
    if (input.type && input.type !== type) continue;
    const ofType = memories.filter((memory) => memory.type === type);
    if (!ofType.length && words.length) continue;
    sections.push(`\n${TYPE_LABELS[type]}:`, ofType.map((memory) => memoryLine(memory, now)).join("\n") || "(none)");
  }
  if (!input.type && (decisions.length || !words.length)) {
    sections.push("\nDecisions, newest first:", decisions.map((decision) => decisionLine(decision)).join("\n") || "(none)");
  }
  const shared = group && readsGroup(input) ? groupLines(group, input, now) : [];
  // Skip it when the group has a match, or an agent may stop reading here.
  if (words.length && sections.length === 2 && (!shared.length || !group?.doc)) sections.push("(nothing found)");
  sections.push(...shared);
  sections.push("\nPass `id` to read a memory's body or a decision's details.");
  if (isPlainRead(input)) {
    // Agents without the block (ACP providers) get the save policy here, and the rules for group entries.
    sections.push("", usage(policy));
    if (shared.length && group?.doc && !emptyGroup(group, input)) sections.push("", GROUP_RULES);
  }
  return sections.join("\n");
}
