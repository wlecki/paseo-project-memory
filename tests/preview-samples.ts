// Sample projects for tests/preview.ts. `preview-golden.json` has the size and SHA-256 of what
// 1.4.0 made from them, so don't change a sample without knowing why its text changed.
// Dates are fixed, and `now` is local noon so the ages don't depend on the time zone.

export const now = new Date(2026, 5, 30, 12);

const memory = (id: string, type: string, updated: string, description: string, body = "", title = id.replace(/-/g, " ")) =>
  ({ id, type, title, description, body, updated, created: updated, by: "user" });
const decision = (n: number, date: string, title: string, why: string | null = null, details: string | null = null) =>
  ({ id: `d${n}`, title, why, details, date, by: "user", supersedes: [] as string[], supersededBy: null as string | null });
const doc = (name: string, memories: any[] = [], decisions: any[] = []) =>
  ({ key: `test:${name}`, name, memories, decisions, nextDecision: decisions.length + 1 });
const range = <T>(count: number, make: (n: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i + 1));
const day = (n: number) => `2026-05-${String(((n - 1) % 28) + 1).padStart(2, "0")}`;

const superseded = { ...decision(3, "2026-06-01", "Ship monthly"), supersededBy: "d2" };

export const samples: Record<string, any> = {
  empty: doc("Empty shop"),
  small: doc(
    "Small shop",
    [
      memory("image-sizes", "context", "2026-06-20", "Product images are 800 px wide", "The CDN makes the smaller ones."),
      memory("cold-cache", "gotcha", "2026-06-21", "The login test fails on a cold cache"),
    ],
    [decision(1, "2026-06-02", "Use pnpm", "faster installs", "Lockfile is checked in."), decision(2, "2026-06-03", "Ship weekly"), superseded],
  ),
  statusFull: doc("Status shop", [
    memory("checkout-move", "status", "2026-06-30", "Moving checkout to the new API", "Step 3 of 5 is done.\n\nNext: refunds."),
    memory("design-review", "status", "2026-06-29", "Waiting for the design review"),
    memory("search-index", "status", "2026-06-10", "New search index is half built", "Products are in, pages aren't."),
    memory("fourth-status", "status", "2026-06-09", "Not in full, only three are"),
    memory("old-status", "status", "2026-03-01", "Stale work", "old body"),
    memory("no-date", "status", "", "Written by hand"),
  ]),
  statusCut: doc("Long status shop", [
    memory("long-status", "status", "2026-06-28", "A body over 1.5 KB", "Wszystko działa, ale powoli. ".repeat(70)),
    memory("short-status", "status", "2026-06-27", "A short one", "Fits."),
  ]),
  manyDecisions: doc("Decision shop", [], range(40, (n) => decision(n, day(n), `Choice number ${n}`, n % 7 ? `reason ${n}` : null, n % 5 ? null : "More."))),
  longTail: doc("Long titles shop", [], range(60, (n) => decision(n, day(n), `Choice ${n} ${"t".repeat(150)}`, "short"))),
  whysDropped: doc(
    "Wordy shop",
    range(46, (n) => memory(`note-${n}`, "context", day(n), "c".repeat(170))),
    range(20, (n) => decision(n, day(n), `Choice ${n}`, `because ${n} ${"w".repeat(170)}`)),
  ),
  indexDropped: doc(
    "Crowded shop",
    [
      memory("release", "status", "2026-06-30", "Release is in progress", "Waiting for the last check."),
      ...range(64, (n) => memory(`note-${n}`, n % 2 ? "context" : "gotcha", n === 9 ? "" : day(n), "d".repeat(190), n % 3 ? "" : "body")),
    ],
    range(20, (n) => decision(n, day(n), `Choice ${n}`, `because ${n} ${"w".repeat(170)}`)),
  ),
  oldNotes: doc("Old notes shop", [
    memory("api-host", "context", "2026-01-15", "The API lives at api.example.com"),
    memory("port-taken", "gotcha", "2025-11-02", "Port 8080 is taken by the proxy", "body"),
    memory("ninety-days", "context", "2026-04-01", "Exactly ninety days"),
    memory("undated", "context", "", "Written by hand"),
  ]),
  // Past the budget with nothing left to drop, so the text itself is cut.
  hardCut: doc(
    "Wielki sklep ".repeat(50),
    range(5, (n) => memory(`status-${n}`, "status", `2026-06-${24 + n}`, "ż".repeat(200), "ó".repeat(1000), "ą".repeat(80))),
    range(20, (n) => decision(n, day(n), "ł".repeat(200), "ś".repeat(200))),
  ),
  // The name alone is past the budget: every entry is cut.
  hugeName: doc("N".repeat(13000), [memory("one", "context", "2026-06-20", "fact")], [decision(1, "2026-06-02", "Use pnpm", "fast")]),
};
