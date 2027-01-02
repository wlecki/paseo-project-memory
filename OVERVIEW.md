New agents don't know what you decided yesterday, or which problem the last agent hit. Agent Memory keeps that in one place per project, for Claude Code, Codex and Pi.

**How it works**

- A new session starts with recent work, an index and the newest decisions. Workspaces share one memory. When the checkout name matches a status note, that note gets priority among others of the same age group.
- Agents save decisions you make, facts they checked, unfinished work and problems they hit.
- Rules, like how to build or test, go in the project's `AGENTS.md`. Agents are told to create it if it's missing.

**Groups**

Put projects in a group to share notes between them, like how they relate or where things live. Use **Share with group** on a note: you edit a copy, then check the exact text and who will see it before you save. Agents can suggest a shared note, but only you can add or change one.

Groups are in Settings → Agent Memory → Groups and in the Command Center (**Open memory groups**). On Paseo 0.22.2 and newer, a setting adds an icon for them at the bottom of the sidebar. It's off by default.

**You stay in control**

- Each agent save shows up in its chat with Undo and Edit.
- The Memory panel lists all notes and recent changes. **What agents see** shows the exact text a new session gets in this workspace, including which entries got shorter or didn't fit.
- Status notes that haven't changed in a while come up for review: keep them or delete them.
- Subagents can only read memory.
- Notes are Markdown files on the daemon's machine. The plugin itself never writes to your repo.

**Limits**

- **Always loaded** has 12 KB for the prompt, including shared notes. The plugin shortens status updates first. If no shared notes fit, agents still see how many they can read. They can call `project_memory_read` for the full index or pass an ID to read a complete entry.
- **Stored** has 64 KB for the project's Markdown. You can keep saving when the prompt fills up. The original entries stay on disk.
- Needs Paseo 0.17.5 or newer, and Codex 0.121 or newer for Codex agents.
- Memory is kept per project. Workspaces without a project have none.
- Two optional switches turn off Claude Code's and Codex's own memory for new sessions in Paseo. Both are off by default. They also apply to named accounts on Paseo 0.23 and in workspaces without a project.
- Memory goes to the agent's model provider.
- Some agents, like GitHub Copilot, only get the tools. They see no memory until they call the read tool.
- An open session keeps its old prompt until it starts again. Optional idle refresh also works with named Claude Code, Codex and Pi accounts. If Paseo can't identify the account's provider, the plugin skips refresh and leaves native memory alone.
- Groups aren't a wall: an agent that can read files on your computer can read every group.
- Saves that look like they contain a secret are refused, but the check knows common formats only. It can't spot client names.
