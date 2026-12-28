// First-run setup: find the agent CLIs on this machine, check each one's sign-in, open a
// terminal for the ones that need it, install the team skills and rules for the hosts that
// were found, write advisor routes (models.json) from the signed-in providers, and check the
// coordinator with a dry run and one real advisor call.
// Every command here is a fixed program with fixed arguments: nothing from the browser is
// ever passed to a shell, and sign-in itself always happens in a terminal the user sees.
import fs from "node:fs";
import { spawn } from "node:child_process";
import { delimiter, join, isAbsolute, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { advisorPath, routing, saveModels, modelsPath } from "./team.mjs";

const WIN = process.platform === "win32";
export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const STRIP = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "ANTIGRAVITY_", "CODEX_THREAD_ID", "CODEX_SANDBOX"];
const childEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !STRIP.some((p) => k.startsWith(p))));
const err = (message, code) => Object.assign(new Error(message), { code });

// The CLIs setup knows. `provider` is the advisor.py provider name; `host` is install.py's --hosts value.
export const CLIS = [
  {
    id: "claude",
    name: "Claude Code",
    host: "claude",
    env: "TEAM_CLAUDE_BIN",
    bins: ["claude"],
    fallbacks: (h) => (WIN ? [join(h, "AppData/Roaming/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe"), join(h, ".local/bin/claude.exe")] : [join(h, ".local/bin/claude"), "/usr/local/bin/claude", "/opt/homebrew/bin/claude"]),
    status: ["auth", "status"],
    login: ["auth", "login"],
    install: "npm install -g @anthropic-ai/claude-code",
    docs: "https://docs.claude.com/en/docs/claude-code/setup",
  },
  {
    id: "codex",
    name: "Codex",
    host: "codex",
    env: "TEAM_CODEX_BIN",
    bins: ["codex"],
    fallbacks: (h) => (WIN ? [] : [join(h, ".local/bin/codex"), "/usr/local/bin/codex", "/opt/homebrew/bin/codex"]),
    status: ["login", "status"],
    login: ["login"],
    install: "npm install -g @openai/codex",
    docs: "https://developers.openai.com/codex/cli",
  },
  {
    id: "antigravity",
    name: "Antigravity (Gemini)",
    host: "antigravity",
    env: "TEAM_AGY_BIN",
    bins: ["agy"],
    fallbacks: (h) => (WIN ? [join(h, ".gemini/bin/agy.exe"), join(h, "AppData/Local/agy/bin/agy.exe")] : [join(h, ".gemini/bin/agy"), join(h, ".local/bin/agy"), "/usr/local/bin/agy", "/opt/homebrew/bin/agy"]),
    status: ["usage"],
    login: ["login"],
    install: null,
    docs: "https://antigravity.google",
  },
  {
    id: "opencode",
    name: "OpenCode",
    host: "opencode",
    optional: "Free NVIDIA tier, used only for small tasks.",
    env: "TEAM_OPENCODE_BIN",
    bins: ["opencode-cli", "opencode"],
    // The desktop app's CLI wins over PATH (as in advisor.py): an old npm "opencode" (v1)
    // can't open a v2 database.
    preferred: (h) => opencodeDesktopClis(h),
    fallbacks: (h) => (WIN ? [] : [join(h, ".local/bin/opencode-cli"), join(h, ".local/bin/opencode")]),
    status: ["auth", "list"],
    login: ["auth", "login"],
    install: "npm install -g opencode-ai",
    docs: "https://opencode.ai/docs",
  },
];
export const cliById = (id) => CLIS.find((c) => c.id === id) || null;

// Where OpenCode Desktop keeps its bundled CLI. LOCALAPPDATA only describes the real user's home.
export function opencodeDesktopClis(home = homedir(), { win = WIN, env = process.env } = {}) {
  if (win) {
    const base = join((home === homedir() && env.LOCALAPPDATA) || join(home, "AppData/Local"), "Programs/ai.opencode.desktop");
    return [join(base, "opencode-cli.exe"), join(base, "resources/opencode-cli.exe")];
  }
  const app = "OpenCode.app/Contents/Resources/opencode-cli";
  return [join("/Applications", app), join(home, "Applications", app)];
}

