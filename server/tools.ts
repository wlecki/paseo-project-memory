import { defineAgentTool, type AgentToolContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  INJECT_BUDGET_BYTES,
  MEMORY_ID_MAX,
  MEMORY_ID_PATTERN,
  TIMELINE_KIND,
  TIMELINE_VERSION,
  decisionId,
  memoryId,
  memoryType,
  type DecisionEntry,
  type MemoryEntry,
  type TimelineRowData,
} from "../shared/memory";
import { oneLine, sortDecisions, sortMemories, type MemoryDoc } from "./format";
import { resolveProject } from "./project";
import { statusAge, usage } from "./prompt";
import { markFresh } from "./refresh";
import { readSavePolicy, type MemorySettingsHandle } from "./settings";
import {
  MemoryRefusal,
  blockBytes,
  findDecision,
  findMemory,
  kindOfId,
  loadDoc,
  removeEntry,
  saveDecision,
  saveMemory,
  updateDecision,
  type Actor,
  type MutationResult,
  type ProjectRef,
} from "./store";

export function actorFor(agent: AgentToolContext["agent"]): Actor {
  const title = oneLine(agent.title ?? "") || null;
  return {
    agentId: agent.id,
    agentTitle: title,
    by: title ? `${agent.provider} agent "${title}"` : `${agent.provider} agent`,
  };
}

/**
 * Only the agent talking to the user may change memory. A subagent's "user" is another agent,
 * and its chat row would land where the user rarely looks.
 */
function requireTopLevel(context: AgentToolContext): void {
  if (context.agent.parentAgentId) {
    throw new MemoryRefusal(
      "Only the agent talking to the user can change project memory. Report this to your parent agent instead.",
    );
  }
}

async function projectFor(context: AgentToolContext): Promise<ProjectRef> {
  const workspaceId = context.agent.workspaceId;
  if (!workspaceId) throw new MemoryRefusal("This agent is not in a Paseo workspace, so it has no project memory.");
  return resolveProject(context.paseo, workspaceId);
}

const TYPE_LABELS = { status: "Status", context: "Context", gotcha: "Gotchas" } as const;

function memoryLine(memory: MemoryEntry, now: Date): string {
  const state = statusAge(memory, now);
  const mark = state === "unconfirmed" ? ", not confirmed" : state === "stale" ? ", stale" : "";
  const date = memory.updated ? ` (updated ${memory.updated}${mark})` : "";
  return `- [${memory.id}] ${memory.title}${memory.description ? `: ${memory.description}` : ""}${date}`;
}

function decisionLine(decision: DecisionEntry): string {
  const parts = [`- [${decision.id}] ${decision.date ? `${decision.date}: ` : ""}${decision.title}`];
  if (decision.why) parts.push(`  why: ${decision.why}`);
  if (decision.supersededBy) parts.push(`  superseded by: ${decision.supersededBy}`);
  return parts.join("\n");
}

function fullMemory(memory: MemoryEntry): string {
  const meta = [`type: ${memory.type}`];
  if (memory.updated) meta.push(`updated: ${memory.updated}`);
  if (memory.created) meta.push(`created: ${memory.created}`);
  if (memory.by) meta.push(`by: ${memory.by}`);
  const lines = [`[${memory.id}] ${memory.title}`, meta.join(", ")];
  if (memory.description) lines.push(`description: ${memory.description}`);
  lines.push("", memory.body || "(no body)");
  return lines.join("\n");
}

function fullDecision(decision: DecisionEntry): string {
  const lines = [`[${decision.id}] ${decision.title}`];
  if (decision.why) lines.push(`why: ${decision.why}`);
  const meta = [decision.date, decision.by].filter(Boolean).join(", ");
  if (meta) lines.push(meta);
  if (decision.supersedes.length) lines.push(`supersedes: ${decision.supersedes.join(", ")}`);
  if (decision.supersededBy) lines.push(`superseded by: ${decision.supersededBy} (no longer active)`);
  if (decision.details) lines.push("", decision.details);
  return lines.join("\n");
}

function budgetLine(doc: MemoryDoc): string {
  return `Always-loaded block: ${(blockBytes(doc) / 1024).toFixed(1)} / ${INJECT_BUDGET_BYTES / 1024} KB.`;
}

