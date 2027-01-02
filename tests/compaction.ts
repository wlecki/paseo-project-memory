import assert from "node:assert/strict";
import { checkDataRoot, root } from "./env";
const store = await import(root + "/server/store.ts");
checkDataRoot(store.DATA_ROOT);
const format = await import(root + "/server/format.ts");
const prompt = await import(root + "/server/prompt.ts");
const tools = await import(root + "/server/tools.ts");
const { writeSample } = await import("./preview-env");

const now = new Date();
const today = format.today(now);
const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const serialized = (doc: any) => doc.memories.reduce((total: number, entry: any) =>
  total + bytes(format.renderMemory(entry)), bytes(format.renderDecisions(doc)));
const project = { key: "test:workshop", name: "Workshop" };
const fixture = {
  ...project,
  memories: Array.from({ length: 22 }, (_, i) => {
    const id = ["copper", "silver", "bronze", "indigo"][i] ?? `fixture-${i}`;
    const status = i < 4;
    return {
      id, title: `${id} checks`, type: status ? "status" : i % 4 ? "context" : "gotcha",
      description: `Verify ${id} ` + "before the next release. ".repeat(7).trim(),
      body: status ? "é🪴".repeat(325) + ` final-${id} [[d2]]` : "x".repeat(1158),
      updated: format.addDays(today, status ? -i : -5), created: format.addDays(today, -5), by: "user",
    };
  }),
  decisions: Array.from({ length: 7 }, (_, i) => ({
    id: `d${i + 1}`, title: `Choice ${i + 1} for new builds`, date: today, why: "Keep builds reproducible. ".repeat(3).trim() + "Use tags.",
    details: i === 1 ? "Read [[bronze]] first." : null, by: "user", supersedes: [], supersededBy: null,
  })),
  nextDecision: 8,
};
writeSample(fixture);
const workspaceId = "ws_copper";
const paseo: any = {
  projects: { list: async () => ({ projects: [{ projectId: "workshop", projectKey: project.key }] }) },
  workspaces: { ref: (id: string) => ({ refresh: async () => ({
    id, projectId: "workshop", projectDisplayName: project.name, projectRootPath: "/sample",
    workspaceDirectory: "/sample/" + id.slice(3), workspaceKind: "local_checkout",
  }) }) },
  agents: { ref: () => ({ timeline: { append: async () => {} } }), list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
};
const context = { paseo, agent: { id: "agent", workspaceId, provider: "test", title: null } };
const save = (input: any) => tools.saveMemoryTool.execute(input, context);
const read = async (input: any) => (await tools.readMemoryTool.execute(input, context)).text;
const before = await store.loadDoc(project);
const initial = prompt.buildBlock(before, "careful", now);
console.log("Initial bytes", serialized(before), bytes(initial.text));
const extra = {
  kind: "memory", title: "Shipping checklist " + "次".repeat(55), type: "context",
  description: "開".repeat(200), body: "Recovered from storage.",
};
const saved = await save(extra);
assert(!saved.isError, saved.text);
const after = await store.loadDoc(project);
assert.equal(after.memories.length, 23);
console.log("After save", serialized(after), saved.text.split("\n")[0]);
assert.equal(serialized(before), 36859);
assert.equal(bytes(initial.text), 11671);
assert.equal(before.decisions.length, 7);
assert.equal(after.decisions.length, 7);
assert.deepEqual(after.memories.filter((m: any) => m.id !== "shipping-checklist"), before.memories);
assert.deepEqual(after.decisions, before.decisions);
assert.equal(serialized(after), 37767);
assert((await read({ id: "shipping-checklist" })).includes(extra.body));
assert((await read({ query: "Recovered storage" })).includes("[shipping-checklist]"));
const bronze = await read({ id: "bronze" });
assert(bronze.includes(fixture.memories[2].body) && bronze.includes("Linked from:") && bronze.includes("Links:"));
assert((await read({ query: "final-bronze" })).includes("[bronze]"));

const handlers = await import(root + "/server/handlers.ts");
const { registerSessionHook } = await import(root + "/server/hook.ts");
const refresh = await import(root + "/server/refresh.ts");
const { settingsFor } = await import("./preview-env");
const { previewQueryKey, groupQueryKey } = await import(root + "/client/query.ts");
const { forgetWorkspace } = await import(root + "/server/project.ts");
const panel = { workspaceId, projectKey: project.key };
const workspaces: Record<string, any> = {
  ws_parent: { workspaceDirectory: "/sample" },
  ws_missing: { workspaceDirectory: undefined },
  ws_ambiguous: { workspaceDirectory: "/sample/in" },
  ws_partial: { workspaceDirectory: "/sample/indig" },
  ws_tree: { workspaceKind: "worktree", workspaceDirectory: "/tmp/indigo" },
  ws_checkout: { workspaceKind: "worktree", workspaceDirectory: "/trees/branch",
    project: { checkout: { mainRepoRoot: "/sample/indigo", worktreeRoot: "/trees/branch" } } },
  ws_normalized: { workspaceKind: "worktree", workspaceDirectory: "/trees/branch/",
    project: { checkout: { mainRepoRoot: "/sample/indigo", worktreeRoot: "/trees/./branch" } } },
  ws_mismatch: { workspaceKind: "worktree", workspaceDirectory: "/trees/branch",
    project: { checkout: { mainRepoRoot: "/sample/indigo", worktreeRoot: "/trees/other" } } },
  ws_directory: { workspaceKind: "directory", workspaceDirectory: "/sample/indigo" },
  ws_relative: { workspaceDirectory: "relative/indigo" },
  ws_other: { workspaceDirectory: "/another/indigo", projectId: "other" },
};
const originalRef = paseo.workspaces.ref;
paseo.workspaces.ref = (id: string) => ({ refresh: async () => ({ ...await originalRef(id).refresh(), ...workspaces[id] }) });
const other = { key: "test:another", name: project.name };
let key = project.key;
paseo.projects.list = async () => ({ projects: [
  { projectId: "workshop", projectKey: key }, { projectId: "other", projectKey: other.key },
] });
writeSample({ ...fixture, key: other.key, memories: [{ ...fixture.memories[3], body: "Other project only." }], decisions: [] });

const expanded = (block: any) => block.entries.filter((e: any) => ["status-short", "status-cut", "status-full"].includes(e.reason)).map((e: any) => e.id);
const reason = (block: any, id: string) => block.entries.find((e: any) => e.id === id)?.reason;
assert.deepEqual(expanded(initial), ["copper", "silver", "bronze"]);
for (const policy of ["careful", "liberal"]) {
  const settings = settingsFor(policy);
  const preview = handlers.makePreviewHandler(settings);
  let hook: any;
  const stop = registerSessionHook({ addHook: (_: string, handler: any) => { hook = handler; return () => {}; } }, settings);
  const check = async (id: string, projectKey = project.key) => {
    const input = { workspaceId: id, projectKey };
    const request = { ...input, agentId: id, purpose: "interactive", provider: "pi", tools: [], cwd: "/sample", reason: "create" };
    const opened = await hook({ request }, { paseo });
    const got = await preview(input, { paseo });
    const snapshot = await handlers.handleGet(input, { paseo }, settings);
    assert.deepEqual(got.prompt, opened.appendSystemPrompt);
    assert.deepEqual(got.budget, snapshot.budget);
    const text = got.prompt.join("\n\n");
    assert.equal(bytes(text), got.entries.reduce((n: number, entry: any) => n + entry.bytes, got.fixedBytes));
    assert.equal(bytes(text), got.budget.usedBytes);
    assert.equal(got.projectKey, projectKey);
    assert(bytes(text) <= 12288 && text.isWellFormed() && !text.includes("/sample"));
    assert(text.includes(`Save policy: ${policy}.`));
    return got;
  };
  const copper = await check(workspaceId);
  assert.deepEqual(expanded(copper), ["copper", "silver", "bronze"]);
  assert.equal(reason(copper, "bronze"), "status-short");
  assert.equal(copper.budget.shortened, 3);
  assert.equal(copper.budget.omitted, 0);
  assert(!copper.prompt[0].includes("final-bronze"));
  if (policy === "careful") {
    assert(saved.text.includes(`Prompt (careful) ${copper.budget.usedBytes}/12288 bytes. Stored ${serialized(after)}/65536 bytes.`));
  }
  const indigo = await check("ws_indigo");
  assert.deepEqual(expanded(indigo), ["indigo", "copper", "silver"]);
  assert.equal(reason(indigo, "silver"), "status-short");
  assert.equal(indigo.toolsText, copper.toolsText);
  assert.equal(indigo.prompt[0].split("## Decisions")[1], copper.prompt[0].split("## Decisions")[1]);
  assert.deepEqual((await check("ws_checkout")).prompt, indigo.prompt);
  assert.deepEqual((await check("ws_normalized")).prompt, indigo.prompt);
  assert.equal(refresh.sessionHash("ws_indigo"), refresh.sessionHash(workspaceId));
  assert.equal(refresh.sessionHash("ws_indigo"), prompt.contentHash(after));
  for (const id of ["ws_unmatched", "ws_missing", "ws_parent", "ws_ambiguous", "ws_partial", "ws_tree",
    "ws_mismatch", "ws_directory", "ws_relative"]) {
    assert.deepEqual((await check(id)).prompt, copper.prompt);
  }
  const unrelated = await check("ws_other", other.key);
  assert(unrelated.prompt[0].includes("Other project only.") && !unrelated.toolsText.includes("shipping-checklist"));
  assert(!indigo.prompt[0].includes("Other project only."));
  stop();
}

// The hint can come from the title or description too, but never from a body or a partial word.
for (const field of ["title", "description", "body"]) {
  const doc = structuredClone(after);
  doc.memories.find((e: any) => e.id === "indigo")[field] = "Check Night Market integration";
  const block = prompt.buildBlock(doc, "careful", now, "night-market");
  assert.equal(expanded(block)[0], field === "body" ? "copper" : "indigo");
}
const pressure = structuredClone(after);
for (let i = 0; i < 10; i++) {
  pressure.memories.push({ ...fixture.memories[4], id: `pressure-${i}`, description: "開".repeat(200), body: "" });
  const result = prompt.buildBlock(pressure, "careful", now, "indigo");
  assert.deepEqual(result, prompt.buildBlock(pressure, "careful", now, "indigo"));
  if (i === 5) {
    assert.equal(reason(result, "silver"), "status-collapsed");
    assert.equal(expanded(result)[0], "indigo");
    assert(result.text.includes("- [silver] silver checks: Verify silver") && result.text.includes("(+ details)"));
  }
  assert(!expanded(result).includes("bronze"), "collapsing a status cannot promote a fourth");
}
const collapsed = prompt.buildBlock(pressure, "careful", now, "indigo");
assert.equal(expanded(collapsed).length, 0);
assert.equal(collapsed.entries.filter((e: any) => e.reason === "status-collapsed").length, 3);
assert.equal(collapsed.entries.filter((e: any) => e.kind === "decision").length, 7);

// A full prompt still allows tool changes, panel changes, edits folded into a row and undo.
const latest = async () => (await store.readRecent(project))[0].id;
const undo = async (changeId: string) => assert.equal((await handlers.handleUndo({ ...panel, changeId }, { paseo })).undone, true);
const updated = await save({ kind: "memory", updates: "shipping-checklist", body: "Tool correction." });
assert(!updated.isError);
assert((await read({ id: "shipping-checklist" })).includes("Tool correction."));
await undo(await latest());
assert((await read({ id: "shipping-checklist" })).includes(extra.body));
const edit = { ...panel, id: "shipping-checklist", ...extra, body: "Panel correction." };
await handlers.handleUpdateMemory(edit, { paseo });
assert((await read({ id: edit.id })).includes(edit.body));
await undo(await latest());
const choice = await save({ kind: "decision", title: "Keep release archives", why: "x".repeat(220), details: "Files stay local.", supersedes: ["d1"] });
assert(!choice.isError && choice.text.includes("d8"));
assert(!(await read({})).includes("[d1]") && (await read({ include_superseded: true })).includes("[d1]"));
const changeId = await latest();
const decision = { ...panel, id: "d8", title: "Archive releases", why: "y".repeat(240), details: "Local archives." };
await handlers.handleUpdateDecision({ ...decision, fromChangeId: changeId }, { paseo });
assert.equal(await latest(), changeId);
assert((await read({ id: "d8" })).includes(decision.details));
await handlers.handleUpdateDecision({ ...decision, details: "Edited details." }, { paseo });
await undo(await latest());
assert(!(await save({ kind: "decision", updates: "d8", why: "Keep a copy." })).isError);
await undo(await latest());
await undo(changeId);
assert((await read({})).includes("[d1]") && !(await read({})).includes("[d8]"));

const previous = await store.loadDoc(project);
assert((await save({ kind: "memory", updates: "copper", body: "password=sample123456" })).isError);
assert((await save({ kind: "decision", title: fixture.decisions[0].title })).isError);
assert((await tools.saveMemoryTool.execute(extra, { ...context, agent: { ...context.agent, parentAgentId: "parent" } })).isError);
await assert.rejects(handlers.handleUpdateMemory({ ...edit, body: "password=sample123456" }, { paseo }), /password|secret/i);
assert.deepEqual(await store.loadDoc(project), previous);

// Simulate a key change during a preview, after loading notes but before listing sessions finishes.
const preview = handlers.makePreviewHandler(settingsFor("careful"));
const list = paseo.agents.list;
paseo.agents.list = async () => {
  key = other.key;
  await handlers.handleGet({ workspaceId }, { paseo });
  return list();
};
await assert.rejects(preview(panel, { paseo }), /another project/);
paseo.agents.list = list;
await assert.rejects(preview(panel, { paseo }), /another project/);
const switched = await preview({ workspaceId, projectKey: other.key }, { paseo });
assert(!switched.toolsText.includes("shipping-checklist") && switched.prompt[0].includes("Other project only."));
assert.notDeepEqual(previewQueryKey(workspaceId, project.key), previewQueryKey(workspaceId, other.key));
assert.notDeepEqual(groupQueryKey(workspaceId, project.key), groupQueryKey(workspaceId, other.key));
key = project.key;

// More short notes than even a compact index can list. Keep the matching warning and the
// newest decisions, and exercise both directions of links between omitted entries.
const crowded = {
  key: "test:crowded", name: "Workshop",
  memories: Array.from({ length: 270 }, (_, i) => ({
    ...fixture.memories[4], id: `catalog-migration-${i}`, type: i === 1 ? "gotcha" : "context",
    updated: format.addDays(today, i < 2 ? -120 : -5),
    title: i === 1 ? "Indigo warning" : `Catalogue ${i}`, description: "Use the new endpoint.",
    body: i === 0 ? "Unique saffron detail. See [[d1]]." : "Example.",
  })),
  decisions: Array.from({ length: 36 }, (_, i) => ({
    ...fixture.decisions[0], id: `d${i + 1}`, title: `Choice ${i + 1}`,
    details: i ? null : "Unique ochre detail. See [[catalog-migration-0]].",
  })),
  nextDecision: 37,
};
assert(serialized(crowded) < 65536);
writeSample(crowded);
key = crowded.key;
const dense = await preview({ workspaceId: "ws_indigo", projectKey: key }, { paseo });
const missing = dense.leftOut.filter((e: any) => e.kind === "memory");
assert(missing.some((e: any) => e.id === "catalog-migration-0"));
assert(dense.leftOut.some((e: any) => e.id === "d1"));
assert(dense.prompt[0].includes(`${missing.length} more not shown`));
assert(dense.prompt[0].includes("[catalog-migration-1] Indigo warning (+ details) (not confirmed since"));
assert(dense.prompt[0].includes("[d36]") && dense.prompt[0].includes("project_memory_read"));
assert.equal(dense.budget.omitted, dense.leftOut.length);
assert.equal(dense.entries.length + dense.leftOut.length, 306);
assert.equal(bytes(dense.prompt[0]), dense.budget.usedBytes);
assert(dense.budget.usedBytes <= 12288);
const index = await read({});
for (const { id } of dense.leftOut) {
  assert(!dense.prompt[0].includes(`[${id}]`));
  assert(index.includes(`[${id}]`));
}
for (const [id, query, link] of [["d1", "ochre", "catalog-migration-0"], ["catalog-migration-0", "saffron", "d1"]]) {
  const full = await read({ id });
  assert(full.includes(query) && full.includes(`Links:\n- [${link}]`) && full.includes(`Linked from:\n- [${link}]`));
  assert((await read({ query })).includes(`[${id}]`));
}
key = project.key;

// Invalidate the mapping right after the write. A missing measurement must not turn it into a refusal.
paseo.agents.ref = () => ({ timeline: { append: async () => { forgetWorkspace(workspaceId); } } });
const committed = await save({ kind: "memory", updates: edit.id, body: "Saved before archive." });
assert(!committed.isError && committed.text.includes("sizes unavailable"));
assert((await read({ id: edit.id })).includes("Saved before archive."));
console.log("Compaction, workspace ranking, tools, panel and undo passed.");
process.exit();
