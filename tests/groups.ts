import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, root } from "./env";

const store = await import(root + "/server/store.ts");
const groups = await import(root + "/server/groups.ts");
const { listProjects, resolveProject } = await import(root + "/server/project.ts");
const { groupEntryRef, parseGroupEntryRef } = await import(root + "/shared/groups.ts");
checkDataRoot(store.DATA_ROOT);

const file = groups.GROUPS_FILE;
const groupsDir = path.join(store.DATA_ROOT, "groups");
const user = { agentId: null, agentTitle: null, by: "user" };
const project = (projectId: string, key: string, name = projectId, rootPath = `/work/${projectId}`) => ({ projectId, key, name, rootPath });
const member = (projectId: string, projectKey: string, name = projectId) => ({ projectId, projectKey, name });
const group = (id: string, ...members: any[]) => ({ id, name: `Group ${id}`, about: "", created: "2027-01-10", members });
const write = (list: any[], extra = {}) => {
  mkdirSync(store.DATA_ROOT, { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, groups: list, retiredIds: [], ...extra }));
};
const saved = () => JSON.parse(readFileSync(file, "utf8"));
const members = (id: string) => saved().groups.find((item: any) => item.id === id).members.map((m: any) => `${m.projectId} ${m.projectKey}`);
const status = async (p: any) => {
  const match = await groups.groupFor(p);
  return match.status === "member" ? match.group.id : match.status;
};
const refuses = (task: Promise<unknown>, text: string | RegExp) =>
  assert.rejects(task, (error: any) => error instanceof store.MemoryRefusal && (typeof text === "string" ? error.message === text : text.test(error.message)));
const quiet = async <T>(task: () => Promise<T>): Promise<[T, number]> => {
  const report = console.error;
  let count = 0;
  console.error = () => void (count += 1);
  try {
    return [await task(), count];
  } finally {
    console.error = report;
  }
};

// Project list: always fresh, same key and name as resolveProject.
{
  let list: any[] = [
    { projectId: "p1", projectKey: "remote:example.com/example/shop", projectDisplayName: "shop", projectCustomName: "Shop", projectRootPath: "/work/shop" },
    { projectId: "p2", projectDisplayName: "no key", projectRootPath: "/work/other" },
  ];
  const paseo: any = {
    projects: { list: async () => ({ projects: list }) },
    workspaces: { ref: () => ({ refresh: async () => ({ ...list[0], projectRootPath: "/work/shop" }) }) },
  };
  const expected = [{ projectId: "p1", key: "remote:example.com/example/shop", name: "Shop", rootPath: "/work/shop" }];
  assert.deepEqual(await listProjects(paseo), expected);
  assert.deepEqual(await resolveProject(paseo, "ws1"), { key: expected[0].key, name: "Shop", projectId: "p1" });
  list = [{ ...list[0], projectKey: "remote:example.com/example/moved" }];
  assert.equal((await listProjects(paseo))[0].key, "remote:example.com/example/moved");
  assert.equal((await resolveProject(paseo, "ws1")).key, "remote:example.com/example/moved", "the key cache is refreshed too");
  list = [{ projectId: "p1", projectDisplayName: "shop", projectRootPath: "/work/shop" }];
  assert.equal((await listProjects(paseo))[0].key, "path:/work/shop");
  assert.equal((await resolveProject(paseo, "ws1")).key, "path:/work/shop");
}

