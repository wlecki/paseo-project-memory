# Project memory design

How the plugin works, for contributors. Numbers come from `shared/memory.ts` unless a section names
another file. If this document and the code disagree, the code wins: please fix the document.

## Goal

Give every agent in a Paseo project a small shared memory: a main summary that is always in the
prompt, plus small topic notes read on demand. Keep it small enough to load on every session open
and simple enough to edit by hand.

## What goes where

- **Rules live in `AGENTS.md`, not in memory.** When the user states a rule, the agent adds it to
  the project's `AGENTS.md`. If there is none, it creates one, and for Claude Code also a
  `CLAUDE.md` that contains `@AGENTS.md`. The save tool accepts `kind: "rule"` only to answer with
  that instruction. Nothing is saved.
- **Decisions:** a choice the user settled.
  - Title: one line, up to 200 characters.
  - Why: one line, up to 240 characters, optional.
  - Details: up to 1024 characters, optional, read on demand.
  - `date`, `by`, `supersedes` and `superseded by`.
  - Ids are `d<n>` and never reused. The next number is kept in `decisions.md` and in
    `changes.json`, so a hand edit can't make ids repeat.
- **Memories:** a small topic note.
  - Title: up to 80 characters. Description: one line, up to 160 characters, that states the fact
    itself. Body: up to 2048 characters, optional.
  - `updated`, `created` and `by`.
  - Types: `context` (facts about the project and its setting), `status` (work in progress or
    waiting on someone), `gotcha` (traps and lessons).
  - The id is a kebab-case slug of the title (at most 50 characters, `-2`, `-3`, ... on a clash).
    It is also the file name and stays the same when the title changes. An id that is in use, or
    that appears in the change log, is not given to a new memory.
  - Bodies can link other memories with `[[id]]`. This is only a convention for agents.

Title, description and why are collapsed to one line. Bodies and details are normalized: LF line ends,
no trailing spaces, at most one blank line in a row.

## Status age

Only status memories age. `server/prompt.ts` decides it from `updated`:

- **Fresh:** updated less than 7 days ago.
- **Unconfirmed:** 7 to 30 days old. Still shown in full, labelled "not confirmed for N days,
  check before relying on it".
- **Stale:** more than 30 days old, or no readable date. Only listed in the index, marked "stale
  since <date>" (or "stale, no date").

Saving a memory with only `updates: <id>` (or **Still true** in the panel) sets `updated` to today
without other changes.

## Always-loaded block

`buildInjection` in `server/prompt.ts` builds the block that is appended to the system prompt of
every interactive agent in the project. In order:

1. A heading with the project name and one line telling agents to read an entry before they work
   on what it covers. "Nothing recorded yet." when memory is empty.
2. **Current status:** up to 3 status memories in full, fresh ones first, then unconfirmed ones,
   newest first within each group. Each has its age in the heading. A body is cut at 1536 bytes.
   A status memory without a body shows its description.
3. **Memory index:** one line per memory (`- [id] title: description`), grouped as Status,
   Context, Gotchas. Status memories that aren't fresh get their marker here.
4. **Decisions:** the 15 newest active decisions (`- [d4] 2026-11-20: title`, title cut at 140
   characters), each with `  why: ...` on the next line (cut at 160 characters). Then a note if
   older ones are not shown. Superseded decisions are left out.
5. **Usage:** how to use and keep the memory, with the save policy text. The same text ends a plain
   `project_memory_read` (no arguments), for agents that don't get the block.

### Budget

The block may be at most 12 KB (UTF-8). It's measured with the longer of the two policy texts, so
the number doesn't depend on the setting.

A save or edit is refused with "Memory is full: merge, shorten or remove something" when the block
would be over 12 KB and bigger than before. So a change that makes an over-budget block smaller
always passes. Removes skip the size checks. Changes that only move a date (Still true, `updates`
alone) skip the block check.

Hand edits can still push the block over. Then the injected block is trimmed to fit: first the
decision whys (oldest decision first), then index lines from the end (with a "N more not shown"
note). If it's still too big, the text is cut at the budget with a note.

## Save policy

Setting `savePolicy`, default `careful`. Text only: it goes into the usage paragraph and the plugin
can't check it in code.

- `careful`:
  - **Decisions:** only what the user settles.
  - **Context:** what the user states, plus facts the agent verified that a future agent needs.
  - **Status:** the state of work the user gave the agent, when it stops halfway.
  - **Gotcha:** the agent's own findings, only if verified (it hit the problem, it's not a guess)
    and a future agent would waste time or break something without it.
- `liberal`: anything the agent judges useful for future agents in this project.

Both policies also tell agents:

- If the project keeps its own decision records (for example `docs/decisions`, ADRs, or notes
  linked from `AGENTS.md`), write decisions there and save here only what has no other place.
