import { defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const savePolicy = z.enum(["careful", "liberal"]);
export type SavePolicy = z.infer<typeof savePolicy>;

export const memorySettings = defineSettings({
  id: "general",
  scope: "host",
  version: 1,
  schema: z.object({
    /**
     * Reopen idle agents' sessions when memory changes, so they see the new block. Off by
     * default: a reopen clears plugin rows from the chat and can cancel Claude Code subagents.
     */
    autoRefresh: z.boolean().default(false),
    /** What agents may save on their own. See DESIGN.md, "Save policy". */
    savePolicy: savePolicy.default("careful"),
    turnOffClaudeMemory: z.boolean().default(false),
    turnOffCodexMemory: z.boolean().default(false),
    /**
     * Give memory to agents Paseo hides from the UI (background agents). Many do real work, like
     * hidden subagents. Turn off to keep short helper tasks lean.
     */
    backgroundAgents: z.boolean().default(true),
    /**
     * Show an icon in the sidebar footer that opens the Groups settings (Paseo 0.22.2 and newer).
     * Off by default: most projects are in no group, and the icon would be in every sidebar.
     */
    groupsShortcut: z.boolean().default(false),
  }),
});

/** Whether the Groups icon is wanted, sent when the app subscribes and after each change of the setting. */
export const groupsShortcutSubscription = defineSubscription({
  name: "settings.groups-shortcut",
  input: z.object({}),
  event: z.object({ shown: z.boolean() }),
});
