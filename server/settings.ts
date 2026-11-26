import type { PluginSettings } from "@getpaseo/plugin/server";
import { memorySettings, type SavePolicy } from "../shared/settings";

export type MemorySettingsHandle = PluginSettings<typeof memorySettings.schema>;

/** A session open waits on this, so a slow settings read falls back to careful. */
const READ_TIMEOUT_MS = 2_000;

/** The save policy, or careful when the settings can't be read in time. */
export async function readSavePolicy(settings: MemorySettingsHandle): Promise<SavePolicy> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS);
    });
    const state = await Promise.race([settings.read(), timeout]);
    if (state === null) console.error("[project-memory] settings read timed out, using the careful save policy");
    return state?.status === "ready" ? state.values.savePolicy : "careful";
  } catch (error) {
    console.error("[project-memory] settings read failed, using the careful save policy", error);
    return "careful";
  } finally {
    clearTimeout(timer);
  }
}
