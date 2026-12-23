// Workspaces without a project (Paseo 0.22), workspaces Paseo doesn't list, and lookups that fail.
// None of them may get memory, a storage key or a folder, and projects must keep theirs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, root } from "./env";
import { finish, step } from "./steps";

const store = await import(root + "/server/store.ts");
const format = await import(root + "/server/format.ts");
const groups = await import(root + "/server/groups.ts");
const { NoProjectError, listProjects, newestOf, resolveCurrentProject, resolveProject } = await import(root + "/server/project.ts");
const contribute = (await import(root + "/index.server.ts")).default;
const { loadGroup } = await import(root + "/server/group-load.ts");
const handlers = await import(root + "/server/handlers.ts");
const groupHandlers = await import(root + "/server/group-handlers.ts");
const tools = await import(root + "/server/tools.ts");
const { CLAUDE_MEMORY_ENV } = await import(root + "/server/hook.ts");
const shared = await import(root + "/shared/memory.ts");
const { shownMemory, unavailableReason, unavailableText } = await import(root + "/client/unavailable.ts");
const { memoryQueryKey } = await import(root + "/client/query.ts");
checkDataRoot(store.DATA_ROOT);

const opened: string[] = [];
handlers.setLauncherForTests((target: string) => void opened.push(target));

const errors: string[] = [];
const logs: string[] = [];
console.error = (...args: any[]) => void errors.push(args.map(String).join(" "));
const realLog = console.log;
console.log = (...args: any[]) => {
  const line = args.map(String).join(" ");
  if (line.startsWith("[project-memory]")) logs.push(line);
  else realLog(line);
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Keys, names and folders that 2.0.0 gave these projects. They must never change.
const GOLDEN = {
  shop: { key: "remote:example.com/acme/shop", name: "shop", folder: "example.com_acme_shop-7555e4c509" },
  blog: { key: "host:srv_example:/work/blog", name: "Blog site", folder: "srv_example_work_blog-abd52769a5" },
  docs: { key: "path:/work/docs", name: "docs", folder: "work_docs-5cd4360273" },
};

const listedProject = (id: string, key: string | undefined, custom: string | null = null) => ({
  projectId: `p_${id}`,
  ...(key ? { projectKey: key } : {}),
  projectDisplayName: id,
  projectCustomName: custom,
  projectRootPath: `/work/${id}`,
});
const inProject = (id: string, custom: string | null = null) => ({
  id: `ws_${id}`,
  projectId: `p_${id}`,
  projectDisplayName: id,
  projectCustomName: custom,
  projectRootPath: `/work/${id}`,
  workspaceDirectory: `/work/${id}`,
});
/** A workspace as Paseo 0.22 sends it to a client that asked for workspaces without a project. */
const standalone = (id: string) => ({
  id,
  projectId: null,
  projectDisplayName: null,
  projectCustomName: null,
  projectRootPath: null,
  projectKind: null,
  workspaceDirectory: `/paseo-home/workspaces/${id}`,
});

/** What the next lookups of a workspace answer: a record, null, an error to throw, or "hang". */
const workspaces: Record<string, any> = {};
const lookups: Record<string, number> = {};
let listed: any[] = [];
let listError: Error | null = null;
/** How many of the next project list requests fail. */
let failLists = 0;
let listCalls = 0;
/** Holds back the answers to the next project list requests. Each one keeps the projects as they were when it was asked. */
let holdList: null | ((answer: () => void) => void) = null;
/** A request that was held back fails when it's let go. */
let failHeld = false;
const paseo: any = {
  workspaces: {
    ref: (id: string) => ({
      refresh: async () => {
        lookups[id] = (lookups[id] ?? 0) + 1;
        const answer = id in workspaces ? workspaces[id] : null;
        if (answer instanceof Error) throw answer;
        if (answer === "hang") return new Promise(() => {});
        return answer;
      },
    }),
  },
  projects: {
    list: async () => {
      listCalls += 1;
      if (listError) throw listError;
      if (failLists > 0) {
        failLists -= 1;
        throw new Error("list failed once");
      }
      const projects = structuredClone(listed);
      if (holdList) {
        await new Promise<void>((answer) => holdList!(answer));
        if (failHeld) throw new Error("connection lost");
      }
      return { projects };
    },
  },
  agents: { ref: () => ({ timeline: { append: async () => ({ seq: 1, epoch: "e" }) } }) },
};
const context = { paseo };

/** Past the project key cache. */
const realNow = Date.now;
let shift = 0;
Date.now = () => realNow() + shift;
const later = () => void (shift += 10 * 60_000);

/** The settings the hook reads. Tests switch the provider's own memory off and on here. */
const values = { savePolicy: "careful", autoRefresh: false, turnOffClaudeMemory: true, turnOffCodexMemory: false, backgroundAgents: true };
const settings: any = {
  read: async () => ({ status: "ready", revision: "1", values: { ...values } }),
  subscribe: () => () => {},
};
// The hooks as index.server.ts registers them with Paseo.
const hooks: Record<string, any> = {};
contribute({ registerSettings: () => settings, handle: () => {}, addHook: (name: string, handler: any) => { hooks[name] = handler; return () => {}; } } as any);
const hook = hooks["agent.open.before"];
const open = (workspaceId: string, agentId = `agent-${workspaceId}`, extra: Record<string, unknown> = {}) =>
  hook({ request: { agentId, workspaceId, provider: "claude", cwd: "/work", reason: "create", purpose: "interactive", background: false, tools: [], env: { KEEP: "yes" }, ...extra } }, context);

/**
 * A session in a workspace without memory gets no block and no tools. The hook only turns the
 * provider's own memory off there, when the settings say so.
 */
async function opensWithoutMemory(workspaceId: string): Promise<void> {
  const result = await open(workspaceId);
  assert.deepEqual(result.tools, [], "no tools");
  assert.equal(result.appendSystemPrompt, undefined, "no block");
  assert.deepEqual(result.env, { KEEP: "yes", [CLAUDE_MEMORY_ENV]: "1" }, "Claude Code's own memory is off, as set");
  assert.equal(result.wrap, undefined);
  values.turnOffClaudeMemory = false;
  try {
    assert.equal(await open(workspaceId), undefined, "with the switch off the session is left as it is");
  } finally {
    values.turnOffClaudeMemory = true;
  }
}

const [read, save, remove] = tools.memoryTools;
const call = (tool: any, workspaceId: string, input: any) =>
  tool.execute(tool.input.parse(input), {
    agent: { id: `agent-${workspaceId}`, workspaceId, parentAgentId: null, provider: "claude", cwd: "/work", title: "Main", background: false, metadata: {} },
    paseo,
    signal: new AbortController().signal,
  });
const getMemory = async (workspaceId: string) => shared.getMemoryRpc.output.parse(await handlers.handleGet({ workspaceId }, context));
const getGroup = groupHandlers.makeGetWorkspaceGroupHandler(settings);
const preview = handlers.makePreviewHandler(settings);

const folders = () => (existsSync(store.DATA_ROOT) ? readdirSync(store.DATA_ROOT).sort() : []);
const reasonOf = async (workspaceId: string, timeoutMs?: number) => {
  const error = await resolveProject(paseo, workspaceId, timeoutMs).then(() => null, (thrown: unknown) => thrown);
  return error instanceof NoProjectError ? error.reason : error instanceof Error ? `failed: ${error.message}` : "resolved";
};

/** Everything the plugin does for a workspace. None of it may give a workspace without a project anything. */
async function expectNothing(workspaceId: string, reason: string): Promise<void> {
  const before = folders();
  const openedBefore = opened.length;
  assert.equal(await reasonOf(workspaceId), reason);
  assert.deepEqual(await getMemory(workspaceId), { unavailable: reason }, "the panel gets an answer, not an error");
  await opensWithoutMemory(workspaceId);

  for (const [tool, input] of [
    [read, {}],
    [save, { kind: "memory", title: "Stray note", description: "Must not be saved anywhere", type: "context" }],
    [save, { kind: "decision", title: "Stray decision" }],
    [remove, { id: "stray-note" }],
  ] as const) {
    const result = await call(tool, workspaceId, input);
    assert.equal(result.isError, true, "a tool call is refused");
    assert.match(result.text, /no project memory|can't be loaded/);
  }

  const fields = { title: "Stray", description: "Stray", type: "context", body: "" };
  await assert.rejects(handlers.handleUpdateMemory({ workspaceId, id: "stray-note", ...fields }, context), NoProjectError);
  await assert.rejects(handlers.handleUpdateDecision({ workspaceId, id: "d1", title: "Stray", why: null, details: null }, context), NoProjectError);
  await assert.rejects(handlers.handleDelete({ workspaceId, kind: "memory", id: "stray-note" }, context), NoProjectError);
  await assert.rejects(handlers.handleStillTrue({ workspaceId, id: "stray-note" }, context), NoProjectError);
  await assert.rejects(handlers.handleUndo({ workspaceId, changeId: "chg_abcdef" }, context), NoProjectError);
  await assert.rejects(handlers.handleOpenFolder({ workspaceId }, context), NoProjectError);
  await assert.rejects(preview({ workspaceId }, context), NoProjectError);
  assert.equal(opened.length, openedBefore, "no folder was opened");

  assert.equal(await pushesFor(workspaceId), 0, "no news about memory or groups");
  assert.deepEqual(folders().filter((name) => !before.includes(name)), [], "no new folder");
}

/** Watches like an open panel, changes groups.json by hand, and counts what the panel is told. */
async function pushesFor(workspaceId: string): Promise<number> {
  const watching = new AbortController();
  let pushed = 0;
  handlers.handleWatch({ workspaceId }, { push: async () => void (pushed += 1), signal: watching.signal, paseo });
  await sleep(80);
  const had = existsSync(groups.GROUPS_FILE);
  mkdirSync(store.DATA_ROOT, { recursive: true });
  writeFileSync(groups.GROUPS_FILE, had ? readFileSync(groups.GROUPS_FILE, "utf8") : JSON.stringify({ version: 1, groups: [], retiredIds: [] }));
  // Longer than the watcher waits for a file to settle.
  await sleep(400);
  watching.abort();
  if (!had) rmSync(groups.GROUPS_FILE);
  return pushed;
}

await step("projects keep the keys, names and folders they had", async () => {
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("blog", GOLDEN.blog.key, "Blog site")];
  workspaces.ws_shop = inProject("shop");
  workspaces.ws_blog = inProject("blog", "Blog site");
  for (const id of ["shop", "blog"] as const) {
    const project = await resolveProject(paseo, `ws_${id}`);
    assert.deepEqual(project, { key: GOLDEN[id].key, name: GOLDEN[id].name, projectId: `p_${id}` });
    assert.equal(path.basename(store.projectFolder(project)), GOLDEN[id].folder);
  }
  assert.deepEqual(await listProjects(paseo), [
    { projectId: "p_shop", key: GOLDEN.shop.key, name: "shop", rootPath: "/work/shop" },
    { projectId: "p_blog", key: GOLDEN.blog.key, name: "Blog site", rootPath: "/work/blog" },
  ]);
});

await step("each project has its own store, and a workspace without a project sees neither", async () => {
  workspaces.ws_alone = standalone("ws_alone");
  let result = await call(save, "ws_shop", { kind: "memory", title: "Shop deploys", description: "The shop deploys on Tuesday", type: "context" });
  assert.equal(result.isError, undefined, result.text);
  result = await call(save, "ws_blog", { kind: "decision", title: "Blog posts are Markdown", why: "Easy to review" });
  assert.equal(result.isError, undefined, result.text);

  // The order a user switches panels in: a project, a workspace without one, another project.
  const shop = await getMemory("ws_shop");
  const alone = await getMemory("ws_alone");
  const blog = await getMemory("ws_blog");
  assert.deepEqual(shop.memories.map((memory: any) => memory.id), ["shop-deploys"]);
  assert.deepEqual(shop.decisions, []);
  assert.deepEqual(alone, { unavailable: "no-project" });
  assert.deepEqual(blog.memories, []);
  assert.deepEqual(blog.decisions.map((decision: any) => decision.title), ["Blog posts are Markdown"]);
  assert.equal(path.basename(shop.project.folder), GOLDEN.shop.folder);
  assert.equal(path.basename(blog.project.folder), GOLDEN.blog.folder);

  assert.doesNotMatch((await call(read, "ws_blog", {})).text, /shop-deploys|Tuesday/);
  assert.doesNotMatch((await call(read, "ws_shop", {})).text, /Markdown/);
  assert.match((await call(read, "ws_shop", { id: "shop-deploys" })).text, /Tuesday/);
  assert.equal((await call(read, "ws_blog", { id: "shop-deploys" })).isError, true);
  assert.doesNotMatch(JSON.stringify(await call(read, "ws_alone", {})), /Tuesday|Markdown/);

  // In the panel: the notes of the workspace shown before are never drawn for the next one.
  assert.equal(shownMemory("none", shop), undefined, "the app says there is no project");
  assert.equal(unavailableReason("none", shop), "no-project");
  assert.equal(shownMemory("project", alone), undefined);
  assert.equal(shownMemory(null, alone), undefined);
  assert.equal(shownMemory("project", shop), shop);
  assert.notDeepEqual(memoryQueryKey("ws_shop"), memoryQueryKey("ws_alone"), "one cache entry per workspace");
  // Only the app's own answer is final. What the server said can be asked again.
  assert.equal(unavailableText("no-project", "none").retry, false);
  for (const reason of ["no-project", "workspace-missing", "project-missing"]) {
    assert.equal(unavailableText(reason, "project").retry, true, reason);
    assert.equal(unavailableText(reason, null).retry, true, reason);
  }
  assert.doesNotMatch(unavailableText("project-missing", "project").body, /on disk|come back/, "no promise about files it didn't look at");
});

await step("a panel in a project hears about group changes, so the check below can fail", async () => {
  assert.ok((await pushesFor("ws_shop")) > 0);
});

await step("a session in a project still gets its block, tools and env", async () => {
  const result = await open("ws_shop");
  assert.match(result.appendSystemPrompt.join("\n"), /shop-deploys/);
  assert.doesNotMatch(result.appendSystemPrompt.join("\n"), /Markdown/);
  assert.deepEqual(result.tools.map((tool: any) => tool.name).sort(), ["project_memory_read", "project_memory_remove", "project_memory_save"]);
  assert.equal(result.env[CLAUDE_MEMORY_ENV], "1");
});

await step("a workspace without a project gets nothing, on a host with project keys", async () => {
  errors.length = 0;
  logs.length = 0;
  const before = lookups.ws_alone ?? 0;
  await expectNothing("ws_alone", "no-project");
  assert.ok(lookups.ws_alone > before + 1, "the answer isn't cached");
  await open("ws_alone");
  assert.deepEqual(errors, [], "it isn't an error");
  assert.equal(logs.filter((line) => line.includes("ws_alone")).length, 1, "one log line, not one per open");
});

await step("in a workspace without a project the native memory switches still apply", async () => {
  // Claude Code is covered by every check of such a workspace. Here: Codex, other providers, hidden agents.
  values.turnOffCodexMemory = true;
  try {
    const codex = await open("ws_alone", "agent-codex", { provider: "codex/gpt-5.4" });
    assert.equal(codex.wrap[0], "/bin/sh", "Codex gets the launch wrapper");
    assert.deepEqual([codex.tools, codex.appendSystemPrompt, codex.env], [[], undefined, { KEEP: "yes" }]);
    assert.equal(await open("ws_alone", "agent-pi", { provider: "pi" }), undefined, "nothing to turn off for other providers");
    assert.equal((await open("ws_alone", "agent-hidden", { background: true })).env[CLAUDE_MEMORY_ENV], "1");
    values.backgroundAgents = false;
    assert.equal(await open("ws_alone", "agent-hidden", { background: true }), undefined, "hidden agents are left out by their setting, as in a project");
    assert.equal(await open("ws_alone", "agent-history", { purpose: "history" }), undefined);
  } finally {
    values.turnOffCodexMemory = false;
    values.backgroundAgents = true;
  }
  // The hook has ten seconds in all. An answer that comes after that changes nothing.
  let answerLate = (_: unknown) => {};
  workspaces.ws_late = new Promise((resolve) => { answerLate = resolve; });
  const late = open("ws_late");
  await sleep(10);
  shift += 11_000;
  answerLate(null);
  assert.equal(await late, undefined);
  workspaces.ws_late = null;
  assert.equal((await open("ws_late")).env[CLAUDE_MEMORY_ENV], "1", "in time, it does");
  delete workspaces.ws_late;
  // Settings that can't be read turn nothing off.
  const read = settings.read;
  settings.read = async () => ({ status: "invalid", revision: "1", error: "broken" });
  assert.equal(await open("ws_alone"), undefined);
  settings.read = async () => { throw new Error("settings are gone"); };
  assert.equal(await open("ws_alone"), undefined);
  settings.read = read;
});

await step("two workspaces without a project on a host without keys share no key and no folder", async () => {
  // The case that could make the key path:null: no project has a key, so the root path is the fallback.
  later();
  listed = [listedProject("docs", undefined)];
  workspaces.ws_docs = inProject("docs");
  workspaces.ws_one = standalone("ws_one");
  workspaces.ws_two = standalone("ws_two");
  const docs = await resolveProject(paseo, "ws_docs");
  assert.deepEqual(docs, { key: GOLDEN.docs.key, name: GOLDEN.docs.name, projectId: "p_docs" });
  assert.equal(path.basename(store.projectFolder(docs)), GOLDEN.docs.folder);
  assert.deepEqual(await listProjects(paseo), [{ projectId: "p_docs", key: GOLDEN.docs.key, name: "docs", rootPath: "/work/docs" }]);
  await call(save, "ws_docs", { kind: "memory", title: "Docs build", description: "The docs build with one command", type: "context" });

  await expectNothing("ws_one", "no-project");
  await expectNothing("ws_two", "no-project");
  for (const key of ["path:null", "path:undefined", "path:", "path:/paseo-home/workspaces/ws_one"]) {
    assert.ok(!folders().includes(store.slugFor(key)), `no folder for ${key}`);
  }

  // A workspace record alone is not enough: its project must be in the list, with the same root.
  workspaces.ws_unlisted = { ...inProject("docs"), id: "ws_unlisted", projectId: "p_unlisted" };
  await expectNothing("ws_unlisted", "project-missing");
  workspaces.ws_elsewhere = { ...inProject("docs"), id: "ws_elsewhere", projectRootPath: "/work/other" };
  await expectNothing("ws_elsewhere", "project-missing");
  assert.ok(!folders().includes(store.slugFor("path:/work/other")));
  for (const id of ["ws_unlisted", "ws_elsewhere"]) {
    assert.doesNotMatch(JSON.stringify(await call(read, id, {})), /docs-build|one command/, "and it reads nothing of the project at that path");
  }
});

await step("an empty project list takes no project's key away, and gives none a path key", async () => {
  // Paseo answers with no projects at all. That isn't a host without keys.
  later();
  const before = folders();
  listed = [];
  await expectNothing("ws_one", "no-project");
  await expectNothing("ws_docs", "project-missing");
  await expectNothing("ws_shop", "project-missing");
  assert.deepEqual(await listProjects(paseo), []);
  assert.deepEqual(folders(), before, "every folder is still there, and no new one");
  assert.ok(!folders().includes(store.slugFor("path:/work/shop")), "the project with a key got no path key");

  // Listed again, they read the same notes from the same folders.
  listed = [listedProject("docs", undefined)];
  assert.deepEqual((await getMemory("ws_docs")).memories.map((memory: any) => memory.id), ["docs-build"]);
  later();
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("blog", GOLDEN.blog.key, "Blog site")];
  const shop = await getMemory("ws_shop");
  assert.deepEqual(shop.memories.map((memory: any) => memory.id), ["shop-deploys"]);
  assert.equal(path.basename(shop.project.folder), GOLDEN.shop.folder);
  later();
  listed = [listedProject("docs", undefined)];
});

