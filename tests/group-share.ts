import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, root } from "./env";

const store = await import(root + "/server/store.ts");
const groups = await import(root + "/server/groups.ts");
const projectLookup = await import(root + "/server/project.ts");
const render = await import(root + "/server/group-render.ts");
const handlers = await import(root + "/server/handlers.ts");
const contribute = (await import(root + "/index.server.ts")).default;
const rpcs = await import(root + "/shared/groups.ts");
checkDataRoot(store.DATA_ROOT);

// Calls go through the registered handlers and both schemas, like in Paseo.
const registered = new Map<string, any>();
contribute({
  handle: (contract: any, handler: any) => void registered.set(contract.name, handler),
  registerSettings: () => ({ read: async () => ({ status: "ready", values: { savePolicy: "careful" } }), subscribe: () => () => {} }),
  addHook: () => () => {},
} as any)();
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const call = async (contract: any, input: any): Promise<any> => {
  const output = await registered.get(contract.name)(contract.input.parse(input), { paseo });
  const parsed = contract.output.parse(output);
  assert.deepEqual(plain(parsed), plain(output), `${contract.name} returns nothing outside its schema`);
  return parsed;
};

const entry = (projectId: string, projectKey: string, projectDisplayName = projectId, projectRootPath = `/work/${projectId}`) =>
  ({ projectId, projectKey, projectDisplayName, projectRootPath });
const shop = entry("p_shop", "remote:example.com/example/shop", "shop");
const blog = entry("p_blog", "host:srv_example:/work/blog", "blog");
const docs = entry("p_docs", "host:srv_example:/work/docs", "docs");
let list = [shop, blog, docs];
let listCalls = 0;
const paseo: any = {
  projects: { list: async () => { listCalls += 1; return { projects: list }; } },
  // Workspace ids are ws_<project>.
  workspaces: { ref: (id: string) => ({ refresh: async () => list.find((item) => `ws_${item.projectId.slice(2)}` === id) ?? null }) },
};

const groupsDir = path.join(store.DATA_ROOT, "groups");
const files = (dir = groupsDir): Record<string, string> =>
  !existsSync(dir) ? {} : Object.fromEntries(
    (readdirSync(dir, { recursive: true }) as string[])
      .filter((name) => statSync(path.join(dir, name)).isFile())
      .sort()
      .map((name) => [name, readFileSync(path.join(dir, name), "utf8")]),
  );
/** Files in groups/ that have the word, in the text or in the name. */
const filesWith = (word: string) => Object.entries(files()).filter(([name, text]) => `${name}\n${text}`.includes(word)).map(([name]) => name);
const quiet = async <T>(task: () => Promise<T>): Promise<T> => {
  const report = console.error;
  console.error = () => {};
  try { return await task(); } finally { console.error = report; }
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i += 1) await wait(30);
  return done();
};

const note = (title: string, extra = {}) =>
  ({ kind: "memory", title, description: `About ${title}`, type: "gotcha", body: "", applies: null, ...extra });
const decision = (title: string, extra = {}) => ({ kind: "decision", title, why: null, details: null, applies: null, ...extra });
const at = { workspaceId: "ws_shop", groupId: "example-sites" };
const group = async (workspaceId = "ws_shop") => call(rpcs.getWorkspaceGroupRpc, { workspaceId });
const fingerprint = async () => (await group()).audience.fingerprint;
/** The version a dialog opened right now would have. Nothing for an id that isn't there. */
const version = async (id?: string) => {
  const kind = id?.startsWith("d") ? "decision" : "memory";
  const item = id ? store.groupEntryIn(await store.loadDoc({ groupId: "example-sites", name: "" }), kind, id) : null;
  return item ? { version: rpcs.entryVersion(item) } : {};
};
const check = async (draft: any, extra: any = {}) =>
  call(rpcs.checkGroupEntryRpc, { ...at, draft, ...(await version(extra.id)), ...extra });
const save = async (draft: any, extra: any = {}) =>
  call(rpcs.saveGroupEntryRpc, { ...at, draft, fingerprint: extra.fingerprint ?? (await fingerprint()), ...(await version(extra.id)), ...extra });
const remove = async (id: string, extra: any = {}) =>
  call(rpcs.deleteGroupEntryRpc, { ...at, id, fingerprint: extra.fingerprint ?? (await fingerprint()), ...(await version(id)), ...extra });
const undo = async (changeId: string, extra: any = {}) =>
  call(rpcs.undoGroupChangeRpc, { ...at, changeId, fingerprint: extra.fingerprint ?? (await fingerprint()), ...extra });
const settings = () => call(rpcs.listGroupsRpc, {});
const card = async (id = "example-sites") => (await settings()).groups.find((item: any) => item.id === id);

// Without groups: no lookups, no files, also with an open panel.
{
  assert.deepEqual(await group(), { status: "none" });
  assert.equal(listCalls, 0);
  const stop = new AbortController();
  registered.get("memory.watch")({ workspaceId: "ws_shop" }, { push: async () => {}, signal: stop.signal, paseo });
  registered.get("groups.watch")({}, { push: async () => {}, signal: stop.signal, paseo });
  await wait(100);
  stop.abort();
  assert.deepEqual(await check(note("One")), { status: "left" });
  assert.deepEqual(await call(rpcs.saveGroupEntryRpc, { ...at, draft: note("One"), fingerprint: "x" }), { status: "left" });
  const empty = await settings();
  assert.deepEqual(empty.groups, []);
  assert.deepEqual(empty.projects.map((item: any) => [item.name, item.projectIds, item.groups]), [["blog", ["p_blog"], []], ["docs", ["p_docs"], []], ["shop", ["p_shop"], []]]);
  assert(!existsSync(groups.GROUPS_FILE) && !existsSync(groupsDir));
}

