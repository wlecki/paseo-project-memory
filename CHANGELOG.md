# Changelog

## 2.0.0 (2026-12-20)

- The plugin is now called **Agent Memory**. Your install, your data and the tool names stay the same. The panel is now called **Memory**, and the settings have two screens: **General** and **Groups**. The switch **Share project memory with background agents** is now **Give memory to background agents**.
- Put projects in a group to share notes between them. Make a group in Settings → Agent Memory → Groups. Until you do, your notes and what agents get from them stay as they were.
- Share a note or decision with **Share with group**, in the Memory panel or on the chat row of a save. You edit a copy, then see the exact text and which projects will see it before you save. You can also add a note straight to the group.
- Agents in the group's projects see the shared notes in new sessions and with the read tool. Only you can add, change or delete them. Agents in other projects get nothing from the group.
- The group's notes have Edit, Delete and Undo in the panel. If old text has to go for good, turn on **Also erase the old text** when you edit or delete. That removes it from the plugin's files, but not from chats where an agent already read it.
- The Groups screen counts how many new chats got the shared notes, and how many notes were opened or found by a search. It stores only counts.
- If you turned on **Refresh idle agents when memory changes**, a change in a group can reopen idle agents in all its projects.
- The same setting now checks an agent once more right before reopening it, so it doesn't interrupt a turn that just started.
- Groups aren't a wall between projects: an agent that can read files on your computer can read every group. The check for secrets can't spot things like client names, so read the text before you share it.
- New screenshots, and a shorter README.

## 1.5.0 (2026-12-16)

- Open **What agents see** in the Project memory panel to preview the exact text a new session gets, see why each entry is there and how much space it takes, and check what didn't fit. You can also see what the read tool returns and which open sessions have older memory.
- If a change went through but the plugin couldn't save its undo record, the agent, panel and chat row now say so. Some edits used to look like they failed even though they were saved.
- If you added a Git remote and the panel finds notes in the previous folder that the current one doesn't have, it shows you where they are. It leaves the files in place.

## 1.4.0

- Saves and edits that seem to contain a password, token or private key are refused, for agents and in the panel. The message says what kind of secret it found, but never repeats it. The check knows common formats only, so it can miss some, and it doesn't check files you edit by hand.
- A memory's description can be up to 200 characters (it was 160).
- The save tool now tells agents the real length limit of each field, so fewer saves are refused for being too long.

## 1.3.0

- Requires Paseo 0.17.5 or newer for launch wrappers.
- Group settings by save policy, agent sessions and provider memory.
- Disable native memory separately for Claude Code and Codex. Both switches default to off. If you relied on the previous Claude Code default without saving a choice, turn on Claude Code under Disable provider-native memory.

## 1.2.2

- The listing page now says that agents create `AGENTS.md` (and a `CLAUDE.md` that imports it) when a project has none, and documents the optional `rollout.json`.

## 1.2.1

- Clearer public texts: README, listing page, design doc and the settings screen. Fixed two wrong statements: hidden top-level agents can save (only subagents are read-only), and the block's usage text has four lines.
- New settings screenshot.

## 1.2.0

- Agents that Paseo hides from the UI (background agents) now get project memory, the tools and the Claude Code memory switch. Before, they got nothing, although many of them are subagents doing real work. A new setting, on by default, turns this off.
- The save policy has its own line in the always-loaded block, so agents spot it at once.
- Tested on Claude Code, Codex, Pi and GitHub Copilot (ACP). See "Tested with" in the README.

## 1.1.0

- Less repetition in the always-loaded block. Status notes shown in full aren't repeated in the index, and start with their description. The usage text is down to three lines, with one line that says what the save policy means. The full save policy moved to the start of the `project_memory_save` description (and stays at the end of a plain `project_memory_read`).
- Entries with a body or details are marked "(+ details)" in the block.
- Older decisions get up to 15 title-only lines (about 1.5 KB). The size in the panel and in save results counts them, but they never make a save fail. A status body cut in the block ends with "(cut, read it for the rest)".
- When hand edits push the block over budget, the oldest content goes first: decision title lines, then whys, then the oldest index lines of any type. Adding a first body or details doesn't count as growth for the "Memory is full" check.
- `[[id]]` links: reading an entry lists its links and backlinks. Only memory and decision ids count as links. Saves that set a body or details warn about links to missing entries, and removes name entries that still link.
- Save hints for descriptions that read like a topic label, an unchanged description after a body change, and bodies short enough to fit in the description. They never block a save.
- Context notes and gotchas not updated for 90 days get "(not confirmed since <month>)" on their index line and show up in the panel's Review list, with Still true and Delete.

## 1.0.0

First stable version.

- Claude agents that get project memory have Claude Code's own auto-memory turned off, so a project keeps one memory that every provider sees. A setting (on by default) controls it.
- Tested with Claude Code, Codex, Pi and GitHub Copilot (ACP). See "Tested with" in the README.
- README, MIT license and a test suite (`npm test`).

## 0.2.0

Memory now works like a main summary plus small topic notes. Not compatible with 0.1: memory starts empty, and 0.1 files are left as they were.

- Rules moved out: agents add them to the project's AGENTS.md instead.
- Memories: small notes typed as context, status or gotcha, one Markdown file each, with links between them.
- Decisions can carry details that agents read when they need them.
- The always-loaded part is up to 3 status notes in full, an index of all memories and the newest decisions with their reasons, within 12 KB.
- Status memories not updated for 7 days are marked "not confirmed" but still shown in full. After 30 days they're stale and only listed in the index. "Still true" in the panel keeps them current.
- Similar entries are caught before saving.
- Save policy setting: careful (default) or liberal.
- Agents can correct a decision with `updates`, and imports can keep original dates with `date`.
- Agents are told never to save secrets, and to give memories short titles (the title becomes the id).
- Agents write decisions to the project's own decision records when it has them, and save here only what has no other place.

## 0.1.0

First version.

- Rules and decisions per project, stored as one Markdown file on the daemon machine.
- The memory is added to every agent's system prompt when its session opens, with read, save and remove tools.
- Each save shows up in the agent's chat with Undo and Edit.
- Project memory panel with edit, delete, recent changes and a rule budget.
- Optional setting to refresh open agents when the memory changes (off by default).
