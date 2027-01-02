// "What agents see": the normal layout stays the same, the sizes add up, and the preview is what
// the session hook and the read tool really give agents.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, root } from "./env";
import { now, samples } from "./preview-samples";
const store = await import(root + "/server/store.ts");
checkDataRoot(store.DATA_ROOT);
const { settingsFor, writeSample } = await import("./preview-env");
const prompt = await import(root + "/server/prompt.ts");
const tools = await import(root + "/server/tools.ts");
const refresh = await import(root + "/server/refresh.ts");
const shared = await import(root + "/shared/memory.ts");
const contribute = (await import(root + "/index.server.ts")).default;
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const bytes = (s: string) => Buffer.byteLength(s, "utf8");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const policies = ["careful", "liberal"];
const user = { agentId: null, agentTitle: null, by: "user" };

/** Size and SHA-256 per project and policy, including the original 1.4.0 fixtures for ordinary prompts. */
const golden = JSON.parse(readFileSync(path.join(import.meta.dir, "preview-golden.json"), "utf8"));
const isGolden = (text: string, [size, hash]: [number, string]) =>
  bytes(text) === size && createHash("sha256").update(text).digest("hex") === hash;

// --- the block: expected prompt text, sizes, reasons, what's left out
ok(same(Object.keys(golden.block), Object.keys(samples)), "every sample has golden output");
const blocks: Record<string, any> = {};
for (const [name, doc] of Object.entries(samples)) {
  for (const policy of policies) {
    const block = prompt.buildBlock(doc, policy, now);
    if (policy === "careful") blocks[name] = block;
    ok(isGolden(block.text, golden.block[name][policy]), `${name}, ${policy}: expected prompt text`);
    ok(prompt.buildInjection(doc, policy, now) === block.text, `${name}, ${policy}: buildInjection returns the block's text`);
    const sum = block.entries.reduce((total: number, entry: any) => total + entry.bytes, block.fixedBytes);
    ok(sum === bytes(block.text), `${name}, ${policy}: sizes add up (${sum} of ${bytes(block.text)})`);
    const active = [...doc.memories, ...doc.decisions.filter((d: any) => !d.supersededBy)].map((e: any) => e.id).sort();
    const listed = [...block.entries, ...block.leftOut].map((e: any) => e.id).sort();
    ok(same(listed, active), `${name}, ${policy}: every active entry is either shown or left out, once`);
    ok(block.entries.every((e: any) => e.bytes > 0 && block.text.includes(`[${e.id}]`)) && block.leftOut.every((e: any) => !block.text.includes(`[${e.id}]`)), `${name}, ${policy}: the lists match the text`);
  }
}
const reasons = (name: string) => Object.fromEntries(blocks[name].entries.map((e: any) => [e.id, e.reason]));
const countOf = (name: string, reason: string) => blocks[name].entries.filter((e: any) => e.reason === reason).length;
ok(same(blocks.small.entries.map((e: any) => [e.kind, e.id, e.reason]), [["memory", "image-sizes", "index"], ["memory", "cold-cache", "index"], ["decision", "d2", "decision"], ["decision", "d1", "decision"]]), "small: entries in order, a decision without a why isn't reported as cut");
ok(blocks.small.entries[3].bytes === bytes("\n- [d1] 2026-06-02: Use pnpm (+ details)\n  why: faster installs"), "a decision's size has its line, its why and their newlines");
ok(same(reasons("statusFull"), { "checkout-move": "status-full", "design-review": "status-full", "search-index": "status-full", "fourth-status": "index", "old-status": "index", "no-date": "index" }), "status: three in full, the rest in the index");
ok(same(reasons("statusCut"), { "long-status": "status-cut", "short-status": "status-full" }), "status over 1.5 KB is marked as cut");
ok(countOf("manyDecisions", "decision") === 15 && countOf("manyDecisions", "decision-title") === 15 && blocks.manyDecisions.leftOut.length === 10, "many decisions: 15 with why, 15 titles, 10 left out");
ok(countOf("whysDropped", "decision-why-dropped") > 0 && countOf("whysDropped", "decision") > 0 && countOf("whysDropped", "index") === 46, "whys left out from the oldest decisions, index untouched");
ok(countOf("indexDropped", "decision-why-dropped") === 15 && countOf("indexDropped", "index-compact") === 17 && !blocks.indexDropped.leftOut.some((e: any) => e.kind === "memory"), "compact lines keep the full index after whys are removed");
ok(blocks.oldNotes.text.includes("not confirmed since") && countOf("oldNotes", "index") === 4, "old notes stay in the index");
ok(countOf("hardCut", "status-collapsed") === 3 && blocks.hugeName.entries.length === 2 && !blocks.hugeName.leftOut.length, "collapse statuses or trim the name instead of cutting through the prompt");