await step("a record that names no usable project is never turned into a key", async () => {
  const odd: Record<string, any> = {
    ws_undefined: { ...standalone("ws_undefined"), projectId: undefined },
    ws_empty: { ...standalone("ws_empty"), projectId: "  " },
    ws_number: { ...standalone("ws_number"), projectId: 7 },
  };
  Object.assign(workspaces, odd);
  for (const id of Object.keys(odd)) assert.equal(await reasonOf(id), "no-project", id);

  // A project id without a root path: the path key has nothing to be made from.
  for (const [id, rootPath] of Object.entries({ ws_rootless: null, ws_blank: " ", ws_nullword: "null", ws_undefinedword: "undefined" })) {
    workspaces[id] = { ...inProject("ghost"), id, projectRootPath: rootPath };
    await expectNothing(id, "project-missing");
  }
  for (const key of ["path:null", "path:undefined", "path:", "path: ", ""]) {
    assert.equal(store.isProjectKey(key), false, key);
    assert.throws(() => store.projectFolder({ key, name: "x" }), /not a project key/);
    await assert.rejects(store.loadDoc({ key, name: "x" }), /not a project key/);
  }
  assert.throws(() => store.projectFolder({ key: null as any, name: "x" }), /not a project key/);
  // A real folder can have that name.
  assert.equal(path.basename(store.projectFolder({ key: "path:/work/null", name: "null" })), store.slugFor("path:/work/null"));

  // The project list is filtered the same way, so a group can never get such a member.
  listed = [
    listedProject("docs", undefined),
    { ...listedProject("ghost", undefined), projectRootPath: null },
    { ...listedProject("nobody", undefined), projectId: null },
    { ...listedProject("nullword", undefined), projectRootPath: "null" },
  ];
  assert.deepEqual((await listProjects(paseo)).map((project: any) => project.key), ["path:/work/docs"]);
});

