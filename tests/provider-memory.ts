// Native memory settings apply independently at session open.
import { checkDataRoot, root } from "./env";
const store = await import(root + "/server/store.ts");
const hook = await import(root + "/server/hook.ts");
checkDataRoot(store.DATA_ROOT);
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };

const { memorySettings } = await import(root + "/shared/settings.ts");
const defaults = memorySettings.schema.parse({});
ok(defaults.turnOffClaudeMemory === false && defaults.turnOffCodexMemory === false, "both switches default to off");
const saved = memorySettings.schema.parse({ turnOffClaudeMemory: true });
ok(saved.turnOffClaudeMemory && !saved.turnOffCodexMemory, "saved Claude setting survives upgrade");
ok(defaults.groupsShortcut === false && saved.groupsShortcut === false, "the sidebar icon is off by default, also for saved settings from before");

const ENV = "CLAUDE_CODE_DISABLE_AUTO_MEMORY";
const paseo: any = {
  workspaces: { ref: (id: string) => ({ refresh: async () => id === "ws_alone" ? null : ({ projectId: "p1", projectDisplayName: "Shop", projectCustomName: null, projectRootPath: "/work/shop" }) }) },
  projects: { list: async () => ({ projects: [{ projectId: "p1", projectKey: "remote:example.com/acme/shop" }] }) },
};

/** Registers the hook with the given settings values and opens one agent. */
async function open(provider: string, values: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
  let handler: any;
  const settings = { read: async () => (values ? { status: "ready", revision: "1", values } : { status: "invalid", revision: "1", error: "x" }), subscribe: () => () => {} };
  hook.registerSessionHook({ addHook: (_n: string, h: any) => { handler = h; return () => {}; } } as any, settings as any);
  const request = { agentId: "a1", workspaceId: "wks_test", provider, cwd: "/work/shop", reason: "create", purpose: "interactive", title: "A", background: false, labels: {}, metadata: {}, tools: [], env: { KEEP: "yes" }, mcpServers: {}, ...extra };
  return handler({ request }, { paseo, signal: new AbortController().signal });
}

let r = await open("claude", { savePolicy: "careful", turnOffClaudeMemory: true });
ok(r?.env?.[ENV] === "1", "claude, setting on: auto-memory turned off");
ok(r?.env?.KEEP === "yes", "existing env kept");
r = await open("claude/claude-opus-5-5", { savePolicy: "careful", turnOffClaudeMemory: true });
ok(r?.env?.[ENV] === "1", "claude with a model id: turned off too");
r = await open("claude", { savePolicy: "careful" });
ok(r?.env?.[ENV] === undefined, "missing Claude setting leaves memory alone");
r = await open("claude", null);
ok(r?.env?.[ENV] === undefined, "unreadable settings leave Claude memory alone");
r = await open("claude", { savePolicy: "careful", turnOffClaudeMemory: false });
ok(r && r.env?.[ENV] === undefined && r.tools.length === 3, "claude, setting off: auto-memory left alone, memory still attached");
r = await open("codex", { savePolicy: "careful", turnOffClaudeMemory: true });
ok(r && r.env?.[ENV] === undefined, "codex: no Claude variable");
r = await open("pi", { savePolicy: "careful", turnOffClaudeMemory: true });
ok(r && r.env?.[ENV] === undefined, "pi: no Claude variable");
r = await open("claude", { savePolicy: "careful", turnOffClaudeMemory: true }, { background: true });
ok(r && r.env?.[ENV] === "1" && r.tools.length === 3 && r.appendSystemPrompt.length === 1, "background agent: memory, tools and Claude switch by default");
r = await open("claude", { savePolicy: "careful", turnOffClaudeMemory: true, backgroundAgents: false }, { background: true });
ok(r === undefined, "background agent with the setting off: hook skipped");
r = await open("claude", { savePolicy: "careful", turnOffClaudeMemory: true, backgroundAgents: false });
ok(r && r.tools.length === 3, "setting off only affects background agents");
r = await open("claude", null, { background: true });
ok(r && r.tools.length === 3, "unreadable settings: background agents get memory (default on)");
r = await open("claude", { savePolicy: "careful", turnOffClaudeMemory: true }, { purpose: "history" });
ok(r === undefined, "history open: hook skipped");

for (const values of [null, {}, { turnOffClaudeMemory: true }, { turnOffCodexMemory: false }]) {
  const result = await open("codex", values);
  ok(result && !result.wrap, "Codex needs explicit opt-in");
}
for (const provider of ["claude", "pi"]) {
  const result = await open(provider, { turnOffCodexMemory: true });
  ok(result && !result.wrap && !result.env[ENV], "Codex setting leaves " + provider + " alone");
}
const codexOnly = { turnOffCodexMemory: true };
r = await open("codex", codexOnly, { reason: "resume" });
ok(r?.wrap && !r.env[ENV], "Codex alone applies on resume");
r = await open("codex", codexOnly, { purpose: "history" });
ok(r === undefined, "Codex history opens are unchanged");
r = await open("codex", { ...codexOnly, backgroundAgents: false }, { background: true });
ok(r === undefined, "excluded Codex background agents are unchanged");