// --- the plugin as Paseo runs it: hook and preview registered by index.server.ts
const projects: Record<string, { key: string; name: string }> = {};
let agents: any[] = [];
let listError: Error | null = null;
const listCalls: any[] = [];
const paseo: any = {
  workspaces: { ref: (id: string) => ({ refresh: async () => {
    if (id.startsWith("gone_")) return null;
    if (id.startsWith("down_")) throw new Error("workspace lookup timed out after 5000 ms");
    const project = projects[id.split("_")[0]] ?? { name: "Not in the project list" };
    return { projectId: id.split("_")[0], projectCustomName: null, projectDisplayName: project.name, projectRootPath: "/work/shop", workspaceDirectory: "/work/shop" };
  } }) },
  projects: { list: async () => ({ projects: Object.entries(projects).map(([projectId, { key, name }]) => ({ projectId, projectKey: key, projectCustomName: null, projectDisplayName: name, projectRootPath: "/work/shop" })) }) },
  agents: {
    list: async (options: any) => {
      listCalls.push(options);
      if (listError) throw listError;
      // Two pages, to check that the second one is read.
      const start = Number(options.page.cursor ?? 0);
      const end = start + Math.ceil(agents.length / 2);
      return { entries: agents.slice(start, end).map((agent) => ({ agent, project: { projectKey: "not-the-memory-key" } })), pageInfo: { hasMore: end < agents.length, nextCursor: String(end), prevCursor: null } };
    },
  },
};
function start(policy: string, autoRefresh = false) {
  const handlers: Record<string, any> = {};
  const hooks: Record<string, any> = {};
  const stop = contribute({
    registerSettings: () => settingsFor(policy, autoRefresh),
    handle: (contract: any, handler: any) => { handlers[contract.name] = handler; },
    addHook: (name: string, hook: any) => { hooks[name] = hook; return () => {}; },
  } as any);
  const request = (agentId: string, workspaceId: string, extra: any = {}) => ({ agentId, workspaceId, provider: "claude", cwd: "/work/shop", reason: "create", purpose: "interactive", title: agentId, background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {}, ...extra });
  return {
    stop,
    turnEnd: (id: string) => hooks["agent.turn.after"]({ agent: { id, parentAgentId: null } }, { paseo }),
    close: (id: string) => hooks["agent.close.after"]({ agent: { id } }, { paseo }),
    open: (agentId: string, workspaceId: string, extra?: any) => hooks["agent.open.before"]({ request: request(agentId, workspaceId, extra) }, { paseo }),
    preview: async (workspaceId: string) => {
      const out = await handlers["memory.preview"]({ workspaceId }, { paseo });
      ok(shared.memoryPreview.safeParse(out).success && Bun.deepEquals(shared.memoryPreview.parse(out), out), `${workspaceId}: the preview fits its schema`);
      return out;
    },
  };
}
const read = (policy: string, workspaceId: string) =>
  tools.makeReadTool(settingsFor(policy)).execute({ include_superseded: false }, { agent: { workspaceId }, paseo });