// Creating groups in the settings.
const fields = { id: "example-sites", name: "Example sites", about: "Small sites", projectIds: ["p_shop", "p_blog"] };
assert.deepEqual(await call(rpcs.createGroupRpc, fields), { status: "saved", id: "example-sites" });
assert.deepEqual(await call(rpcs.createGroupRpc, { ...fields, projectIds: [] }), { status: "refused", message: "This id is taken or was used before. Pick another one." });
assert.deepEqual(await call(rpcs.createGroupRpc, { ...fields, id: "other", projectIds: ["p_blog"] }), { status: "refused", message: "blog is already in Example sites. Remove it there first." });
assert.equal((await call(rpcs.createGroupRpc, { ...fields, id: "other", name: "", projectIds: [] })).status, "refused");
await call(rpcs.createGroupRpc, { id: "other-sites", name: "Other group", about: "", projectIds: ["p_docs"] });

// The panel of an empty group.
{
  const state = await group();
  assert.deepEqual(state.group, { id: "example-sites", name: "Example sites", about: "Small sites" });
  assert.deepEqual(state.audience.projects, [
    { key: blog.projectKey, name: "blog", rootPaths: ["/work/p_blog"] },
    { key: shop.projectKey, name: "shop", rootPaths: ["/work/p_shop"] },
  ]);
  assert.deepEqual(state.notes, { status: "ready", memories: [], decisions: [], recent: [], oldNotes: [], fit: { shown: 0, total: 0 } });
  assert(!existsSync(groupsDir));
}

// Sharing: markers in every field of the source entry stay out of the group.
const source = { key: shop.projectKey, name: "shop" };
const agent = { agentId: "agent-MARKER", agentTitle: "MARKER chat", by: 'claude agent "MARKER chat"' };
const original = await store.saveMemory(source, agent, {
  title: "MARKER feed times", description: "MARKER sends UTC times", type: "gotcha", body: "Ask MARKER. See [[marker-old-note]].", date: "2026-01-02",
});
await store.saveMemory(source, agent, { title: "MARKER feed times", description: "MARKER sends times in UTC", updates: original.memory.id });
const reviewed = await check(note(" Feed times\nare UTC ", {
  description: "The product feed sends times in UTC, so convert them before you show them",
  body: "Use the time zone from the site's settings, not the server's.  \n\n\n\nSee [[bin]] and [[ -f x ]].",
  applies: "sites that use the product feed",
  id: original.memory.id, by: "MARKER", created: "2026-01-02", sourceId: original.memory.id,
}));
const day = new Date();
const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
assert.equal(reviewed.status, "ready");
assert.equal(reviewed.similar, null);
assert.equal(reviewed.text, [
  "[example-sites/new] Feed times are UTC",
  `type: gotcha, updated: ${date}, created: ${date}`,
  "group: Example sites, applies to: sites that use the product feed",
  "description: The product feed sends times in UTC, so convert them before you show them",
  "",
  "Use the time zone from the site's settings, not the server's.",
  "",
  "See [[bin]] and [[ -f x ]].",
].join("\n"));
assert.equal(
  reviewed.line,
  "- [example-sites/new] Feed times are UTC: The product feed sends times in UTC, so convert them before you show them (applies to: sites that use the product feed) (+ details)",
);
assert.deepEqual(reviewed.audience, (await group()).audience);
assert(!existsSync(groupsDir), "the review writes nothing");
const shared = await save({ ...reviewed.draft, by: "MARKER" }, { fingerprint: reviewed.audience.fingerprint, sourceId: original.memory.id });
assert.equal(shared.status, "saved");
assert.deepEqual([shared.item.entry.id, shared.item.entry.by, shared.undoSaved, shared.notErased], ["m1", null, true, []]);
// The review showed exactly what is stored.
const ref = { groupId: "example-sites", name: "Example sites" };
const storedItem = { kind: "memory", entry: store.findMemory(await store.loadDoc(ref), "m1") };
assert.equal(render.groupEntryText(ref, storedItem), reviewed.text.replace("/new]", "/m1]"));
assert.equal(render.groupIndexLine(ref, storedItem, day), reviewed.line.replace("/new]", "/m1]"));
assert(Object.keys(files()).length >= 2);
for (const word of ["MARKER", "marker", "2026-01-02", "agent-", "ws_shop", "p_shop", shop.projectKey]) {
  assert.deepEqual(filesWith(word), [], `${word} isn't in the group`);
}

