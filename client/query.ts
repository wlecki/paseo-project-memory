import type { QueryClient } from "@tanstack/react-query";
import type { GroupEntry, WorkspaceGroup } from "../shared/groups";
import { withSaved } from "./group-format";

export function memoryQueryKey(workspaceId: string) {
  return ["project-memory", workspaceId] as const;
}

/** Not under the panel's key: a save waits for that one to load, and must not wait for the group. */
export function groupQueryKey(workspaceId: string) {
  return ["project-memory-group", workspaceId] as const;
}

/** An entry the user just saved in a group. */
export interface SavedEntry {
  groupId: string;
  item: GroupEntry;
}

async function reload(queryClient: QueryClient, queryKey: readonly string[], change?: () => void): Promise<void> {
  await queryClient.cancelQueries({ queryKey });
  change?.();
  await queryClient.invalidateQueries({ queryKey });
}

/**
 * Loads everything in the panel again. Cancels first: invalidating alone reuses a first
 * request that is still running, and that one may have read the memory before the change. An entry
 * that was just saved in the group is shown before that.
 */
export async function refreshMemory(queryClient: QueryClient, workspaceId: string, saved?: SavedEntry): Promise<void> {
  const groupKey = groupQueryKey(workspaceId);
  void reload(queryClient, groupKey, () => {
    if (saved) queryClient.setQueryData<WorkspaceGroup>(groupKey, (last) => withSaved(last, saved.groupId, saved.item));
  });
  await reload(queryClient, memoryQueryKey(workspaceId));
}
