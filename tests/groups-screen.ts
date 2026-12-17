// The logic of the Groups settings screen, and that what it sends is what the server expects.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { checkDataRoot, root } from "./env";

const store = await import(root + "/server/store.ts");
const groups = await import(root + "/server/groups.ts");
const handlers = await import(root + "/server/group-handlers.ts");
const format = await import(root + "/client/groups-format.ts");
const host = await import(root + "/client/host.ts");
const shared = await import(root + "/shared/groups.ts");
checkDataRoot(store.DATA_ROOT);

const { NO_EDITS, changeLines, chosenIds, projectChoices, suggestId, toggleProject } = format;

// Ids from names
assert.equal(suggestId("Example sites"), "example-sites");
assert.equal(suggestId("  Café & Shop!  "), "cafe-shop");
assert.equal(suggestId("Łódź Ørsted"), "lodz-orsted");
assert.equal(suggestId("Websites of one big product"), "websites-of-one-big");
assert.equal(suggestId("Sites for the new product x"), "sites-for-the-new", "no half words");
assert.equal(suggestId("abcdefghijkl-nopqrstuvwx yz"), "abcdefghijkl-nopqrstuvwx", "a word that ends at the limit stays");
assert.equal(suggestId("日本"), "");
assert.equal(suggestId("A"), "", "too short for an id");
for (const name of ["a b", "x".repeat(60), `${"y".repeat(23)} z`, "--- 12 ---", "ﬁne print", "a-".repeat(30), "İstanbul"]) {
  const id = suggestId(name);
  assert(id === "" || shared.groupId.safeParse(id).success, `${name} gives a valid id, not ${id}`);
}

// Fields: the id follows the name until the user edits it, also when they clear it.
assert.equal(format.fieldValues(null, { ...NO_EDITS, name: "Example sites" }).id, "example-sites");
assert.equal(format.fieldValues(null, { ...NO_EDITS, name: "Example sites", id: "sites" }).id, "sites");
assert.equal(format.fieldValues(null, { ...NO_EDITS, name: "Example sites", id: "" }).id, "");

// Texts
const member = (name: string, status = "active", extra = {}) =>
  ({ key: `key:${name}`, name, rootPaths: status === "missing" ? [] : [`/work/${name}`], status, projectIds: [`p_${name}`], ...extra });
const card = (extra = {}): any => ({
  id: "example-sites", name: "Example sites", about: "", created: "2027-01-12", revision: "r1",
  members: ["shop", "blog", "docs", "landing"].map((name) => member(name)), entryCount: 14, loadError: null, ...extra,
});
const one = card({ members: [member("shop")], entryCount: 1 });
assert.equal(format.countLine(card()), "4 projects, 14 notes");
assert.equal(format.countLine(one), "1 project, 1 note");
assert.equal(format.countLine(card({ entryCount: null })), "4 projects");
assert.equal(format.deleteTitle(card()), "Delete Example sites?");
assert.equal(format.deleteText(card()), "This deletes its 14 notes for all 4 projects. You can't undo it.");
assert.equal(format.deleteText(one), "This deletes its 1 note for 1 project. You can't undo it.");
assert.equal(format.deleteText(card({ members: [] })), "This deletes its 14 notes. You can't undo it.");
assert.equal(format.deleteText(card({ entryCount: 0 })), "It has no notes. You can't undo it.");
assert.equal(format.deleteText(card({ entryCount: null })), "This deletes all its notes for all 4 projects. You can't undo it.");
assert.equal(
  format.usageLine({ since: "2027-01-12", newChats: 41, opened: 7, found: 3 }),
  "Since 12 Jan 2027: 41 new chats got the list, 7 notes opened, 3 found by search.",
);
assert.equal(
  format.usageLine({ since: "2027-01-02", newChats: 1, opened: 1, found: 0 }),
  "Since 2 Jan 2027: 1 new chat got the list, 1 note opened, 0 found by search.",
);
assert.equal(format.formatDay("2027-13-01"), "2027-13-01");
assert.equal(format.unreadableText("/x/groups.json"), groups.unreadableMessage("/x/groups.json"), "same text as the server's");

// Project rows
const project = (name: string, inGroups: string[] = [], extra = {}) => ({
  key: `key:${name}`, name, rootPaths: [`/work/${name}`], projectIds: [`p_${name}`],
  groups: inGroups.map((id) => ({ id, name: id === "example-sites" ? "Example sites" : "Other group" })), ...extra,
});
const picker = [
  project("shop", ["example-sites"]), project("blog"), project("docs", ["other"]),
  project("app", [], { rootPaths: ["/a/app", "/b/app"], projectIds: ["p_app1", "p_app2"] }),
];
const row = (choices: any[], name: string) => choices.find((choice) => choice.name === name);
const tick = (on: any, edits: any, name: string, list: any[] = picker) =>
  toggleProject(edits, row(projectChoices(on, list, edits), name));