await step("a key from Paseo that names no project is refused, and no path key replaces it", async () => {
  later();
  const bad = (id: string, key: unknown) => ({ ...listedProject(id, undefined), projectKey: key });
  listed = [listedProject("shop", GOLDEN.shop.key), bad("nullkey", "path:null"), bad("undefinedkey", "path:undefined"), bad("barepath", "path:"), bad("number", 7)];
  assert.deepEqual((await listProjects(paseo)).map((project: any) => project.projectId), ["p_shop"]);
  for (const id of ["nullkey", "undefinedkey", "barepath", "number"]) {
    workspaces[`ws_${id}`] = inProject(id);
    await expectNothing(`ws_${id}`, "project-missing");
    assert.ok(!folders().includes(store.slugFor(`path:/work/${id}`)), id);
  }
  // One bad key, or a key on a row without an id, still means the host reports keys: no path keys for anyone.
  for (const odd of [bad("nullkey", "path:null"), { ...listedProject("nobody", "remote:example.com/acme/nobody"), projectId: null }]) {
    later();
    listed = [odd, listedProject("docs", undefined)];
    assert.deepEqual(await listProjects(paseo), []);
    assert.equal(await reasonOf("ws_docs"), "project-missing");
  }
  // A key that isn't a text is a broken one, not a missing one.
  for (const key of [7, "  ", false, {}]) {
    later();
    listed = [bad("odd", key), listedProject("docs", undefined)];
    assert.deepEqual(await listProjects(paseo), [], String(key));
    assert.equal(await reasonOf("ws_docs"), "project-missing");
  }
  // Only no key at all (left out, null, or empty as older hosts may send it) is a host without keys.
  for (const key of [undefined, null, ""]) {
    later();
    listed = [{ ...listedProject("docs", undefined), projectKey: key }];
    assert.equal((await resolveProject(paseo, "ws_docs")).key, GOLDEN.docs.key, String(key));
  }
});

