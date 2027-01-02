// Session opens when something about the group is slow, broken or changes halfway. The project's own
// part must always come, quickly, and a project that isn't in the group right now gets none of its notes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, root } from "./env";
import { finish, step } from "./steps";

const store = await import(root + "/server/store.ts");
const format = await import(root + "/server/format.ts");
const groups = await import(root + "/server/groups.ts");
const { listProjects, resolveProject } = await import(root + "/server/project.ts");
const { handleListGroups } = await import(root + "/server/group-handlers.ts");
const { readUsage } = await import(root + "/server/usage.ts");
const { CLAUDE_MEMORY_ENV, registerSessionHook } = await import(root + "/server/hook.ts");
const { settingsFor } = await import("./preview-env");
checkDataRoot(store.DATA_ROOT);

const problems: string[] = [];
console.error = (...args: any[]) => void problems.push(args.map(String).join(" "));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const user = { agentId: null, agentTitle: null, by: "user" };
const FAILED = "Group memory couldn't load, so this session has no shared notes. Project memory is not affected.";

const project = (id: string, key: string) => ({ projectId: `p_${id}`, projectKey: key, projectDisplayName: id, projectRootPath: `/work/${id}` });
let list = [project("shop", "k-shop"), project("blog", "k-blog"), project("docs", "k-docs")];
let listCalls = 0;
/** Replaces the next answers to a project list request. Gets the projects as they were when it was asked. */
let answer: null | ((projects: any[]) => Promise<any[]>) = null;
const paseo: any = {
  workspaces: { ref: (ws: string) => ({ refresh: async () => list.find((item) => item.projectId === `p_${ws.slice(3)}`) ?? null }) },
  projects: { list: async () => {
    listCalls += 1;
    const now = structuredClone(list);
    return { projects: answer ? await answer(now) : now };
  } },
};
/** Settings a step turns on for the opens that follow. */
const hookValues: Record<string, unknown> = {};
const hookSettings: any = { ...settingsFor("careful"), read: async () => ({ status: "ready", revision: "1", values: { savePolicy: "careful", autoRefresh: false, ...hookValues } }) };
const register = () => {
  let hook: any;
  const stop = registerSessionHook({ addHook: (_: string, h: any) => { hook = h; return () => {}; } } as any, hookSettings);
  /** What the hook answers: the changed request, or undefined when it leaves the session alone. */
  const openRaw = (id: string): Promise<any> => {
    const request = { agentId: `a-${id}`, workspaceId: `ws_${id}`, provider: "claude", cwd: `/work/${id}`, reason: "create", purpose: "interactive", background: false, tools: [], env: {} };
    return hook({ request }, { paseo });
  };
  const open = async (id: string): Promise<string[]> => (await openRaw(id))?.appendSystemPrompt ?? [];
  return { open, openRaw, stop };
};
const { open, openRaw } = register();
const timed = async <T>(task: () => Promise<T>): Promise<[T, number]> => {
  const started = performance.now();
  const result = await task();
  return [result, performance.now() - started];
};
const realNow = Date.now;
/** The key cache and the pause between member updates are over. */
const later = () => {
  const now = Date.now() + 6 * 60_000;
  const real = realNow();
  Date.now = () => now + realNow() - real;
};

const dir = store.groupFolder("example-sites");
const member = (id: string, projectKey = `k-${id}`) => ({ projectId: `p_${id}`, projectKey, name: id });
const writeGroups = (members: any[], ...others: any[]) =>
  writeFileSync(groups.GROUPS_FILE, JSON.stringify({ version: 1, groups: [{ id: "example-sites", name: "Example sites", about: "", created: "2027-01-10", members }, ...others], retiredIds: [] }));
const otherGroup = (members: any[]) => ({ id: "other-sites", name: "Other sites", about: "", created: "2027-01-10", members });
const stored = () => JSON.parse(readFileSync(groups.GROUPS_FILE, "utf8")).groups[0].members.map((m: any) => `${m.projectId} ${m.projectKey}`);
const noteFile = (n: number) => path.join(dir, `memories/m${n}.md`);
const noteText = (n: number, title = `Note ${n}`) =>
  format.renderMemory({ id: `m${n}`, type: "context", title, description: "Shared", body: "", updated: "2027-01-10", created: "2027-01-10", by: null });