// ---- Finding programs ----
const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
export function which(name, { path = process.env.PATH || "", exts = WIN ? [".exe", ".cmd", ".bat", ""] : [""] } = {}) {
  for (const dir of path.split(delimiter).filter(Boolean))
    for (const ext of exts) {
      const p = join(dir, name + ext);
      if (isFile(p)) return p;
    }
  return null;
}
export function resolveCli(cli, home = homedir(), find = which) {
  const explicit = (process.env[cli.env] || "").trim();
  if (explicit) return isFile(explicit) ? explicit : find(explicit);
  const first = cli.preferred?.(home).find(isFile);
  if (first) return first;
  for (const b of cli.bins) {
    const p = find(b);
    if (p) return p;
  }
  return cli.fallbacks(home).find(isFile) || null;
}

// Run a program and collect its output. npm shims (.cmd) need cmd.exe on Windows; their
// path is quoted and the arguments are fixed words, so nothing user-typed reaches the shell.
export function run(bin, args, { timeout = 20000, input = null, cwd } = {}) {
  return new Promise((done) => {
    const viaCmd = WIN && /\.(cmd|bat)$/i.test(bin);
    if (viaCmd && !args.every((a) => /^[\w./:=-]+$/.test(a))) return done({ code: null, out: "", error: "refused" });
    const child = viaCmd
      ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `""${bin}" ${args.join(" ")}"`], { windowsVerbatimArguments: true, windowsHide: true, env: childEnv(), cwd })
      : spawn(bin, args, { windowsHide: true, env: childEnv(), cwd });
    let out = "";
    const add = (d) => {
      if (out.length < 200000) out += d;
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const timer = setTimeout(() => child.kill(), timeout);
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ code: null, out, error: e.code || e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out: out.replace(/\x1b\[[0-9;]*m/g, ""), error: null });
    });
    if (input !== null) child.stdin.end(input);
    else child.stdin.end();
  });
}

