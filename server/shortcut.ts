import type { SubscriptionInput } from "@getpaseo/plugin";
import type { PluginSubscriptionContext } from "@getpaseo/plugin/server";
import type { groupsShortcutSubscription } from "../shared/settings";
import type { MemorySettingsHandle } from "./settings";

type ShortcutEvent = { shown: boolean };

/**
 * Tells the app whether the user wants the Groups icon in the sidebar: once when the app
 * subscribes, and after each change of the setting. The app's entry file can't read settings
 * itself. Settings that can't be read when the app subscribes count as off.
 */
export function makeShortcutWatcher(settings: MemorySettingsHandle) {
  return (
    _input: SubscriptionInput<typeof groupsShortcutSubscription>,
    { push, signal }: PluginSubscriptionContext<ShortcutEvent>,
  ): void => {
    let changed = false;
    const send = (shown: boolean) => void push({ shown }).catch(() => undefined);
    const stop = settings.subscribe((state) => {
      // An update that can't be read says nothing: the app keeps what it heard last.
      if (state.status !== "ready") return;
      changed = true;
      send(state.values.groupsShortcut === true);
    });
    signal.addEventListener("abort", stop, { once: true });
    // A change that came in meanwhile is newer than this read.
    const sendFirst = (shown: boolean) => {
      if (!changed && !signal.aborted) send(shown);
    };
    void settings.read().then(
      (state) => sendFirst(state.status === "ready" && state.values.groupsShortcut === true),
      (error: unknown) => {
        console.error("[project-memory] could not read the sidebar setting", error);
        // The app can still show the icon from before a reconnect. Off is the safe answer.
        sendFirst(false);
      },
    );
  };
}
