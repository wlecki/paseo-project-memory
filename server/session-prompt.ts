import { INJECT_BUDGET_BYTES, PROJECT_MAX_BYTES, type MemoryBudget } from "../shared/memory";
import type { SavePolicy } from "../shared/settings";
import type { MemoryDoc } from "./format";
import { buildGroupSection } from "./group-block";
import type { GroupLoad } from "./group-load";
import { GROUP_LOAD_FAILED } from "./group-text";
import { buildBlock, withHiddenGroup, type Block } from "./prompt";
import { contentBytes, MemoryRefusal } from "./store";

/** The project's part of the system prompt, before the group is added. */
function sessionBlock(loaded: MemoryDoc | MemoryRefusal, policy: SavePolicy, now: Date, hint?: string): Block {
  if (!(loaded instanceof MemoryRefusal)) return buildBlock(loaded, policy, now, hint);
  const text = `Project memory couldn't load: ${loaded.message}`;
  return fixedBlock(text);
}

function fixedBlock(text: string): Block {
  return { text, entries: [], fixedBytes: Buffer.byteLength(text, "utf8"), leftOut: [] };
}

/** The group's part, or null when there is nothing to add. `room` is what's left of the budget. */
function groupBlock(load: GroupLoad, room: number, now: Date): Block | null {
  if (load.status === "ready") {
    try {
      return buildGroupSection(load.group, load.doc, room, now);
    } catch (error) {
      console.error("[project-memory] could not build the group section", error);
    }
  } else if (load.status !== "failed") return null;
  return Buffer.byteLength(GROUP_LOAD_FAILED, "utf8") <= room ? fixedBlock(GROUP_LOAD_FAILED) : null;
}

export interface SessionPrompt extends Omit<Block, "text"> {
  /** One text for the project, and one for its group when there is something to add. */
  parts: string[];
}

/** What a new session gets in its system prompt. The panel's preview shows the same. */
export function sessionPrompt(
  loaded: MemoryDoc | MemoryRefusal,
  group: GroupLoad,
  policy: SavePolicy,
  now: Date,
  hint?: string,
): SessionPrompt {
  const block = sessionBlock(loaded, policy, now, hint);
  // Paseo joins the parts with a blank line.
  const room = INJECT_BUDGET_BYTES - Buffer.byteLength(block.text, "utf8") - 2;
  const shared = groupBlock(group, room, now);
  // No room even for the group's pointer. Count its notes in the project's part instead.
  const hidden = shared && !shared.text ? shared.leftOut.length : 0;
  const { text, ...project } = hidden ? withHiddenGroup(block, hidden) : block;
  if (!shared) return { parts: [text], ...project };
  return {
    parts: shared.text ? [text, shared.text] : [text],
    entries: [...project.entries, ...shared.entries],
    fixedBytes: project.fixedBytes + shared.fixedBytes + (shared.text ? 2 : 0),
    leftOut: [...project.leftOut, ...shared.leftOut],
  };
}

/** Both the panel and save replies count the exact UTF-8 text Paseo joins. */
export function memoryBudget(doc: MemoryDoc, prompt: SessionPrompt | null): MemoryBudget {
  return {
    usedBytes: prompt ? Buffer.byteLength(prompt.parts.join("\n\n"), "utf8") : 0,
    limitBytes: INJECT_BUDGET_BYTES,
    storedBytes: contentBytes(doc),
    storageLimitBytes: PROJECT_MAX_BYTES,
    shortened: prompt?.entries.filter((entry) => entry.shortened).length ?? 0,
    omitted: prompt?.leftOut.length ?? 0,
  };
}
