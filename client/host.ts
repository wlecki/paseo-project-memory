import type { PluginClientContext } from "@getpaseo/plugin/client";

export const PANEL_ID = "memory";
export const GROUPS_SCREEN_ID = "groups";

// Panels and chat rows don't get the client context, so the plugin keeps it here for them. Paseo runs
// the plugin once per host, so this is always the context of the host they are on.
let client: PluginClientContext | null = null;

/** Returns the cleanup for when the plugin is unloaded. */
export function keepClient(next: PluginClientContext): () => void {
  client = next;
  return () => {
    if (client === next) client = null;
  };
}

function open(action: (current: PluginClientContext) => void): boolean {
  if (!client) return false;
  try {
    action(client);
    return true;
  } catch (error) {
    console.error("[project-memory] could not open a screen", error);
    return false;
  }
}

/** Opens Settings on the Groups screen. False when it can't. */
export function openGroupsSettings(): boolean {
  return open((current) => current.openSettings(GROUPS_SCREEN_ID));
}

/** Opens the Memory panel in a workspace. False when it can't. */
export function openMemoryPanel(workspaceId: string): boolean {
  return open((current) => current.openPanel(PANEL_ID, { workspaceId }));
}
