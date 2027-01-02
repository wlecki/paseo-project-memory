// The last checks before an agent is reopened, when something changes while they run. A reopen
// interrupts a turn, so in doubt there must be none.
import { execFileSync } from "node:child_process";
import { closeSync, constants, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { checkDataRoot, root } from "./env";
import { finish, step } from "./steps";

const store = await import(root + "/server/store.ts");
const groups = await import(root + "/server/groups.ts");
const refresh = await import(root + "/server/refresh.ts");
const { registerSessionHook } = await import(root + "/server/hook.ts");
checkDataRoot(store.DATA_ROOT);
console.log = ((log) => (...args: any[]) => void (String(args[0]).startsWith("[project-memory]") || log(...args)))(console.log);
console.error = () => {};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A check starts 3 s after a turn ends. */
const CHECKED = 3_500;
const user = { agentId: null, agentTitle: null, by: "user" };
const idle = { status: "idle", activeTurn: null, pendingPermissions: [] as string[] };

const item = (id: string, key = `k-${id}`) => ({ projectId: `p_${id}`, projectKey: key, projectDisplayName: id, projectRootPath: `/work/${id}` });
let list = ["plain", "shop", "blog", "docs"].map((id) => item(id));
let listCalls = 0;
const agents: Record<string, any> = {};
const reloads: string[] = [];
/** Runs while Paseo answers the question about background work. */
const during: Record<string, () => unknown> = {};
const paseo: any = {
  workspaces: { ref: (ws: string) => ({ refresh: async () => list.find((entry) => entry.projectId === `p_${ws.slice(3)}`) ?? null }) },
  projects: { list: async () => { listCalls += 1; return { projects: structuredClone(list) }; } },
  agents: { ref: (id: string) => ({
    refresh: async () => ({ agent: { id, ...agents[id].state } }),
    backgroundWork: { list: async () => { await during[id]?.(); return []; } },
    reload: async () => { reloads.push(id); await agents[id].open(); },
  }) },
};

const plugin = () => {
  const hooks: Record<string, any> = {};
  const server: any = { addHook: (name: string, hook: any) => { hooks[name] = hook; return () => {}; } };
  const settings: any = { read: async () => ({ status: "ready", revision: "1", values: { autoRefresh: true, savePolicy: "careful" } }) };
  const stops = [refresh.registerIdleRefresh(server, settings), registerSessionHook(server, settings)];
  const start = async (id: string, project: string, provider = "claude"): Promise<string[]> => {
    const request = { agentId: id, workspaceId: `ws_${project}`, provider, cwd: `/work/${project}`, reason: "create", purpose: "interactive", background: false, tools: [], env: {} };
    const open = async () => (await hooks["agent.open.before"]({ request }, { paseo }))?.appendSystemPrompt ?? [];
    agents[id] = { state: { ...idle, provider }, open };
    const parts = await open();
    await turnEnd(id);
    return parts;
  };
  const turnEnd = (id: string) => hooks["agent.turn.after"]({ agent: { id, parentAgentId: null } }, { paseo });
  return { start, turnEnd, stop: () => stops.forEach((stop) => stop()) };
};
let current = plugin();
const count = (id: string) => reloads.filter((entry) => entry === id).length;
const saveIn = (id: string, title: string) =>
  store.saveMemory({ key: `k-${id}`, name: id }, user, { title, description: "x", type: "context", force: true });
const note = (title: string) => ({ kind: "memory", type: "context", title, description: "x", body: "", applies: null });

await step("6: nothing is reopened when the agent changed during the background work check", async () => {
  const agentsHere = ["still", "turn", "permission", "replaced", "archived", "forgotten"];
  for (const id of agentsHere) await current.start(id, "plain");
  during.turn = () => { agents.turn.state = { ...idle, status: "running", activeTurn: { turnId: "t" } }; };
  during.permission = () => { agents.permission.state = { ...idle, pendingPermissions: ["ask"] }; };
  during.replaced = () => agents.replaced.open();
  during.archived = () => { agents.archived.state = { ...idle, archivedAt: "2027-01-10" }; };
  during.forgotten = () => refresh.forgetAgent("forgotten");
  await saveIn("plain", "A change");
  await sleep(CHECKED);
  assert.deepEqual(reloads, ["still"]);
  // The turn that started is the reason to wait, so its end checks again.
  during.turn = () => undefined;
  agents.turn.state = { ...idle };
  await current.turnEnd("turn");
  await sleep(CHECKED);
  assert.equal(count("turn"), 1);
  for (const id of agentsHere) refresh.forgetAgent(id);
});

await step("5: without groups, a check asks Paseo for no project list", async () => {
  await current.start("alone", "plain");
  const now = Date.now;
  const asked = listCalls;
  Date.now = () => now() + 60_000;
  await sleep(CHECKED);
  Date.now = now;
  assert.equal(listCalls, asked);
  refresh.forgetAgent("alone");
});

await step("named accounts keep their IDs and only reload under the same base", async () => {
  const bases: Record<string, string> = { writer: "pi", work: "claude", other: "codex", changed: "codex", moved: "claude", personal: "antigravity" };
  const ids = [...Object.keys(bases), "antigravity", "codex-acp"];
  let snapshots = 0;
  paseo.providers = { snapshot: async () => {
    snapshots++;
    return { entries: Object.entries(bases).map(([provider, base]) => ({ provider, extends: base, launchWrap: true })) };
  } };
  paseo.agents.list = async () => ({
    entries: ids.map((id) => ({ agent: { id, provider: id, workspaceId: "ws_plain", cwd: "/work/plain", status: "idle" } })),
    pageInfo: { hasMore: false },
  });
  for (const id of ids) await current.start(id, "plain", id + "/model");
  const project = { key: "k-plain", name: "plain" };
  const hashes = { project: refresh.sessionHash("writer"), group: "none" };
  snapshots = 0;
  const sessions = await refresh.openSessions(paseo, project, hashes);
  assert.equal(snapshots, 1, "one snapshot for the whole list");
  assert.deepEqual(sessions.map((s: any) => [s.provider, s.state]), ids.map((id) => [id, id === "codex-acp" ? "tools-only" : "current"]));
  await sleep(CHECKED);
  assert.equal(snapshots, 1, "turn ends with unchanged memory skip the catalog");

  bases.changed = "pi";
  agents.moved.state.provider = "work";
  const before = reloads.length;
  await saveIn("plain", "Updated memory");
  await sleep(CHECKED);
  assert.deepEqual(reloads.slice(before).sort(), ["other", "work", "writer"], "skip Antigravity, including named accounts");
  for (const id of ids) refresh.forgetAgent(id);
});

const projects = () => list.map((entry) => ({ projectId: entry.projectId, key: entry.projectKey, name: entry.projectDisplayName, rootPath: entry.projectRootPath }));
const sites = await groups.createGroup({ id: "example-sites", name: "Example sites", about: "", projectIds: ["p_shop", "p_blog"] }, projects());
await store.addGroupEntry(groups.groupRefOf(sites), note("Shared"));

await step("9: a session opened while the group list can't be read", async () => {
  const good = readFileSync(groups.GROUPS_FILE, "utf8");
  writeFileSync(groups.GROUPS_FILE, "{ nope");
  // docs is in no group, so it misses nothing. shop misses its notes.
  assert.equal((await current.start("outside", "docs")).length, 1);
  await current.start("inside", "shop");
  await sleep(CHECKED);
  assert.equal(count("outside") + count("inside"), 0, "a list that still can't be read changes nothing");
  writeFileSync(groups.GROUPS_FILE, good);
  for (const id of ["outside", "inside"]) await current.turnEnd(id);
  await sleep(CHECKED);
  assert.deepEqual([count("outside"), count("inside")], [0, 1]);
  for (const id of ["outside", "inside"]) refresh.forgetAgent(id);
});

await step("5: a check sees that the project has another key now", async () => {
  const other = await groups.createGroup({ id: "other-sites", name: "Other sites", about: "", projectIds: ["p_docs"] }, projects());
  await store.addGroupEntry(groups.groupRefOf(other), note("From the other group"));
  // plain is a clone of shop, so it's in shop's group.
  list = [item("plain", "k-shop"), ...list.slice(1)];
  await groups.updateMembers([], await groups.readGroups());
  const { listProjects } = await import(root + "/server/project.ts");
  await listProjects(paseo);
  assert.match((await current.start("clone", "plain")).join(), /Shared/);
  list = [item("plain", "k-docs"), ...list.slice(1)];
  await listProjects(paseo);
  await current.turnEnd("clone");
  await sleep(CHECKED);
  assert.equal(count("clone"), 1);
  assert.match((await agents.clone.open()).join(), /From the other group/);
  refresh.forgetAgent("clone");
});

await step("7: nothing is scheduled or reopened after the plugin unloads", async () => {
  refresh.setGroupSettleForTests(200);
  for (const id of ["first", "second", "third"]) await current.start(id, "shop");
  await sleep(CHECKED);
  const before = reloads.length;
  // The first check waits for Paseo while the others are queued behind it.
  let answer = () => {};
  during.first = () => new Promise<void>((resolve) => { answer = resolve; });
  await store.addGroupEntry(groups.groupRefOf(sites), note("Last"));
  await sleep(700);
  // Finds out which sessions are members only after the unload.
  const late = store.addGroupEntry(groups.groupRefOf(sites), note("Very last"));
  await late;
  current.stop();
  answer();
  await sleep(CHECKED);
  assert.deepEqual(reloads.slice(before), []);

  // A reload of the plugin starts again, and the old one stays quiet.
  during.first = () => undefined;
  const old = current;
  current = plugin();
  await old.turnEnd("second");
  await sleep(CHECKED);
  assert.deepEqual(reloads.slice(before), []);
  await current.start("fourth", "shop");
  await store.addGroupEntry(groups.groupRefOf(sites), note("After it"));
  await sleep(CHECKED);
  assert(count("fourth") === 1, "the new one works");
});

await step("sessions and cooldowns don't outlive the plugin", async () => {
  // fourth was reopened less than a minute ago.
  await current.start("idle", "shop");
  const before = reloads.length;
  current.stop();
  current = plugin();
  await saveIn("shop", "After the reload");
  await store.addGroupEntry(groups.groupRefOf(sites), note("After the reload"));
  await sleep(CHECKED);
  assert.deepEqual(reloads.slice(before), [], "no session is known before it opens again");
  await current.start("fourth", "shop");
  await saveIn("shop", "After the open");
  await sleep(CHECKED);
  assert.deepEqual(reloads.slice(before), ["fourth"]);
});

// A pipe stands in for a disk that hangs.
if (process.platform !== "win32") {
  await step("many changes in a group's folder while groups.json hangs", async () => {
    const good = readFileSync(groups.GROUPS_FILE, "utf8");
    await saveIn("docs", "Own note");
    rmSync(groups.GROUPS_FILE);
    execFileSync("mkfifo", [groups.GROUPS_FILE]);
    const folder = store.groupFolder("example-sites");
    for (let n = 0; n < 100; n += 1) {
      writeFileSync(`${folder}/memories/m${100 + n}.md`, "---\ntitle: By hand\n---\n");
      if (n % 10 === 0) await sleep(10);
    }
    await sleep(300);
    const started = performance.now();
    const parts = await current.start("late", "docs");
    const took = performance.now() - started;
    const write = openSync(groups.GROUPS_FILE, constants.O_WRONLY | constants.O_NONBLOCK);
    rmSync(groups.GROUPS_FILE);
    writeFileSync(groups.GROUPS_FILE, good);
    closeSync(write);
    assert.match(parts.join(), /Own note/);
    assert(took < 3_500, `took ${Math.round(took)} ms`);
  });
}

current.stop();
finish("Refresh safety");
