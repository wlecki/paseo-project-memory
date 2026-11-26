# Project memory for Paseo

A [Paseo](https://paseo.sh) plugin that gives every coding agent in a project the same small shared memory: decisions with their reasons, and short notes about context, unfinished work and gotchas. The memory goes into each agent's system prompt when its session opens, and agents read and save it with three tools. It works the same for Claude, Codex and Pi agents.

See [OVERVIEW.md](OVERVIEW.md) for what agents see and the limits, and [DESIGN.md](DESIGN.md) for how it works inside.

## Requirements

- Paseo 0.17.4 or newer, with plugins enabled (Settings → Plugins).
- Codex agents need Codex 0.121 or newer to get the memory block.

## Install

```sh
paseo plugin install github:wlecki/paseo-project-memory
```

Add `--ref <tag or commit>` to install a specific version. The plugin id is `project-memory`.

## Where data is stored

One folder per project on the daemon machine, in `plugin-data/project-memory/` inside the Paseo home (`~/.paseo` unless `PASEO_HOME` is set):

```
<project>/
  decisions.md          all decisions
  memories/<id>.md      one file per memory
  changes.json          the last 50 changes, for Undo
```

Nothing is written to your repository. The files are plain Markdown, so you can edit them by hand. The Project memory panel has an "Open folder" button (not on Windows).

## Settings

Settings → Project memory:

- **Save policy.** `Careful` (default): agents save decisions you settle, facts they verified, the state of work they stop halfway, and gotchas they actually hit. `Liberal`: agents save anything they think is useful for future agents.
- **Refresh open agents when memory changes.** Off by default. When on, idle agents are reopened after a change so they get the new memory right away. A reopen reloads the chat from the provider's history, which removes plugin rows (including the Undo rows), and it can stop background work the provider doesn't report to Paseo, like Claude Code subagents. With it off, agents get changes at their next session start.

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