// A decision, and the lines for one.
{
  const draft = decision("Keep shared images in one folder", { why: "the build copies only that folder", details: "Also icons." });
  const result = await check(draft);
  assert.equal(result.text, `[example-sites/new] Keep shared images in one folder\nwhy: the build copies only that folder\n${date}\ngroup: Example sites\n\nAlso icons.`);
  assert.equal(result.line, `- [example-sites/new] ${date}: Keep shared images in one folder (why: the build copies only that folder) (+ details)`);
  assert.equal((await save(result.draft)).item.entry.id, "d1");
  const old = { ...storedItem.entry, updated: "2020-01-05" };
  assert(render.groupIndexLine(ref, { kind: "memory", entry: old }, day).endsWith("(+ details) (not confirmed since 2020-01)"));
}

// The review of an edit is exact too, with the dates an edit keeps.
{
  const noteFile = path.join(groupsDir, "example-sites/memories/m1.md");
  const decisions = path.join(groupsDir, "example-sites/decisions.md");
  writeFileSync(noteFile, readFileSync(noteFile, "utf8").replace(/created: .*/, "created: 2020-02-03"));
  writeFileSync(decisions, readFileSync(decisions, "utf8").replace(/- date: .*/, "- date: 2020-02-03"));
  for (const [id, draft] of [["m1", reviewed.draft], ["d1", decision("Keep shared images in one folder", { why: "the build copies only that folder", applies: "new theme" })]] as any[]) {
    const result = await check(draft, { id });
    assert(result.text.startsWith(`[example-sites/${id}] `) && result.text.includes("2020-02-03"));
    const { item } = await save(result.draft, { id });
    assert.equal(render.groupEntryText(ref, item), result.text);
    assert.equal(render.groupIndexLine(ref, item, day), result.line);
  }
}

// Similar entries: shown with their text, never for the entry itself, and the save still works.
{
  const result = await check(note("Feed times are UTC"));
  assert.deepEqual([result.similar.kind, result.similar.entry.id], ["memory", "m1"]);
  assert.equal((await check(decision("Feed times are UTC"))).similar.entry.id, "m1", "of either kind");
  assert.equal((await check(reviewed.draft, { id: "m1" })).similar, null);
}

// Refusals: check and save say the same, and nothing is written.
await store.saveDecision(source, agent, { title: "Own decision" });
{
  const before = files();
  const links = (found: string) => `Links to this project's notes don't work in the group: ${found}. Write what it says instead.`;
  const cases: Array<[any, string | RegExp]> = [
    [note("One", { body: "See [[d3]]." }), links("[[d3]]")],
    [note("One", { body: `See [[${original.memory.id}]], [[bin]] and [[d1]].` }), links(`[[${original.memory.id}]], [[d1]]`)],
    [note("One", { description: "Like [[example-sites/m1]]" }), links("[[example-sites/m1]]")],
    [note("One", { body: "[[no-such-group/d9]] [[m1]]" }), links("[[no-such-group/d9]], [[m1]]")],
    [decision("One", { details: "[[ d7 ]]" }), links("[[ d7 ]]")],
    [decision("[[d2]]", { why: "[[d4]]", applies: "[[d5]]" }), links("[[d2]], [[d4]], [[d5]]")],
    [note("One", { body: "password: hunter2hunter2" }), /seems to contain a password/],
    [decision("One", { applies: "token=abcdef123456" }), /seems to contain/],
    [note("", {}), /title is empty/],
    [note("One", { description: "x".repeat(201) }), /keep it to 200/],
    [note("One", { applies: "  " }), "Where it applies is empty."],
  ];
  for (const [draft, message] of cases) {
    for (const result of [await check(draft), await save(draft), await save(draft, { id: draft.kind === "memory" ? "m1" : "d1", erase: true })]) {
      assert.equal(result.status, "refused");
      if (typeof message === "string") assert.equal(result.message, message);
      else assert.match(result.message, message);
    }
  }
  assert.equal((await check(note("One"), { id: "d1" })).status, "refused");
  assert.equal((await save(note("One"), { id: "d1" })).status, "refused");
  const gone = { status: "entry-changed", current: null };
  for (const id of ["m9", "d9"]) {
    assert.deepEqual(await check(note("One"), { id }), gone);
    assert.deepEqual(await save(note("One"), { id }), gone);
    assert.deepEqual(await remove(id), gone);
  }
  assert.equal((await call(rpcs.groupStillTrueRpc, { ...at, id: "m9" })).status, "refused");
  assert.deepEqual(files(), before);
  await assert.rejects(check(note("One", { type: "status" })), "status isn't a group type");
}

// The list of projects changes while the dialog is open.
{
  const old = await fingerprint();
  const [change] = (await group()).notes.recent;
  list = [shop, blog, docs, entry("p_shop2", shop.projectKey, "shop", "/work/copy")];
  const before = files();
  for (const result of [
    await save(note("Late"), { fingerprint: old }),
    await save(note("Late"), { fingerprint: old, id: "m1", erase: true }),
    await remove("m1", { fingerprint: old, erase: true }),
    await undo(change.id, { fingerprint: old }),
  ]) {
    assert.equal(result.status, "audience-changed");
    assert.equal(result.audience.projects.length, 2, "a clone is the same project");
    assert.deepEqual(result.audience.projects[1].rootPaths, ["/work/p_shop", "/work/copy"]);
    assert.notEqual(result.audience.fingerprint, old);
    assert.deepEqual(result.audience, (await group()).audience);
  }
  assert.deepEqual(files(), before);
  assert.equal((await save(note("Later", { description: "Something else entirely" }))).item.entry.id, "m2");
  assert.equal((await settings()).projects.find((item: any) => item.name === "shop").projectIds.length, 2);
  list = [shop, blog, docs];
}

