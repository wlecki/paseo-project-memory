import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, root } from "./env";

const store = await import(root + "/server/store.ts");
const format = await import(root + "/server/format.ts");
const { entryVersion } = await import(root + "/shared/groups.ts");
checkDataRoot(store.DATA_ROOT);

const group = { groupId: "example-sites", name: "Example sites" };
const folder = store.groupFolder(group.groupId);
const file = (name: string) => path.join(folder, name);
const read = (name: string) => readFileSync(file(name), "utf8");
const log = () => JSON.parse(read("changes.json"));
const note = (title: string, extra = {}) => ({
  kind: "memory", title, description: `About ${title}`, type: "gotcha", body: "", applies: null, ...extra,
});
const decision = (title: string, extra = {}) => ({ kind: "decision", title, why: null, details: null, applies: null, ...extra });
/** An edit from a form that was opened right before it. */
const edit = async (ref: any, id: string, draft: any) =>
  store.updateGroupEntry(ref, id, draft, entryVersion(store.groupEntryIn(await store.loadDoc(ref), store.kindOfId(id), id)));
const user = { agentId: null, agentTitle: null, by: "user" };
const refuses = (task: Promise<unknown>, text: RegExp) =>
  assert.rejects(task, (error: any) => error instanceof store.MemoryRefusal && text.test(error.message));