for (const [name, sample] of Object.entries(samples)) {
  projects[name] = { key: sample.key = `test:preview-${name}`, name: sample.name };
  writeSample(sample);
}
for (const policy of policies) {
  const plugin = start(policy);
  for (const name of Object.keys(samples)) {
    const opened = await plugin.open(`${policy}-${name}`, `${name}_ws`);
    const preview = await plugin.preview(`${name}_ws`);
    ok(same(preview.prompt, opened.appendSystemPrompt), `${name}, ${policy}: the preview is what the hook adds`);
    ok(preview.prompt[0].includes(`Save policy: ${policy}.`), `${name}, ${policy}: the policy comes from the settings`);
    ok(bytes(preview.prompt.join("\n\n")) === preview.entries.reduce((total: number, e: any) => total + e.bytes, preview.fixedBytes), `${name}, ${policy}: preview sizes add up`);
    const tool = await read(policy, `${name}_ws`);
    ok(!tool.isError && preview.toolsText === tool.text, `${name}, ${policy}: the tools-only text is the read tool's result`);
    if (golden.read[name]) ok(isGolden(tool.text, golden.read[name][policy]), `${name}, ${policy}: plain read is the same as in 1.4.0`);
    ok(preview.projectName === samples[name].name && !preview.leftOutByRollout && preview.loadError === null && same(preview.sessions, []), `${name}, ${policy}: name, no error, no sessions`);
  }
  plugin.stop();
}

