# Agent Memory for Paseo

Agent Memory gives every workspace in a [Paseo](https://paseo.sh) project the same notes and decisions. Switch providers and your next agent can still see what you decided, why and what's left to do.

![The Memory panel next to a chat](assets/panel-side.png)

## Install

```sh
paseo plugin install github:wlecki/paseo-project-memory
```

Needs Paseo 0.17.5 or newer. Codex needs version 0.121 or newer to get memory in the prompt.

Agents can read and save notes through Paseo's plugin tools. If the provider accepts extra instructions, new chats also start with a memory index, recent work and decisions. Otherwise, ask the agent to call `project_memory_read` for the index.

## What you get

- **Notes and decisions.** Agents save them as they work. You edit or delete them in the Memory panel.
- **Undo.** Each save shows up in the agent's chat with Undo. The panel lists recent changes too.
- **What agents see.** The prompt for a new chat in this workspace and what didn't fit.
- **Groups.** Share notes between projects. Best for facts that rarely change, like how the projects relate. Agents can suggest a note, but only you add or change shared ones.

<details>
<summary>More screenshots</summary>

![What agents see](assets/what-agents-see.png)
![Groups in the settings](assets/groups.png)
![Notes shared in a group](assets/group-notes.png)
![Share with group](assets/share-with-group.png)
![Recent changes with Undo](assets/recent-changes.png)
![The Memory panel as a tab](assets/panel-tab.png)
![General settings](assets/settings.png)

</details>

## What fits in a session

Every workspace in a project shares the same notes and decisions. If a project has several
repositories, an agent can start with more detail about work in its own checkout. A matching
folder name helps choose which recent status notes to expand. With no clear match, the newest
notes come first.

The Memory panel shows two sizes.

- **Always loaded** shows how much memory fits in the prompt for this workspace. The 12 KB
  includes any group notes. While they load, the meter says **Project only**. When space runs
  short, the plugin shortens status bodies first, then moves them to the index. It can also
  hide decision reasons, shorten index lines and leave out lower priority entries.
  **What agents see** shows the text, which entries got shorter and which didn't fit.
- **Stored** counts the project's Markdown against 64 KB. A full prompt doesn't block saves
  or change the files. A save that would grow the project past 64 KB fails. You can still
  make a smaller edit or remove a note.

Agents can call `project_memory_read` without arguments for the full index, search with
`project_memory_read({ query: "migration" })` and open a result with
`project_memory_read({ id: "catalog-migration" })`. This works even if the prompt left out
the whole entry. If no shared notes fit, the prompt still tells agents how many they can read.

## Good to know

- Notes are Markdown files in `~/.paseo/plugin-data/project-memory/` on the daemon's machine (`PASEO_HOME` replaces `~/.paseo`). You can edit them by hand.
- Memory goes to the agent's model provider, in the prompt and in tool results.
- Resumed chats can keep their original prompt. Start a new chat or ask the agent to call `project_memory_read` for the latest notes.
- **Refresh idle agents when memory changes** can reopen Claude Code, Codex and Pi chats. **Disable provider-native memory** has separate switches for Claude Code and Codex, even in workspaces without a project. All three switches are off by default.
- On Paseo 0.23 these settings also apply to named accounts. If Paseo can't identify the provider, the plugin skips refresh and leaves native memory alone.
- Groups aren't a wall: an agent that can read files on your computer can read every group.
- Saves that look like a password or token are refused, but the check knows common formats only.
- Memory is kept per project. A workspace without a project has none, and the panel says so.

See how to [limit memory to some projects](DESIGN.md#rollout-file) or [turn off Claude Code's or Codex's own memory](DESIGN.md#native-memory-switches). Changes are in [CHANGELOG.md](CHANGELOG.md).

## Tested with

New chats received the memory index in Claude Code, Codex, Pi and Antigravity. GitHub Copilot could read and save notes through the tools. See [versions and test details](DESIGN.md#tested-with).

## Development

```sh
npm install
npm run typecheck
npm test            # needs bun, uses a temporary Paseo home
npm run check:sdk   # both again in scratch copies: the pinned SDK and the latest stable one
paseo plugin install /path/to/paseo-project-memory
paseo plugin reload project-memory   # after each change
```

## License

MIT, see [LICENSE](LICENSE).
