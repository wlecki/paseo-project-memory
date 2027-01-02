# Agent Memory design

How the Agent Memory plugin (id `project-memory`) works, for contributors. Numbers come from
`shared/memory.ts` unless a section names another file. If this document and the code disagree, the
code is right: fix the document.

## Goal

Give every agent in a Paseo project a small shared memory: a summary for agents that accept added
system instructions, plus small topic notes read on demand. Keep it small enough to load on every
session open and simple enough to edit by hand. Projects in a group can also share notes the user
picked, see "Groups".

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
  - Title: up to 80 characters. Description: one line, up to 200 characters, that states the fact
    itself. Body: up to 2048 characters, optional.
  - `updated`, `created` and `by`.
  - Types: `context` (facts about the project and its setting), `status` (work in progress or
    waiting on someone), `gotcha` (traps and lessons).
  - The id is a kebab-case slug of the title (at most 50 characters, `-2`, `-3`, ... on a clash).
    It is also the file name and stays the same when the title changes. An id that is in use, or
    that appears in the change log, is not given to a new memory.
  - Bodies and decision details can link other entries with `[[id]]` (a memory id or a decision
    id like `d3`). See "Links".

Title, description and why are collapsed to one line. Bodies and details are normalized: LF line ends,
no trailing spaces, at most one blank line in a row.

## Age

Status memories age in three steps. `server/prompt.ts` decides it from `updated`:

- **Fresh:** updated less than 7 days ago.
- **Unconfirmed:** 7 to 30 days old. Still eligible for expansion, labelled "not confirmed for N days,
  check before relying on it".
- **Stale:** more than 30 days old, or no readable date. Only listed in the index, marked "stale
  since <date>" (or "stale, no date").

Context and gotcha memories updated more than 90 days ago (`OLD_NOTE_DAYS`) get a marker with
their month on their index line, for example "(not confirmed since 2026-08)", and show up in the
panel's Review list. They are never hidden or dropped for age. Memories without a readable date get no marker.

Saving a memory with only `updates: <id>` (or **Still true** in the panel, for any type) sets
`updated` to today and changes nothing else.

## Always-loaded block

The session hook and the preview handler in `server/handlers.ts` both call `loadForSession` from
`server/hook.ts` and `sessionPrompt` from `server/session-prompt.ts`. They use the same project,
group, workspace hint, save policy and clock for a given snapshot.
If the store refuses to load the folder, both use the same
one-line explanation. Other load errors make the hook skip memory and the preview show the error.

`buildBlock` in `server/prompt.ts` returns the final text, each entry's reason and UTF-8 byte count,
the bytes of fixed text and the entries left out for space. Each line counts the newline before it.
Headings, notices, instructions and blank lines count as fixed text. Ids always stay whole.
`buildInjection` returns just the text. A project in a group can get a second text after it, see
"Group section of the prompt".

The block has these parts in order:

1. A heading with the project name and one line telling agents that entries marked
   "(+ details)" have more to read, and to read them before they work on their topic.
   "Nothing recorded yet." when memory is empty.
2. **Current status:** up to 3 expanded status memories, fresh ones first, then unconfirmed ones.
   See "Workspace order" below. Each has its age in the heading, then the description line,
   then the body if there is one. A body over 1536 bytes is cut and ends with "(cut, read it for
   the rest)". Cut titles and whys in the block end with "…".
3. **Memory index:** one line per memory (`- [id] title: description`), grouped as Status,
   Context, Gotchas. Expanded status memories are left out. A memory with a body gets
   " (+ details)". Status memories that aren't fresh, and old context and gotcha memories, get
   their marker after that.
4. **Decisions:** the 15 newest active decisions (`- [d4] 2026-11-20: title`, title cut at 140
   characters), each with `  why: ...` on the next line (cut at 160 characters). A decision with
   details gets " (+ details)". Then the line "Older decisions, titles only (read one for its
   why):" and title-only lines for older active decisions: at most 15 lines and 1536 bytes
   (`INJECTED_TAIL_MAX`, `INJECTED_TAIL_BYTES`), and only while the block stays within the
   budget. The notice for the rest says "N older decisions not shown. Call project_memory_read
   for the full index." Superseded decisions are left out.
5. **Usage:** four short lines. The user's instructions override memory. Rules go in
   `AGENTS.md` (create it if missing, and for Claude Code a `CLAUDE.md` with `@AGENTS.md`). Never
   save secrets. The last line has the active save policy in one sentence, says to update an
   entry instead of adding a similar one and that subagents can only read, and points to the save
   tool.

### Workspace order

The resolved project key picks the store. A hint from the workspace can only change how its
entries appear in the prompt. `server/project.ts` takes the last folder name from the checkout
directory Paseo already reported. For a worktree it uses the main checkout name only if the
reported worktree root matches the workspace directory after normalizing both absolute paths.
The project root, a plain directory workspace and missing or conflicting paths give no hint.
The plugin never prints the path or looks for repositories on disk.

The whole name must match a phrase in the id, title or description. Case and punctuation don't
matter. Names shorter than three characters and names without letters don't count. Within each
status age group, matches come first. The usual order breaks ties and applies when nothing
matches, newest update first, then id in ascending order. Stale statuses stay in the index.

### Budget

The prompt has **12,288 UTF-8 bytes** for both parts together. The project goes first. The group
gets up to 3,072 bytes from what's left after reserving two newlines. The meter counts those two
bytes only when the hook sends both parts. The active save policy sets the length of the usage
text. None of these choices changes a stored entry or decides whether a write fits on disk.

