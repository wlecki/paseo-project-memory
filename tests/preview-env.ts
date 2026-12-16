// Helpers shared by preview.ts and preview-rollout-case.ts. Import after ./env.
import { mkdirSync, writeFileSync } from "node:fs";
import { root } from "./env";

const store = await import(root + "/server/store.ts");
const format = await import(root + "/server/format.ts");

/** Writes a sample project to its memory folder, as the store would. Returns the folder. */
export function writeSample(sample: any): string {
  const folder = store.projectFolder(sample);
  mkdirSync(`${folder}/memories`, { recursive: true });
  for (const memory of sample.memories) writeFileSync(`${folder}/memories/${memory.id}.md`, format.renderMemory(memory));
  if (sample.decisions.length) writeFileSync(`${folder}/decisions.md`, format.renderDecisions(sample));
  return folder;
}

export const settingsFor = (savePolicy: string, autoRefresh = false) =>
  ({ read: async () => ({ status: "ready", revision: "1", values: { savePolicy, autoRefresh } }), subscribe: () => () => {} }) as any;
