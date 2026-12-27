// The session catalog with each session's project folder, T3 workspace roots (when T3 Code is
// installed) and the advisor dispatch log: shared context for the Skills page. Read-only, cached 10 s.
import fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { snapshot } from "./sources.mjs";
import { dispatchLogPath, scoreRows } from "./team.mjs";

const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

// First cwd and first timestamp of a Claude Code session file (cached per file).
const headCache = new Map();
export function claudeHead(path) {
  if (headCache.has(path)) return headCache.get(path);
  let cwd = null,
    started = null;
  try {
    const fd = fs.openSync(path, "r");
    try {
      const buf = Buffer.alloc(64 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      for (const line of buf.toString("utf8", 0, n).split("\n")) {
        const r = parse(line);
        if (!r) continue;
        if (!cwd && typeof r.cwd === "string") cwd = r.cwd;
        const t = Date.parse(r.timestamp);
        if (!started && Number.isFinite(t)) started = t;
        if (cwd && started) break;
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {}
  const v = { cwd, started };
  headCache.set(path, v);
  return v;
}

function claudeFiles(home) {
  const root = join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects");
  const byRef = new Map();
  if (!fs.existsSync(root)) return byRef;
  for (const d of fs.readdirSync(root, { withFileTypes: true }))
    if (d.isDirectory())
      for (const f of fs.readdirSync(join(root, d.name), { withFileTypes: true }))
        if (f.isFile() && f.name.endsWith(".jsonl")) byRef.set(f.name.slice(0, -6), join(root, d.name, f.name));
  return byRef;
}

// T3 Code is optional: no database (or a schema this version doesn't know) means no T3 data.
function t3Data(home) {
  const path = join(home, ".t3/userdata/statev2.sqlite");
  const out = { threads: new Map(), roots: [] };
  if (!fs.existsSync(path)) return out;
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const roots = new Map(
      db.prepare("select project_id, workspace_root from projection_projects").all().map((r) => [r.project_id, r.workspace_root]),
    );
    out.roots = [...new Set([...roots.values()].filter((x) => typeof x === "string"))];
    for (const r of db.prepare("select thread_id, project_id from orchestration_v2_projection_threads where deleted_at is null").all())
      out.threads.set(r.thread_id, { cwd: roots.get(r.project_id) || null });
  } catch {
    return { threads: new Map(), roots: [] };
  } finally {
    try {
      db?.close();
    } catch {}
  }
  return out;
}

function dispatchRows(home) {
  const path = dispatchLogPath(home);
  if (!path || !fs.existsSync(path)) return [];
  return scoreRows(fs.readFileSync(path, "utf8"), 20000, { links: true });
}

let context = { at: 0, value: null };
export function gather(home) {
  if (context.value && Date.now() - context.at < 10000 && context.home === home) return context.value;
  const { catalog } = snapshot(home, "");
  const files = claudeFiles(home);
  const t3 = t3Data(home);
  for (const c of catalog) {
    if (c.name === "Claude Code" && c.ref && files.has(c.ref)) {
      const head = claudeHead(files.get(c.ref));
      c.cwd = head.cwd;
      c.started = head.started;
      c.file = files.get(c.ref);
    }
    if (c.name === "T3") {
      const th = t3.threads.get(c.ref);
      if (th) c.cwd = c.cwd || th.cwd;
    }
  }
  const value = { catalog, files, t3, rows: dispatchRows(home) };
  context = { at: Date.now(), home, value };
  return value;
}
