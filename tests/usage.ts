// The counts in a group's usage.json.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, root } from "./env";

const store = await import(root + "/server/store.ts");
const groups = await import(root + "/server/groups.ts");
const usage = await import(root + "/server/usage.ts");
const tools = await import(root + "/server/tools.ts");
const { today } = await import(root + "/server/format.ts");
checkDataRoot(store.DATA_ROOT);

const shop = { projectId: "p1", key: "remote:example.com/example/shop", name: "shop", rootPath: "/work/shop" };
const paseo: any = {
  workspaces: { ref: () => ({ refresh: async () => ({ projectId: "p1", projectCustomName: null, projectDisplayName: "shop", projectRootPath: shop.rootPath }) }) },
  projects: { list: async () => ({ projects: [{ projectId: "p1", projectKey: shop.key }] }) },
};
const read = async (input: any) =>
  (await tools.readMemoryTool.execute(tools.readMemoryTool.input.parse(input), { agent: { id: "a", workspaceId: "ws1", provider: "codex", title: "Marker chat" }, paseo } as any)).text;
const note = (title: string) => ({ kind: "memory", title, description: `About ${title}`, type: "gotcha", body: "", applies: null });
const quiet = async (task: () => Promise<unknown>) => {
  const report = console.error;
  let count = 0;
  console.error = () => void (count += 1);
  await task().finally(() => void (console.error = report));
  return count;
};

const make = (id: string, projectIds: string[] = []) => groups.createGroup({ id, name: id, about: "", projectIds }, [shop]);
await make("example-sites", ["p1"]);
const file = path.join(store.groupFolder("example-sites"), "usage.json");
const saved = () => JSON.parse(readFileSync(file, "utf8"));
const add = (title: string) => groups.withGroup("example-sites", (ref: any) => store.addGroupEntry(ref, note(title)));

// No entries yet: nothing is written, so the folder still appears with the first entry.
assert.equal(await usage.readUsage("example-sites"), null);
usage.countNewChat("example-sites");
await usage.flushUsage();
assert(!existsSync(store.groupFolder("example-sites")));

for (const title of ["Feed times", "Feed names", "Logins"]) await add(title);
// Only an id counts as opened, and only a search as found.
await read({});
await read({ type: "gotcha" });
await read({ id: "example-sites/m9" });
await read({ id: "m1" });
await usage.flushUsage();
assert(!existsSync(file));
await read({ id: "example-sites/m1" });
await read({ id: "example-sites/m1" });
await read({ query: "feed marker-search" });
await read({ query: "feed" });
usage.countNewChat("example-sites");
assert(!existsSync(file), "writes wait");
assert.deepEqual(await usage.readUsage("example-sites"), {
  since: today(),
  newChats: 1,
  entries: { m1: { opened: 2, found: 1, last: today() }, m2: { opened: 0, found: 1, last: today() } },
  opened: 2,
  found: 2,
}, "waiting counts show");
await usage.flushUsage();
assert.deepEqual(saved(), {
  version: 1,
  since: today(),
  newChats: 1,
  entries: { m1: { opened: 2, found: 1, last: today() }, m2: { opened: 0, found: 1, last: today() } },
});
assert(!/marker|shop/i.test(readFileSync(file, "utf8")), "only counts");

// Later counts are added, and entries that are gone are dropped.
writeFileSync(file, JSON.stringify({ ...saved(), since: "2027-01-12", entries: { ...saved().entries, m1: { opened: 4, found: 1, last: "2027-01-12" } } }));
await read({ id: "example-sites/m1" });
await read({ id: "example-sites/m2" });
await groups.withGroup("example-sites", (ref: any) => store.removeEntry(ref, { agentId: null, agentTitle: null, by: "" }, "memory", "m2"));
assert.deepEqual(await usage.readUsage("example-sites"), {
  since: "2027-01-12",
  newChats: 1,
  entries: { m1: { opened: 5, found: 1, last: today() } },
  opened: 5,
  found: 1,
});
usage.countNewChat("example-sites");
await usage.flushUsage();
assert.deepEqual(saved(), { version: 1, since: "2027-01-12", newChats: 2, entries: { m1: { opened: 5, found: 1, last: today() } } });

// An unreadable file starts over.
for (const text of ["{broken", JSON.stringify({ version: 2 }), JSON.stringify({ version: 1, since: "x", newChats: -1, entries: {} })]) {
  writeFileSync(file, text);
  usage.countNewChat("example-sites");
  assert.equal(await quiet(() => usage.flushUsage()), 1);
  assert.deepEqual(saved(), { version: 1, since: today(), newChats: 1, entries: {} });
}

// Reads don't wait for the groups lock, which a write needs.
{
  let release = () => {};
  const held = groups.withGroup("example-sites", () => new Promise<void>((resolve) => (release = resolve)));
  assert((await read({ id: "example-sites/m1" })).startsWith("[example-sites/m1]"));
  const flush = usage.flushUsage();
  assert((await read({ query: "logins" })).includes("[example-sites/m3]"));
  release();
  await Promise.all([held, flush]);
  await usage.flushUsage();
  assert.deepEqual(Object.keys(saved().entries).sort(), ["m1", "m3"]);
}

// A failed write is only logged.
rmSync(file);
mkdirSync(file);
usage.countNewChat("example-sites");
assert((await quiet(() => usage.flushUsage())) >= 1);
rmSync(file, { recursive: true });

// Counts for a deleted or made-up group are dropped, and the folder doesn't come back.
await read({ id: "example-sites/m1" });
await groups.deleteGroup("example-sites");
for (const id of ["made-up", "../shop", ""]) usage.countNewChat(id);
assert.equal(await quiet(() => usage.flushUsage()), 0);
assert(!existsSync(store.groupFolder("example-sites")) && !existsSync(path.join(store.DATA_ROOT, "groups/made-up")));

// Without a flush they are written after a few seconds.
await make("later");
await groups.withGroup("later", (ref: any) => store.addGroupEntry(ref, note("One")));
usage.countNewChat("later");
await Bun.sleep(5_300);
assert.equal((await usage.readUsage("later")).newChats, 1);
assert(existsSync(path.join(store.groupFolder("later"), "usage.json")));

console.log("Usage tests passed.");