- Don't save what's already in `AGENTS.md`, `CLAUDE.md` or global instructions, or anything not
  specific to the project. Never save secrets, passwords, tokens or other credentials.
- Give memories a short title of 2 to 5 words (it becomes the id) and put the fact in the
  description.
- Update an existing memory with `updates: <id>` instead of adding a second one.

The save tool description adds that progress and open work go in a status memory, not in a
decision's details.

## Tools

Three agent tools, in `server/tools.ts`:

- `project_memory_read`: without arguments, the full index, the active decisions with whys and the
  usage text. `id` returns one memory's body or one decision's details. `query` (all words must
  match), `type` and `include_superseded` filter the list.
- `project_memory_save`:
  - `kind: "memory"`: add one (title, description and type are needed), or change one with
    `updates: <id>`. Omitted fields stay as they are.
  - `kind: "decision"`: add one, or correct one with `updates: <id>`. A correction keeps the id,
    date and author, and can't be combined with `supersedes`, `new` or `date`. `supersedes` is for
    a decision the user changed: the old one gets `superseded by` and leaves the block. A decision
    that is already superseded can't be superseded again.
  - `kind: "rule"`: returns the `AGENTS.md` instruction.
  - `date` (YYYY-MM-DD, a real date, not in the future) keeps the original date on imports. For a
    decision it sets `date`. For a memory it sets `updated`, and `created` when the memory is new.
  - Fields of the other kind (for example `body` on a decision) are refused with a hint.
- `project_memory_remove`: removes a memory or a decision by id. Ids like `d3` are decisions,
  anything else is a memory. Removing a decision makes the decisions it superseded active again.

Only top-level agents may save or remove. A subagent (`parentAgentId` set) can read, and gets the
`kind: "rule"` answer, but its saves and removes are refused.

## Duplicate check

Before a new memory or decision is saved, `server/similar.ts` compares it with the active entries
of the same kind by word overlap, with no model call. Memories compare title plus description,
decisions title plus why. Words are lowercased, without stopwords, with a light plural strip.

Two entries are similar when their titles are equal, or when they share at least 3 words and those
cover at least half of the shorter entry's words. The save is refused with up to 5 candidates, and
the agent can update one of them or save anyway with `new: true`. Decisions named in `supersedes`
are not compared.

## Session hook

`server/hook.ts` runs on `agent.open.before`:

- Only interactive agents get memory. Background helper agents and non-interactive sessions are
  skipped.
- The agent's workspace is mapped to its project (`server/project.ts`). The key is Paseo's
  `projectKey`, which stays the same when a project is added again and is shared by all clones of
  a git remote. For a folder without git it includes the path, so moving the folder starts a new
  memory. Hosts that report no keys at all fall back to `path:<project root>`.
- The hook adds the three tools and appends the block to the system prompt.
- For Claude agents it also sets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in the launch environment,
  so Claude Code's own auto-memory stays off and the project keeps one memory that every provider
  sees. The `turnOffClaudeMemory` setting (on by default, and on when the stored settings predate
  it) controls this.
- Lookups have 4 s, the whole hook 10 s, the settings read 2 s (then the settings fall back to
  their defaults). On a timeout or error the agent opens without memory. A folder that is too large to
  load still gets the tools, plus one line saying why the memory is empty.

Agents that ignore added system instructions (ACP providers) only get the tools. That's why the
read tool returns the usage text too.

## Storage

```
<Paseo home>/plugin-data/project-memory/
  rollout.json                optional, see "Rollout file"
  <slug>/
    decisions.md
    decisions.md.bak          kept when a rewrite would drop hand-written content
    memories/<id>.md
    memories/<id>.md.bak      same, for a memory file
    changes.json              the last 50 changes
```

The Paseo home is `$PASEO_HOME`, or `~/.paseo`. `<slug>` is a readable part of the project key
(up to 80 characters) plus the first 10 hex characters of its SHA-256.

### decisions.md

```markdown
# Decisions: <project name>

<!-- Kept by the project-memory Paseo plugin. Project key: ... -->
<!-- ids: d=5 -->

## [d4] Use one worktree per task
- why: parallel agents don't step on each other
- date: 2026-11-20
- by: claude agent "Set up worktrees"
- supersedes: d2

Optional free-text details.
```

Decisions are written newest first. A details line that would read as a decision heading gets a
backslash in front, which the parser removes again.

### memories/\<id\>.md

```markdown
---
title: Worktree location
description: Worktrees are in sibling <repo>-worktrees folders
type: context
updated: 2026-11-20
created: 2026-11-18
by: user
---

Optional body.
```

A value that starts with a quote is written JSON-quoted, so it reads back the same.

### Hand edits

