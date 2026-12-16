import type { QueryClient } from "@tanstack/react-query";

export function memoryQueryKey(workspaceId: string) {
  return ["project-memory", workspaceId] as const;
}

/**
 * Loads everything under the panel's key again. Cancels first: invalidating alone reuses a first
 * request that is still running, and that one may have read the memory before the change.
 */
export async function refreshMemory(queryClient: QueryClient, workspaceId: string): Promise<void> {
  const queryKey = memoryQueryKey(workspaceId);
  await queryClient.cancelQueries({ queryKey });
  await queryClient.invalidateQueries({ queryKey });
}
