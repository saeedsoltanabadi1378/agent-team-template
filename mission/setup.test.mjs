// First-run setup: status parsing, CLI checks, routes, terminal commands and the HTTP routes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorItems, liveViewFor } from "./live-layout.mjs";
import {
  CLIS,
  readStatus,
  checkCli,
  planRoutes,
  writeRoutes,
  terminalCommand,
  templateSource,
  stageDir,
  stageTemplate,
  installState,
  runInstall,
  runUninstall,
  runDoctor,
  checkCoordinator,
  savePaidKey,
  initProject,
  setupNeeded,
  newerVersion,
} from "./setup.mjs";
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
    assert.equal(typeof (await (await fetch(base + "/settings")).json()).features.teamUpdate, "boolean");
    assert.equal((await post("/setup/login", { id: "codex" }, { "Content-Type": "text/plain", Origin: base })).status, 403);
    assert.equal((await post("/setup/login", { id: "codex" }, { "Content-Type": "application/json", Origin: "http://evil.example" })).status, 403);
    assert.equal((await post("/setup/uninstall", {}, { "Content-Type": "application/json", Origin: "http://evil.example" })).status, 403);
    assert.equal((await post("/setup/login", { id: "../../bin/sh" })).status, 400);
    assert.equal((await fetch(base + "/setup/cli?id=nope")).status, 400);
    assert.equal((await post("/setup/coordinator", { coordinator: "x" })).status, 400);

    const doneDash = await post("/setup/done", { mode: "dashboard" });
    assert.equal(doneDash.status, 200);
    const dashJson = await doneDash.json();
    assert.match(dashJson.setup.completedAt, /^\d{4}-/);
    assert.equal(dashJson.setup.mode, "dashboard");
    assert.equal((await (await fetch(base + "/settings")).json()).features.setupNeeded, false);

    // Invalid mode values are ignored and do not overwrite the saved mode.
    const doneInvalid = await post("/setup/done", { mode: "bogus" });
    assert.equal(doneInvalid.status, 200);
    assert.equal((await doneInvalid.json()).setup.mode, "dashboard");

    const doneFull = await post("/setup/done", { mode: "full" });
    assert.equal(doneFull.status, 200);
    assert.equal((await doneFull.json()).setup.mode, "full");
  } finally {
    server?.close();
    if (saved !== undefined) process.env.MISSION_SETTINGS_FILE = saved;
  }
});

test("/settings features.platform is off by default and on with MISSION_PLATFORM=1", async () => {
  const home = fs.mkdtempSync(join(tmpdir(), "mission-platform-flag-"));
  const saved = { settings: process.env.MISSION_SETTINGS_FILE, platform: process.env.MISSION_PLATFORM };
  delete process.env.MISSION_SETTINGS_FILE;
  delete process.env.MISSION_PLATFORM;
  let server;
  try {
    let host = "";
    server = http.createServer(createHandler({ host: () => host, home }));
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    host = "127.0.0.1:" + server.address().port;
    const features = async () => (await (await fetch("http://" + host + "/settings")).json()).features;

    assert.equal((await features()).platform, false);
    process.env.MISSION_PLATFORM = "0";
    assert.equal((await features()).platform, false);
    process.env.MISSION_PLATFORM = "1";
    assert.equal((await features()).platform, true);
  } finally {
    server?.close();
    for (const [name, value] of [["MISSION_SETTINGS_FILE", saved.settings], ["MISSION_PLATFORM", saved.platform]])
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  }
});

function makeTemplate(dir, extra = {}) {
  fs.mkdirSync(join(dir, "skills", "team"), { recursive: true });
  fs.writeFileSync(join(dir, "install.py"), "# install\n");
  fs.writeFileSync(join(dir, "init_project.py"), "# init\n");
  fs.writeFileSync(join(dir, "setup_paid_key.py"), "# key\n");
  fs.writeFileSync(join(dir, "skills", "team", "SKILL.md"), extra.skill || "# team\n");
  return dir;
}

