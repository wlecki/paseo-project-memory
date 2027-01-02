import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { checkDataRoot, root } from "./env";
const store = await import(root + "/server/store.ts");
checkDataRoot(store.DATA_ROOT);
const { writeSample } = await import("./preview-env");
const { renderDecisions, renderMemory, today } = await import(root + "/server/format.ts");
const { sessionPrompt } = await import(root + "/server/session-prompt.ts");
const { INJECT_BUDGET_BYTES, PROJECT_MAX_BYTES } = await import(root + "/shared/memory.ts");
assert.equal(INJECT_BUDGET_BYTES, 12288);
assert.equal(PROJECT_MAX_BYTES, 65536);

const bytes = (s: string) => Buffer.byteLength(s, "utf8");
const actor = { agentId: null, agentTitle: null, by: "user" };
const now = new Date();
const date = today(now);
const note = (i: number) => ({
  id: `n-${i}`, type: "context", title: `Note ${i}`, description: "x", body: "",
  updated: date, created: date, by: "user",
});
const fixture = (key: string, count: number) => ({
  key: "test:" + key, name: "Sample", memories: Array.from({ length: count }, (_, i) => note(i)),
  decisions: [{ id: "d1", title: "Keep one index", date, by: "user", why: null, details: null, supersededBy: null, supersedes: [] }],
  nextDecision: 2,
});
const serialized = (doc: any) => doc.memories.reduce((size: number, entry: any) => size + bytes(renderMemory(entry)), bytes(renderDecisions(doc)));
const files = (folder: string) => ["decisions.md", ...readdirSync(folder + "/memories").sort().map((file) => "memories/" + file)]
  .map((file) => readFileSync(folder + "/" + file, "utf8"));

for (const char of ["x", "é", "🪴"]) {
  const fill = (n: number) => char.repeat(Math.floor(n / bytes(char))) + "x".repeat(n % bytes(char));
  for (const policy of ["careful", "liberal"]) {
    const doc = fixture("prompt", 60);
    const render = () => sessionPrompt(doc, { status: "none" }, policy, now);
    const start = render().parts.join("\n\n");
    // All 60 descriptions already have one character, so adding bytes changes no headings.
    let remaining = 12287 - bytes(start);
    for (const memory of doc.memories) {
      const n = Math.min(196, remaining);
      memory.description += fill(n);
      remaining -= n;
    }
    assert.equal(remaining, 0);
    for (const expected of [12287, 12288, 12289]) {
      const prompt = render();
      const text = prompt.parts.join("\n\n");
      const used = bytes(text);
      assert.equal(used, prompt.entries.reduce((n: number, e: any) => n + e.bytes, prompt.fixedBytes));
      assert(text.isWellFormed() && text.endsWith("The project_memory_save description has the rest."));
      assert.equal(prompt.leftOut.length, 0);
      assert.equal(prompt.entries.length, 61);
      if (expected <= 12288) {
        assert.equal(used, expected);
        assert(!prompt.entries.some((e: any) => e.shortened));
      } else {
        assert(used <= 12288 && prompt.entries.some((e: any) => e.reason === "index-compact"));
      }
      doc.memories[0].description += "x";
    }
  }

  const doc = fixture("storage-" + bytes(char), 34);
  let remaining = 65535 - serialized(doc);
  for (const memory of doc.memories) {
    const n = Math.min(1900, remaining - 2);
    if (n <= 0) break;
    const before = bytes(renderMemory(memory));
    memory.body = fill(n);
    remaining -= bytes(renderMemory(memory)) - before;
  }
  doc.memories[0].body += "x".repeat(remaining);
  const folder = writeSample(doc);
  const project = { key: doc.key, name: doc.name };
  const measure = async (target: number) => {
    const loaded = await store.loadDoc(project);
    assert.equal(files(folder).reduce((sum, text) => sum + bytes(text), 0), target);
    assert.equal(serialized(loaded), target);
    assert.equal(store.contentBytes(loaded), target);
  };
  await measure(65535);
  const original = doc.memories[0];
  const grow = (n: number) => store.saveMemory(project, actor, { updates: original.id, body: original.body + "x".repeat(n) });
  await grow(1);
  await measure(65536);
  const exact = files(folder);
  const log = readFileSync(folder + "/changes.json", "utf8");
  await assert.rejects(grow(2), /65537 bytes.*65536-byte storage limit/);
  await assert.rejects(store.saveDecision(project, actor, { title: "Use stable builds" }), /storage limit/);
  assert.deepEqual(files(folder), exact);
  assert.equal(readFileSync(folder + "/changes.json", "utf8"), log);

  // A hand edit can go over. A partial correction must work even before the whole store fits.
  writeFileSync(folder + "/memories/n-0.md", renderMemory({ ...original, body: original.body + "xxxx" }));
  await measure(65539);
  const smaller = await grow(3);
  await measure(65538);
  assert.equal((await store.undoChange(project, actor, smaller.change.id)).undone, false);
  await measure(65538);
  await grow(1);
  await measure(65536);
}

