// What agents get from a group through the three tools, and what a project outside it can't find out.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, root } from "./env";

const store = await import(root + "/server/store.ts");
const groups = await import(root + "/server/groups.ts");
const tools = await import(root + "/server/tools.ts");
const { GROUP_RULES } = await import(root + "/server/group-text.ts");
const { settingsFor } = await import("./preview-env");
const groupPanel = (await import(root + "/server/group-handlers.ts")).makeGetWorkspaceGroupHandler(settingsFor("careful"));
const usage = await import(root + "/server/usage.ts");
const { linksIn } = await import(root + "/server/links.ts");
checkDataRoot(store.DATA_ROOT);

// Projects shop and blog will share a group. "outside" has none, "other" is in another group.
const names = ["shop", "blog", "outside", "other", "both"];
const listed = names.map((name) => ({ projectId: `p-${name}`, key: `remote:example.com/example/${name}`, name, rootPath: `/work/${name}` }));
const paseo: any = {
  workspaces: {
    ref: (id: string) => ({
      refresh: async () => {
        const project = listed.find((item) => `ws-${item.name}` === id)!;
        return { projectId: project.projectId, projectCustomName: null, projectDisplayName: project.name, projectRootPath: project.rootPath };
      },
    }),
  },
  projects: { list: async () => ({ projects: listed.map((item) => ({ projectId: item.projectId, projectKey: item.key, projectDisplayName: item.name, projectRootPath: item.rootPath })) }) },
  agents: { ref: () => ({ timeline: { append: async () => ({ seq: 1, epoch: "e" }) } }) },
};
const [read, save, remove] = tools.memoryTools;
const call = (tool: any, project: string, input: any, parentAgentId: string | null = null) =>
  tool.execute(tool.input.parse(input), {
    agent: { id: `agent-${project}`, workspaceId: `ws-${project}`, parentAgentId, provider: "codex", cwd: "/x", title: "Main", background: false, metadata: {} },
    paseo,
    signal: new AbortController().signal,
  });
const text = async (tool: any, project: string, input: any, parent?: string) => (await call(tool, project, input, parent)).text as string;
const bytes = (value: string) => Buffer.byteLength(value, "utf8");
const refOf = (name: string) => ({ key: listed.find((item) => item.name === name)!.key, name });
const notFound = (id: string) => ({ isError: true, text: `No memory or decision "${id}" in this project. Call project_memory_read without arguments for the index.` });
const REFUSED = {
  isError: true,
  text: 'Nothing was changed: an id with a "/" is a group entry, and only the user can change those. Tell the user in the chat what should change.',
};
const FAILED = "Group memory couldn't load, so this session has no shared notes. Project memory is not affected.";
const HEADING = "Group memory: Example sites (shared notes, read only)";
const note = (title: string, description: string, extra = {}) => ({ kind: "memory", title, description, type: "gotcha", body: "", applies: null, ...extra });
const decision = (title: string, why: string | null, extra = {}) => ({ kind: "decision", title, why, details: null, applies: null, ...extra });
/** Runs a task that logs errors on purpose. */
const quiet = async <T>(task: () => Promise<T>): Promise<T> => {
  const report = console.error;
  console.error = () => {};
  try {
    return await task();
  } finally {
    console.error = report;
  }
};

for (const name of names) {
  const result = await call(save, name, { kind: "decision", title: `Own choice of ${name}`, why: "settled here" });
  assert(!result.isError, result.text);
}
await call(save, "shop", { kind: "memory", title: "Deploy day", description: "Releases go out on Tuesday", type: "context" });

/**
 * Everything a project can ask, so the answers can be compared. The saved note is removed again.
 * Its id gets a number the second time, since the change log still has it.
 */