// Edit, Undo and Still true, next to project entries with the same ids.
{
  await store.saveMemory(source, agent, { title: "m1", description: "The project's own m1", type: "context" });
  const projectBefore = files(store.projectFolder(source));
  const renamed = await save(decision("Keep images together"), { id: "d1" });
  assert.deepEqual([renamed.item.entry.title, renamed.item.entry.why], ["Keep images together", null]);
  const [change] = (await group()).notes.recent;
  assert.deepEqual([change.action, change.entryId, change.agentId, change.agentTitle], ["update", "d1", null, null]);
  const undone = await undo(change.id);
  assert.deepEqual(undone, { status: "undone", message: "Undid updating decision d1.", undoSaved: true });
  assert.equal((await group()).notes.decisions[0].title, "Keep shared images in one folder");
  assert.deepEqual(await undo(change.id), { status: "refused", message: "Already undone." });

  const file = path.join(groupsDir, "example-sites/memories/m2.md");
  writeFileSync(file, readFileSync(file, "utf8").replace(/updated: .*/, "updated: 2020-01-05"));
  assert.deepEqual((await group()).notes.oldNotes, ["m2"]);
  const confirmed = await call(rpcs.groupStillTrueRpc, { ...at, id: "m2" });
  assert.deepEqual([confirmed.status, confirmed.entry.updated, confirmed.undoSaved], ["saved", date, true]);
  assert.deepEqual((await group()).notes.oldNotes, []);
  assert.equal((await remove("m2")).undoSaved, true);
  assert.equal((await undo((await group()).notes.recent[0].id)).status, "undone");
  assert.deepEqual(files(store.projectFolder(source)), projectBefore, "the project's d1 and m1 are untouched");
  const projectUndo = await store.undoChange(source, agent, change.id);
  assert.equal(projectUndo.undone, false, "a group change can't be undone through the project");
}

// Two windows have the same entry open. The one that saves last must not bring back the first text.
{
  const steps: Array<[any, any]> = [
    [note("Staging login", { description: "Who can log in", body: "SECRETNAME has port 1" }), note("Staging login", { description: "Who can log in", body: "Port 2" })],
    [decision("Use one login", { why: "SECRETNAME asked" }), decision("Use one login", { why: "simpler" })],
  ];
  for (const [draft, clean] of steps) {
    const { item } = await save(draft);
    const { id } = item.entry;
    const opened = await version(id);
    const late = { ...draft, applies: "one site" };
    const reviewed = await check(late, { id });
    assert.equal(reviewed.status, "ready");
    const other = await save(clean, { id, erase: true });
    assert.equal(other.status, "saved");
    const before = files();
    const changed = { status: "entry-changed", current: plain(other.item) };
    const base = { id, ...opened };
    for (const result of [await check(late, base), await save(reviewed.draft, base), await save(reviewed.draft, { ...base, erase: true }), await remove(id, opened), await remove(id, { ...opened, erase: true })]) {
      assert.deepEqual(plain(result), changed);
    }
    // A caller that says nothing about what it saw is refused too.
    for (const result of [await check(late, { id, version: undefined }), await save(late, { id, version: undefined }), await remove(id, { version: undefined })]) {
      assert.deepEqual(plain(result), changed);
    }
    assert.deepEqual(files(), before);
    assert.deepEqual(filesWith("SECRETNAME"), []);
    if (id.startsWith("m")) {
      // Still true only moves the date, so it doesn't get in the way of an edit.
      const same = await version(id);
      const file = path.join(groupsDir, `example-sites/memories/${id}.md`);
      writeFileSync(file, readFileSync(file, "utf8").replace(/updated: .*/, "updated: 2020-01-05"));
      await call(rpcs.groupStillTrueRpc, { ...at, id });
      assert.deepEqual(await version(id), same);
    }
    // Both start together: only the first one is written.
    const now = await version(id);
    const print = await fingerprint();
    const both = await Promise.all([save({ ...clean, applies: "first" }, { id, ...now, fingerprint: print }), save({ ...clean, applies: "second" }, { id, ...now, fingerprint: print })]);
    assert.deepEqual(both.map((result) => result.status).sort(), ["entry-changed", "saved"]);
    assert.equal((await remove(id, { erase: true })).status, "deleted");
    assert.deepEqual(await save(clean, { id, ...now }), { status: "entry-changed", current: null });
  }
}

