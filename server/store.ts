import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { copyFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  CHANGE_ID_PATTERN,
  DECISION_DETAILS_MAX,
  DECISION_ID_PATTERN,
  DECISION_TITLE_MAX,
  DECISION_WHY_MAX,
  INJECT_BUDGET_BYTES,
  MAX_LOG_ENTRIES,
  MEMORY_BODY_MAX,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_TITLE_MAX,
  PLUGIN_ID,
  PROJECT_MAX_BYTES,
  decisionEntry,
  memoryChange,
  memoryEntry,
  timelineRowData,
  type ChangeAction,
  type DecisionEntry,
  type EntryKind,
  type MemoryChange,
  type MemoryEntry,
  type MemoryType,
  type TimelineRowData,
} from "../shared/memory";
import {
  MAX_ID_NUMBER,
  allocateDecisionId,
  allocateGroupNoteId,
  allocateMemoryId,
  emptyDoc,
  isGroupNoteId,
  isMemoryFileId,
  normalizeBlock,
  oneLine,
  parseDecisions,
  parseMemory,
  renderDecisions,
  renderMemory,
  sortMemories,
  today,
  type MemoryDoc,
} from "./format";
import { APPLIES_MAX, entryVersion, groupId, type GroupDraft, type GroupEntry } from "../shared/groups";
import { findSecret } from "./secrets";
import { findSimilar, type Candidate } from "./similar";
import { contentHash, measureBlock, measureGrowth } from "./prompt";

export const DATA_ROOT = path.join(
  process.env.PASEO_HOME || path.join(homedir(), ".paseo"),
  "plugin-data",
  PLUGIN_ID,
);

export interface ProjectRef {
  /** Paseo projectKey, or a fallback when the host doesn't report one. */
  key: string;
  name: string;
  /** Paseo's id for it. Optional because only matching a project to its group needs it. */
  projectId?: string;
}

/** A group's memory folder. Take both fields from groups.json (see server/groups.ts). */
export interface GroupRef {
  groupId: string;
  name: string;
}

/** Whose memory to load or change. */
export type MemoryRef = ProjectRef | GroupRef;

function isGroup(ref: MemoryRef): ref is GroupRef {
  return "groupId" in ref;
}

export interface Actor {
  agentId: string | null;
  agentTitle: string | null;
  /** Written to the entry's `by` field. */
  by: string;
}

const snapshot = z.object({ memories: z.array(memoryEntry), decisions: z.array(decisionEntry) });
type Snapshot = z.infer<typeof snapshot>;
const affectedIds = z.object({ memories: z.array(z.string()), decisions: z.array(z.string()) });
type Affected = z.infer<typeof affectedIds>;

/** A change as stored in the log: enough to undo it and to refresh its chat row. */
const storedChange = memoryChange.extend({
  before: snapshot,
  after: snapshot,
  affected: affectedIds,
  row: timelineRowData.nullable(),
});
type StoredChange = z.infer<typeof storedChange>;

const logSchema = z.object({
  version: z.literal(2),
  /** Decision counter, kept here too so a hand edit of decisions.md can't make ids repeat. */
  next: z
    .object({
      d: z.number(),
      /** Groups only: the note counter. */
      m: z.number().int().positive().optional().catch(undefined),
    })
    .optional(),
  changes: z.array(z.unknown()),
});

interface ChangeLog {
  nextDecision: number;
  nextMemory?: number;
  changes: StoredChange[];
}

/** Files above this are not loaded, so a runaway hand edit can't flood every agent's prompt. */
export const MAX_FILE_BYTES = 256 * 1024;
/** Hand edits past this (all memory files together) stop the folder from loading at all. */
const MAX_READ_BYTES = 4 * PROJECT_MAX_BYTES;
const MAX_MEMORY_FILES = 500;

/** A refusal the agent (or the panel user) should read and act on, not a crash. */
export class MemoryRefusal extends Error {}

/** The group entry isn't the one the user saw. Nothing was written. `current` is null when it's gone. */
export class EntryChanged extends Error {
  constructor(readonly current: GroupEntry | null) {
    super("The entry changed.");
  }
}

/** Skipped file names already logged, so each one is reported once. */
const warned = new Set<string>();
function warnOnce(file: string, message: string): void {
  if (warned.has(file)) return;
  warned.add(file);
  console.warn(`[project-memory] ${message}`);
}

const changes = new EventEmitter();
changes.setMaxListeners(0);

/**
 * Locks. There are two kinds: the groups lock, for groups.json, and one entry lock per project or
 * group folder. Two rules, or writes hang forever:
 *
 * 1. Take the groups lock first, then an entry lock. Never the other way around.
 * 2. Locks aren't reentrant. Inside withGroupsLock call the functions here that change entries
 *    (they take the entry lock), but not the ones in groups.ts that change groups.json.
 *
 * Every change to a group's entries runs inside withGroup (groups.ts), which takes the groups lock
 * and checks again that the group is still there. Otherwise it could bring back the folder of a deleted group.
 */
const locks = new Map<string, Promise<unknown>>();

export function slugFor(key: string): string {
  const readable = key
    .replace(/^[a-z]+:/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._]+|_+$/g, "")
    .slice(0, 80);
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 10);
  return `${readable || "project"}-${hash}`;
}

/** A `path:` key made from a missing root. Every workspace without a project would share its folder. */
const ROOTLESS_KEY = /^path:\s*(?:null|undefined)?\s*$/;

/** False for a key that names no project. */
export function isProjectKey(key: unknown): key is string {
  return typeof key === "string" && key.trim() !== "" && !ROOTLESS_KEY.test(key);
}

/** Throws on a key that names no project, so no folder is ever read or made for it. */
export function projectFolder(project: ProjectRef): string {
  if (!isProjectKey(project.key)) {
    throw new Error(`"${String(project.key)}" is not a project key, so it has no memory folder.`);
  }
  return path.join(DATA_ROOT, slugFor(project.key));
}

/** Throws on an id that isn't a group id, so it can't point outside groups/. */
export function groupFolder(id: string): string {
  return path.join(DATA_ROOT, "groups", groupId.parse(id));
}

/**
 * The name and key for the decisions.md header. A group's name isn't in there: after a rename the
 * old one would stay in the file, and it can be a client's name.
 */
function headerDoc(ref: MemoryRef): MemoryDoc {
  return isGroup(ref) ? emptyDoc(ref.groupId, `group:${ref.groupId}`) : emptyDoc(ref.name, ref.key);
}

function folderOf(ref: MemoryRef): string {
  return isGroup(ref) ? groupFolder(ref.groupId) : projectFolder(ref);
}