// --- open sessions, with the refresh setting off
{
  const plugin = start("careful");
  const project = projects.shop = { key: "test:sessions", name: "Session shop" };
  projects.other = { key: "test:sessions-other", name: "Other shop" };
  // Another clone of the same repo: its own project id, the same memory.
  projects.clone = { key: project.key, name: "Session shop" };
  await store.saveMemory(project, user, { title: "First note", description: "one", type: "context" });
  const agent = (id: string, workspaceId: string, extra: any = {}) => ({ id, workspaceId, title: `Chat ${id}`, provider: "claude", cwd: "/work/shop", status: "idle", ...extra });
  const states = async () => Object.fromEntries((await plugin.preview("shop_a")).sessions.map((s: any) => [s.agentId, s.state]));

  agents = [agent("agy", "shop_a", { provider: "antigravity" })];
  const openAgy = (reason: string) => plugin.open("agy", "shop_a", { provider: "antigravity/model", reason });
  await openAgy("create");
  ok((await states()).agy === "current", "a new Antigravity chat gets the project prompt");
  await openAgy("refresh");
  ok((await states()).agy === "current", "an unchanged hook refresh keeps the known Antigravity prompt");
  await plugin.open("old", "shop_a");
  await plugin.open("writer", "shop_b");
  await plugin.open("tools", "shop_a", { provider: "copilot" });
  await plugin.open("elsewhere", "other_a");
  await plugin.open("hidden", "shop_a", { background: true });
  const before = refresh.sessionHash("writer");
  await store.saveMemory(project, user, { title: "Second note", description: "two", type: "gotcha" });
  ok((await states()).agy === "outdated", "an Antigravity chat can have an older prompt");
  for (const reason of ["resume", "import", "refresh"]) {
    await openAgy(reason);
    ok((await states()).agy === "unknown", reason + " can't confirm the prompt in an existing Antigravity chat");
  }
  await plugin.open("agy", "shop_a", { provider: "antigravity", capabilities: { appendSystemPrompt: false } });
  ok((await states()).agy === "unknown", "a host that skips the prompt can't confirm the version");
  refresh.markFresh("writer", before, await refresh.currentHash(project));
  await plugin.open("new", "clone_a", { provider: "codex/some-model" });
  agents = [
    agent("old", "shop_a"), agent("writer", "shop_b", { status: "running" }), agent("new", "clone_a", { provider: "codex", title: null }),
    agent("tools", "shop_a", { provider: "copilot" }), agent("before-plugin", "shop_a"), agent("elsewhere", "other_a"), agent("no-workspace", undefined),
    // Paseo leaves these out of the list already.
    agent("hidden", "shop_a", { background: true }), agent("helper", "shop_a", { internal: true }), agent("closed", "shop_a", { status: "closed" }), agent("archived", "shop_a", { archivedAt: "2026-06-01T00:00:00Z" }),
  ];
  ok(same(await states(), { old: "outdated", writer: "current", new: "current", tools: "tools-only", "before-plugin": "unknown" }), "states: " + JSON.stringify(await states()));
  const sessions = (await plugin.preview("shop_a")).sessions;
  ok(same(sessions[0], { agentId: "old", title: "Chat old", provider: "claude", state: "outdated" }) && sessions.find((s: any) => s.agentId === "new").title === null, "a session has its id, title, provider and state");
  ok(listCalls.every((options) => !options.includeBackground && !options.filter.includeBackground && !options.filter.includeArchived), "background agents are never asked for");

  // Paseo may rerun the hook for a live session after a plugin restart, without reopening it.
  agents = [
    agent("old", "shop_a"), agent("new", "clone_a", { provider: "codex" }), agent("before-plugin", "shop_a"),
    agent("writer", "shop_b", { provider: "antigravity" }),
  ];
  for (const { id, provider, workspaceId } of agents) await plugin.open(id, workspaceId, { provider, reason: "refresh" });
  ok(same(await states(), { old: "unknown", new: "current", "before-plugin": "unknown", writer: "unknown" }),
    "refresh: only known when the same provider already had this memory");
  await plugin.open("old", "shop_a", { reason: "resume" });
  ok((await states()).old === "current", "a resumed session is known again");
  plugin.close("new");
  ok((await states()).new === "unknown", "a listed agent without a recorded open is unknown");

  listError = new Error("daemon is busy");
  const unlisted = await plugin.preview("shop_a");
  ok(unlisted.sessions === null && unlisted.prompt[0].includes("[second-note]"), "the preview still works when sessions can't be listed");
  listError = null;

  const listed = agents;
  agents = [listed[0], agent("in-gone", "gone_a"), agent("in-unlisted", "unlisted_a")];
  ok(same(Object.keys(await states()), ["old"]), "a workspace or project that is gone has no sessions, the others are still listed");
  agents = [listed[0], agent("in-down", "down_a")];
  ok((await plugin.preview("shop_a")).sessions === null, "a failed workspace lookup isn't hidden: the sessions couldn't be listed");
  agents = [agent("in-down", "down_a")];
  ok((await plugin.preview("shop_a")).sessions === null, "only failed lookups: not an empty list");

  // --- memory that can't load
  const folder = store.projectFolder(project);
  agents = [agent("old", "shop_a"), agent("tools", "shop_a", { provider: "copilot" })];
  writeFileSync(`${folder}/decisions.md`, "# Decisions\n\n" + "x".repeat(300 * 1024));
  const opened = await plugin.open("too-big", "shop_a");
  const tooBig = await plugin.preview("shop_a");
  ok(same(tooBig.prompt, opened.appendSystemPrompt) && tooBig.prompt[0].startsWith("Project memory couldn't load: decisions.md is 300 KB"), "too big: the preview has the line agents get");
  ok(tooBig.fixedBytes === bytes(tooBig.prompt[0]) && !tooBig.entries.length && tooBig.prompt[0].endsWith(tooBig.loadError), "too big: all fixed text, and the reason");
  const refused = await read("careful", "shop_a");
  ok(refused.isError && tooBig.toolsText === refused.text, "too big: the tools-only text is the read tool's answer");
  ok(same(tooBig.sessions.map((s: any) => s.state), ["unknown", "tools-only"]), "too big: nothing to compare sessions with");

  // Any other error: the hook adds nothing, so the preview is empty.
  rmSync(`${folder}/decisions.md`);
  mkdirSync(`${folder}/decisions.md`);
  const skipped = await plugin.open("broken", "shop_a");
  const broken = await plugin.preview("shop_a");
  ok(skipped === undefined && same(broken.prompt, []) && broken.toolsText === "" && !!broken.loadError, "unreadable: no prompt, with the error: " + broken.loadError);
  plugin.stop();
}

