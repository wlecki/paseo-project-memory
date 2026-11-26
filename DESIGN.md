# Project memory v0.2 design

Agreed with the user on 2026-11-26. This is the source for the build and the review. v0.1 is
backed up at `~/.config/paseo-plugins/project-memory-v0.1-backup.tar.gz`.

## Goal

Work like Claude Desktop's project memory (a main summary plus small topic memories), but stay
small and clean. Usual setup: one Paseo project = one workspace = one folder.

## What goes where

- **Rules live in `AGENTS.md`, not in memory.** When the user states a rule, the agent adds it to
  the project's `AGENTS.md`. If there is none, it creates one and makes sure tools that don't read
  `AGENTS.md` still find it (for Claude Code, a `CLAUDE.md` containing `@AGENTS.md`). The save tool
  accepts `kind: "rule"` only to answer with that instruction.
- **Memory holds two kinds:**
  - **Decision:** title (one line), why (one line), optional details (up to 1 KB, read on demand),
    date, by, `supersedes` / `superseded by`. Ids `d<n>`, never reused.
  - **Memory:** a small topic note: title, one-line description, type, body (up to 2 KB), `updated`,
    `created`, `by`. Bodies can link other memories with `[[id]]`. The id is a kebab-case slug.
    Types:
    - `context`: facts about the project and its setting.
    - `status`: work in progress or waiting on someone.
    - `gotcha`: traps and lessons.

## Always-loaded block (12 KB budget)

Appended to the system prompt on every session open, in this order:

1. Status memories in full, at most 3, newest first. Fresh ones (`updated` less than 7 days ago)
   come first with their age ("updated 2 days ago"). Then unconfirmed ones (7 to 30 days old),
   labelled "not confirmed for 12 days, check before relying on it". A body is cut at 1.5 KB.
2. The memory index: one line per memory (`[id] title: description`), grouped by type. Unconfirmed
   status memories are marked "not confirmed for N days". Stale ones (over 30 days, or no date)
   are marked "stale since <date>" and only show here.
3. The 15 newest active decisions (`[d4] 2026-11-20: title`, title cut at 140 characters), each
   with its why on the next line (`  why: ...`, cut at 160 characters).
4. A short usage paragraph with the save policy (see below).

Everything else is read on demand with `project_memory_read`.

A save or edit that would push the rendered block (whys included) past 12 KB is refused: "Memory
is full: merge, shorten or remove something". When hand edits push it over, the injected block
drops whys first (oldest decisions first), then index lines, and cuts the text at the budget as a
last resort. The whole project folder is capped at 64 KB.

## Save policy

Setting `savePolicy`, default `careful`:

- **Decisions:** only what the user settles. If the project keeps its own decision records
  (docs/decisions, ADRs, notes linked from AGENTS.md), the decision goes there, not here.
- **Context:** what the user states, plus facts the agent verified that a future agent needs.
- **Status:** the state of work the user gave the agent, when it stops halfway.
- **Gotcha:** the agent's own findings, only if verified (it hit the problem, not a guess) and a
  future agent would waste time or break something without it.

`liberal` (opt-in): the agent saves anything it judges useful for future agents in this project.

The policy is text only (usage paragraph and tool results); the plugin can't check it in code.
Subagents (`parentAgentId` set) stay read-only. Background helper agents get nothing.

## Duplicate check

Before a new memory or decision is saved, compare its title and description (decisions: title and
why) with existing active entries of the same kind using word overlap (no model call). If any is
similar, refuse and list the candidates: "Similar: [repo-locations] ... Update one of these with
`updates: <id>`, or save anyway with `new: true`."

## Changes after the first trial (2026-11-26)

From the first real import and the review that followed:

- Decisions can be corrected with `updates: <id>` (keeps id and date). `supersedes` is only for
  a decision the user changed.
- Saves accept an optional `date` (YYYY-MM-DD, not in the future) so imports keep real dates.
  For memories it sets `updated` (and `created` when new).
- Saving a memory with only `updates: <id>` confirms it is still true and resets its date.
- The usage paragraph says not to save what's already in AGENTS.md, CLAUDE.md or global
  instructions, explains stale status, and is also returned by a plain `project_memory_read`
  (for agents without the block, like ACP providers).
- Memory descriptions state the fact itself, not what the note is about. Progress and open work
  go in status memories, not in decision details.
- The duplicate check needs at least 3 shared words unless the titles are equal.
- A memory folder that is too large to load still gives agents the tools and one line saying why.
- Status bodies stay in the block up to 30 days, marked "not confirmed" after 7. Only after 30
  days are they stale (index only).
- The project's own decision records come first: agents write decisions there when the project
  has them, and save here only what has no other place.
- Decision whys show in the block under each title. The budget is now 12 KB.

## Storage

```
$PASEO_HOME/plugin-data/project-memory/<slug(projectKey)>/
  decisions.md
  memories/<id>.md        frontmatter: title, description, type, updated, created, by
  changes.json            change log (last 50) with before/after snapshots for undo
  decisions.md.bak        kept when a rewrite would drop hand-written content
```

- Write per file, atomically (temp file + rename), under the per-project lock.
- Hand edits are supported: a memory file without frontmatter becomes a `context` memory titled
  from its file name; unknown types become `context`; missing dates are filled on the next write.
- v0.1 files (`<slug>.md`, `<slug>.log.json`) are left alone for reference. No migration.

## Chat rows

Every agent save, update or remove adds a row to that agent's chat with Undo and Edit, as in v0.1.
Undo restores the before-snapshots and refuses if the entry changed since.

## Panel

1. Header: project name, "Always loaded x / 12 KB" meter (limit from the snapshot), refresh,
   Open folder.
2. Review (only when needed): status memories 7 days or older, labelled "not confirmed for N days"
   or stale, with **Still true** (sets `updated` to today) and **Delete**, and a warning when the
   block is over 90% of the budget.
3. Memories grouped as Status (fresh first, with age), Context, Gotchas. A row shows title and
   description; it opens to the body. Edit (title, description, type, body inline) and Delete.
4. Decisions: title, why, date; opens to details. Superseded ones collapsed.
5. Recent changes with Undo.

## Rollout limits

An optional `rollout.json` in the data folder limits the session hook to some projects while
testing: `{ "projectKeys": [...] | null, "cwdPrefixes": [...] | null }`. Without it, every project
gets memory. A broken file turns the hook off everywhere rather than on. Read once at start.

## Unchanged from v0.1

Three tools (read, save, remove), the open hook and its timeouts, project keys, the rollout
limits, subagents read-only, idle refresh as an opt-in setting (off by default). For refresh,
the session hash covers memory content only (decision whys included), so a status memory moving
from fresh to unconfirmed to stale is not a change.

## Rollout

1. Build version 0.2.0.
2. Trial in a real project (the user imports Claude Desktop memories there by pasting them
   into a chat; no import feature).
3. A few days of real use.
4. A second-opinion review.
5. Remove the local `rollout.json` (in the data folder) so every project gets memory, and reload
   when no agent has background work.
