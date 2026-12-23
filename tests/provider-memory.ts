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
  workspaces: { ref: () => ({ refresh: async () => ({ projectId: "p1", projectDisplayName: "Shop", projectCustomName: null, projectRootPath: "/work/shop" }) }) },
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

for (const provider of ["codex", "codex/gpt-5.4"]) {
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