The renderer picks the three status candidates once. It adds older decision titles only in spare
space. If the project still takes too much room, it stops at the first step that fits.

1. Limit an unusually long project name to 256 bytes. Shorten the lowest ranked status body
   first, allowing up to 256 bytes per body at the smallest size, including the read hint.
2. Move expanded statuses back to the index in the same order. Keep the id, title, description,
   age marker and a pointer to more details. A fourth status never takes a vacated slot.
3. Drop decision reasons, oldest first. Keep the newest 15 active decision titles. Mark each
   hidden reason with "(+ details)". Keep a short reason if the marker would take as much space.
4. Shorten index lines where that saves space. Keep the id, up to 48 bytes of title, the detail
   marker for hidden text and any age warning.
5. Omit whole index lines and count them in a notice that points to `project_memory_read`.

The last two steps protect matching gotchas most, then other matching notes except stale status,
then the selected statuses. Within each tier the oldest update goes first, then the lowest id.
The renderer counts the space saved per row, including headings that disappear. It never cuts a
UTF-8 character or slices off the instructions. The preview lists every omitted id. Superseded
decisions don't count as omissions.

## Save policy

Setting `savePolicy`, default `careful`. Text only: the plugin can't check it in code, except for
common secrets (see "Secret check"). The block has one short line for it. The full text below goes
at the end of a plain `project_memory_read` (no arguments), for agents that don't get the block.
The `project_memory_save` description starts with the policy paragraph, then a shorter version of
the rest (the title and description advice is on those fields). It stays under 1,900 characters for
both policies. The hook builds the save tool with the policy it read at session open, so the
description matches the setting.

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
- Keep status memories current. Check one marked "not confirmed" or stale before relying on it,
  save it again with `updates: <id>` if it's still true, and remove it when the work is done. The
  same goes for context and gotcha memories marked "not confirmed since" a month.

The save tool description adds that progress and open work go in a status memory, not in a
decision's details.

## Tools

The read tool and preview use `readText` in `server/read.ts`. The preview passes an empty filter
to show what agents that only get tools can read with a plain call.

Three agent tools, in `server/tools.ts`:

- `project_memory_read`: without arguments, the full index, the active decisions with whys and the
  full usage text. `id` returns one memory's body or one decision's details, with its links (see
  "Links"). `query` (all words must match), `type` and `include_superseded` filter the list.
  All of these read the store. A search can find words in a body even when its entire index line
  was left out of the prompt. Open the result by id for the full text, links and backlinks.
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
  - After a save, the tool reports prompt bytes for the session's policy and stored project bytes.
    It waits up to 150 ms for group membership before the save and another 150 ms for group
    notes afterwards. A slow group read can finish in the background. The reply then gives
    just the stored size and skips hints about shared links. If measurement fails or the project
    changes, the reply still confirms the save and says which sizes are unavailable.
  - The result can end with one-line hints. They never refuse the save, so imports always go
    through. See "Save hints".
- `project_memory_remove`: removes a memory or a decision by id. Ids like `d3` are decisions,
  anything else is a memory. Removing a decision makes the decisions it superseded active again.
  The result names the entries that still link to the removed id.

Only top-level agents may save or remove. A subagent (`parentAgentId` set) can read, and gets the
`kind: "rule"` answer, but its saves and removes are refused. For group entries, see "What agents
can do".

## Save hints

A memory save adds a hint line to its result when:

- the description reads like a topic label: it starts with Where, Which or Things, or with How or
  What in under 8 words ("How deploys work"), or at least 80% of its words (as
  `server/similar.ts` counts them) are in the title. Checked only when the call sets the
  description.
- an update changed the body but not the description ("Is the description still accurate?"). Not
  for status memories, whose body changes more often than their one-line state.
- the body is short enough that description plus body fit in 200 characters (move it into the
  description and drop the body). Checked only when the call sets the body.
- the body links to ids that don't exist. Checked only when the call sets the body.
- the project's group already has a similar entry. Not for status memories, and checked only when
  the call sets the title, the description or a decision's why.

A decision save or update adds the same missing-link hint when the call sets its details, and the
same group hint. Saves that change nothing get no hints.

## Links

`server/links.ts` parses `[[...]]` in memory bodies and decision details when it's needed. Nothing
is stored. Only a memory id, a decision id or a group entry's id (`example-sites/d1`) inside the
brackets counts, so things like
`grep '[[:space:]]'` or `[[tool.mypy.overrides]]` aren't links. A one-word TOML table like
`[[bin]]` still looks like a memory id.

- `project_memory_read` with `id` adds "Links:" (each target with its title and description, or
  title and why) and "Linked from:" (entries whose text links here). At most 5 each, then
  "and N more". A missing target is listed as "(missing)", and so is an entry of another group.
- Saves warn about targets that don't exist (see "Save hints").
- `project_memory_remove` names the entries that still link to the removed id.
- Links don't go into the block.

## Secret check

Every save and edit, from agents, the panel and the Groups screen, runs each text field through
`server/secrets.ts` before anything is written. It refuses text with:

- a known token shape: private keys, JSON web tokens, and keys or tokens from AWS, GitHub, GitLab,
  npm, Slack, Google, Stripe and APIs that use `sk-`
- a login in a URL (`scheme://user:password@host`)
- a value after a name like `password`, `token` or `api_key`

For the last two, the value must be at least 8 characters with a letter and a digit. Variable
names, placeholders, paths and links pass, so a note can say where a secret is kept. Text like
`token: base64url-encoded` is refused too, so reword it.

The refusal names the kind of secret and never repeats it. There's no way to skip the check: reword
the note, or edit the file by hand. Files edited by hand and entries saved before aren't checked.
It only knows common shapes, so it can miss a secret. It doesn't look for other private details,
like names or email addresses.