// ---- Sign-in status. Only yes/no and the method are kept: never an email or account name. ----
const AUTH_NO = /not logged in|not signed in|no credentials|please (?:log ?in|sign in)|unauthori[sz]ed|login required|logged out/i;
export function readStatus(id, { code, out, error }, { opencodeProvider = "nvidia" } = {}) {
  if (error) return { state: "unknown", detail: "Could not run the status check." };
  const text = String(out || "");
  if (id === "claude") {
    const m = text.match(/\{[\s\S]*\}/);
    try {
      const j = JSON.parse(m ? m[0] : "");
      if (j.loggedIn === true) return { state: "ok", detail: j.authMethod ? `Signed in (${String(j.authMethod).slice(0, 30)})` : "Signed in" };
      if (j.loggedIn === false) return { state: "signin", detail: "Not signed in" };
    } catch {}
  }
  if (id === "opencode") {
    const name = opencodeProvider === "nvidia" ? "NVIDIA" : opencodeProvider;
    const listed = new RegExp("\\b" + opencodeProvider.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i");
    if (code === 0 && listed.test(text)) return { state: "ok", detail: `${name} provider connected` };
    if (code === 0) return { state: "signin", detail: `No ${name} provider yet. Connect it here or in OpenCode's provider settings.` };
    return { state: "unknown", detail: `OpenCode didn't report its providers. Check the ${name} key in OpenCode.` };
  }
  if (AUTH_NO.test(text)) return { state: "signin", detail: "Not signed in" };
  if (code === 0) return { state: "ok", detail: id === "codex" ? (/chatgpt/i.test(text) ? "Signed in (ChatGPT)" : /api key/i.test(text) ? "Signed in (API key)" : "Signed in") : "Signed in" };
  return { state: "unknown", detail: `Status check failed (exit ${code}).` };
}

const tilde = (p, home) => (p && home && p.toLowerCase().startsWith(home.toLowerCase()) ? "~" + p.slice(home.length) : p);
export async function checkCli(cli, home = homedir(), { find = which, exec = run } = {}) {
  const bin = resolveCli(cli, home, find);
  const base = { id: cli.id, name: cli.name, optional: cli.optional || null, install: cli.install, docs: cli.docs, loginCommand: [cli.bins[cli.bins.length - 1], ...cli.login].join(" ") };
  if (!bin) return { ...base, state: "missing", detail: "Not installed", path: null, version: null };
  const [ver, status] = await Promise.all([exec(bin, ["--version"], { timeout: 10000 }), exec(bin, cli.status, { timeout: 20000 })]);
  const version = ver.code === 0 ? (String(ver.out).match(/\d+\.\d+[\w.+-]*/) || [null])[0] : null;
  let opencodeProvider = "nvidia";
  try {
    const v = JSON.parse(fs.readFileSync(modelsPath(home), "utf8"))?.opencode_provider;
    if (typeof v === "string" && /^[\w.-]{1,60}$/.test(v)) opencodeProvider = v;
  } catch {}
  return { ...base, path: tilde(bin, home), version, ...readStatus(cli.id, status, { opencodeProvider }) };
}

// ---- Prerequisites ----
export async function findPython(exec = run, find = which) {
  const names = process.env.MISSION_PYTHON ? [process.env.MISSION_PYTHON] : WIN ? ["python", "py"] : ["python3", "python"];
  for (const n of names) {
    const bin = isFile(n) ? n : find(n);
    if (!bin || /WindowsApps/i.test(bin)) continue; // the Microsoft Store stub opens the Store instead of running
    const r = await exec(bin, ["--version"], { timeout: 10000 });
    const m = String(r.out).match(/Python (\d+)\.(\d+)/);
    if (r.code === 0 && m) return { bin, version: `${m[1]}.${m[2]}`, ok: +m[1] > 3 || (+m[1] === 3 && +m[2] >= 9), recommended: +m[1] > 3 || (+m[1] === 3 && +m[2] >= 11) };
  }
  return null;
}
async function prerequisites(home, exec, find) {
  const py = await findPython(exec, find);
  const gitBin = find("git");
  const git = gitBin ? await exec(gitBin, ["--version"], { timeout: 10000 }) : null;
  return [
    { id: "node", name: "Node.js", state: "ok", detail: process.versions.node },
    py
      ? { id: "python", name: "Python", state: py.recommended ? "ok" : py.ok ? "warn" : "missing", detail: py.version + (py.recommended ? "" : py.ok ? " (3.11 or newer is better)" : " (needs 3.9 or newer)"), path: tilde(py.bin, home) }
      : { id: "python", name: "Python", state: "missing", detail: "Not found. Install Python 3.11 or newer from python.org.", docs: "https://www.python.org/downloads/" },
    git && git.code === 0
      ? { id: "git", name: "Git", state: "ok", detail: (String(git.out).match(/\d+\.\d+[\w.]*/) || [""])[0] }
      : { id: "git", name: "Git", state: "warn", detail: "Not found. Only needed to clone and update the template.", docs: "https://git-scm.com/downloads" },
  ];
}

// ---- What is installed already ----
const START_MARKER = "<!-- agent-team:start -->";
const RULE_FILES = { codex: ".codex/AGENTS.md", claude: ".claude/CLAUDE.md", antigravity: ".gemini/config/AGENTS.md", opencode: ".config/opencode/AGENTS.md" };
const hasBlock = (p) => {
  try {
    return fs.readFileSync(p, "utf8").includes(START_MARKER);
  } catch {
    return false;
  }
};
export function installState(home = homedir()) {
  const repo = fs.existsSync(join(REPO_ROOT, "install.py")) ? REPO_ROOT : null;
  return {
    available: !!repo,
    skills: fs.existsSync(join(home, ".agents/skills/team/SKILL.md")),
    rules: Object.fromEntries(Object.entries(RULE_FILES).map(([h, rel]) => [h, hasBlock(join(home, rel))])),
  };
}

export async function setupState(home = homedir(), { exec = run, find = which, settings = {} } = {}) {
  const [prereqs, clis] = await Promise.all([prerequisites(home, exec, find), Promise.all(CLIS.map((c) => checkCli(c, home, { find, exec })))]);
  return { prereqs, clis, install: installState(home), setup: settings.setup || {}, platform: process.platform };
}

// ---- Sign in: open a terminal window running the CLI's own login command ----
const SAFE_PATH = /^[^"%&|<>^`$;\r\n]+$/;
export function terminalCommand(bin, args, title, platform = process.platform, find = which) {
  if (!SAFE_PATH.test(bin)) return null;
  const line = [bin, ...args];
  if (platform === "win32") {
    const inner = /\.(cmd|bat)$/i.test(bin) ? `call "${bin}" ${args.join(" ")}` : `"${bin}" ${args.join(" ")}`;
    return { cmd: process.env.ComSpec || "cmd.exe", args: ["/d", "/c", `start "${title}" cmd.exe /k "${inner}"`], verbatim: true };
  }
  const sh = line.map((a) => "'" + a.replace(/'/g, "'\\''") + "'").join(" ");
  if (platform === "darwin") {
    const as = sh.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return { cmd: "osascript", args: ["-e", `tell application "Terminal" to do script "${as}"`, "-e", 'tell application "Terminal" to activate'] };
  }
  for (const [t, pre] of [
    ["x-terminal-emulator", ["-e"]],
    ["gnome-terminal", ["--"]],
    ["konsole", ["-e"]],
    ["xfce4-terminal", ["-x"]],
    ["kitty", []],
    ["alacritty", ["-e"]],
    ["xterm", ["-e"]],
  ]) {
    const p = find(t);
    if (p) return { cmd: p, args: [...pre, "sh", "-c", sh + "; echo; echo 'You can close this window.'; read _"] };
  }
  return null;
}

export function startLogin(id, home = homedir(), { find = which, launch = spawn } = {}) {
  const cli = cliById(id);
  if (!cli) throw err("Unknown CLI", "invalid");
  const bin = resolveCli(cli, home, find);
  if (!bin) throw err(`${cli.name} is not installed.`, "missing");
  const command = [cli.bins[cli.bins.length - 1], ...cli.login].join(" ");
  const t = terminalCommand(bin, cli.login, `Sign in to ${cli.name}`, process.platform, find);
  if (!t) return { opened: false, command };
  try {
    launch(t.cmd, t.args, { detached: true, stdio: "ignore", windowsHide: false, windowsVerbatimArguments: !!t.verbatim, env: childEnv() })
      .on("error", () => {})
      .unref();
    return { opened: true, command };
  } catch {
    return { opened: false, command };
  }
}

export async function cliStatus(id, home = homedir(), opts = {}) {
  const cli = cliById(id);
  if (!cli) throw err("Unknown CLI", "invalid");
  return checkCli(cli, home, opts);
}

// ---- Install skills and rules (install.py) ----
let busy = false;
async function exclusive(fn) {
  if (busy) throw err("Another setup step is still running.", "busy");
  busy = true;
  try {
    return await fn();
  } finally {
    busy = false;
  }
}
const cleanHosts = (hosts) => {
  const ok = new Set(CLIS.map((c) => c.host));
  const list = Array.isArray(hosts) ? [...new Set(hosts.filter((h) => ok.has(h)))] : [];
  if (!list.length) throw err("Pick at least one host.", "invalid");
  return list;
};
async function python(exec, find) {
  const py = await findPython(exec, find);
  if (!py?.ok) throw err("Python 3.9 or newer is needed for this step. Install it, then check again.", "unavailable");
  return py.bin;
}
export function runInstall(home = homedir(), { hosts, dryRun = false, replace = false } = {}, { exec = run, find = which } = {}) {
  return exclusive(async () => {
    if (!installState(home).available) throw err("install.py isn't next to Mission Control. Clone the agent-team template to install skills.", "unavailable");
    const args = [join(REPO_ROOT, "install.py"), "--hosts", cleanHosts(hosts).join(",")];
    if (dryRun) args.push("--dry-run");
    if (replace) args.push("--replace");
    const r = await exec(await python(exec, find), args, { timeout: 120000, cwd: REPO_ROOT });
    const out = String(r.out).replaceAll(home, "~").slice(-20000);
    return { ok: r.code === 0, dryRun, output: out, needsReplace: /rerun with --replace/i.test(out), install: installState(home) };
  });
}

// ---- Advisor routes from the signed-in providers ----
const SUBSCRIPTIONS = ["antigravity", "claude", "codex"];
export function planRoutes(current, signedIn) {
  const ok = SUBSCRIPTIONS.filter((p) => signedIn.includes(p));
  const roles = {};
  const changes = [];
  for (const [role, info] of Object.entries(current?.roles || {})) {
    const chain = (info.chain || []).map(([provider, model, via]) => ({ provider, model: model ?? null, ...(via ? { opencode_provider: via } : {}) }));
    // OpenCode steps are the user's own opt-in and don't depend on a subscription, so they stay.
    const keep = (s) => s.provider === "opencode" || ok.includes(s.provider);
    let next = chain.filter(keep);
    const removed = chain.filter((s) => !keep(s)).map((s) => s.provider);
    if (!next.length || (removed.length && !next.some((s) => ok.includes(s.provider)))) {
      // The replacements take the first removed step's place, so an OpenCode fallback stays a
      // fallback and a chain the user started with OpenCode still starts with it.
      const first = chain.findIndex((s) => !keep(s));
      const at = first < 0 ? next.length : chain.slice(0, first).filter(keep).length;
      next.splice(at, 0, ...ok.map((provider) => ({ provider, model: null })));
    }
    if (removed.length) changes.push({ role, removed: [...new Set(removed)] });
    roles[role] = next;
  }
  return { usable: ok, roles, changes };
}
export function previewRoutes(home, signedIn, route = routing) {
  const current = route(home);
  if (current.error) throw err(current.error, "unavailable");
  const plan = planRoutes(current, signedIn);
  return { ...plan, modelsFile: current.models_file || null, target: current.models_target, codex_model: current.codex_model ?? null, opencode_model: current.opencode_model ?? null };
}
export function writeRoutes(home, signedIn, { route = routing, save = saveModels } = {}) {
  const p = previewRoutes(home, signedIn, route);
  if (!p.usable.length) throw err("Sign in to Claude Code, Codex or Antigravity first: advisors need at least one of them.", "invalid");
  const file = modelsPath(home);
  let existing = {};
  try {
    existing = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.copyFileSync(file, file + ".bak");
  } catch {}
  return save({ codex_model: existing.codex_model ?? null, opencode_model: existing.opencode_model ?? null, roles: p.roles }, home, undefined, { source: "setup" });
}

// ---- Coordinator check: a dry run, then (only when asked) one real advisor call ----
const COORDINATORS = ["claude", "codex", "antigravity", "opencode"];
export async function checkCoordinator(home = homedir(), { coordinator, live = false } = {}, { exec = run, find = which } = {}) {
  if (!COORDINATORS.includes(coordinator)) throw err("Pick a coordinator.", "invalid");
  return exclusive(async () => {
    const advisor = advisorPath(home);
    if (!fs.existsSync(advisor)) throw err("advisor.py isn't installed yet. Do the 'Install skills' step first.", "unavailable");
    const py = await python(exec, find);
    const args = [advisor, "review", "--coordinator", coordinator, "--ticket", "SETUP"];
    const r = live
      ? await exec(py, args, { timeout: 240000, input: "Setup check from Mission Control. Reply with one short sentence confirming you can read this. No review is needed." })
      : await exec(py, [...args, "--dry-run"], { timeout: 30000 });
    const out = String(r.out).replaceAll(home, "~").slice(-8000);
    const verdict = r.code === 0 ? "ok" : r.code === 75 ? "none-left" : "failed";
    return { live, ok: r.code === 0, verdict, exit: r.code, output: out };
  });
}

// ---- Extras ----
export async function savePaidKey(home = homedir(), key, { exec = run, find = which } = {}) {
  if (typeof key !== "string" || !/^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(key.trim())) throw err("That doesn't look like an Anthropic API key (it starts with sk-ant-).", "invalid");
  return exclusive(async () => {
    const script = join(REPO_ROOT, "setup_paid_key.py");
    if (!fs.existsSync(script)) throw err("setup_paid_key.py isn't next to Mission Control.", "unavailable");
    const r = await exec(await python(exec, find), [script, "--stdin"], { timeout: 30000, input: key.trim() + "\n", cwd: REPO_ROOT });
    // The output is not returned: it could echo part of the key.
    if (r.code !== 0) throw err("Could not save the key. Run setup_paid_key.py in a terminal to see why.", "failed");
    return { ok: true };
  });
}

export async function initProject(home = homedir(), { path, dryRun = true, force = false } = {}, { exec = run, find = which } = {}) {
  if (typeof path !== "string" || !path.trim() || path.length > 1000) throw err("Enter the folder of a project.", "invalid");
  const dir = resolve(path.trim().replace(/^~(?=$|[\\/])/, home));
  if (!isAbsolute(dir) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw err("That folder doesn't exist.", "invalid");
  return exclusive(async () => {
    const script = join(REPO_ROOT, "init_project.py");
    if (!fs.existsSync(script)) throw err("init_project.py isn't next to Mission Control.", "unavailable");
    const args = [script, dir];
    if (dryRun) args.push("--dry-run");
    if (force) args.push("--force");
    const r = await exec(await python(exec, find), args, { timeout: 60000, cwd: REPO_ROOT });
    return { ok: r.code === 0, dryRun, output: String(r.out).replaceAll(home, "~").slice(-8000) };
  });
}

// Cheap check for the first visit: no setup finished and the team skills aren't installed.
export function setupNeeded(home = homedir(), settings = {}) {
  return !settings?.setup?.completedAt && !fs.existsSync(join(home, ".agents/skills/team/SKILL.md"));
}