// Erasing: the old words are in no file, whatever kind of copy they were in.
{
  const folder = path.join(groupsDir, "example-sites");
  const noteFile = path.join(folder, "memories/m4.md");
  await save(note("SECRETNAME feed", { body: "Call SECRETNAME", applies: "SECRETNAME sites" }));
  await save(note("SECRETNAME feed two", { body: "x" }), { id: "m4" });
  // A hand edit the parser drops, so the next write makes a .bak.
  writeFileSync(noteFile, readFileSync(noteFile, "utf8").replace("---\n", "---\nclient: SECRETNAME\n"));
  await save(note("Clean title"), { id: "m4" });
  assert(filesWith("SECRETNAME").length >= 2, "without erase the history keeps it");
  writeFileSync(path.join(folder, "changes.json.bad"), "SECRETNAME");
  writeFileSync(path.join(folder, "changes.json.1.ab.tmp"), "SECRETNAME");
  // Also when the edit itself changes nothing.
  const clean = await save(note("Clean title"), { id: "m4", erase: true });
  assert.deepEqual([clean.status, clean.undoSaved, clean.notErased], ["saved", undefined, []]);
  assert.deepEqual(filesWith("SECRETNAME"), []);
  assert(!(await group()).notes.recent.some((change: any) => change.entryId === "m4"));
  assert((await group()).notes.recent.length, "other history stays");

  for (const [draft, id] of [[note("SECRETNAME"), "m5"], [decision("SECRETNAME", { why: "SECRETNAME", details: "SECRETNAME" }), "d3"]] as any[]) {
    assert.equal((await save(draft)).item.entry.id, id);
    await save({ ...draft, title: "Other" }, { id });
    const deleted = await remove(id, { erase: true });
    assert.deepEqual([deleted.status, deleted.undoSaved, deleted.notErased], ["deleted", undefined, []]);
    assert.deepEqual(filesWith("SECRETNAME"), []);
  }
  await save(decision("SECRETNAME", { details: "SECRETNAME" }));
  const decisions = path.join(folder, "decisions.md");
  writeFileSync(decisions, `SECRETNAME\n${readFileSync(decisions, "utf8")}`);
  await save(decision("Fine"), { id: "d4", erase: true });
  assert.deepEqual(filesWith("SECRETNAME"), []);

  // A copy that can't be removed is reported with its path, and the edit stays.
  mkdirSync(`${noteFile}.bak`);
  const stuck = await quiet(() => save(note("Cleaner title"), { id: "m4", erase: true }));
  assert.deepEqual([stuck.status, stuck.item.entry.title, stuck.notErased], ["saved", "Cleaner title", [`${noteFile}.bak`]]);
  rmSync(`${noteFile}.bak`, { recursive: true });

  // The log can't be written: the change is kept and the user is told.
  if (process.getuid?.() !== 0) {
    await save(note("Read only"), { id: "m4" });
    chmodSync(folder, 0o555);
    const lost = await quiet(() => save(note("Read only two"), { id: "m4" }));
    const still = await quiet(() => call(rpcs.groupStillTrueRpc, { ...at, id: "m4" }));
    const unerased = await quiet(() => save(note("Read only three"), { id: "m4", erase: true }));
    const gone = await quiet(() => remove("m4"));
    chmodSync(folder, 0o755);
    assert.deepEqual([lost.status, lost.undoSaved], ["saved", false]);
    assert.equal(still.status, "saved");
    assert.deepEqual(unerased.notErased, [path.join(folder, "changes.json")]);
    assert.deepEqual([gone.status, gone.undoSaved], ["deleted", false]);
    assert(!existsSync(noteFile));
  }
}

// A project outside the group gets the same answers for real and made-up ids.
{
  const [change] = (await group()).notes.recent;
  const print = await fingerprint();
  const before = files();
  const attempts = (groupId: string, id: string, changeId: string) => {
    const to = { workspaceId: "ws_docs", groupId };
    return Promise.all([
      call(rpcs.checkGroupEntryRpc, { ...to, draft: note("Feed times are UTC") }),
      call(rpcs.checkGroupEntryRpc, { ...to, id, draft: note("Feed times are UTC") }),
      call(rpcs.saveGroupEntryRpc, { ...to, draft: note("New"), fingerprint: print }),
      call(rpcs.saveGroupEntryRpc, { ...to, id, draft: note("New"), fingerprint: print, erase: true }),
      call(rpcs.deleteGroupEntryRpc, { ...to, id, fingerprint: print, erase: true }),
      call(rpcs.groupStillTrueRpc, { ...to, id }),
      call(rpcs.undoGroupChangeRpc, { ...to, changeId, fingerprint: print }),
    ]);
  };
  const real = await attempts("example-sites", "m1", change.id);
  assert.deepEqual(real, await attempts("made-up", "m99", "chg_0000000000000000"));
  assert(real.every((result) => JSON.stringify(result) === '{"status":"left"}'));
  assert.deepEqual(files(), before);
  const own = JSON.stringify(await group("ws_docs"));
  assert(own.includes("other-sites") && !/example-sites|Feed|shop|blog/.test(own));
  // A change of the other group isn't in this one's log.
  const other = { workspaceId: "ws_docs", groupId: "other-sites" };
  const mine = await group("ws_docs");
  assert.equal((await call(rpcs.undoGroupChangeRpc, { ...other, changeId: change.id, fingerprint: mine.audience.fingerprint })).status, "refused");
}

