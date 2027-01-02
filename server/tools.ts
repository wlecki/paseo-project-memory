import type { PaseoApi } from "@getpaseo/client";
import { defineAgentTool, type AgentToolContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  DECISION_DETAILS_MAX,
  DECISION_TITLE_MAX,
  DECISION_WHY_MAX,
  MEMORY_BODY_MAX,
  MEMORY_DESCRIPTION_MAX,
  MEMORY_TITLE_MAX,
  PROJECT_MAX_BYTES,
  TIMELINE_KIND,
  TIMELINE_VERSION,
  decisionId,
  memoryId,
  memoryType,
  type DecisionEntry,
  type MemoryEntry,
  type TimelineRowData,
} from "../shared/memory";
import { groupEntryRef } from "../shared/groups";
import { oneLine, type MemoryDoc } from "./format";
import { loadGroup, loadedGroup, loadGroupToRead, PROJECT_CHANGED, readGroupsInTime, type LoadedGroup } from "./group-load";
import { groupEntryText } from "./group-render";
import { GROUP_LOAD_FAILED } from "./group-text";
import { matchGroup } from "./groups";
import { NoProjectError, resolveCurrentProject, resolveForRead, stillCurrent, workspaceHint } from "./project";
import { decisionLine, foundInGroup, isPlainRead, memoryLine, readText, readsGroup } from "./read";
import { memoryBudget, sessionPrompt } from "./session-prompt";
import { POLICY } from "./prompt";
import { findInGroup, linkContext, linkedFrom, linkedFromContext, linksToGroup, missingLinks } from "./links";
import { findSimilar, looksLikeLabel } from "./similar";
import type { SavePolicy } from "../shared/settings";
import { markFresh } from "./refresh";
import { readSavePolicy, type MemorySettingsHandle } from "./settings";
import { countFound, countOpened } from "./usage";
import {
  MemoryRefusal,
  contentBytes,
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

/** `reading` may use the project list of a moment ago when Paseo doesn't answer. A change never does. */
async function projectFor(context: AgentToolContext, reading = false): Promise<ProjectRef> {
  const workspaceId = context.agent.workspaceId;
  if (!workspaceId) throw new MemoryRefusal("This agent is not in a Paseo workspace, so it has no project memory.");
  // Asked from Paseo now: a tool call reads or writes for the project the workspace has at this moment.
  const resolve = reading ? resolveForRead : resolveCurrentProject;
  return resolve(context.paseo, workspaceId).catch((error: unknown) => {
    // A plain answer for the agent. Sessions opened in such a workspace don't get the tools at all.
    if (error instanceof NoProjectError) throw new MemoryRefusal(error.message);
    throw error;
  });
}

/** Longer than any real id, so a wrong id gets a useful answer instead of a schema error. */
const ID_INPUT_MAX = 90;

/**
 * Checks the ids an agent wants to change, before any lookup. An id with a "/" is refused by its
 * shape alone, so the answer never tells whether that group or entry exists.
 */
function checkIds(field: string, ids: string[], schema: typeof memoryId): void {
  if (ids.some((id) => id.includes("/"))) {
    throw new MemoryRefusal(
      'Nothing was changed: an id with a "/" is a group entry, and only the user can change those. ' +
        "Tell the user in the chat what should change.",
    );
  }
  const invalid = ids.find((id) => !schema.safeParse(id).success);
  if (invalid !== undefined) {
    throw new MemoryRefusal(`${field}: "${invalid}" is not a valid id. Read the index for current ids.`);
  }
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

/** Answers a read of one id. With a "/" it only looks in the project's own group, otherwise only in the project. */
async function readEntry(paseo: PaseoApi, project: ProjectRef, doc: MemoryDoc, id: string) {
  const missing = `No memory or decision "${id}" in this project.`;
  const notFound = { isError: true, text: `${missing} Call project_memory_read without arguments for the index.` };
  if (id.includes("/")) {
    const group = await loadGroupToRead(paseo, project);
    const item = findInGroup(group, id);
    if (group && item) {
      countOpened(group.id, item.entry.id);
      const text = groupEntryText({ groupId: group.id, name: group.name }, item);
      return { text: [text, ...linkedFromContext(doc, id)].join("\n") };
    }
    // Every id with a "/" gets this line, so it doesn't tell whether this one exists.
    return group && !group.doc ? { ...notFound, text: `${notFound.text}\n${GROUP_LOAD_FAILED}` } : notFound;
  }
  const decision = kindOfId(id) === "decision" ? findDecision(doc, id) : undefined;
  const memory = decision ? undefined : findMemory(doc, id);
  if (decision || memory) {
    const group = linksToGroup(decision ? decision.details : memory!.body) ? await loadGroupToRead(paseo, project) : null;
    return { text: [decision ? fullDecision(decision) : fullMemory(memory!), ...linkContext(doc, id, group)].join("\n") };
  }
  const group = await loadGroupToRead(paseo, project);
  const ref = group && groupEntryRef(group.id, id);
  return ref && findInGroup(group, ref) ? { isError: true, text: `${missing} The group has ${ref}.` } : notFound;
}

/** The read tool. Without settings (tests), the policy text falls back to careful. */
export function makeReadTool(settings: MemorySettingsHandle | null) {
  return defineAgentTool({
    name: "project_memory_read",
    title: "Read memory",
    description:
      "Read this Paseo project's memory: topic memories (context, status, gotcha) and decisions. " +
      "If the user put this project in a group, it also returns the group's shared notes, with ids like team/d1. " +
      "The prompt can shorten or omit entries. If it has no project memory, call this before starting work. " +
      "Without arguments this returns the full index and the active decisions with reasons. " +
      "Pass `id` for one memory's full body or one decision's details, with the entries it links to and the ones that link to it, `query` to search by " +
      "keywords, `type` to list one memory type, and `include_superseded` for replaced decisions.",
    input: z.object({
      id: z
        .string()
        .max(ID_INPUT_MAX)
        .optional()
        .describe("A memory id (kebab-case), a decision id (d3) or a group entry's id (team/d1)"),
      query: z.string().max(200).optional().describe("Only entries that contain all of these words"),
      type: memoryType.optional().describe("Only memories of this type (no decisions)"),
      include_superseded: z.boolean().default(false).describe("Also list decisions that were replaced"),
    }),
    async execute(input, context) {
      try {
        const project = await projectFor(context, true);
        const doc = await loadDoc(project);
        function checkProject() {
          if (!stillCurrent(context.agent.workspaceId!, project)) throw new MemoryRefusal(PROJECT_CHANGED);
        }
        if (input.id) {
          const answer = await readEntry(context.paseo, project, doc, input.id.trim());
          checkProject();
          return answer;
        }
        // Agents without the block (ACP providers) get the save policy here.
        const policy = isPlainRead(input) && settings ? await readSavePolicy(settings) : "careful";
        const group = readsGroup(input) ? await loadGroupToRead(context.paseo, project) : null;
        checkProject();
        if (group) countFound(group.id, foundInGroup(group, input));
        return { text: readText(doc, input, policy, new Date(), group) };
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

/**
 * The save tool. Its description carries the save policy, so the session hook builds it with the
 * policy setting at each session open.
 */
function makeSaveTool(policy: SavePolicy) {
  return defineAgentTool({
    name: "project_memory_save",
    title: "Save to project memory",
    description: [
      POLICY[policy],
      "Never save secrets, passwords, tokens or other credentials. Don't save what's already in " +
        "AGENTS.md, CLAUDE.md or your global instructions, or anything not specific to this project. " +
        "If the project keeps its own decision records (docs/decisions, ADRs, notes linked from " +
        "AGENTS.md), write decisions there instead.",
      "kind=memory: a topic note with title, one-line description, type (context: facts about the " +
        "project; status: work in progress or waiting on someone; gotcha: traps and lessons) and an " +
        "optional short body.",
      "kind=decision: a choice the user settled, with title, one-line why and optional details. " +
        "Progress and open work go in a status memory, not in details.",
      "kind=rule: only tells you where rules go (not in memory).",
      "Link other entries in a body or details with [[id]]. Check project_memory_read first. If an entry covers " +
        "the topic, change it with `updates: <id>` (omitted fields stay). Similar entries are " +
        "refused with a list: update one, or pass `new: true` if yours is really different. " +
        DECISION_CHANGE_HINT,
      "Keep status memories current. A status marked \"not confirmed\" or stale may be out of date: " +
        "check it, save it again with `updates: <id>` if it's still true (this resets its date), and " +
        "remove it when the work is done. Do the same for a context or gotcha memory marked \"not " +
        "confirmed since\" a month.",
      "The user sees each save in the chat and can undo it. Only top-level agents can save; subagents " +
        "can only read.",
    ].join(" "),
    // The length limits are in the text, not in `.max()`: the store checks them after cleaning the
    // text, and its refusal says how long the text was.
    input: z.object({
      kind: z.enum(["memory", "decision", "rule"]),
      title: z
        .string()
        .optional()
        .describe(
          `Memory: a short name of 2 to 5 words (at most ${MEMORY_TITLE_MAX} characters), it becomes the id. ` +
            `Decision: the decision in one line, at most ${DECISION_TITLE_MAX} characters`,
        ),
      description: z
        .string()
        .optional()
        .describe(
          `One line, at most ${MEMORY_DESCRIPTION_MAX} characters, that states the fact itself, not what the note is ` +
            "about. Write 'Worktrees are in sibling <repo>-worktrees folders', not 'Where worktrees live'.",
        ),
      type: memoryType.optional().describe("Memory: context, status or gotcha"),
      body: z
        .string()
        .optional()
        .describe(
          `At most ${MEMORY_BODY_MAX} characters. Only what doesn't fit in the description. Leave it out for a one-line fact.`,
        ),
      updates: z
        .string()
        .max(ID_INPUT_MAX)
        .optional()
        .describe("Id of the memory or decision to change instead of adding one (omitted fields stay as they are)"),
      why: z
        .string()
        .optional()
        .describe(
          `Decision: the reason in one line, at most ${DECISION_WHY_MAX} characters, if there was one. Leave it out ` +
            "instead of restating the title.",
        ),
      details: z
        .string()
        .optional()
        .describe(`Decision: optional longer notes, at most ${DECISION_DETAILS_MAX} characters, read on demand`),
      supersedes: z.array(z.string().max(ID_INPUT_MAX)).max(20).optional().describe("Decision: ids of decisions this one replaces"),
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
        // Check this first: an agent that tries to change a group entry should hear that, not a field error.
        checkIds("updates", input.updates === undefined ? [] : [input.updates], memoryId);
        checkIds("supersedes", input.supersedes ?? [], decisionId);
        checkFields(input, input.kind);
        const project = await projectFor(context);
        const actor = actorFor(context.agent);
        const groups = await optionalGroupRead(readGroupsInTime());
        const inGroup = !!groups && matchGroup(groups, project).status === "member";
        if (!stillCurrent(context.agent.workspaceId!, project)) throw new MemoryRefusal(PROJECT_CHANGED);
        const target = { workspaceId: context.agent.workspaceId!, inGroup };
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
        const { group, budget } = await saveInfo(context.paseo, project, target.workspaceId, result.doc, policy);
        const text = savedMessage(result, input, group, budget);
        if (result.undoSaved === false) {
          return { text: text + "\nSaved, but its undo record couldn't be written, so this change can't be undone. Tell the user." };
        }
        return { text };
      } catch (error) {
        return refusal(error);
      }
    },
  });
}

/**
 * One-line hints after a memory save. They never block the save, so imports always go through.
 */
function memoryHints(result: MutationResult, input: SaveInput): string[] {
  const memory = result.memory!;
  const hints: string[] = [];
  if (input.description !== undefined && looksLikeLabel(memory.description, memory.title)) {
    hints.push(
      "Hint: the description reads like a topic label. State the fact itself, for example " +
        "'Worktrees are in sibling <repo>-worktrees folders', not 'Where worktrees live'.",
    );
  }
  // A status body changes often while its one-line state stays right.
  if (result.descriptionKept && memory.type !== "status") hints.push("Hint: the body changed but the description didn't. Is the description still accurate?");
  const body = oneLine(memory.body);
  if (input.body !== undefined && body && `${memory.description} ${body}`.length <= MEMORY_DESCRIPTION_MAX) {
    hints.push("Hint: the body is short enough to fit in the description. Move it there and drop the body.");
  }
  return hints;
}

function linkHint(doc: MemoryDoc, text: string | null, group: LoadedGroup | null | undefined): string[] {
  // An unfinished group lookup can't tell us which shared links are missing.
  const missing = missingLinks(doc, text, group).filter((id) => group !== undefined || !id.includes("/"));
  if (!missing.length) return [];
  return [`Hint: these links point to nothing in this project: ${missing.map((id) => `[[${id}]]`).join(", ")}. Use ids from the index.`];
}

type SaveInput = { title?: string; description?: string; why?: string; body?: string; details?: string };

/** True when the call set text that is compared with the group. A status note is about this project's own work. */
function comparesWithGroup(result: MutationResult, input: SaveInput): boolean {
  if (!result.change || result.memory?.type === "status") return false;
  return [input.title, input.description, input.why].some((value) => value !== undefined);
}

/** Stop waiting for optional hints without aborting a read the session hook queues behind. */
async function optionalGroupRead<T>(read: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), 150);
    });
    return await Promise.race([read, timeout]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** The write is complete. A failed measurement must never invite a retry of the save. */
async function saveInfo(paseo: PaseoApi, project: ProjectRef, workspaceId: string, doc: MemoryDoc, policy: SavePolicy) {
  const unavailable = { group: undefined, budget: "Memory sizes unavailable." };
  try {
    const load = await optionalGroupRead(loadGroup(paseo, project));
    if (!stillCurrent(workspaceId, project)) return unavailable;
    if (!load || load.status === "unreadable" || ("hangs" in load && load.hangs)) {
      return { group: undefined, budget: `Prompt size unavailable. Stored ${contentBytes(doc)}/${PROJECT_MAX_BYTES} bytes.` };
    }
    const prompt = sessionPrompt(doc, load, policy, new Date(), workspaceHint(workspaceId));
    const size = memoryBudget(doc, prompt);
    const budget = `Prompt (${policy}) ${size.usedBytes}/${size.limitBytes} bytes. ` +
      `Stored ${size.storedBytes}/${size.storageLimitBytes} bytes.`;
    return { group: loadedGroup(load), budget };
  } catch (error) {
    console.error("[project-memory] could not measure saved memory", error);
    return unavailable;
  }
}

/** Names the group entry most like the saved one, of either kind: a note can repeat a decision. */
function similarHint(result: MutationResult, input: SaveInput, group: LoadedGroup | null | undefined): string[] {
  if (!group?.doc || !comparesWithGroup(result, input)) return [];
  const textOf = (entry: MemoryEntry | DecisionEntry) =>
    `${entry.title} ${("description" in entry ? entry.description : entry.why) ?? ""}`;
  const saved = (result.memory ?? result.decision)!;
  const [similar] = findSimilar(
    textOf(saved),
    saved.title,
    [...group.doc.memories, ...group.doc.decisions].map((entry) => ({
      id: groupEntryRef(group.id, entry.id),
      title: entry.title,
      words: textOf(entry),
      text: entry.title,
    })),
  );
  if (!similar) return [];
  return [
    `Hint: the group already has [${similar.id}] ${similar.text}. If this project just follows it, remove this entry. ` +
      "If it differs here, say how in the text.",
  ];
}

/** The missing-link hint only shows when the call sets the text that holds the links. */
function savedMessage(result: MutationResult, input: SaveInput, group: LoadedGroup | null | undefined, budget: string): string {
  const { change, memory, decision, doc } = result;
  if (memory) {
    const added = result.undoSaved === false ? "Added" : "Saved";
    const verb = !change ? "Nothing changed in" : change.action === "add" ? added : "Updated";
    const lines = [`${verb} memory ${memory.id} (${memory.type}). ${budget}`, memoryLine(memory, new Date())];
    if (result.titleChanged) lines.push(`The id stays ${memory.id}. If the topic changed, remove it and save a new memory.`);
    if (change) lines.push(...memoryHints(result, input));
    if (change && input.body !== undefined) lines.push(...linkHint(doc, memory.body, group));
    lines.push(...similarHint(result, input, group));
    return lines.join("\n");
  }
  if (decision) {
    if (!change) return `Nothing changed in decision ${decision.id}. ${budget}\n${decisionLine(decision)}`;
    const links = input.details !== undefined ? linkHint(doc, decision.details, group) : [];
    const hints = [...links, ...similarHint(result, input, group)];
    if (change.action === "update") {
      return [`Updated decision ${decision.id}. ${budget}`, decisionLine(decision), ...hints].join("\n");
    }
    const replaced = decision.supersedes.length ? `, superseding ${decision.supersedes.join(", ")}` : "";
    return [`Recorded decision ${decision.id}${replaced}. ${budget}`, decisionLine(decision), ...hints].join("\n");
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
    id: z.string().max(ID_INPUT_MAX).describe("Memory id (kebab-case) or decision id (d3)"),
  }),
  async execute({ id }, context) {
    try {
      requireTopLevel(context);
      checkIds("id", [id], memoryId);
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
      const linkers = linkedFrom(result.doc, id);
      const dangling = linkers.length
        ? `\nThese entries still link to [[${id}]]: ${linkers.join(", ")}. Update or remove those links.`
        : "";
      const details = `${result.change?.title ?? id}.${again}${dangling}`;
      if (result.undoSaved === false) {
        return { text: `Project ${kind} ${id}: ${details}\nRemoved, but its undo record couldn't be written, so this change can't be undone. Tell the user.` };
      }
      return { text: `Removed ${kind} ${id} from project memory: ${details}` };
    } catch (error) {
      return refusal(error);
    }
  },
});

const saveTools: Record<SavePolicy, ReturnType<typeof makeSaveTool>> = {
  careful: makeSaveTool("careful"),
  liberal: makeSaveTool("liberal"),
};

/** The save tool whose description carries this policy. */
export function saveToolFor(policy: SavePolicy) {
  return saveTools[policy];
}

export const saveMemoryTool = saveTools.careful;

/**
 * The three tools. The read tool reads the save policy from these settings when it runs; the
 * save tool's description carries `policy`, which the hook reads at session open. The hook builds
 * the read tool once and picks the save tool per session instead.
 */
export function memoryToolsFor(settings: MemorySettingsHandle | null, policy: SavePolicy = "careful") {
  return [makeReadTool(settings), saveToolFor(policy), removeMemoryTool];
}

export const readMemoryTool = makeReadTool(null);
export const memoryTools = [readMemoryTool, saveMemoryTool, removeMemoryTool];