let choices = projectChoices(one, picker, NO_EDITS);
assert.deepEqual(choices.map((choice: any) => choice.name), ["shop", "blog", "docs", "app"], "a member is listed once");
assert.deepEqual([row(choices, "docs").disabled, row(choices, "docs").hint], [true, "In Other group"]);
assert.equal(row(choices, "app").label, "app (2 copies)");
assert.deepEqual(changeLines(one, choices), { joining: null, leaving: null, problems: [] });

let edits = tick(one, tick(one, NO_EDITS, "blog"), "app");
choices = projectChoices(one, picker, edits);
assert.deepEqual(chosenIds(choices), ["p_shop", "p_blog", "p_app1", "p_app2"], "every copy goes along");
assert.equal(changeLines(one, choices).joining, "New in this group: blog, app. Their agents will see the 1 note in it.");
edits = tick(card(), tick(card(), NO_EDITS, "docs", []), "landing", []);
assert.equal(
  changeLines(card(), projectChoices(card(), [], edits)).leaving,
  "Leaving: docs, landing. Their agents lose access now, but keep what they already read.",
);
assert.deepEqual(tick(card(), tick(card(), edits, "docs", []), "landing", []), NO_EDITS, "ticking again takes it back");

const joiningBlog = (on: any) => changeLines(on, projectChoices(on, picker, tick(on, NO_EDITS, "blog"))).joining;
assert.equal(joiningBlog(card({ members: [] })), "New in this group: blog. Its agents will see all 14 notes.");
assert.equal(joiningBlog(card({ members: [], entryCount: null })), "New in this group: blog. Its agents will see all notes in the group.");
assert.equal(joiningBlog(null), "New in this group: blog. Its agents will see every note you share here.");

// The list changes while the form is open.
edits = tick(one, NO_EDITS, "blog");
const taken = picker.map((item) => (item.name === "blog" ? project("blog", ["other"]) : item));
choices = projectChoices(one, taken, edits);
assert.deepEqual(changeLines(one, choices), {
  joining: null, leaving: null, problems: ["blog is already in Other group. Remove it there first."],
});
assert.equal(row(choices, "blog").disabled, false, "it can still be unticked");
assert.equal(row(projectChoices(one, taken, tick(one, edits, "blog", taken)), "blog").disabled, true);
const grown = card({ members: [member("shop"), member("landing")] });
assert.deepEqual(
  chosenIds(projectChoices(grown, picker, edits)), ["p_shop", "p_landing", "p_blog"],
  "a project added in another window isn't removed by saving this form",
);

// A project gets another key while the form is open: the ticks stay with the project.
{
  const open = card({ members: [member("shop"), member("docs")] });
  const all = [project("shop", ["example-sites"]), project("docs", ["example-sites"]), project("blog")];
  const ticked = tick(open, tick(open, NO_EDITS, "docs", all), "blog", all);
  const moved = (items: any[]) => items.map((item) => (item.name === "shop" ? item : { ...item, key: `new:${item.name}` }));
  const now = card({ members: moved(open.members) });
  choices = projectChoices(now, moved(all), ticked);
  assert.deepEqual(chosenIds(choices), ["p_shop", "p_blog"]);
  assert.equal(changeLines(now, choices).leaving, "Leaving: docs. Its agents lose access now, but keep what they already read.");
  assert.deepEqual(tick(now, tick(now, ticked, "docs", moved(all)), "blog", moved(all)), NO_EDITS);
  // blog turns out to be a clone of app: one row now, and all of it joins.
  const clones = [...all.slice(0, 2), project("app", [], { projectIds: ["p_app", "p_blog"] })];
  assert.deepEqual(chosenIds(projectChoices(open, clones, ticked)), ["p_shop", "p_app", "p_blog"]);
  assert.deepEqual(tick(open, ticked, "app", clones).joined, [], "unticking it leaves nothing behind");
}

// Projects with one name show where they are.
const twins = [project("blog", [], { key: "key:1", rootPaths: ["/one/blog"], projectIds: ["p_1"] }), project("blog", [], { key: "key:2", rootPaths: ["/two/blog"], projectIds: ["p_2"] })];
choices = projectChoices(null, twins, NO_EDITS);
assert.deepEqual(choices.map((choice: any) => choice.hint), ["/one/blog", "/two/blog"]);
choices = projectChoices(null, twins, toggleProject(NO_EDITS, choices[1]));
assert.equal(changeLines(null, choices).joining, "New in this group: blog (/two/blog). Its agents will see every note you share here.");

