import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import type { ComponentType } from "react";
import { groupsShortcutSubscription } from "../shared/settings";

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

/**
 * The part of a workspace's layout (Paseo 0.19.0 and newer) that the plugin uses. The plugin is
 * built against the oldest Paseo it supports, which doesn't have it, so its shape is written here
 * and looked for when the plugin runs.
 */
interface PanelLayout {
  open(target: { panelId: string }): unknown;
}

function isLayout(value: unknown): value is PanelLayout {
  return typeof value === "object" && value !== null && "open" in value && typeof value.open === "function";
}

/**
 * The app throws an error with this name while it's still loading the stored layouts, and for a
 * workspace it doesn't know. The class is in newer versions of the plugin package only, so the name
 * is what tells it from other failures.
 */
function isUnavailable(error: unknown): boolean {
  return error instanceof Error && error.name === "PluginWorkspaceUnavailableError";
}

/**
 * Opens the panel in a layout. When the app says the workspace isn't ready, `openPanel` gets a try:
 * it waits for the layouts to load, as it did before the layout was there. Any other failure is thrown.
 */
function openIn(layout: PanelLayout, openPanel: () => void): void {
  try {
    layout.open({ panelId: PANEL_ID });
  } catch (error) {
    if (!isUnavailable(error)) throw error;
    openPanel();
  }
}

/** What a workspace command gets from every supported app. Newer ones add `workspaceLayout`. */
interface PanelCommand {
  openPanel(id: string): void;
}

/** Opens the Memory panel from a command that runs in the workspace on screen. */
export function openMemoryFromCommand(context: PanelCommand): void {
  const layout = "workspaceLayout" in context ? context.workspaceLayout : undefined;
  if (isLayout(layout)) openIn(layout, () => context.openPanel(PANEL_ID));
  // Apps older than 0.19.0.
  else context.openPanel(PANEL_ID);
}

interface WorkspaceNavigation {
  openWorkspace(input: { workspaceId: string }): void;
}

/**
 * Opens the Memory panel in a workspace. False when it can't. The layout only arranges tabs: without
 * the caller's `navigation` the tab opens in that workspace and the user stays where they are, so
 * pass it whenever they may be looking at another workspace. Apps older than 0.19.0 use `openPanel`,
 * which goes to the workspace by itself.
 */
export function openMemoryPanel(workspaceId: string, navigation?: WorkspaceNavigation): boolean {
  return open((current) => {
    const openPanel = () => current.openPanel(PANEL_ID, { workspaceId });
    const layout: unknown =
      "workspaceLayout" in current && typeof current.workspaceLayout === "function"
        ? current.workspaceLayout(workspaceId)
        : undefined;
    if (!isLayout(layout)) return openPanel();
    let waited = false;
    openIn(layout, () => {
      waited = true;
      openPanel();
    });
    // openPanel goes there too.
    if (!waited) navigation?.openWorkspace({ workspaceId });
  });
}

/** The plugin's entries in the Command Center. Returns their removers. */
export function addCommands(target: Pick<PluginClientContext, "addCommandCenterItem">): Array<() => void> {
  return [
    target.addCommandCenterItem({
      id: "open-project-memory",
      title: "Open memory",
      icon: "BookMarked",
      context: "workspace",
      onSelect: openMemoryFromCommand,
    }),
    // Groups are set up in Settings, a few screens away. This finds them from anywhere.
    target.addCommandCenterItem({
      id: "open-memory-groups",
      title: "Open memory groups",
      icon: "Users",
      keywords: ["share", "shared notes", "projects", "agent memory"],
      context: "global",
      onSelect: () => void openGroupsSettings(),
    }),
  ];
}

/** An app with icons in the sidebar footer (Paseo 0.22.2 and newer). They take what a footer row takes. */
type WithFooterIcons = PluginClientContext & { addSidebarFooterIcon: PluginClientContext["addSidebarFooterItem"] };

function hasFooterIcons(target: PluginClientContext): target is WithFooterIcons {
  return "addSidebarFooterIcon" in target && typeof target.addSidebarFooterIcon === "function";
}

let groupsIconPossible = false;

/** Whether this app can show the Groups icon, so the settings only offer it where it works. */
export function canShowGroupsIcon(): boolean {
  return groupsIconPossible;
}

/**
 * Shows the Groups icon in the sidebar footer while the user's setting asks for it, and takes it
 * out again when they turn it off. The icon is added and removed, not hidden: a hidden one would
 * keep its place in the footer. Does nothing on an app without footer icons, or without the
 * component to draw one (`Component` is null then). Returns the cleanup for when the plugin unloads.
 */
export function showGroupsIconWhenSet(
  target: PluginClientContext,
  Component: ComponentType<PluginSidebarItemProps> | null,
): () => void {
  if (!Component || !hasFooterIcons(target)) return () => {};
  groupsIconPossible = true;
  let remove: (() => void) | null = null;
  let stopped = false;
  const takeOut = () => {
    remove?.();
    remove = null;
  };
  let stop = () => {};
  try {
    stop = target.subscribe(groupsShortcutSubscription, {}, ({ shown }) => {
      if (stopped) return;
      if (!shown) takeOut();
      else if (!remove) remove = target.addSidebarFooterIcon({ id: "groups", title: "Memory groups", Component });
    });
  } catch (error) {
    // The rest of the plugin works without the icon.
    console.error("[project-memory] could not watch the sidebar setting", error);
  }
  return () => {
    stopped = true;
    groupsIconPossible = false;
    stop();
    takeOut();
  };
}
