// One rollout case per process: server/rollout.ts reads rollout.json once, when it loads.
// Prints the answers as JSON for rollout.ts to check.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, home, root } from "./env";

const dataRoot = path.join(home, "plugin-data", "project-memory");
const kind = process.argv[2];
if (kind !== "missing") {
  mkdirSync(dataRoot, { recursive: true });
  const content =
    kind === "limited"
      ? JSON.stringify({ projectKeys: ["k1"], cwdPrefixes: ["/a"] })
      : '{ "projectKeys": ["k1"], ';
  writeFileSync(path.join(dataRoot, "rollout.json"), content);
}
const store = await import(root + "/server/store.ts");
checkDataRoot(store.DATA_ROOT);
const rollout = await import(root + "/server/rollout.ts");
// A session in a workspace without a project, with the switch for the provider's own memory on.
const { registerSessionHook } = await import(root + "/server/hook.ts");
let hook: any;
const hookSettings: any = {
  read: async () => ({ status: "ready", revision: "1", values: { turnOffClaudeMemory: true } }),
  subscribe: () => () => {},
};
registerSessionHook({ addHook: (_: string, handler: any) => { hook = handler; return () => {}; } } as any, hookSettings);
const paseo = { workspaces: { ref: () => ({ refresh: async () => null }) }, projects: { list: async () => ({ projects: [] }) } };
const request = { agentId: "a1", workspaceId: "ws_alone", provider: "claude", cwd: "/a", reason: "create", purpose: "interactive", background: false, tools: [], env: {} };
console.error = () => {};
const opened = await hook({ request }, { paseo });
console.log(
  JSON.stringify({
    nativeOffWithoutProject: opened !== undefined,
    cwdA: rollout.cwdAllowed("/a"),
    cwdAB: rollout.cwdAllowed("/a/b"),
    cwdAb: rollout.cwdAllowed("/ab"),
    cwdX: rollout.cwdAllowed("/x/y"),
    k1: rollout.hookEnabledFor("k1"),
    k2: rollout.hookEnabledFor("k2"),
    noProject: rollout.hookEnabledWithoutProject(),
  }),
);
process.exit();
