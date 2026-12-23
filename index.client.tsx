import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ChangeRow } from "./client/change-row";
import { GroupsScreen } from "./client/groups-screen";
import { GroupsShortcut } from "./client/groups-shortcut";
import { GROUPS_SCREEN_ID, PANEL_ID, addCommands, keepClient, showGroupsIconWhenSet } from "./client/host";
import { MemoryPanel } from "./client/memory-panel";
import { SettingsScreen } from "./client/settings-screen";
import { TIMELINE_KIND, TIMELINE_VERSION, timelineRowData } from "./shared/memory";

export default function contribute(client: PluginClientContext) {
  client.addWorkspacePanel({
    id: PANEL_ID,
    title: "Memory",
    icon: "BookMarked",
    locations: ["workspace", "explorer"],
    Component: MemoryPanel,
  });
  addCommands(client);
  client.addSettingsScreen({
    id: "settings",
    title: "General",
    icon: "BookMarked",
    Component: SettingsScreen,
  });
  client.addSettingsScreen({
    id: GROUPS_SCREEN_ID,
    title: "Groups",
    icon: "Users",
    Component: GroupsScreen,
  });
  client.addTimelineRenderer({
    kind: TIMELINE_KIND,
    version: TIMELINE_VERSION,
    schema: timelineRowData,
    Component: ChangeRow,
  });
  const forget = keepClient(client);
  const stopIcon = showGroupsIconWhenSet(client, GroupsShortcut);
  return () => {
    stopIcon();
    forget();
  };
}
