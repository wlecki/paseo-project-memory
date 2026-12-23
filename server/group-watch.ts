import { EventEmitter } from "node:events";
import { mkdir, watch } from "node:fs/promises";
import type { PaseoApi } from "@getpaseo/client";
import { groupFor, onGroupsChange } from "./groups";
import { NoProjectError, resolveProject } from "./project";
import { DATA_ROOT, onGroupEntriesChange } from "./store";

/** The id of the group whose entries changed, or null when groups.json did. */
type Listener = (groupId: string | null) => void;

const FILE_SETTLE_MS = 150;

const handEdits = new EventEmitter();
handEdits.setMaxListeners(0);
let watcher: AbortController | null = null;

/** One watcher for every open panel. It watches the data folder, since groups/ may not exist yet. */
function startWatcher(): void {
  const own = new AbortController();
  watcher = own;
  const timers = new Map<string | null, ReturnType<typeof setTimeout>>();
  own.signal.addEventListener("abort", () => timers.forEach((timer) => clearTimeout(timer)), { once: true });
  void (async () => {
    await mkdir(DATA_ROOT, { recursive: true });
    for await (const event of watch(DATA_ROOT, { recursive: true, signal: own.signal })) {
      const name = event.filename?.replace(/\\/g, "/") ?? "";
      const groupId = name === "groups.json" ? null : /^groups\/([^/]+)\/.*\.md$/.exec(name)?.[1];
      if (groupId === undefined) continue;
      clearTimeout(timers.get(groupId));
      timers.set(
        groupId,
        setTimeout(() => {
          timers.delete(groupId);
          handEdits.emit("change", groupId);
        }, FILE_SETTLE_MS),
      );
    }
  })().catch((error: unknown) => {
    // The next subscription starts a new one.
    if (watcher === own) watcher = null;
    if ((error as { name?: string }).name !== "AbortError") console.error("[project-memory] group watch failed", error);
  });
}

/** Fires after plugin writes and hand edits, until the signal aborts. */
export function watchGroups(signal: AbortSignal, listener: Listener): void {
  if (signal.aborted) return;
  const stops = [onGroupsChange(() => listener(null)), onGroupEntriesChange(listener)];
  handEdits.on("change", listener);
  if (!watcher) startWatcher();
  signal.addEventListener(
    "abort",
    () => {
      stops.forEach((stop) => stop());
      handEdits.off("change", listener);
      if (handEdits.listenerCount("change")) return;
      watcher?.abort();
      watcher = null;
    },
    { once: true },
  );
}

/**
 * Calls `notify` when the workspace's project may have joined or left a group, and when entries of
 * its own group change. It looks up the group each time, since the project can move.
 */
export function watchWorkspaceGroup(paseo: PaseoApi, workspaceId: string, signal: AbortSignal, notify: () => void): void {
  watchGroups(signal, (groupId) => {
    if (groupId === null) return notify();
    void (async () => {
      const match = await groupFor(await resolveProject(paseo, workspaceId));
      if (match.status === "member" && match.group.id === groupId) notify();
    })().catch((error: unknown) => {
      // A workspace without a project is in no group.
      if (!(error instanceof NoProjectError)) console.error("[project-memory] group lookup for a panel failed", error);
    });
  });
}
