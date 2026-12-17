# Agent Memory for Paseo

A [Paseo](https://paseo.sh) plugin that gives the agents in a project one shared memory: decisions with their reasons, and short notes about context, unfinished work and gotchas. Claude Code, Codex and Pi get it in the system prompt when a session opens. Agents can read and save more with tools.

## Install

```sh
paseo plugin install github:wlecki/paseo-project-memory
```

You need Paseo 0.17.5 or newer. Codex agents need Codex 0.121 or newer.

## What you get

- **Notes and decisions.** Agents save them as they work. You can edit or delete them in the Memory panel.
- **Undo.** Each save shows up in the agent's chat with Undo. The panel lists recent changes too.
- **What agents see.** This tab shows the exact text a new session gets, and what didn't fit.
- **Groups.** Share notes between projects. Best for facts that rarely change, like how the projects relate. Set them up in Settings → Agent Memory → Groups. Agents can suggest a note in the chat, but only you can add or change shared notes.

## Good to know

- Notes are Markdown files in `~/.paseo/plugin-data/project-memory/` on the daemon's machine. If you set `PASEO_HOME`, it replaces `~/.paseo`. You can edit them by hand.
- Memory goes to the agent's model provider, in the prompt and in tool results.
- Some agents, like GitHub Copilot, only get the tools. They see no memory until they call `project_memory_read`.
- An open session keeps its old prompt until it starts again, unless you turn on refresh in the General settings.
- Groups aren't a wall: an agent that can read files on your computer can read every group.
- Saves that look like they contain a password or token are refused, but the check knows common formats only.

More details: [limit it to some projects](DESIGN.md#rollout-file), [turn off Claude Code's or Codex's own memory](DESIGN.md#native-memory-switches), [tested versions](DESIGN.md#tested-with).

## Development

```sh
npm install
npm run typecheck
npm test            # needs bun, uses a temporary Paseo home
paseo plugin install /path/to/paseo-project-memory
paseo plugin reload project-memory   # after each change
```

[DESIGN.md](DESIGN.md) explains how it works inside. Changes are in [CHANGELOG.md](CHANGELOG.md).

## License

MIT, see [LICENSE](LICENSE).