function decisionsFile(project: MemoryRef): string {
  return path.join(folderOf(project), "decisions.md");
}

function memoriesDir(project: MemoryRef): string {
  return path.join(folderOf(project), "memories");
}

function memoryFile(project: MemoryRef, id: string): string {
  return path.join(memoriesDir(project), `${id}.md`);
}

function logFile(project: MemoryRef): string {
  return path.join(folderOf(project), "changes.json");
}

/** Serializes writes to groups.json inside this process. See the rules at `locks`. */
export function withGroupsLock<T>(task: () => Promise<T>): Promise<T> {
  return serialize("groups.json", task);
}

/** The entry lock: serializes writes to one project's or group's folder inside this process. */
export function withLock<T>(ref: MemoryRef, task: () => Promise<T>): Promise<T> {
  // A project slug always ends in a hash and has no slash, so these keys can't clash.
  return serialize(isGroup(ref) ? `groups/${ref.groupId}` : slugFor(ref.key), task);
}

function serialize<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
  const previous = locks.get(lockKey) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  locks.set(lockKey, next);
  void next
    .finally(() => {
      if (locks.get(lockKey) === next) locks.delete(lockKey);
    })
    .catch(() => undefined);
  return next;
}

export async function writeAtomic(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temp, content, "utf8");
  await rename(temp, file);
}

