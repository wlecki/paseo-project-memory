// The group section, the share dialog and the chat row: their texts and steps, with results from the
// real handlers where it matters. How they look can't be tested here.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { checkDataRoot, root } from "./env";

const store = await import(root + "/server/store.ts");
const groups = await import(root + "/server/groups.ts");
const handlers = await import(root + "/server/group-handlers.ts");
const settings: any = { read: async () => ({ status: "ready", revision: "1", values: { savePolicy: "careful" } }), subscribe: () => () => {} };
const getWorkspaceGroup = handlers.makeGetWorkspaceGroupHandler(settings);
const memoryHandlers = await import(root + "/server/handlers.ts");
const { memoryTools: [, save, remove] } = await import(root + "/server/tools.ts");
const { timelineRowData } = await import(root + "/shared/memory.ts");
const { entryVersion } = await import(root + "/shared/groups.ts");
const ui = await import(root + "/client/group-format.ts");
checkDataRoot(store.DATA_ROOT);

// Project lists and counts.
const project = (name: string, ...rootPaths: string[]) => ({ key: `key:${name}:${rootPaths.join()}`, name, rootPaths });
const shop = project("shop", "/work/shop");
const blog = project("blog", "/work/blog");
assert.equal(ui.seeText([shop]), "1 project sees these notes.");
assert.equal(ui.seeText([shop, blog]), "2 projects see these notes.");
assert.equal(ui.stopSeeingText([shop]), "1 project stops seeing it.");
assert.equal(ui.stopSeeingText([shop, blog]), "2 projects stop seeing it.");
assert.equal(ui.willSeeText([shop]), "1 project will see it: shop");
assert.equal(ui.willSeeText([shop, blog]), "2 projects will see it: shop, blog");
assert.deepEqual(ui.projectLabels([shop, blog, project("shop", "/old/shop", "/new/shop"), project("shop")]), [
  "shop (/work/shop)", "blog", "shop (/old/shop, /new/shop)", "shop (not in Paseo any more)",
]);
assert.equal(ui.fitText(undefined), null);
assert.equal(ui.fitText({ shown: 14, total: 14 }), null);
assert.equal(ui.fitText({ shown: 0, total: 0 }), null);
assert.equal(ui.fitText({ shown: 11, total: 14 }), "11 of 14 notes fit in the prompt. Agents find the other 3 only with the read tool.");
assert.equal(ui.fitText({ shown: 0, total: 9 }), "0 of 9 notes fit in the prompt. Agents find them only with the read tool.");
assert.equal(ui.fitText({ shown: 0, total: 1 }), "0 of 1 note fits in the prompt. Agents find it only with the read tool.");
assert.equal(ui.noGroupText({ status: "none" }), "Not in a group. Groups share notes between projects.");
assert.equal(ui.noGroupText({ status: "unavailable", path: "/x/groups.json" }), "The group list can't be read, so no project gets shared notes: /x/groups.json");

// Forms: nothing about the source comes along, and nothing is preselected for "applies".
const memory = { id: "feed", type: "gotcha", title: "Feed", description: "In UTC", body: "Body", updated: "2026-01-02", created: "2026-01-01", by: "MARKER" };
const decision = { id: "d1", title: "Fonts", why: null, details: null, date: "2026-01-02", by: "MARKER", supersedes: [], supersededBy: null };
const note = { kind: "memory", entry: memory };
assert.deepEqual(ui.shareForm(note), { kind: "memory", title: "Feed", summary: "In UTC", type: "gotcha", body: "Body", scope: null, applies: "" });
assert.equal(ui.shareForm({ kind: "decision", entry: decision }).scope, null);
assert.equal(ui.EMPTY_FORM.scope, null);
assert.equal(ui.editForm(note).scope, "all");
assert.deepEqual([ui.editForm({ kind: "memory", entry: { ...memory, applies: "shops" } })].map((form: any) => [form.scope, form.applies]), [["some", "shops"]]);