const writeNotes = (count: number) => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, "memories"), { recursive: true });
  for (let n = 1; n <= count; n += 1) writeFileSync(noteFile(n), noteText(n));
};

for (const { projectKey, projectDisplayName } of list) {
  await store.saveMemory({ key: projectKey, name: projectDisplayName }, user, { title: `Own ${projectDisplayName}`, description: "Own note", type: "context" });
}
const alone: Record<string, string> = {};
for (const id of ["shop", "blog", "docs"]) [alone[id]] = await open(id);

// Pipes stand in for a disk that hangs. Opening one for writing only works while something reads it.
const pipes = process.platform !== "win32";
const pipe = (file: string) => {
  rmSync(file, { force: true });
  execFileSync("mkfifo", [file]);
};
/** Opens every pipe that has a reader. Closing them ends those reads. */
const readers = (files: string[]): number[] =>
  files.flatMap((file) => {
    try {
      return [openSync(file, constants.O_WRONLY | constants.O_NONBLOCK)];
    } catch {
      return [];
    }
  });
/** Puts normal files back and ends the reads that still hang. Returns how many there were. */
const release = async (files: string[], restore: () => void): Promise<number> => {
  const open = readers(files);
  restore();
  open.forEach((fd) => closeSync(fd));
  await sleep(50);
  return open.length;
};

await step("1: a file with many decisions without an id doesn't hold up an open", async () => {
  const small = "# x\n<!-- ids: d=4 -->\n## One\n## [d2] Two\n## Three\n## [d2] Twice\n## [d6] Six\n### Last\n";
  const parsed = format.parseDecisions(small);
  assert.deepEqual([parsed.decisions.map((entry: any) => entry.id), parsed.nextDecision], [["d7", "d2", "d8", "d9", "d6", "d10"], 11]);
  const top = format.parseDecisions("## [d999998] a\n## b\n");
  assert.deepEqual(top.decisions.map((entry: any) => entry.id), ["d999998", "d999999"]);
  assert.throws(() => format.parseDecisions("## [d999999] a\n## b\n"), /No decision ids left/);

  const many = "## x\n".repeat(32_000);
  const own = store.projectFolder({ key: "k-docs", name: "docs" });
  writeNotes(0);
  writeFileSync(path.join(dir, "decisions.md"), many);
  writeGroups([member("shop")]);
  const [parts, group] = await timed(() => open("shop"));
  assert.equal(parts[0], alone.shop);
  assert.match(parts[1], /more not shown/);
  writeFileSync(path.join(own, "decisions.md"), many);
  const [, ownTime] = await timed(() => open("docs"));
  rmSync(path.join(own, "decisions.md"));
  assert(group < 1_500 && ownTime < 1_500, `took ${Math.round(group)} and ${Math.round(ownTime)} ms`);
});