// Without any group nothing is created, whatever is read or saved.
{
  const p = { key: "remote:example.com/example/shop", name: "shop", projectId: "p1" };
  const { change } = await store.saveMemory(p, user, { title: "One", description: "Two", type: "context" });
  await store.undoChange(p, user, change.id);
  await store.saveDecision(p, user, { title: "Three" });
  assert.equal((await groups.readGroups()).status, "missing");
  assert.equal(await status(p), "none");
  await groups.updateMembers([project("p1", p.key)], await groups.readGroups());
  await store.loadDoc({ groupId: "example-sites", name: "Example sites" });
  await refuses(groups.deleteGroup("example-sites"), /doesn't exist/);
  assert(!existsSync(file) && !existsSync(groupsDir));
}

// Every row of the matching table.
const shopKey = "remote:example.com/example/shop";
write([group("aa", member("p1", shopKey)), group("bb", member("p2", "host:srv_example:/work/blog"))]);
assert.equal(await status({ projectId: "p1", key: shopKey }), "aa");
assert.equal(await status({ projectId: "p9", key: shopKey }), "aa", "second clone or re-added");
assert.equal(await status({ key: shopKey }), "aa", "without an id the key is enough");
assert.equal(await status({ projectId: "p1", key: "remote:example.com/example/new" }), "aa", "the key changed");
assert.equal(await status({ projectId: "p2", key: shopKey }), "unclear");
assert.equal(await status({ projectId: "p9", key: "other", name: "p1" }), "none", "never by name");
assert.equal(await status({ projectId: "p9", key: `${shopKey}#subdir:packages/app` }), "none", "a subfolder is its own project");
write([group("aa", member("p1", "k1")), group("bb", member("p2", "k1"))]);
assert.equal(await status({ projectId: "p9", key: "k1" }), "unclear", "one key in two groups");

// Files that can't be read are kept, and nothing is written over them.
for (const text of [
  "{broken", "", "[]",
  JSON.stringify({ version: 2, groups: [], retiredIds: [] }),
  JSON.stringify({ version: 1, groups: [group("../shop")], retiredIds: [] }),
  JSON.stringify({ version: 1, groups: [group("aa"), group("aa")], retiredIds: [] }),
  JSON.stringify({ version: 1, groups: [group("aa", member("", "k1"))], retiredIds: [] }),
]) {
  writeFileSync(file, text);
  const state = await groups.readGroups();
  assert.equal(state.status, "unreadable");
  assert.equal(state.path, file);
  assert.deepEqual(await groups.groupFor({ projectId: "p1", key: "k1" }), { status: "unavailable", path: file });
  const message = `The group list can't be read: ${file}. Fix or remove the file, then try again.`;
  await refuses(groups.createGroup({ id: "new-one", name: "New", about: "", projectIds: [] }, []), message);
  await refuses(groups.editGroup("aa", { name: "New", about: "", projectIds: [] }, []), message);
  await refuses(groups.deleteGroup("aa"), message);
  await groups.updateMembers([project("p1", "k1")], await groups.readGroups());
  assert.equal(readFileSync(file, "utf8"), text);
}
rmSync(file);
mkdirSync(file);
assert.equal((await groups.readGroups()).status, "unreadable");
rmSync(file, { recursive: true });
writeFileSync(file, `﻿${JSON.stringify({ version: 1, groups: [{ ...group("aa"), name: "One\n# Two", about: "a\nb" }] })}`);
const loaded = await groups.readGroups();
assert.deepEqual([loaded.groups[0].name, loaded.groups[0].about, loaded.retiredIds], ["One # Two", "a b", []]);

// Creating a group.
rmSync(file);
let events = 0;
const stop = groups.onGroupsChange(() => void (events += 1));
const shop = project("p1", shopKey, "shop");
const blog = project("p2", "host:srv_example:/work/blog", "blog");
const docs = project("p3", "host:srv_example:/work/docs", "docs");
const input = (id: string, projectIds: string[] = [], extra = {}) => ({ id, name: ` Example\nsites `, about: "", projectIds, ...extra });
const made = await groups.createGroup(input("example-sites", ["p1", "p2", "p1"], { about: "Small sites" }), [shop, blog, docs]);
assert.deepEqual([made.name, made.about, made.members], ["Example sites", "Small sites", [member("p1", shop.key, "shop"), member("p2", blog.key, "blog")]]);
assert.deepEqual(saved(), { version: 1, groups: [made], retiredIds: [] });
assert(!existsSync(groupsDir), "the folder comes with the first entry");
assert.equal(events, 1);
const before = readFileSync(file, "utf8");
for (const id of ["a", "Shop", "shop_one", "-shop", "shop--one", "../shop", "", "x".repeat(25)]) {
  await refuses(groups.createGroup(input(id), []), /The id/);
}
const taken = "This id is taken or was used before. Pick another one.";
await refuses(groups.createGroup(input("example-sites"), []), taken);
mkdirSync(path.join(groupsDir, "left-over"), { recursive: true });
await refuses(groups.createGroup(input("left-over"), []), taken);
await refuses(groups.createGroup(input("other", [], { name: " " }), []), /The name is empty/);
await refuses(groups.createGroup(input("other", [], { name: "x".repeat(61) }), []), /keep it to 60/);
await refuses(groups.createGroup(input("other", [], { about: "x".repeat(141) }), []), /keep it to 140/);
await refuses(groups.createGroup(input("other", [], { about: "password: hunter2hunter2" }), []), /seems to contain/);
await refuses(groups.createGroup(input("other", [], { name: "token=abcdef123456" }), []), /seems to contain/);
await refuses(groups.createGroup(input("other", ["p2"]), [shop, blog]), "blog is already in Example sites. Remove it there first.");
await refuses(groups.createGroup(input("other", ["p9"]), [shop, project("p9", shopKey, "shop copy")]), /^shop copy is already in Example sites/);
await refuses(groups.createGroup(input("other", ["gone"]), [shop]), /isn't in Paseo any more/);
// The other group knows p2 by its id only: its key changed, and p8 is a clone with the new key.
await refuses(groups.createGroup(input("other", ["p8"]), [{ ...blog, key: "k-new" }, project("p8", "k-new", "blog copy")]), /already in Example sites/);
assert.equal(readFileSync(file, "utf8"), before);

// Editing: members, the revision check, and one that Paseo no longer has.
await groups.createGroup(input("other", ["p3"], { name: "Other group" }), [shop, blog, docs]);
const edit = (projectIds: string[], extra = {}) => ({ name: "Example sites", about: "Small sites", projectIds, ...extra });
await refuses(groups.editGroup("example-sites", edit(["p1", "p3"]), [shop, blog, docs]), "docs is already in Other group. Remove it there first.");
const revision = groups.groupRevision(made);
assert.equal((await groups.editGroup("example-sites", edit(["p1", "p2"], { about: "New", revision }), [shop])).members.length, 2, "an unknown member stays");
await refuses(groups.editGroup("example-sites", edit([], { revision }), []), "The groups changed in another window. Check them and save again.");
await groups.editGroup("example-sites", edit(["p1"]), [shop, blog, docs]);
assert.equal(await status(blog), "none", "leaving takes effect at once");
await refuses(groups.editGroup("nope", edit([]), []), /doesn't exist any more/);

// Deleting: groups.json first, then the folder, and the id is never given out again.
const share = (id: string) =>
  groups.withGroup(id, (ref: any) => store.addGroupEntry(ref, { kind: "decision", title: "Shared", why: null, details: null, applies: null }));
await share("example-sites");
assert(existsSync(store.groupFolder("example-sites")));
let folderAtWrite = false;
const stopCheck = groups.onGroupsChange(() => { folderAtWrite = existsSync(store.groupFolder("example-sites")); });
assert.deepEqual(await groups.deleteGroup("example-sites"), { folderLeft: null });
stopCheck();
assert(folderAtWrite && !existsSync(store.groupFolder("example-sites")));
await refuses(share("example-sites"), /doesn't exist any more/);
assert(!existsSync(store.groupFolder("example-sites")), "a late change doesn't bring the folder back");
assert.equal(await status(shop), "none");
assert.deepEqual(saved().retiredIds, ["example-sites"]);
await refuses(groups.createGroup(input("example-sites"), []), taken);

// Keeping the pair up to date. `sync` also checks that a second run changes nothing.
const sync = async (...projects: any[]) => {
  await groups.updateMembers(projects, await groups.readGroups());
  const text = readFileSync(file, "utf8");
  const count = events;
  await groups.updateMembers(projects, await groups.readGroups());
  assert.equal(readFileSync(file, "utf8"), text);
  assert.equal(events, count);
};
// A remote is added, then the project is removed and added again.
write([group("aa", member("p1", "k1"))]);
await sync(project("p1", "k2"));
assert.deepEqual(members("aa"), ["p1 k2"]);
await sync();
assert.deepEqual(members("aa"), ["p1 k2"], "not in Paseo: kept as it is");
await sync(project("p5", "k2"));
assert.deepEqual(members("aa"), ["p5 k2"]);
// Both halves changed: not in the group any more, and the stored member stays for Reconnect.
await sync(project("p6", "k3"));
assert.deepEqual(members("aa"), ["p5 k2"]);
assert.equal(await status({ projectId: "p6", key: "k3" }), "none");
// Two clones, and one of them gets another key: both stay in.
write([group("aa", member("p1", "k1"))]);
await sync(project("p1", "k2"), project("p2", "k1"));
assert.deepEqual(members("aa"), ["p2 k1", "p1 k2"]);
write([group("aa", member("p1", "k1"), member("p2", "k1"))]);
await sync(project("p1", "k2"), project("p2", "k1"));
assert.deepEqual(members("aa"), ["p1 k2", "p2 k1"]);
// Two members change at once, and one gets the other's old key: nobody is stored twice.
write([group("aa", member("p1", "k1"), member("p2", "k9"))]);
await sync(project("p1", "k2"), project("p2", "k1"));
assert.deepEqual(members("aa"), ["p1 k2", "p2 k1"]);
// Another clone already had the new key: same project for this plugin, so it's in the group too.
write([group("aa", member("p1", "k1"))]);
await sync(project("p1", "k2"), project("p2", "k2"));
assert.equal(await status({ projectId: "p2", key: "k2" }), "aa");
// Never into or out of an unclear state.
for (const [list, projects] of [
  [[group("aa", member("p1", "k1")), group("bb", member("p2", "k2"))], [project("p1", "k2"), project("p2", "k2")]],
  [[group("aa", member("gone", "k1")), group("bb", member("p1", "k2"))], [project("p1", "k1")]],
  [[group("aa", member("p1", "k1")), group("bb", member("p2", "k2"))], [project("p1", "k3"), project("p2", "k1")]],
  // p1 and p3 share a new key but are in different groups.
  [[group("aa", member("p1", "k1")), group("bb", member("p3", "k3"))], [project("p1", "k9"), project("p3", "k9")]],
] as any[]) {
  write(list);
  const was = await Promise.all(projects.map(status));
  const text = readFileSync(file, "utf8");
  await sync(...projects);
  assert.deepEqual(await Promise.all(projects.map(status)), was);
  assert.equal(readFileSync(file, "utf8"), text);
}
write([group("aa", member("p1", "k1", "old name"))]);
await sync(project("p1", "k1", "new name"));
assert.equal(saved().groups[0].members[0].name, "new name");
// A project without a name never makes the file unreadable, and the last known name stays.
for (const name of [undefined, ""] as any[]) {
  write([group("aa", member("p1", "k1", "shop"), member("p2", "k2", "blog"), member("gone", "k3", "docs"))]);
  // The default parameter of project() would fill in a missing name.
  const nameless = (projectId: string, key: string) => ({ ...project(projectId, key), name });
  await sync(nameless("p1", "k1"), nameless("p2", "k9"), nameless("p5", "k3"), nameless("p6", "k2"));
  assert.deepEqual(saved().groups[0].members, [member("p1", "k1", "shop"), member("p6", "k2", "k2"), member("p2", "k9", "blog"), member("p5", "k3", "docs")]);
  assert.equal((await groups.readGroups()).status, "ready");
}
{
  // From Paseo's list it gets its folder's name, or its key.
  const bare = [{ projectId: "p1", projectKey: "k1", projectRootPath: "/work/shop" }, { projectId: "p2", projectKey: "k2" }];
  const named = await listProjects({ projects: { list: async () => ({ projects: bare }) } } as any);
  assert.deepEqual(named.map((item: any) => item.name), ["shop", "k2"]);
}
// Anything else the reader would refuse isn't written either.
{
  const text = readFileSync(file, "utf8");
  await assert.rejects(groups.createGroup(input("broken-one", ["p8"]), [project("p8", "")]));
  assert.equal(readFileSync(file, "utf8"), text);
}
// Who the user leaves out is out, also when a stored key is out of date and the members couldn't be
// updated. `ids` is what the user saves for group aa.
for (const [label, list, projects, ids, expected] of [
  // p1 was a clone of p2. p2 and p5 have the same new key, so p2's stored one couldn't follow.
  ["the new key is taken", [group("aa", member("p2", "k1")), group("bb", member("p5", "k5"))],
    [project("p1", "k1"), project("p2", "k2"), project("p5", "k2")], ["p2"], { p1: "none", p2: "aa", p5: "bb" }],
  ["the new key is free", [group("aa", member("p2", "k1"))], [project("p1", "k1"), project("p2", "k2")], ["p2"], { p1: "none", p2: "aa" }],
  // p3 is a clone of p2, so it comes along, as when members are updated.
  ["the new key has another clone", [group("aa", member("p2", "k1")), group("bb", member("p5", "k1"))],
    [project("p1", "k1"), project("p2", "k2"), project("p3", "k2")], ["p2"], { p1: "bb", p2: "aa", p3: "aa" }],
  ["a member that isn't in Paseo", [group("aa", member("gone", "k1"))], [project("p1", "k1")], ["gone"], { p1: "none" }],
  // Real clones share memory, so one that stays keeps the other in.
  ["a clone", [group("aa", member("p1", "k1"), member("p2", "k1"))], [project("p1", "k1"), project("p2", "k1")], ["p2"], { p1: "aa", p2: "aa" }],
] as any[]) {
  write(list);
  await groups.editGroup("aa", { name: "aa", about: "", projectIds: ids }, projects);
  const now = Object.fromEntries(await Promise.all(projects.map(async (p: any) => [p.projectId, await status(p)])));
  assert.deepEqual(now, expected, label);
  assert.equal(saved().groups[0].members.length, ids.length, `${label}: nobody else is dropped`);
  await sync(...projects);
  assert.deepEqual(Object.fromEntries(await Promise.all(projects.map(async (p: any) => [p.projectId, await status(p)]))), expected, `${label}: later too`);
}
// Once the other project has its own key again, the member gets its current one.
write([group("aa", member("p2", "k1")), group("bb", member("p5", "k5"))]);
await groups.editGroup("aa", { name: "aa", about: "", projectIds: ["p2"] }, [project("p1", "k1"), project("p2", "k2"), project("p5", "k2")]);
await sync(project("p1", "k1"), project("p2", "k2"), project("p5", "k5"));
assert.deepEqual(members("aa"), ["p2 k2"]);

// A write that fails is only logged.
write([group("aa", member("p1", "k1"))]);
if (process.getuid?.() !== 0) {
  chmodSync(store.DATA_ROOT, 0o555);
  const [, logged] = await quiet(async () => groups.updateMembers([project("p1", "k2")], await groups.readGroups()));
  chmodSync(store.DATA_ROOT, 0o755);
  assert.equal(logged, 1);
  assert.deepEqual(members("aa"), ["p1 k1"]);

  // The same for the folder of a deleted group, except that the user gets its path.
  const folder = store.groupFolder("aa");
  mkdirSync(folder + "/memories", { recursive: true });
  writeFileSync(folder + "/memories/m1.md", "# One\n");
  chmodSync(folder + "/memories", 0o555);
  const [result] = await quiet(() => groups.deleteGroup("aa"));
  chmodSync(folder + "/memories", 0o755);
  assert.deepEqual(result, { folderLeft: folder });
  assert.equal(await status({ projectId: "p1", key: "k1" }), "none");
}

// The audience and its fingerprint.
write([group("aa", member("p1", "k1"), member("gone", "k-gone", "old site")), group("bb", member("p4", "k4"))]);
const audience = async (...projects: any[]) => {
  const state = await groups.readGroups();
  return groups.audienceOf(state.groups.find((item: any) => item.id === "aa"), state, projects);
};
const p1 = project("p1", "k1");
const p4 = project("p4", "k4");
const base = await audience(p1, p4);
assert.deepEqual(base.projects.map((item: any) => [item.projectId, item.rootPath]), [["p1", "/work/p1"], ["gone", null]]);
assert.equal((await audience(p4, p1)).fingerprint, base.fingerprint, "order doesn't matter");
assert.notEqual((await audience(p1, p4, project("p7", "k1"))).fingerprint, base.fingerprint, "a new clone does");
const moved = project("p1", "k2");
assert.equal((await audience(moved, p4)).fingerprint, base.fingerprint);
await sync(moved, p4);
assert.equal((await audience(moved, p4)).fingerprint, base.fingerprint, "an updated key doesn't");
write([group("aa", member("p1", "k1"))]);
const clones = [project("p1", "k2"), project("p2", "k1")];
const twoClones = await audience(...clones);
await sync(...clones);
assert.equal((await audience(...clones)).fingerprint, twoClones.fingerprint, "storing the second clone doesn't either");
write([group("aa", member("p1", "k1")), group("bb", member("p4", "k4"))]);
assert.deepEqual((await audience(project("p1", "k4"), p4)).projects, [], "an unclear project sees nothing");

// Lost groups.json: the folders that are left block their ids.
rmSync(file);
mkdirSync(store.groupFolder("lost-sites"), { recursive: true });
await refuses(groups.createGroup(input("lost-sites"), []), taken);
// Two writes at once don't lose each other.
await Promise.all([groups.createGroup(input("one"), []), groups.createGroup(input("two"), [])]);
assert.deepEqual(saved().groups.map((item: any) => item.id), ["one", "two"]);
stop();

assert.equal(groupEntryRef("example-sites", "d1"), "example-sites/d1");
assert.deepEqual(parseGroupEntryRef("example-sites/m12"), { groupId: "example-sites", entryId: "m12" });
for (const text of ["d1", "example-sites/d0", "example-sites/note", "a/d1", "x/y/d1", "../d1", "example-sites/d1 "]) assert.equal(parseGroupEntryRef(text), null);
console.log("Groups tests passed.");
