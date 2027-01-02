// One rollout case per process, like rollout-case.ts. Prints what the hook adds and the preview.
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import path from "node:path";
import { checkDataRoot, home, root } from "./env";

const kind = process.argv[2];
const dataRoot = path.join(home, "plugin-data", "project-memory");
mkdirSync(dataRoot, { recursive: true });
writeFileSync(
  path.join(dataRoot, "rollout.json"),
  JSON.stringify({ projectKeys: [kind === "key" ? "other" : "shop"], cwdPrefixes: [kind === "folder" ? "/elsewhere" : "/work"] }),
);
const store = await import(root + "/server/store.ts");
checkDataRoot(store.DATA_ROOT);
const { settingsFor } = await import("./preview-env");
const { registerSessionHook } = await import(root + "/server/hook.ts");
const { makePreviewHandler, handleGet } = await import(root + "/server/handlers.ts");
const paseo: any = {
  workspaces: { ref: () => ({ refresh: async () => ({ projectId: "p1", projectCustomName: null, projectDisplayName: "Shop", projectRootPath: "/work/shop", workspaceDirectory: "/work/shop-copy" }) }) },
  projects: { list: async () => ({ projects: [{ projectId: "p1", projectKey: "shop" }] }) },
  agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null, prevCursor: null } }) },
};
let open: any;
registerSessionHook({ addHook: (_name: string, hook: any) => { open = hook; return () => {}; } } as any, settingsFor("careful"));
const request = { agentId: "a1", workspaceId: "ws1", provider: "claude", cwd: "/work/shop-copy", reason: "create", purpose: "interactive", background: false, tools: [], env: {} };
const opened = await open({ request }, { paseo });
const preview = await makePreviewHandler(settingsFor("careful"))({ workspaceId: "ws1" }, { paseo });
const panel = await handleGet({ workspaceId: "ws1" }, { paseo }, settingsFor("careful"));
assert.equal(panel.hookEnabled, !!opened);
assert.equal(panel.budget.usedBytes, Buffer.byteLength(preview.prompt.join("\n\n")));
const groups = await import(root + "/server/groups.ts");
const { makeGetWorkspaceGroupHandler } = await import(root + "/server/group-handlers.ts");
await groups.createGroup({ id: "example-sites", name: "Example sites", about: "", projectIds: ["p1"] }, [{ projectId: "p1", key: "shop", name: "Shop", rootPath: "/work/shop" }]);
const group = await makeGetWorkspaceGroupHandler(settingsFor("careful"))({ workspaceId: "ws1" }, { paseo } as any);
console.log(JSON.stringify({ fit: group.notes.fit ?? null, hook: opened?.appendSystemPrompt ?? null, preview }));
process.exit();
