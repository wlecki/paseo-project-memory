Agent Memory keeps notes and decisions in one place per project. You can switch workspaces or providers and pick up where the last agent left off.

**How it works**

- If the provider accepts extra instructions, new chats start with recent work, an index and the newest decisions. Among status notes of a similar age, the plugin gives priority to those that mention the checkout.
- Agents can use Paseo's plugin tools to read and update memory. If the provider skips extra instructions, the agent can call `project_memory_read` to get the index.
- Agents save decisions you make, facts they checked, unfinished work and problems they hit.
- Rules, like how to build or test, go in the project's `AGENTS.md`. Agents are told to create it if it's missing.

**Groups**

Put projects in a group to share notes between them, like how they relate or where things live. Use **Share with group** on a note: you edit a copy, then check the exact text and who will see it before you save. Agents can suggest a shared note, but only you can add or change one.

Groups are in Settings → Agent Memory → Groups and in the Command Center (**Open memory groups**). On Paseo 0.22.2 and newer, a setting adds an icon for them at the bottom of the sidebar. It's off by default.

**You stay in control**

- Each agent save shows up in its chat with Undo and Edit.
- The Memory panel lists all notes and recent changes. **What agents see** shows the prompt for a new chat in this workspace, including which entries got shorter or didn't fit.
- Status notes that haven't changed in a while come up for review: keep them or delete them.
- Subagents can only read memory.
- Notes are Markdown files on the daemon's machine. The plugin itself never writes to your repo.

**Limits**

- **Always loaded** has 12 KB for the prompt, including shared notes. The plugin shortens status updates first. If no shared notes fit, agents still see how many they can read. They can call `project_memory_read` for the full index or pass an ID to read a complete entry.
- **Stored** has 64 KB for the project's Markdown. You can keep saving when the prompt fills up. The original entries stay on disk.
- Needs Paseo 0.17.5 or newer. Codex needs version 0.121 or newer to get memory in the prompt.
- Memory is kept per project. Workspaces without a project have none.
- Two optional switches turn off Claude Code's and Codex's own memory for new sessions in Paseo. Both are off by default. They also apply to named accounts on Paseo 0.23 and in workspaces without a project.
- Memory goes to the agent's model provider.
- Resumed chats can keep their original prompt. To get the latest notes, start a new chat or ask the agent to call `project_memory_read`. Optional idle refresh only reopens Claude Code, Codex and Pi chats, including named accounts on Paseo 0.23.
- Groups aren't a wall: an agent that can read files on your computer can read every group.
- Saves that look like they contain a secret are refused, but the check knows common formats only. It can't spot client names.

**Tested with**

New chats received the memory index in Claude Code, Codex, Pi and Antigravity. GitHub Copilot could read and save notes through the tools.