const form = ui.shareForm(note);
assert.equal(ui.canReview(form), false);
assert.equal(ui.draftOf(form), null);
assert.equal(ui.canReview({ ...form, scope: "all" }), true);
assert.equal(ui.canReview({ ...form, scope: "some", applies: "  " }), false);
assert.equal(ui.canReview({ ...form, scope: "all", title: " " }), false);
assert.equal(ui.canReview({ ...form, scope: "all", summary: "" }), false);
assert.equal(ui.canReview({ ...form, kind: "decision", scope: "all", summary: "" }), true);
// Text typed for "Only some" isn't sent after switching back.
assert.equal(ui.draftOf({ ...form, scope: "all", applies: "shops" }).applies, null);
assert.deepEqual(ui.draftOf({ ...form, kind: "decision", scope: "some", applies: "shops", summary: " ", body: "" }), {
  kind: "decision", title: "Feed", why: null, details: null, applies: "shops",
});

// What can be shared.
assert.equal(ui.canShareEntry(note), true);
assert.equal(ui.canShareEntry({ kind: "memory", entry: { ...memory, type: "status" } }), false);
assert.equal(ui.canShareEntry({ kind: "decision", entry: { ...decision, supersededBy: "d2" } }), false);
const entries = { memories: [memory, { ...memory, id: "now", type: "status" }], decisions: [decision, { ...decision, id: "d2", supersededBy: "d3" }] };
assert.deepEqual(ui.rowEntry("memory", "feed", entries), note);
assert.equal(ui.rowEntry("memory", "gone", entries), "This memory no longer exists.");
assert.equal(ui.rowEntry("decision", "d9", entries), "This decision no longer exists.");
assert.equal(typeof ui.rowEntry("memory", "now", entries), "string");
assert.equal(typeof ui.rowEntry("decision", "d2", entries), "string");
assert.equal(ui.entryMeta("example-sites", { kind: "memory", entry: { ...memory, id: "m1", applies: "shops" } }), "example-sites/m1 · gotcha · applies to: shops");

// The draft stays after closing. Without changes, the entry's current text is better.
{
  const start = ui.startDialog(form, "v1");
  const fresh = { ...form, title: "Changed elsewhere" };
  assert.equal(ui.reopenDialog(undefined, form, "v1").form, form);
  assert.deepEqual(ui.reopenDialog(start, fresh, "v2"), ui.startDialog(fresh, "v2"));
  const typed = { ...start, form: { ...form, title: "Mine" }, step: "review", problem: "x" };
  // It keeps the version it was typed over, so the next check sees that the entry changed.
  assert.deepEqual(ui.reopenDialog(typed, fresh, "v2"), { ...typed, step: "text", problem: null, review: null, version: "v1" });
  assert.equal(ui.reopenDialog({ ...start, erase: true }, fresh, "v2").erase, true);
  assert.equal(ui.reopenDialog({ ...typed, step: "done" }, fresh, "v2").form, fresh);
  const saving = { ...typed, busy: "saving" };
  assert.equal(ui.reopenDialog(saving, fresh, "v2"), saving);
}

// The whole way through the real handlers.
const entry = (projectId: string, name: string) =>
  ({ projectId, projectKey: `remote:example.com/example/${name}`, projectDisplayName: name, projectRootPath: `/work/${name}` });
let list = [entry("p_shop", "shop"), entry("p_blog", "blog"), entry("p_docs", "docs")];
const rows: any[] = [];
const paseo: any = {
  projects: { list: async () => ({ projects: list }) },
  workspaces: { ref: (id: string) => ({ refresh: async () => list.find((item) => `ws_${item.projectId.slice(2)}` === id) ?? null }) },
  agents: { ref: () => ({ timeline: { append: async (item: any) => rows.push(item.data) } }) },
};
const tool = (which: any, workspaceId: string, input: any) =>
  which.execute(which.input.parse(input), { agent: { id: "agent", workspaceId, parentAgentId: null, title: "Test", provider: "codex" }, paseo });

// Rows without a group are the same as before groups, and looking for one makes no files.
await tool(save, "ws_shop", { kind: "memory", title: "Before", type: "context", description: "No group yet" });
assert(!("canShare" in rows.at(-1)) && !existsSync(groups.GROUPS_FILE));
assert.equal(ui.rowCanShare(timelineRowData.parse(rows.at(-1))), false);

const created = await handlers.handleCreateGroup({ id: "example-sites", name: "Example sites", about: "", projectIds: ["p_shop", "p_blog"] }, { paseo });
assert.equal(created.status, "saved");
const at = { workspaceId: "ws_shop", groupId: "example-sites" };

