// The whole way through the plugin entry: the update from 1.5.0, then sharing one note between two
// projects, and what is left after a project leaves and the group is deleted.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, root } from "./env";

// Check the upgrade fixture, including unchanged files and undo records from 1.5.0.
{
  const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(import.meta.dir, "update-case.ts")], { encoding: "utf8" });
  assert.equal(status, 0, stderr);
  const now = JSON.parse(stdout);
  const before = JSON.parse(readFileSync(path.join(import.meta.dir, "update-1.5.0.json"), "utf8"));
  for (const part of Object.keys(before)) assert.deepEqual(now[part], before[part], `${part}: upgrade fixture`);
  assert.deepEqual(Object.keys(now), Object.keys(before));
}

const store = await import(root + "/server/store.ts");
const contribute = (await import(root + "/index.server.ts")).default;
const rpcs = await import(root + "/shared/groups.ts");
const { getMemoryRpc, undoChangeRpc } = await import(root + "/shared/memory.ts");
const { draftOf, rowCanShare, rowEntry, shareForm } = await import(root + "/client/group-format.ts");
const { flushUsage } = await import(root + "/server/usage.ts");
checkDataRoot(store.DATA_ROOT);

const handlers = new Map<string, any>();
let hook: any;
contribute({
  handle: (contract: any, handler: any) => void handlers.set(contract.name, handler),
  registerSettings: () => ({ read: async () => ({ status: "ready", revision: "1", values: { savePolicy: "careful", backgroundAgents: true } }), subscribe: () => () => {} }),
  addHook: (name: string, handler: any) => {
    if (name === "agent.open.before") hook = handler;
    return () => {};
  },
} as any);

// The source project's own name is a marker too: agents in the other project never see who shares.
const project = (id: string, name: string) =>
  ({ projectId: `p_${id}`, projectKey: `host:srv_example:/work/${name}`, projectDisplayName: name, projectRootPath: `/work/${name}` });
const list = [project("source", "zqproject"), project("blog", "blog"), project("docs", "docs"), project("landing", "landing")];
const rows: any[] = [];
const paseo: any = {
  projects: { list: async () => ({ projects: list }) },
  workspaces: { ref: (ws: string) => ({ refresh: async () => list.find((item) => item.projectId === `p_${ws.slice(3)}`) ?? null }) },
  agents: { ref: () => ({ timeline: { append: async (item: any) => void rows.push(item.data) } }) },
};
const rpc = async (contract: any, input: any): Promise<any> =>
  contract.output.parse(await handlers.get(contract.name)(contract.input.parse(input), { paseo }));

interface Session {
  /** What Paseo adds to the system prompt. */
  prompt: string;
  call(name: "read" | "save" | "remove", input: any): Promise<{ text: string; isError?: boolean }>;
}
const open = async (id: string, agent: any = {}): Promise<Session> => {
  const request = { agentId: `agent-${id}`, workspaceId: `ws_${id}`, provider: "claude", cwd: `/work/${id}`, reason: "create", purpose: "interactive", background: false, tools: [], env: {} };
  const opened = await hook({ request: { ...request, ...(agent.provider ? { provider: agent.provider } : {}) } }, { paseo });
  const caller = { id: request.agentId, workspaceId: request.workspaceId, parentAgentId: null, provider: "claude", title: "Chat", cwd: request.cwd, background: false, metadata: {}, ...agent };
  return {
    prompt: opened.appendSystemPrompt.join("\n\n"),
    call: (name, input) => {
      const tool = opened.tools.find((item: any) => item.name === `project_memory_${name}`);
      return tool.execute(tool.input.parse(input), { agent: caller, paseo, signal: new AbortController().signal });
    },
  };
};

const GROUP = path.join(store.DATA_ROOT, "groups");
const files = (dir: string): Record<string, string> =>
  !existsSync(dir) ? {} : Object.fromEntries(
    (readdirSync(dir, { recursive: true }) as string[])
      .filter((name) => statSync(path.join(dir, name)).isFile())
      .map((name) => [name, readFileSync(path.join(dir, name), "utf8")]),
  );