// Dating the whole file would cost more than removing this decision's details.
{
  const project = fixture("undated", 0);
  project.decisions = Array.from({ length: 800 }, (_, i) => ({
    ...project.decisions[0], id: `d${i + 1}`, date: "", details: "x".repeat(i ? 80 : 1500),
  }));
  project.nextDecision = 801;
  const folder = writeSample(project);
  const original = files(folder)[0];
  const result = await store.updateDecision(project, actor, "d1", { details: null });
  const smaller = files(folder)[0];
  assert(bytes(smaller) > PROJECT_MAX_BYTES);
  assert.equal(bytes(original) - bytes(smaller), 1502);
  assert.equal(bytes(smaller), store.contentBytes(result.doc));
  assert.equal(result.decision.date, "");
  const log = readFileSync(folder + "/changes.json", "utf8");
  await assert.rejects(store.updateDecision(project, actor, "d1", { details: "é" }), /storage limit/);
  assert.equal((await store.undoChange(project, actor, result.change.id)).undone, false);
  assert.equal(files(folder)[0], smaller);
  assert.equal(readFileSync(folder + "/changes.json", "utf8"), log);
  const rename = await store.updateDecision(project, actor, "d1", { title: "Keep one table" });
  assert.equal((await store.undoChange(project, actor, rename.change.id)).undone, true);
  assert.equal(files(folder)[0], smaller);
  await store.removeEntry(project, actor, "decision", "d2");
  assert(bytes(files(folder)[0]) < bytes(smaller));
}

// A one-byte cut can fit only if both automatic note dates stay blank.
{
  const project = fixture("undated-note", 2);
  const entry = project.memories[0];
  entry.created = entry.updated = "";
  entry.body = "abc";
  project.memories[1].body = "x".repeat(65536);
  const folder = writeSample(project);
  const original = files(folder);
  const edit = { updates: entry.id, body: "ab" };
  await assert.rejects(store.saveMemory(project, actor, { ...edit, date }), /storage limit/);
  assert.deepEqual(files(folder), original);
  const saved = await store.saveMemory(project, actor, edit);
  assert.equal(saved.memory.updated, "");
  assert.equal(saved.memory.created, "");
  assert.equal(bytes(files(folder).join("")), bytes(original.join("")) - 1);
  assert.equal((await store.saveMemory(project, actor, edit)).change, null);
}

// Even 501 tiny notes can fit in 64 KB, but the loader stops at 500 files.
const tiny = fixture("tiny", 500);
assert(serialized(tiny) < 65536);
writeSample(tiny);
const add = (title: string) => store.saveMemory(tiny, actor, { title, description: "x", type: "context" });
await assert.rejects(add("Last"), /500 notes/);
assert.equal((await store.loadDoc(tiny)).memories.length, 500);
const removed = await store.removeEntry(tiny, actor, "memory", "n-10");
await add("Another");
assert.equal((await store.undoChange(tiny, actor, removed.change.id)).undone, false);
assert.equal((await store.loadDoc(tiny)).memories.length, 500);

// A large hand edit should need only a bounded number of passes over the rows.
const big = fixture("large", 500);
big.memories.forEach((m) => { m.title = "🪴".repeat(24); m.description = "é".repeat(32); });
big.decisions = Array.from({ length: 2000 }, (_, i) => ({ ...big.decisions[0], id: `d${i + 1}` }));
big.nextDecision = 2001;
assert(serialized(big) < 256 * 1024);
const large = sessionPrompt(big, { status: "none" }, "careful", now);
const text = large.parts.join("\n\n");
assert(text.isWellFormed() && bytes(text) <= 12288 && text.includes("Save policy: careful."));
assert.equal(large.entries.length + large.leftOut.length, 2500);
assert(large.leftOut.some((entry: any) => entry.kind === "memory"));
assert(large.entries.some((entry: any) => entry.id === "d2000"));
assert.equal(large.entries.reduce((n: number, entry: any) => n + entry.bytes, large.fixedBytes), bytes(text));
console.log("Prompt and storage boundaries passed.");