// The settings list, and edits with a revision.
{
  const { groups: cards, projects } = await settings();
  assert.deepEqual(cards.map((item: any) => [item.id, item.entryCount, item.loadError, item.members.map((row: any) => `${row.name} ${row.status}`)]), [
    ["example-sites", (await group()).notes.memories.length + (await group()).notes.decisions.length, null, ["blog active", "shop active"]],
    ["other-sites", 0, null, ["docs active"]],
  ]);
  assert.deepEqual(projects.map((item: any) => [item.name, item.groups.map((found: any) => found.id)]), [["blog", ["example-sites"]], ["docs", ["other-sites"]], ["shop", ["example-sites"]]]);
  const { revision, name } = cards[0];
  const edit = { id: "example-sites", name, about: "New line", revision };
  assert.equal((await call(rpcs.editGroupRpc, { ...edit, projectIds: ["p_shop", "p_docs"] })).message, "docs is already in Other group. Remove it there first.");
  // The user leaves the group in the settings while a dialog is open in the project.
  const open = await check(note("Open dialog"));
  assert.deepEqual(await call(rpcs.editGroupRpc, { ...edit, projectIds: ["p_blog"] }), { status: "saved", id: "example-sites" });
  const before = files();
  assert.deepEqual(await save(open.draft, { fingerprint: open.audience.fingerprint }), { status: "left" });
  assert.deepEqual(await group(), { status: "none" });
  assert.deepEqual(files(), before);
  assert.deepEqual(await call(rpcs.editGroupRpc, { ...edit, projectIds: [] }), { status: "changed", message: "The groups changed in another window. Check them and save again." });
  assert.equal((await call(rpcs.editGroupRpc, { ...edit, id: "gone-sites", projectIds: [] })).status, "changed");
  await call(rpcs.editGroupRpc, { ...edit, revision: (await card()).revision, projectIds: ["p_blog", "p_shop"] });
  assert.equal((await group()).status, "member");
}

// The project leaves while a save already waits for the lock.
{
  const print = await fingerprint();
  const text = readFileSync(groups.GROUPS_FILE, "utf8");
  const before = files();
  let release = () => {};
  const held = store.withGroupsLock(() => new Promise<void>((resolve) => { release = resolve; }));
  const waiting = [save(note("Too late"), { fingerprint: print }), remove("m1", { fingerprint: print, erase: true })];
  await wait(50);
  const state = JSON.parse(text);
  state.groups[0].members = state.groups[0].members.filter((member: any) => member.projectId !== "p_shop");
  writeFileSync(groups.GROUPS_FILE, JSON.stringify(state));
  release();
  await held;
  assert.deepEqual(await Promise.all(waiting), [{ status: "left" }, { status: "left" }]);
  assert.deepEqual(files(), before);
  writeFileSync(groups.GROUPS_FILE, text);
}

// A newer project list comes in while a save waits for the lock. A clone of a member is new in
// it, and would see the note without having been in the list the user confirmed.
{
  const print = await fingerprint();
  const before = files();
  let release = () => {};
  const held = store.withGroupsLock(() => new Promise<void>((resolve) => { release = resolve; }));
  const waiting = save(note("For two projects"), { fingerprint: print });
  await wait(50);
  const clone = entry("p_clone", blog.projectKey, "blog copy");
  list = [shop, blog, docs, clone];
  await projectLookup.listProjects(paseo);
  release();
  await held;
  const result: any = await waiting;
  assert.equal(result.status, "audience-changed", "the user has to confirm the new list of projects");
  assert.deepEqual(result.audience.projects.find((row: any) => row.name === "blog").rootPaths, ["/work/p_blog", "/work/p_clone"]);
  assert.deepEqual(files(), before);

  // The same wait, and the project that acts has another key in the newer list.
  const held2 = store.withGroupsLock(() => new Promise<void>((resolve) => { release = resolve; }));
  const waiting2 = save(note("From the old key"), { fingerprint: (result.audience.fingerprint as string) });
  await wait(50);
  list = [{ ...shop, projectKey: "remote:example.com/example/elsewhere" }, blog, docs, clone];
  await projectLookup.listProjects(paseo);
  release();
  await held2;
  assert.deepEqual(await waiting2, { status: "left" });
  assert.deepEqual(files(), before);
  list = [shop, blog, docs];
  await projectLookup.listProjects(paseo);
}

// A new group and a new member get the keys of the newest list, also when that list came in while
// the change waited for the lock.
{
  const text = readFileSync(groups.GROUPS_FILE, "utf8");
  const one = entry("p_one", "host:srv_example:/work/one", "one");
  const two = entry("p_two", "host:srv_example:/work/two", "two");
  const storedKeys = (id: string) =>
    JSON.parse(readFileSync(groups.GROUPS_FILE, "utf8")).groups.find((item: any) => item.id === id).members.map((member: any) => member.projectKey);
  const whileLocked = async (change: () => Promise<any>, newer: any[]) => {
    let release = () => {};
    const held = store.withGroupsLock(() => new Promise<void>((resolve) => { release = resolve; }));
    const waiting = change();
    await wait(50);
    list = newer;
    await projectLookup.listProjects(paseo);
    release();
    await held;
    return waiting;
  };
  list = [shop, blog, docs, one, two];
  const movedOne = { ...one, projectKey: "host:srv_example:/work/one-moved" };
  const created = await whileLocked(
    () => call(rpcs.createGroupRpc, { id: "late-sites", name: "Late sites", about: "", projectIds: ["p_one"] }),
    [shop, blog, docs, movedOne, two],
  );
  assert.equal(created.status, "saved");
  assert.deepEqual(storedKeys("late-sites"), [movedOne.projectKey]);
  const movedTwo = { ...two, projectKey: "host:srv_example:/work/two-moved" };
  const revision = (await card("late-sites")).revision;
  const edited = await whileLocked(
    () => call(rpcs.editGroupRpc, { id: "late-sites", name: "Late sites", about: "", revision, projectIds: ["p_one", "p_two"] }),
    [shop, blog, docs, movedOne, movedTwo],
  );
  assert.equal(edited.status, "saved");
  assert.deepEqual(storedKeys("late-sites"), [movedOne.projectKey, movedTwo.projectKey]);
  writeFileSync(groups.GROUPS_FILE, text);
  list = [shop, blog, docs];
  await projectLookup.listProjects(paseo);
}