/** Appends or replaces this change's row in the agent's chat. Never fails the tool call. */
export function publishRow(context: { paseo: AgentToolContext["paseo"] }, agentId: string, row: TimelineRowData): void {
  void context.paseo.agents
    .ref(agentId)
    .timeline.append({
      type: "plugin",
      id: `project-memory-${row.changeId}`,
      kind: TIMELINE_KIND,
      version: TIMELINE_VERSION,
      data: row,
    })
    .catch((error: unknown) => console.error("[project-memory] timeline row failed", error));
}

function refusal(error: unknown) {
  if (error instanceof MemoryRefusal) return { isError: true, text: error.message };
  throw error;
}

/** The read tool. Without settings (tests), the policy text falls back to careful. */
function makeReadTool(settings: MemorySettingsHandle | null) {
  return defineAgentTool({
    name: "project_memory_read",
    title: "Read project memory",
    description:
      "Read this Paseo project's memory: topic memories (context, status, gotcha) and decisions. " +
      "If your instructions contain a \"Project memory\" block, it already lists the index and the " +
      "newest decisions with their reasons. If they don't, call this before you start work in the project. " +
      "Without arguments this returns the full index and the active decisions with reasons. " +
      "Pass `id` for one memory's full body or one decision's details, `query` to search by " +
      "keywords, `type` to list one memory type, and `include_superseded` for replaced decisions.",
    input: z.object({
      id: z.string().max(MEMORY_ID_MAX).optional().describe("A memory id (kebab-case) or decision id (d3)"),
      query: z.string().max(200).optional().describe("Only entries that contain all of these words"),
      type: memoryType.optional().describe("Only memories of this type (no decisions)"),
      include_superseded: z.boolean().default(false).describe("Also list decisions that were replaced"),
    }),
    async execute(input, context) {
      try {
        const project = await projectFor(context);
        const doc = await loadDoc(project);
        const now = new Date();
        if (input.id) {
          const id = input.id.trim();
          const decision = kindOfId(id) === "decision" ? findDecision(doc, id) : undefined;
          if (decision) return { text: fullDecision(decision) };
          const memory = findMemory(doc, id);
          if (memory) return { text: fullMemory(memory) };
          return { isError: true, text: `No memory or decision "${id}" in this project. Call project_memory_read without arguments for the index.` };
        }
        const words = (input.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
        const matches = (text: string) => {
          const haystack = text.toLowerCase();
          return words.every((word) => haystack.includes(word));
        };
        const memories = sortMemories(doc.memories)
          .filter((memory) => !input.type || memory.type === input.type)
          .filter((memory) => matches(`${memory.id} ${memory.title} ${memory.description} ${memory.body}`));
        const sections: string[] = [`Project memory: ${doc.name}`];
        if (words.length) sections.push(`Matches for "${input.query!.trim()}":`);
        for (const type of ["status", "context", "gotcha"] as const) {
          if (input.type && input.type !== type) continue;
          const ofType = memories.filter((memory) => memory.type === type);
          if (!ofType.length && words.length) continue;
          sections.push(`\n${TYPE_LABELS[type]}:`, ofType.map((memory) => memoryLine(memory, now)).join("\n") || "(none)");
        }
        if (!input.type) {
          const decisions = sortDecisions(doc.decisions)
            .filter((decision) => input.include_superseded || !decision.supersededBy)
            .filter((decision) => matches(`${decision.id} ${decision.title} ${decision.why ?? ""} ${decision.details ?? ""}`));
          if (decisions.length || !words.length) {
            sections.push("\nDecisions, newest first:", decisions.map(decisionLine).join("\n") || "(none)");
          }
        }
        if (words.length && sections.length === 2) sections.push("(nothing found)");
        sections.push("\nPass `id` to read a memory's body or a decision's details.");
        // Agents without the block (ACP providers) get the save policy here.
        if (!words.length && !input.type) {
          const policy = settings ? await readSavePolicy(settings) : "careful";
          sections.push("", usage(policy));
        }
        return { text: sections.join("\n") };
      } catch (error) {
        return refusal(error);
      }
    },
  });
}

const RULE_ANSWER =
  "Nothing was saved: rules don't go in project memory. Add the rule to AGENTS.md in the project " +
  "root. If there is no AGENTS.md, create one, and make sure tools that don't read AGENTS.md still " +
  "find it: for Claude Code, a CLAUDE.md that contains `@AGENTS.md` (add that line if a CLAUDE.md " +
  "already exists without it).";

const DECISION_CHANGE_HINT =
  "Use `supersedes` only when the user changed the decision. To correct or add to a decision, use `updates: <id>`.";

/** Fields that belong to the other kind, so a mixed-up call gets a clear answer. */
function checkFields(input: Record<string, unknown>, kind: "memory" | "decision"): void {
  const wrong =
    kind === "memory"
      ? (["why", "details", "supersedes"] as const).filter((field) => input[field] !== undefined)
      : (["description", "type", "body"] as const).filter((field) => input[field] !== undefined);
  if (!wrong.length) return;
  const hint =
    kind === "memory"
      ? "Memories take title, description, type, body and date (for imports), and `updates` to change one."
      : `Decisions take title, why, details, supersedes and date (for imports). ${DECISION_CHANGE_HINT}`;
  throw new MemoryRefusal(`${wrong.map((field) => `\`${field}\``).join(", ")} is not used for kind=${kind}. ${hint}`);
}

export const saveMemoryTool = defineAgentTool({
  name: "project_memory_save",
  title: "Save to project memory",
  description:
    "Save to this Paseo project's memory, which every agent in the project gets. Never save secrets, passwords, tokens or other credentials. Follow the save " +
    "policy (in your Project memory block, or at the end of project_memory_read). " +
    "kind=memory: a small topic note with title, one-line description, type (context: facts about " +
    "the project; status: work in progress or waiting on someone; gotcha: traps and lessons) and a " +
    "short body (link other memories with [[id]]). To change one, pass `updates: <id>` (omitted " +
    "fields stay as they are). " +
    "kind=decision: a choice the user settled, with title, one-line why and optional details. " +
    "If the project keeps its own decision records (for example docs/decisions, ADRs, or notes " +
    "linked from AGENTS.md), write the decision there and don't save it here too. Save here only " +
    "decisions the project has no place for. " +
    `${DECISION_CHANGE_HINT} ` +
    "Progress and open work don't go in a decision's details: save them as a status memory. " +
    "kind=rule: rules don't go in memory; this only tells you where to put them. " +
    "Similar entries are refused with a list; update one of those, or pass `new: true` if yours is " +
    "really different. The user sees each save in the chat and can undo it.",
  input: z.object({
    kind: z.enum(["memory", "decision", "rule"]),
    title: z
      .string()
      .max(1000)
      .optional()
      .describe("Memory: a short name of 2 to 5 words, it becomes the id. Decision: the decision in one line"),
    description: z
      .string()
      .max(1000)
      .optional()
      .describe(
        "One line that states the fact itself, not what the note is about. Write 'Worktrees are in " +
          "sibling <repo>-worktrees folders', not 'Where worktrees live'.",
      ),
    type: memoryType.optional().describe("Memory: context, status or gotcha"),
    body: z
      .string()
      .max(20_000)
      .optional()
      .describe("Only what doesn't fit in the description. Leave it out for a one-line fact."),
    updates: memoryId
      .optional()
      .describe("Id of the memory or decision to change instead of adding one (omitted fields stay as they are)"),
    why: z
      .string()
      .max(2000)
      .optional()
      .describe("Decision: the reason, if there was one. Leave it out instead of restating the title."),
    details: z.string().max(20_000).optional().describe("Decision: optional longer notes, read on demand"),
    supersedes: z.array(decisionId).max(20).optional().describe("Decision: ids of decisions this one replaces"),
    date: z
      .string()
      .max(10)
      .optional()
      .describe(
        "YYYY-MM-DD when a decision was made or a memory was last true, only when importing older " +
          "entries; defaults to today",
      ),
    new: z.boolean().optional().describe("Save even though similar entries exist"),
  }),
  async execute(input, context) {
    try {
      // The rule answer is only advice, so subagents get it too.
      if (input.kind === "rule") return { text: RULE_ANSWER };
      requireTopLevel(context);
      checkFields(input, input.kind);
      const project = await projectFor(context);
      const actor = actorFor(context.agent);
      const target = { workspaceId: context.agent.workspaceId! };
      let result: MutationResult;
      if (input.kind === "memory") {
        if (input.updates && input.new) throw new MemoryRefusal("Pass either `updates` or `new`, not both.");
        result = await saveMemory(
          project,
          actor,
          {
            title: input.title,
            description: input.description,
            type: input.type,
            body: input.body,
            updates: input.updates,
            date: input.date,
            force: input.new,
          },
          target,
        );
      } else if (input.updates) {
        if (input.supersedes || input.new || input.date !== undefined) {
          throw new MemoryRefusal("`updates` keeps the decision's id and date: don't pass `supersedes`, `new` or `date` with it.");
        }
        if (kindOfId(input.updates) !== "decision") {
          throw new MemoryRefusal(`updates: "${input.updates}" is not a decision id (like d3).`);
        }
        result = await updateDecision(
          project,
          actor,
          input.updates,
          { title: input.title, why: input.why, details: input.details },
          target,
        );
      } else {
        if (input.title === undefined) throw new MemoryRefusal("A decision needs a `title`.");
        result = await saveDecision(
          project,
          actor,
          {
            title: input.title,
            why: input.why,
            details: input.details,
            supersedes: input.supersedes,
            date: input.date,
            force: input.new,
          },
          target,
        );
      }
      if (result.row) publishRow(context, context.agent.id, result.row);
      markFresh(context.agent.id, result.hashBefore, result.hashAfter);
      return { text: savedMessage(result) };
    } catch (error) {
      return refusal(error);
    }
  },
});

function savedMessage(result: MutationResult): string {
  const { change, memory, decision, doc } = result;
  if (memory) {
    const verb = !change ? "Nothing changed in" : change.action === "add" ? "Saved" : "Updated";
    const renamed = result.titleChanged
      ? `\nThe id stays ${memory.id}. If the topic changed, remove it and save a new memory.`
      : "";
    return `${verb} memory ${memory.id} (${memory.type}). ${budgetLine(doc)}\n${memoryLine(memory, new Date())}${renamed}`;
  }
  if (decision) {
    if (!change) return `Nothing changed in decision ${decision.id}.\n${decisionLine(decision)}`;
    if (change.action === "update") return `Updated decision ${decision.id}. ${budgetLine(doc)}\n${decisionLine(decision)}`;
    const replaced = decision.supersedes.length ? `, superseding ${decision.supersedes.join(", ")}` : "";
    return `Recorded decision ${decision.id}${replaced}. ${budgetLine(doc)}\n${decisionLine(decision)}`;
  }
  return "Nothing changed.";
}

export const removeMemoryTool = defineAgentTool({
  name: "project_memory_remove",
  title: "Remove from project memory",
  description:
    "Remove a memory or decision from this Paseo project's memory: a status memory whose work is " +
    "done, or an entry the user says no longer applies. To change a memory instead, use " +
    "project_memory_save with `updates: <id>`. For decisions: " +
    `${DECISION_CHANGE_HINT} ` +
    "Removing a decision makes the decisions it superseded active again.",
  input: z.object({
    id: z.string().max(MEMORY_ID_MAX).regex(MEMORY_ID_PATTERN).describe("Memory id (kebab-case) or decision id (d3)"),
  }),
  async execute({ id }, context) {
    try {
      requireTopLevel(context);
      const project = await projectFor(context);
      const kind = kindOfId(id);
      const result = await removeEntry(project, actorFor(context.agent), kind, id, {
        workspaceId: context.agent.workspaceId!,
      });
      if (result.row) publishRow(context, context.agent.id, result.row);
      markFresh(context.agent.id, result.hashBefore, result.hashAfter);
      const reactivated = result.reactivated;
      const again = reactivated.length
        ? ` ${reactivated.join(", ")} ${reactivated.length > 1 ? "are" : "is"} active again, since ${id} had superseded ${reactivated.length > 1 ? "them" : "it"}.`
        : "";
      return { text: `Removed ${kind} ${id} from project memory: ${result.change?.title ?? id}.${again}` };
    } catch (error) {
      return refusal(error);
    }
  },
});

/** The three tools, with the read tool reading the save policy from these settings. */
export function memoryToolsFor(settings: MemorySettingsHandle | null) {
  return [makeReadTool(settings), saveMemoryTool, removeMemoryTool];
}

export const readMemoryTool = makeReadTool(null);
export const memoryTools = [readMemoryTool, saveMemoryTool, removeMemoryTool];