/** Marker words in a text. Ids are in lower case, so the search ignores case. */
const MARKERS = ["zqclient", "zqhost", "zqbody", "zqdecision", "zqstatus", "zqagent", "zqchat", "zqproject"];
const markersIn = (text: string) => MARKERS.filter((word) => text.toLowerCase().includes(word));
const notFound = (id: string) => ({ isError: true, text: `No memory or decision "${id}" in this project. Call project_memory_read without arguments for the index.` });

// Everything an agent can ask without knowing an id, then every id of the source project, and guesses.
const SOURCE_IDS = ["zqclient-feed-times", "zqhost-logins", "zqstatus-move", "zqbody-cache", "d1"];
const GUESSES = ["example-sites/m1", "example-sites/m2", "example-sites/d1", "example-sites/zqclient-feed-times", "made-up/m1"];
const asks = [{}, { query: "feed" }, { query: "utc" }, { query: "shared" }, { type: "context" }, { type: "gotcha" }, { type: "status" }, { include_superseded: true }];
const everything = async (session: Session): Promise<string[]> => {
  const answers = [session.prompt];
  for (const input of asks) answers.push((await session.call("read", input)).text);
  // The answer to a search repeats the words, so leave that line out.
  for (const query of MARKERS) answers.push((await session.call("read", { query })).text.replace(`Matches for "${query}":`, ""));
  // A wrong id is repeated too.
  for (const id of [...SOURCE_IDS, ...GUESSES]) answers.push((await session.call("read", { id })).text.replaceAll(id, "ID"));
  return answers;
};

// Five notes in the source project, saved by an agent. Every field has its own marker.
const source = await open("source", { id: "zqagent-1", title: "zqchat about the feed" });
const entries = [
  { kind: "memory", title: "ZQclient feed times", type: "gotcha", description: "The ZQclient feed on ZQhost sends times in UTC", body: `Ask ZQbody before you change it. ${"The shop shows local time. ".repeat(8)}See [[zqhost-logins]] and [[d1]].` },
  { kind: "memory", title: "ZQhost logins", type: "context", description: "Logins for ZQhost are with ZQclient" },
  { kind: "memory", title: "ZQstatus move", type: "status", description: "ZQstatus: half of the move is done" },
  { kind: "memory", title: "ZQbody cache", type: "context", description: "ZQbody clears the cache on Mondays" },
  { kind: "decision", title: "ZQdecision on fonts", why: "ZQclient asked for it" },
];
for (const entry of entries) assert(!(await source.call("save", entry)).isError);
// blog has a note that will link to the shared one.
const blog = await open("blog");
const link = `${"The blog follows the shared note. ".repeat(8)}See [[example-sites/m1]].`;
await blog.call("save", { kind: "memory", title: "Own times", type: "context", description: "Posts show the day only", body: link });
await (await open("docs")).call("save", { kind: "decision", title: "Docs stay in one language" });

const before = { blog: await everything(await open("blog")), docs: await everything(await open("docs")) };
assert.deepEqual(markersIn(JSON.stringify(before)), [], "projects don't see each other's notes");
// The control for every check below: the same searches do find the markers where they belong. Only the
// files have the agent's id.
assert.deepEqual(markersIn((await everything(await open("source"))).join("\n")), MARKERS.filter((word) => word !== "zqagent"));
assert.deepEqual(markersIn(JSON.stringify(files(store.projectFolder({ key: list[0].projectKey, name: "" })))), MARKERS);