if (pipes) {
  await step("project entries and save replies don't wait for a stuck group file", async () => {
    const { handleGet } = await import(root + "/server/handlers.ts");
    const { saveMemoryTool } = await import(root + "/server/tools.ts");
    const workspaceId = "ws_shop";
    const agent = { id: "agent", workspaceId, provider: "test", title: null };
    paseo.agents = { ref: () => ({ timeline: { append: async () => {} } }) };
    writeNotes(1);
    writeGroups([member("shop")]);
    pipe(noteFile(1));
    try {
      const [panel, loadTime] = await timed(() => handleGet({ workspaceId }, { paseo }, settingsFor("careful")));
      assert.equal(panel.budget.usedBytes, Buffer.byteLength(alone.shop));
      const [saved, saveTime] = await timed(() => saveMemoryTool.execute({
        kind: "memory", title: "Slow disk trial", type: "context", description: "Check the shared note",
        body: "See [[example-sites/m1]] for the full list.",
      }, { paseo, agent }));
      assert(!saved.isError, saved.text);
      assert.match(saved.text, /Prompt size unavailable\. Stored \d+\/65536 bytes/);
      assert(!saved.text.includes("point to nothing"));
      assert(loadTime < 800 && saveTime < 800, `took ${loadTime} and ${saveTime} ms`);
    } finally {
      await release([noteFile(1)], () => writeNotes(1));
    }
    await store.removeEntry({ key: "k-shop", name: "shop" }, user, "memory", "slow-disk-trial");
  });

  await step("2: notes that hang keep one read busy, and later opens don't wait", async () => {
    writeNotes(16);
    writeGroups([member("shop"), member("blog")]);
    const files = Array.from({ length: 16 }, (_, i) => noteFile(i + 1));
    files.forEach(pipe);
    // The member update after the last open is done before the clock moves.
    await sleep(50);
    later();
    await listProjects(paseo);
    listCalls = 0;
    const [first, slow] = await timed(() => open("shop"));
    const [second, fast] = await timed(() => Promise.all([open("blog"), open("shop")]));
    await sleep(50);
    const asked = listCalls;
    const hanging = await release(files, () => writeNotes(16));
    assert.deepEqual([first, ...second], [[alone.shop, FAILED], [alone.blog, FAILED], [alone.shop, FAILED]]);
    assert(slow > 1_900 && slow < 3_000 && fast < 500, `took ${Math.round(slow)} and ${Math.round(fast)} ms`);
    assert.equal(hanging, 1, "one read hangs");
    assert.equal(asked, 0, "no member update after a load that timed out");
    assert.match((await open("shop"))[1], /Note 16/, "the group is back");
  });

  await step("2: a group list that hangs keeps one read busy, also with many opens at once", async () => {
    writeNotes(1);
    writeGroups([member("shop")]);
    const text = readFileSync(groups.GROUPS_FILE, "utf8");
    pipe(groups.GROUPS_FILE);
    const [together, slow] = await timed(() => Promise.all(Array.from({ length: 10 }, () => open("shop"))));
    const [next, fast] = await timed(() => open("shop"));
    await sleep(50);
    const hanging = await release([groups.GROUPS_FILE], () => {
      rmSync(groups.GROUPS_FILE);
      writeFileSync(groups.GROUPS_FILE, text);
    });
    assert.deepEqual([...together, next], Array(11).fill([alone.shop]), "each gets its project, and no line about the group");
    assert(slow < 3_000 && fast < 500, `took ${Math.round(slow)} and ${Math.round(fast)} ms`);
    assert.equal(hanging, 1, "one read hangs");
    assert.match((await open("shop"))[1], /Note 1/, "the group is back");
  });

  await step("2: member updates after an open don't pile up either", async () => {
    writeNotes(1);
    const aside: string[] = [];
    later();
    await listProjects(paseo);
    for (let n = 0; n < 3; n += 1) {
      writeGroups([member("shop")]);
      await open("shop");
      // The update starts after this, so it's the only one that reads the pipe.
      pipe(groups.GROUPS_FILE);
      await sleep(50);
      aside.push(`${groups.GROUPS_FILE}.${n}`);
      renameSync(groups.GROUPS_FILE, aside[n]);
    }
    const hanging = await release(aside, () => writeGroups([member("shop")]));
    aside.forEach((file) => rmSync(file));
    assert.equal(hanging, 1, "one read hangs");
    assert.match((await open("shop"))[1], /Note 1/, "the group is back");
  });

  await step("4: a project that leaves while its notes load gets none", async () => {
    for (const change of ["leaves", "group is renamed", "moves to another group"]) {
      writeNotes(2);
      writeGroups([member("shop"), member("blog")]);
      pipe(noteFile(1));
      const opening = open("blog");
      let write = -1;
      for (let i = 0; i < 100 && write < 0; i += 1) {
        await sleep(10);
        [write = -1] = readers([noteFile(1)]);
      }
      if (change === "leaves") writeGroups([member("shop")]);
      else if (change === "moves to another group") writeGroups([member("shop")], otherGroup([member("blog")]));
      else writeFileSync(groups.GROUPS_FILE, readFileSync(groups.GROUPS_FILE, "utf8").replace("Example sites", "New name"));
      writeSync(write, noteText(1, "MARKER"));
      closeSync(write);
      const parts = await opening;
      if (change !== "group is renamed") assert.deepEqual(parts, [alone.blog], change);
      else assert.match(parts[1], /^# Group memory: New name\n[^]*MARKER/);
    }
  });
}

await step("3: an old project list doesn't undo a newer change", async () => {
  writeNotes(1);
  list = [project("shop", "k-old"), project("blog", "k-old"), project("docs", "k-docs")];
  writeGroups([member("shop", "k-old"), member("blog", "k-old")]);
  later();
  await listProjects(paseo);
  let send = () => {};
  answer = (projects) => new Promise((resolve) => { send = () => resolve(projects); });
  await open("shop");
  await sleep(50);
  answer = null;
  // shop gets a new key, and the user takes blog out of the group.
  list = [project("shop", "k-new"), ...list.slice(1)];
  const { groups: [card] } = await handleListGroups({}, { paseo });
  await groups.editGroup("example-sites", { name: "Example sites", about: "", projectIds: ["p_shop"], revision: card.revision }, await listProjects(paseo));
  assert.deepEqual(stored(), ["p_shop k-new"]);
  send();
  await sleep(100);
  assert.deepEqual(stored(), ["p_shop k-new"], "the old list isn't used");
  assert.equal((await resolveProject(paseo, "ws_shop")).key, "k-new", "and it doesn't replace the newer keys");
  assert(!(await open("blog")).join().includes("Note 1"));

  // An old list comes in after a newer one, and groups.json is the same: shop had blog's key for a moment.
  writeGroups([member("shop")]);
  list = [project("shop", "k-shop"), project("blog", "k-blog"), project("docs", "k-docs")];
  later();
  await listProjects(paseo);
  list = [project("shop", "k-blog"), ...list.slice(1)];
  answer = (projects) => new Promise((resolve) => { send = () => resolve(projects); });
  await open("shop");
  await sleep(50);
  answer = null;
  list = [project("shop", "k-shop"), ...list.slice(1)];
  await listProjects(paseo);
  send();
  await sleep(100);
  assert.deepEqual(stored(), ["p_shop k-shop"], "members aren't updated from it either");
  assert(!(await open("blog")).join().includes("Note 1"));

  // The same with a hand edit of groups.json in between.
  list = [project("shop", "k-new"), project("blog", "k-old"), project("docs", "k-docs")];
  const before = await groups.readGroups();
  writeGroups([member("shop", "k-hand")]);
  await groups.updateMembers([{ projectId: "p_shop", key: "k-new", name: "shop", rootPath: "/work/shop" }], before);
  assert.deepEqual(stored(), ["p_shop k-hand"]);
  list = [project("shop", "k-shop"), project("blog", "k-blog"), project("docs", "k-docs")];
  await listProjects(paseo);
});

await step("5: a match by key alone is checked with a fresh project list", async () => {
  writeNotes(1);
  list = [project("shop", "k-shop"), project("blog", "k-shop"), project("docs", "k-docs")];
  writeGroups([member("shop")]);
  await listProjects(paseo);
  assert.match((await open("blog")).join(), /Note 1/, "a clone is in the group");
  // blog gets its own remote. The key cache still has the old one.
  list = [project("shop", "k-shop"), project("blog", "k-blog"), project("docs", "k-docs")];
  assert.equal((await resolveProject(paseo, "ws_blog")).key, "k-shop");
  const moved = (await open("blog")).join();
  assert(!moved.includes("Note 1"), "it isn't a clone any more");
  assert(moved.includes("Own blog") && !moved.includes("Own shop"), "and it gets its own notes, not those of the key it had");
  assert.equal((await resolveProject(paseo, "ws_blog")).key, "k-blog");

  // Paseo answers that the clone isn't a project any more. It gets nothing, also not what it had before.
  list = [project("shop", "k-shop"), project("blog", "k-shop"), project("docs", "k-docs")];
  await listProjects(paseo);
  assert.match((await open("blog")).join(), /Own shop/);
  const all = list;
  list = [project("shop", "k-shop"), project("docs", "k-docs")];
  // The workspace is still there, only its project is gone from the list.
  paseo.workspaces.ref = (ws: string) => ({ refresh: async () => all.find((item) => item.projectId === `p_${ws.slice(3)}`) ?? null });
  const asked = listCalls;
  // It's a workspace without a project now, so the switch for the provider's own memory still applies.
  hookValues.turnOffClaudeMemory = true;
  const gone = await openRaw("blog");
  delete hookValues.turnOffClaudeMemory;
  assert.deepEqual([gone.appendSystemPrompt, gone.tools], [undefined, []], "no notes of the key it had");
  assert.equal(gone.env[CLAUDE_MEMORY_ENV], "1");
  assert.equal(listCalls, asked + 1, "and Paseo isn't asked a second time for a project it just said it doesn't have");
  assert.equal(await openRaw("blog"), undefined, "with the switch off the session is left as it is");
  list = [project("shop", "k-shop"), project("blog", "k-blog"), project("docs", "k-docs")];
  paseo.workspaces.ref = (ws: string) => ({ refresh: async () => list.find((item) => item.projectId === `p_${ws.slice(3)}`) ?? null });
  await listProjects(paseo);

  // The answer to the group check comes in after a newer list. The clone has its own remote in the newer one.
  list = [project("shop", "k-shop"), project("blog", "k-shop"), project("docs", "k-docs")];
  await listProjects(paseo);
  let sendOld = () => {};
  answer = (projects) => new Promise((resolve) => { sendOld = () => resolve(projects); });
  const opening = open("blog");
  await sleep(50);
  answer = null;
  list = [project("shop", "k-shop"), project("blog", "k-blog"), project("docs", "k-docs")];
  await listProjects(paseo);
  sendOld();
  const overtaken = (await opening).join();
  assert(!overtaken.includes("Note 1") && !overtaken.includes("Own shop"), "the overtaken answer doesn't keep it in the group");
  assert(overtaken.includes("Own blog"));

  for (const fails of [async () => { throw new Error("daemon is busy"); }, () => new Promise<any[]>(() => {})]) {
    list = [project("shop", "k-shop"), project("blog", "k-shop"), project("docs", "k-docs")];
    await listProjects(paseo);
    answer = fails;
    const [parts, took] = await timed(() => open("blog"));
    answer = null;
    assert.deepEqual([parts.length, parts[0].includes("Own shop")], [1, true], "only the project's part, and no line about the group");
    assert(took < 3_000, `took ${Math.round(took)} ms`);
  }
  // A member known by its id costs no extra request.
  later();
  await listProjects(paseo);
  await open("shop");
  await sleep(50);
  listCalls = 0;
  assert.match((await open("shop")).join(), /Note 1/);
  await sleep(50);
  assert.equal(listCalls, 0);
  list = [project("shop", "k-shop"), project("blog", "k-blog"), project("docs", "k-docs")];
  await listProjects(paseo);
});

await step("7: nothing of an open is left behind when the plugin unloads", async () => {
  const timers = new Map<unknown, number>();
  const { setTimeout: set, clearTimeout: clear } = globalThis;
  globalThis.setTimeout = ((task: any, ms: number, ...rest: any[]) => {
    const timer = set(() => { timers.delete(timer); task(...rest); }, ms);
    timers.set(timer, ms);
    return timer;
  }) as any;
  globalThis.clearTimeout = ((timer: any) => { timers.delete(timer); clear(timer); }) as any;
  try {
    writeNotes(1);
    writeGroups([member("shop", "k-before")]);
    later();
    const { open, stop } = register();
    assert.match((await open("shop")).join(), /Note 1/);
    stop();
    assert.deepEqual([...timers.values()], [], "no timer is left");
    await new Promise((resolve) => set(resolve, 5_300));
    assert.deepEqual(stored(), ["p_shop k-before"], "no member update");
    assert(!existsSync(path.join(dir, "usage.json")), "no usage counts");

    // Stopped while the member update waits for the project list.
    later();
    const second = register();
    let send = () => {};
    await listProjects(paseo);
    answer = (projects) => new Promise((resolve) => { send = () => resolve(projects); });
    await second.open("shop");
    await new Promise((resolve) => set(resolve, 50));
    second.stop();
    answer = null;
    send();
    await new Promise((resolve) => set(resolve, 50));
    assert.deepEqual(stored(), ["p_shop k-before"], "no member update from an old list request");

    // A registration after that one works as usual.
    later();
    const third = register();
    await third.open("shop");
    await new Promise((resolve) => set(resolve, 5_300));
    assert.deepEqual(stored(), ["p_shop k-shop"]);
    assert.equal(JSON.parse(readFileSync(path.join(dir, "usage.json"), "utf8")).newChats, 1);
    third.stop();

    // An open that is still running when the plugin loads again belongs to the old registration.
    if (pipes) {
      writeNotes(1);
      pipe(noteFile(1));
      const old = register();
      const opening = old.open("shop");
      await new Promise((resolve) => set(resolve, 100));
      old.stop();
      const next = register();
      const [write] = readers([noteFile(1)]);
      writeNotes(1);
      writeSync(write, noteText(1));
      closeSync(write);
      assert.match((await opening).join(), /Note 1/);
      assert.equal(await readUsage("example-sites"), null, "it isn't counted");
      next.stop();
    }
  } finally {
    Object.assign(globalThis, { setTimeout: set, clearTimeout: clear });
  }
});

finish("Group open");