// A change log written by 1.5.0 (tests/undo-1.5.0.json was made with that version's code) still undoes.
{
  const fixture = JSON.parse(readFileSync(path.join(root, "tests/undo-1.5.0.json"), "utf8"));
  const dir = store.projectFolder(fixture.project);
  for (const [name, text] of Object.entries<string>(fixture.files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  const old = JSON.parse(fixture.files["changes.json"]).changes;
  assert.deepEqual([...new Set(old.map((change: any) => change.action))].sort(), ["add", "delete", "still-true", "update"]);
  const doc = await store.loadDoc(fixture.project);
  assert(![...doc.memories, ...doc.decisions].some((entry) => "applies" in entry));
  assert(!("nextMemory" in doc));
  for (const change of [...old].reverse()) {
    const result = await store.undoChange(fixture.project, user, change.id);
    assert.equal(result.undone, true, `${change.action} ${change.entryId}: ${result.message}`);
    // Each undo leaves exactly what was there before the change.
    const now = await store.loadDoc(fixture.project);
    for (const entry of change.before.memories) assert.equal(JSON.stringify(store.findMemory(now, entry.id)), JSON.stringify(entry));
    for (const entry of change.before.decisions) assert.equal(JSON.stringify(store.findDecision(now, entry.id)), JSON.stringify(entry));
  }
  const empty = await store.loadDoc(fixture.project);
  assert.equal(empty.memories.length + empty.decisions.length, 0);
  const after = JSON.parse(readFileSync(path.join(dir, "changes.json"), "utf8"));
  assert.deepEqual(after.next, { d: 4 });
  assert(!JSON.stringify(after).includes("applies"));
}

// In a project `applies` is not a field: it stays details text in decisions.md.
{
  const parsed = format.parseDecisions("## [d1] One\n- why: x\n- applies: y\n").decisions[0];
  assert.equal(parsed.details, "- applies: y");
  assert(!("applies" in parsed));
  assert(!("applies" in format.parseMemory("one", "---\ntitle: One\napplies: y\n---\n")));
}

// None of that made a group folder.
assert(!existsSync(path.join(store.DATA_ROOT, "groups")));
const none = await store.loadDoc(group);
assert.equal(none.memories.length + none.decisions.length, 0);
assert(!existsSync(path.join(store.DATA_ROOT, "groups")), "loading a group creates nothing");

// Round trips, and who hears about a change.
const projectEvents: string[] = [];
const groupEvents: string[] = [];
const stops = [store.onAnyChange((slug: string) => projectEvents.push(slug)), store.onGroupEntriesChange((id: string) => groupEvents.push(id))];
const first = await store.addGroupEntry(group, note("Feed times are UTC", { body: "Use the site's zone.", applies: " sites with\nthe feed " }));
assert.equal(first.memory.id, "m1");
assert.match(read("memories/m1.md"), /^---\ntitle: Feed times are UTC\ndescription: About Feed times are UTC\ntype: gotcha\nupdated: [\d-]+\ncreated: [\d-]+\napplies: sites with the feed\n---\n\nUse the site's zone\.\n$/);
await store.addGroupEntry(group, decision("Keep images in one folder", { why: "the build copies it" }));
await store.addGroupEntry(group, decision("Load our own fonts", { why: "no third parties", details: "- applies: not a field", applies: "new theme" }));
const decisions = read("decisions.md");
assert(decisions.startsWith("# Decisions: example-sites\n\n<!-- Kept by the project-memory Paseo plugin. Project key: group:example-sites\n"));
assert.match(decisions, /## \[d2\] Load our own fonts\n- why: no third parties\n- date: [\d-]+\n- applies: new theme\n\n- applies: not a field\n/);
assert.match(decisions, /## \[d1\] Keep images in one folder\n- why: the build copies it\n- date: [\d-]+\n$/);
let doc = await store.loadDoc(group);
assert.equal(JSON.stringify(store.findMemory(doc, "m1")), JSON.stringify(first.memory));
assert.equal(store.findMemory(doc, "m1").by, null);
assert(!("applies" in store.findDecision(doc, "d1")));
assert.equal(store.findDecision(doc, "d2").applies, "new theme");
assert.equal(store.findDecision(doc, "d2").details, "- applies: not a field");
assert.deepEqual(groupEvents, ["example-sites", "example-sites", "example-sites"]);
assert.deepEqual(projectEvents, []);
await store.removeEntry({ key: "k", name: "K" }, user, "memory", "none").catch(() => undefined);
await store.saveMemory({ key: "k", name: "K" }, user, { title: "One", description: "Two", type: "context" });
assert.deepEqual([projectEvents, groupEvents.length], [[store.slugFor("k")], 3]);
stops.forEach((stop) => stop());

// The name is in no group file, so a rename leaves no old one behind.
{
  const renamed = { groupId: "renamed", name: "Client name" };
  const at = (name: string) => path.join(store.groupFolder("renamed"), name);
  await store.addGroupEntry(renamed, decision("First"));
  await store.addGroupEntry(renamed, note("First"));
  await store.addGroupEntry({ ...renamed, name: "Neutral" }, decision("Second"));
  for (const name of readdirSync(store.groupFolder("renamed"), { recursive: true }) as string[]) {
    if (/\.(md|json|bak)$/.test(name)) assert(!/Client name|Neutral/.test(readFileSync(at(name), "utf8")), name);
  }
  assert(!existsSync(at("decisions.md.bak")));
}

// Edit and Undo, with `applies` added, changed and taken away.
const edited = await edit(group, "m1", note("Feed times", { type: "context" }));
assert(!("applies" in edited.memory));
assert(!read("memories/m1.md").includes("applies"));
assert.equal((await store.undoChange(group, user, edited.change.id)).undone, true);
assert.equal(JSON.stringify(store.findMemory(await store.loadDoc(group), "m1")), JSON.stringify(first.memory));
const widened = await edit(group, "d1", decision("Keep images in one folder", { applies: "new theme" }));
assert.equal((await store.undoChange(group, user, widened.change.id)).undone, true);
assert(!("applies" in store.findDecision(await store.loadDoc(group), "d1")));
await assert.rejects(store.updateGroupEntry(group, "m9", note("None"), undefined), (error: any) => error instanceof store.EntryChanged && error.current === null);

// Group files never say who did it.
const agent = { agentId: "agent-1", agentTitle: "Marker chat", by: "Marker author" };
const removed = await store.removeEntry(group, agent, "decision", "d2", { workspaceId: "ws1" });
assert.equal(removed.row, null);
assert(!read("changes.json").includes("agent-1") && !read("changes.json").includes("Marker"));

// Ids aren't reused, also when the note with the highest number is gone.
assert.equal((await store.addGroupEntry(group, decision("Third"))).decision.id, "d3");
assert.equal((await store.addGroupEntry(group, note("Second"))).memory.id, "m2");
await store.removeEntry(group, user, "memory", "m2");
assert.deepEqual(log().next, { d: 4, m: 3 });
assert.equal((await store.addGroupEntry(group, note("Again"))).memory.id, "m3");
// A hand-made file counts too. So does one that can't be loaded.
writeFileSync(file("memories/m7.md"), "x".repeat(store.MAX_FILE_BYTES + 1));
const warn = console.warn;
const warnings: string[] = [];
console.warn = (text: string) => void warnings.push(text);
writeFileSync(file("memories/shop-login.md"), "# Shop login\n");
writeFileSync(file("memories/m01.md"), "# Leading zero\n");
assert.equal((await store.addGroupEntry(group, note("After seven"))).memory.id, "m8");
doc = await store.loadDoc(group);
console.warn = warn;
assert.deepEqual(doc.memories.map((entry: any) => entry.id).sort(), ["m1", "m3", "m8"]);
assert.equal(warnings.length, 3, "one line for each skipped file");
// Without changes.json the highest file number decides.
for (const name of ["m7", "shop-login", "m01"]) rmSync(file(`memories/${name}.md`));
await store.removeEntry(group, user, "memory", "m8");
rmSync(file("changes.json"));
assert.equal((await store.addGroupEntry(group, note("Lost log"))).memory.id, "m4");
assert.equal((await store.addGroupEntry(group, decision("Lost log"))).decision.id, "d4");
const broken = console.error;
console.error = () => {};
writeFileSync(file("changes.json"), "{broken");
assert.equal((await store.addGroupEntry(group, note("Broken log"))).memory.id, "m5");
console.error = broken;
const lostCounter = log();
lostCounter.next.m = "x";
writeFileSync(file("changes.json"), JSON.stringify(lostCounter));
assert.equal((await store.addGroupEntry(group, note("Bad counter"))).memory.id, "m6");
assert.equal(log().changes.length, 2, "a bad counter doesn't drop the log");

// Hand edits: no status, author or superseding in a group.
writeFileSync(file("memories/m20.md"), "---\ntitle: By hand\ndescription: Text\ntype: status\nby: Marker author\n---\n");
writeFileSync(file("decisions.md"), "## [d1] Old\n- by: Marker author\n- superseded by: d2\n\n## [d2] New\n- supersedes: d1\n");
doc = await store.loadDoc(group);
assert.equal(store.findMemory(doc, "m20").type, "context");
assert.equal(store.findMemory(doc, "m20").by, null);
assert.deepEqual(doc.decisions.map((entry: any) => [entry.by, entry.supersedes, entry.supersededBy]), [[null, [], null], [null, [], null]]);
const stillTrue = await store.markStillTrue(group, user, "m20");
assert.equal(stillTrue.memory.type, "context");
assert(!read("memories/m20.md").includes("Marker"));

// Refusals.
await refuses(store.addGroupEntry(group, note("Long", { applies: "x".repeat(101) })), /101 characters; keep it to 100/);
await refuses(store.addGroupEntry(group, note("Secret", { applies: "password: hunter2hunter2" })), /seems to contain/);
await refuses(store.addGroupEntry(group, note("Status", { type: "status" })), /Status notes stay/);
for (const id of ["../shop", "Shop", "a", "x".repeat(25), ""]) assert.throws(() => store.groupFolder(id));

// Only the folder limit applies: way over 12 KB passes, over 64 KB doesn't, and removes always do.
const full = { groupId: "full", name: "Full" };
let added = 0;
try {
  for (; added < 60; added += 1) await store.addGroupEntry(full, note(`Note ${added}`, { description: "d".repeat(200), body: "b".repeat(2000) }));
} catch (error: any) {
  assert.equal(error.message, "The group is full: merge, shorten or remove something.");
}
assert(added > 20 && added < 35, `${added} notes fit`);
const many = { groupId: "many", name: "Many" };
for (let i = 0; i < 80; i += 1) await store.addGroupEntry(many, note(`Note ${i}`, { description: "d".repeat(200) }));
assert((await store.loadDoc(many)).memories.length === 80, "the group stores all notes even when the index alone exceeds 12 KB");
for (let i = 40; i < 80; i += 1) writeFileSync(path.join(store.groupFolder("full"), `memories/m${i}.md`), "y".repeat(2000));
await store.removeEntry(full, user, "memory", "m1");

{
  const ref = { groupId: "undated", name: "Undated" };
  const dir = store.groupFolder(ref.groupId);
  mkdirSync(dir, { recursive: true });
  const doc = await store.loadDoc(ref);
  doc.decisions = Array.from({ length: 700 }, (_, i) => ({
    id: `d${i + 1}`, title: "Keep one index", date: "", why: null, by: null,
    details: "x".repeat(90), supersedes: [], supersededBy: null,
  }));
  doc.nextDecision = 701;
  const file = path.join(dir, "decisions.md");
  const original = format.renderDecisions(doc);
  writeFileSync(file, original);
  const version = () => store.loadDoc(ref).then((current: any) => entryVersion(store.groupEntryIn(current, "decision", "d1")));
  const shrink = decision("Keep one index");
  const preview = await store.tryGroupDraft(ref, shrink, "d1", await version());
  assert.equal(readFileSync(file, "utf8"), original);
  const saved = await edit(ref, "d1", shrink);
  assert.deepEqual(preview.item.entry, saved.decision);
  const smaller = readFileSync(file, "utf8");
  assert(Buffer.byteLength(smaller) > 65536 && Buffer.byteLength(smaller) < Buffer.byteLength(original));
  const grow = decision("Keep one index", { why: "x" });
  await refuses(store.tryGroupDraft(ref, grow, "d1", await version()), /group is full/);
  await refuses(edit(ref, "d1", grow), /group is full/);
  assert.equal(readFileSync(file, "utf8"), smaller);
}

// A skipped file still occupies the last slot in the folder.
{
  const ref = { groupId: "skipped", name: "Skipped" };
  const dir = path.join(store.groupFolder(ref.groupId), "memories");
  mkdirSync(dir, { recursive: true });
  for (let i = 1; i < 500; i++) writeFileSync(path.join(dir, `m${i}.md`), "Note");
  writeFileSync(path.join(dir, "m500.md"), "x".repeat(256 * 1024 + 1));
  const current = await store.loadDoc(ref);
  assert.equal(current.memories.length, 499);
  assert(store.contentBytes(current) < 65000);
  await refuses(store.tryGroupDraft(ref, note("Extra")), /500 notes/);
  await refuses(store.addGroupEntry(ref, note("Extra")), /500 notes/);
  assert.equal(readdirSync(dir).length, 500);
}

// Erasing removes earlier texts of one entry and nothing else.
const erase = { groupId: "erase", name: "Erase" };
const at = (name: string) => path.join(store.groupFolder("erase"), name);
await store.addGroupEntry(erase, note("Marker client"));
await store.addGroupEntry(erase, decision("Marker client too"));
await store.addGroupEntry(erase, note("Other"));
writeFileSync(at("memories/m1.md"), readFileSync(at("memories/m1.md"), "utf8").replace("---\n", "---\nodd: Marker\n"));
await edit(erase, "m1", note("Clean"));
assert(existsSync(at("memories/m1.md.bak")));
writeFileSync(at("changes.json.bad"), "Marker");
writeFileSync(at("memories/m1.md.1.ab.tmp"), "Marker");
assert.deepEqual(await store.eraseGroupHistory(erase, "memory", "m1"), []);
await edit(erase, "d1", decision("Clean too"));
assert.deepEqual(await store.eraseGroupHistory(erase, "decision", "d1"), []);
for (const name of readdirSync(store.groupFolder("erase"), { recursive: true }) as string[]) {
  if (/\.(md|json|bak|bad|tmp)$/.test(name)) assert(!readFileSync(at(name), "utf8").includes("Marker"), name);
}
assert.deepEqual((await store.readRecent(erase)).map((change: any) => change.entryId), ["m2"]);
assert.equal((await store.addGroupEntry(erase, note("Next"))).memory.id, "m3");
console.error = () => {};
mkdirSync(at("decisions.md.bak"));
assert.deepEqual(await store.eraseGroupHistory(erase, "decision", "d1"), [at("decisions.md.bak")]);
console.error = broken;
for (const [kind, id] of [["memory", "../decisions"], ["memory", "d1"], ["decision", "m1"]]) {
  await refuses(store.eraseGroupHistory(erase, kind, id), /is not a/);
}
console.log("Group store tests passed.");
