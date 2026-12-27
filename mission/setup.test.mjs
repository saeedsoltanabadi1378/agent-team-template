// First-run setup: status parsing, CLI checks, routes, terminal commands and the HTTP routes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLIS, readStatus, checkCli, planRoutes, writeRoutes, terminalCommand, runInstall, checkCoordinator, savePaidKey, setupNeeded } from "./setup.mjs";
import { createHandler } from "./server.mjs";

test("readStatus keeps only signed-in yes/no and the method, never the account", () => {
  const claude = readStatus("claude", { code: 0, out: JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "someone@example.com" }), error: null });
  assert.deepEqual(claude, { state: "ok", detail: "Signed in (claude.ai)" });
  assert.ok(!JSON.stringify(claude).includes("example.com"));
  assert.equal(readStatus("claude", { code: 1, out: '{"loggedIn": false}', error: null }).state, "signin");
  assert.deepEqual(readStatus("codex", { code: 0, out: "Logged in using ChatGPT", error: null }), { state: "ok", detail: "Signed in (ChatGPT)" });
  assert.equal(readStatus("codex", { code: 1, out: "Not logged in", error: null }).state, "signin");
  assert.equal(readStatus("antigravity", { code: 0, out: "Gemini Models\tWeekly Limit Remaining\t67%", error: null }).state, "ok");
  assert.equal(readStatus("antigravity", { code: 1, out: "Please sign in first: agy login", error: null }).state, "signin");
  assert.equal(readStatus("opencode", { code: 0, out: "● NVIDIA api", error: null }).state, "ok");
  assert.equal(readStatus("opencode", { code: 0, out: "● Anthropic oauth", error: null }).state, "signin");
  assert.equal(readStatus("opencode", { code: 1, out: "Unexpected error", error: null }).state, "unknown");
  assert.equal(readStatus("codex", { code: null, out: "", error: "ENOENT" }).state, "unknown");
});