// --- the plugin's own refresh reopens the session, so its state is known afterwards
{
  const plugin = start("careful", true);
  const project = projects.auto = { key: "test:auto-refresh", name: "Auto shop" };
  agents = [{ id: "auto", workspaceId: "auto_ws", title: null, provider: "claude", cwd: "/work/shop", status: "idle" }];
  let reloads = 0;
  paseo.agents.ref = () => ({
    refresh: async () => ({ agent: { ...agents[0], activeTurn: null, pendingPermissions: [] } }),
    backgroundWork: { list: async () => [] },
    reload: async () => { reloads++; await plugin.open("auto", "auto_ws", { reason: "refresh" }); },
  });
  await plugin.open("auto", "auto_ws");
  await store.saveMemory(project, user, { title: "Auto note", description: "one", type: "context" });
  ok((await plugin.preview("auto_ws")).sessions[0].state === "outdated", "auto refresh: outdated until the reopen");
  plugin.turnEnd("auto");
  await new Promise((resolve) => setTimeout(resolve, 3500));
  ok(reloads === 1 && (await plugin.preview("auto_ws")).sessions[0].state === "current", "auto refresh: up to date after the reopen");
  plugin.stop();
}

// --- with a group: both parts, and sessions are up to date only when both match
{
  const groups = await import(root + "/server/groups.ts");
  projects.member = { key: "test:group-member", name: "Member shop" };
  projects.outsider = { key: "test:group-outsider", name: "Outsider shop" };
  const listed = ["member", ...Object.keys(samples)].map((id) => ({ projectId: id, key: projects[id].key, name: projects[id].name, rootPath: "/work/shop" }));
  const group = await groups.createGroup({ id: "example-sites", name: "Example sites", about: "Small sites", projectIds: listed.map((p) => p.projectId) }, listed);
  const ref = groups.groupRefOf(group);
  const draft = (title: string, extra: any = {}) => ({ kind: "memory", type: "gotcha", title, description: "d".repeat(150), body: "", applies: null, ...extra });
  const member = { key: projects.member.key, name: projects.member.name };
  await store.saveDecision(member, user, { title: "The project's d1" });
  const session = (id: string, workspaceId: string) => ({ id, workspaceId, title: id, provider: "claude", cwd: "/work/shop", status: "idle" });
  const total = (preview: any) => preview.entries.reduce((sum: number, e: any) => sum + e.bytes, preview.fixedBytes);

  // A group without entries: its sentence, the same in the hook, the preview and the plain read.
  {
    const sentence = "# Group memory: Example sites\nAbout: Small sites\nNothing shared yet. Only the user can share notes with this group. It's for stable facts that agents in all its projects need: how the projects relate, where things live, traps they share. If you find one, say so in the chat. Decisions and work in progress usually belong in the project itself.";
    const plugin = start("careful");
    agents = [session("early", "member_ws")];
    const opened = await plugin.open("early", "member_ws");
    const preview = await plugin.preview("member_ws");
    ok(preview.prompt.length === 2 && preview.prompt[1] === sentence && same(preview.prompt, opened.appendSystemPrompt), "empty group: the preview is what the hook adds");
    ok(total(preview) === bytes(preview.prompt.join("\n\n")), "empty group: the sizes add up");
    ok(preview.entries.every((e: any) => e.reason !== "shared") && preview.leftOut.length === 0, "empty group: no shared entries");
    const tool = await read("careful", "member_ws");
    const expected = "\nGroup memory: Example sites (shared notes, read only)\nNothing shared yet. Only the user can share notes with this group. It's for stable facts that agents in all its projects need: how the projects relate, where things live, traps they share. If you find one, say so in the chat. Decisions and work in progress usually belong in the project itself.\n\nPass `id`";
    ok(preview.toolsText === tool.text && tool.text.includes(expected), "empty group: the tools-only text has the sentence, like the read tool");
    ok((await plugin.preview("outsider_ws")).prompt.length === 1, "empty group: nothing for a project outside it");
    ok(same((await plugin.preview("member_ws")).sessions.map((s: any) => s.state), ["current"]), "empty group: the session is up to date");
    // The first note changes the group's hash and the text.
    await store.addGroupEntry(ref, { kind: "decision", title: "The group's d1", why: "shared", details: null, applies: "new sites" });
    ok(same((await plugin.preview("member_ws")).sessions.map((s: any) => s.state), ["outdated"]), "empty group: the first note makes the session out of date");
    ok(!(await plugin.preview("member_ws")).toolsText.includes("Nothing shared yet"), "the sentence is gone with the first note");
    agents = [];
    plugin.stop();
  }

  for (const policy of policies) {
    const plugin = start(policy);
    const opened = await plugin.open(`group-${policy}`, "member_ws");
    const preview = await plugin.preview("member_ws");
    ok(preview.prompt.length === 2 && same(preview.prompt, opened.appendSystemPrompt), `group, ${policy}: both parts are what the hook adds`);
    ok(total(preview) === bytes(preview.prompt.join("\n\n")), `group, ${policy}: the total covers both parts`);
    ok(same(preview.entries.map((e: any) => [e.id, e.reason]), [["d1", "decision"], ["example-sites/d1", "shared"]]), `group, ${policy}: project and group entries have their own ids`);
    const tool = await read(policy, "member_ws");
    ok(preview.toolsText === tool.text && tool.text.includes("Group memory: Example sites") && tool.text.includes("[example-sites/d1]"), `group, ${policy}: the tools-only text has the group, like the read tool`);
    const outside = await plugin.preview("outsider_ws");
    ok(outside.toolsText === (await read(policy, "outsider_ws")).text && !outside.toolsText.includes("Group memory"), `group, ${policy}: the tools-only text of a project outside it`);
    ok(outside.prompt.length === 1, `group, ${policy}: nothing for a project outside it`);
    plugin.stop();
  }

  const plugin = start("careful");
  const states = async () => Object.fromEntries((await plugin.preview("member_ws")).sessions.map((s: any) => [s.agentId, s.state]));
  agents = [session("before", "member_ws"), session("after", "member_ws")];
  await plugin.open("before", "member_ws");
  for (let n = 1; n <= 20; n++) await store.addGroupEntry(ref, draft(`Shared ${n}`));
  await plugin.open("after", "member_ws");
  ok(same(await states(), { before: "outdated", after: "current" }), "group change: the older session is out of date");
  const before = refresh.sessionHash("after");
  await store.saveMemory(member, user, { title: "Own note", description: "x", type: "context" });
  refresh.markFresh("after", before, await refresh.currentHash(member));
  ok((await states()).after === "current", "an own save leaves both hashes matching");
  await plugin.open("before", "member_ws", { reason: "refresh" });
  ok((await states()).before === "unknown", "refresh: unknown when only the group's hash was different");

  const preview = await plugin.preview("member_ws");
  ok(preview.leftOut.length > 0 && preview.leftOut.every((e: any) => e.id.startsWith("example-sites/")) && preview.entries.filter((e: any) => e.reason === "shared").length + preview.leftOut.length === 21, "what the group left out is listed");
  for (const name of Object.keys(samples)) {
    const opened = await plugin.open(`group-${name}`, `${name}_ws`);
    const got = await plugin.preview(`${name}_ws`);
    ok(same(got.prompt, opened.appendSystemPrompt) && total(got) === bytes(got.prompt.join("\n\n")) && bytes(got.prompt.join("\n\n")) <= shared.INJECT_BUDGET_BYTES, `${name}, with a full group: same as the hook, within the budget`);
  }

  // The group can't load: one line, and the project's part as usual.
  writeFileSync(`${store.groupFolder("example-sites")}/decisions.md`, "x".repeat(300 * 1024));
  const opened = await plugin.open("no-group", "member_ws");
  const failed = await plugin.preview("member_ws");
  ok(same(failed.prompt, opened.appendSystemPrompt) && failed.prompt[0] === preview.prompt[0] && failed.prompt[1].startsWith("Group memory couldn't load"), "group can't load: the preview has the line agents get");
  ok(failed.toolsText === (await read("careful", "member_ws")).text && failed.toolsText.includes("Group memory couldn't load"), "group can't load: the tools-only text says so too");
  ok(failed.loadError === null && total(failed) === bytes(failed.prompt.join("\n\n")), "group can't load: the project loaded, and the sizes add up");
  plugin.stop();
  agents = [];
}

