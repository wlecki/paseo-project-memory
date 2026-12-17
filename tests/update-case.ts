// What a project with notes but no groups gets: prompts, tool answers, chat rows, panel data and the
// files left behind. tests/update-1.5.0.json is the output of this file, run in a checkout of v1.5.0.
// tests/group-e2e.ts runs it here and compares.
process.env.TZ = "UTC";
const NOW = Date.parse("2026-12-20T12:00:00Z");
const RealDate = Date;
// Ages and dates are in the texts, so every run has to be on the same day.
globalThis.Date = class extends RealDate {
  constructor(...args: any[]) {
    super(...((args.length ? args : [NOW]) as [number]));
  }
  static now() {
    return NOW;
  }
} as any;

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, home, root } from "./env";
import { samples } from "./preview-samples";

const store = await import(root + "/server/store.ts");
checkDataRoot(store.DATA_ROOT);
const { writeSample } = await import("./preview-env");
const contribute = (await import(root + "/index.server.ts")).default;

// A project whose files and change log were written by 1.5.0, and the sample projects.
const shop = JSON.parse(readFileSync(path.join(import.meta.dir, "undo-1.5.0.json"), "utf8"));
for (const [name, text] of Object.entries<string>(shop.files)) {
  const file = path.join(store.projectFolder(shop.project), name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}
for (const sample of Object.values(samples)) writeSample(sample);
const projects: Record<string, { key: string; name: string }> = { shop: shop.project, ...samples };

const handlers = new Map<string, any>();
let hook: any;
let savePolicy = "careful";
contribute({
  handle: (contract: any, handler: any) => void handlers.set(contract.name, handler),
  registerSettings: () => ({ read: async () => ({ status: "ready", revision: "1", values: { savePolicy, backgroundAgents: true } }), subscribe: () => () => {} }),
  addHook: (name: string, handler: any) => {
    if (name === "agent.open.before") hook = handler;
    return () => {};
  },
} as any);
const rows: any[] = [];
const listed = (id: string) => ({ projectId: `p_${id}`, projectKey: projects[id].key, projectDisplayName: projects[id].name, projectRootPath: `/work/${id}` });
const paseo: any = {
  workspaces: { ref: (ws: string) => ({ refresh: async () => listed(ws.slice(3)) }) },
  projects: { list: async () => ({ projects: Object.keys(projects).map(listed) }) },
  agents: {
    ref: () => ({ timeline: { append: async (item: any) => void rows.push(item) } }),
    list: async () => ({ entries: [{ agent: { id: "agent-1", workspaceId: "ws_shop", title: "Fix login", provider: "claude", cwd: "/work/shop", status: "idle" } }], pageInfo: { hasMore: false } }),
  },
};
const open = (id: string, provider = "claude") =>
  hook({ request: { agentId: "agent-1", workspaceId: `ws_${id}`, provider, cwd: `/work/${id}`, reason: "create", purpose: "interactive", background: false, tools: [], env: {} } }, { paseo });
const rpc = (name: string, input: any) => handlers.get(name)({ workspaceId: "ws_shop", ...input }, { paseo });
/** Random ids and the temp folder differ in every run. */
const stable = (value: unknown) => JSON.parse(JSON.stringify(value ?? null).replace(/chg_[a-z0-9]+/g, "chg_x").replaceAll(home, "<home>"));
const digest = (text: string) => `${Buffer.byteLength(text, "utf8")} ${createHash("sha256").update(text).digest("hex")}`;

const out: Record<string, any> = { prompts: {}, calls: [] };
for (savePolicy of ["liberal", "careful"]) {
  for (const id of Object.keys(projects)) {
    const parts: string[] = (await open(id)).appendSystemPrompt;
    out.prompts[`${id}, ${savePolicy}`] = id === "shop" ? parts : parts.map(digest);
  }
}

const { tools } = await open("shop");
const agent = { id: "agent-1", workspaceId: "ws_shop", parentAgentId: null, provider: "claude", title: "Fix login", cwd: "/work/shop", background: false, metadata: {} };
const call = async (name: string, input: any, extra = {}) => {
  const tool = tools.find((item: any) => item.name === `project_memory_${name}`);
  out.calls.push([name, input, await tool.execute(tool.input.parse(input), { agent: { ...agent, ...extra }, paseo, signal: new AbortController().signal })]);
};
const long = "A body that is too long to be moved into the description. ".repeat(5);
for (const input of [{}, { query: "feed" }, { query: "nothing like this" }, { type: "status" }, { include_superseded: true }, { id: "d1" }, { id: "feed-times" }, { id: "d9" }, { id: "m1" }]) {
  await call("read", input);
}
await call("save", { kind: "memory", title: "Image sizes", description: "Product images are 800 px wide", type: "context", body: `${long}See [[d1]] and [[nope]].` });
await call("save", { kind: "memory", title: "Checkout move", description: "Step 3 of 5 is done", type: "status" });
await call("save", { kind: "memory", updates: "image-sizes", description: "Product images are 900 px wide" });
await call("save", { kind: "decision", title: "Ship weekly", why: "smaller releases", supersedes: ["d3"] });
await call("save", { kind: "decision", title: "Ship every week", why: "smaller releases" });
await call("save", { kind: "rule", title: "Use tabs" });
await call("read", { id: "image-sizes" });
await call("remove", { id: "checkout-move" });
await call("remove", { id: "d1" }, { parentAgentId: "parent" });
await call("remove", { id: "d1" });
await new Promise((resolve) => setTimeout(resolve, 50));
out.rows = stable(rows);

const recent = async () => (await rpc("memory.get", {})).recent;
out.undo = [];
for (const change of (await recent()).filter((item: any) => item.action !== "undo")) out.undo.push(stable(await rpc("memory.undo", { changeId: change.id })));
out.panel = stable(await rpc("memory.get", {}));
out.preview = stable(await rpc("memory.preview", {}));
out.calls = stable(out.calls);

// What a 2.0.0 user without groups also runs: the new panel section, the Groups screen and the watchers.
const stop = new AbortController();
handlers.get("memory.watch")({ workspaceId: "ws_shop" }, { push: async () => {}, signal: stop.signal, paseo });
if (handlers.has("group.get")) {
  handlers.get("groups.watch")({}, { push: async () => {}, signal: stop.signal, paseo });
  const none = await rpc("group.get", {});
  const list = await rpc("groups.list", {});
  if (none.status !== "none" || list.status !== "ready" || list.groups.length) throw new Error("there should be no groups");
  await (await import(root + "/server/usage.ts")).flushUsage();
}
await new Promise((resolve) => setTimeout(resolve, 200));
stop.abort();
for (const name of ["groups.json", "groups"]) if (existsSync(path.join(store.DATA_ROOT, name))) throw new Error(`${name} was created`);

const all = (readdirSync(store.DATA_ROOT, { recursive: true }) as string[]).filter((name) => statSync(path.join(store.DATA_ROOT, name)).isFile()).sort();
out.files = Object.fromEntries(all.map((name) => [name, digest(JSON.stringify(stable(readFileSync(path.join(store.DATA_ROOT, name), "utf8"))))]));
console.log(JSON.stringify(out, null, 1));
process.exit();