// The key changes, then a project goes missing and is connected to another one.
{
  list = [{ ...shop, projectKey: "remote:example.com/example/moved" }, blog, docs];
  assert.equal((await group()).status, "member");
  assert(readFileSync(groups.GROUPS_FILE, "utf8").includes("example/moved"), "the stored key is updated");
  const reborn = entry("p_new", "host:srv_example:/work/new", "new shop");
  list = [blog, docs, reborn];
  const before = await card();
  const gone = before.members.find((row: any) => row.status === "missing");
  assert.deepEqual([gone.name, gone.rootPaths, gone.projectIds], ["shop", [], ["p_shop"]]);
  assert.equal((await group("ws_blog")).audience.projects.length, 2, "it would see the notes if it came back");
  const connect = (extra = {}) =>
    call(rpcs.reconnectMemberRpc, { id: "example-sites", revision: before.revision, from: gone.projectIds, to: ["p_new"], ...extra });
  assert.equal((await connect({ from: ["p_blog"] })).status, "changed", "only a missing one");
  assert.equal((await connect({ to: ["p_docs"] })).status, "refused");
  assert.equal((await connect({ to: ["p_nope"] })).status, "refused");
  assert.equal((await connect({ id: "gone-sites" })).status, "changed");
  // The missing project comes back while the change waits for the lock. It isn't replaced then.
  {
    const text = readFileSync(groups.GROUPS_FILE, "utf8");
    let release = () => {};
    const held = store.withGroupsLock(() => new Promise<void>((resolve) => { release = resolve; }));
    const waiting = connect();
    await wait(50);
    list = [{ ...shop, projectKey: "remote:example.com/example/moved" }, blog, docs, reborn];
    await projectLookup.listProjects(paseo);
    release();
    await held;
    assert.equal((await waiting).status, "changed");
    assert.equal(readFileSync(groups.GROUPS_FILE, "utf8"), text);
    list = [blog, docs, reborn];
    await projectLookup.listProjects(paseo);
  }
  assert.deepEqual(await connect(), { status: "saved", id: "example-sites" });
  assert.equal((await connect()).status, "changed");
  assert.deepEqual((await card()).members.map((row: any) => `${row.name} ${row.status}`), ["blog active", "new shop active"]);
  assert.equal((await group("ws_new")).status, "member");
  list = [shop, blog, docs];
  const revision = (await card()).revision;
  await call(rpcs.editGroupRpc, { id: "example-sites", name: "Example sites", about: "", revision, projectIds: ["p_shop", "p_blog"] });
}

// Reconnecting a member doesn't take out a project that is in the group only through a stored key.
{
  const text = readFileSync(groups.GROUPS_FILE, "utf8");
  const state = JSON.parse(text);
  // shop moved to the key docs has in the other group, so its stored key stays. A clone has the old one.
  state.groups[0].members.push({ projectId: "p_gone", projectKey: "host:srv_example:/work/gone", name: "gone" });
  writeFileSync(groups.GROUPS_FILE, JSON.stringify(state));
  list = [{ ...shop, projectKey: "k-same" }, blog, { ...docs, projectKey: "k-same" }, entry("p_clone", shop.projectKey, "clone"), entry("p_new", "host:srv_example:/work/new", "new")];
  assert.equal((await group("ws_clone")).status, "member");
  assert.deepEqual(await call(rpcs.reconnectMemberRpc, { id: "example-sites", revision: (await card()).revision, from: ["p_gone"], to: ["p_new"] }), { status: "saved", id: "example-sites" });
  for (const workspaceId of ["ws_clone", "ws_shop", "ws_new"]) assert.equal((await group(workspaceId)).group.id, "example-sites");
  list = [shop, blog, docs];
  writeFileSync(groups.GROUPS_FILE, text);
}

// Unclear: the key is in one group and the id in the other.
{
  const text = readFileSync(groups.GROUPS_FILE, "utf8");
  const broken = JSON.parse(text);
  broken.groups[1].members.push({ projectId: "p_gone", projectKey: shop.projectKey, name: "shop" });
  writeFileSync(groups.GROUPS_FILE, JSON.stringify(broken));
  assert.deepEqual(await group(), { status: "unclear" });
  assert.deepEqual(await check(note("One")), { status: "left" });
  const state = await settings();
  assert.deepEqual(state.projects.find((item: any) => item.name === "shop").groups.map((item: any) => item.id), ["example-sites", "other-sites"]);
  const rows = state.groups.map((item: any) => item.members.find((row: any) => row.status === "unclear"));
  assert.deepEqual(rows.map((row: any) => row.projectIds), [["p_shop"], ["p_gone"]]);
  // Leaving one of the groups fixes it.
  const other = state.groups[1];
  await call(rpcs.editGroupRpc, { id: other.id, name: other.name, about: other.about, revision: other.revision, projectIds: ["p_docs"] });
  assert.equal((await group()).group.id, "example-sites");
}

