import type { PluginServerContext } from "@getpaseo/plugin/server";
import { WORKSPACE_ID_PATTERN } from "../shared/memory";
import { resolveProject } from "./project";
import { buildInjection } from "./prompt";
import { MemoryRefusal, loadDoc } from "./store";
import { memoryToolsFor } from "./tools";
import { contentHash, forgetAgent, recordInjection } from "./refresh";
import { cwdAllowed, hookEnabledFor } from "./rollout";
import { readSavePolicy, type MemorySettingsHandle } from "./settings";

/** The open waits on this hook (30 s limit), so lookups get a tighter budget. */
const LOOKUP_TIMEOUT_MS = 4_000;
/** Whole-hook budget; past it the agent opens without memory. */
const HOOK_TIMEOUT_MS = 10_000;

function timeout(ms: number): Promise<undefined> {
  return new Promise((resolve) => setTimeout(() => resolve(undefined), ms).unref?.());
}

/**
 * Gives interactive workspace agents the project memory block and tools.
 * A throw here would fail the agent open, so any error just skips this plugin's additions.
 */
export function registerSessionHook(server: PluginServerContext, settings: MemorySettingsHandle): () => void {
  const memoryTools = memoryToolsFor(settings);
  return server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    try {
      if (request.purpose !== "interactive" || request.background) return;
      const workspaceId = request.workspaceId;
      if (!workspaceId || !WORKSPACE_ID_PATTERN.test(workspaceId)) return;
      if (!cwdAllowed(request.cwd)) return;
      const additions = (async () => {
        const project = await resolveProject(paseo, workspaceId, LOOKUP_TIMEOUT_MS);
        if (!hookEnabledFor(project.key)) return undefined;
        const [doc, policy] = await Promise.all([
          // A folder too big to load still gets the tools and a short note why it's empty.
          loadDoc(project).catch((error: unknown) => {
            if (error instanceof MemoryRefusal) return error;
            throw error;
          }),
          readSavePolicy(settings),
        ]);
        if (doc instanceof MemoryRefusal) {
          return { project, hash: null, block: `Project memory couldn't load: ${doc.message}` };
        }
        return { project, hash: contentHash(doc), block: buildInjection(doc, policy, new Date()) };
      })();
      const result = await Promise.race([additions, timeout(HOOK_TIMEOUT_MS)]);
      if (result === undefined) {
        forgetAgent(request.agentId);
        return;
      }
      const injection = result.block;
      if (result.hash === null) forgetAgent(request.agentId);
      else recordInjection(paseo, request.agentId, workspaceId, result.project, request.provider, result.hash);
      return {
        ...request,
        tools: [...request.tools, ...memoryTools],
        appendSystemPrompt: [...(request.appendSystemPrompt ?? []), injection],
      };
    } catch (error) {
      forgetAgent(request.agentId);
      console.error("[project-memory] session hook skipped", error);
      return;
    }
  });
}
