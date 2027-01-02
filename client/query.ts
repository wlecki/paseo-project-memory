import type { QueryClient, QueryObserverResult } from "@tanstack/react-query";
import type { GroupEntry, WorkspaceGroup } from "../shared/groups";
import type { MemoryPreview } from "../shared/memory";
import { withSaved } from "./group-format";

export function memoryQueryKey(workspaceId: string) {
  return ["project-memory", workspaceId] as const;
}

export function previewQueryKey(workspaceId: string, projectKey?: string) {
  return [...memoryQueryKey(workspaceId), "preview", projectKey] as const;
}

export function previewOptions(workspaceId: string, projectKey: string | undefined, open: boolean) {
  const key = previewQueryKey(workspaceId, projectKey);
  return {
    // Switching keys resets isFetchedAfterMount on reopen. A poll keeps the same key.
    queryKey: open ? key : [...key, "closed"] as const,
    enabled: open,
    staleTime: 0,
    refetchInterval: open ? 30_000 : false,
    retry: false,
    gcTime: 0,
  } as const;
}

export function shownPreview(query: QueryObserverResult<MemoryPreview>) {
  return query.isSuccess && query.isFetchedAfterMount ? query.data : undefined;
}

export function previewBudget(preview: MemoryPreview | undefined) {
  return preview?.loadError === null && !preview.leftOutByRollout ? preview.budget : undefined;
}

/** A separate key lets a project save finish while the group is still loading. */
export function groupQueryKey(workspaceId: string, projectKey?: string) {
  const prefix = ["project-memory-group", workspaceId] as const;
  return projectKey ? [...prefix, projectKey] as const : prefix;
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
export async function refreshMemory(queryClient: QueryClient, workspaceId: string, saved?: SavedEntry, projectKey?: string): Promise<void> {
  const groupKey = groupQueryKey(workspaceId);
  void reload(queryClient, groupKey, () => {
    if (saved && projectKey) {
      queryClient.setQueryData<WorkspaceGroup>(groupQueryKey(workspaceId, projectKey), (last) =>
        withSaved(last, saved.groupId, saved.item),
      );
    }
  });
  await reload(queryClient, memoryQueryKey(workspaceId));
}