// Files that can't be read.
{
  const text = readFileSync(groups.GROUPS_FILE, "utf8");
  const print = await fingerprint();
  writeFileSync(groups.GROUPS_FILE, "{broken");
  const unavailable = { status: "unavailable", path: groups.GROUPS_FILE };
  assert.deepEqual(await group(), unavailable);
  assert.deepEqual(await settings(), unavailable);
  const refused = { status: "refused", message: `The group list can't be read: ${groups.GROUPS_FILE}. Fix or remove the file, then try again.` };
  assert.deepEqual(await check(note("One")), refused);
  assert.deepEqual(await save(note("One"), { fingerprint: print }), refused);
  assert.deepEqual(await call(rpcs.createGroupRpc, { ...fields, id: "third" }), refused);
  assert.deepEqual(await call(rpcs.editGroupRpc, { ...fields, revision: "x" }), refused);
  assert.deepEqual(await call(rpcs.reconnectMemberRpc, { id: "example-sites", revision: "x", from: ["a"], to: ["b"] }), refused);
  assert.deepEqual(await call(rpcs.deleteGroupRpc, { id: "example-sites" }), refused);
  assert.equal(readFileSync(groups.GROUPS_FILE, "utf8"), "{broken");
  writeFileSync(groups.GROUPS_FILE, text);

  const big = path.join(groupsDir, "example-sites/decisions.md");
  const decisions = readFileSync(big, "utf8");
  writeFileSync(big, "x".repeat(store.MAX_FILE_BYTES + 1));
  const state = await group();
  assert.deepEqual([state.status, state.notes.status], ["member", "failed"]);
  assert.match(state.notes.reason, /over the 256 KB limit/);
  const failed = await card();
  assert.equal(failed.entryCount, null);
  assert.match(failed.loadError, /over the 256 KB limit/);
  writeFileSync(big, decisions);
}

// A full group: refused in the review already, and shrinking or deleting still works.
{
  const body = "b".repeat(2000);
  let result: any;
  let last = "";
  for (let i = 0; i < 60; i += 1) {
    const draft = note(`Filler ${i}`, { description: `Number ${i}`, body });
    result = await check(draft);
    if (result.status !== "ready") break;
    last = (await save(draft)).item.entry.id;
  }
  const full = { status: "refused", message: "The group is full: merge, shorten or remove something." };
  assert.deepEqual(result, full);
  assert.deepEqual(await save(note("One more", { body })), full);
  assert.equal((await check(note("Short"), { id: last })).status, "ready");
  assert.equal((await remove(last)).status, "deleted");
}

// Subscriptions: own group and groups.json for a panel, everything for the settings.
{
  const heard = { shop: 0, docs: 0, settings: 0 };
  const stop = new AbortController();
  const context = (name: keyof typeof heard) => ({ push: async () => void (heard[name] += 1), signal: stop.signal, paseo });
  registered.get("memory.watch")({ workspaceId: "ws_shop" }, context("shop"));
  registered.get("memory.watch")({ workspaceId: "ws_docs" }, context("docs"));
  registered.get("groups.watch")({}, context("settings"));
  await wait(300);
  const reset = async () => { await wait(400); Object.assign(heard, { shop: 0, docs: 0, settings: 0 }); };
  await reset();
  await save(note("Watched", { description: "Plugin write" }));
  assert(await until(() => heard.shop > 0 && heard.settings > 0));
  await wait(300);
  assert.equal(heard.docs, 0, "another group's change isn't announced");
  await reset();
  const file = path.join(groupsDir, "example-sites/memories/m1.md");
  writeFileSync(file, `${readFileSync(file, "utf8")}By hand\n`);
  assert(await until(() => heard.shop > 0 && heard.settings > 0), "hand edits count too");
  await wait(300);
  assert.equal(heard.docs, 0);
  await reset();
  writeFileSync(groups.GROUPS_FILE, `${readFileSync(groups.GROUPS_FILE, "utf8")}\n`);
  assert(await until(() => heard.shop > 0 && heard.docs > 0 && heard.settings > 0));
  await reset();
  stop.abort();
  await save(note("Not watched", { description: "After the abort" }));
  await wait(400);
  assert.deepEqual(heard, { shop: 0, docs: 0, settings: 0 });
}

// Deleting a group while a dialog is open.
{
  const print = await fingerprint();
  assert.deepEqual(await call(rpcs.deleteGroupRpc, { id: "example-sites" }), { status: "deleted", folderLeft: null });
  assert.deepEqual(await save(note("Late"), { fingerprint: print }), { status: "left" });
  assert.deepEqual(await group(), { status: "none" });
  assert(!existsSync(path.join(groupsDir, "example-sites")));
  assert.equal((await call(rpcs.deleteGroupRpc, { id: "example-sites" })).status, "refused");
  assert.equal((await call(rpcs.createGroupRpc, { ...fields, projectIds: [] })).status, "refused", "the id isn't given out again");
}
console.log("Group share tests passed.");
