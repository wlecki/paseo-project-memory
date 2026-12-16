import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { projectContext } from "./project";
import type { MemoryDoc } from "./format";
import { DATA_ROOT, loadDoc, projectFolder, type ProjectRef } from "./store";

const SERVER_ID = /^[A-Za-z0-9_-]{1,128}$/;
const warned = new Set<string>();

async function serverId(keys: Iterable<string>): Promise<string> {
  for (const key of keys) {
    const id = /^host:([^:]+):./.exec(key)?.[1];
    if (id && SERVER_ID.test(id)) return id;
  }
  const file = path.join(DATA_ROOT, "..", "..", "server-id");
  const id = (await readFile(file, "utf8")).trim();
  if (!SERVER_ID.test(id)) throw new Error("Invalid server-id");
  return id;
}

/** Old notes that the current folder doesn't have yet. */
function countMissing(old: MemoryDoc, current: MemoryDoc): number {
  const memoryIds = new Set(current.memories.map((memory) => memory.id));
  // Both folders number decisions from d1, so an id only matches together with the date.
  const titles = new Set(current.decisions.map((decision) => decision.title.trim()));
  const idDates = new Set(current.decisions.map((decision) => `${decision.id} ${decision.date}`));
  const missingDecisions = old.decisions.filter(
    (decision) => !titles.has(decision.title.trim()) && !idDates.has(`${decision.id} ${decision.date}`),
  );
  return old.memories.filter((memory) => !memoryIds.has(memory.id)).length + missingDecisions.length;
}

/** Pass the current doc when the caller already has it. */
export async function findSplit(project: ProjectRef, workspaceId: string, loaded?: MemoryDoc) {
  if (!project.key.startsWith("remote:")) return null;
  try {
    const { rootPath, keys } = projectContext(workspaceId);
    if (!rootPath) return null;
    const id = await serverId(keys);
    const current = loaded ?? (await loadDoc(project));
    // Paseo can keep a symlink in the project root but use its target in the host key.
    const resolved = await realpath(rootPath).catch(() => rootPath);
    for (const root of new Set([rootPath, resolved])) {
      const old = { key: `host:${id}:${root}`, name: project.name };
      const count = countMissing(await loadDoc(old), current);
      if (count) return { count, folder: projectFolder(old) };
    }
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !warned.has(workspaceId)) {
      warned.add(workspaceId);
      console.warn("[project-memory] Could not check for older notes", error);
    }
    return null;
  }
}