// --- labels and sizes in the panel
{
  const format = await import(root + "/client/format.ts");
  for (const text of ["", "plain", "zażółć", "…·–", "日本", "🙂 ok", "\ud800 lone", ...Object.values(blocks).map((block) => block.text)]) {
    ok(format.utf8Bytes(text) === bytes(text), `utf8Bytes: ${JSON.stringify(text.slice(0, 20))}`);
  }
  ok(format.formatSize(0) === "0 KB" && format.formatSize(40) === "<0.1 KB" && format.formatSize(100) === "0.1 KB" && format.formatSize(5325) === "5.2 KB" && format.formatSize(12288) === "12 KB", "formatSize: like the meter, and small sizes aren't 0");
  ok(format.formatBytes(0) === "0 B" && format.formatBytes(184) === "184 B" && format.formatBytes(1000) === "1,000 B" && format.formatBytes(11912) === "11,912 B" && format.formatBytes(1234567) === "1,234,567 B", "formatBytes: exact, with thousands separators");
  ok(same(Object.keys(format.BLOCK_REASONS), shared.blockReason.options) && same(Object.keys(format.SESSION_STATES), shared.sessionState.options), "every reason and session state has a label");
  ok(format.blockLabel("status-full", true) === "recent status, full body with shortened title or description", "a full body can still have a shortened heading");
  ok(format.blockLabel("status-full", false) === "recent status, in full", "ordinary status label stays unchanged");
  ok(format.BLOCK_REASONS["status-cut"].includes(`${format.formatKb(shared.FRESH_STATUS_INJECT_MAX)} KB`), "the cut label matches the limit");
}

