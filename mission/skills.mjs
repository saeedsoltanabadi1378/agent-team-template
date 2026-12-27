// Skills view: every SKILL.md the hosts can load (user folders and the
// project folders sessions ran in), where each one is installed, whether it
// comes from this template, and how often sessions used it. Read-only.
import fs from "node:fs";
import { join, dirname, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { evidence, redact } from "./sources.mjs";
import { gather } from "./context.mjs";

const TEMPLATE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "skills");
const NAME = /^[\w.:-]{1,80}$/;
const hash = (x) => createHash("sha256").update(x).digest("hex").slice(0, 20);
const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};
const lower = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
const under = (p, root) => !!p && (lower(p) + sep).startsWith(lower(root) + sep);

// Folders each host reads. `id` is stable for the UI; `host` says who loads it.
export function userRoots(home = homedir()) {
  const roots = [
    { id: "claude", host: "Claude Code", dir: join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "skills") },
    { id: "codex", host: "Codex", dir: join(process.env.CODEX_HOME || join(home, ".codex"), "skills") },
    { id: "agents", host: "Shared (.agents)", dir: join(home, ".agents", "skills") },
  ];
  try {
    const cfg = JSON.parse(fs.readFileSync(join(home, ".gemini", "config", "skills.json"), "utf8"));
    for (const e of Array.isArray(cfg?.entries) ? cfg.entries : []) {
      if (typeof e?.path !== "string") continue;
      const dir = resolve(e.path.replace(/^~(?=$|[\\/])/, home));
      const same = roots.find((r) => lower(resolve(r.dir)) === lower(dir));
      if (same) same.antigravity = true;
      else roots.push({ id: "antigravity", host: "Antigravity", dir });
    }
  } catch {}
  return roots;
}

const PROJECT_DIRS = [
  ["claude", "Claude Code", ".claude"],
  ["codex", "Codex", ".codex"],
  ["agents", "Shared (.agents)", ".agents"],
];
export function projectRoots(cwds) {
  const out = [];
  const seen = new Set();
  for (const cwd of cwds) {
    for (const base of [cwd, dirname(cwd)]) {
      for (const [id, host, dot] of PROJECT_DIRS) {
        const dir = join(base, dot, "skills");
        const r = real(dir);
        if (!r || seen.has(lower(r))) continue;
        seen.add(lower(r));
        try {
          if (fs.statSync(dir).isDirectory()) out.push({ id, host, dir, project: base });
        } catch {}
      }
    }
  }
  return out;
}

// Minimal frontmatter reader: name and description (plain, quoted or folded).
export function frontmatter(text) {
  const m = /^\ufeff?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out = {};
  if (!m) return out;
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^(name|description):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^[>|][-+]?$/.test(v)) {
      const parts = [];
      while (i + 1 < lines.length && /^\s+\S|^\s*$/.test(lines[i + 1])) parts.push(lines[++i].trim());
      v = parts.join(" ").trim();
    } else if (/^["']/.test(v)) {
      const q = v[0];
      v = v.slice(1, v.endsWith(q) && v.length > 1 ? -1 : undefined).replaceAll(q + q, q);
    }
    out[kv[1]] = v.replace(/\s+/g, " ").slice(0, 600);
  }
  return out;
}

function readSkill(dir) {
  const file = join(dir, "SKILL.md");
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const fm = frontmatter(text);
  let files = [];
  try {
    files = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.name !== "SKILL.md" && !e.name.startsWith("."))
      .map((e) => e.name + (e.isDirectory() ? "/" : ""))
      .slice(0, 20);
  } catch {}
  let st = null;
  try {
    st = fs.statSync(file);
  } catch {}
  return { fm, files, lines: text.split("\n").length, modified: st?.mtimeMs || null, file };
}

// Installed skills grouped by (scope, name).
export function inventory(roots, template = TEMPLATE) {
  const skills = new Map();
  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!NAME.test(e.name)) continue;
      const dir = join(root.dir, e.name);
      const info = readSkill(dir);
      if (!info) continue;
      const scope = root.project ? "project" : "user";
      const id = hash(scope + "\0" + (root.project || "") + "\0" + e.name);
      const target = real(dir);
      let s = skills.get(id);
      if (!s) {
        s = {
          id,
          name: e.name,
          scope,
          project: root.project || null,
          description: info.fm.description || "",
          declared: info.fm.name && info.fm.name !== e.name ? info.fm.name.slice(0, 80) : null,
          template: false,
          files: info.files,
          lines: info.lines,
          modified: info.modified,
          installs: [],
        };
        skills.set(id, s);
      }
      if (!s.description && info.fm.description) s.description = info.fm.description;
      s.modified = Math.max(s.modified || 0, info.modified || 0) || null;
      const fromTemplate = under(target, template);
      s.template ||= fromTemplate;
      s.installs.push({
        root: root.id,
        host: root.host,
        antigravity: !!root.antigravity,
        linked: !!target && lower(target) !== lower(resolve(dir)),
        file: info.file,
      });
    }
  }
  return [...skills.values()];
}