function fakePy(home) {
  const pyBin = join(home, "python.exe");
  fs.writeFileSync(pyBin, "");
  return {
    find: (n) => (n.startsWith("python") || n === "py" ? pyBin : null),
  };
}

test("platform off: no Live item in the sidebar, and #live falls back to Home (the Report)", () => {
  assert.deepEqual(monitorItems(false), ["report", "sessions"], "Home and Live are platform-only");
  assert.deepEqual(monitorItems(true), ["home", "live", "report", "sessions"], "Live right after Home");
  // Each key on its own: what it shows with platform off, on, and before /settings answers.
  for (const key of ["live", "live/obs-abc", "live/obs-T3%3Aa?view=lanes"]) {
    assert.equal(liveViewFor(key, false), "report", key + " with platform off shows Home's fallback, the Report");
    assert.equal(liveViewFor(key, true), "live", key + " with platform on shows Live");
    assert.equal(liveViewFor(key, null), "wait", key + " waits for /settings");
  }
  for (const key of ["obs-abc", "home", "lively", "report"]) assert.equal(liveViewFor(key, true), null, key + " is not a Live route");
});

test("templateSource resolves clone over bundled, bundled when no clone, and null when neither exists", () => {
  const base = fs.mkdtempSync(join(tmpdir(), "mission-src-"));
  const clone = makeTemplate(join(base, "clone"));
  const bundled = makeTemplate(join(base, "bundled"));
  const missing = join(base, "missing");

  assert.deepEqual(templateSource(base, { repoRoot: clone, bundledRoot: bundled }), { source: "clone", root: clone });
  assert.deepEqual(templateSource(base, { repoRoot: missing, bundledRoot: bundled }), { source: "bundled", root: bundled });
  assert.deepEqual(templateSource(base, { repoRoot: missing, bundledRoot: missing }), { source: null, root: null });
});

test("stageTemplate writes .version, replaces an older copy cleanly, and never stages in clone mode", () => {
  const base = fs.mkdtempSync(join(tmpdir(), "mission-stage-"));
  const home = join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  const clone = makeTemplate(join(base, "clone"));
  const bundled1 = makeTemplate(join(base, "bundled1"), { skill: "v1" });
  const bundled2 = makeTemplate(join(base, "bundled2"), { skill: "v2" });
  const missing = join(base, "missing");
  const stage = stageDir(home);

  // Clone mode never stages.
  assert.equal(stageTemplate(home, { repoRoot: clone, bundledRoot: bundled1, version: "1.1.0" }), null);
  assert.equal(fs.existsSync(stage), false);

  // First stage writes files and .version.
  assert.equal(stageTemplate(home, { repoRoot: missing, bundledRoot: bundled1, version: "1.1.0" }), stage);
  assert.equal(fs.readFileSync(join(stage, ".version"), "utf8").trim(), "1.1.0");
  assert.equal(fs.readFileSync(join(stage, "skills", "team", "SKILL.md"), "utf8"), "v1");
  assert.equal(fs.existsSync(stage + ".new"), false);
  assert.equal(fs.existsSync(stage + ".old"), false);

  // Second stage replaces older copy and updates .version.
  fs.writeFileSync(join(stage, "stale.txt"), "old");
  assert.equal(stageTemplate(home, { repoRoot: missing, bundledRoot: bundled2, version: "1.2.0" }), stage);
  assert.equal(fs.readFileSync(join(stage, ".version"), "utf8").trim(), "1.2.0");
  assert.equal(fs.readFileSync(join(stage, "skills", "team", "SKILL.md"), "utf8"), "v2");
  assert.equal(fs.existsSync(join(stage, "stale.txt")), false);
  assert.equal(fs.existsSync(stage + ".new"), false);
  assert.equal(fs.existsSync(stage + ".old"), false);
});