// Neither a stale request nor a change during measurement can return the previous group's notes.
{
  const input = { workspaceId: "ws_shop", projectKey: list[0].projectKey };
  await assert.rejects(getWorkspaceGroup({ ...input, projectKey: "previous" }, { paseo }), /another project/);
  const duringSwitch = handlers.makeGetWorkspaceGroupHandler({
    ...settings,
    read: async () => {
      list[0].projectKey = "replacement";
      await memoryHandlers.handleGet({ workspaceId: input.workspaceId }, { paseo });
      return settings.read();
    },
  });
  await assert.rejects(duringSwitch(input, { paseo }), /another project/);
  list[0].projectKey = input.projectKey;
  assert.equal((await getWorkspaceGroup(input, { paseo })).status, "member");
}

// Chat rows.
{
  await tool(save, "ws_shop", { kind: "memory", title: "Feed times", type: "gotcha", description: "The feed sends UTC" });
  const row = rows.at(-1);
  assert.equal(row.canShare, true);
  assert.equal(ui.rowCanShare(timelineRowData.parse(row)), true);
  assert(!JSON.stringify(row).includes("example-sites") && !JSON.stringify(row).includes("Example sites"));
  assert(!readFileSync(store.projectFolder({ key: list[0].projectKey, name: "shop" }) + "/changes.json", "utf8").includes("example-sites"));
  // An edit to a status note hides the button again.
  const edited = { workspaceId: "ws_shop", id: row.entryId, title: "Feed times", description: "Now a status", type: "status", body: "" };
  await memoryHandlers.handleUpdateMemory({ ...edited, fromChangeId: row.changeId }, { paseo });
  assert.equal(rows.at(-1).memoryType, "status");
  assert.equal(ui.rowCanShare(rows.at(-1)), false);

  await tool(save, "ws_shop", { kind: "decision", title: "Load fonts from our own server" });
  assert.equal(rows.at(-1).canShare, true);
  await tool(save, "ws_shop", { kind: "memory", title: "Deploy state", type: "status", description: "Half done" });
  assert(!("canShare" in rows.at(-1)));
  await tool(remove, "ws_shop", { id: "deploy-state" });
  await tool(remove, "ws_shop", { id: "d1" });
  assert(!("canShare" in rows.at(-1)));
  await tool(save, "ws_docs", { kind: "memory", title: "Other", type: "context", description: "Not in the group" });
  assert(!("canShare" in rows.at(-1)));
}

const check = (state: any, extra = {}) => handlers.handleCheckGroupEntry({ ...at, draft: ui.draftOf(state.form), version: state.version, ...extra }, { paseo });
const send = (state: any, extra = {}) =>
  handlers.handleSaveGroupEntry({ ...at, draft: state.review.draft, version: state.version, fingerprint: state.review.audience.fingerprint, erase: false, ...extra }, { paseo });

// Share, while a project joins.
{
  let state = ui.startDialog({ ...form, title: " Feed  times ", scope: "all" });
  state = ui.afterCheck({ ...state, busy: "checking" }, await check(state));
  assert.deepEqual([state.step, state.busy, state.problem, state.review.draft.title], ["review", null, null, "Feed times"]);
  assert.equal(ui.willSeeText(state.review.audience.projects), "2 projects will see it: blog, shop");

  const { groups: [card] } = await handlers.handleListGroups({}, { paseo });
  await handlers.handleEditGroup({ id: card.id, revision: card.revision, name: card.name, about: "", projectIds: ["p_shop", "p_blog", "p_docs"] }, { paseo });
  state = ui.afterSave(state, "share", at.groupId, await send(state));
  assert.deepEqual([state.step, state.saved, state.problem], ["review", null, "The list of projects changed. Check it again before you share."]);
  assert.equal(ui.willSeeText(state.review.audience.projects), "3 projects will see it: blog, docs, shop");

  state = ui.afterSave(state, "share", at.groupId, await send(state));
  assert.deepEqual([state.step, state.problem, state.saved], ["done", null, { ref: "example-sites/m1", undoSaved: true, notErased: [] }]);
  assert.deepEqual(ui.savedText("share", state.saved), { text: "Shared as example-sites/m1", warning: false });
}