// ---- usage: tool calls that invoked or read a skill, from session logs ----
const MARKERS = ['"name":"Skill"', "SKILL.md", '"activate_skill"', "<command-name>"];
// "userSettings:x" / "projectSettings:x" are the host's labels for plain skills.
const plain = (n) => n.replace(/^(?:userSettings|projectSettings|localSettings):/, "");
const usageCache = new Map(); // path -> { size, offset, uses: [{skill, t, how}] }

function linesWithMarkers(chunk) {
  const starts = new Set();
  for (const m of MARKERS) {
    let i = 0;
    while ((i = chunk.indexOf(m, i)) !== -1) {
      starts.add(chunk.lastIndexOf("\n", i) + 1);
      i += m.length;
    }
  }
  const out = [];
  for (const s of starts) {
    const e = chunk.indexOf("\n", s);
    out.push(chunk.slice(s, e === -1 ? undefined : e));
  }
  return out;
}

export function usesInLine(line) {
  let r;
  try {
    r = JSON.parse(line);
  } catch {
    return [];
  }
  const t = Date.parse(r?.timestamp) || null;
  const calls = [];
  // Only live messages: Claude Code also stores request copies ("api-request-blob")
  // that repeat earlier tool calls.
  if (r?.type === "assistant")
    for (const c of Array.isArray(r?.message?.content) ? r.message.content : [])
      if (c?.type === "tool_use" && typeof c.name === "string") calls.push([c.name, c.input]);
  const p = r?.payload;
  if (r?.type === "response_item" && p?.type === "function_call" && typeof p.name === "string") {
    let args = p.arguments;
    try {
      if (typeof args === "string") args = JSON.parse(args);
    } catch {
      args = {};
    }
    calls.push([p.name, args]);
  }
  const out = [];
  for (const [name, args] of calls) {
    const ev = evidence(name, args || {});
    if (ev.skill && ev.evidence !== "advisor requested")
      out.push({ skill: plain(ev.skill), t, how: ev.evidence === "invoked" ? "invoked" : "read" });
  }
  // A skill typed as a slash command (/name) by the user.
  if (r?.type === "user") {
    const c = r.message?.content;
    const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (typeof x?.text === "string" ? x.text : "")).join("\n") : "";
    const m = /<command-name>\/?([\w.:-]{1,80})<\/command-name>/.exec(text);
    if (m) out.push({ skill: plain(m[1]), t, how: "typed" });
  }
  return out;
}

async function scanFile(path, size) {
  const hit = usageCache.get(path);
  if (hit && hit.size === size) return hit.uses;
  const start = hit && size > hit.size ? hit.offset : 0;
  const uses = start ? hit.uses : [];
  const fh = await fs.promises.open(path, "r");
  let offset = start;
  try {
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    const last = buf.lastIndexOf(10);
    const body = buf.toString("utf8", 0, last + 1);
    offset = start + last + 1;
    for (const line of linesWithMarkers(body)) uses.push(...usesInLine(line));
  } finally {
    await fh.close();
  }
  usageCache.set(path, { size, offset, uses });
  return uses;
}

function logFiles(home, since) {
  const dirs = [
    join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects"),
    join(process.env.CODEX_HOME || join(home, ".codex"), "sessions"),
  ];
  const out = [];
  const walk = (d, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (e.isFile() && e.name.endsWith(".jsonl"))
        try {
          const st = fs.statSync(p);
          if (st.mtimeMs >= since && st.size < 512 * 1024 * 1024) out.push({ path: p, size: st.size, t: st.mtimeMs });
        } catch {}
    }
  };
  for (const d of dirs) walk(d, 0);
  return out;
}

const WEEKS = 13;
const WEEK = 7 * 864e5;

let scanning = null;
export async function usage(home = homedir(), days = Number(process.env.MISSION_SKILL_DAYS) || 90) {
  if (scanning) return scanning;
  scanning = (async () => {
    const now = Date.now();
    const since = now - days * 864e5;
    const per = new Map();
    for (const f of logFiles(home, since)) {
      let uses = [];
      try {
        uses = await scanFile(f.path, f.size);
      } catch {}
      const key = hash(f.path);
      for (const u of uses) {
        if (u.t && u.t < since) continue;
        const x = per.get(u.skill) || { invoked: 0, read: 0, typed: 0, last: 0, weekly: Array(WEEKS).fill(0), sessions: new Map() };
        x[u.how]++;
        // 7-day buckets ending now, oldest first. Invocations only, like `invoked`: reads don't count.
        const ago = Math.floor(Math.max(0, now - (u.t || f.t)) / WEEK);
        if (u.how !== "read" && ago < WEEKS) x.weekly[WEEKS - 1 - ago]++;
        x.last = Math.max(x.last, u.t || f.t);
        const s = x.sessions.get(key) || { key, n: 0, last: 0 };
        s.n++;
        s.last = Math.max(s.last, u.t || f.t);
        x.sessions.set(key, s);
        per.set(u.skill, x);
      }
    }
    return { days, per };
  })();
  try {
    return await scanning;
  } finally {
    scanning = null;
  }
}

