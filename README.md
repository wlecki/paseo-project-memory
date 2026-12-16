# Project memory for Paseo

A [Paseo](https://paseo.sh) plugin that gives every coding agent in a project the same small shared memory: decisions with their reasons, and short notes about context, unfinished work and gotchas. The memory goes into each agent's system prompt when its session opens, and agents read and save it with three tools. It works the same for Claude, Codex and Pi agents.

[OVERVIEW.md](OVERVIEW.md) covers what agents see and the limits. [DESIGN.md](DESIGN.md) explains how it works inside.

## Requirements

- Paseo 0.17.5 or newer, with plugins enabled (Settings → Plugins).
- Codex 0.121 or newer for Codex agents (see [Tested with](#tested-with)).

## Install

```sh
paseo plugin install github:wlecki/paseo-project-memory
```

Add `--ref <tag or commit>` to install a specific version. The plugin id is `project-memory`.

## Check what agents see

Open **What agents see** in the Project memory panel to see the exact text a new session gets, why each entry is there, its size and what didn't fit. For agents that only get the tools, you can preview the result of calling `project_memory_read` without arguments.

The tab lists open sessions across the project and flags older memory. It skips background agents. After a plugin or daemon restart, it can't tell which version a session has until the session reopens.

If a change goes through but the plugin can't save its undo record, you'll see a warning in the panel or chat row. If an agent made the change, it gets a warning too.

## Where data is stored

One folder per project on the daemon machine, in `plugin-data/project-memory/` inside the Paseo home (`~/.paseo` unless `PASEO_HOME` is set):

```
<project>/
  decisions.md          all decisions
  memories/<id>.md      one file per memory
  changes.json          the last 50 changes, for Undo
```

The plugin never writes to your repository itself. If a project has no `AGENTS.md`, agents are told to create one (plus a `CLAUDE.md` that imports it for Claude Code), and that shows up like any other file change. The memory files are plain Markdown, so you can edit them by hand. The Project memory panel has an "Open folder" button (not on Windows).

Adding a Git remote can change the project's memory folder. If the panel finds notes in the old folder that are missing from the current one, it shows the path and leaves the files there.

## Settings

Settings → Project memory:

- **Save policy.** `Careful` (default): agents save decisions you settle, facts they verified, the state of work they stop halfway, and gotchas they actually hit. `Liberal`: agents save anything they think is useful for future agents.
- **Disable provider-native memory.** Choose Claude Code, Codex or both. Both switches default to off. Saved Claude Code choices still apply.
- **Share project memory with background agents.** On by default. Paseo hides some agents from the UI, for example subagents started by another agent. Many of them do real work, so they get project memory too (subagents among them can only read it). Turn it off to keep short helper tasks lean.
- **Refresh idle agents when memory changes.** Off by default. When it's on, idle agents are reopened after a change, so they get the new memory right away. A reopen reloads the chat from the provider's history, which removes plugin rows (including the Undo rows), and it can stop background work the provider doesn't report to Paseo, like Claude Code subagents. With it off, agents get changes at their next session start.

## Disable provider-native memory

In Settings → Project memory, select the providers whose agents should use only project memory. Changes apply the next time Paseo opens a session with project memory. They leave existing memories, global settings and sessions outside Paseo alone.

- **Claude Code** gets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`.
- **Codex** starts with `--disable memories` and turns off both `memories.generate_memories` and `memories.use_memories` for that process. This also keeps new threads out of later memory generation jobs.

For a clean start, create a new Codex thread. Resuming a thread stops new memory lookups, but its history can still contain previously loaded memories. A later Codex process with memory enabled can still process older threads that were eligible before you changed the setting.

The Codex switch requires a Paseo host with launch wrappers and `/bin/sh`. Paseo allows one wrapper per launch. If another plugin sets a different wrapper, Paseo refuses to open the session. Tested with Paseo 0.21.1 and Codex CLI 0.177.3.

## Tested with

Version 1.2.0 was checked on Paseo 0.18.1 with one top-level agent per harness in a real project. Each agent reported its save policy, then saved a memory and removed it again.

| Harness | Memory in the system prompt | Save policy seen | Save and remove |
|---|---|---|---|
| Claude Code 2.1.332 | yes | yes, in the prompt and the save tool | yes |
| Codex 0.172.0 | yes | yes, in the prompt and the save tool | yes |
| Pi 1.7.0 | yes | yes, in the prompt and the save tool | yes |
| GitHub Copilot CLI 1.0.117 (ACP) | no | yes, in the save tool | yes |

Also checked:

- Agents hidden from the UI (background agents) get the memory too. A hidden Claude subagent started with Claude Code's own memory turned off.
- The four agents ran at the same time. When one saved a memory that another had just saved, the duplicate check caught it, and same-titled entries got their own ids.

Paseo's ACP adapter doesn't pass system instructions to ACP providers, so ACP agents like Copilot get only the tools. The save tool's description starts with the save policy, so they still save the right things. The read tool tells them to call it before they start work. They only see the memory if they do.

Codex needs version 0.121 or newer for the memory in the prompt.

## Limit it to some projects

To try the plugin in a few projects first, create `rollout.json` in the data folder (`plugin-data/project-memory/rollout.json`):

```json
{
  "projectKeys": ["<project key>"],
  "cwdPrefixes": ["/path/to/projects"]
}
```

Each field is a list, or `null` for no limit. An agent gets memory only when its project key is listed and its working folder is one of the prefixes or inside one. Without the file, every project gets memory. If the file can't be parsed, no project gets memory. The file is read when the plugin starts, so run `paseo plugin reload project-memory` after you change it. The panel still works in projects that are left out.

## Development

```sh
npm install
npm run typecheck   # client and server configs
npm test            # all test suites, needs bun
```

Tests use a temporary Paseo home, so they don't touch your real data.

To run a local checkout, install it by path on the daemon machine and reload after each change:

```sh
paseo plugin install /path/to/paseo-project-memory
paseo plugin reload project-memory
```

## License

MIT, see [LICENSE](LICENSE).