// Something similar, a refusal, and a project that isn't in the group.
{
  const state = ui.startDialog({ ...form, title: "Feed times", scope: "all" });
  assert.equal(ui.afterCheck(state, await check(state)).review.similar.entry.id, "m1");
  const linked = ui.startDialog({ ...form, body: "See [[d3]]", scope: "all" });
  const refused = ui.afterCheck(linked, await check(linked));
  assert.deepEqual([refused.step, refused.form, refused.problem], [
    "text", linked.form, "Links to this project's notes don't work in the group: [[d3]]. Write what it says instead.",
  ]);
  const left = await check(state, { groupId: "other-sites" });
  assert.equal(ui.afterCheck(state, left).problem, "This project isn't in that group any more. Nothing was saved.");
  assert.equal(ui.afterSave(state, "add", at.groupId, left).problem, "This project isn't in that group any more. Nothing was saved.");
}

// The entry changes in another window while the dialog is open.
{
  const CHANGED = "This entry changed since you opened it. Check the current text before you save.";
  const load = () => getWorkspaceGroup({ workspaceId: "ws_shop" }, { paseo });
  const itemIn = (group: any): any => ({ kind: "memory", entry: group.notes.memories.find((item: any) => item.id === "m1") });
  const elsewhere = async (title: string) => {
    let other = ui.startDialog({ ...ui.editForm(itemIn(await load())), title }, entryVersion(itemIn(await load())));
    other = ui.afterCheck(other, await check(other, { id: "m1" }));
    return send(other, { id: "m1" });
  };
  const before = await load();
  const opened = itemIn(before);
  const start = ui.startDialog(ui.editForm(opened), entryVersion(opened));
  const mine = { ...start.form, body: "Mine" };
  let state = ui.afterCheck({ ...start, form: mine }, await check({ ...start, form: mine }, { id: "m1" }));
  assert.equal(state.step, "review");
  const saved = await elsewhere("Feed hours");

  // Between the review and the save. The text stays, and the next press is another review.
  state = ui.afterSave({ ...state, busy: "saving" }, "edit", at.groupId, await send(state, { id: "m1" }));
  assert.deepEqual([state.step, state.busy, state.problem, state.review, state.form], ["text", null, CHANGED, null, mine]);
  assert.equal(state.current.entry.title, "Feed hours");
  assert.equal(ui.currentText(state.current), "Feed hours\nIn UTC\n\nBody");
  // Closed without looking: the current text is still there when it opens again.
  const reopened = ui.reopenDialog(state, ui.editForm(saved.item), entryVersion(saved.item));
  assert.deepEqual([reopened.form, reopened.current], [mine, state.current]);
  // Before a review too, also for a draft that was kept after Cancel.
  await elsewhere("Feed time zone");
  const kept = ui.reopenDialog({ ...start, form: mine }, ui.editForm(itemIn(await load())), entryVersion(itemIn(await load())));
  state = ui.afterCheck(kept, await check(kept, { id: "m1" }));
  assert.deepEqual([state.step, state.problem, state.form, state.current.entry.title], ["text", CHANGED, mine, "Feed time zone"]);
  // The user either saves their own text after that, or takes the current one.
  assert.equal((await check(state, { id: "m1" })).status, "ready");
  const loaded = ui.loadCurrent(state);
  assert.deepEqual([loaded.form, loaded.version, loaded.current, loaded.problem], [ui.editForm(state.current), state.version, null, null]);
  assert.equal((await check(loaded, { id: "m1" })).status, "ready");
  const other = { ...loaded.form, title: "Something newer" };
  assert.deepEqual(ui.reopenDialog(loaded, other, "v3").form, other, "nothing typed since then");

  // The panel's list has the saved text right away, so Edit doesn't open the old one.
  const cached = ui.withSaved(before, at.groupId, saved.item);
  assert.deepEqual(cached.notes.memories, [saved.item.entry]);
  assert.equal(before.notes.memories[0].title, "Feed times", "the old data isn't changed in place");
  assert.deepEqual(ui.withSaved(before, at.groupId, { kind: "decision", entry: decision }).notes.decisions, [decision]);
  for (const other of [undefined, { status: "none" }, { ...before, group: { ...before.group, id: "other-sites" } }, { ...before, notes: { status: "failed", reason: "x" } }]) {
    assert.equal(ui.withSaved(other, at.groupId, saved.item), other);
  }

  // Delete: the same check, and then the dialog has the current entry.
  let deleting = ui.startDelete(opened, before.audience);
  const result = await handlers.handleDeleteGroupEntry({ ...at, id: "m1", version: entryVersion(deleting.item), fingerprint: before.audience.fingerprint, erase: true }, { paseo });
  deleting = ui.afterDelete(deleting, "example-sites/m1", result);
  assert.deepEqual([deleting.problem, deleting.item.entry.title, deleting.message], [
    "This entry changed since you opened it. Check the current text before you delete it.", "Feed time zone", null,
  ]);

  // Gone meanwhile.
  const gone = { status: "entry-changed", current: null };
  state = ui.afterSave({ ...state, form: mine }, "edit", at.groupId, gone);
  assert.deepEqual([state.step, state.problem, state.form, state.current], ["text", "This entry was deleted meanwhile. Nothing was saved.", mine, null]);
  assert.equal(ui.afterCheck(start, gone).problem, "This entry was deleted meanwhile. Nothing was saved.");
  assert.equal(ui.afterDelete(deleting, "example-sites/m1", gone).problem, "This entry was deleted meanwhile. There is nothing left to delete.");
}