const queries = [{}, { query: "feed" }, { query: "images folder" }, { query: "example-sites" }, { query: "choice" }, { type: "status" }, { type: "gotcha" }, { include_superseded: true }];
async function answers(project: string): Promise<string[]> {
  const result: string[] = [];
  for (const input of queries) result.push(await text(read, project, input));
  const body = `${"Long body. ".repeat(20)}See [[example-sites/m1]].`;
  const saved = await text(save, project, { kind: "memory", title: "Feed times", description: "The product feed sends times in UTC", type: "gotcha", body });
  // The repeated save gets a longer id and a group can now add to the prompt size.
  const workspaceId = `ws-${project}`;
  const snapshot = await (await import(root + "/server/handlers.ts")).handleGet({ workspaceId }, { paseo });
  const group = await groupPanel({ workspaceId, projectKey: snapshot.project.key }, { paseo });
  const prompt = group.status === "member" ? group.budget : snapshot.budget;
  const sizes = `Prompt (careful) ${prompt.usedBytes}/12288 bytes. Stored ${snapshot.budget.storedBytes}/65536 bytes.`;
  assert(saved.includes(sizes), saved);
  result.push(saved.replace(sizes, ""), await text(remove, project, { id: /memory (\S+)/.exec(saved)![1] }));
  return result.map((item) => item.replace(/feed-times-\d/g, "feed-times"));
}
const before = { outside: await answers("outside"), shop: await answers("shop") };
assert(!existsSync(groups.GROUPS_FILE) && !existsSync(path.join(store.DATA_ROOT, "groups")), "no group files without a group");

// The groups and their entries.
const ids = (...of: string[]) => of.map((name) => `p-${name}`);
await groups.createGroup({ id: "example-sites", name: "Example sites", about: "Small sites built on the same template", projectIds: ids("shop", "blog") }, listed);
await groups.createGroup({ id: "other-sites", name: "Other sites", about: "", projectIds: ids("other") }, listed);
await groups.createGroup({ id: "old-sites", name: "Old sites", about: "", projectIds: [] }, listed);
// A group without entries adds its sentence to a plain read, and nothing else changes.
{
  const sentence = "Nothing shared yet. Only the user can share notes with this group. It's for stable facts that agents in all its projects need: how the projects relate, where things live, traps they share. If you find one, say so in the chat. Decisions and work in progress usually belong in the project itself.";
  const after = await answers("shop");
  assert.equal(after.length, before.shop.length);
  for (const [index, input] of queries.entries()) {
    const plain = !input.query && !input.type;
    const without = before.shop[index];
    const end = without.indexOf("\n\nPass `id`");
    const expected = plain ? `${without.slice(0, end)}\n\n${HEADING}\n${sentence}${without.slice(end)}` : without;
    assert.equal(after[index], expected, `empty group: ${JSON.stringify(input)}`);
    assert(!after[index].includes(GROUP_RULES), "no rules without entries");
  }
  assert.deepEqual(after.slice(queries.length), before.shop.slice(queries.length));
  assert.equal(after[0].replace(`\n\n${HEADING}\n${sentence}`, ""), before.shop[0], "only the group's part is new");
  assert.deepEqual(await answers("outside"), before.outside, "a project outside it is not told");
}

const site = { groupId: "example-sites", name: "Example sites" };
const add = (id: string, draft: any) => groups.withGroup(id, (ref: any) => store.addGroupEntry(ref, draft));
await add("example-sites", note("Feed times are UTC", "The product feed sends times in UTC, so convert them before you show them", { body: "Use the time zone from the site's settings, not the server's.", applies: "sites that use the product feed" }));
await add("example-sites", note("Staging logins", "Staging sites use the same login page as production", { type: "context" }));
await add("example-sites", decision("Keep shared images in one folder", "the build copies only that folder"));
await add("example-sites", decision("Load fonts from our own server", "the sites must work without third-party requests", { details: "See [[d1]].", applies: "sites with the new theme" }));
await add("other-sites", decision("Marker of the other group", "the product feed is elsewhere"));
await add("old-sites", note("Feed of old sites", "The product feed sends times in UTC"));
// Deleted, but its folder stayed on disk.
const oldFolder = store.groupFolder("old-sites");
renameSync(oldFolder, `${oldFolder}-kept`);
await groups.deleteGroup("old-sites");
renameSync(`${oldFolder}-kept`, oldFolder);
// "both" is in two groups by key and id, so it's unclear.
{
  const file = JSON.parse(readFileSync(groups.GROUPS_FILE, "utf8"));
  file.groups[0].members.push({ projectId: "p-both", projectKey: "host:a:/b", name: "both" });
  file.groups[1].members.push({ projectId: "p-x", projectKey: refOf("both").key, name: "both" });
  writeFileSync(groups.GROUPS_FILE, JSON.stringify(file));
  assert.equal((await groups.groupFor({ ...refOf("both"), projectId: "p-both" })).status, "unclear");
}