test("installState reports source, root, versions and updateAvailable accurately", () => {
  const base = fs.mkdtempSync(join(tmpdir(), "mission-state-"));
  const home = join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  const clone = makeTemplate(join(base, "clone"));
  const bundled = makeTemplate(join(base, "bundled"));
  const missing = join(base, "missing");

  const none = installState(home, { repoRoot: missing, bundledRoot: missing, version: "1.2.0" });
  assert.equal(none.available, false);
  assert.equal(none.source, null);
  assert.equal(none.root, null);
  assert.equal(none.bundledVersion, null);
  assert.equal(none.updateAvailable, false);

  const inClone = installState(home, { repoRoot: clone, bundledRoot: bundled, version: "1.2.0" });
  assert.equal(inClone.available, true);
  assert.equal(inClone.source, "clone");
  assert.equal(inClone.bundledVersion, null);
  assert.equal(inClone.updateAvailable, false);

  // Bundled mode, not installed yet -> updateAvailable is false.
  const before = installState(home, { repoRoot: missing, bundledRoot: bundled, version: "1.2.0" });
  assert.equal(before.available, true);
  assert.equal(before.source, "bundled");
  assert.ok(before.root.startsWith("~"));
  assert.equal(before.bundledVersion, "1.2.0");
  assert.equal(before.installedVersion, null);
  assert.equal(before.updateAvailable, false);

  // Stage 1.1.0 and mark skills installed -> updateAvailable is true when bundled is 1.2.0.
  stageTemplate(home, { repoRoot: missing, bundledRoot: bundled, version: "1.1.0" });
  fs.mkdirSync(join(home, ".agents", "skills", "team"), { recursive: true });
  fs.writeFileSync(join(home, ".agents", "skills", "team", "SKILL.md"), "# team");
  const outdated = installState(home, { repoRoot: missing, bundledRoot: bundled, version: "1.2.0" });
  assert.equal(outdated.installedVersion, "1.1.0");
  assert.equal(outdated.updateAvailable, true);

  // When versions match -> updateAvailable is false.
  const current = installState(home, { repoRoot: missing, bundledRoot: bundled, version: "1.1.0" });
  assert.equal(current.updateAvailable, false);

  // An older cached npx package never offers a downgrade.
  assert.equal(installState(home, { repoRoot: missing, bundledRoot: bundled, version: "1.0.9" }).updateAvailable, false);

  // Skills installed from a clone (no staged copy) -> no update prompt from npx.
  fs.rmSync(join(home, ".agents", "agent-team-template"), { recursive: true, force: true });
  assert.equal(installState(home, { repoRoot: missing, bundledRoot: bundled, version: "1.2.0" }).updateAvailable, false);
});

test("newerVersion compares numerically", () => {
  assert.equal(newerVersion("1.10.0", "1.9.2"), true);
  assert.equal(newerVersion("1.2.0", "1.2.0"), false);
  assert.equal(newerVersion("1.2.0", "1.3.0"), false);
  assert.equal(newerVersion("2.0.0-beta.1", "1.9.9"), true);
});