await step("a project list that arrives after a newer one is not used", async () => {
  const cloneKey = GOLDEN.shop.key;
  const ownKey = "remote:example.com/acme/copy";
  const copy = (key: string) => ({ ...listedProject("copy", key) });
  workspaces.ws_copy = inProject("copy");
  for (const resolve of [resolveProject, resolveCurrentProject]) {
    // The first request is asked while the copy still has the shop's key, and answered last.
    later();
    listed = [listedProject("shop", GOLDEN.shop.key), copy(cloneKey)];
    let answerOld = () => {};
    holdList = (answer) => void (answerOld = answer);
    const delayed = resolve(paseo, "ws_copy");
    await sleep(10);
    holdList = null;
    listed = [listedProject("shop", GOLDEN.shop.key), copy(ownKey)];
    await listProjects(paseo);
    answerOld();
    assert.equal((await delayed).key, ownKey, "the delayed call gets the key of the newer list");
  }

  // The same for a group action: it asks again and never acts for the key of the old list.
  later();
  listed = [listedProject("shop", GOLDEN.shop.key), copy(cloneKey)];
  writeFileSync(groups.GROUPS_FILE, JSON.stringify({ version: 1, groups: [{ id: "shop-only", name: "Shop only", about: "", created: "2027-01-10", members: [{ projectId: "p_shop", projectKey: GOLDEN.shop.key, name: "shop" }] }], retiredIds: [] }));
  let answerOld = () => {};
  holdList = (answer) => void (answerOld = answer);
  const draft = { kind: "memory", title: "Stray", description: "Stray", type: "context", body: "", applies: null };
  const delayed = groupHandlers.handleCheckGroupEntry({ workspaceId: "ws_copy", groupId: "shop-only", draft }, context);
  await sleep(50);
  holdList = null;
  listed = [listedProject("shop", GOLDEN.shop.key), copy(ownKey)];
  await listProjects(paseo);
  answerOld();
  assert.deepEqual(await delayed, { status: "left" }, "with its own key the copy is not in the shop's group");
  // Many panels ask at once after a change in groups.json. Lists overtake each other then, and no call may fail for it.
  later();
  writeFileSync(groups.GROUPS_FILE, JSON.stringify({ version: 1, groups: [{ id: "shop-only", name: "Shop only", about: "", created: "2027-01-10", members: [{ projectId: "p_shop", projectKey: GOLDEN.shop.key, name: "shop" }] }], retiredIds: [] }));
  const waiting: Array<() => void> = [];
  holdList = (answer) => void waiting.push(answer);
  const many = ["ws_shop", "ws_copy", "ws_shop", "ws_copy", "ws_shop", "ws_copy"].map((workspaceId) =>
    Promise.all([
      getGroup({ workspaceId }, context),
      groupHandlers.handleCheckGroupEntry({ workspaceId, groupId: "shop-only", draft }, context),
    ]),
  );
  await sleep(50);
  holdList = null;
  // The last one asked is answered first.
  for (const answer of waiting.reverse()) {
    answer();
    await sleep(2);
  }
  const answers = await Promise.all(many);
  assert.deepEqual(answers.map(([group, check]) => [group.status, check.status]), [["member", "ready"], ["none", "left"], ["member", "ready"], ["none", "left"], ["member", "ready"], ["none", "left"]]);
  // The newer list can also come in while Paseo is still asked about the workspace.
  later();
  listed = [listedProject("shop", GOLDEN.shop.key), copy(cloneKey)];
  let answerLookup = (_: unknown) => {};
  workspaces.ws_cold = new Promise((resolve) => { answerLookup = resolve; });
  const cold = groupHandlers.handleCheckGroupEntry({ workspaceId: "ws_cold", groupId: "shop-only", draft }, context);
  await sleep(50);
  listed = [listedProject("shop", GOLDEN.shop.key), copy(ownKey)];
  await listProjects(paseo);
  answerLookup({ ...inProject("copy"), id: "ws_cold" });
  assert.deepEqual(await cold, { status: "left" }, "the clone it was in the older list is not what counts");

  // A new group stores the keys of the newest list, also when its own list request was overtaken.
  later();
  rmSync(groups.GROUPS_FILE);
  listed = [listedProject("shop", GOLDEN.shop.key), copy(ownKey)];
  holdList = (answer) => void (answerOld = answer);
  const creating = groupHandlers.handleCreateGroup({ id: "copy-only", name: "Copy only", about: "", projectIds: ["p_copy"] }, context);
  await sleep(50);
  holdList = null;
  const movedKey = "remote:example.com/acme/copy-moved";
  listed = [listedProject("shop", GOLDEN.shop.key), copy(movedKey), listedProject("late", ownKey)];
  await listProjects(paseo);
  answerOld();
  assert.equal((await creating).status, "saved");
  assert.deepEqual(
    JSON.parse(readFileSync(groups.GROUPS_FILE, "utf8")).groups[0].members.map((member: any) => [member.projectId, member.projectKey]),
    [["p_copy", movedKey]],
    "not the key of the overtaken list, which another project has now",
  );

  // An overtaken list is swapped for the newest one.
  const old = await listProjects(paseo);
  const newer = await listProjects(paseo);
  assert.equal(newestOf(old), newer);
  assert.equal(newestOf(newer), newer);
  rmSync(groups.GROUPS_FILE);
});