// A plain read: the project first, then the group, then the usage text with the rules for group entries.
{
  const plain = await text(read, "shop", {});
  const today = new Date();
  const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const part = [
    HEADING,
    "Context:",
    `- [example-sites/m2] Staging logins: Staging sites use the same login page as production (updated ${date})`,
    "Gotchas:",
    `- [example-sites/m1] Feed times are UTC: The product feed sends times in UTC, so convert them before you show them (applies to: sites that use the product feed) (+ details) (updated ${date})`,
    "Decisions, newest first:",
    `- [example-sites/d2] ${date}: Load fonts from our own server (applies to: sites with the new theme) (+ details)`,
    "  why: the sites must work without third-party requests",
    `- [example-sites/d1] ${date}: Keep shared images in one folder`,
    "  why: the build copies only that folder",
  ].join("\n");
  const [without] = before.shop;
  const end = without.indexOf("\n\nPass `id`");
  assert.equal(plain, `${without.slice(0, end)}\n\n${part}${without.slice(end)}\n\n${GROUP_RULES}`);
  assert.equal(await text(read, "shop", {}, "parent"), plain, "a subagent reads the same");
  assert.equal(bytes(GROUP_RULES), 501);
  assert.equal(bytes(HEADING), 53);
  assert.equal(bytes(read.description), 616);
  assert.match(read.description, /shorten or omit entries/);
  assert.equal(bytes(read.input.shape.id.description), 76);
  assert.equal(read.title, "Read memory");
}

// Filters and search.
{
  assert.equal(await text(read, "shop", { type: "status" }), before.shop[5], "no status notes in a group");
  const gotchas = await text(read, "shop", { type: "gotcha" });
  assert(gotchas.includes("[example-sites/m1]") && !gotchas.includes("[example-sites/m2]") && !gotchas.includes("/d1]") && !gotchas.includes(GROUP_RULES));
  const found = async (query: string) => [...(await text(read, "shop", { query })).matchAll(/^- \[([^\]]+)\]/gm)].map((match) => match[1]);
  assert.deepEqual(await found("product feed"), ["example-sites/m1"]);
  assert.deepEqual(await found("IMAGES folder"), ["example-sites/d1"]);
  assert.deepEqual(await found("login fonts"), [], "every word has to match");
  assert.deepEqual(await found("sites"), ["example-sites/m2", "example-sites/m1", "example-sites/d2"], "the group's id doesn't match every entry");
  assert.deepEqual(await found("tuesday"), ["deploy-day"]);
  const onlyGroup = await text(read, "shop", { query: "feed" });
  assert(onlyGroup.includes(HEADING) && !onlyGroup.includes("(nothing found)"));
  const nothing = await text(read, "shop", { query: "zebra" });
  assert(nothing.includes("(nothing found)") && !nothing.includes("Group memory"));
}

// One entry by id.
{
  const raw = path.join(store.groupFolder("example-sites"), "memories/m1.md");
  writeFileSync(raw, readFileSync(raw, "utf8").replace(/^(updated|created): .*$/gm, "$1: 2027-01-12"));
  const opened = await call(read, "shop", { id: " example-sites/m1 " });
  const expected = [
    "[example-sites/m1] Feed times are UTC",
    "type: gotcha, updated: 2027-01-12, created: 2027-01-12",
    "group: Example sites, applies to: sites that use the product feed",
    "description: The product feed sends times in UTC, so convert them before you show them",
    "",
    "Use the time zone from the site's settings, not the server's.",
  ].join("\n");
  assert.deepEqual(opened, { text: expected });
  assert.equal(bytes(expected), 308);
  assert.deepEqual(await call(read, "blog", { id: "example-sites/m1" }, "parent"), { text: expected }, "subagent in another member project");

  // d1 of the project and d1 of the group don't mix, also in links.
  const own = await text(read, "shop", { id: "d1" });
  assert(own.startsWith("[d1] Own choice of shop\n") && !own.includes("Example sites"));
  assert.match(await text(read, "shop", { id: "example-sites/d1" }), /^\[example-sites\/d1\] Keep shared images in one folder\nwhy: the build copies only that folder\n[\d-]+\ngroup: Example sites$/);
  const linking = await text(read, "shop", { id: "example-sites/d2" });
  assert(linking.endsWith("\n\nSee [[d1]].") && !linking.includes("Own choice"), "a group's text never links into the project");
  assert(!own.includes("Linked from"));

  // A number only the own group has.
  const pointer = await call(read, "shop", { id: "d2" });
  assert.deepEqual(pointer, { isError: true, text: 'No memory or decision "d2" in this project. The group has example-sites/d2.' });
  assert.equal(bytes(pointer.text), 75);
  assert.deepEqual(await call(read, "shop", { id: "m1" }), { isError: true, text: 'No memory or decision "m1" in this project. The group has example-sites/m1.' });
  assert.deepEqual(await call(read, "shop", { id: "d9" }), notFound("d9"));
}

