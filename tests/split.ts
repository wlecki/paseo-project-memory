import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataRoot, home, root } from "./env";

const store = await import(root + "/server/store.ts");
const handlers = await import(root + "/server/handlers.ts");
checkDataRoot(store.DATA_ROOT);

const rootPath = "/work/repo/packages/app";
const folder = store.projectFolder({ key: `host:srv_test:${rootPath}` });
const serverFile = path.join(home, "server-id");
const remote = "remote:example.org/repo#subdir:packages/app";
function panel(workspaceId: string, other?: string, projectKey = remote, projectRootPath = rootPath) {
  const projects = [{ projectId: workspaceId, projectKey }];
  if (other) projects.push({ projectId: "other", projectKey: other });
  const paseo = {
    workspaces: { ref: () => ({ refresh: async () => ({
      projectId: workspaceId, projectRootPath, projectDisplayName: "App",
    }) }) },
    projects: { list: async () => ({ projects }) },
  };
  return {
    split: async () => (await handlers.handleGet({ workspaceId }, { paseo })).split,
    open: () => handlers.handleOpenFolder({ workspaceId, old: true, path: home }, { paseo }),
  };
}

function files() {
  return readdirSync(folder, { recursive: true }).sort().map((name) => {
    const file = path.join(folder, name);
    const stat = statSync(file);
    return [name, stat.mtimeMs, stat.isFile() ? readFileSync(file, "utf8") : null];
  });
}

const listed = panel("listed", "host:srv_test:/work/other");
writeFileSync(serverFile, "srv_wrong");
assert.equal(await listed.split(), null);
assert.ok(!existsSync(folder));
mkdirSync(folder, { recursive: true });
assert.equal(await listed.split(), null);
writeFileSync(folder + "/changes.json", "{broken");
writeFileSync(folder + "/decisions.md", "## [d1] Keep the lockfile\n- why: Repeatable builds\n");
const before = files();
assert.deepEqual(await listed.split(), { count: 1, folder });
let opened = "";
handlers.setLauncherForTests((target: string) => { opened = target; });
if (process.platform !== "win32") {
  await listed.open();
  assert.equal(opened, folder);
}
assert.deepEqual(files(), before);
rmSync(folder + "/decisions.md");
mkdirSync(folder + "/memories");
for (const id of ["one", "two"]) writeFileSync(folder + "/memories/" + id + ".md", "# Example\n");
const notes = files();
rmSync(serverFile);
const fallback = panel("fallback", "host:invalid/id:/work/other");
assert.equal(await fallback.split(), null);
writeFileSync(serverFile, "srv_test\n");
assert.deepEqual(await fallback.split(), { count: 2, folder });
assert.deepEqual(files(), notes);
assert.ok(!existsSync(store.projectFolder({ key: remote })));
assert.equal(await panel("local", undefined, "host:srv_other:/work/local").split(), null);
rmSync(folder + "/memories", { recursive: true });
assert.equal(await fallback.split(), null);
writeFileSync(folder + "/memories", "not a directory");
const broken = files();
const warn = console.warn;
let warnings = 0;
try {
  console.warn = () => { warnings++; };
  assert.equal(await fallback.split(), null);
  assert.equal(await fallback.split(), null);
  assert.equal(warnings, 1);
} finally {
  console.warn = warn;
}
assert.deepEqual(files(), broken);
rmSync(folder, { recursive: true });
assert.equal(await fallback.split(), null);
await assert.rejects(fallback.open());
assert.ok(!existsSync(folder));

const repo = path.join(home, "repo");
const link = path.join(home, "link");
mkdirSync(repo);
symlinkSync(repo, link, "junction");
const linked = panel("linked", undefined, remote, link);
const realFolder = store.projectFolder({ key: `host:srv_test:${realpathSync(repo)}` });
const linkFolder = store.projectFolder({ key: `host:srv_test:${link}` });
mkdirSync(realFolder, { recursive: true });
writeFileSync(path.join(realFolder, "decisions.md"), "## [d1] Keep the lockfile\n");
assert.deepEqual(await linked.split(), { count: 1, folder: realFolder });
assert.ok(!existsSync(linkFolder));
mkdirSync(linkFolder);
assert.deepEqual(await linked.split(), { count: 1, folder: realFolder });
writeFileSync(path.join(linkFolder, "decisions.md"), "## [d1] Use local fonts\n");
assert.deepEqual(await linked.split(), { count: 1, folder: linkFolder });
console.log("Split memory checks passed.");