The files are meant to be edited by hand. The parser is lenient:

- A memory file without frontmatter becomes a `context` memory. Its title comes from the file name
  and its description from the first line.
- Unknown types become `context`.
- Missing dates are filled with the date of the next write. A date that isn't YYYY-MM-DD is treated
  as missing.
- A decision heading without an id, or with a duplicate id, gets a new id.
- Text before the first decision is dropped on the next write.
- Memory files whose names aren't kebab-case ids, or look like decision ids (`d3.md`), are skipped.

When a rewrite would lose something the parser didn't understand, the original is copied to
`.bak` first.

### Writes and limits

- Each change runs under a per-project lock: load, apply, check limits, then write only the files
  that changed. Every write goes to a temp file and is renamed into place.
- All memory files plus `decisions.md` together may take 64 KB. Like the block budget, a change
  that grows memory past it is refused, and removes always pass. `changes.json` doesn't count.
- On load, a file over 256 KB is skipped (an oversized `decisions.md` stops the load), and the
  folder doesn't load at all when its files take more than 256 KB together or it has more than 500
  memory files. The panel and the tools then show the error.

### changes.json

Version 2. It keeps the last 50 changes. Each one has the action (`add`, `update`, `delete`,
`still-true`, `undo`), who made it, before and after snapshots of every entry it touched, and the
chat row it added. An unreadable file is moved to `changes.json.bad` and a new log starts.

## Chat rows and undo

Every save, update or remove by an agent adds a row to that agent's chat, with Undo and Edit.

- **Undo** puts back the before snapshots. It's refused when an entry changed since, when the
  change is no longer in the log, or when the change is itself an undo.
- **Edit** from a row folds into that row's change while the entry is still what the change left,
  so Undo keeps working. Otherwise it's a normal edit.
- Edits in the panel update the text of every chat row about that entry.

## Panel

The Project memory workspace panel (`client/memory-panel.tsx`):

1. Header: project name, an "Always loaded x / 12 KB" meter, refresh, and Open folder. Open folder
   runs `open` or `xdg-open` on the daemon machine and doesn't work on Windows, so the path is
   shown too.
2. A notice when the rollout file leaves this project out.
3. Review, only when needed: status memories that aren't fresh, labelled with their age, with
   **Still true** and **Delete**, and a warning when the block is over 90% of the budget.
4. Memories grouped as Status, Context and Gotchas. A row opens to the body, with Edit and Delete.
5. Decisions with why and date. A row opens to the details. Superseded ones are collapsed.
6. Recent changes with Undo.

## Refresh open agents

Setting `autoRefresh`, off by default (`server/refresh.ts`). Without it, agents get changes at
their next session start, and the read tool always returns the current memory.

When on, the plugin remembers the content hash each session was opened with. After a plugin write
(3 s later), a hand edit of a `.md` file in the data folder (15 s later) or a turn end (3 s later),
it reopens agents whose hash is out of date. Only top-level Claude, Codex and Pi agents are
reopened, and only when they are idle, have no pending permission and Paseo reports no background
work for them (an unknown inventory counts as busy). Each agent is reopened at most once a minute,
and reopens run one at a time. An agent's own write doesn't make its block stale unless something
else changed too.

The hash covers the project name, every memory's id, type, title and description, status bodies
and their `updated`, and the id, title, why and date of active decisions. Nothing that depends on
the clock counts, so a status memory going from fresh to unconfirmed to stale is not a change.

A reopen reloads the chat from the provider's history. That removes plugin rows (including the
Undo rows) and can stop background work the provider doesn't report to Paseo, such as Claude Code
subagents. The settings screen says so.

## Limits

- Always-loaded block: 12 KB. Project memory files (`decisions.md` plus `memories/`): 64 KB.
- Load caps: 256 KB per file, 256 KB for the whole folder, 500 memory files.
- Change log: the last 50 changes. Older ones can't be undone.
- Memory goes to the agent's provider in the system prompt and in tool results.
- Agents that ignore added system instructions only get the tools.
- Running agents see changes at their next session start, unless refresh is on.
- Open folder doesn't work on Windows daemons.
- For a project without git, the key includes the path, so moving the folder starts a new memory.

## Rollout file

An optional `rollout.json` in the data folder limits the session hook to some projects
(`server/rollout.ts`):

```json
{ "projectKeys": ["..."], "cwdPrefixes": ["/path/to/projects"] }
```

- Each field is a list of strings, or `null` (or missing) for no limit.
- A cwd matches a prefix when it's equal to it or inside it.
- Without the file, every project gets memory.
- A file that can't be parsed turns the hook off everywhere, rather than on.
- It's read once when the plugin starts. Run `paseo plugin reload project-memory` after a change.

The panel works in every project and shows a notice when the hook skips it.