// The user makes a group and shares an edited copy of the first note, from its chat row.
assert.equal((await rpc(rpcs.createGroupRpc, { id: "example-sites", name: "Example sites", about: "Small sites", projectIds: ["p_source", "p_blog", "p_landing"] })).status, "saved");
{
  // A group without entries adds only its sentence to the prompt and to a plain read.
  const sentence = "Nothing shared yet. Only the user can share notes with this group. It's for stable facts that agents in all its projects need: how the projects relate, where things live, traps they share. If you find one, say so in the chat. Decisions and work in progress usually belong in the project itself.";
  const after = await everything(await open("blog"));
  const added = [`\n\n# Group memory: Example sites\nAbout: Small sites\n${sentence}`, `\n\nGroup memory: Example sites (shared notes, read only)\n${sentence}`];
  assert.equal(after.length, before.blog.length);
  assert(after[0].includes(added[0]) && after.some((answer) => answer.includes(added[1])), "the sentence is in the prompt and in a plain read");
  assert.deepEqual(after.map((answer) => added.reduce((text, extra) => text.replace(extra, ""), answer)), before.blog, "an empty group adds only its sentence");
  assert.deepEqual(markersIn(JSON.stringify(after)), [], "and no note from another project");
}
const at = { workspaceId: "ws_source", groupId: "example-sites" };
await source.call("save", { kind: "memory", updates: "zqclient-feed-times", description: "The ZQclient feed on ZQhost sends all times in UTC" });
const row = rows.at(-1);
assert(rowCanShare(row));
const form = shareForm(rowEntry(row.kind, row.entryId, await rpc(getMemoryRpc, { workspaceId: "ws_source" })));
{
  const unedited = await rpc(rpcs.checkGroupEntryRpc, { ...at, draft: draftOf({ ...form, scope: "all" }) });
  assert.equal(unedited.status, "refused");
  assert.match(unedited.message, /\[\[zqhost-logins\]\], \[\[d1\]\]/);
}
const edited = { ...form, title: "Feed times are UTC", summary: "The product feed sends times in UTC", body: "Convert them to the site's time zone.", scope: "some", applies: "sites with the product feed" };
const review = await rpc(rpcs.checkGroupEntryRpc, { ...at, draft: draftOf(edited) });
assert.equal(review.status, "ready");
assert.deepEqual(review.audience.projects.map((item: any) => item.name), ["blog", "landing", "zqproject"]);
const saved = await rpc(rpcs.saveGroupEntryRpc, { ...at, draft: review.draft, fingerprint: review.audience.fingerprint });
assert.deepEqual([saved.status, saved.item.entry.id], ["saved", "m1"]);

// A new session in the other project gets that text, and nothing else from the source project.
const member = await open("blog");
{
  const line = review.line.replace("/new]", "/m1]");
  const text = review.text.replace("/new]", "/m1]");
  assert(member.prompt.startsWith(`${before.blog[0]}\n\n# Group memory: Example sites\n`), "the project's own part is the same");
  assert(member.prompt.endsWith(`\nGotchas:\n${line}`), "one shared line");
  assert((await member.call("read", {})).text.includes("[example-sites/m1] Feed times are UTC: The product feed sends times in UTC"));
  assert((await member.call("read", { query: "feed" })).text.includes("[example-sites/m1]"));
  assert((await member.call("read", { id: "example-sites/m1" })).text.startsWith(text));
  assert((await member.call("read", { id: "own-times" })).text.includes("- [example-sites/m1] Feed times are UTC"));
  // Agents without the prompt get the same from the tools.
  const toolsOnly = await open("blog", { provider: "copilot" });
  assert.equal((await toolsOnly.call("read", { id: "example-sites/m1" })).text, (await member.call("read", { id: "example-sites/m1" })).text);
  assert.deepEqual(markersIn((await everything(member)).join("\n")), []);
  for (const id of SOURCE_IDS) assert.deepEqual(await member.call("read", { id }), notFound(id));
}
// The files: usage counts too, which only exist after the reads above.
await flushUsage();
{
  const all = files(GROUP);
  assert.deepEqual(Object.keys(all).sort(), ["example-sites/changes.json", "example-sites/memories/m1.md", "example-sites/usage.json"]);
  for (const [name, text] of Object.entries(all)) assert.deepEqual(markersIn(`${name}\n${text}`), [], name);
  assert(all["example-sites/memories/m1.md"].includes("Convert them to the site's time zone."));
  assert(!/by:|agent-|ws_|p_source/.test(JSON.stringify(all).replace(/\\?"by\\?": ?null/g, "")), "no author, agent, workspace or project");
}
// Outside the group: the same answers as before it existed.
assert.deepEqual(await everything(await open("docs")), before.docs);
for (const id of GUESSES) assert.deepEqual(await (await open("docs")).call("read", { id }), notFound(id));

