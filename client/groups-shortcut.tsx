import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import * as ui from "@getpaseo/plugin/client/ui";
import type { ComponentType } from "react";
import { openGroupsSettings } from "./host";

/** The props of Paseo's `SidebarFooterIcon` that the plugin uses. */
interface FooterIconProps {
  icon: string;
  label?: string;
  onPress: () => void;
}

function isComponent(value: unknown): value is ComponentType<FooterIconProps> {
  return typeof value === "function" || (typeof value === "object" && value !== null);
}

/**
 * Paseo's footer icon button (0.22.2 and newer). The plugin is built against the oldest Paseo it
 * supports, which doesn't have it, so it's looked for when the plugin runs. Null on older apps.
 */
function footerIconOf(module: object): ComponentType<FooterIconProps> | null {
  const value: unknown = "SidebarFooterIcon" in module ? module.SidebarFooterIcon : undefined;
  return isComponent(value) ? value : null;
}

const FooterIcon = footerIconOf(ui);

function GroupsIcon(_props: PluginSidebarItemProps) {
  if (!FooterIcon) return null;
  return <FooterIcon icon="Users" label="Memory groups" onPress={() => void openGroupsSettings()} />;
}

/** The sidebar icon that opens the Groups settings. Null when this app can't draw one. */
export const GroupsShortcut: ComponentType<PluginSidebarItemProps> | null = FooterIcon ? GroupsIcon : null;
