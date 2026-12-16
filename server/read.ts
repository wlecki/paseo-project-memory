import type { DecisionEntry, MemoryEntry, MemoryType } from "../shared/memory";
import type { SavePolicy } from "../shared/settings";
import { sortDecisions, sortMemories, type MemoryDoc } from "./format";
import { DETAILS_MARKER, statusAge, usage } from "./prompt";

const TYPE_LABELS = { status: "Status", context: "Context", gotcha: "Gotchas" } as const;

export function memoryLine(memory: MemoryEntry, now: Date): string {
  const state = statusAge(memory, now);
  const mark = state === "unconfirmed" ? ", not confirmed" : state === "stale" ? ", stale" : "";
  const date = memory.updated ? ` (updated ${memory.updated}${mark})` : "";
  const details = memory.body.trim() ? DETAILS_MARKER : "";
  return `- [${memory.id}] ${memory.title}${memory.description ? `: ${memory.description}` : ""}${details}${date}`;
}

export function decisionLine(decision: DecisionEntry): string {
  const details = decision.details?.trim() ? DETAILS_MARKER : "";
  const parts = [`- [${decision.id}] ${decision.date ? `${decision.date}: ` : ""}${decision.title}${details}`];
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

/** What the read tool returns without an id. `policy` only matters for a plain read. */
export function readText(doc: MemoryDoc, input: ReadFilter, policy: SavePolicy, now: Date): string {
  const words = queryWords(input);
  const matches = (text: string) => {
    const haystack = text.toLowerCase();
    return words.every((word) => haystack.includes(word));
  };
  const memories = sortMemories(doc.memories)
    .filter((memory) => !input.type || memory.type === input.type)
    .filter((memory) => matches(`${memory.id} ${memory.title} ${memory.description} ${memory.body}`));
  const sections: string[] = [`Project memory: ${doc.name}`];
  if (words.length) sections.push(`Matches for "${input.query!.trim()}":`);
  for (const type of ["status", "context", "gotcha"] as const) {
    if (input.type && input.type !== type) continue;
    const ofType = memories.filter((memory) => memory.type === type);
    if (!ofType.length && words.length) continue;
    sections.push(`\n${TYPE_LABELS[type]}:`, ofType.map((memory) => memoryLine(memory, now)).join("\n") || "(none)");
  }
  if (!input.type) {
    const decisions = sortDecisions(doc.decisions)
      .filter((decision) => input.include_superseded || !decision.supersededBy)
      .filter((decision) => matches(`${decision.id} ${decision.title} ${decision.why ?? ""} ${decision.details ?? ""}`));
    if (decisions.length || !words.length) {
      sections.push("\nDecisions, newest first:", decisions.map(decisionLine).join("\n") || "(none)");
    }
  }
  if (words.length && sections.length === 2) sections.push("(nothing found)");
  sections.push("\nPass `id` to read a memory's body or a decision's details.");
  // Agents without the block (ACP providers) get the save policy here.
  if (isPlainRead(input)) sections.push("", usage(policy));
  return sections.join("\n");
}