// --- a change while the first request is still running loads again
{
  const { QueryClient, QueryObserver } = await import("@tanstack/react-query");
  const { previewQueryKey, refreshMemory } = await import(root + "/client/query.ts");
  const client = new QueryClient();
  const answers: Array<(value: string) => void> = [];
  const observer = new QueryObserver(client, {
    queryKey: previewQueryKey("ws", "test:first"),
    queryFn: () => new Promise<string>((resolve) => answers.push(resolve)),
  });
  const stop = observer.subscribe(() => {});
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  await settle();
  const refreshed = refreshMemory(client, "ws");
  await settle();
  ok(answers.length === 2, `a change during the first request starts a new one (${answers.length})`);
  answers[1]?.("after the change");
  answers[0]("before the change");
  await Promise.race([refreshed, settle()]);
  ok(observer.getCurrentResult().data === "after the change", "the answer from before the change is ignored");
  observer.setOptions({ queryKey: previewQueryKey("ws", "test:second"), queryFn: async () => "another project" });
  ok(observer.getCurrentResult().data === undefined, "a project change hides the previous preview immediately");
  await settle();
  ok(observer.getCurrentResult().data === "another project", "the preview loads for the new key");
  stop();
  client.clear();
}

// --- reopen after an edit, poll, and retry after a project switch
{
  const { QueryClient, QueryObserver } = await import("@tanstack/react-query");
  const { memoryQueryKey, previewOptions, shownPreview, previewBudget, refreshMemory } = await import(root + "/client/query.ts");
  const { PROJECT_CHANGED } = await import(root + "/server/group-load.ts");
  const client = new QueryClient();
  let project = "test:first";
  const memory = new QueryObserver(client, {
    queryKey: memoryQueryKey("ws"),
    queryFn: async () => project,
  });
  const stopMemory = memory.subscribe(() => {});
  await memory.refetch({ cancelRefetch: false });

  let usedBytes = 10;
  let loadError: string | null = null;
  const options = (open: boolean, workspace = "ws", key = memory.getCurrentResult().data) => ({
    ...previewOptions(workspace, key, open),
    queryFn: async () => {
      if (key !== project) throw new Error(PROJECT_CHANGED);
      return { projectKey: key, prompt: [String(usedBytes)], budget: { usedBytes }, loadError, leftOutByRollout: false };
    },
  });
  const observer = new QueryObserver(client, options(true));
  const stop = observer.subscribe(() => {});
  const visible = () => shownPreview(observer.getCurrentResult());
  const meter = () => previewBudget(visible())?.usedBytes;
  const finish = () => observer.refetch({ cancelRefetch: false });
  await finish();
  ok(meter() === 10, "the preview and meter load together");
  observer.setOptions(options(false));
  usedBytes = 20;
  await refreshMemory(client, "ws");
  observer.setOptions(options(true));
  ok(observer.getCurrentResult().isFetching && !visible() && meter() === undefined, "reopen hides the old text and meter during the first fetch");
  await finish();
  ok(visible()?.prompt[0] === "20" && meter() === 20, "reopen shows the edit");

  usedBytes = 30;
  const poll = observer.refetch();
  ok(options(true).refetchInterval === 30_000 && visible()?.prompt[0] === "20" && meter() === 20, "a poll keeps the last successful preview and meter visible");
  await poll;
  ok(meter() === 30, "the poll updates the meter");
  loadError = "refused";
  await observer.refetch();
  ok(visible()?.loadError === loadError && meter() === undefined, "a refusal shows the explanation without a meter");
  loadError = null;
  await observer.refetch();
  project = "test:second";
  await observer.refetch();
  ok(observer.getCurrentResult().isError && !visible() && meter() === undefined, "a failed poll hides cached text and meter");
  await refreshMemory(client, "ws");
  ok(memory.getCurrentResult().data === project, "retry refreshes the main project's key");
  observer.setOptions(options(true));
  await finish();
  ok(visible()?.projectKey === project && meter() === 30, "retry recovers using the new project");
  observer.setOptions(options(true, "other"));
  ok(observer.getCurrentResult().data === undefined && !visible(), "the same project in another workspace has a separate cache");
  stop();
  stopMemory();
  client.clear();
}

// --- left out by rollout.json, which is read once per process
for (const kind of ["key", "folder", "listed"]) {
  const result = spawnSync(process.execPath, [path.join(import.meta.dir, "preview-rollout-case.ts"), kind], { encoding: "utf8" });
  let got: any = null;
  try { got = JSON.parse(result.stdout.trim().split("\n").pop() ?? ""); } catch { console.log(result.stdout + result.stderr); }
  ok(same(got?.fit, kind === "listed" ? { shown: 0, total: 0 } : null), `rollout, ${kind}: the group's fit is only there when agents get a prompt`);
  if (kind === "listed") ok(got?.preview.leftOutByRollout === false && same(got.preview.prompt, got.hook) && got.hook.length === 1, "rollout: a listed project has a normal preview");
  else ok(got?.preview.leftOutByRollout === true && got.hook === null && same(got.preview.prompt, []) && got.preview.toolsText === "", `rollout, ${kind} not listed: no memory, in the hook and the preview`);
}

console.log(`preview: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
process.exit();
