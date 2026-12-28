// The knowledge the agents load for one project: instruction files, rules, skills, memory
// and MCP config, which agent reads each, and about how many tokens it costs. Read-only.
import fs from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { homedir } from "node:os";
import { claudeHead } from "./context.mjs";

export const AGENTS = ["claude", "codex", "gemini", "opencode", "cursor", "copilot"];
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "vendor"]);
const MAX_READ = 512 * 1024;
const WIN = process.platform === "win32";

export const tokensOf = (text) => Math.ceil((text?.length || 0) / 4);
export const posix = (p) => p.replaceAll("\\", "/");
export const claudeDir = (home) => process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
export const codexDir = (home) => process.env.CODEX_HOME || join(home, ".codex");

export function realpath(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return resolve(p);
  }
}

const fold = (p) => (WIN ? p.toLowerCase() : p);
export function isInside(root, path) {
  const r = fold(resolve(root)),
    p = fold(resolve(path));
  return p === r || p.startsWith(r.endsWith("/") || r.endsWith("\\") ? r : r + (WIN ? "\\" : "/"));
}

// "~/…" for anything under the home folder; other paths as they are (forward slashes).
export function tilde(path, home = homedir()) {
  for (const h of [home, realpath(home)]) if (isInside(h, path)) return ("~/" + posix(relative(h, path))).replace(/\/$/, "");
  return posix(path);
}

export function readText(path, max = MAX_READ) {
  try {
    const st = fs.statSync(path);
    if (!st.isFile() || st.size > max) return null;
    return { text: fs.readFileSync(path, "utf8"), mtime: Math.round(st.mtimeMs) };
  } catch {
    return null;
  }
}

// Files below dir, at most `depth` folders down. Symlinked folders are not followed.
export function walk(dir, match, depth = 3, out = [], limit = 4000) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= limit) break;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (depth > 0 && !SKIP_DIRS.has(e.name)) walk(p, match, depth - 1, out, limit);
    } else if ((e.isFile() || e.isSymbolicLink()) && match(e.name, p)) out.push(p);
  }
  return out;
}

