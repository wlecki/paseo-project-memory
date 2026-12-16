import assert from "node:assert/strict";
import { chmodSync, readFileSync, statSync } from "node:fs";
import { checkDataRoot, root } from "./env";

if (process.getuid?.() === 0) {
  console.log("Skipping undo record tests as root because chmod won't block writes.");
  process.exit(0);
}

const store = await import(root + "/server/store.ts");
const handlers = await import(root + "/server/handlers.ts");
const { memoryTools: [, save, remove] } = await import(root + "/server/tools.ts");
const { timelineRowData } = await import(root + "/shared/memory.ts");
checkDataRoot(store.DATA_ROOT);

const project = { key: "host:test:/work/example", name: "Example" };
const workspaceId = "wks_test";
const workspace = { projectId: "p1", projectDisplayName: project.name, projectRootPath: "/work/example" };
const rows: any[] = [];
const paseo = {
  workspaces: { ref: () => ({ refresh: async () => workspace }) },
  projects: { list: async () => ({ projects: [{ projectId: "p1", projectKey: project.key }] }) },
  agents: { ref: () => ({ timeline: { append: async (item: any) => rows.push(timelineRowData.parse(item.data)) } }) },
};
const agent = { id: "agent", workspaceId, parentAgentId: null, title: "Test", provider: "claude" };
const call = (tool: any, input: any) => tool.execute(tool.input.parse(input), { agent, paseo });
const note = (title: string) => ({ kind: "memory", title, type: "context", description: "Original", new: true });
const folder = store.projectFolder(project);
const read = async (id: string) => store.findMemory(await store.loadDoc(project), id);
const edit = (id: string, title: string, description: string, fromChangeId?: string) =>
  handlers.handleUpdateMemory({ workspaceId, id, title, description, type: "context", body: "", fromChangeId }, { paseo });

await call(save, note("Row edit"));
const original = rows.at(-1);
assert.equal(original.undoSaved, undefined);
await call(save, note("Undo target"));
await call(save, { kind: "memory", updates: "undo-target", description: "Changed" });
const changeId = rows.at(-1).changeId;
const log = () => readFileSync(folder + "/changes.json", "utf8");
const before = log();
const mode = statSync(folder).mode & 0o777;
const errors: unknown[][] = [];
const report = console.error;
try {
  chmodSync(folder, 0o555);
  console.error = (...args) => errors.push(args);
  const warning = "Saved, but its undo record couldn't be written, so this change can't be undone. Tell the user.";
  const added = await call(save, note("New note"));
  assert(!added.isError && added.text.endsWith(warning));
  assert.equal((await read("new-note")).description, "Original");
  const lost = rows.at(-1);
  assert.equal(lost.undoSaved, false);

  const updated = await call(save, { kind: "memory", updates: "new-note", description: "Updated" });
  assert(!updated.isError && updated.text.endsWith(warning));
  assert.equal(rows.at(-1).undoSaved, false);
  assert.equal((await read("new-note")).description, "Updated");

  const fallback = await edit("new-note", "New note", "Normal edit", lost.changeId);
  assert.equal(fallback.undoSaved, false);
  assert.equal((await read("new-note")).description, "Normal edit");

  const amended = await edit("row-edit", "Row edit", "Amended", original.changeId);
  assert.equal(amended.undoSaved, false);
  assert.equal(rows.at(-1).changeId, original.changeId);
  assert.equal(rows.at(-1).undoSaved, false);
  assert.equal(rows.at(-1).summary, "Amended");
  assert.equal((await read("row-edit")).description, "Amended");

  const panel = await edit("row-edit", "Row edit", "Panel edit");
  assert.equal(panel.undoSaved, false);
  assert.equal(rows.at(-1).changeId, original.changeId);
  assert.equal(rows.at(-1).undoSaved, undefined);
  assert.equal(rows.at(-1).summary, "Panel edit");
  assert.equal((await read("row-edit")).description, "Panel edit");

  const removed = await call(remove, { id: "new-note" });
  assert(!removed.isError && removed.text.endsWith("Removed, but its undo record couldn't be written, so this change can't be undone. Tell the user."));
  assert.equal(rows.at(-1).undoSaved, false);
  assert(!await read("new-note"));

  const undo = () => handlers.handleUndo({ workspaceId, changeId }, { paseo });
  const result = await undo();
  assert.equal(result.undone, true);
  assert.equal(result.undoSaved, false);
  assert.equal(rows.at(-1).undone, true);
  assert.equal((await read("undo-target")).description, "Original");
  assert.equal((await undo()).undone, false);
  assert.equal((await read("undo-target")).description, "Original");
  assert.equal(log(), before);
  assert.equal(errors.length, 8);

  chmodSync(folder, mode);
  await call(save, note("Refresh target"));
  const older = rows.at(-1);
  // mutate emits after writing the undo record and before the handler refreshes the row.
  const unsubscribe = store.onProjectChange(project, () => chmodSync(folder, 0o555));
  try {
    const saved = await edit("refresh-target", "Refresh target", "New text");
    assert.equal(saved.undoSaved, true);
    assert.equal(rows.at(-1).changeId, older.changeId);
    assert.equal(rows.at(-1).summary, "New text");
    assert.equal(rows.at(-1).undoSaved, undefined);
    assert.equal(errors.length, 9);
  } finally {
    unsubscribe();
    chmodSync(folder, mode);
  }
  const stale = await handlers.handleUndo({ workspaceId, changeId: older.changeId }, { paseo });
  assert.equal(stale.undone, false);
  assert.match(stale.message, /changed after this/);
  assert.equal((await read("refresh-target")).description, "New text");
  const latest = JSON.parse(log()).changes.at(-1);
  assert.equal(latest.entryId, "refresh-target");
  assert.equal((await handlers.handleUndo({ workspaceId, changeId: latest.id }, { paseo })).undone, true);
  assert.equal((await read("refresh-target")).description, "Original");
  assert(errors.every(([message]) => message === "[project-memory] change log write failed"));
} finally {
  console.error = report;
  chmodSync(folder, mode);
}
console.log("Undo record tests passed.");
