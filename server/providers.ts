import type { PaseoApi } from "@getpaseo/client";

// Each provider here accepts the prompt in new chats. Antigravity can keep the original on resume.
const promptOnResume = { claude: true, codex: true, pi: true, antigravity: false } as const;

export interface MemoryProvider {
  base: keyof typeof promptOnResume;
  launchWrap: boolean;
}

export function canRefreshPrompt(id: MemoryProvider["base"] | undefined): boolean {
  return id !== undefined && promptOnResume[id];
}

function knownProvider(id: unknown): id is MemoryProvider["base"] {
  return typeof id === "string" && Object.hasOwn(promptOnResume, id);
}

type Instances = Map<string, MemoryProvider>;
const pending = new WeakMap<PaseoApi, Promise<Instances>>();

async function readInstances(paseo: PaseoApi): Promise<Instances> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // The daemon returns the current catalog even during discovery. Never wait for probes.
    const snapshot = await Promise.race([
      paseo.providers.snapshot(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 300);
      }),
    ]);
    const found: Instances = new Map();
    for (const entry of snapshot?.entries ?? []) {
      // Older SDKs and custom ACP providers have no extends field.
      if (entry.enabled === false || !("extends" in entry) || !knownProvider(entry.extends)) continue;
      found.set(entry.provider, { base: entry.extends, launchWrap: entry.launchWrap === true });
    }
    return found;
  } catch {
    return new Map();
  } finally {
    clearTimeout(timer);
  }
}

/** Share a snapshot only while it's in flight. An account ID can be reused for another provider. */
function instances(paseo: PaseoApi): Promise<Instances> {
  const running = pending.get(paseo);
  if (running) return running;
  const lookup = readInstances(paseo).finally(() => pending.delete(paseo));
  pending.set(paseo, lookup);
  return lookup;
}

export function providerId(provider: string): string {
  return provider.split("/", 1)[0];
}

export async function memoryProvider(paseo: PaseoApi, provider: string): Promise<MemoryProvider | undefined> {
  const id = providerId(provider);
  if (knownProvider(id)) return { base: id, launchWrap: id !== "antigravity" };
  if (id === "copilot" || id === "opencode" || id === "omp") return undefined;
  return (await instances(paseo)).get(id);
}