// The working folder a session log names at its top (Claude Code rows or Codex's first record).
const logCwds = new Map();
export function logCwd(session) {
  if (logCwds.has(session.path)) return logCwds.get(session.path);
  let cwd = session.source === "Claude Code" ? claudeHead(session.path).cwd : null;
  if (session.source !== "Claude Code") {
    let fd;
    try {
      fd = fs.openSync(session.path, "r");
      const buf = Buffer.alloc(64 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const m = /"cwd":("(?:[^"\\]|\\.){1,1024}")/.exec(buf.toString("utf8", 0, n));
      if (m) cwd = JSON.parse(m[1]);
    } catch {
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  // Not remembered while unknown: a new log may not have written it yet.
  if (cwd) logCwds.set(session.path, cwd);
  return cwd;
}

// Code blocks and inline code removed, so examples are not read as imports.
export const withoutCode = (text) => text.replace(/^(```|~~~)[\s\S]*?^\1/gm, "").replace(/`[^`\n]*`/g, "");

export function importTargets(text) {
  const out = [];
  for (const m of withoutCode(text).matchAll(/(?:^|[\s(])@([^\s()<>"'|]+)/g)) {
    const t = m[1].replace(/[.,;:!?\]]+$/, "");
    if (t) out.push(t);
  }
  return out;
}

const BLOCKS = /<!-- mission-control:([\w-]+) start -->[\s\S]*?<!-- mission-control:\1 end -->/g;
export const globalBlocks = (text) => text.match(BLOCKS) || [];
export const isAgentsImport = (line) => /^\s*(?:[-*]\s+)?@(?:\.[\\/])?AGENTS\.md\s*$/i.test(line);
// What a CLAUDE.md / GEMINI.md says itself: without the AGENTS.md import and Mission Control's blocks.
export const ownContent = (text) =>
  text
    .replace(/^\uFEFF/, "")
    .replace(BLOCKS, "")
    .split(/\r?\n/)
    .filter((l) => !isAgentsImport(l))
    .join("\n")
    .trim();
export function isPointer(text) {
  if (!text.split(/\r?\n/).some(isAgentsImport)) return false;
  return !ownContent(text).replace(/<!--[\s\S]*?-->/g, "").trim();
}

function skillDescription(text) {
  const fm = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] || "";
  const m = /^description:[ \t]*(.*)$/m.exec(fm);
  if (!m) return "";
  if (!/^[>|][+-]?\s*$/.test(m[1])) return m[1].replace(/^["']|["']$/g, "");
  const lines = [];
  for (const l of fm.slice(m.index + m[0].length).split(/\r?\n/).slice(1)) {
    if (!/^\s+\S/.test(l)) break;
    lines.push(l.trim());
  }
  return lines.join(" ");
}

function globRegex(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      out += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + out + "$", WIN ? "i" : "");
}

// ---- Claude Code's per-project memory folder ----
export function memoryDir(home, root) {
  const projects = join(claudeDir(home), "projects");
  const direct = join(projects, root.replace(/[^A-Za-z0-9]/g, "-"), "memory");
  if (fs.existsSync(direct)) return direct;
  // The folder name can differ (casing, older rules): match on a session's working folder.
  let dirs = [];
  try {
    dirs = fs.readdirSync(projects, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {}
  for (const d of dirs) {
    const memory = join(projects, d.name, "memory");
    if (!fs.existsSync(memory)) continue;
    let file;
    try {
      file = fs.readdirSync(join(projects, d.name)).find((n) => n.endsWith(".jsonl"));
    } catch {}
    const cwd = file && claudeHead(join(projects, d.name, file)).cwd;
    if (cwd && fold(resolve(cwd)) === fold(resolve(root))) return memory;
  }
  return null;
}

// Every knowledge file of the project at `root`. Each entry also carries `abs` and `text`
// for the checks; publicFile() drops them.
export function inventory(home, root) {
  root = realpath(root);
  const files = new Map(); // realpath-folded -> entry
  const add = (abs, { kind, agents = [], scope = "repo", tokens = null }) => {
    const real = realpath(abs);
    // A repository file that links outside the repository is not followed.
    if (scope === "repo" && !isInside(root, real)) return null;
    const key = fold(real);
    let e = files.get(key);
    if (e) {
      for (const a of agents) if (!e.agents.includes(a)) e.agents.push(a);
      return e;
    }
    const got = readText(abs);
    if (!got) return null;
    e = {
      rel: scope === "repo" ? posix(relative(root, abs)) : tilde(abs, home),
      scope,
      kind,
      agents: [...agents],
      tokens: tokens ?? tokensOf(got.text),
      mtime: got.mtime,
      abs,
      text: got.text,
    };
    files.set(key, e);
    return e;
  };
  const inRepo = (rel) => join(root, rel);
  const shared = ["codex", "opencode", "cursor", "copilot"];

  for (const p of walk(root, (n) => n === "AGENTS.md", 3)) add(p, { kind: "instructions", agents: shared });
  const claudeMain = [inRepo("CLAUDE.md"), inRepo(".claude/CLAUDE.md")].map((p) => add(p, { kind: "instructions", agents: ["claude"] }));
  const local = add(inRepo("CLAUDE.local.md"), { kind: "instructions", agents: ["claude"] });
  for (const p of walk(inRepo(".claude/rules"), (n) => n.endsWith(".md"), 5)) claudeMain.push(add(p, { kind: "rules", agents: ["claude"] }));
  const geminiMain = add(inRepo("GEMINI.md"), { kind: "instructions", agents: ["gemini"] });
  try {
    for (const d of fs.readdirSync(inRepo(".claude/skills")).sort()) {
      const p = inRepo(`.claude/skills/${d}/SKILL.md`);
      const got = readText(p);
      if (got) add(p, { kind: "skill", agents: ["claude"], tokens: tokensOf(skillDescription(got.text)) });
    }
  } catch {}
  add(inRepo(".mcp.json"), { kind: "mcp", agents: ["claude"], tokens: 0 });
  try {
    const cfg = JSON.parse(fs.readFileSync(inRepo("opencode.json"), "utf8"));
    const globs = (Array.isArray(cfg.instructions) ? cfg.instructions : []).filter((g) => typeof g === "string").map((g) => globRegex(g.replace(/^\.\//, "")));
    if (globs.length) for (const p of walk(root, (n, p) => globs.some((g) => g.test(posix(relative(root, p)))), 4)) add(p, { kind: "instructions", agents: ["opencode"] });
  } catch {}
  for (const p of walk(inRepo(".cursor/rules"), (n) => n.endsWith(".mdc"), 4)) add(p, { kind: "rules", agents: ["cursor"] });
  add(inRepo(".cursorrules"), { kind: "rules", agents: ["cursor"] });
  add(inRepo(".github/copilot-instructions.md"), { kind: "instructions", agents: ["copilot"] });

  const user = { kind: "instructions", scope: "user" };
  claudeMain.push(add(join(claudeDir(home), "CLAUDE.md"), { ...user, agents: ["claude"] }));
  add(join(codexDir(home), "AGENTS.md"), { ...user, agents: ["codex"] });
  const userGemini = add(join(home, ".gemini/GEMINI.md"), { ...user, agents: ["gemini"] });
  add(join(home, ".config/opencode/AGENTS.md"), { ...user, agents: ["opencode"] });
  const memory = memoryDir(home, root);
  if (memory) add(join(memory, "MEMORY.md"), { kind: "memory", scope: "user", agents: ["claude"] });

  // `@path` imports, up to five levels, inside the repository or the home folder.
  const follow = (entry, agent, depth, seen) => {
    if (!entry || depth >= 5) return;
    for (const t of importTargets(entry.text)) {
      const abs = /^~[\\/]/.test(t) ? join(home, t.slice(2)) : isAbsolute(t) ? t : resolve(dirname(entry.abs), t);
      const real = realpath(abs);
      const inside = isInside(root, real);
      if (!inside && !isInside(realpath(home), real)) continue;
      // Outside the repository only text notes are followed: never keys or config.
      if (!inside && ![".md", ".mdc", ".txt"].includes(extname(real).toLowerCase())) continue;
      if (/^\.env|\.(key|pem)$/i.test(basename(real))) continue;
      const child = add(abs, { kind: "import", agents: [agent], scope: inside ? "repo" : "user" });
      if (!child || seen.has(child)) continue;
      seen.add(child);
      follow(child, agent, depth + 1, seen);
    }
  };
  for (const e of claudeMain) follow(e, "claude", 0, new Set([e]));
  for (const e of [geminiMain, userGemini]) follow(e, "gemini", 0, new Set([e]));
  for (const p of walk(inRepo("docs/agents"), (n) => n.endsWith(".md"), 0)) add(p, { kind: "topic" });
  // CLAUDE.local.md is private to this user, and so is whatever only it brings in.
  if (local) {
    const before = new Set(files.values());
    follow(local, "claude", 0, new Set([local]));
    for (const e of files.values()) if (e === local || !before.has(e)) e.personal = true;
  }

  const list = [...files.values()];
  for (const e of list) if (/(^|\/)(CLAUDE|GEMINI)\.md$/.test(e.rel) && e.scope === "repo" && isPointer(e.text)) e.pointer = true;
  return list;
}

export const publicFile = ({ abs, text, ...f }) => f;

export function totalsOf(files) {
  const totals = Object.fromEntries(AGENTS.map((a) => [a, 0]));
  for (const f of files) for (const a of f.agents) totals[a] += f.tokens;
  return totals;
}