const both = { turnOffClaudeMemory: true, turnOffCodexMemory: true };
const alone = { workspaceId: "ws_alone" };
r = await open("codex-work", both);
ok(!r.wrap && !r.env[ENV] && r.tools.length === 3, "no provider API: no guess from the name");

let calls = 0;
const account = { provider: "work", extends: "claude", launchWrap: true };
const snapshot = async () => {
  calls++;
  return { entries: [
    account,
    { provider: "codex-work", extends: "codex", launchWrap: true, status: "loading" },
    { provider: "claude-work", extends: "claude" },
    { provider: "claude-acp", source: "custom", launchWrap: true },
    { provider: "codex-other", extends: "copilot", launchWrap: true },
    { provider: "no-wrap", extends: "codex", launchWrap: false },
    { provider: "disabled", extends: "codex", enabled: false, launchWrap: true },
  ] };
};
paseo.providers = { snapshot };
for (const id of ["codex", "claude/model", "pi", "antigravity/model", "copilot", "opencode", "omp"]) await open(id, both);
await open("work", both, { purpose: "history" });
await open("work", { ...both, backgroundAgents: false }, { background: true });
await open("work", {}, alone);
ok(calls === 0, "built-ins, excluded opens and no-project opens with both switches off skip the catalog");

const capabilities = { tools: true, appendSystemPrompt: true, disabledTools: [], mcpServers: true };
r = await open("antigravity/model", both, { capabilities, appendSystemPrompt: ["Earlier instructions"] });
ok(!r.wrap && !r.env[ENV] && r.tools.length === 3, "Antigravity gets the tools and no native memory changes");
ok(r.appendSystemPrompt[0] === "Earlier instructions" && r.appendSystemPrompt[1].includes("# Project memory"), "Antigravity keeps earlier instructions and gets the index");
r = await open("work/model", both, { capabilities });
ok(r.provider === "work/model" && r.capabilities === capabilities && r.env[ENV] === "1" && !r.wrap, "named Claude keeps its identity and capabilities");
ok(r.env.KEEP === "yes" && r.tools.length === 3 && r.appendSystemPrompt.length === 1, "named Claude keeps the project block and existing environment");
account.extends = "codex";
r = await open("work/model", both, { reason: "resume" });
ok(r.provider === "work/model" && r.wrap && !r.env[ENV], "a reassigned ID uses the new base on resume");
for (const id of ["claude-acp", "codex-other", "codex-unknown", "no-wrap", "disabled"]) {
  const result = await open(id, both);
  ok(!result.wrap && !result.env[ENV] && result.tools.length === 3, id + " gets no native changes");
}
for (const [id, settings] of [["claude-work", codexOnly], ["codex-work", { turnOffClaudeMemory: true }]] as const) {
  const result = await open(id, settings);
  ok(!result.wrap && !result.env[ENV] && result.tools.length === 3, id + " respects its own switch");
  ok(await open(id, settings, alone) === undefined, id + " without a project and switch off");
  const outside = await open(id, both, alone);
  ok(outside.provider === id && !outside.tools.length && !outside.appendSystemPrompt, id + " without a project gets no memory");
  ok(id === "codex-work" ? outside.wrap && !outside.env[ENV] : outside.env[ENV] === "1" && !outside.wrap, id + " native switch still applies");
}
for (const unavailable of [async () => { throw new Error("offline"); }, async () => new Promise(() => {})]) {
  paseo.providers.snapshot = unavailable;
  const started = performance.now();
  r = await open("work", both);
  ok(performance.now() - started < 1500 && !r.wrap && !r.env[ENV] && r.tools.length === 3 && r.appendSystemPrompt.length === 1, "catalog failure skips only native changes");
}
paseo.providers.snapshot = snapshot;
for (const provider of ["codex", "codex/gpt-5.4", "codex-work/model"]) {
  const result = await open(provider, { turnOffCodexMemory: true, turnOffClaudeMemory: true });
  ok(result.tools.length === 3 && !result.env[ENV] && result.env.KEEP === "yes", "Codex keeps tools and environment");
  for (const args of [["app-server"], ["app-server", "--enable", "goals"], ["mcp", "a b", "$HOME"]]) {
    const child = Bun.spawnSync([...result.wrap, "/usr/bin/printf", "%s\n", ...args]);
    const expected = args[0] === "app-server"
      ? [...args, "--disable", "memories", "-c", "memories.generate_memories=false", "-c", "memories.use_memories=false"]
      : args;
    ok(child.exitCode === 0 && child.stdout.toString() === expected.join("\n") + "\n", "launch " + args);
  }
}
console.log(`provider-memory: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
