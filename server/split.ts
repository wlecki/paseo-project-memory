import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { projectContext } from "./project";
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

export async function findSplit(project: ProjectRef, workspaceId: string) {
  if (!project.key.startsWith("remote:")) return null;
  try {
    const { rootPath, keys } = projectContext(workspaceId);
    if (!rootPath) return null;
    const id = await serverId(keys);
    // Paseo can keep a symlink in the project root but use its target in the host key.
    const resolved = await realpath(rootPath).catch(() => rootPath);
    for (const root of new Set([rootPath, resolved])) {
      const old = { key: `host:${id}:${root}`, name: project.name };
      const doc = await loadDoc(old);
      const count = doc.memories.length + doc.decisions.length;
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