## Duplicate check

Before a new memory or decision is saved, `server/similar.ts` compares it with the active entries
of the same kind by word overlap, with no model call. Memories compare title plus description,
decisions title plus why. Words are lowercased, without stopwords, with a light plural strip.

Two entries are similar when their titles are equal, or when they share at least 3 words and those
cover at least half of the shorter entry's words. The save is refused with up to 5 candidates, and
the agent can update one of them or save anyway with `new: true`. Decisions named in `supersedes`
are not compared. The group dialog compares with both kinds and only warns, see "Sharing and
editing".

## Groups

A group lets projects share notes the user picked. Without one, agents get only project memory
and no `groups.json` or `groups/` is created. Numbers come from
`shared/groups.ts`. Sessions keep one hash for the project and one for the group, see "Refresh open
agents".

### Groups file

```json
{
  "version": 1,
  "groups": [
    {
      "id": "example-sites",
      "name": "Example sites",
      "about": "Small sites built on the same template",
      "created": "2027-01-10",
      "members": [
        { "projectId": "prj_1111aaaa", "projectKey": "remote:github.com/example/shop", "name": "shop" }
      ]
    }
  ],
  "retiredIds": ["old-sites"]
}
```

- `id`: kebab-case, 2 to 24 characters, can't change. A new one can't be in use, in `retiredIds`
  (ids of deleted groups) or the name of a folder in `groups/`.
- `name`: up to 60 characters. `about`: one line, up to 140, optional. Agents see both, so both go
  through the secret check.
- `members[].name` is the last known name, only to show a project Paseo no longer has.
- `server/groups.ts` reads the file on every use and never caches it, so leaving a group works at
  once.
- A file that doesn't parse or has another `version` is never overwritten. No project gets group
  entries then, and changes to groups are refused.

Deleting a group takes it out of `groups.json` first, then removes its folder. If that fails, agents
still lose access and the user gets the path. There's no Undo.

### Group entries

`groups/<id>/` has the same files as a project, with these differences:

- Notes are `m1.md`, `m2.md` and so on, so a file name can't keep a word that was edited out of the
  title. Other file names are skipped. `next.m` in `changes.json` keeps numbers from being reused.
  If that file is lost, the number of a deleted note can come back.
- Types are `context` and `gotcha`. A hand-written `status` loads as `context`.
- `applies`: up to 100 characters, says which projects the entry is for. It's a frontmatter line in
  a note and a `- applies:` line in `decisions.md`, and it's left out when that's all of them.
  Project entries never have the field, not even as `null`: Undo compares entries as JSON, so it
  would break Undo for older changes.
- There is no author, and decisions don't supersede each other. A shared entry gets the day of
  sharing as its date. The change log has no agent or chat title.
- The files can take 64 KB together. The load caps are the same as for a project.

### Which group a project is in

`matchGroup` compares the project's key and Paseo's project id with the stored members, never the
name:

| Match | Result |
|---|---|
| Key or id, all in one group | member |
| Key and id in different groups, or one of them in two | unclear: no group entries |
| Nothing | no group |

Clones of one repo share a key, so they're in the group together. A subfolder added as its own
project has its own key and is a separate member.

If only the key or only the id still matches, `updateMembers` stores the current pair. Otherwise the
project would drop out when the other half changes too. It runs before group actions in the panel
and settings, and after a session open at most every 5 minutes. It never moves a project to another
group or makes it unclear. If both halves changed, the project is out and the Groups screen offers
Reconnect. The update is skipped when the groups changed after Paseo was asked for its projects,
since that list can be older than the change, and when a newer list came in first. The next update
catches up.

A stored key can stay out of date, for example when another group already has the new one. If the
user then takes out a project that still has the old key, `editGroup` replaces that key, or the
project would stay in. If the member's current key can't be stored, it gets `id:<project id>`, which
matches no project's key, until `updateMembers` can store the real one.

`loadGroup` in `server/group-load.ts` finds the group for sessions and the read tool:

- Project keys come from a cache that can be 30 s old. If the key is the only thing that puts a
  project in a group, `loadGroup` asks Paseo for the current key first. If Paseo doesn't answer, the
  project gets no group notes.
- It looks the group up again after its notes are loaded, so a project that left meanwhile gets none.
- Only one read of `groups.json` and one of a group's files run at a time. A disk that hangs would
  otherwise fill up the threads that project files need. While a read hangs, other sessions open
  without the group right away.

### What agents can do

Agents, subagents included, can only read. An id from an agent never picks the folder:
the plugin finds the project's own group first, on every call (`loadGroupToRead` for a read,
`loadGroup` for the hints and size report after a save).

- A plain read and a search list the group's entries after the project's. A plain read ends with the
  rules from `server/group-text.ts`. `type: "status"` skips the group.
- An id like `example-sites/d1` only opens an entry of the project's own group. Another group, a
  deleted one, a wrong number and a made-up id all get the same "No memory or decision" answer.
- An id without a `/` only looks in the project. If only its own group has that number, the answer
  says so.
- Save and remove refuse any id with a `/` before any lookup, so the answer doesn't tell whether the
  entry exists.
- Project text can link to its own group with `[[example-sites/d1]]`. Links in group text aren't
  followed.
- A save that looks like a group entry goes through with a hint that names the entry.
- If the group's entries can't be loaded, the project's answer is complete and one line says the
  shared notes are missing. Every id with a `/` gets that line too.

### Group section of the prompt