async function removeFile(file: string): Promise<void> {
  try {
    await unlink(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function sizeOf(file: string): Promise<number | null> {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function oneByOne<T>(ids: string[], task: (id: string) => Promise<T>): Promise<T[]> {
  const results: T[] = [];
  for (const id of ids) results.push(await task(id));
  return results;
}

/** The raw files of a project or group, as last read. Kept to back up hand edits before a rewrite. */
interface Sources {
  decisions: string | null;
  memories: Map<string, string>;
  /** Every *.md name in memories/, loaded or not, so a new memory never overwrites a file. */
  fileIds: Set<string>;
}

async function readSources(project: MemoryRef): Promise<Sources> {
  const group = isGroup(project);
  const decisionsPath = decisionsFile(project);
  const decisionsSize = await sizeOf(decisionsPath);
  if (decisionsSize !== null && decisionsSize > MAX_FILE_BYTES) {
    throw new MemoryRefusal(
      `decisions.md is ${Math.round(decisionsSize / 1024)} KB, over the ${MAX_FILE_BYTES / 1024} KB limit. ` +
        `Trim it by hand: ${decisionsPath}`,
    );
  }
  let names: string[] = [];
  try {
    names = await readdir(memoriesDir(project));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const fileIds = new Set<string>();
  const wanted: string[] = [];
  for (const name of names) {
    if (!name.endsWith(".md")) continue;
    const id = name.slice(0, -".md".length);
    fileIds.add(id);
    if (group ? isGroupNoteId(id) : isMemoryFileId(id)) wanted.push(id);
    else {
      const rule = group ? "group notes must be named m<number>.md" : "memory file names must be kebab-case ids";
      warnOnce(memoryFile(project, id), `skipped ${name}: ${rule}`);
    }
  }
  if (wanted.length > MAX_MEMORY_FILES) {
    throw new MemoryRefusal(`The memory folder holds ${wanted.length} files, over ${MAX_MEMORY_FILES}. Clean it up by hand: ${memoriesDir(project)}`);
  }
  // One file at a time for a group: when its disk hangs, the other threads are still free for projects.
  const forEachId = <T>(ids: string[], task: (id: string) => Promise<T>) =>
    group ? oneByOne(ids, task) : Promise.all(ids.map(task));
  const sizes = await forEachId(wanted, (id) => sizeOf(memoryFile(project, id)));
  let total = decisionsSize ?? 0;
  const load: string[] = [];
  wanted.forEach((id, index) => {
    const size = sizes[index];
    if (size === null) return;
    if (size > MAX_FILE_BYTES) {
      warnOnce(memoryFile(project, id), `skipped memories/${id}.md: ${size} bytes is over the file limit`);
      return;
    }
    total += size;
    load.push(id);
  });
  if (total > MAX_READ_BYTES) {
    throw new MemoryRefusal(
      `The ${group ? "group" : "project"} memory folder is ${Math.round(total / 1024)} KB, far over the ${PROJECT_MAX_BYTES / 1024} KB limit. ` +
        `Trim it by hand: ${folderOf(project)}`,
    );
  }
  const memories = new Map<string, string>();
  const texts = await forEachId(load, (id) => readOptional(memoryFile(project, id)));
  load.forEach((id, index) => {
    const text = texts[index];
    if (text !== null) memories.set(id, text);
  });
  return { decisions: await readOptional(decisionsPath), memories, fileIds };
}

function docFrom(project: MemoryRef, sources: Sources): MemoryDoc {
  const group = isGroup(project);
  const doc = headerDoc(project);
  if (sources.decisions !== null) {
    const parsed = parseDecisions(sources.decisions, group);
    doc.decisions = parsed.decisions;
    doc.nextDecision = parsed.nextDecision;
  }
  for (const [id, text] of sources.memories) doc.memories.push(parseMemory(id, text, group));
  if (group) {
    // Every note file counts, also one that was too big to load.
    const numbers = [...sources.fileIds].filter(isGroupNoteId).map((id) => Number(id.slice(1)));
    doc.nextMemory = Math.max(0, ...numbers) + 1;
  }
  doc.memories = sortMemories(doc.memories);
  return doc;
}

export async function loadDoc(project: MemoryRef): Promise<MemoryDoc> {
  return docFrom(project, await readSources(project));
}

async function readLog(project: MemoryRef): Promise<ChangeLog> {
  const file = logFile(project);
  const source = await readOptional(file);
  const empty: ChangeLog = { nextDecision: 1, changes: [] };
  if (source === null) return empty;
  let parsed: z.infer<typeof logSchema>;
  try {
    parsed = logSchema.parse(JSON.parse(source));
  } catch (error) {
    // Keep the unreadable file for inspection instead of overwriting it.
    console.error("[project-memory] change log unreadable, moved aside", error);
    await rename(file, `${file}.bad`).catch(() => undefined);
    return empty;
  }
  const entries: StoredChange[] = [];
  for (const raw of parsed.changes) {
    const change = storedChange.safeParse(raw);
    if (change.success) entries.push(change.data);
  }
  return { nextDecision: parsed.next?.d ?? 1, nextMemory: parsed.next?.m, changes: entries };
}

async function writeLog(project: MemoryRef, log: ChangeLog): Promise<boolean> {
  // JSON leaves `m` out for projects, where it's undefined.
  const body = { version: 2, next: { d: log.nextDecision, m: log.nextMemory }, changes: log.changes.slice(-MAX_LOG_ENTRIES) };
  try {
    await writeAtomic(logFile(project), `${JSON.stringify(body, null, 2)}\n`);
    return true;
  } catch (error) {
    console.error("[project-memory] change log write failed", error);
    return false;
  }
}

export async function readRecent(project: MemoryRef): Promise<MemoryChange[]> {
  const log = (await readLog(project)).changes;
  return log
    .slice()
    .reverse()
    .map((change) => memoryChange.parse(change));
}

const ANY_CHANGE = "*";
const GROUP_ENTRIES_CHANGE = "group-entries";

/** Fires with the project's slug after any plugin write to any project. Group writes don't fire it. */
export function onAnyChange(listener: (slug: string) => void): () => void {
  changes.on(ANY_CHANGE, listener);
  return () => changes.off(ANY_CHANGE, listener);
}

/** Fires with the group id after any plugin write to a group's entries. */
export function onGroupEntriesChange(listener: (groupId: string) => void): () => void {
  changes.on(GROUP_ENTRIES_CHANGE, listener);
  return () => changes.off(GROUP_ENTRIES_CHANGE, listener);
}

function emitChange(project: MemoryRef): void {
  if (isGroup(project)) {
    changes.emit(GROUP_ENTRIES_CHANGE, project.groupId);
    return;
  }
  const slug = slugFor(project.key);
  changes.emit(slug);
  changes.emit(ANY_CHANGE, slug);
}

export function onProjectChange(project: ProjectRef, listener: () => void): () => void {
  const event = slugFor(project.key);
  changes.on(event, listener);
  return () => changes.off(event, listener);
}

export function findMemory(doc: MemoryDoc, id: string): MemoryEntry | undefined {
  return doc.memories.find((entry) => entry.id === id);
}

export function findDecision(doc: MemoryDoc, id: string): DecisionEntry | undefined {
  return doc.decisions.find((entry) => entry.id === id);
}

function sameEntry(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function diff(before: MemoryDoc, after: MemoryDoc): Affected {
  const memoryIds = new Set([...before.memories, ...after.memories].map((entry) => entry.id));
  const decisionIds = new Set([...before.decisions, ...after.decisions].map((entry) => entry.id));
  return {
    memories: [...memoryIds].filter((id) => !sameEntry(findMemory(before, id), findMemory(after, id))),
    decisions: [...decisionIds].filter((id) => !sameEntry(findDecision(before, id), findDecision(after, id))),
  };
}

function takeSnapshot(doc: MemoryDoc, affected: Affected): Snapshot {
  return {
    memories: affected.memories.flatMap((id) => structuredClone(findMemory(doc, id)) ?? []),
    decisions: affected.decisions.flatMap((id) => structuredClone(findDecision(doc, id)) ?? []),
  };
}

function newChangeId(): string {
  return `chg_${randomBytes(8).toString("hex")}`;
}

// Field cleaning. Every save and edit goes through these, from agents and from the panel.

/** The message names the kind of secret, never the text, since it goes to the chat. */
function refuseSecret(text: string, label: string): void {
  const found = findSecret(text);
  if (!found) return;
  throw new MemoryRefusal(
    `Nothing was saved: ${label.charAt(0).toLowerCase()}${label.slice(1)} seems to contain ${found}. Memory is sent to ` +
      "model providers, so leave the value out and say where it's kept instead, like \"the key is in .env\".",
  );
}

export function cleanLine(value: string, max: number, label: string): string {
  const text = oneLine(value);
  if (!text) throw new MemoryRefusal(`${label} is empty.`);
  if (text.length > max) {
    throw new MemoryRefusal(`${label} is ${text.length} characters; keep it to ${max} at most. Make it one short line.`);
  }
  refuseSecret(text, label);
  return text;
}

export function cleanOptionalLine(value: string | null | undefined, max: number, label: string): string | null {
  if (value === undefined || value === null) return null;
  const text = oneLine(value);
  if (!text) return null;
  if (text.length > max) {
    throw new MemoryRefusal(`${label} is ${text.length} characters; keep it to ${max} at most. Make it one short line.`);
  }
  refuseSecret(text, label);
  return text;
}

function cleanBody(value: string): string {
  const body = normalizeBlock(value);
  if (body.length > MEMORY_BODY_MAX) {
    throw new MemoryRefusal(
      `The body is ${body.length} characters; keep it to ${MEMORY_BODY_MAX} at most. Keep only what a future agent needs, ` +
        "or split it into two memories linked with [[id]].",
    );
  }
  refuseSecret(body, "The body");
  return body;
}

function cleanDetails(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const details = normalizeBlock(value);
  if (!details) return null;
  if (details.length > DECISION_DETAILS_MAX) {
    throw new MemoryRefusal(`The details are ${details.length} characters; keep them to ${DECISION_DETAILS_MAX} at most.`);
  }
  refuseSecret(details, "The details text");
  return details;
}

// Limits

function contentBytes(doc: MemoryDoc): number {
  let total = Buffer.byteLength(renderDecisions(doc), "utf8");
  for (const memory of doc.memories) total += Buffer.byteLength(renderMemory(memory), "utf8");
  return total;
}

function kb(bytes: number): string {
  return (bytes / 1024).toFixed(1);
}

/**
 * Refuses a change that grows memory past a limit. A change that shrinks it always passes.
 * `block: false` skips the block budget, for changes that only move a date. Groups never have one:
 * the group gives way when a prompt is built.
 */
function checkLimits(before: MemoryDoc, after: MemoryDoc, now: Date, { block = true, group = false } = {}): void {
  const blockAfter = block && !group ? measureBlock(after, now) : 0;
  // Growth is also checked without the decision title lines and the details markers.
  if (
    blockAfter > INJECT_BUDGET_BYTES &&
    blockAfter > measureBlock(before, now) &&
    measureGrowth(after, now) > measureGrowth(before, now)
  ) {
    throw new MemoryRefusal(
      `Memory is full: merge, shorten or remove something. The always-loaded block would be ${kb(blockAfter)} KB, ` +
        `over the ${INJECT_BUDGET_BYTES / 1024} KB limit. Shorten long descriptions or status bodies, merge memories ` +
        "on the same topic, or remove status memories for finished work.",
    );
  }
  const folderAfter = contentBytes(after);
  if (folderAfter > PROJECT_MAX_BYTES && folderAfter > contentBytes(before)) {
    if (group) throw new MemoryRefusal("The group is full: merge, shorten or remove something.");
    throw new MemoryRefusal(
      `Memory is full: merge, shorten or remove something. The project memory files would take ${kb(folderAfter)} KB, ` +
        `over the ${PROJECT_MAX_BYTES / 1024} KB limit. Shorten long bodies or details, or remove memories and ` +
        "decisions that no longer matter.",
    );
  }
}

// Writes

/**
 * A rewrite drops anything the parser didn't understand (prose, odd fields), so keep the
 * hand-edited original next to it as .bak when that happens.
 */
async function backupIfLossy(file: string, source: string | null, reparsed: string | null): Promise<void> {
  if (source === null || reparsed === null || source === reparsed) return;
  await copyFile(file, `${file}.bak`).catch((error: unknown) =>
    console.error("[project-memory] backup before rewrite failed", error),
  );
}

/** Writes only the files the affected entries live in. */
async function writeAffected(project: MemoryRef, doc: MemoryDoc, sources: Sources, affected: Affected): Promise<void> {
  const group = isGroup(project);
  for (const id of affected.memories) {
    const file = memoryFile(project, id);
    const memory = findMemory(doc, id);
    if (!memory) {
      await removeFile(file);
      continue;
    }
    const source = sources.memories.get(id) ?? null;
    await backupIfLossy(file, source, source === null ? null : renderMemory(parseMemory(id, source, group)));
    await writeAtomic(file, renderMemory(memory));
  }
  if (affected.decisions.length) {
    const file = decisionsFile(project);
    const source = sources.decisions;
    if (source !== null) {
      const parsed = parseDecisions(source, group);
      const reparsed = renderDecisions({ ...headerDoc(project), ...parsed });
      await backupIfLossy(file, source, reparsed);
    }
    await writeAtomic(file, renderDecisions(doc));
  }
}

/** Gives hand-written entries a date right before their file is written. */
function fillDates(doc: MemoryDoc, affected: Affected, date: string): void {
  for (const id of affected.memories) {
    const memory = findMemory(doc, id);
    if (!memory) continue;
    if (!memory.updated) memory.updated = date;
    if (!memory.created) memory.created = memory.updated;
  }
  if (affected.decisions.length) {
    for (const decision of doc.decisions) if (!decision.date) decision.date = date;
  }
}

export interface MutationResult {
  undoSaved?: boolean;
  /** Null when the change turned out to change nothing. */
  change: MemoryChange | null;
  memory: MemoryEntry | null;
  decision: DecisionEntry | null;
  doc: MemoryDoc;
  /** The chat row stored with the change, if any. */
  row: TimelineRowData | null;
  /** Decisions made active again by removing the decision that superseded them. */
  reactivated: string[];
  /** contentHash before and after the change, both taken under the project lock. */
  hashBefore: string;
  hashAfter: string;
  /** Set by saveMemory when an update changed the memory's title. */
  titleChanged?: boolean;
  /** Set by saveMemory when an update changed the body but left the description as it was. */
  descriptionKept?: boolean;
}

/** Where an agent change's chat row goes. */
export interface RowTarget {
  workspaceId: string;
  /** The project is in a group right now. */
  inGroup?: boolean;
}

interface ApplyContext {
  log: StoredChange[];
  now: Date;
  date: string;
  /** Memory ids in use now or in the change log, so a new memory never takes an old id. */
  takenMemoryIds: Set<string>;
}

interface ApplySummary {
  kind: EntryKind;
  entryId: string;
  replaced?: string[];
  reactivated?: string[];
  /** Skip the size limits (removes must always work). */
  skipLimits?: boolean;
  /** Skip only the block budget (the change just moves a date; buildInjection trims the block). */
  skipBlockLimit?: boolean;
}

function makeRow(
  project: ProjectRef,
  target: RowTarget,
  change: StoredChange,
  replaced: string[],
): TimelineRowData {
  const memory = change.kind === "memory"
    ? (change.after.memories.find((entry) => entry.id === change.entryId) ??
      change.before.memories.find((entry) => entry.id === change.entryId))
    : undefined;
  const decision = change.kind === "decision"
    ? (change.after.decisions.find((entry) => entry.id === change.entryId) ??
      change.before.decisions.find((entry) => entry.id === change.entryId))
    : undefined;
  const saved = change.action === "add" || change.action === "update";
  return {
    workspaceId: target.workspaceId,
    changeId: change.id,
    action: change.action,
    kind: change.kind,
    entryId: change.entryId,
    memoryType: memory?.type ?? null,
    title: change.title,
    summary: memory ? memory.description || null : (decision?.why ?? null),
    replaced,
    projectName: project.name,
    ...(target.inGroup && saved && memory?.type !== "status" ? { canShare: true } : {}),
    undone: false,
  };
}

/**
 * Runs one change under the entry lock: load, apply, check limits, diff, then write the
 * touched files and the log. Group changes are logged without an agent or a chat row, so a group's
 * files never say who shared something.
 */
async function mutate(
  project: MemoryRef,
  actor: Actor,
  action: ChangeAction,
  apply: (doc: MemoryDoc, context: ApplyContext) => ApplySummary,
  rowTarget?: RowTarget,
): Promise<MutationResult> {
  return withLock(project, async () => {
    const group = isGroup(project);
    const sources = await readSources(project);
    const doc = docFrom(project, sources);
    const log = await readLog(project);
    doc.nextDecision = Math.min(MAX_ID_NUMBER + 1, Math.max(doc.nextDecision, log.nextDecision));
    if (doc.nextMemory !== undefined) doc.nextMemory = Math.max(doc.nextMemory, log.nextMemory ?? 1);
    const before = structuredClone(doc);
    const hashBefore = contentHash(before);
    const now = new Date();
    const date = today(now);
    const takenMemoryIds = new Set([
      ...sources.fileIds,
      ...doc.memories.map((entry) => entry.id),
      ...log.changes.filter((change) => change.kind === "memory").map((change) => change.entryId),
    ]);
    const summary = apply(doc, { log: log.changes, now, date, takenMemoryIds });
    const affected = diff(before, doc);
    const memory = summary.kind === "memory" ? (findMemory(doc, summary.entryId) ?? null) : null;
    const decision = summary.kind === "decision" ? (findDecision(doc, summary.entryId) ?? null) : null;
    const reactivated = summary.reactivated ?? [];
    if (!affected.memories.length && !affected.decisions.length) {
      return { change: null, memory, decision, doc, row: null, reactivated, hashBefore, hashAfter: hashBefore };
    }
    fillDates(doc, affected, date);
    if (!summary.skipLimits) checkLimits(before, doc, now, { block: !summary.skipBlockLimit, group });

    const subject =
      summary.kind === "memory"
        ? (findMemory(doc, summary.entryId) ?? findMemory(before, summary.entryId))
        : (findDecision(doc, summary.entryId) ?? findDecision(before, summary.entryId));
    const change: StoredChange = {
      id: newChangeId(),
      at: now.toISOString(),
      action,
      kind: summary.kind,
      entryId: summary.entryId,
      title: subject?.title ?? summary.entryId,
      agentId: group ? null : actor.agentId,
      agentTitle: group ? null : actor.agentTitle,
      undone: false,
      before: takeSnapshot(before, affected),
      after: takeSnapshot(doc, affected),
      affected,
      row: null,
    };
    if (rowTarget && !isGroup(project)) change.row = makeRow(project, rowTarget, change, summary.replaced ?? []);

    await writeAffected(project, doc, sources, affected);
    const undoSaved = await writeLog(project, {
      nextDecision: doc.nextDecision,
      nextMemory: doc.nextMemory,
      changes: [...log.changes, change],
    });
    if (!undoSaved && change.row) change.row.undoSaved = false;
    emitChange(project);
    return {
      undoSaved,
      change: memoryChange.parse(change),
      memory: summary.kind === "memory" ? (findMemory(doc, summary.entryId) ?? null) : null,
      decision: summary.kind === "decision" ? (findDecision(doc, summary.entryId) ?? null) : null,
      doc,
      row: change.row,
      reactivated,
      hashBefore,
      hashAfter: contentHash(doc),
    };
  });
}

// Duplicate check

function similarRefusal(kind: EntryKind, candidates: Candidate[]): MemoryRefusal {
  const list = candidates.map((candidate) => `- [${candidate.id}] ${candidate.text}`).join("\n");
  if (kind === "memory") {
    return new MemoryRefusal(
      `Similar memories already exist:\n${list}\nUpdate one of these with \`updates: <id>\`, or save anyway with \`new: true\`.`,
    );
  }
  return new MemoryRefusal(
    `Similar decisions already exist:\n${list}\nTo correct or add to one, save again with \`updates: <id>\`. ` +
      'If the user changed the decision, use `supersedes: ["<id>"]`. To keep both, save anyway with `new: true`.',
  );
}

// Operations

export interface SaveMemoryInput {
  title?: string;
  description?: string;
  type?: MemoryType;
  body?: string;
  /** Id of an existing memory to change instead of adding one. */
  updates?: string;
  /** YYYY-MM-DD the memory was last true, for imports. Defaults to today. */
  date?: string;
  /** Skip the duplicate check. */
  force?: boolean;
}

export async function saveMemory(
  project: ProjectRef,
  actor: Actor,
  input: SaveMemoryInput,
  rowTarget?: RowTarget,
): Promise<MutationResult> {
  const title = input.title === undefined ? undefined : cleanLine(input.title, MEMORY_TITLE_MAX, "The title");
  const description =
    input.description === undefined ? undefined : cleanLine(input.description, MEMORY_DESCRIPTION_MAX, "The description");
  const body = input.body === undefined ? undefined : cleanBody(input.body);
  let titleChanged = false;
  let descriptionKept = false;
  const result = await mutate(
    project,
    actor,
    input.updates ? "update" : "add",
    (doc, { date: todayDate, takenMemoryIds }) => {
      const date = cleanDate(input.date, todayDate) ?? todayDate;
      if (input.updates) {
        const target = findMemory(doc, input.updates);
        if (!target) {
          throw new MemoryRefusal(`updates: memory "${input.updates}" does not exist. Read the memory index again for current ids.`);
        }
        titleChanged = title !== undefined && title !== target.title;
        descriptionKept = body !== undefined && body !== target.body && (description ?? target.description) === target.description;
        const onlyDate = [title, description, input.type, body].every((value) => value === undefined);
        Object.assign(target, {
          title: title ?? target.title,
          description: description ?? target.description,
          type: input.type ?? target.type,
          body: body ?? target.body,
          updated: date,
          by: actor.by,
        });
        // Saving it again unchanged only resets its date, like Still true in the panel.
        return { kind: "memory", entryId: target.id, skipBlockLimit: onlyDate };
      }
      if (title === undefined) throw new MemoryRefusal("A new memory needs a `title`.");
      if (description === undefined) {
        throw new MemoryRefusal("A new memory needs a `description`: one line that states the fact itself.");
      }
      if (!input.type) throw new MemoryRefusal("A new memory needs a `type`: context, status or gotcha.");
      if (!input.force) {
        const similar = findSimilar(
          `${title} ${description}`,
          title,
          doc.memories.map((memory) => ({
            id: memory.id,
            title: memory.title,
            words: `${memory.title} ${memory.description}`,
            text: memory.description ? `${memory.title}: ${memory.description}` : memory.title,
          })),
        );
        if (similar.length) throw similarRefusal("memory", similar);
      }
      const id = allocateMemoryId(title, takenMemoryIds);
      doc.memories.push({
        id,
        type: input.type,
        title,
        description,
        body: body ?? "",
        updated: date,
        created: date,
        by: actor.by,
      });
      return { kind: "memory", entryId: id };
    },
    rowTarget,
  );
  return result.change ? { ...result, titleChanged, descriptionKept } : result;
}

export interface SaveDecisionInput {
  title: string;
  why?: string | null;
  details?: string | null;
  supersedes?: string[];
  /** YYYY-MM-DD when the decision was made, for imports. Defaults to today. */
  date?: string;
  force?: boolean;
}

/** Accepts a real YYYY-MM-DD date that isn't in the future. */
function cleanDate(value: string | undefined, today: string): string | null {
  if (value === undefined) return null;
  const date = value.trim();
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`));
  if (!valid || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
    throw new MemoryRefusal(`date: "${value}" is not a valid YYYY-MM-DD date.`);
  }
  if (date > today) throw new MemoryRefusal(`date: ${date} is in the future.`);
  return date;
}

export async function saveDecision(
  project: ProjectRef,
  actor: Actor,
  input: SaveDecisionInput,
  rowTarget?: RowTarget,
): Promise<MutationResult> {
  const title = cleanLine(input.title, DECISION_TITLE_MAX, "The title");
  const why = cleanOptionalLine(input.why, DECISION_WHY_MAX, "The reason (why)");
  const details = cleanDetails(input.details);
  const supersedes = [...new Set(input.supersedes ?? [])];
  return mutate(
    project,
    actor,
    "add",
    (doc, { date }) => {
      for (const old of supersedes) {
        if (!DECISION_ID_PATTERN.test(old)) throw new MemoryRefusal(`supersedes: "${old}" is not a decision id.`);
        const target = findDecision(doc, old);
        if (!target) throw new MemoryRefusal(`supersedes: ${old} does not exist. Read the decisions again for current ids.`);
        if (target.supersededBy) {
          throw new MemoryRefusal(`${old} is already superseded by ${target.supersededBy}; supersede ${target.supersededBy} instead.`);
        }
      }
      if (!input.force) {
        const similar = findSimilar(
          `${title} ${why ?? ""}`,
          title,
          doc.decisions
            .filter((decision) => !decision.supersededBy && !supersedes.includes(decision.id))
            .map((decision) => ({
              id: decision.id,
              title: decision.title,
              words: `${decision.title} ${decision.why ?? ""}`,
              text: decision.why ? `${decision.title} (why: ${decision.why})` : decision.title,
            })),
        );
        if (similar.length) throw similarRefusal("decision", similar);
      }
      const decided = cleanDate(input.date, date) ?? date;
      const id = allocateDecisionId(doc);
      for (const old of supersedes) findDecision(doc, old)!.supersededBy = id;
      doc.decisions.push({ id, title, why, details, date: decided, by: actor.by, supersedes, supersededBy: null });
      return { kind: "decision", entryId: id, replaced: supersedes };
    },
    rowTarget,
  );
}

export interface MemoryFields {
  title: string;
  description: string;
  type: MemoryType;
  body: string;
}

export interface DecisionFields {
  title: string;
  why: string | null;
  details: string | null;
}

function cleanMemoryFields(fields: MemoryFields): MemoryFields {
  return {
    title: cleanLine(fields.title, MEMORY_TITLE_MAX, "The title"),
    description: cleanLine(fields.description, MEMORY_DESCRIPTION_MAX, "The description"),
    type: fields.type,
    body: cleanBody(fields.body),
  };
}

function cleanDecisionFields(fields: DecisionFields): DecisionFields {
  return {
    title: cleanLine(fields.title, DECISION_TITLE_MAX, "The title"),
    why: cleanOptionalLine(fields.why, DECISION_WHY_MAX, "The reason (why)"),
    details: cleanDetails(fields.details),
  };
}

/** A panel edit of a memory. */
export async function updateMemory(project: ProjectRef, actor: Actor, id: string, input: MemoryFields): Promise<MutationResult> {
  const fields = cleanMemoryFields(input);
  return mutate(project, actor, "update", (doc, { date }) => {
    const target = findMemory(doc, id);
    if (!target) throw new MemoryRefusal(`Memory "${id}" does not exist.`);
    Object.assign(target, fields, { updated: date, by: actor.by });
    return { kind: "memory", entryId: id };
  });
}

/**
 * An edit of a decision, from the panel or an agent's `updates`. Fields left undefined stay as
 * they are. It keeps its id, date and author, so a typo fix doesn't move it up.
 */
export async function updateDecision(
  project: ProjectRef,
  actor: Actor,
  id: string,
  input: Partial<DecisionFields>,
  rowTarget?: RowTarget,
): Promise<MutationResult> {
  const fields: Partial<DecisionFields> = {};
  if (input.title !== undefined) fields.title = cleanLine(input.title, DECISION_TITLE_MAX, "The title");
  if (input.why !== undefined) fields.why = cleanOptionalLine(input.why, DECISION_WHY_MAX, "The reason (why)");
  if (input.details !== undefined) fields.details = cleanDetails(input.details);
  return mutate(
    project,
    actor,
    "update",
    (doc) => {
      const target = findDecision(doc, id);
      if (!target) throw new MemoryRefusal(`Decision ${id} does not exist.`);
      Object.assign(target, fields);
      return { kind: "decision", entryId: id };
    },
    rowTarget,
  );
}

/** Resolves an id from the remove tool: decision ids look like d3, anything else is a memory. */
export function kindOfId(id: string): EntryKind {
  return DECISION_ID_PATTERN.test(id) ? "decision" : "memory";
}

function applyRemove(doc: MemoryDoc, kind: EntryKind, id: string): ApplySummary {
  if (kind === "memory") {
    if (!findMemory(doc, id)) throw new MemoryRefusal(`Memory "${id}" does not exist.`);
    doc.memories = doc.memories.filter((entry) => entry.id !== id);
    return { kind, entryId: id, skipLimits: true };
  }
  if (!findDecision(doc, id)) throw new MemoryRefusal(`Decision ${id} does not exist.`);
  doc.decisions = doc.decisions.filter((entry) => entry.id !== id);
  const reactivated: string[] = [];
  for (const decision of doc.decisions) {
    // Decisions this one replaced become active again.
    if (decision.supersededBy === id) {
      decision.supersededBy = null;
      reactivated.push(decision.id);
    }
    decision.supersedes = decision.supersedes.filter((other) => other !== id);
  }
  return { kind, entryId: id, reactivated, skipLimits: true };
}

export function removeEntry(
  project: MemoryRef,
  actor: Actor,
  kind: EntryKind,
  id: string,
  rowTarget?: RowTarget,
): Promise<MutationResult> {
  return mutate(project, actor, "delete", (doc) => applyRemove(doc, kind, id), rowTarget);
}

/** Resets a memory's age without changing its content. Works for every memory type. */
export function markStillTrue(project: MemoryRef, actor: Actor, id: string): Promise<MutationResult> {
  return mutate(project, actor, "still-true", (doc, { date }) => {
    const target = findMemory(doc, id);
    if (!target) throw new MemoryRefusal(`Memory "${id}" does not exist.`);
    target.updated = date;
    return { kind: "memory", entryId: id, skipBlockLimit: true };
  });
}

export interface UndoResult {
  undoSaved?: boolean;
  undone: boolean;
  message: string;
  /** The undone change's chat row, marked undone, so the caller can re-append it. */
  row: TimelineRowData | null;
  agentId: string | null;
}

function describeAction(action: ChangeAction): string {
  switch (action) {
    case "add":
      return "adding";
    case "update":
      return "updating";
    case "delete":
      return "removing";
    case "still-true":
      return "marking still true";
    case "undo":
      return "undoing";
  }
}

export async function undoChange(project: MemoryRef, actor: Actor, changeId: string): Promise<UndoResult> {
  if (!CHANGE_ID_PATTERN.test(changeId)) return { undone: false, message: "Invalid change id.", row: null, agentId: null };
  let outcome: UndoResult = { undone: false, message: "", row: null, agentId: null };
  try {
    const result = await mutate(project, actor, "undo", (doc, { log }) => {
      const target = log.find((change) => change.id === changeId);
      if (!target) throw new MemoryRefusal("That change is too old to undo; edit the entry in the panel instead.");
      if (target.action === "undo") throw new MemoryRefusal("An undo can't be undone.");
      if (target.undone) throw new MemoryRefusal("Already undone.");
      for (const id of target.affected.memories) {
        const expected = target.after.memories.find((entry) => entry.id === id);
        if (!sameEntry(findMemory(doc, id), expected)) {
          throw new MemoryRefusal(`Memory "${id}" changed after this, so it can't be undone. Edit it in the panel.`);
        }
      }
      for (const id of target.affected.decisions) {
        const expected = target.after.decisions.find((entry) => entry.id === id);
        if (!sameEntry(findDecision(doc, id), expected)) {
          throw new MemoryRefusal(`Decision ${id} changed after this, so it can't be undone. Edit it in the panel.`);
        }
      }
      const memoryIds = new Set(target.affected.memories);
      const decisionIds = new Set(target.affected.decisions);
      doc.memories = doc.memories.filter((entry) => !memoryIds.has(entry.id));
      doc.decisions = doc.decisions.filter((entry) => !decisionIds.has(entry.id));
      doc.memories.push(...structuredClone(target.before.memories));
      doc.decisions.push(...structuredClone(target.before.decisions));
      doc.memories = sortMemories(doc.memories);
      target.undone = true;
      if (target.row) target.row = { ...target.row, undone: true };
      outcome = {
        undone: true,
        message: `Undid ${describeAction(target.action)} ${target.kind} ${target.entryId}.`,
        row: target.row,
        agentId: target.agentId,
      };
      return { kind: target.kind, entryId: target.entryId };
    });
    outcome.undoSaved = result.undoSaved;
    if (result.undoSaved === false) outcome.message += " Couldn't mark it as undone in Recent changes.";
  } catch (error) {
    if (error instanceof MemoryRefusal) return { undone: false, message: error.message, row: null, agentId: null };
    throw error;
  }
  return outcome;
}

export interface RowRefresh {
  row: TimelineRowData;
  agentId: string | null;
}

/**
 * An edit from an agent's chat row folds into that agent's change while the entry is still
 * exactly what the change left, so the row's Undo keeps working. Returns null when it can't
 * (the entry moved on), and the caller makes a normal edit instead.
 */
export async function amendFromRow(
  project: ProjectRef,
  changeId: string,
  edit: { kind: "memory"; id: string; fields: MemoryFields } | { kind: "decision"; id: string; fields: DecisionFields },
): Promise<{ memory: MemoryEntry | null; decision: DecisionEntry | null; refresh: RowRefresh | null; undoSaved: boolean } | null> {
  const fields = edit.kind === "memory" ? cleanMemoryFields(edit.fields) : cleanDecisionFields(edit.fields);
  return withLock(project, async () => {
    const sources = await readSources(project);
    const doc = docFrom(project, sources);
    const log = await readLog(project);
    const target = log.changes.find((change) => change.id === changeId);
    if (!target || target.kind !== edit.kind || target.entryId !== edit.id || target.undone) return null;
    if (target.action !== "add" && target.action !== "update") return null;
    const before = structuredClone(doc);
    const now = new Date();
    let memory: MemoryEntry | null = null;
    let decision: DecisionEntry | null = null;
    if (edit.kind === "memory") {
      const entry = findMemory(doc, edit.id);
      const snapshot = target.after.memories.find((item) => item.id === edit.id);
      if (!entry || !snapshot || !sameEntry(entry, snapshot)) return null;
      Object.assign(entry, fields);
      memory = entry;
      target.after.memories = target.after.memories.map((item) => (item.id === entry.id ? structuredClone(entry) : item));
    } else {
      const entry = findDecision(doc, edit.id);
      const snapshot = target.after.decisions.find((item) => item.id === edit.id);
      if (!entry || !snapshot || !sameEntry(entry, snapshot)) return null;
      Object.assign(entry, fields);
      decision = entry;
      target.after.decisions = target.after.decisions.map((item) => (item.id === entry.id ? structuredClone(entry) : item));
    }
    checkLimits(before, doc, now);
    const entry = memory ?? decision!;
    target.title = entry.title;
    if (target.row) {
      target.row = {
        ...target.row,
        title: entry.title,
        summary: memory ? memory.description || null : decision!.why,
        memoryType: memory ? memory.type : target.row.memoryType,
      };
    }
    const affected: Affected =
      edit.kind === "memory" ? { memories: [edit.id], decisions: [] } : { memories: [], decisions: [edit.id] };
    await writeAffected(project, doc, sources, affected);
    const undoSaved = await writeLog(project, { nextDecision: Math.max(doc.nextDecision, log.nextDecision), changes: log.changes });
    if (!undoSaved && target.row) target.row.undoSaved = false;
    emitChange(project);
    return { memory, decision, undoSaved, refresh: target.row ? { row: target.row, agentId: target.agentId } : null };
  });
}

/** Points every live chat row about an entry at its current text, after a panel edit. */
export function refreshRowsForEntry(
  project: ProjectRef,
  kind: EntryKind,
  entry: MemoryEntry | DecisionEntry,
): Promise<RowRefresh[]> {
  return withLock(project, async () => {
    const log = await readLog(project);
    const refreshed: RowRefresh[] = [];
    for (const change of log.changes) {
      const row = change.row;
      if (!row || change.undone || row.kind !== kind || row.entryId !== entry.id || change.action === "delete") continue;
      const memory = kind === "memory" ? (entry as MemoryEntry) : null;
      change.row = {
        ...row,
        title: entry.title,
        summary: memory ? memory.description || null : (entry as DecisionEntry).why,
        memoryType: memory ? memory.type : row.memoryType,
      };
      refreshed.push({ row: change.row, agentId: change.agentId });
    }
    if (refreshed.length) await writeLog(project, log);
    return refreshed;
  });
}

// Group entries. `removeEntry`, `markStillTrue`, `undoChange`, `loadDoc` and `readRecent` take a
// GroupRef too. Call everything that writes inside withGroup from groups.ts, which takes the groups
// lock and checks that the group still exists (see the rules at `locks`).

/** The draft as it would be saved. Refuses empty or long fields and text that looks like a secret. */
function cleanGroupDraft(draft: GroupDraft): GroupDraft {
  const applies = draft.applies === null ? null : cleanLine(draft.applies, APPLIES_MAX, "Where it applies");
  if (draft.kind === "decision") return { kind: "decision", ...cleanDecisionFields(draft), applies };
  if (draft.type !== "context" && draft.type !== "gotcha") {
    throw new MemoryRefusal("A group note is either context or a gotcha. Status notes stay in their project.");
  }
  return { kind: "memory", ...cleanMemoryFields(draft), type: draft.type, applies };
}

/** Group changes are always the user's, and group files have no author. */
export const NO_ACTOR: Actor = { agentId: null, agentTitle: null, by: "" };

/** Puts a clean draft into the doc: over the entry with this id, or as a new one. */
function applyDraft(doc: MemoryDoc, { applies, ...clean }: GroupDraft, date: string, id?: string): GroupEntry {
  const extra = applies ? { applies } : {};
  if (id === undefined) {
    if (clean.kind === "memory") {
      const { kind, type, title, description, body } = clean;
      const entry = { id: allocateGroupNoteId(doc), type, title, description, body, updated: date, created: date, by: null, ...extra };
      doc.memories.push(entry);
      return { kind, entry };
    }
    const { kind, title, why, details } = clean;
    const entry = { id: allocateDecisionId(doc), title, why, details, date, by: null, supersedes: [], supersededBy: null, ...extra };
    doc.decisions.push(entry);
    return { kind, entry };
  }
  const { kind, ...fields } = clean;
  const item = groupEntryIn(doc, kind, id);
  if (!item) throw new MemoryRefusal(`${kind === "memory" ? "Memory" : "Decision"} "${id}" does not exist.`);
  Object.assign(item.entry, fields, kind === "memory" ? { updated: date } : {});
  if (applies) item.entry.applies = applies;
  else delete item.entry.applies;
  return item;
}

export function groupEntryIn(doc: MemoryDoc, kind: EntryKind, id: string): GroupEntry | null {
  if (kind === "memory") {
    const entry = findMemory(doc, id);
    return entry ? { kind, entry } : null;
  }
  const entry = findDecision(doc, id);
  return entry ? { kind, entry } : null;
}

/** Throws EntryChanged unless the entry still has the text the user saw. Call it under the entry lock before a write. */
function checkVersion(doc: MemoryDoc, id: string, version: string | undefined): void {
  const item = groupEntryIn(doc, kindOfId(id), id);
  if (!item || entryVersion(item) !== version) throw new EntryChanged(item && structuredClone(item));
}

/**
 * What addGroupEntry or updateGroupEntry would save, with the same refusals, without writing.
 * A new entry's id isn't final. `current` is the group as it is now.
 */
export async function tryGroupDraft(
  group: GroupRef,
  draft: GroupDraft,
  id?: string,
  version?: string,
): Promise<{ draft: GroupDraft; item: GroupEntry; current: MemoryDoc }> {
  const clean = cleanGroupDraft(draft);
  const current = await loadDoc(group);
  if (id !== undefined) checkVersion(current, id, version);
  const doc = structuredClone(current);
  const now = new Date();
  const item = applyDraft(doc, clean, today(now), id);
  fillDates(doc, diff(current, doc), today(now));
  checkLimits(current, doc, now, { group: true });
  return { draft: clean, item, current };
}

export async function addGroupEntry(group: GroupRef, draft: GroupDraft): Promise<MutationResult> {
  const clean = cleanGroupDraft(draft);
  return mutate(group, NO_ACTOR, "add", (doc, { date }) => {
    const { kind, entry } = applyDraft(doc, clean, date);
    return { kind, entryId: entry.id };
  });
}

/** Replaces every field. A note gets today's date, a decision keeps its own, as in a project. */
export async function updateGroupEntry(
  group: GroupRef,
  id: string,
  draft: GroupDraft,
  version: string | undefined,
): Promise<MutationResult> {
  const clean = cleanGroupDraft(draft);
  return mutate(group, NO_ACTOR, "update", (doc, { date }) => {
    checkVersion(doc, id, version);
    applyDraft(doc, clean, date, id);
    return { kind: clean.kind, entryId: id };
  });
}

export async function removeGroupEntry(group: GroupRef, id: string, version: string | undefined): Promise<MutationResult> {
  return mutate(group, NO_ACTOR, "delete", (doc) => {
    checkVersion(doc, id, version);
    return applyRemove(doc, kindOfId(id), id);
  });
}

/**
 * Removes the earlier texts of a group entry after an edit or delete: its changes in the log, the
 * .bak copy of its file, changes.json.bad and leftover temp files. That change can't be undone
 * then. Returns the files that may still have old text because cleaning them failed.
 */
export async function eraseGroupHistory(group: GroupRef, kind: EntryKind, id: string): Promise<string[]> {
  // The entry may be gone already, so only the shape keeps the id from pointing at other files.
  if (!(kind === "memory" ? isGroupNoteId(id) : DECISION_ID_PATTERN.test(id))) {
    throw new MemoryRefusal(`"${id}" is not a ${kind} id.`);
  }
  return withLock(group, async () => {
    const folder = groupFolder(group.groupId);
    const failed: string[] = [];
    const attempt = async (file: string, task: () => Promise<unknown>) => {
      try {
        await task();
      } catch (error) {
        console.error(`[project-memory] could not clean ${file}`, error);
        failed.push(file);
      }
    };
    await attempt(logFile(group), async () => {
      const log = await readLog(group);
      const changes = log.changes.filter((change) => change.kind !== kind || change.entryId !== id);
      // Written even when nothing matches: readLog leaves out changes it can't parse, and they can have old text too.
      if ((await sizeOf(logFile(group))) === null) return;
      if (!(await writeLog(group, { ...log, changes }))) throw new Error("The change log couldn't be written");
    });
    const source = kind === "memory" ? memoryFile(group, id) : decisionsFile(group);
    const leftovers = [`${source}.bak`, `${logFile(group)}.bad`];
    for (const dir of [folder, memoriesDir(group)]) {
      await attempt(dir, async () => {
        const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [];
          throw error;
        });
        leftovers.push(...names.filter((name) => name.endsWith(".tmp")).map((name) => path.join(dir, name)));
      });
    }
    for (const file of leftovers) await attempt(file, () => removeFile(file));
    emitChange(group);
    return failed;
  });
}

/** Memory and folder sizes for the panel and tool results. */
export function blockBytes(doc: MemoryDoc, now = new Date()): number {
  return measureBlock(doc, now);
}
