/**
 * How often agents use a group's entries, in groups/<id>/usage.json. Only counts: no project, agent
 * or search text. Counting returns at once and never throws, and a count that can't be saved is lost.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { GroupUsage } from "../shared/groups";
import { today } from "./format";
import { withGroup } from "./groups";
import { MemoryRefusal, groupFolder, loadDoc, writeAtomic, type GroupRef } from "./store";

/** Counts wait this long, so a burst of reads is one write. */
const WRITE_DELAY_MS = 5_000;

const count = z.number().int().nonnegative();
const usageFile = z.object({
  version: z.literal(1),
  /** YYYY-MM-DD of the first count. */
  since: z.string(),
  /** New chats that got the list of entries. */
  newChats: count,
  entries: z.record(z.string(), z.object({ opened: count, found: count, last: z.string() })),
});
type UsageFile = z.infer<typeof usageFile>;

/** Counts for the Groups screen, only for entries that still exist. `opened` and `found` are the sums. */
interface UsageCounts extends GroupUsage {
  entries: UsageFile["entries"];
}

/** Counts not written yet, by group id. */
const pending = new Map<string, UsageFile>();
let timer: ReturnType<typeof setTimeout> | undefined;
/** Set by the last registration of the plugin once it's unloaded. Nothing is counted or written then. */
let stopped: AbortSignal | undefined;

/** Counts until the signal aborts, and drops what isn't written by then. */
export function countUntil(signal: AbortSignal): void {
  stopped = signal;
  signal.addEventListener(
    "abort",
    () => {
      // A newer registration has its own signal and keeps counting.
      if (stopped !== signal) return;
      clearTimeout(timer);
      timer = undefined;
      pending.clear();
    },
    { once: true },
  );
}

function emptyUsage(): UsageFile {
  return { version: 1, since: today(), newChats: 0, entries: {} };
}

function add(groupId: string, change: (usage: UsageFile) => void): void {
  if (stopped?.aborted) return;
  const usage = pending.get(groupId) ?? emptyUsage();
  change(usage);
  pending.set(groupId, usage);
  timer ??= setTimeout(() => void flushUsage(), WRITE_DELAY_MS);
  timer.unref?.();
}

function addToEntry(usage: UsageFile, id: string, field: "opened" | "found"): void {
  const entry = (usage.entries[id] ??= { opened: 0, found: 0, last: "" });
  entry[field] += 1;
  entry.last = today();
}

/** Counts a new chat that got the group's entries in its instructions. */
export function countNewChat(groupId: string): void {
  add(groupId, (usage) => void (usage.newChats += 1));
}

/** Counts an entry read by its id. `entryId` is without the group, like `d1`. */
export function countOpened(groupId: string, entryId: string): void {
  add(groupId, (usage) => addToEntry(usage, entryId, "opened"));
}

/** Counts the entries a search returned. */
export function countFound(groupId: string, entryIds: string[]): void {
  if (entryIds.length) add(groupId, (usage) => entryIds.forEach((id) => addToEntry(usage, id, "found")));
}

function usagePath(groupId: string): string {
  return path.join(groupFolder(groupId), "usage.json");
}

/** Null when there is no file yet. Throws when it can't be read. */
async function readFileCounts(groupId: string): Promise<UsageFile | null> {
  try {
    return usageFile.parse(JSON.parse(await readFile(usagePath(groupId), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function merge(saved: UsageFile, added: UsageFile): UsageFile {
  const entries = { ...saved.entries };
  for (const [id, { opened, found, last }] of Object.entries(added.entries)) {
    const old = entries[id];
    entries[id] = old ? { opened: old.opened + opened, found: old.found + found, last } : { opened, found, last };
  }
  return { ...saved, newChats: saved.newChats + added.newChats, entries };
}

async function entryIds(group: GroupRef): Promise<Set<string>> {
  const doc = await loadDoc(group);
  return new Set([...doc.memories, ...doc.decisions].map((entry) => entry.id));
}

function keepExisting(usage: UsageFile, ids: Set<string>): UsageFile {
  return { ...usage, entries: Object.fromEntries(Object.entries(usage.entries).filter(([id]) => ids.has(id))) };
}

/** Writes the waiting counts now. Takes the groups lock, so never await it inside withGroup. */
export async function flushUsage(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  const waiting = [...pending];
  pending.clear();
  for (const [groupId, added] of waiting) {
    try {
      // withGroup refuses a deleted group, so this can't bring back its folder.
      await withGroup(groupId, async (group) => {
        const ids = await entryIds(group);
        const saved = await readFileCounts(groupId).catch((error: unknown) => {
          console.error("[project-memory] usage.json can't be read, so the counts start over", error);
          return emptyUsage();
        });
        // A group's folder appears with its first entry, not with a count.
        if (!saved && !ids.size) return;
        if (stopped?.aborted) return;
        const usage = keepExisting(merge(saved ?? { ...emptyUsage(), since: added.since }, added), ids);
        await writeAtomic(usagePath(groupId), `${JSON.stringify(usage, null, 2)}\n`);
      });
    } catch (error) {
      // A refusal means the group is gone or groups.json can't be read.
      if (!(error instanceof MemoryRefusal)) console.error("[project-memory] could not save usage counts", error);
    }
  }
}

/** The group's counts, with the ones still waiting to be written. Null when nothing was counted. Throws on a broken file. */
export async function readUsage(groupId: string): Promise<UsageCounts | null> {
  const saved = await readFileCounts(groupId);
  const waiting = pending.get(groupId);
  if (!saved && !waiting) return null;
  let usage = saved && waiting ? merge(saved, waiting) : (saved ?? waiting)!;
  try {
    usage = keepExisting(usage, await entryIds({ groupId, name: groupId }));
  } catch (error) {
    console.error("[project-memory] could not load a group to check its usage counts", error);
  }
  const entries = Object.values(usage.entries);
  const sum = (field: "opened" | "found") => entries.reduce((total, entry) => total + entry[field], 0);
  return { since: usage.since, newChats: usage.newChats, entries: usage.entries, opened: sum("opened"), found: sum("found") };
}
