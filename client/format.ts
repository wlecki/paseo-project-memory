import type { BlockReason, MemoryBudget, ChangeAction, EntryKind, MemoryType, SessionState } from "../shared/memory";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Short relative time for an ISO timestamp, like "5m ago". */
export function formatWhen(iso: string, now: number = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(time).toLocaleDateString();
}

/** Whole days between a YYYY-MM-DD date and today, in local time. Null when the date is unusable. */
export function daysSince(date: string, now: number = Date.now()): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const then = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
  const today = new Date(now);
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  return Math.max(0, Math.round((todayStart - then) / DAY_MS));
}

/** "updated today", "updated 2 days ago", or "" when there is no date yet. */
export function formatAge(date: string, now: number = Date.now()): string {
  const days = daysSince(date, now);
  if (days === null) return "";
  if (days === 0) return "updated today";
  if (days === 1) return "updated yesterday";
  return `updated ${days} days ago`;
}

/**
 * Age label for a status memory in the panel. `review` is "unconfirmed" (7 to 30 days, agents
 * can still get the body) or "stale" (index only), as the server reports them.
 */
export function formatStatusAge(date: string, review: "unconfirmed" | "stale" | null, now: number = Date.now()): string {
  const age = formatAge(date, now);
  if (review === "unconfirmed") {
    const days = daysSince(date, now);
    return days === null ? "not confirmed" : `not confirmed for ${days} days`;
  }
  if (review === "stale") return age ? `${age}, stale` : "stale, no date";
  return age;
}

/** Bytes as KB with at most one decimal, like "5.2". */
export function formatKb(bytes: number): string {
  const rounded = Math.round((bytes / 1024) * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/** A size with its unit. Small ones read "<0.1 KB" instead of "0 KB". */
export function formatSize(bytes: number): string {
  const kb = formatKb(bytes);
  return kb === "0" && bytes > 0 ? "<0.1 KB" : `${kb} KB`;
}

/** An exact size, like "11,912 B". Grouped by hand because toLocaleString differs between clients. */
export function formatBytes(bytes: number): string {
  return `${String(bytes).replace(/\B(?=(\d{3})+$)/g, ",")} B`;
}

/** UTF-8 size, counted by hand because not every client has TextEncoder. */
export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Why an entry is in the prompt, in the preview. */
export const BLOCK_REASONS: Record<BlockReason, string> = {
  "status-full": "recent status, in full",
  "status-cut": "recent status, cut at 1.5 KB",
  "status-short": "recent status, shortened to fit",
  "status-collapsed": "recent status, moved to the index",
  "index-compact": "short index line",
  index: "listed in the index",
  decision: "newest decision",
  "decision-why-dropped": "reason left out for space",
  "decision-title": "older decision, title only",
  shared: "shared note",
};

export function blockLabel(reason: BlockReason, shortened?: boolean): string {
  if (shortened && reason === "status-full") return "recent status, full body with shortened title or description";
  const suffix = shortened && ["decision", "shared", "index"].includes(reason) ? ", shortened" : "";
  return BLOCK_REASONS[reason] + suffix;
}

export function compactionText({ shortened, omitted }: Pick<MemoryBudget, "shortened" | "omitted">): string {
  return `${shortened} shortened, ${omitted} omitted. Agents can call project_memory_read for the full index or pass an ID for details.`;
}

/** What an open session has, in the preview. */
export const SESSION_STATES: Record<SessionState, string> = {
  current: "up to date",
  outdated: "has an older version",
  "tools-only": "may only have the tools",
  unknown: "can't tell which version",
};

/** Collapse whitespace for one-line fields (title, description, why). */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export const MEMORY_TYPES: readonly { value: MemoryType; label: string }[] = [
  { value: "status", label: "Status" },
  { value: "context", label: "Context" },
  { value: "gotcha", label: "Gotcha" },
];

/** "status memory rollout-status", "memory x" or "decision d4". */
function entryName(kind: EntryKind, memoryType: MemoryType | null, entryId: string): string {
  if (kind === "decision") return `decision ${entryId}`;
  return memoryType ? `${memoryType} memory ${entryId}` : `memory ${entryId}`;
}

/** Label for a change, like "Saved status memory rollout-status" or "Recorded decision d4 (supersedes d1)". */
export function changeLabel(
  action: ChangeAction,
  kind: EntryKind,
  entryId: string,
  memoryType: MemoryType | null = null,
  replaced: readonly string[] = [],
): string {
  const name = entryName(kind, memoryType, entryId);
  if (action === "still-true") return `Marked ${entryId} still true`;
  if (action === "undo") return `Undid change to ${name}`;
  if (action === "delete") return `Removed ${name}`;
  if (action === "update") return `Updated ${name}`;
  const verb = kind === "decision" ? "Recorded" : "Saved";
  const suffix = replaced.length > 0 ? ` (supersedes ${replaced.join(", ")})` : "";
  return `${verb} ${name}${suffix}`;
}
