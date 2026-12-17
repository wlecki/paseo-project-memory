import { readFileSync, writeFileSync } from "node:fs";
import { checkDataRoot, root } from "./env";
const store = await import(root + "/server/store.ts");
const hook = await import(root + "/server/hook.ts");
const refresh = await import(root + "/server/refresh.ts");
const tools = await import(root + "/server/tools.ts");
const format = await import(root + "/server/format.ts");
checkDataRoot(store.DATA_ROOT);
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const hooks: Record<string, any> = {};
let autoRefresh = true;
const server = { addHook: (n: string, h: any) => { hooks[n] = h; return () => {}; } };
const settings = { read: async () => ({ status: "ready", revision: "1", values: { autoRefresh, savePolicy: "careful" } }), subscribe: () => () => {} };
// The watcher starts before the project folder exists.
refresh.registerIdleRefresh(server as any, settings as any);
hook.registerSessionHook(server as any, settings as any);
await sleep(200);

const KEY = "host:test-host:/work/paseo";
const CWD = "/work/paseo";
const listed = (projectId: string, projectKey: string, projectDisplayName: string) => ({ projectId, projectKey, projectDisplayName, projectCustomName: null, projectRootPath: CWD });
const projects: Record<string, any> = {
  wks_test: listed("p1", KEY, "Paseo"),
  wks_shop: listed("p2", "host:test-host:/work/shop", "shop"),
  wks_blog: listed("p3", "host:test-host:/work/blog", "blog"),
  wks_docs: listed("p4", "host:test-host:/work/docs", "docs"),
};
const state: Record<string, any> = {};
const reloads: string[] = [];
const paseo: any = {
  workspaces: { ref: (ws: string) => ({ refresh: async () => projects[ws] }) },
  projects: { list: async () => ({ projects: Object.values(projects) }) },
  agents: { ref: (id: string) => ({
    refresh: async () => ({ agent: { id, ...state[id] } }),
    backgroundWork: { list: async () => Array(state[id]?.bg ?? 0).fill({ id: "shell:1" }) },
    reload: async () => { reloads.push(id); await open(id); return null; },
    timeline: { append: async () => ({ seq: 1, epoch: "e" }) },
  }) },
};
const req = (id: string) => ({ agentId: id, workspaceId: state[id].ws ?? "wks_test", provider: "claude", cwd: CWD, reason: "create", purpose: "interactive", title: id, background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {} });
const open = (id: string) => hooks["agent.open.before"]({ request: req(id) }, { paseo, signal: new AbortController().signal });
const turnEnd = (id: string, parent: string | null = null) => hooks["agent.turn.after"]({ agent: { id, parentAgentId: parent }, turnId: "x", outcome: { kind: "completed" } }, { paseo });
const idle = { status: "idle", activeTurn: null, pendingPermissions: [], bg: 0 };
const project = { key: KEY, name: "Paseo" };
const user = { agentId: null, agentTitle: null, by: "user" };

// A status memory that will age out; written by hand with a date 6 days ago.
const folder = store.projectFolder(project);
await store.saveMemory(project, user, { title: "Migration status", description: "halfway", type: "status", body: "step 2", force: true });
const f = `${folder}/memories/migration-status.md`;
writeFileSync(f, readFileSync(f, "utf8").replace(/updated: \S+/, `updated: ${format.today(new Date(Date.now() - 6 * 86400000))}`));

state.idleA = { ...idle };
state.writerD = { ...idle, status: "running", activeTurn: { turnId: "t" } };
state.childF = { ...idle };
for (const id of ["idleA", "writerD", "childF"]) await open(id);
await turnEnd("idleA");
await turnEnd("childF", "idleA");
const hashBefore = refresh.sessionHash("idleA");
ok(!!hashBefore, "session recorded");
// Only time passes: hash has no time input, so no reload on the next turn end.
await turnEnd("idleA");
await sleep(3500);
ok(reloads.length === 0, "no reload without a content change");
ok(refresh.contentHash(await store.loadDoc(project)) === hashBefore, "hash unchanged");