const ROLE_SKILL = {
  research: "team-scout",
  architecture: "team-architect",
  implement: "team-developer",
  "db-administrator": "team-db-administrator",
  backend: "team-backend-developer",
  frontend: "team-frontend-developer",
  design: "team-designer",
  review: "team-reviewer",
  qa: "team-qa",
};
export const skillForRole = (role) => ROLE_SKILL[role] || null;

// Usage entries are keyed by the name a host saw: plain ("team-qa") or with a
// plugin prefix ("plugin:skill"). A project skill and a user skill can share a
// name; usage is credited to the name, so both show it.
export async function skills(home = homedir()) {
  const ctx = gather(home);
  const cwds = new Set();
  for (const c of ctx.catalog) if (c.cwd) cwds.add(c.cwd);
  for (const r of ctx.t3.roots) cwds.add(r);
  const roots = [...userRoots(home), ...projectRoots([...cwds])];
  const list = inventory(roots);
  const { days, per } = await usage(home);
  const titles = new Map(ctx.catalog.map((c) => [c.key, { title: c.title, source: c.name }]));
  const advisor = new Map();
  for (const r of ctx.rows) {
    const s = skillForRole(r.role);
    if (!s || r.t < Date.now() - days * 864e5) continue;
    const a = advisor.get(s) || { calls: 0, success: 0, last: 0 };
    a.calls++;
    if (r.outcome === "success") a.success++;
    a.last = Math.max(a.last, r.t);
    advisor.set(s, a);
  }
  const shape = (name) => {
    const u = per.get(name);
    const a = advisor.get(name);
    return {
      invoked: (u?.invoked || 0) + (u?.typed || 0),
      read: u?.read || 0,
      advisor: a?.calls || 0,
      advisorSuccess: a?.success || 0,
      last: Math.max(u?.last || 0, a?.last || 0) || null,
      weekly: u?.weekly ?? Array(WEEKS).fill(0),
      sessions: u
        ? [...u.sessions.values()]
            .sort((x, y) => y.last - x.last)
            .slice(0, 8)
            .map((s) => ({ ...s, ...(titles.get(s.key) || {}) }))
        : [],
      sessionCount: u?.sessions.size || 0,
    };
  };
  const known = new Set(list.map((s) => s.name));
  const tilde = (p) => (under(p, home) ? "~" + p.slice(home.length).replaceAll("\\", "/") : p.replaceAll("\\", "/"));
  for (const s of list)
    Object.assign(s, {
      usage: shape(s.name),
      role: Object.keys(ROLE_SKILL).find((k) => ROLE_SKILL[k] === s.name) || null,
      installs: s.installs.map(({ file, ...i }) => ({ ...i, path: tilde(dirname(file)) })),
    });
  // Used but not on disk here: plugin and built-in skills.
  const other = [...per.keys()]
    // Typed commands that aren't skills on disk (/compact, /clear) are left out.
    .filter((n) => !known.has(n) && NAME.test(n) && per.get(n).invoked + per.get(n).read > 0)
    .map((n) => ({
      id: hash("other\0" + n),
      name: n,
      scope: "plugin",
      project: null,
      description: "",
      template: false,
      files: [],
      installs: [],
      usage: shape(n),
    }));
  const hosts = roots
    .filter((r) => !r.project)
    .map((r) => ({ id: r.id, host: r.host, antigravity: !!r.antigravity, exists: fs.existsSync(r.dir) }));
  const all = [...list, ...other];
  for (const s of all) s.weekly = s.usage.weekly; // for the trend column
  return { days, hosts, skills: all, checked: Date.now() };
}

// An installed skill by id: { name, description, file } (file is the first install's SKILL.md).
export function skillFile(id, home = homedir()) {
  const ctx = gather(home);
  const cwds = new Set();
  for (const c of ctx.catalog) if (c.cwd) cwds.add(c.cwd);
  for (const r of ctx.t3.roots) cwds.add(r);
  const s = inventory([...userRoots(home), ...projectRoots([...cwds])]).find((x) => x.id === id);
  return s?.installs?.[0]?.file ? { name: s.name, description: s.description || "", file: s.installs[0].file, template: !!s.template } : null;
}

// One skill's instructions, by id, for the detail page. Secrets are masked.
export function skillText(id, home = homedir()) {
  const s = skillFile(id, home);
  if (!s) return { error: "skill not found" };
  try {
    return { id, text: redact(fs.readFileSync(s.file, "utf8"), 100000) };
  } catch {
    return { error: "skill unreadable" };
  }
}