test("runInstall in bundled mode: dryRun writes nothing; apply stages and runs from STAGE", async () => {
  const base = fs.mkdtempSync(join(tmpdir(), "mission-install-"));
  const home = join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  const bundled = makeTemplate(join(base, "bundled"));
  const missing = join(base, "missing");
  const { find } = fakePy(home);
  const calls = [];
  const exec = async (bin, args, opts) => {
    if (args[0] === "--version") return { code: 0, out: "Python 3.12.1" };
    calls.push({ args, cwd: opts.cwd });
    return { code: 0, out: "OK" };
  };

  // Dry run must NOT stage anything and must prefix output.
  const dry = await runInstall(home, { hosts: ["claude"], dryRun: true }, { exec, find, repoRoot: missing, bundledRoot: bundled, version: "1.2.0" });
  assert.equal(dry.ok, true);
  assert.equal(fs.existsSync(stageDir(home)), false);
  assert.ok(dry.output.startsWith("Would copy the team template to ~/.agents/agent-team-template\n"));
  assert.equal(calls[0].cwd, bundled);
  assert.equal(calls[0].args[0], join(bundled, "install.py"));

  // Real run stages template and runs from STAGE.
  const live = await runInstall(home, { hosts: ["claude"], dryRun: false }, { exec, find, repoRoot: missing, bundledRoot: bundled, version: "1.2.0" });
  assert.equal(live.ok, true);
  assert.equal(fs.existsSync(join(stageDir(home), ".version")), true);
  assert.equal(calls[1].cwd, stageDir(home));
  assert.equal(calls[1].args[0], join(stageDir(home), "install.py"));

  // Unavailable template error does not tell users to clone.
  await assert.rejects(
    runInstall(home, { hosts: ["claude"] }, { exec, find, repoRoot: missing, bundledRoot: missing }),
    (e) => e.code === "unavailable" && !/clone/i.test(e.message),
  );
});

test("runUninstall removes STAGE only when install.py --uninstall succeeds", async () => {
  const base = fs.mkdtempSync(join(tmpdir(), "mission-uninstall-"));
  const home = join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  const bundled = makeTemplate(join(base, "bundled"));
  const missing = join(base, "missing");
  const { find } = fakePy(home);
  stageTemplate(home, { repoRoot: missing, bundledRoot: bundled, version: "1.2.0" });

  let exitCode = 1;
  const calls = [];
  const exec = async (bin, args, opts) => {
    if (args[0] === "--version") return { code: 0, out: "Python 3.12.1" };
    calls.push({ args, cwd: opts.cwd });
    return { code: exitCode, out: exitCode === 0 ? "Removed" : "Failed" };
  };

  const fail = await runUninstall(home, { exec, find, repoRoot: missing, bundledRoot: bundled, version: "1.2.0" });
  assert.equal(fail.ok, false);
  assert.equal(fs.existsSync(stageDir(home)), true);
  assert.deepEqual(calls[0].args, [join(stageDir(home), "install.py"), "--uninstall"]);

  exitCode = 0;
  const ok = await runUninstall(home, { exec, find, repoRoot: missing, bundledRoot: bundled, version: "1.2.0" });
  assert.equal(ok.ok, true);
  assert.equal(fs.existsSync(stageDir(home)), false);
  assert.equal(ok.install.installedVersion, null);
});

test("runUninstall uses the template the links point to and fails if skills stay linked", async () => {
  const base = fs.mkdtempSync(join(tmpdir(), "mission-unlinked-"));
  const home = join(base, "home");
  fs.mkdirSync(join(home, ".agents", "skills"), { recursive: true });
  const clone = makeTemplate(join(base, "clone"));
  const bundled = makeTemplate(join(base, "bundled"));
  const missing = join(base, "missing");
  const { find } = fakePy(home);
  const link = join(home, ".agents", "skills", "team");
  fs.symlinkSync(join(clone, "skills", "team"), link, "junction");
  let removeLink = false;
  const calls = [];
  const exec = async (bin, args, opts) => {
    if (args[0] === "--version") return { code: 0, out: "Python 3.12.1" };
    calls.push({ args, cwd: opts.cwd });
    if (removeLink) fs.rmSync(link, { recursive: false, force: true });
    return { code: 0, out: "SKIP (points elsewhere)" };
  };
  // Running from npx (bundled) while skills link into a clone: uninstall from the clone.
  const kept = await runUninstall(home, { exec, find, repoRoot: missing, bundledRoot: bundled, version: "1.2.0" });
  assert.equal(calls[0].cwd, fs.realpathSync(clone));
  assert.equal(kept.ok, false, "exit 0 with the skills still linked is not a success");
  assert.match(kept.output, /still linked/);
  removeLink = true;
  const gone = await runUninstall(home, { exec, find, repoRoot: missing, bundledRoot: bundled, version: "1.2.0" });
  assert.equal(gone.ok, true);
  assert.equal(gone.install.skills, false);
});

