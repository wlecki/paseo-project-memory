/**
 * `[[id]]` links in memory bodies and decision details. Nothing is stored: links are parsed
 * from the text whenever they're needed. A project's text can also link to an entry of its own
 * group, as `[[group/id]]`. Links in a group's text are never followed.
 */
import { DECISION_ID_PATTERN, MEMORY_ID_PATTERN, type DecisionEntry, type MemoryEntry } from "../shared/memory";
import { parseGroupEntryRef } from "../shared/groups";
import { appliesMark, type MemoryDoc } from "./format";
import type { LoadedGroup } from "./group-load";

/** At most this many links and backlinks in a read result. */
export const MAX_LINKS = 5;

// Only memory, decision and group entry ids count, so shell tests (`[[ -f x ]]`, `[[:space:]]`) and TOML
// tables with a dot (`[[tool.mypy.overrides]]`) aren't links.
export const LINK = /\[\[([^\[\]\n]{1,80})\]\]/g;

function isGroupRef(text: string): boolean {
  return parseGroupEntryRef(text) !== null;
}

/** True when a project's text links to a group entry, so its links need the group. */
export function linksToGroup(text: string | null | undefined): boolean {
  return linksIn(text).some(isGroupRef);
}

function isId(text: string): boolean {
  return MEMORY_ID_PATTERN.test(text) || DECISION_ID_PATTERN.test(text) || isGroupRef(text);
}

/** Link targets in a text, in order, without repeats. */
export function linksIn(text: string | null | undefined): string[] {
  const ids: string[] = [];
  for (const match of (text ?? "").matchAll(LINK)) {
    const id = match[1];
    if (isId(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

type Entry = { kind: "memory"; entry: MemoryEntry } | { kind: "decision"; entry: DecisionEntry };

function textOf(item: Entry): string {
  return item.kind === "memory" ? item.entry.body : (item.entry.details ?? "");
}

function find(doc: MemoryDoc, id: string): Entry | undefined {
  const memory = doc.memories.find((entry) => entry.id === id);
  if (memory) return { kind: "memory", entry: memory };
  const decision = doc.decisions.find((entry) => entry.id === id);
  return decision ? { kind: "decision", entry: decision } : undefined;
}

/** The entry a `group/id` reference names, only when that's the project's own group. */
export function findInGroup(group: LoadedGroup | null, ref: string): Entry | undefined {
  const parsed = parseGroupEntryRef(ref);
  return parsed && group?.doc && parsed.groupId === group.id ? find(group.doc, parsed.entryId) : undefined;
}

function line(item: Entry, ref = item.entry.id): string {
  if (item.kind === "memory") {
    const { title, description } = item.entry;
    return `- [${ref}] ${title}${description ? `: ${description}` : ""}${appliesMark(item.entry)}`;
  }
  const { title, why, supersededBy } = item.entry;
  const replaced = supersededBy ? ` (superseded by ${supersededBy})` : "";
  return `- [${ref}] ${title}${why ? ` (why: ${why})` : ""}${appliesMark(item.entry)}${replaced}`;
}

/** Ids of entries whose body or details link to `id`. */
export function linkedFrom(doc: MemoryDoc, id: string): string[] {
  const all: Entry[] = [
    ...doc.memories.map((entry) => ({ kind: "memory" as const, entry })),
    ...doc.decisions.map((entry) => ({ kind: "decision" as const, entry })),
  ];
  return all.filter((item) => item.entry.id !== id && linksIn(textOf(item)).includes(id)).map((item) => item.entry.id);
}

/** Link targets in a project's text that aren't in the project or its own group. */
export function missingLinks(doc: MemoryDoc, text: string | null | undefined, group: LoadedGroup | null = null): string[] {
  return linksIn(text).filter((id) => {
    // Nobody can tell whether it's missing while the group can't be loaded.
    if (group && !group.doc && parseGroupEntryRef(id)?.groupId === group.id) return false;
    return !find(doc, id) && !findInGroup(group, id);
  });
}

function capped(heading: string, items: string[]): string[] {
  if (!items.length) return [];
  const more = items.length > MAX_LINKS ? [`- and ${items.length - MAX_LINKS} more`] : [];
  return ["", heading, ...items.slice(0, MAX_LINKS), ...more];
}

/** "Links:" and "Linked from:" sections for a read result, empty when there are none. */
export function linkContext(doc: MemoryDoc, id: string, group: LoadedGroup | null = null): string[] {
  const self = find(doc, id);
  if (!self) return [];
  const targets = linksIn(textOf(self))
    .filter((target) => target !== id)
    .map((target) => {
      const item = find(doc, target) ?? findInGroup(group, target);
      return item ? line(item, target) : `- [${target}] (missing)`;
    });
  return [...capped("Links:", targets), ...linkedFromContext(doc, id)];
}

/** Only "Linked from:", for a group entry: the project's entries that link to `group/id`. */
export function linkedFromContext(doc: MemoryDoc, id: string): string[] {
  return capped("Linked from:", linkedFrom(doc, id).map((source) => line(find(doc, source)!)));
}
