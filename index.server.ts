import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  checkGroupEntryRpc,
  createGroupRpc,
  deleteGroupEntryRpc,
  deleteGroupRpc,
  editGroupRpc,
  getWorkspaceGroupRpc,
  groupStillTrueRpc,
  listGroupsRpc,
  reconnectMemberRpc,
  saveGroupEntryRpc,
  undoGroupChangeRpc,
  watchGroupsSubscription,
} from "./shared/groups";
import {
  deleteEntryRpc,
  getMemoryRpc,
  openFolderRpc,
  previewRpc,
  stillTrueRpc,
  undoChangeRpc,
  updateDecisionRpc,
  updateMemoryRpc,
  watchMemorySubscription,
} from "./shared/memory";
import { groupsShortcutSubscription, memorySettings } from "./shared/settings";
import {
  handleCheckGroupEntry,
  handleCreateGroup,
  handleDeleteGroup,
  handleDeleteGroupEntry,
  handleEditGroup,
  handleGroupStillTrue,
  handleListGroups,
  handleReconnectMember,
  handleSaveGroupEntry,
  handleUndoGroupChange,
  handleWatchGroups,
  makeGetWorkspaceGroupHandler,
} from "./server/group-handlers";
import {
  handleDelete,
  handleGet,
  handleOpenFolder,
  handleStillTrue,
  handleUndo,
  handleUpdateDecision,
  handleUpdateMemory,
  handleWatch,
  makePreviewHandler,
} from "./server/handlers";
import { registerSessionHook } from "./server/hook";
import { forgetWorkspace } from "./server/project";
import { registerIdleRefresh } from "./server/refresh";
import { makeShortcutWatcher } from "./server/shortcut";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(memorySettings);
  server.handle(getMemoryRpc, (input, context) => handleGet(input, context, settings));
  server.handle(previewRpc, makePreviewHandler(settings));
  server.handle(updateMemoryRpc, handleUpdateMemory);
  server.handle(updateDecisionRpc, handleUpdateDecision);
  server.handle(deleteEntryRpc, handleDelete);
  server.handle(stillTrueRpc, handleStillTrue);
  server.handle(undoChangeRpc, handleUndo);
  server.handle(openFolderRpc, handleOpenFolder);
  server.handle(watchMemorySubscription, handleWatch);
  server.handle(getWorkspaceGroupRpc, makeGetWorkspaceGroupHandler(settings));
  server.handle(checkGroupEntryRpc, handleCheckGroupEntry);
  server.handle(saveGroupEntryRpc, handleSaveGroupEntry);
  server.handle(deleteGroupEntryRpc, handleDeleteGroupEntry);
  server.handle(groupStillTrueRpc, handleGroupStillTrue);
  server.handle(undoGroupChangeRpc, handleUndoGroupChange);
  server.handle(listGroupsRpc, handleListGroups);
  server.handle(createGroupRpc, handleCreateGroup);
  server.handle(editGroupRpc, handleEditGroup);
  server.handle(reconnectMemberRpc, handleReconnectMember);
  server.handle(deleteGroupRpc, handleDeleteGroup);
  server.handle(watchGroupsSubscription, handleWatchGroups);
  server.handle(groupsShortcutSubscription, makeShortcutWatcher(settings));
  const removeHook = registerSessionHook(server, settings);
  const removeRefresh = registerIdleRefresh(server, settings);
  // Paseo stops listing an archived workspace, so the plugin stops answering for it too.
  const removeArchive = server.addHook("workspace.archive.after", async ({ workspace }) => {
    forgetWorkspace(workspace.id);
  });
  return () => {
    removeArchive();
    removeRefresh();
    removeHook();
  };
}