test("runInstall: clone mode makes no staged copy; bundled mode refuses to downgrade", async () => {
  const base = fs.mkdtempSync(join(tmpdir(), "mission-clone-"));
  const home = join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  const clone = makeTemplate(join(base, "clone"));
  const bundled = makeTemplate(join(base, "bundled"));
  const missing = join(base, "missing");
  const { find } = fakePy(home);
  const exec = async (bin, args) => (args[0] === "--version" ? { code: 0, out: "Python 3.12.1" } : { code: 0, out: "ok" });
  const r = await runInstall(home, { hosts: ["claude"] }, { exec, find, repoRoot: clone, bundledRoot: bundled, version: "1.2.0" });
  assert.equal(r.ok, true);
  assert.equal(fs.existsSync(stageDir(home)), false);
  stageTemplate(home, { repoRoot: missing, bundledRoot: bundled, version: "1.3.0" });
  await assert.rejects(runInstall(home, { hosts: ["claude"] }, { exec, find, repoRoot: missing, bundledRoot: bundled, version: "1.2.0" }), /newer team template \(1\.3\.0\)/);
  assert.equal(fs.readFileSync(join(stageDir(home), ".version"), "utf8").trim(), "1.3.0");
});

test("runDoctor, initProject and savePaidKey resolve scripts from STAGE when staged", async () => {
  const base = fs.mkdtempSync(join(tmpdir(), "mission-scripts-"));
  const home = join(base, "home");
  const proj = join(base, "proj");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(proj, { recursive: true });
  const bundled = makeTemplate(join(base, "bundled"));
  const missing = join(base, "missing");
  const { find } = fakePy(home);
  const calls = [];
  const exec = async (bin, args, opts) => {
    if (args[0] === "--version") return { code: 0, out: "Python 3.12.1" };
    calls.push({ args, cwd: opts.cwd });
    return { code: 0, out: "OK" };
  };

  // runDoctor never writes: with nothing staged it runs from the bundled template.
  const doc = await runDoctor(home, { exec, find, repoRoot: missing, bundledRoot: bundled, version: "1.2.0" });
  assert.equal(doc.ok, true);
  assert.equal(fs.existsSync(stageDir(home)), false);
  assert.deepEqual(calls[0].args, [join(bundled, "install.py"), "--doctor"]);
  // Without --hosts it checks only the hosts that carry a rules block.
  fs.mkdirSync(join(home, ".claude"), { recursive: true });
  fs.writeFileSync(join(home, ".claude", "CLAUDE.md"), "<!-- agent-team:start -->\nx\n<!-- agent-team:end -->\n");
  await runDoctor(home, { exec, find, repoRoot: missing, bundledRoot: bundled, version: "1.2.0" });
  assert.deepEqual(calls[1].args.slice(-2), ["--hosts", "claude"]);
  calls.splice(0, 2);
  stageTemplate(home, { repoRoot: missing, bundledRoot: bundled, version: "1.2.0" });
  calls.unshift({ args: [], cwd: null });

  // initProject and savePaidKey run from STAGE.
  const initRes = await initProject(home, { path: proj, dryRun: true }, { exec, find, repoRoot: missing, bundledRoot: bundled });
  assert.equal(initRes.ok, true);
  assert.equal(calls[1].cwd, stageDir(home));
  assert.equal(calls[1].args[0], join(stageDir(home), "init_project.py"));

  const keyRes = await savePaidKey(home, "sk-ant-1234567890123456789012345", { exec, find, repoRoot: missing, bundledRoot: bundled });
  assert.equal(keyRes.ok, true);
  assert.equal(calls[2].cwd, stageDir(home));
  assert.equal(calls[2].args[0], join(stageDir(home), "setup_paid_key.py"));
});