// The source project gets it too, and its own copy is a separate note: deleting it changes nothing for the group.
{
  const session = await open("source");
  assert(session.prompt.includes("[example-sites/m1]") && session.prompt.includes("[zqclient-feed-times]"));
  assert(!(await session.call("remove", { id: "zqclient-feed-times" })).isError);
  assert((await session.call("read", { id: "example-sites/m1" })).text.startsWith("[example-sites/m1] Feed times are UTC"));
  const [change] = (await rpc(getMemoryRpc, { workspaceId: "ws_source" })).recent;
  assert.equal((await rpc(undoChangeRpc, { workspaceId: "ws_source", changeId: change.id })).undone, true);
}

// Another member gets a git remote, and later is removed and added again: still in the group.
const moved = { ...list[3], projectKey: "remote:example.com/example/landing" };
for (const next of [moved, { ...moved, projectId: "p_landing2" }]) {
  list[3] = next;
  await rpc(rpcs.listGroupsRpc, {});
  assert((await open(next.projectId.slice(2))).prompt.includes("[example-sites/m1]"), `${next.projectId}, ${next.projectKey}`);
}

// Leaving: the session that is already open loses access on its next read, and a new one gets nothing.
const { groups: [card] } = await rpc(rpcs.listGroupsRpc, {});
const fields = { name: card.name, about: card.about };
assert.equal((await rpc(rpcs.editGroupRpc, { id: card.id, ...fields, revision: card.revision, projectIds: ["p_source", "p_landing2"] })).status, "saved");
assert(member.prompt.includes("[example-sites/m1]"), "what an agent already read stays with it");
assert.deepEqual((await everything(member)).slice(1), before.blog.slice(1));
assert.deepEqual(await everything(await open("blog")), before.blog);
for (const id of GUESSES) assert.deepEqual(await member.call("read", { id }), notFound(id));
assert((await member.call("read", { id: "own-times" })).text.endsWith("- [example-sites/m1] (missing)"));
assert.equal((await rpc(rpcs.getWorkspaceGroupRpc, { workspaceId: "ws_blog" })).status, "none");
const last = await open("landing2");
assert(last.prompt.includes("[example-sites/m1]"), "the others keep it");

// Deleting: nobody has access, the files are gone, and the id is never given out again.
assert.deepEqual(await rpc(rpcs.deleteGroupRpc, { id: "example-sites" }), { status: "deleted", folderLeft: null });
assert.deepEqual(await last.call("read", { id: "example-sites/m1" }), notFound("example-sites/m1"));
assert(!(await open("landing2")).prompt.includes("Group memory"));
await flushUsage();
assert.deepEqual(files(GROUP), {}, "a late usage count doesn't bring the folder back");
assert.deepEqual(await rpc(rpcs.createGroupRpc, { id: "example-sites", ...fields, projectIds: ["p_blog"] }), {
  status: "refused", message: "This id is taken or was used before. Pick another one.",
});
// A new group with its own m1: the old reference still opens nothing.
assert.equal((await rpc(rpcs.createGroupRpc, { id: "new-sites", ...fields, projectIds: ["p_blog"] })).status, "saved");
const other = { workspaceId: "ws_blog", groupId: "new-sites" };
const draft = { kind: "memory", title: "Another note", description: "Not the old one", type: "context", body: "", applies: null };
const { audience } = await rpc(rpcs.checkGroupEntryRpc, { ...other, draft });
assert.equal((await rpc(rpcs.saveGroupEntryRpc, { ...other, draft, fingerprint: audience.fingerprint })).item.entry.id, "m1");
const rejoined = await open("blog");
assert(rejoined.prompt.includes("[new-sites/m1] Another note"));
assert.deepEqual(await rejoined.call("read", { id: "example-sites/m1" }), notFound("example-sites/m1"));
assert((await rejoined.call("read", { id: "own-times" })).text.endsWith("- [example-sites/m1] (missing)"));

console.log("Group end-to-end tests passed.");
process.exit();