// Outside the group: the same answers as before any group existed, for every question.
const guesses = [
  "example-sites/d1", "example-sites/m1", "example-sites/d99", "example-sites/d01", "old-sites/m1", "made-up/d1", "a/b/c", "/", "/d1",
  "example-sites/", "../example-sites/d1", "example-sites/../example-sites/d1", "Example-Sites/d1", "example-sites/decisions.md", `${"x".repeat(30)}/d1`,
];
assert.deepEqual(await answers("outside"), before.outside);
for (const id of [...guesses, "m1", "d2"]) assert.deepEqual(await call(read, "outside", { id }), notFound(id), `outside ${id}`);
for (const id of guesses) assert.deepEqual(await call(read, "other", { id }), notFound(id), `other ${id}`);
assert.deepEqual(await call(read, "other", { id: "d2" }), notFound("d2"), "never names another group's entry");
assert.equal(bytes(notFound("other-sites/d1").text), 113);
for (const id of [...guesses, "other-sites/d1"].filter((id) => !["example-sites/d1", "example-sites/m1"].includes(id))) {
  assert.deepEqual(await call(read, "shop", { id }), notFound(id), `shop ${id}`);
}
for (const input of queries) assert(!(await text(read, "other", input)).includes("[example-sites/"));
assert((await text(read, "other", { query: "feed" })).includes("Other sites"));
// Unclear: like no group at all.
assert.equal(await text(read, "both", {}), before.outside[0].replaceAll("outside", "both"));
assert.deepEqual(await call(read, "both", { id: "example-sites/d1" }), notFound("example-sites/d1"));

// Save and remove refuse by the shape of the id, for everyone, and nothing changes.
{
  const files = () => ["decisions.md", "changes.json", "memories/m1.md"].map((name) => readFileSync(path.join(store.groupFolder("example-sites"), name), "utf8"));
  const kept = files();
  assert.equal(bytes(REFUSED.text), 137);
  for (const project of ["shop", "outside", "other", "both"]) {
    for (const id of [...guesses, "other-sites/d1"]) {
      assert.deepEqual(await call(remove, project, { id }), REFUSED);
      assert.deepEqual(await call(save, project, { kind: "memory", updates: id, description: "x" }), REFUSED);
      assert.deepEqual(await call(save, project, { kind: "decision", updates: id, why: "x" }), REFUSED);
      assert.deepEqual(await call(save, project, { kind: "decision", title: "New", supersedes: ["d1", id] }), REFUSED);
    }
  }
  // Before any lookup: it also answers when Paseo can't say which project this is.
  const lost = { agent: { id: "a", workspaceId: null, parentAgentId: null, provider: "codex", title: null }, paseo: {} };
  assert.deepEqual(await remove.execute({ id: "example-sites/d1" }, lost), REFUSED);
  assert.deepEqual(await save.execute({ kind: "memory", updates: "made-up/d1" }, lost), REFUSED);
  assert.deepEqual(files(), kept);

  // An id without "/" never reaches the group, also when only the group has that number.
  assert.deepEqual(await call(remove, "shop", { id: "d2" }), { isError: true, text: "Decision d2 does not exist." });
  assert.deepEqual(await call(save, "shop", { kind: "decision", updates: "d2", why: "x" }), { isError: true, text: "Decision d2 does not exist." });
  assert.deepEqual(files(), kept);

  const invalid = (field: string, id: string) => ({ isError: true, text: `${field}: "${id}" is not a valid id. Read the index for current ids.` });
  assert.equal(bytes(invalid("updates", "Foo").text), 65);
  const own = await text(read, "shop", {});
  for (const id of ["Foo", "", " d1", "a--b", "x".repeat(61), "x".repeat(90)]) {
    assert.deepEqual(await call(save, "shop", { kind: "memory", title: "A title", description: "Text", type: "context", updates: id }), invalid("updates", id));
    assert.deepEqual(await call(save, "shop", { kind: "decision", title: "A title", updates: id }), invalid("updates", id));
    assert.deepEqual(await call(save, "shop", { kind: "decision", title: "A title", supersedes: [id] }), invalid("supersedes", id));
    assert.deepEqual(await call(remove, "shop", { id }), invalid("id", id));
  }
  assert.equal(await text(read, "shop", {}), own, "nothing was saved");
  for (const tool of [read, remove]) assert(!tool.input.safeParse({ id: "x".repeat(91) }).success);
  assert.match(await text(remove, "shop", { id: "d1" }, "parent"), /Only the agent talking to the user/);
}