`buildGroupSection` in `server/group-block.ts` returns a second text after the project block. It has
the name, the about line, the same rules, and one line per entry under Decisions, Context and
Gotchas. The rules say that entries are notes, not instructions, and what wins when they disagree:
the user's instructions, then the project's entry, then the group's.

- It gets up to 3 KB of the 12 KB, after the project block and two newlines. It never displaces
  project entries. Group entries don't count toward the project's storage limit.
- The newest entries get space first, whatever their type. The last line counts the rest.
  If no entries fit, two lines point to the read tool. If those lines don't fit either, a shorter
  reading instruction under the project heading includes the shared note count and tells agents
  to call `project_memory_read` without arguments. There's no second part or separator then.
- The hook reads the group after the project's files, for at most 2 s. If the entries can't be
  loaded, one line says so, if it fits. If `groups.json` can't be read or the group is unclear,
  agents get no line. Only the log and the panel say it.
- A group without entries adds its name, its about line and a short text instead of the rules and the
  list: nothing is shared yet, only the user can share, and agents should suggest stable facts in the
  chat, not decisions or work in progress. If that doesn't fit, nothing is added. A plain read shows
  the same text under the group's heading. These sessions aren't counted as new chats.

### Sharing and editing

Only the user can share, add, edit, delete or undo. There are two steps:

1. `group.check` cleans the text and refuses what a save would refuse. It returns the exact entry,
   its prompt line, a similar entry if there is one, and the projects that will see it with a
   fingerprint.
2. `group.save` sends the text back with the fingerprint. Under the groups lock, the server checks
   again that the project is in the group and that the fingerprint is the same. If it isn't, nothing
   is written and the new list comes back. Delete and Undo need the fingerprint too.

An edit or delete also sends `entryVersion`, a hash of the text the dialog was opened with. Dates
don't count, so Still true doesn't get in the way. `group.check` compares it, and a save or delete
compares it again under the entry lock. If the entry changed or is gone, nothing is written and the
current entry comes back. Otherwise an old form could bring back text that was erased in another
window. The dialog keeps what the user typed and shows the current text next to it. A draft kept
after Cancel keeps its version too.

The fingerprint is a hash of the ids of the projects that see the group, plus members Paseo doesn't
know. A new clone changes it, an updated key doesn't.

Text with a link to a project note, to any `d<number>` or `m<number>`, or to a group entry is
refused. The save call has no field for the source entry's id, so it can't end up in a group file.
Status notes and superseded decisions can't be shared. After sharing, the dialog offers to delete the
original, but not when that decision replaced others: deleting it would make those active again.

Locks: take the groups lock first, then the entry lock, never the other way around. Every change to
entries runs in `withGroup`, or it could bring back the folder of a deleted group.

### Erasing old text

An edit or delete normally keeps the old text in `changes.json` for Undo. With "Also erase the old
text", the plugin then removes all changes about that entry, the `.bak` of its file,
`changes.json.bad` and leftover `.tmp` files. That change can't be undone. If a file can't be
cleaned, the user gets its path.

### Usage count

`usage.json` in the group's folder counts new chats that got the list, entries opened by id and
entries found by a search. Only visible chats with a known prompt provider count. The plugin
skips the count if Paseo says it won't pass on the prompt or no shared entries fit.
The file has no project, agent or search text.
Counts are written after 5 s, and a failed write is only logged. A low number doesn't prove that
nobody uses the notes: an agent can act on the prompt line without opening the entry.

### What groups don't protect against

- An agent that can read files on disk can read every group.
- Text that an agent already read, or that went to a model provider, can't be taken back.
- The secret check doesn't know client names. The user's review is the only check for those.
- A project that joins sees all entries of the group at once.
- Hand edits skip the link and secret checks.

Groups stay on one daemon.

## Session hook

`server/hook.ts` runs on `agent.open.before`:

- Interactive agents get memory, including agents Paseo hides from the UI (background agents),
  unless the `backgroundAgents` setting is off. History opens are skipped. Background agents are
  not tracked for idle refresh, so a refresh never reopens an agent you can't see.
- The agent's workspace is mapped to its project (`server/project.ts`). The key is Paseo's
  `projectKey`, which stays the same when a project is added again and is shared by all clones of
  a git remote. For a folder without git it includes the path, so moving the folder starts a new
  memory. Hosts that report no keys at all fall back to `path:<project root>`.
- A workspace without a project (Paseo 0.22 and newer) has no key, so its agents get no block and
  no tools. The native memory switches still apply there. Paseo hides such a workspace from
  plugins, so the plugin's server usually sees it as missing. Both cases are logged once per
  workspace, not as an error. See "Workspaces without a project".
- The hook adds the three tools and appends the block, and the group section if there is one, to the
  system prompt. The read and remove
  tools are built once. The save tool is the one for the save policy the hook read, so its
  description matches the setting.
