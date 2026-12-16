// The secret check: what it refuses, what it lets through, and that every way to save uses it.
// Fake tokens are built from parts, so secret scanners don't flag this file.
import { existsSync, readFileSync } from "node:fs";
import { checkDataRoot, root } from "./env";
const { findSecret } = await import(root + "/server/secrets.ts");
const store = await import(root + "/server/store.ts");
const tools = await import(root + "/server/tools.ts");
checkDataRoot(store.DATA_ROOT);
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const user = { agentId: null, agentTitle: null, by: "user" };
const a = (n: number) => "aB3dE5fG7h".repeat(10).slice(0, n);

const secrets: Record<string, string> = {
  "a private key": "-----BEGIN " + "OPENSSH PRIVATE KEY-----",
  "an AWS access key": "AKIA" + "IOSFODNN7EXAMPLE",
  "a GitHub token": "gh" + "p_" + a(36),
  "a GitLab token": "glpat" + "-" + a(20),
  "an npm token": "npm" + "_" + a(36),
  "a Slack token": "xoxb" + "-123456789012-" + a(12),
  "a Google API key": "AIza" + a(35),
  "a Stripe key": "sk" + "_live_" + a(24),
  "an API key": "sk" + "-ant-api03-" + a(40),
  "a JSON web token": ["eyJhbGciOiJIUzI1", "eyJzdWIiOiIxMjM0", a(20)].join("."),
  "a login in a URL": "postgres://app:" + "s3cretPassw0rd" + "@db.example.com/app",
};
for (const [name, text] of Object.entries(secrets)) ok(findSecret(`Use ${text} for this.`) === name, `${name}: ${findSecret(`Use ${text} for this.`)}`);

const value = "hunter2" + "hunter2";
for (const text of [`password: ${value}`, `DB_PASSWORD='${value}'`, `MYSQL_PWD="${value}" mysqldump`, `PSI_API_KEY=${value}`, `"apiKey": "${value}"`, `'secret' => '${value}'`, `define('DB_PASSWORD', '${value}');`, `auth_token = ${value}`]) {
  ok(findSecret(text) === "a password or key", `assignment: ${text.replaceAll(value, "...")}`);
}

// Notes like these say where a secret is or talk about one, so they must be saved.
for (const text of [
  "The API key is in .env as PSI_API_KEY",
  "password: kept in 1Password",
  "password: 1Password",
  "secret key: AUTH0_CLIENT_SECRET in .env",
  "api_key: R2_ACCESS_KEY_ID",
  "token: GITHUB_TOKEN_V2",
  "Password: required",
  'MYSQL_PWD="$(wp config get DB_PASSWORD)" mysqldump --no-defaults',
  "API_KEY=${API_KEY_V2}",
  "api_key: <your-key-123>",
  "apiKey: process.env.KEY2",
  "'secret' => getenv('APP_SECRET2')",
  "token: https://github.com/settings/tokens2",
  "access_key: ~/.ssh/id_ed25519",
  "Local database: postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  "git@github.com:wlecki/paseo-project-memory.git at 2d2f969f0a6c1b2d3e4f5a6b7c8d9e0f1a2b3c4d",
  "The .sk-loading-spinner-container-wrapper class hides it",
  "printf '%s' \"$P\" | ddev exec \"wp user update --user_pass\"",
  "Authenticate with the full login and a dedicated app password on port 465",
]) ok(findSecret(text) === null, `let through: ${text} -> ${findSecret(text)}`);

// Text built to make a pattern slow.
for (const text of ["sk-" + "a-".repeat(10_000), "password" + " ".repeat(20_000), "a://".repeat(5_000), "eyJ" + "a".repeat(20_000), "-----BEGIN " + "A ".repeat(10_000)]) {
  const start = performance.now();
  findSecret(text);
  ok(performance.now() - start < 200, `fast on ${text.slice(0, 12)}...: ${(performance.now() - start).toFixed(0)} ms`);
}

// Every way to save.
{
  const p = { key: "test:secrets", name: "secrets" };
  const token = secrets["a GitHub token"];
  const message = (task: Promise<unknown>) => task.then(() => "saved", (e: any) => (e instanceof store.MemoryRefusal ? e.message : `crash: ${e}`));
  const refused = async (label: string, task: Promise<unknown>) => {
    const text = await message(task);
    ok(/^Nothing was saved: /.test(text) && text.includes("a GitHub token") && !text.includes(token), `${label}: ${text}`);
  };
  const base = { title: "Deploy key", description: "Deploys use a key", type: "context" as const };
  await refused("memory title", store.saveMemory(p, user, { ...base, title: `Key ${token}` }));
  await refused("memory description", store.saveMemory(p, user, { ...base, description: token }));
  await refused("memory body", store.saveMemory(p, user, { ...base, body: token }));
  await refused("decision title", store.saveDecision(p, user, { title: token }));
  await refused("decision why", store.saveDecision(p, user, { title: "Use keys", why: token }));
  await refused("decision details", store.saveDecision(p, user, { title: "Use keys", details: token }));
  ok(!existsSync(store.projectFolder(p)), "refused saves write nothing, not even a folder");

  await store.saveMemory(p, user, base);
  const saved = await store.saveDecision(p, user, { title: "Use keys" });
  await refused("agent update", store.saveMemory(p, user, { updates: "deploy-key", body: token }));
  await refused("agent decision update", store.updateDecision(p, user, "d1", { details: token }));
  await refused("panel edit", store.updateMemory(p, user, "deploy-key", { ...base, body: token }));
  await refused("chat row edit", store.amendFromRow(p, saved.change.id, { kind: "decision", id: "d1", fields: { title: "Use keys", why: token, details: null } }));
  const files = ["decisions.md", "memories/deploy-key.md", "changes.json"].map((file) => readFileSync(`${store.projectFolder(p)}/${file}`, "utf8")).join("");
  ok(!files.includes(token), "no refused text in the files or the change log");
  ok((await message(store.markStillTrue(p, user, "deploy-key"))) === "saved", "still true isn't checked");
}

// The agent gets the refusal as a tool result.
{
  const ctx: any = {
    agent: { id: "a1", title: "Test", provider: "claude", workspaceId: "wks_secret", parentAgentId: null },
    paseo: {
      workspaces: { ref: () => ({ refresh: async () => ({ projectId: "p1", projectDisplayName: "S", projectCustomName: null, projectRootPath: "/s" }) }) },
      projects: { list: async () => ({ projects: [{ projectId: "p1", projectKey: "test:secret-tool" }] }) },
    },
  };
  const save = tools.saveToolFor("careful");
  const r = await save.execute(save.input.parse({ kind: "memory", title: "Key", description: `password: ${value}`, type: "context" }), ctx);
  ok(r.isError === true && r.text.startsWith("Nothing was saved: the description seems to contain a password or key.") && !r.text.includes(value), "tool refusal: " + r.text);
}

console.log(`secrets: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
process.exit();
