// The group parts together, through the registered RPCs, the session hook and the read tool: the
// reviewed text is what agents get, and the panel's counts match what the hook does.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, root } from "./env";

const store = await import(root + "/server/store.ts");
const format = await import(root + "/server/format.ts");
const usage = await import(root + "/server/usage.ts");
const contribute = (await import(root + "/index.server.ts")).default;
const rpcs = await import(root + "/shared/groups.ts");
const { previewRpc } = await import(root + "/shared/memory.ts");
checkDataRoot(store.DATA_ROOT);

const handlers = new Map<string, any>();
const hooks = new Map<string, any>();
let savePolicy = "careful";
contribute({
  handle: (contract: any, handler: any) => void handlers.set(contract.name, handler),
  registerSettings: () => ({ read: async () => ({ status: "ready", values: { savePolicy } }), subscribe: () => () => {} }),
  addHook: (name: string, hook: any) => { hooks.set(name, hook); return () => {}; },
} as any);
const list = ["shop", "blog", "docs"].map((name) => (
  { projectId: `p_${name}`, projectKey: `remote:example.com/example/${name}`, projectDisplayName: name, projectRootPath: `/work/${name}` }
));
const paseo: any = {
  agents: { ref: () => ({ timeline: { append: async () => {} } }), list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
  projects: { list: async () => ({ projects: list }) },
  workspaces: { ref: (id: string) => ({ refresh: async () => list.find((item) => `ws_${item.projectId.slice(2)}` === id) ?? null }) },
};
const call = async (contract: any, input: any): Promise<any> =>
  contract.output.parse(await handlers.get(contract.name)(contract.input.parse(input), { paseo }));
const open = (project: string) =>
  hooks.get("agent.open.before")({
    request: { agentId: `a-${project}`, workspaceId: `ws_${project}`, provider: "claude", cwd: `/work/${project}`, reason: "create", purpose: "interactive", background: false, tools: [], env: {} },
  }, { paseo });
const read = async (project: string, input: any): Promise<string> => {
  const { tools } = await open(project);
  const tool = tools.find((item: any) => item.name === "project_memory_read");
  return (await tool.execute(tool.input.parse(input), { agent: { id: "a", workspaceId: `ws_${project}`, provider: "claude", title: null }, paseo })).text;
};
const quiet = async <T>(task: () => Promise<T>): Promise<T> => {
  const report = console.error;
  console.error = () => {};
  try { return await task(); } finally { console.error = report; }
};

const at = { workspaceId: "ws_shop", groupId: "example-sites" };
const group = () => call(rpcs.getWorkspaceGroupRpc, { workspaceId: "ws_shop" });
const card = async () => (await call(rpcs.listGroupsRpc, {})).groups[0];
const ref = { groupId: "example-sites", name: `Example "sites" & co` };
assert.equal((await call(rpcs.createGroupRpc, { id: ref.groupId, name: ref.name, about: "", projectIds: ["p_shop", "p_blog"] })).status, "saved");

// The text and the line from the review are what agents get, apart from the id.
{
  const note = { kind: "memory", title: "Feed", description: "Plain", type: "gotcha", body: "", applies: null };
  const decision = { kind: "decision", title: "Fonts", why: null, details: null, applies: null };
  const drafts: any[] = [
    {
      ...note, title: `"Zażółć" 🙂: 'feed' [d3] \\n`, description: `'Times' are "UTC" (+ details) → <b>&amp;</b> # not a comment`,
      body: "---\ntitle: Not the title\n---\n\n  indented `code`\t\n\n\n\n## [d9] Heading\n[[bin]]\n- why: text\n", applies: `"new" theme: sites, 'old' ones\\`,
    },
    {
      ...decision, title: `[d7] "Keep" \\[images] – 日本`, why: `- date: 2020-01-01 "why" <!-- ids: d=99 -->`,
      details: "- why: not the reason\n- applies: nowhere\n## [d9] Not a decision\n\\## [d8] Escaped\n### Plain\n---\nlast  ", applies: "sites: 'a' & \"b\"",
    },
    { ...note, title: "'quoted'", description: `"`, applies: "---" },
    { ...decision, title: "## Title", why: "'", details: "<!-- ids: d=5 -->" },
    { ...note, title: "t".repeat(80), description: "d".repeat(200), applies: "a".repeat(100) },
    { ...decision, title: "T".repeat(200), why: "w".repeat(200) },
  ];
  const agentsGet = async (id: string, checked: any, label: string) => {
    const own = `example-sites/${id}`;
    assert.equal(checked.status, "ready", label);
    for (const project of ["shop", "blog"]) {
      assert.equal(await read(project, { id: own }), checked.text.replace("[example-sites/new]", `[${own}]`), `${label}: text`);
      const lines = (await open(project)).appendSystemPrompt[1].split("\n");
      assert.deepEqual(lines.filter((line: string) => line.startsWith(`- [${own}]`)), [checked.line.replace("[example-sites/new]", `[${own}]`)], `${label}: line`);
    }
  };
  const version = async (id: string) => {
    const { memories, decisions } = (await group()).notes;
    const entry = [...memories, ...decisions].find((item: any) => item.id === id);
    return rpcs.entryVersion({ kind: memories.includes(entry) ? "memory" : "decision", entry });
  };
  const save = async (checked: any, id?: string) =>
    call(rpcs.saveGroupEntryRpc, { ...at, id, draft: checked.draft, fingerprint: checked.audience.fingerprint, version: id && (await version(id)) });
  for (const draft of drafts) {
    const checked = await call(rpcs.checkGroupEntryRpc, { ...at, draft });
    const { item } = await save(checked);
    await agentsGet(item.entry.id, checked, `new ${draft.title}`);
    // The same for an edit: every text goes over an entry of its kind that had other ones.
    const { item: other } = await save({ ...checked, draft: { ...draft, title: "Before", applies: "before", ...(draft.kind === "memory" ? { body: "before" } : { details: "before" }) } });
    const edited = await call(rpcs.checkGroupEntryRpc, { ...at, id: other.entry.id, draft, version: await version(other.entry.id) });
    await save(edited, other.entry.id);
    await agentsGet(other.entry.id, edited, `edited ${draft.title}`);
    for (const { entry } of [item, other]) {
      assert.equal((await call(rpcs.deleteGroupEntryRpc, { ...at, id: entry.id, fingerprint: checked.audience.fingerprint, version: await version(entry.id) })).status, "deleted");
    }
  }
}

// `fit` is what a new session's prompt lists, whatever the project's own memory leaves.
{
  const own = { key: list[0].projectKey, name: "shop" };
  const folder = store.projectFolder(own);
  const today = format.today();
  for (let n = 0; n < 14; n += 1) {
    await store.addGroupEntry(ref, { kind: "memory", title: `Note ${n}`, description: "d".repeat(140), type: "context", body: "", applies: null });
  }
  const writeNotes = (count: number) => {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(`${folder}/memories`, { recursive: true });
    for (let n = 0; n < count; n += 1) {
      writeFileSync(`${folder}/memories/note-${n}.md`, format.renderMemory({ id: `note-${n}`, type: "context", title: `Own ${n}`, description: "x".repeat(150), body: "", updated: today, created: today, by: null }));
    }
  };
  const listed = async () => ((await open("shop")).appendSystemPrompt[1] ?? "").split("\n").filter((line: string) => line.startsWith("- [example-sites/")).length;
  const shown = new Map<string, number>();
  for (const count of [0, 52, 55, 80]) {
    writeNotes(count);
    for (const policy of ["careful", "liberal"]) {
      savePolicy = policy;
      const { notes: { fit }, budget } = await group();
      const injected = (await open("shop")).appendSystemPrompt.join("\n\n");
      assert.equal(budget.usedBytes, Buffer.byteLength(injected));
      assert.equal(budget.storedBytes, store.contentBytes(await store.loadDoc(own)));
      assert.equal(budget.omitted, 14 - fit.shown);
      if (count === 80) {
        assert.match(injected, /14 shared (?:group )?notes,? not shown.*project_memory_read/);
      }
      assert.deepEqual(fit, { shown: await listed(), total: 14 }, `${count} own notes, ${policy}`);
      shown.set(`${count} ${policy}`, fit.shown);
    }
  }
  const some = shown.get("55 careful")!;
  assert(shown.get("0 careful") === 14 && some > 0 && some < 14 && shown.get("80 careful") === 0, `all, some, none: ${JSON.stringify([...shown])}`);
  assert.notEqual(shown.get("52 careful"), shown.get("52 liberal"), "the policy's own length counts");

  // Compare a real save reply with the next session, with and without room for shared notes.
  const agent = { id: "agent", workspaceId: "ws_shop", provider: "claude", title: null };
  for (const count of [52, 80]) {
    for (const policy of ["careful", "liberal"]) {
      writeNotes(count);
      savePolicy = policy;
      const save = (await open("shop")).tools.find((item: any) => item.name === "project_memory_save");
      const saved = await save.execute({ kind: "memory", title: "Check totals", type: "context", description: "Include shared notes" }, { agent, paseo });
      assert(!saved.isError, saved.text);
      const prompt = (await open("shop")).appendSystemPrompt;
      const preview = await call(previewRpc, { workspaceId: agent.workspaceId, projectKey: own.key });
      assert.deepEqual(preview.prompt, prompt);
      assert.deepEqual(preview.budget, (await group()).budget);
      const bytes = Buffer.byteLength(prompt.join("\n\n"));
      assert.equal(preview.budget.usedBytes, bytes);
      assert(saved.text.includes(`Prompt (${policy}) ${bytes}/12288 bytes. Stored ${preview.budget.storedBytes}/65536 bytes.`), saved.text);
    }
  }
  savePolicy = "careful";

  // Too big to load: the hook adds one line instead, which leaves the group its full size.
  writeNotes(80);
  assert.equal((await group()).notes.fit.shown, 0);
  writeFileSync(`${folder}/decisions.md`, "x".repeat(300 * 1024));
  assert.match((await open("shop")).appendSystemPrompt[0], /^Project memory couldn't load/);
  assert.deepEqual((await group()).notes.fit, { shown: 14, total: 14 });
  assert.equal(await listed(), 14);
  // Any other error: the hook adds nothing, so there is nothing to say about space. The notes still show.
  rmSync(`${folder}/decisions.md`);
  mkdirSync(`${folder}/decisions.md`);
  assert.equal(await quiet(() => open("shop")), undefined);
  const { notes } = await quiet(group);
  assert.deepEqual([notes.status, notes.memories.length, notes.fit], ["ready", 14, undefined]);
  rmSync(folder, { recursive: true });
}

// Usage totals on the card: from the hook and the read tool, also before they are written.
{
  const file = path.join(store.groupFolder(ref.groupId), "usage.json");
  await usage.flushUsage();
  rmSync(file, { force: true });
  assert.equal((await card()).usage, undefined, "nothing counted yet");
  const [{ id }] = (await group()).notes.memories;
  await open("shop");
  await open("docs");
  const expected = { since: format.today(), newChats: 1, opened: 0, found: 0 };
  assert.deepEqual((await card()).usage, expected);
  await read("blog", { id: `example-sites/${id}` });
  await read("blog", { query: id });
  Object.assign(expected, { newChats: 3, opened: 1, found: 1 });
  assert.deepEqual((await card()).usage, expected);
  await usage.flushUsage();
  assert.deepEqual((await card()).usage, expected);
  const good = readFileSync(file, "utf8");
  const breaks: Array<() => void> = [
    () => writeFileSync(file, "{broken"),
    () => writeFileSync(file, JSON.stringify({ version: 2 })),
    () => { rmSync(file); mkdirSync(file); },
  ];
  for (const breakIt of breaks) {
    breakIt();
    const broken = await quiet(card);
    assert.deepEqual([broken.usage, broken.entryCount, broken.loadError], [undefined, 14, null]);
  }
  rmSync(file, { recursive: true });
  writeFileSync(file, good);
  assert.deepEqual((await card()).usage, expected);
}

console.log("Joined group tests passed.");
process.exit();