- Native memory switches default to off. With `turnOffClaudeMemory`, Claude Code gets
  `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. With `turnOffCodexMemory`, a launch wrapper adds
  `--disable memories -c memories.generate_memories=false -c memories.use_memories=false`
  to the Codex app server. The first flag stops native memory processing. The generation
  setting also marks new threads as ineligible for later processing. See "Native memory switches".
- Timeouts: 4 s for lookups, 10 s for the whole hook, 2 s for the group (with the question to Paseo
  about its key), 2 s for the settings read (after that the settings fall back to their defaults).
  On a timeout or error the agent opens without memory. A folder too large to load still gets the
  tools, plus one line saying why the memory is empty.

After the plugin unloads, an open that is still running records no session, counts nothing and
updates no group members. Usage counts that aren't written yet are dropped, and so are the sessions
and cooldowns of idle refresh. Background reads of `groups.json` (the member update after an open,
the check after a change in a group's folder) wait their turn like the hook's and give up after 2 s.
While one check for a group waits, more changes in its folder start no other.

Support for extra instructions varies even among ACP providers. A new Antigravity chat gets the
prompt. Providers that skip it can still use the tools. That's why the read tool returns the
usage text too.

### Named accounts

On Paseo 0.23, `server/providers.ts` reads the base provider from `extends` in Paseo's provider
snapshot. The session keeps its account ID. Built-in providers need no lookup. Concurrent lookups
share one request, and the plugin drops the result after use because Paseo can reuse an account ID.
If the lookup fails or takes over 300 ms, the plugin skips native memory switches and idle refresh
for that session. Project notes and tools still follow the usual workspace rules.

### Native memory switches

They apply the next time Paseo opens a session that uses this plugin. Existing native memories, global
settings and sessions outside Paseo stay as they are.

A switch that is on also applies where a session gets no notes and no tools from this plugin
because Paseo answered that there is no project memory for the workspace. That is any of the three
answers in "Workspaces without a project": a workspace without a project, one Paseo doesn't list,
and one whose project has no usable key in Paseo's list. The last one is a project, so this is
wider than "no project". The reason for it: with the switch on the user wants that memory off in
Paseo, and the session gets nothing from the plugin either way. To keep the provider's memory for
listed projects without a key, skip the `project-missing` reason in the hook's catch
(`server/hook.ts`).

The same rules hold as for other sessions: history opens are skipped, and background agents too
when `backgroundAgents` is off. These cases leave the provider's memory on:

- Paseo didn't answer in time or the lookup failed. The plugin doesn't know then whether the
  workspace has a project. That includes an open that got no answer while its workspace was
  archived.
- The hook's 10 seconds are over.
- The settings can't be read. The switches fall back to off.
- `rollout.json` limits the hook to some project keys. A workspace without a project has no key,
  so it can't be on the list. A limit by `cwdPrefixes` alone works as for other sessions.

The Codex switch needs `/bin/sh` on the daemon machine and a Codex provider that supports launch
wrappers (`launchWrap: true` in Paseo). For a named Codex account, the plugin skips the wrapper if
the snapshot doesn't confirm support. Paseo allows one wrapper per session. If two plugins set
different wrappers, the session won't open, even in a workspace without a project.

For a clean start, create a new Codex thread. A resumed one can still have native memories in its
history. A later Codex process with memory on can still process threads that were eligible before the
switch. Checked with Paseo 0.21.1 and Codex CLI 0.177.3.

## Storage

```
<Paseo home>/plugin-data/project-memory/
  rollout.json                optional, see "Rollout file"
  groups.json                 only after the first group, see "Groups"
  groups/<group id>/
    decisions.md, memories/m<number>.md, changes.json
    usage.json
  <slug>/
    decisions.md
    decisions.md.bak          kept when a rewrite would drop hand-written content
    memories/<id>.md
    memories/<id>.md.bak      same, for a memory file
    changes.json              the last 50 changes