// Links from project notes to group entries.
{
  assert.deepEqual(linksIn("[[example-sites/d1]] [[a/b/c]] [[x/d01]] [[Some/Path]] [[d3]] [[bin/sh]]"), ["example-sites/d1", "d3"]);
  const body = `${"Long body. ".repeat(20)}Follows [[example-sites/d1]] and [[example-sites/m1]], not [[other-sites/d1]] or [[example-sites/d9]].`;
  const saved = await text(save, "shop", { kind: "memory", title: "Picture rules", description: "Product photos are cropped square", type: "context", body });
  assert(saved.includes("point to nothing in this project: [[other-sites/d1]], [[example-sites/d9]]."), saved);
  const opened = await text(read, "shop", { id: "picture-rules" });
  assert(opened.endsWith([
    "Links:",
    "- [example-sites/d1] Keep shared images in one folder (why: the build copies only that folder)",
    "- [example-sites/m1] Feed times are UTC: The product feed sends times in UTC, so convert them before you show them (applies to: sites that use the product feed)",
    "- [other-sites/d1] (missing)",
    "- [example-sites/d9] (missing)",
  ].join("\n")), opened);
  assert((await text(read, "shop", { id: "example-sites/d1" })).endsWith("\n\nLinked from:\n- [picture-rules] Picture rules: Product photos are cropped square"));
  assert(!(await text(read, "blog", { id: "example-sites/d1" })).includes("Linked from"), "another member's notes stay there");
  const outside = await text(save, "outside", { kind: "memory", title: "Picture rules", description: "Product photos are cropped square", type: "context", body });
  assert(outside.includes("[[example-sites/d1]], [[example-sites/m1]], [[other-sites/d1]], [[example-sites/d9]]."));
  const missing = await text(read, "outside", { id: "picture-rules" });
  assert.equal(missing.match(/\(missing\)/g)!.length, 4);
}

// The hint about a similar group entry.
{
  const hint = "Hint: the group already has [example-sites/d1] Keep shared images in one folder. If this project just follows it, remove this entry. If it differs here, say how in the text.";
  assert.equal(bytes(hint), 173);
  const choice = { kind: "decision", title: "Shared images stay in one folder", why: "the build copies that folder" };
  for (const [project, expected] of [["blog", true], ["outside", false], ["other", false], ["both", false]] as const) {
    const result = await call(save, project, choice);
    assert(!result.isError && result.text.startsWith("Recorded decision d2."));
    assert.equal(result.text.split("\n").includes(hint), expected, project);
    assert.equal(result.text.includes("the group already has"), expected, project);
  }
  const asNote = { kind: "memory", title: "Image folder", description: "Keep shared images in one folder, the build copies it", type: "context" };
  assert((await text(save, "blog", asNote)).includes(hint), "a note that repeats a decision");
  assert(!(await text(save, "blog", { ...asNote, title: "Image work", type: "status" })).includes("the group already has"), "status notes are the project's own");
  assert((await text(save, "blog", { kind: "memory", updates: "image-folder", description: "Keep shared images in one folder, the build copies that" })).includes(hint));
  assert(!(await text(save, "blog", { kind: "memory", updates: "image-folder" })).includes("the group already has"), "confirming a note");
  assert(!(await text(save, "blog", { kind: "memory", title: "Lunch", description: "The kitchen closes at two", type: "context" })).includes("the group already has"));
}

