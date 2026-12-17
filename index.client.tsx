import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ChangeRow } from "./client/change-row";
import { GroupsScreen } from "./client/groups-screen";
import { GROUPS_SCREEN_ID, PANEL_ID, keepClient } from "./client/host";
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
  client.addCommandCenterItem({
    id: "open-project-memory",
    title: "Open memory",
    icon: "BookMarked",
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel(PANEL_ID);
    },
  });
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
  return keepClient(client);
}