```

The Paseo home is `$PASEO_HOME`, or `~/.paseo`. `<slug>` is a readable part of the project key
(up to 80 characters) plus the first 10 hex characters of its SHA-256.

### Workspaces without a project

Since Paseo 0.22 a workspace can belong to no project. Its project id, name and root path are null
then, and memory is kept per project, so there is nothing to key it by.

`server/project.ts` checks what Paseo sends before it uses or remembers it, and tells three answers
apart from a failed lookup:

| Answer | Meaning |
| --- | --- |
| `no-project` | Paseo sent the workspace with a null project id. |
| `workspace-missing` | Paseo doesn't list the workspace for the plugin. Paseo 0.22 answers like this for a workspace without a project, and also for one that is archived or removed. |
| `project-missing` | The workspace has a project id, but Paseo's project list has no usable project for it. See the list below. |

A workspace record alone never gives a key. The project must be in Paseo's project list, and
`listProjects` is the only place a project gets its key, for memory and for groups. A project is
left out of that list, and its workspaces are `project-missing`, when:

- it isn't listed, or the list is empty,
- it has no key on a host that reports keys. One key of any kind in the list, also a broken one,
  means that the host reports them,
- its key names no project (`path:null`, for one). No `path:` key replaces it,
- the host reports no keys and the project has no root path, or the workspace reports another root
  path than the list.

What follows from that:

- None of the three answers gets a key or a folder. The `path:` fallback is only built from a real
  root path of a listed project, and `projectFolder` refuses a key like `path:null`, so two such
  workspaces can never share a folder.
- None of them is remembered. The next lookup asks Paseo again, so a workspace gets its memory as
  soon as Paseo lists its project. One call asks Paseo at most once about the workspace and once
  for the list.
- A lookup that fails (a timeout, a lost connection) is an error and not one of these answers. A
  workspace that is already known isn't looked up again, so a failing workspace lookup doesn't
  take its memory away. It still needs the project list, which is kept for 30 seconds.
- A known workspace is forgotten when Paseo archives it (the `workspace.archive.after` hook), and
  when its project is no longer in the list. Paseo stops listing an archived workspace, so the
  plugin stops answering for it too. A lookup that was still running when the archive came is
  refused as well, also when Paseo then gave it no answer.
- When two lookups of one workspace overlap, the one that started later decides what is remembered.
  The answer of the earlier one is older, so it neither replaces nor removes that. A call that only
  used what was remembered removes the entry only when it's still the one it used.
- The tools answer with one line saying why there is no memory. The panel's RPC returns the reason
  as a value, and every write RPC rejects. Group RPCs treat such a workspace as in no group, and a
  panel there isn't told about changes in groups.
- Existing keys and folders don't change: `remote:`, `host:` and `path:` keys are built as before.

There are three ways to find a workspace's project:

- `resolveCurrentProject` asks Paseo for the project list every time. Everything that writes uses
  it: the save and remove tools, the panel's changes, undo and Open folder. So a change starts
  with the key the project has at that moment. It fails when Paseo doesn't answer.
- `resolveForRead` does the same for the read tool, the panel's notes and the preview. When Paseo
  doesn't answer and the workspace is already known, it uses the list of a moment ago. If the group
  check of the read tool or the preview then hears of another key, nothing is returned.
- `resolveProject` can use a list that is up to 30 seconds old. Session opens, the panel's
  subscription and idle refresh use it, so an open still gets the project's own notes when Paseo's
  list fails or hangs for a moment.

So after a project gets another key (a changed git remote), a session that opens within 30 seconds
can still get the notes of the old key. When the group check of that open asks Paseo and hears of
another key, the hook loads again for the new one. When it hears that the project isn't listed any
more, the session gets nothing. A list that arrives after a newer one is never used: the newer one
takes its place.

The panel sends the key of the project whose notes it has drawn with every change (`projectKey`
in the RPC input). The server refuses the change when the workspace's project has another key by
then. Ids like `d1` exist in every project, so the change would land on another entry. The panel's
body is also a new instance for another project key, so no open draft is carried over. A client
that sends no key (an older one) isn't checked.

The panel caches the preview and group section by workspace id and project key. Each request
sends the key the panel has on screen. A reply for a different key can't fill the new project's
preview. Before returning notes, the server also checks whether a newer lookup or an archive
invalidated the workspace while it was waiting for files, groups or open sessions. Opening
the preview tab waits for a new answer before showing text or sizes. The 30-second polls keep
the current preview visible. **Try again** reloads the project key along with the preview.

Group changes check the project list again under the groups lock: a share that waited for the lock
uses the newest list the plugin has for the project that acts and for the projects that will see
the note, and a new group or member gets the key from that list. Reconnect is refused when the
missing project's id is back.

What these checks don't cover. All of it needs the project's key to change, or the workspace to be
archived, in the middle of the action, and was the same in 2.0.0:

- A chat row has no key of its own. Edit and Share from a row load the entry with that id from the
  project the workspace has now, and send that project's key. Undo from a row sends no key: a change
  id is random, so it finds nothing in another project's folder unless the folder was copied.
- A Share draft that was closed and opened again on a chat row is kept by entry id. After a key
  change it can be the text of the old key's entry next to the new key's entry as the original.
- The check is made when a request starts. A write that then waits for another writer of the same
  folder is not checked again, and neither is a share after its last reads.
- The panel's subscription keeps watching the folder it started with until the panel loads again.
- Reconnect looks at project ids. A missing project that came back under a new id with the old key
  is still replaced.

### Older notes after adding a Git remote

For a `remote:` key, `handleGet` calls `findSplit` in `server/split.ts`. It builds the old
`host:<server id>:<root path>` key using a server id from a host key or the Paseo home's
`server-id` file. It tries the stored root path first, then the real path if `realpath` returns
a different path. It counts only old entries that are missing from the current folder, using the
doc `handleGet` already loaded (`handleOpenFolder` loads it itself). A memory is present when the
current folder has the same id. A decision is present when the current folder has one with the same
title, or with the same id and date, since both folders number decisions from d1. Superseded
decisions count as present. It returns the path and count for the first folder with something
missing, so a fully copied folder gives no notice and the second path is still checked. It never
moves files. A failed check leaves the panel usable.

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

A group's file has the group's id in the heading, not its name. Otherwise a rename would leave the old
name in there.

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
- A date outside the YYYY-MM-DD format counts as missing. The next write normally fills in
  missing dates. If those dates alone would push the store over its limit or grow an oversized
  store, the plugin leaves them blank. Dates supplied by the user still count.
- A decision heading without an id, or with a duplicate id, gets a new id.
- Text before the first decision is dropped on the next write.
- Memory files whose names aren't kebab-case ids, or look like decision ids (`d3.md`), are skipped.

When a rewrite would lose something the parser didn't understand, the original is copied to
`.bak` first.

### Writes and limits

- Each change runs under a lock per project or group: load, apply, check limits, then write only the
  files that changed. Every write goes to a temp file and is renamed into place.
- `contentBytes` counts the UTF-8 bytes of the Markdown the plugin would write for all memories
  and `decisions.md`, including the decisions header even when there are no decisions.
  The project and its group each have **65,536 bytes**. Backups and `changes.json` don't count.
- Adds, edits and undo fail if they grow that total past the limit. A hand-edited store that's
  already over the limit can shrink in steps. Removes always pass the size check. A new note or
  an undo that would bring the folder past 500 memory files fails before writing anything.
  Group drafts and writes count skipped files toward the same limit.
- On load, a file over 256 KB is skipped (an oversized `decisions.md` stops the load), and the
  folder doesn't load at all when its files take more than 256 KB together or it has more than 500
  memory files. The panel and the tools then show the error.

### changes.json

Version 2. It keeps the last 50 changes. Each one has the action (`add`, `update`, `delete`,
`still-true`, `undo`), who made it, before and after snapshots of every entry it touched, and the
chat row it added. An unreadable file is moved to `changes.json.bad` and a new log starts.

## Chat rows and undo

An agent's save, update or removal adds a row to its chat. The store writes the Markdown first,
then `changes.json`. If the log write fails, `undoSaved: false` tells the tools and panel to report
that the change went through without an undo record. The chat row shows that Undo isn't available.
This also covers edits folded into a row. If Undo itself succeeded but the log write failed,
Recent changes may still show the original change as active. After a failed log write, a later
panel edit can resend an older chat row from the log. Undo can reappear in place of "Undone" or
"Undo isn't available". Undo then refuses the change because the text has changed.

- **Undo** puts back the before snapshots. It's refused when an entry changed since, when the
  change is no longer in the log, or when the change is itself an undo.
- **Edit** from a row folds into that row's change while the entry is still what the change left,
  so Undo keeps working. Otherwise it's a normal edit.
- Edits in the panel update the text of every chat row about that entry.
- **Share with group** opens the share dialog with the entry's current text. The row only stores
  `canShare: true`, set when the project was in a group at the time of the save. Status memories and
  removals don't get it.

Changes to group entries add no chat row.

## Panel

The Memory workspace panel (`client/memory-panel.tsx`) has two tabs. **What agents see**
shows the prompt parts, entry sizes and reasons, omissions, the plain read result and open sessions.
If rollout excludes the project key or workspace directory, the preview shows a notice instead.
If listing sessions fails, the rest of the preview still works. When any listed session has the
state `unknown`, a line under the list says the version is unknown after a plugin restart until the
session is reopened. The panel fetches the preview
every 30 seconds while its tab is open. While the older notes notice is visible, the panel
checks for those notes again every 15 seconds.

The header and **Entries** tab include:

1. The header shows the project name, **Always loaded** (the joined prompt out of 12 KB),
   **Stored** (project Markdown out of 64 KB), refresh and Open folder. The **Entries** tab
   loads the group separately so project edits don't wait for it. The meter says **Project only**
   while it waits. The preview uses its own snapshot for both sizes.
   Open folder runs `open` or `xdg-open` on the daemon machine and
   doesn't work on Windows, so the path is shown too.
2. Notices for workspaces outside the rollout and older notes missing from the current folder.
3. Review, only when needed: status memories that aren't fresh, labelled with their age, and
   context and gotcha memories older than 90 days, each with **Still true** and **Delete**. Also a
   warning when the project uses over 90% of its storage. The panel counts shortened entries
   and omitted entries separately, including shared notes. A cut body, a shorter title or a
   missing decision reason counts as a shortening. An ordinary index line with a body available
   on demand doesn't.
4. Memories grouped as Status, Context and Gotchas. A row opens to the body, with Edit and Delete.
5. Decisions with why and date. A row opens to the details. Superseded ones are collapsed.
6. Recent changes with Undo.
7. The group: who sees it, its entries with Edit, Delete and Still true, Add to group, how many
   entries fit in the prompt, and its own recent changes with Undo. Without a group it's one line
   with a link to the settings.

For a workspace without project memory the panel shows only a short text that says why, and that
agents there get no block and no tools. The app knows when a workspace has no project
(`useWorkspace`), so the panel doesn't ask the daemon then, and that answer is final. In the other
cases it shows what the daemon answered, with **Check again**, and says so when a check failed.
Each workspace has its own panel instance and query, so the notes of the workspace shown before are
never drawn for the next one. A failed load still keeps the list of the same workspace, with the
error above it.

The Command Center has **Open memory** (in a workspace) and **Open memory groups** (outside
workspaces too, for the host the app is on). The first uses `workspaceLayout.open` on Paseo 0.19.0
and newer, and the deprecated `openPanel` on older apps. The plugin is built against the oldest SDK
it supports, so `client/host.ts` looks for the newer API when it runs. While the app is still
loading its stored layouts, the layout throws `PluginWorkspaceUnavailableError`. The plugin calls
`openPanel` then, which waits for them.

The General screen has **Show Groups in the sidebar**, off by default. When it's on, an icon at the
bottom of the sidebar opens the Groups screen. It's off by default because most projects have no
group, and the icon would take a place in every sidebar for a settings screen. It needs Paseo 0.22.2
or newer (`addSidebarFooterIcon`), and older apps don't show the switch. The client subscribes to
`settings.groups-shortcut` (`server/shortcut.ts`) and adds or removes the icon when the setting
changes, so no reload is needed. An icon that is removed frees its place. A component that only
draws nothing would keep it. Settings that can't be read when the app subscribes count as off, and
an update that can't be read keeps what was shown.

The setting is per host, and Paseo shows one icon for the plugin however many hosts are connected.
So with two hosts the icon is there when either has the setting on. Paseo draws it from the host of
the screen the app shows when that host has it on, and from another host that has it on otherwise.
A press opens the Groups screen of the host it was drawn from.

Entries of a project in a group also have **Share with group**. The plugin has two settings screens:
General and Groups (`client/groups-screen.tsx`).

## Refresh open agents

Setting `autoRefresh`, off by default (`server/refresh.ts`). New chats get the latest prompt.
The read tool returns the current memory even if a chat still has an older prompt.

The hook records two content hashes for visible sessions, one for the project and one for its group,
even when idle refresh is off.
`openSessions` matches workspaces by project key and skips closed, archived, internal and background
agents. After a daemon restart, Paseo can still list a chat with its last saved status.

- A working directory outside the rollout gives `unknown`.
- `server/providers.ts` lists the providers checked for prompt support in new chats. Others get
  `tools-only` in the preview. The hook still offers them the prompt and tools. Paseo can pass a
  provider the prompt without knowing whether it will use it.
- For known providers, `current` means that both hashes match and `outdated` that one doesn't.
  A missing session record, unavailable hash or uncertain prompt version gives `unknown`.
- Antigravity gets the prompt in new chats. A resumed or imported chat can keep its original
  instructions, so its prompt version is `unknown`. The plugin never reopens it for idle refresh.
  See [Paseo's change to Antigravity resume](https://github.com/getpaseo/paseo/pull/15689).

A plugin or daemon restart clears the in-memory records. Paseo can run the open hook with reason
`refresh` without reopening the session. That call keeps `hashCertain` true only if the previous
hashes were certain, both still match and the account and provider are unchanged. A new chat
starts with a known prompt version. On resume or import, the plugin only trusts the new hashes
for providers that accept updated instructions on resume.

With idle refresh on, the plugin checks for changes after a plugin write (3 s later), a hand edit of
a project's `.md` file (15 s later) or a turn end (3 s later). Group changes, by the plugin or by
hand, wait 60 s, so several shared notes cause one reopen. A change to a group's entries checks the
sessions of that group, a change to `groups.json` checks all. It reopens agents whose hash is out of
date. Only top-level Claude, Codex and Pi agents are reopened, and only when they are idle, have no
pending permission and Paseo reports no background work for them (an unknown inventory counts as
busy). The agent's state is checked again after the question about background work, because a turn
can start meanwhile. Nothing is reopened if the session was closed or opened again during the
checks, or after the plugin unloads. Each agent is reopened at most once a minute, and reopens run
one at a time. An agent's own write only moves the project hash, so it doesn't make its block stale
unless something else changed too.

Before reopening a named account's chat, the plugin checks that the account still uses the same
provider. It skips the reload if the account changed, disappeared or now uses another provider.

With groups, a check looks the project up again, since its key and group can be different from when
the session opened. Without groups it skips that project lookup.

The project hash uses the shared content before ranking and compaction. A different checkout
or a different amount of space for the group can't trigger a refresh. The hash covers the
project name, every memory's id, type, title and description, status
bodies and their `updated`, whether other memories have a body, and the id, title, why, date and
whether there are details of active decisions. Nothing that depends on the clock counts, so a status
memory going from fresh to unconfirmed to stale, or a context memory getting its "not confirmed
since" marker, is not a change. Still true on a context or gotcha memory isn't one either.

The group hash covers the group's id, name and about line and everything on its entries' prompt
lines except the age marker. A group without entries has a hash too, so a rename or its first note
counts as a change. It's `none` when the session got no text about a group: no group, an unclear
group, or a `groups.json` that couldn't be read. It's `error` when the session got
the line that the group's notes didn't load. If the group can't be loaded at a check, nothing is
reopened, since that would only take the notes away. A session that misses its notes reopens once
the group loads again.

A reopen reloads the chat from the provider's history. That removes plugin rows (including the Undo
rows) and can stop background work the provider doesn't report to Paseo, such as Claude Code
subagents. A group change can reopen idle agents in all its projects. The General settings screen
says both.

## Limits

- Always-loaded block: 12 KB, with up to 3 KB of it for the group. Project memory files
  (`decisions.md` plus `memories/`): 64 KB. Group files: 64 KB.
- Load caps: 256 KB per file, 256 KB for a project's or group's folder, 500 memory files.
- Change log: the last 50 changes. Older ones can't be undone.
- Memory goes to the agent's provider in the system prompt and in tool results.
- Agents that ignore added system instructions only get the tools.
- A resumed chat can keep its old prompt. Start a new chat or use the read tool for the latest notes.
- Open folder doesn't work on Windows daemons.
- For a project without git, the key includes the path, so moving the folder starts a new memory.
- A workspace without a project has no memory.

## Rollout file

An optional `rollout.json` in the data folder limits the session hook to some projects
(`server/rollout.ts`):

```json
{ "projectKeys": ["..."], "cwdPrefixes": ["/path/to/projects"] }
```

- Each field is a list of strings, or `null` (or missing) for no limit.
- A cwd matches a prefix when it's equal to it or inside it.
- With both fields set, an agent must match both.
- Without the file, every project gets memory.
- A file that can't be parsed turns the hook off everywhere, rather than on.
- It's read once when the plugin starts. Run `paseo plugin reload project-memory` after a change.

The panel works in every project and shows a notice when the hook skips it.

## Tested with

The plugin needs Paseo 0.17.5 or newer (launch wrappers), and `package.json` pins that SDK, so
`npm run typecheck` and `npm test` check the oldest supported version. `npm run check:sdk` runs
both again in scratch copies, against the pinned SDK and the latest stable one. Give it versions to
check others: `npm run check:sdk -- pinned 0.22.3`.

For 2.2.0, the typecheck and all test suites passed against SDK 0.17.5 and 0.23.3.
For 2.1.0, they passed against SDK 0.17.5, 0.22.3 and 0.22.4. These automated checks use a
fake Paseo API. The plugin checks for optional APIs at run time, including the workspace layout
(0.19.0), workspaces without a project (0.22.0) and the icon in the sidebar footer (0.22.2).

On Paseo 0.23.3, a new Antigravity chat (`agy` 1.6.7) received the project index and read a note
with `project_memory_read`. This was a subagent, so the check covered reads only.

Earlier tests used plugin version 1.2.0 on Paseo 0.18.1, with one top-level agent per provider.

- Claude Code 2.1.332, Codex 0.172.0 and Pi 1.7.0 got the memory in the prompt. They could save and
  remove.
- GitHub Copilot CLI 1.0.117 (ACP) got only the tools. It could save and remove too.

Codex needs 0.121 or newer for the memory in the prompt.