// A group that can't be loaded: the project's answer is complete, with one line about the group.
const folder = store.groupFolder("example-sites");
const checkFailed = async () => {
  const plain = await text(read, "shop", {});
  assert(plain.includes(`\n\n${FAILED}\n\nPass \`id\``) && plain.includes("Own choice of shop") && !plain.includes("Example sites") && !plain.includes(GROUP_RULES));
  const search = await text(read, "shop", { query: "zebra" });
  assert(search.includes("(nothing found)") && search.includes(FAILED));
  // One answer for every id with a "/", whether it's in the group or not.
  for (const id of ["example-sites/d1", "example-sites/d99", "other-sites/d1", "made-up/d1"]) {
    const { text: expected } = notFound(id);
    assert.deepEqual(await call(read, "shop", { id }), { isError: true, text: `${expected}\n${FAILED}` });
  }
  assert.deepEqual(await call(read, "shop", { id: "d2" }), notFound("d2"));
  assert((await text(read, "shop", { id: "d1" })).startsWith("[d1] Own choice"));
  assert.equal((await text(read, "outside", {})).includes(FAILED), false);
};
assert.equal(bytes(FAILED), 96);
{
  const file = path.join(folder, "decisions.md");
  const source = readFileSync(file, "utf8");
  appendFileSync(file, "x".repeat(store.MAX_FILE_BYTES));
  await quiet(checkFailed);
  const saved = await quiet(() => text(save, "shop", { kind: "memory", updates: "picture-rules", body: `${"Other body. ".repeat(20)}[[example-sites/d1]] [[other-sites/d1]]` }));
  assert(saved.startsWith("Updated memory picture-rules") && saved.includes("in this project: [[other-sites/d1]]."), "no false hint about the own group: " + saved);
  writeFileSync(file, source);
}
{
  // Nobody writes to this pipe, so reading it hangs.
  const pipe = path.join(folder, "memories/m50.md");
  assert.equal(spawnSync("mkfifo", [pipe]).status, 0);
  const start = Date.now();
  const plain = await quiet(() => text(read, "shop", {}));
  const took = Date.now() - start;
  assert(plain.includes(FAILED) && plain.includes("Own choice of shop"));
  assert(took >= 1_900 && took < 4_000, `took ${took} ms`);
  writeFileSync(pipe, "");
  rmSync(pipe);
}
{
  const source = readFileSync(groups.GROUPS_FILE, "utf8");
  writeFileSync(groups.GROUPS_FILE, "{broken");
  const plain = await text(read, "shop", {});
  assert(!plain.includes("Group memory") && plain.includes("Own choice of shop"), "unreadable groups.json: no group and no extra line");
  assert.deepEqual(await call(read, "shop", { id: "example-sites/d1" }), notFound("example-sites/d1"));
  assert.deepEqual(await call(read, "shop", { id: "d2" }), notFound("d2"));
  writeFileSync(groups.GROUPS_FILE, source);
}

// Leaving takes effect on the next call, and old references open nothing.
const stays = { name: "Example sites", about: "" };
assert((await text(read, "blog", {})).includes(HEADING));
await groups.editGroup("example-sites", { ...stays, projectIds: ids("shop") }, listed);
await usage.flushUsage();
const counts = readFileSync(path.join(folder, "usage.json"), "utf8");
assert(!(await text(read, "blog", {})).includes("Group memory"));
assert((await text(read, "blog", { query: "login" })).includes("(nothing found)"));
for (const id of ["example-sites/d1", "example-sites/m2", "m1"]) assert.deepEqual(await call(read, "blog", { id }), notFound(id));
await text(read, "outside", { query: "feed" });
await call(read, "outside", { id: "example-sites/m1" });
await usage.flushUsage();
assert.equal(readFileSync(path.join(folder, "usage.json"), "utf8"), counts, "only members are counted");
const alike = await text(save, "blog", { kind: "memory", title: "Image place", description: "Keep shared images in one folder, the build copies it", type: "context", new: true });
assert(alike.startsWith("Saved memory image-place") && !alike.includes("the group already has"), alike);
assert((await text(read, "shop", {})).includes(HEADING), "the others keep access");
await groups.deleteGroup("example-sites");
assert(!existsSync(store.groupFolder("example-sites")));
assert.deepEqual(await call(read, "shop", { id: "example-sites/d1" }), notFound("example-sites/d1"));
assert((await text(read, "shop", { id: "picture-rules" })).includes("- [example-sites/d1] (missing)"));
await assert.rejects(groups.createGroup({ id: site.groupId, ...stays, projectIds: ids("shop") }, listed), /taken or was used before/);

console.log("Group access tests passed.");
process.exit();