await step("a project that got another key reads and writes under the new one at once", async () => {
  const ownKey = "remote:example.com/acme/copy";
  /** The copy was a clone of the shop a moment ago, and the list from then still has the shop's key for it. */
  const getsOwnRemote = async () => {
    later();
    listed = [listedProject("shop", GOLDEN.shop.key), listedProject("copy", GOLDEN.shop.key)];
    assert.equal((await resolveProject(paseo, "ws_copy")).key, GOLDEN.shop.key);
    listed = [listedProject("shop", GOLDEN.shop.key), listedProject("copy", ownKey)];
  };
  await getsOwnRemote();
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("copy", GOLDEN.shop.key)];
  assert.match((await call(read, "ws_copy", {})).text, /shop-deploys/, "a clone shares the shop's memory");

  // Each of these is the first to ask after the change, so none can lean on another one's list.
  await getsOwnRemote();
  assert.doesNotMatch((await call(read, "ws_copy", {})).text, /shop-deploys|Tuesday/, "the read tool");
  await getsOwnRemote();
  const result = await call(save, "ws_copy", { kind: "memory", title: "Copy note", description: "Only for the copy", type: "context" });
  assert.equal(result.isError, undefined, result.text);
  await getsOwnRemote();
  assert.equal((await call(remove, "ws_copy", { id: "shop-deploys" })).isError, true, "the remove tool");
  await getsOwnRemote();
  const memory = await getMemory("ws_copy");
  assert.equal(memory.project.key, ownKey, "the panel");
  assert.deepEqual(memory.memories.map((item: any) => item.id), ["copy-note"]);
  await getsOwnRemote();
  assert.doesNotMatch(JSON.stringify(await preview({ workspaceId: "ws_copy" }, context)), /shop-deploys/, "the preview");
  await getsOwnRemote();
  const fields = { title: "Changed from the copy", description: "Must not reach the shop", type: "context", body: "" };
  await assert.rejects(handlers.handleUpdateMemory({ workspaceId: "ws_copy", id: "shop-deploys", ...fields }, context));
  await getsOwnRemote();
  await assert.rejects(handlers.handleDelete({ workspaceId: "ws_copy", kind: "memory", id: "shop-deploys" }, context));
  await getsOwnRemote();
  await assert.rejects(handlers.handleStillTrue({ workspaceId: "ws_copy", id: "shop-deploys" }, context));
  const decided = await call(save, "ws_shop", { kind: "decision", title: "The shop ships weekly", why: "Fewer surprises" });
  assert.equal(decided.isError, undefined, decided.text);
  const before = await getMemory("ws_shop");
  await getsOwnRemote();
  await assert.rejects(handlers.handleUpdateDecision({ workspaceId: "ws_copy", id: before.decisions[0].id, title: "Changed from the copy", why: null, details: null }, context));
  await getsOwnRemote();
  const undo = await handlers.handleUndo({ workspaceId: "ws_copy", changeId: before.recent[0].id }, context).catch(() => ({ undone: false }));
  assert.equal(undo.undone, false, "a change of the shop can't be undone from the copy");
  await getsOwnRemote();
  assert.equal(path.basename((await handlers.handleOpenFolder({ workspaceId: "ws_copy" }, context)).path), store.slugFor(ownKey));

  const shop = await getMemory("ws_shop");
  assert.deepEqual(shop.memories.map((item: any) => [item.id, item.title]), [["shop-deploys", "Shop deploys"]], "nothing of it reached the shop");
  assert.deepEqual(shop.decisions.map((item: any) => item.title), ["The shop ships weekly"]);

  // Both projects have a d1. A draft of the shop's, saved after the change, must not replace the copy's.
  const own = await call(save, "ws_copy", { kind: "decision", title: "The copy ships daily", why: "It is small" });
  assert.equal(own.isError, undefined, own.text);
  const shopD1 = shop.decisions[0].id;
  assert.equal((await getMemory("ws_copy")).decisions[0].id, shopD1, "the same id in both");
  const seen = { workspaceId: "ws_copy", projectKey: GOLDEN.shop.key };
  const stale = /project changed/;
  await assert.rejects(handlers.handleUpdateDecision({ ...seen, id: shopD1, title: "Draft from the shop", why: null, details: null }, context), stale);
  await assert.rejects(handlers.handleUpdateMemory({ ...seen, id: "copy-note", ...fields }, context), stale);
  await assert.rejects(handlers.handleDelete({ ...seen, kind: "decision", id: shopD1 }, context), stale);
  await assert.rejects(handlers.handleStillTrue({ ...seen, id: "copy-note" }, context), stale);
  await assert.rejects(handlers.handleUndo({ ...seen, changeId: before.recent[0].id }, context), stale);
  const copyNow = await getMemory("ws_copy");
  assert.deepEqual(copyNow.decisions.map((item: any) => item.title), ["The copy ships daily"]);
  assert.deepEqual(copyNow.memories.map((item: any) => item.title), ["Copy note"]);
  // With the key of the notes on screen it works, and so does a client that sends none.
  const current = { workspaceId: "ws_copy", projectKey: ownKey, id: shopD1, why: null, details: null };
  assert.equal((await handlers.handleUpdateDecision({ ...current, title: "The copy ships hourly" }, context)).entry.title, "The copy ships hourly");
  assert.equal((await handlers.handleUpdateDecision({ ...current, projectKey: undefined, title: "The copy ships daily" }, context)).entry.title, "The copy ships daily");
  for (const rpc of [shared.updateMemoryRpc, shared.updateDecisionRpc, shared.deleteEntryRpc, shared.stillTrueRpc, shared.undoChangeRpc]) {
    assert.equal(rpc.input.shape.projectKey.isOptional(), true, "older clients send no key");
  }
  assert.equal((await resolveProject(paseo, "ws_copy")).key, ownKey);
});

await step("when Paseo doesn't answer, a known workspace can still read, and nothing is written", async () => {
  later();
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("blog", GOLDEN.blog.key, "Blog site")];
  assert.equal((await resolveProject(paseo, "ws_shop")).key, GOLDEN.shop.key);
  listError = new Error("list failed");
  assert.match((await call(read, "ws_shop", {})).text, /shop-deploys/, "the read tool uses the list of a moment ago");
  assert.deepEqual((await getMemory("ws_shop")).memories.map((item: any) => item.id), ["shop-deploys"], "and so does the panel");
  assert.equal((await preview({ workspaceId: "ws_shop" }, context)).projectName, "shop");
  await assert.rejects(call(save, "ws_shop", { kind: "memory", title: "Unsure note", description: "Paseo didn't say whose it is", type: "context" }), /list failed/);
  await assert.rejects(call(remove, "ws_shop", { id: "shop-deploys" }), /list failed/);
  const fields = { title: "Unsure", description: "Unsure", type: "context", body: "" };
  await assert.rejects(handlers.handleUpdateMemory({ workspaceId: "ws_shop", id: "shop-deploys", ...fields }, context), /list failed/);
  // A workspace that isn't known has nothing to fall back on, and neither has a list older than 30 seconds.
  workspaces.ws_unseen = { ...inProject("shop"), id: "ws_unseen" };
  await assert.rejects(handlers.handleGet({ workspaceId: "ws_unseen" }, context), /list failed/);
  later();
  await assert.rejects(handlers.handleGet({ workspaceId: "ws_shop" }, context), /list failed/);
  listError = null;
  assert.deepEqual((await getMemory("ws_shop")).memories.map((item: any) => [item.id, item.title]), [["shop-deploys", "Shop deploys"]]);

  // The list of a moment ago can be wrong by now. When the group check hears of another key, nothing is returned.
  writeFileSync(groups.GROUPS_FILE, JSON.stringify({ version: 1, groups: [{ id: "shop-only", name: "Shop only", about: "", created: "2027-01-10", members: [{ projectId: "p_shop", projectKey: GOLDEN.shop.key, name: "shop" }] }], retiredIds: [] }));
  const cloneThenOwn = async () => {
    later();
    listed = [listedProject("shop", GOLDEN.shop.key), listedProject("copy", GOLDEN.shop.key)];
    assert.equal((await resolveProject(paseo, "ws_copy")).key, GOLDEN.shop.key);
    listed = [listedProject("shop", GOLDEN.shop.key), listedProject("copy", "remote:example.com/acme/copy")];
    failLists = 1;
  };
  await cloneThenOwn();
  const answer = await call(read, "ws_copy", {});
  assert.equal(answer.isError, true);
  assert.match(answer.text, /another project/);
  assert.doesNotMatch(JSON.stringify(answer), /shop-deploys|Tuesday/);
  await cloneThenOwn();
  await assert.rejects(preview({ workspaceId: "ws_copy" }, context), /another project/);
  assert.doesNotMatch((await call(read, "ws_copy", {})).text, /shop-deploys/, "and the next read is for the new key");
  rmSync(groups.GROUPS_FILE);
});