// Missing and unclear members stay unless the user removes them.
const mixed = card({ members: [member("shop"), member("both", "unclear"), member("old", "missing")] });
const mixedPicker = [...picker, project("both", ["example-sites", "other"])];
choices = projectChoices(mixed, mixedPicker, NO_EDITS);
assert.deepEqual(chosenIds(choices), ["p_shop", "p_both", "p_old"]);
assert.equal(choices.filter((choice: any) => choice.name === "both").length, 1);
assert.equal(row(choices, "both").hint, "Also in Other group, so its agents get no shared notes");
assert.equal(format.countLine(mixed), "2 projects, 14 notes", "the same number as in the panel");
assert.deepEqual(format.memberProblems(mixed, mixedPicker), [
  "both: also in Other group, so its agents get no shared notes", "old: not in Paseo any more",
]);
edits = tick(mixed, tick(mixed, NO_EDITS, "both", mixedPicker), "old", mixedPicker);
choices = projectChoices(mixed, mixedPicker, edits);
assert.deepEqual(chosenIds(choices), ["p_shop"]);
assert.equal(row(choices, "both").hint, "After you save, its agents see the notes of Other group");
assert.equal(changeLines(mixed, choices).leaving, null, "their agents had no access to lose");
assert.deepEqual(format.reconnectTargets(choices).map((choice: any) => choice.name), ["blog", "app"]);

// The client context
const opened: unknown[] = [];
const client = (name: string): any => ({
  openSettings: (id: string) => void opened.push([name, id]),
  openPanel: (id: string, options: unknown) => void opened.push([name, id, options]),
});
assert.equal(host.openGroupsSettings(), false, "nothing to open with yet");
const forgetFirst = host.keepClient(client("first"));
const forgetSecond = host.keepClient(client("second"));
forgetFirst();
assert.equal(host.openGroupsSettings(), true, "an old cleanup leaves the new context alone");
assert.equal(host.openMemoryPanel("ws1"), true);
assert.deepEqual(opened, [["second", "groups"], ["second", "memory", { workspaceId: "ws1" }]]);
forgetSecond();
assert.equal(host.openMemoryPanel("ws1"), false);

// Through the real handlers
let listed = ["shop", "blog", "docs"].map((name) => ({
  projectId: `p_${name}`, projectKey: `host:srv_example:/work/${name}`, projectDisplayName: name, projectRootPath: `/work/${name}`,
}));
const context: any = { paseo: { projects: { list: async () => ({ projects: listed }) } } };
const list = async () => shared.listGroupsRpc.output.parse(await handlers.handleListGroups({}, context));
let current = await list();
edits = tick(null, { ...NO_EDITS, name: "Example sites" }, "shop", current.projects);
const create = { ...format.fieldValues(null, edits), projectIds: chosenIds(projectChoices(null, current.projects, edits)) };
assert.deepEqual(await handlers.handleCreateGroup(create, context), { status: "saved", id: "example-sites" });
const formCard = (current = await list()).groups[0];

// Another window adds blog while this one adds docs.
await handlers.handleEditGroup({ ...formCard, projectIds: ["p_shop", "p_blog"] }, context);
edits = tick(formCard, NO_EDITS, "docs", current.projects);
const send = (revision: string) => {
  const fresh = current.groups[0];
  const { name, about } = format.fieldValues(fresh, edits);
  return handlers.handleEditGroup(
    { id: fresh.id, revision, name, about, projectIds: chosenIds(projectChoices(fresh, current.projects, edits)) }, context,
  );
};
assert.equal((await send(formCard.revision)).status, "changed");
current = await list();
assert.equal((await send(formCard.revision)).status, "changed", "also after the list reloads by itself");
assert.equal((await send(current.groups[0].revision)).status, "saved");
current = await list();
assert.deepEqual(current.groups[0].members.map((item: any) => item.name), ["blog", "docs", "shop"]);

// A project leaves Paseo: renaming the group keeps it, and another project can take its place.
listed = [...listed.filter((item) => item.projectId !== "p_docs"), { projectId: "p_new", projectKey: "host:srv_example:/new", projectDisplayName: "new", projectRootPath: "/new" }];
current = await list();
edits = { ...NO_EDITS, name: "Sites" };
assert.equal((await send(current.groups[0].revision)).status, "saved");
current = await list();
choices = projectChoices(current.groups[0], current.projects, NO_EDITS);
assert.equal(row(choices, "docs").status, "missing");
const reconnected = await handlers.handleReconnectMember({
  id: "example-sites", revision: current.groups[0].revision,
  from: [...row(choices, "docs").projectIds], to: [...format.reconnectTargets(choices)[0].projectIds],
}, context);
assert.equal(reconnected.status, "saved");
assert.deepEqual((await list()).groups[0].members.map((item: any) => `${item.name} ${item.status}`), ["blog active", "new active", "shop active"]);

writeFileSync(groups.GROUPS_FILE, "{");
assert.deepEqual(await list(), { status: "unavailable", path: groups.GROUPS_FILE });

console.log("Groups screen tests passed.");