// Writer saves through the tool: idle agent reloaded, writer not, child not.
const res = await tools.saveMemoryTool.execute({ kind: "decision", title: "Typecheck before reload", why: "caught bugs" },
  { agent: { id: "writerD", workspaceId: "wks_test", parentAgentId: null, provider: "claude", cwd: CWD, title: "D", background: false, metadata: {} }, paseo, signal: new AbortController().signal });
ok(!res.isError, "writer saved");
await sleep(3500);
ok(reloads.includes("idleA"), "idle agent reloaded after change");
ok(!reloads.includes("writerD") && !reloads.includes("childF"), "writer and child not reloaded");
state.writerD = { ...idle };
await turnEnd("writerD");
await sleep(3500);
ok(!reloads.includes("writerD"), "writer current after own write (markFresh)");

// Hand edit of a memory file (folder created after the watcher started) refreshes an idle agent.
state.idleB = { ...idle };
await open("idleB");
await turnEnd("idleB");
writeFileSync(f, readFileSync(f, "utf8").replace("halfway", "almost done"));
await sleep(16500);
ok(reloads.includes("idleB"), "hand edit in memories/ picked up by the recursive watch");

// --- groups: shop and blog are in one, docs isn't
{
  const groups = await import(root + "/server/groups.ts");
  const list = Object.values(projects).map((p) => ({ projectId: p.projectId, key: p.projectKey, name: p.projectDisplayName, rootPath: CWD }));
  const note = (title: string) => ({ kind: "memory", type: "context", title, description: "x", body: "", applies: null });
  const start = async (id: string, ws: string) => { state[id] = { ...idle, ws }; await open(id); await turnEnd(id); };
  const count = (id: string) => reloads.filter((item) => item === id).length;
  const SETTLE = 1_000;
  refresh.setGroupSettleForTests(SETTLE);
  const group = await groups.createGroup({ id: "example-sites", name: "Example sites", about: "", projectIds: ["p2", "p3"] }, list);
  const ref = groups.groupRefOf(group);
  await store.addGroupEntry(ref, note("First"));

  // An own save moves only the project's hash, so the agent stays current.
  await start("ownSave", "wks_shop");
  state.ownSave = { ...state.ownSave, status: "running" };
  const saved = await tools.saveMemoryTool.execute({ kind: "decision", title: "Use one font" },
    { agent: { id: "ownSave", workspaceId: "wks_shop", parentAgentId: null, provider: "claude", cwd: CWD, title: "S", background: false, metadata: {} }, paseo, signal: new AbortController().signal });
  ok(!saved.isError, "own save in a group's project");
  state.ownSave = { ...state.ownSave, status: "idle" };
  await turnEnd("ownSave");
  await sleep(3500);
  ok(count("ownSave") === 0, "own save in a group's project doesn't reopen the agent");

  // Several shared notes: one reopen for each member, none outside.
  for (const [id, ws] of [["shopA", "wks_shop"], ["blogA", "wks_blog"], ["docsA", "wks_docs"]]) await start(id, ws);
  await sleep(3200);
  for (const title of ["Second", "Third", "Fourth"]) { await store.addGroupEntry(ref, note(title)); await sleep(SETTLE / 4); }
  ok(count("shopA") === 0, "a group change waits");
  await sleep(SETTLE + 700);
  ok(count("shopA") === 1 && count("blogA") === 1 && count("docsA") === 0, "a group change reopens each member once, and nobody else: " + reloads.join(", "));

  // The wait for a group change doesn't delay a check for the project's own memory.
  await start("shopB", "wks_shop");
  await sleep(3200);
  refresh.setGroupSettleForTests(60_000);
  await store.saveMemory({ key: projects.wks_shop.projectKey, name: "shop" }, user, { title: "Shop note", description: "x", type: "context", force: true });
  await store.addGroupEntry(ref, note("Fifth"));
  await sleep(3500);
  ok(count("shopB") === 1, "a project change still takes 3 s");
  refresh.setGroupSettleForTests(SETTLE);

  // A failed check after a group change is only logged.
  {
    const problems: string[] = [];
    const unhandled: unknown[] = [];
    const report = console.error;
    const onUnhandled = (error: unknown) => void unhandled.push(error);
    process.on("unhandledRejection", onUnhandled);
    console.error = (...args: any[]) => void problems.push(args.map(String).join(" "));
    refresh.recordInjection(paseo, "broken", "wks_shop", { name: "shop", get key() { throw new Error("no key"); } } as any, "claude", "x");
    await store.addGroupEntry(ref, note("While broken"));
    await sleep(300);
    refresh.forgetAgent("broken");
    console.error = report;
    process.off("unhandledRejection", onUnhandled);
    ok(problems.some((text) => /refresh check for group example-sites failed.*no key/s.test(text)) && !unhandled.length, "a failed check is logged: " + problems.join(" | "));
    await sleep(SETTLE + 700);
  }

  // Stored members and the group's own folder reading the same: nothing to reopen.
  await start("blogB", "wks_blog");
  await start("shopC", "wks_shop");
  await start("docsB", "wks_docs");
  await sleep(3200);
  const raw = JSON.parse(readFileSync(groups.GROUPS_FILE, "utf8"));
  raw.groups[0].members[0].name = "renamed";
  writeFileSync(groups.GROUPS_FILE, JSON.stringify(raw));
  await sleep(SETTLE + 700);
  ok(count("blogB") + count("shopC") + count("docsB") === 0, "a change that agents don't see reopens nobody");

  // A list that can't be read right now reopens nobody: that would only take the notes away.
  const good = readFileSync(groups.GROUPS_FILE, "utf8");
  writeFileSync(groups.GROUPS_FILE, "{ nope");
  await sleep(SETTLE + 700);
  ok(count("blogB") + count("shopC") === 0, "an unreadable list reopens nobody");
  await start("healed", "wks_shop");
  await turnEnd("healed");
  await sleep(3500);
  ok(count("healed") === 0, "a session that opened with the error doesn't loop");
  writeFileSync(groups.GROUPS_FILE, good);
  await sleep(SETTLE + 700);
  ok(count("healed") === 1 && count("shopC") === 0, "it reopens when the list is back, the others don't");

  // Leaving reopens the project's agents, joining too.
  await groups.editGroup("example-sites", { name: "Example sites", about: "", projectIds: ["p3", "p4"] }, list);
  await sleep(SETTLE + 700);
  ok(count("shopC") === 1 && count("docsB") === 1 && count("blogB") === 0, "leaving and joining reopen that project's agents only: " + reloads.join(", "));

  // A hand edit in the group's folder, seen by the file watcher.
  await start("docsC", "wks_docs");
  await start("shopD", "wks_shop");
  await sleep(3200);
  const file = `${store.groupFolder("example-sites")}/memories/m1.md`;
  writeFileSync(file, readFileSync(file, "utf8").replace("description: x", "description: edited"));
  await sleep(SETTLE + 700);
  ok(count("docsC") === 1 && count("shopD") === 0, "a hand edit of a group note reopens the members");
}

// Toggle off
autoRefresh = false;
state.idleE = { ...idle };
await open("idleE");
await turnEnd("idleE");
await store.saveMemory(project, user, { title: "Another note", description: "x", type: "context", force: true });
await sleep(3500);
ok(!reloads.includes("idleE"), "toggle off: no refresh");
state.offGroup = { ...idle, ws: "wks_docs" };
await open("offGroup");
await turnEnd("offGroup");
await store.addGroupEntry({ groupId: "example-sites", name: "Example sites" }, { kind: "decision", title: "Off", why: null, details: null, applies: null });
await sleep(3500);
ok(!reloads.includes("offGroup"), "toggle off: no refresh for groups either");
console.log("reloads:", reloads.join(", "));
console.log(`refresh: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
process.exit();