await step("a project with a key needs no root path", async () => {
  // The root path is only for the path key. With a real key the project keeps its memory without one.
  later();
  listed = [listedProject("shop", GOLDEN.shop.key), { projectId: "p_bare", projectKey: "host:srv_example:/work/bare" }];
  workspaces.ws_bare = { id: "ws_bare", projectId: "p_bare", projectDisplayName: null, projectCustomName: null, projectRootPath: null };
  const bare = await resolveProject(paseo, "ws_bare");
  assert.deepEqual(bare, { key: "host:srv_example:/work/bare", name: "host:srv_example:/work/bare", projectId: "p_bare" });
  assert.deepEqual(await listProjects(paseo), [
    { projectId: "p_shop", key: GOLDEN.shop.key, name: "shop", rootPath: "/work/shop" },
    { projectId: "p_bare", key: "host:srv_example:/work/bare", name: "host:srv_example:/work/bare", rootPath: null },
  ]);
  const result = await call(save, "ws_bare", { kind: "memory", title: "Bare note", description: "Saved without a root path", type: "context" });
  assert.equal(result.isError, undefined, result.text);
  assert.deepEqual((await getMemory("ws_bare")).memories.map((memory: any) => memory.id), ["bare-note"]);
  assert.equal((await preview({ workspaceId: "ws_bare" }, context)).leftOutByRollout, false);
});

await step("a workspace Paseo doesn't list is missing, and is found once Paseo lists it", async () => {
  errors.length = 0;
  // What Paseo 0.22 answers a plugin for a workspace without a project: it leaves it out.
  delete workspaces.ws_new;
  await expectNothing("ws_new", "workspace-missing");
  assert.deepEqual(errors, []);
  later();
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("blog", GOLDEN.blog.key, "Blog site")];
  workspaces.ws_new = { ...inProject("shop"), id: "ws_new" };
  assert.equal((await resolveProject(paseo, "ws_new")).key, GOLDEN.shop.key);
  assert.deepEqual((await getMemory("ws_new")).memories.map((memory: any) => memory.id), ["shop-deploys"]);
});

await step("a lookup that fails is an error, not an answer, and works again afterwards", async () => {
  errors.length = 0;
  workspaces.ws_flaky = new Error("connection lost");
  assert.equal(await reasonOf("ws_flaky"), "failed: connection lost");
  await assert.rejects(handlers.handleGet({ workspaceId: "ws_flaky" }, context), /connection lost/);
  assert.equal(await open("ws_flaky"), undefined, "the session still opens, and nothing about it is changed");
  assert.equal(errors.filter((line) => line.includes("session hook skipped") && line.includes("connection lost")).length, 1, "and the failure is logged");
  // The tool call fails with the real reason. The agent isn't told that there is no project.
  await assert.rejects(call(read, "ws_flaky", {}), /connection lost/);

  workspaces.ws_flaky = "hang";
  assert.match(await reasonOf("ws_flaky", 40), /^failed: workspace lookup timed out/);

  workspaces.ws_flaky = { ...inProject("blog", "Blog site"), id: "ws_flaky" };
  assert.equal((await resolveProject(paseo, "ws_flaky")).key, GOLDEN.blog.key, "nothing of the failures was kept");
  assert.deepEqual((await getMemory("ws_flaky")).decisions.map((decision: any) => decision.title), ["Blog posts are Markdown"]);
  assert.match((await open("ws_flaky")).appendSystemPrompt.join("\n"), /Blog posts are Markdown/);

  // Once a workspace's project is known, a later failure of the lookup doesn't take its memory away.
  const before = lookups.ws_flaky;
  workspaces.ws_flaky = new Error("connection lost");
  assert.equal((await resolveProject(paseo, "ws_flaky")).key, GOLDEN.blog.key);
  assert.equal(lookups.ws_flaky, before);

  // The project list failing is temporary too.
  later();
  workspaces.ws_late = { ...inProject("shop"), id: "ws_late" };
  listError = new Error("list failed");
  assert.equal(await reasonOf("ws_late"), "failed: list failed");
  // A known workspace needs the list as well once the last one is older than 30 seconds.
  assert.equal(await reasonOf("ws_flaky"), "failed: list failed");
  assert.equal(await open("ws_flaky"), undefined);
  listError = null;
  assert.equal((await resolveProject(paseo, "ws_late")).key, GOLDEN.shop.key);
  assert.equal((await resolveProject(paseo, "ws_flaky")).key, GOLDEN.blog.key);

  // An answer for another workspace is a failed lookup, and is not kept.
  workspaces.ws_mixed = inProject("blog");
  assert.match(await reasonOf("ws_mixed"), /^failed: Paseo answered for workspace ws_blog/);
  workspaces.ws_mixed = { ...inProject("blog"), id: 7 };
  assert.match(await reasonOf("ws_mixed"), /^failed: Paseo answered for workspace 7/);
  workspaces.ws_mixed = { ...inProject("blog"), id: "ws_mixed" };
  assert.equal((await resolveProject(paseo, "ws_mixed")).key, GOLDEN.blog.key);
});

await step("a project Paseo has no key for, on a host with keys, gets no memory and no path key", async () => {
  errors.length = 0;
  later();
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("wiki", undefined)];
  workspaces.ws_wiki = inProject("wiki");
  await expectNothing("ws_wiki", "project-missing");
  assert.ok(errors.some((line) => line.includes("session hook skipped") && line.includes("p_wiki")), "logged on every open, as before");
  assert.ok(!folders().includes(store.slugFor("path:/work/wiki")));
  assert.deepEqual((await listProjects(paseo)).map((project: any) => project.projectId), ["p_shop"]);

  // Each try asks Paseo once about the workspace and once for the list, however often it fails.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const asked = [lookups.ws_wiki, listCalls];
    assert.equal(await reasonOf("ws_wiki"), "project-missing");
    assert.deepEqual([lookups.ws_wiki - asked[0], listCalls - asked[1]], [1, 1]);
  }
  // And it works as soon as Paseo has a key for it.
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("wiki", "host:srv_example:/work/wiki")];
  assert.equal((await resolveProject(paseo, "ws_wiki")).key, "host:srv_example:/work/wiki");
  const asked = [lookups.ws_wiki, listCalls];
  assert.equal((await resolveProject(paseo, "ws_wiki")).key, "host:srv_example:/work/wiki");
  assert.deepEqual([lookups.ws_wiki, listCalls], asked, "from then on it's remembered");
});