// Deleting the original of a decision that replaced others would make those active again.
assert.equal(ui.keepsOriginalText(note), null);
assert.equal(ui.keepsOriginalText({ kind: "decision", entry: decision }), null);
assert.equal(ui.keepsOriginalText({ kind: "decision", entry: { ...decision, id: "d2", supersedes: ["d1"] } }), "The original stays, because it replaced d1.");
assert.equal(ui.keepsOriginalText({ kind: "decision", entry: { ...decision, id: "d3", supersedes: ["d1", "d2"] } }), "The original stays, because it replaced d1, d2.");

// "The list of projects changed" goes away with the first load after the user could read it.
{
  const notice = { fingerprint: "new", at: 10_000 };
  assert.equal(ui.noticeAfterLoad(null, "new", 20_000), null);
  // The new list is put into the same data, and the server often announces that change right after.
  assert.equal(ui.noticeAfterLoad(notice, "new", 10_000), notice);
  assert.equal(ui.noticeAfterLoad(notice, "new", 11_000), notice);
  assert.equal(ui.noticeAfterLoad(notice, "new", 20_000), null);
  // Another change: that list is new to the user too.
  assert.deepEqual(ui.noticeAfterLoad(notice, "newer", 20_000), { fingerprint: "newer", at: 20_000 });
  assert.equal(ui.noticeAfterLoad(notice, undefined, 20_000), null, "no group any more");
}

// Delete with an old list, then with the new one.
{
  const group = await getWorkspaceGroup({ workspaceId: "ws_shop" }, { paseo });
  const item = { kind: "memory", entry: group.notes.memories[0] };
  let state = ui.startDelete(item, { ...group.audience, fingerprint: "old" });
  const send = () =>
    handlers.handleDeleteGroupEntry({ ...at, id: "m1", version: entryVersion(state.item), fingerprint: state.audience.fingerprint, erase: false }, { paseo });
  state = ui.afterDelete(state, "example-sites/m1", await send());
  assert.deepEqual([state.problem, state.message], ["The list of projects changed. Check it again before you delete.", null]);
  state = ui.afterDelete(state, "example-sites/m1", await send());
  assert.deepEqual([state.problem, state.message], [null, { text: "Deleted example-sites/m1. Undo it under Recent group changes.", warning: false }]);
}

// Results that need more than a short message.
{
  const start = ui.startDelete(note, { projects: [], fingerprint: "x" });
  const erased = { ...start, erase: true };
  assert.deepEqual(ui.afterDelete(erased, "g/m1", { status: "deleted", notErased: [] }).message, { text: "Deleted g/m1 and its old text.", warning: false });
  const kept = ui.afterDelete(erased, "g/m1", { status: "deleted", notErased: ["/a"] });
  assert.deepEqual([kept.message, kept.notErased], [null, ["/a"]]);
  assert.equal(ui.afterDelete(start, "g/m1", { status: "deleted", undoSaved: false, notErased: [] }).message.warning, true);
  assert.match(ui.notErasedText(["/a"]), /in this file:$/);
  assert.match(ui.notErasedText(["/a", "/b"]), /in these files:$/);
  assert.equal(ui.savedText("edit", { ref: "g/m1", undoSaved: false, notErased: [] }).warning, true);
  assert.match(ui.savedText("edit", { ref: "g/m1", undoSaved: true, notErased: ["/a"] }).text, /\/a$/);
}

console.log("Group panel tests passed.");