test("checkCli reports missing, and runs --version and the status check when found", async () => {
  const home = fs.mkdtempSync(join(tmpdir(), "mission-setup-"));
  const codex = CLIS.find((c) => c.id === "codex");
  const saved = process.env.TEAM_CODEX_BIN;
  delete process.env.TEAM_CODEX_BIN;
  try {
    const missing = await checkCli(codex, home, { find: () => null, exec: async () => assert.fail("must not run") });
    assert.equal(missing.state, "missing");
    assert.equal(missing.install, "npm install -g @openai/codex");
    const calls = [];
    const found = await checkCli(codex, home, {
      find: (n) => (n === "codex" ? join(home, "bin", "codex.exe") : null),
      exec: async (bin, args) => (calls.push(args.join(" ")), args[0] === "--version" ? { code: 0, out: "codex-cli 0.180.0\n" } : { code: 0, out: "Logged in using ChatGPT" }),
    });
    assert.deepEqual(calls.sort(), ["--version", "login status"]);
    assert.equal(found.state, "ok");
    assert.equal(found.version, "0.180.0");
    assert.equal(found.path, "~" + join("/bin", "codex.exe").replace(/\//g, process.platform === "win32" ? "\\" : "/"));
    assert.equal(found.loginCommand, "codex login");
  } finally {
    if (saved !== undefined) process.env.TEAM_CODEX_BIN = saved;
  }
});

test("planRoutes drops providers that aren't signed in, and never leaves a role empty", () => {
  const current = {
    roles: {
      review: { chain: [["claude", "sonnet"], ["antigravity", "x"], ["codex", null]] },
      qa: { chain: [["antigravity", "y"]] },
    },
  };
  const p = planRoutes(current, ["claude", "codex"]);
  assert.deepEqual(p.usable, ["claude", "codex"]);
  assert.deepEqual(p.roles.review, [{ provider: "claude", model: "sonnet" }, { provider: "codex", model: null }]);
  assert.deepEqual(p.roles.qa, [{ provider: "claude", model: null }, { provider: "codex", model: null }]);
  assert.deepEqual(p.changes, [{ role: "review", removed: ["antigravity"] }, { role: "qa", removed: ["antigravity"] }]);
  assert.deepEqual(planRoutes(current, ["claude", "codex", "antigravity"]).changes, []);
});

test("planRoutes keeps OpenCode steps and still gives such a role a signed-in provider", () => {
  const current = { roles: { review: { chain: [["opencode", "m"], ["antigravity", "x"]] }, qa: { chain: [["opencode", null]] } } };
  const p = planRoutes(current, ["claude"]);
  assert.deepEqual(p.roles.review, [{ provider: "opencode", model: "m" }, { provider: "claude", model: null }]);
  assert.deepEqual(p.roles.qa, [{ provider: "opencode", model: null }]);
  assert.deepEqual(p.changes, [{ role: "review", removed: ["antigravity"] }]);
});

test("planRoutes puts replacements where the removed step was, so an OpenCode fallback stays last", () => {
  const current = { roles: { review: { chain: [["claude", null], ["opencode", "m"]] } } };
  const p = planRoutes(current, ["antigravity", "codex"]);
  assert.deepEqual(p.roles.review, [{ provider: "antigravity", model: null }, { provider: "codex", model: null }, { provider: "opencode", model: "m" }]);
});

test("writeRoutes keeps the default models, backs up the old file and refuses with no subscription", () => {
  const home = fs.mkdtempSync(join(tmpdir(), "mission-setup-"));
  const saved = process.env.TEAM_MODELS_FILE;
  const file = join(home, "models.json");
  process.env.TEAM_MODELS_FILE = file;
  try {
    fs.writeFileSync(file, JSON.stringify({ codex_model: "gpt-x", roles: {} }));
    const route = () => ({ roles: { review: { chain: [["claude", "sonnet"], ["codex", null]] } }, models_target: file });
    let sent = null;
    writeRoutes(home, ["codex"], { route, save: (cfg) => ((sent = cfg), { ok: true }) });
    assert.deepEqual(sent, { codex_model: "gpt-x", opencode_model: null, roles: { review: [{ provider: "codex", model: null }] } });
    assert.ok(fs.existsSync(file + ".bak"));
    assert.throws(() => writeRoutes(home, [], { route, save: () => assert.fail() }), /Sign in/);
  } finally {
    if (saved === undefined) delete process.env.TEAM_MODELS_FILE;
    else process.env.TEAM_MODELS_FILE = saved;
  }
});

test("terminalCommand opens the CLI's own login and refuses unsafe paths", () => {
  const win = terminalCommand("C:\\Program Files\\codex\\codex.exe", ["login"], "Sign in to Codex", "win32");
  assert.equal(win.args.at(-1), 'start "Sign in to Codex" cmd.exe /k ""C:\\Program Files\\codex\\codex.exe" login"');
  assert.match(terminalCommand("C:\\npm\\claude.cmd", ["auth", "login"], "t", "win32").args.at(-1), /\/k "call "C:\\npm\\claude\.cmd" auth login"$/);
  assert.equal(terminalCommand('C:\\x" & calc', ["login"], "t", "win32"), null);
  assert.equal(terminalCommand("/tmp/a;rm", ["login"], "t", "linux", () => "/usr/bin/xterm"), null);
  const mac = terminalCommand("/usr/local/bin/codex", ["login"], "t", "darwin");
  assert.equal(mac.cmd, "osascript");
  assert.match(mac.args[1], /do script "'\/usr\/local\/bin\/codex' 'login'"/);
  assert.equal(terminalCommand("/usr/bin/codex", ["login"], "t", "linux", () => null), null);
  assert.deepEqual(terminalCommand("/usr/bin/codex", ["login"], "t", "linux", (n) => (n === "xterm" ? "/usr/bin/xterm" : null)).args.slice(0, 3), ["-e", "sh", "-c"]);
});

test("runInstall passes only the chosen hosts and fixed flags to install.py", async () => {
  const home = fs.mkdtempSync(join(tmpdir(), "mission-setup-"));
  const calls = [];
  const exec = async (bin, args) => {
    calls.push(args);
    return args[0] === "--version" ? { code: 0, out: "Python 3.12.1" } : { code: 0, out: `LINK: ${home}/.agents/skills/team` };
  };
  const find = (n) => (n.startsWith("python") || n === "py" ? join(home, "python.exe") : null);
  fs.writeFileSync(join(home, "python.exe"), "");
  const r = await runInstall(home, { hosts: ["codex", "claude", "nope", "codex"], dryRun: true }, { exec, find });
  const args = calls.find((a) => a[0].endsWith("install.py"));
  assert.deepEqual(args.slice(1), ["--hosts", "codex,claude", "--dry-run"]);
  assert.equal(r.output, "LINK: ~/.agents/skills/team");
  await assert.rejects(runInstall(home, { hosts: [] }, { exec, find }), /at least one host/);
});

test("the coordinator check and the paid key reject bad input before running anything", async () => {
  const never = async () => assert.fail("must not run");
  await assert.rejects(checkCoordinator(tmpdir(), { coordinator: "rm -rf" }, { exec: never }), /Pick a coordinator/);
  await assert.rejects(savePaidKey(tmpdir(), "not-a-key", { exec: never }), /sk-ant-/);
});

test("Setup over HTTP: first-run flag, guards, unknown CLI and finishing", async () => {
  const home = fs.mkdtempSync(join(tmpdir(), "mission-setup-"));
  const saved = process.env.MISSION_SETTINGS_FILE;
  delete process.env.MISSION_SETTINGS_FILE;
  let server;
  try {
    assert.equal(setupNeeded(home, {}), true);
    let host = "";
    server = http.createServer(createHandler({ host: () => host, home }));
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    host = "127.0.0.1:" + server.address().port;
    const base = "http://" + host;
    const post = (path, body, headers = { "Content-Type": "application/json", Origin: base }) => fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) });

    assert.equal((await (await fetch(base + "/settings")).json()).features.setupNeeded, true);
    assert.equal((await post("/setup/login", { id: "codex" }, { "Content-Type": "text/plain", Origin: base })).status, 403);
    assert.equal((await post("/setup/login", { id: "codex" }, { "Content-Type": "application/json", Origin: "http://evil.example" })).status, 403);
    assert.equal((await post("/setup/login", { id: "../../bin/sh" })).status, 400);
    assert.equal((await fetch(base + "/setup/cli?id=nope")).status, 400);
    assert.equal((await post("/setup/coordinator", { coordinator: "x" })).status, 400);

    const done = await post("/setup/done", {});
    assert.equal(done.status, 200);
    assert.match((await done.json()).setup.completedAt, /^\d{4}-/);
    assert.equal((await (await fetch(base + "/settings")).json()).features.setupNeeded, false);
  } finally {
    server?.close();
    if (saved !== undefined) process.env.MISSION_SETTINGS_FILE = saved;
  }
});