await step("a remembered workspace whose project is gone is forgotten, and asked about again", async () => {
  later();
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("old", "host:srv_example:/work/moved")];
  workspaces.ws_moved = { ...inProject("old"), id: "ws_moved" };
  assert.equal((await resolveProject(paseo, "ws_moved")).projectId, "p_old");
  const asked = lookups.ws_moved;

  // Paseo has the workspace under another project now. The remembered one isn't in the list any more.
  later();
  listed = [listedProject("shop", GOLDEN.shop.key), { ...listedProject("fresh", "host:srv_example:/work/moved"), projectRootPath: "/work/old" }];
  workspaces.ws_moved = { ...inProject("fresh"), id: "ws_moved" };
  assert.equal(await reasonOf("ws_moved"), "project-missing");
  assert.equal(lookups.ws_moved, asked, "no second round of lookups in the same call");
  assert.deepEqual(await resolveProject(paseo, "ws_moved"), { key: "host:srv_example:/work/moved", name: "fresh", projectId: "p_fresh" });
  assert.equal(lookups.ws_moved, asked + 1, "the next call asks about the workspace again");

  // A read learns that the remembered project is gone, while a session for the same workspace was
  // answered from the list of a moment ago. The workspace is still forgotten at once.
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("fresh", "host:srv_example:/work/moved"), listedProject("next", "host:srv_example:/work/next")];
  await listProjects(paseo);
  let answerRead = () => {};
  holdList = (answer) => void (answerRead = answer);
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("next", "host:srv_example:/work/next")];
  const reading = resolveCurrentProject(paseo, "ws_moved").catch((error: any) => error.reason);
  await sleep(10);
  holdList = null;
  assert.equal((await resolveProject(paseo, "ws_moved")).projectId, "p_fresh", "from the list of a moment ago");
  workspaces.ws_moved = { ...inProject("next"), id: "ws_moved" };
  answerRead();
  assert.equal(await reading, "project-missing");
  assert.equal((await resolveCurrentProject(paseo, "ws_moved")).projectId, "p_next", "the next call asks about the workspace and finds its new project");

  // A call that only used what was remembered never replaces what a lookup found meanwhile.
  // First its refusal: the workspace was archived and restored while it waited for the list.
  const both = [listedProject("shop", GOLDEN.shop.key), listedProject("next", "host:srv_example:/work/next")];
  listed = [listedProject("shop", GOLDEN.shop.key)];
  holdList = (answer) => void (answerRead = answer);
  const refused = resolveCurrentProject(paseo, "ws_moved").catch((error: any) => error.reason);
  await sleep(10);
  holdList = null;
  await hooks["workspace.archive.after"]({ workspace: { id: "ws_moved" } }, context);
  assert.equal((await resolveProject(paseo, "ws_moved")).projectId, "p_next", "restored, and found with the list of a moment ago");
  const askedMoved = lookups.ws_moved;
  answerRead();
  assert.equal(await refused, "project-missing");
  listed = both;
  assert.equal((await resolveCurrentProject(paseo, "ws_moved")).projectId, "p_next");
  assert.equal(lookups.ws_moved, askedMoved, "the restored workspace is still remembered");
  // Then its success: two lookups are on their way, the first one is remembered, a third call
  // uses that, and the second lookup comes back with another project before the third call ends.
  let answerFirst = (_: unknown) => {};
  let answerSecond = (_: unknown) => {};
  listed = [...both, listedProject("fresh", "host:srv_example:/work/moved")];
  await listProjects(paseo);
  workspaces.ws_twice = new Promise((resolve) => { answerFirst = resolve; });
  const firstLookup = resolveProject(paseo, "ws_twice");
  await sleep(10);
  workspaces.ws_twice = new Promise((resolve) => { answerSecond = resolve; });
  const secondLookup = resolveProject(paseo, "ws_twice");
  await sleep(10);
  answerFirst({ ...inProject("fresh"), id: "ws_twice" });
  assert.equal((await firstLookup).projectId, "p_fresh");
  holdList = (answer) => void (answerRead = answer);
  const third = resolveCurrentProject(paseo, "ws_twice");
  await sleep(10);
  holdList = null;
  answerSecond({ ...inProject("next"), id: "ws_twice" });
  assert.equal((await secondLookup).projectId, "p_next");
  answerRead();
  assert.equal((await third).projectId, "p_fresh", "the third call answers with what it started from");
  assert.equal((await resolveProject(paseo, "ws_twice")).projectId, "p_next", "but the newer lookup is what stays remembered");

  // And when the workspace has no project any more, the remembered one isn't used.
  later();
  listed = [listedProject("shop", GOLDEN.shop.key)];
  workspaces.ws_moved = standalone("ws_moved");
  assert.equal(await reasonOf("ws_moved"), "project-missing");
  assert.equal(await reasonOf("ws_moved"), "no-project");
  assert.deepEqual(await getMemory("ws_moved"), { unavailable: "no-project" });
});

await step("an archived workspace loses its memory at once, while its project keeps it", async () => {
  later();
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("blog", GOLDEN.blog.key, "Blog site")];
  workspaces.ws_archived = { ...inProject("shop"), id: "ws_archived" };
  assert.match((await open("ws_archived")).appendSystemPrompt.join("\n"), /shop-deploys/);

  // Paseo archives it: the workspace leaves Paseo's list, the project stays.
  delete workspaces.ws_archived;
  await hooks["workspace.archive.after"]({ workspace: { id: "ws_archived", projectId: "p_shop", cwd: "/work/shop", name: null, archivedAt: "2027-01-10T10:00:00Z", metadata: {} } }, context);
  await expectNothing("ws_archived", "workspace-missing");
  assert.deepEqual((await getMemory("ws_shop")).memories.map((memory: any) => memory.id), ["shop-deploys"], "other workspaces of the project aren't affected");

  // A lookup that was already on its way when the archive came is too old to use.
  let answerLookup = (_: unknown) => {};
  workspaces.ws_slow = new Promise((resolve) => { answerLookup = resolve; });
  const running = reasonOf("ws_slow");
  await sleep(10);
  await hooks["workspace.archive.after"]({ workspace: { id: "ws_slow" } }, context);
  answerLookup({ ...inProject("shop"), id: "ws_slow" });
  assert.equal(await running, "workspace-missing");
  delete workspaces.ws_slow;
  assert.equal(await reasonOf("ws_slow"), "workspace-missing", "and nothing was remembered from it");
  // The same for a workspace that was known, while the project list was on its way.
  workspaces.ws_known = { ...inProject("shop"), id: "ws_known" };
  assert.equal((await resolveProject(paseo, "ws_known")).key, GOLDEN.shop.key);
  let answerList = () => {};
  holdList = (answer) => void (answerList = answer);
  const saving = call(save, "ws_known", { kind: "memory", title: "Late note", description: "Saved while the workspace was archived", type: "context" });
  await sleep(10);
  holdList = null;
  delete workspaces.ws_known;
  await hooks["workspace.archive.after"]({ workspace: { id: "ws_known" } }, context);
  answerList();
  assert.equal((await saving).isError, true, "a save that was waiting for Paseo is refused");
  assert.deepEqual((await getMemory("ws_shop")).memories.map((memory: any) => memory.id), ["shop-deploys"]);

  // A read that was waiting for Paseo when the archive came, and then got no answer. The workspace
  // is back and remembered again by then, but that read is from before the archive.
  workspaces.ws_read = { ...inProject("shop"), id: "ws_read" };
  assert.equal((await resolveProject(paseo, "ws_read")).key, GOLDEN.shop.key);
  holdList = (answer) => void (answerList = answer);
  const reading = call(read, "ws_read", {});
  await sleep(10);
  holdList = null;
  await hooks["workspace.archive.after"]({ workspace: { id: "ws_read" } }, context);
  assert.equal((await resolveProject(paseo, "ws_read")).key, GOLDEN.shop.key, "restored and found again");
  failHeld = true;
  answerList();
  assert.doesNotMatch(JSON.stringify(await reading), /shop-deploys/, "a read from before the archive is refused, also when Paseo gave no answer");
  failHeld = false;
  assert.match(JSON.stringify(await call(read, "ws_read", {})), /shop-deploys/, "a read from after the restore works");

  // A session that was opening when the archive came, and then got no answer from Paseo. Nothing
  // is known about the workspace then, so the switch for the provider's own memory changes nothing.
  let failLookup = (_: Error) => {};
  workspaces.ws_opening = new Promise((_resolve, reject) => { failLookup = reject; });
  const opening = open("ws_opening");
  await sleep(10);
  await hooks["workspace.archive.after"]({ workspace: { id: "ws_opening" } }, context);
  failLookup(new Error("connection lost"));
  assert.equal(await opening, undefined);
  delete workspaces.ws_opening;

  // Unarchived, it's found again.
  workspaces.ws_archived = { ...inProject("shop"), id: "ws_archived" };
  assert.equal((await resolveProject(paseo, "ws_archived")).key, GOLDEN.shop.key);

  // Archived and restored at once, while an old lookup still hangs: only that old one is refused.
  workspaces.ws_back = new Promise((resolve) => { answerLookup = resolve; });
  const old = reasonOf("ws_back");
  await sleep(10);
  await hooks["workspace.archive.after"]({ workspace: { id: "ws_back" } }, context);
  workspaces.ws_back = { ...inProject("shop"), id: "ws_back" };
  assert.equal((await resolveProject(paseo, "ws_back")).key, GOLDEN.shop.key, "a lookup from after the restore works");
  answerLookup({ ...inProject("shop"), id: "ws_back" });
  assert.equal(await old, "workspace-missing");
  const asked = lookups.ws_back;
  assert.equal((await resolveProject(paseo, "ws_back")).key, GOLDEN.shop.key);
  assert.equal(lookups.ws_back, asked, "and the refused one didn't make the plugin forget the restored workspace");

  // Without an archive in between: a lookup from while the workspace was gone answers after one
  // that found it again. The older answer doesn't take the newer one out of the cache.
  workspaces.ws_gone = new Promise((resolve) => { answerLookup = resolve; });
  const early = reasonOf("ws_gone");
  await sleep(10);
  workspaces.ws_gone = { ...inProject("shop"), id: "ws_gone" };
  assert.equal((await resolveProject(paseo, "ws_gone")).key, GOLDEN.shop.key);
  answerLookup(null);
  assert.equal(await early, "workspace-missing");
  const askedGone = lookups.ws_gone;
  assert.equal((await resolveProject(paseo, "ws_gone")).key, GOLDEN.shop.key);
  assert.equal(lookups.ws_gone, askedGone, "the workspace is still remembered");

  // And the other way round: a lookup from while the workspace was there answers after one that
  // found it gone. It isn't remembered from the older answer.
  workspaces.ws_left = new Promise((resolve) => { answerLookup = resolve; });
  const before = resolveProject(paseo, "ws_left");
  await sleep(10);
  delete workspaces.ws_left;
  assert.equal(await reasonOf("ws_left"), "workspace-missing");
  answerLookup({ ...inProject("shop"), id: "ws_left" });
  assert.equal((await before).key, GOLDEN.shop.key, "the older call still gets what Paseo told it");
  assert.equal(await reasonOf("ws_left"), "workspace-missing", "but the next one asks Paseo, and hears that it's gone");

  // Two lookups answer in the order they started. The later one found the workspace gone, and
  // that newer answer counts.
  let answerLater = (_: unknown) => {};
  workspaces.ws_order = new Promise((resolve) => { answerLookup = resolve; });
  const first = resolveProject(paseo, "ws_order");
  await sleep(10);
  workspaces.ws_order = new Promise((resolve) => { answerLater = resolve; });
  const second = reasonOf("ws_order");
  await sleep(10);
  delete workspaces.ws_order;
  answerLookup({ ...inProject("shop"), id: "ws_order" });
  assert.equal((await first).key, GOLDEN.shop.key);
  answerLater(null);
  assert.equal(await second, "workspace-missing");
  const askedOrder = lookups.ws_order;
  assert.equal(await reasonOf("ws_order"), "workspace-missing");
  assert.equal(lookups.ws_order, askedOrder + 1, "it isn't remembered from the older answer");
});

