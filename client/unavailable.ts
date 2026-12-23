import type { MemorySnapshot, MemoryState, UnavailableReason } from "../shared/memory";

/** What the app itself knows about a workspace: null when it doesn't know the workspace. */
export type ProjectHint = "project" | "none" | null;

/**
 * A selector for useWorkspace. Since Paseo 0.22 a workspace can have no project, and its
 * `projectId` is null then. Older apps always send an id.
 */
export function projectHint(workspace: { projectId: unknown }): "project" | "none" {
  return workspace.projectId === null ? "none" : "project";
}

/**
 * Why the panel has no memory to show, or null when it has, or doesn't know yet. The app's answer
 * comes first: Paseo hides a workspace without a project from the plugin's server, which can then
 * only say that the workspace is missing.
 */
export function unavailableReason(hint: ProjectHint, state: MemoryState | undefined): UnavailableReason | null {
  if (hint === "none") return "no-project";
  return state && "unavailable" in state ? state.unavailable : null;
}

/** The notes to draw. None while the workspace has no memory, even when an older answer had some. */
export function shownMemory(hint: ProjectHint, state: MemoryState | undefined): MemorySnapshot | undefined {
  if (hint === "none" || !state || "unavailable" in state) return undefined;
  return state;
}

export interface UnavailableText {
  title: string;
  body: string;
  /** False when asking again can't change the answer. */
  retry: boolean;
}

const NO_ACCESS = "Agents here get no memory block and no memory tools.";

/** Only the app's own answer is final. What the plugin's server said can be different on the next try. */
export function unavailableText(reason: UnavailableReason, hint: ProjectHint): UnavailableText {
  const retry = hint !== "none";
  if (reason === "no-project") {
    return {
      title: "No project memory here",
      body: `This workspace isn't part of a project, and memory is kept per project. ${NO_ACCESS} The notes of your projects stay as they are.`,
      retry,
    };
  }
  if (reason === "workspace-missing") {
    return {
      title: "No project memory here",
      body: `Paseo doesn't list this workspace for plugins. It may have no project, or it was archived or removed. ${NO_ACCESS}`,
      retry,
    };
  }
  return {
    title: "Can't tell which project this is",
    body: "Paseo reports no usable project for this workspace right now, so its memory isn't loaded and agents here don't get it. No notes are changed or deleted while this lasts.",
    retry,
  };
}

/** For a chat row of an earlier save, in a workspace whose memory can't be loaded now. */
export const ROW_UNAVAILABLE = "This workspace's project memory isn't available now, so the entry can't be loaded.";