await step("a workspace without a project gets nothing of any group", async () => {
  later();
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("blog", GOLDEN.blog.key, "Blog site")];
  const member = (id: "shop" | "blog") => ({ projectId: `p_${id}`, projectKey: GOLDEN[id].key, name: id });
  mkdirSync(path.join(store.groupFolder("example-sites"), "memories"), { recursive: true });
  const noteFile = path.join(store.groupFolder("example-sites"), "memories", "m1.md");
  const noteText = format.renderMemory({ id: "m1", type: "context", title: "Shared colours", description: "Both sites use the same palette", body: "", updated: "2027-01-10", created: "2027-01-10", by: null });
  writeFileSync(noteFile, noteText);
  const groupsText = JSON.stringify({ version: 1, groups: [{ id: "example-sites", name: "Example sites", about: "", created: "2027-01-10", members: [member("shop"), member("blog")] }], retiredIds: [] });
  writeFileSync(groups.GROUPS_FILE, groupsText);

  const shop = await getGroup({ workspaceId: "ws_shop" }, context);
  assert.equal(shop.status, "member");
  assert.match((await open("ws_shop")).appendSystemPrompt.join("\n"), /Shared colours/);
  assert.match((await call(read, "ws_shop", {})).text, /Shared colours/);

  for (const workspaceId of ["ws_alone", "ws_one", "ws_missing"]) {
    assert.deepEqual(await getGroup({ workspaceId }, context), { status: "none" });
    await opensWithoutMemory(workspaceId);
    assert.doesNotMatch(JSON.stringify(await call(read, workspaceId, {})), /Shared colours|palette/);
    const draft = { kind: "memory", title: "Stray", description: "Stray", type: "context", body: "" };
    const inGroup = { workspaceId, groupId: "example-sites" };
    await assert.rejects(groupHandlers.handleCheckGroupEntry({ ...inGroup, draft }, context), NoProjectError);
    await assert.rejects(groupHandlers.handleSaveGroupEntry({ ...inGroup, draft, fingerprint: "x", erase: false }, context), NoProjectError);
    await assert.rejects(groupHandlers.handleDeleteGroupEntry({ ...inGroup, id: "m1", fingerprint: "x", erase: false }, context), NoProjectError);
    await assert.rejects(groupHandlers.handleGroupStillTrue({ ...inGroup, id: "m1" }, context), NoProjectError);
    await assert.rejects(groupHandlers.handleUndoGroupChange({ ...inGroup, changeId: "chg_abcdef", fingerprint: "x" }, context), NoProjectError);
  }
  const notes = readdirSync(path.join(store.groupFolder("example-sites"), "memories"));
  assert.deepEqual(notes, ["m1.md"], "the group's notes are untouched");
  assert.equal(readFileSync(noteFile, "utf8"), noteText, "and so is what they say");
  // Paseo's name for a member is kept up to date there. Who is a member isn't touched.
  const membersIn = (text: string) => JSON.parse(text).groups.map((group: any) => group.members.map((item: any) => [item.projectId, item.projectKey]));
  assert.deepEqual(membersIn(readFileSync(groups.GROUPS_FILE, "utf8")), membersIn(groupsText));

  // The project that acts and the projects a change is confirmed for come from one answer of Paseo.
  const draft = { kind: "memory", title: "Stray", description: "Stray", type: "context", body: "", applies: null };
  workspaces.ws_fresh = { ...inProject("shop"), id: "ws_fresh" };
  let asked = listCalls;
  const check = await groupHandlers.handleCheckGroupEntry({ workspaceId: "ws_fresh", groupId: "example-sites", draft }, context);
  assert.equal(check.status, "ready");
  assert.deepEqual(check.audience.projects.map((row: any) => row.key), [GOLDEN.blog.key, GOLDEN.shop.key]);
  assert.equal(listCalls, asked + 1, "one project list for both");
  // A list without the acting project ends the action. It isn't asked for again to find it.
  later();
  listed = [listedProject("blog", GOLDEN.blog.key, "Blog site")];
  asked = listCalls;
  await assert.rejects(groupHandlers.handleCheckGroupEntry({ workspaceId: "ws_shop", groupId: "example-sites", draft }, context), NoProjectError);
  assert.equal(listCalls, asked + 1);
  assert.equal(readFileSync(noteFile, "utf8"), noteText);
  listed = [listedProject("shop", GOLDEN.shop.key), listedProject("blog", GOLDEN.blog.key, "Blog site")];

  // A project without an id is matched by its key only, and never to another project's id.
  const byKeyOnly = await loadGroup(paseo, { key: GOLDEN.shop.key, name: "shop" });
  assert.equal(byKeyOnly.status, "unreadable");
  listed = [...listed, { ...listedProject("nobody", "k-nobody"), projectId: undefined }];
  later();
  assert.equal((await loadGroup(paseo, { key: GOLDEN.shop.key, name: "shop" })).status, "unreadable");
});

finish("Projectless workspace");
