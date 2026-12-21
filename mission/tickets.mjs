// Ticket view: everything recorded for one ticket key (e.g. PROJ-42) across
// sources: sessions whose title names it, advisor calls filed under it, the
// team-planner folder .agents/plans/<KEY>/, and pull requests T3 linked or a
// session/plan mentioned. Read-only, local sources only.
import fs from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { snapshot, planFolders, title } from "./sources.mjs";
import { dispatchLogPath, scoreRows } from "./team.mjs";

export const KEY = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g;
// Common tokens that look like ticket keys but aren't.
const NOT_TICKETS = new Set(
  (process.env.MISSION_NOT_TICKETS || "UTF,SHA,ISO,GPT,HTTP,TLS,SSL,RFC,AES,RSA,MD,ES,H,X,COVID,IPV,WCAG,PEP,ECMA,CP,WIN,MP,V,R")
    .split(",")
    .map((x) => x.trim().toUpperCase()),
);
export const ticketKeys = (text) =>
  typeof text === "string"
    ? [...new Set(text.match(KEY) || [])].filter((k) => !NOT_TICKETS.has(k.split("-")[0]))
    : [];
export const validKey = (k) => typeof k === "string" && /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/.test(k);
const PR_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;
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

// PR links mentioned anywhere in a file (session logs can be large: capped, cached by mtime).
const prCache = new Map();
function prMentions(path, max = 64 * 1024 * 1024) {
  try {
    const st = fs.statSync(path);
    const hit = prCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.prs;
    const prs = new Map();
    if (st.size <= max)
      for (const m of fs.readFileSync(path, "utf8").matchAll(PR_URL))
        prs.set(m[0], { url: m[0], repository: m[1], number: Number(m[2]) });
    const v = [...prs.values()];
    prCache.set(path, { mtimeMs: st.mtimeMs, prs: v });
    return v;
  } catch {
    return [];
  }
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

function t3Data(home) {
  const path = join(home, ".t3/userdata/statev2.sqlite");
  const out = { threads: new Map(), roots: [] };
  if (!fs.existsSync(path)) return out;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const roots = new Map(
      db.prepare("select project_id, workspace_root from projection_projects").all().map((r) => [r.project_id, r.workspace_root]),
    );
    out.roots = [...new Set([...roots.values()].filter((x) => typeof x === "string"))];
    for (const r of db
      .prepare("select thread_id, title, project_id, payload_json p from orchestration_v2_projection_threads where deleted_at is null")
      .all()) {
      const p = parse(r.p) || {};
      out.threads.set(r.thread_id, {
        title: title(r.title),
        cwd: roots.get(r.project_id) || null,
        branch: typeof p.branch === "string" ? p.branch : null,
        worktree: typeof p.worktreePath === "string" ? p.worktreePath : null,
        prs: (Array.isArray(p.pullRequests) ? p.pullRequests : [])
          .filter((x) => typeof x?.url === "string" && /^https:\/\/github\.com\//.test(x.url))
          .map((x) => ({
            url: x.url,
            repository: typeof x.repository === "string" ? x.repository : null,
            number: Number(x.number) || null,
            state: typeof x.snapshot?.state === "string" ? x.snapshot.state : null,
            title: title(x.snapshot?.title),
            head: typeof x.snapshot?.headBranch === "string" ? x.snapshot.headBranch : null,
            base: typeof x.snapshot?.baseBranch === "string" ? x.snapshot.baseBranch : null,
            linkedAt: Date.parse(x.linkedAt) || null,
          })),
      });
    }
  } finally {
    db.close();
  }
  return out;
}

function dispatchRows(home) {
  const path = dispatchLogPath(home);
  if (!path || !fs.existsSync(path)) return [];
  return scoreRows(fs.readFileSync(path, "utf8"), 20000, { links: true });
}

// Project folders that may hold .agents/plans: T3 workspaces, Claude session
// cwds, and the parents of git worktrees (plans usually live in the main checkout).
function roots(t3, cwds) {
  const out = new Set();
  for (const r of [...t3.roots, ...cwds].filter(Boolean)) {
    out.add(r);
    out.add(dirname(r));
  }
  return [...out].filter((r) => {
    try {
      return fs.statSync(join(r, ".agents", "plans")).isDirectory();
    } catch {
      return false;
    }
  });
}

let context = { at: 0, value: null };
export function gather(home) {
  if (context.value && Date.now() - context.at < 10000 && context.home === home) return context.value;
  const { catalog } = snapshot(home, "");
  const files = claudeFiles(home);
  const t3 = t3Data(home);
  const cwds = new Set();
  for (const c of catalog) {
    if (c.name === "Claude Code" && c.ref && files.has(c.ref)) {
      const head = claudeHead(files.get(c.ref));
      c.cwd = head.cwd;
      c.started = head.started;
      c.file = files.get(c.ref);
    }
    if (c.name === "T3") {
      const th = t3.threads.get(c.ref);
      if (th) Object.assign(c, { cwd: c.cwd || th.cwd, branch: th.branch, worktree: th.worktree });
    }
    if (c.cwd) cwds.add(c.cwd);
  }
  const prIndex = new Map();
  for (const th of t3.threads.values()) for (const pr of th.prs) prIndex.set(pr.url.toLowerCase(), pr);
  const value = { catalog, files, t3, prIndex, rows: dispatchRows(home), planRoots: roots(t3, cwds) };
  context = { at: Date.now(), home, value };
  return value;
}

export function ticketList(home = homedir()) {
  const { catalog, t3, rows, planRoots } = gather(home);
  const tickets = new Map();
  const bump = (k, field, t) => {
    if (!validKey(k) || NOT_TICKETS.has(k.split("-")[0])) return;
    const x = tickets.get(k) || { key: k, sessions: 0, advisor: 0, prs: 0, plan: false, last: 0 };
    if (field === "plan") x.plan = true;
    else x[field]++;
    if (t) x.last = Math.max(x.last, t);
    tickets.set(k, x);
  };
  for (const c of catalog) for (const k of ticketKeys(c.title)) bump(k, "sessions", c.t);
  for (const r of rows) if (r.ticket && r.ticket !== "UNTICKETED") bump(r.ticket, "advisor", r.t);
  for (const th of t3.threads.values())
    for (const pr of th.prs) for (const k of ticketKeys((pr.title || "") + " " + (pr.head || "").toUpperCase())) bump(k, "prs", pr.linkedAt);
  for (const root of planRoots)
    for (const d of fs.readdirSync(join(root, ".agents", "plans"), { withFileTypes: true }))
      if (d.isDirectory() && validKey(d.name)) {
        let t = 0;
        for (const f of ["plan", "decisions", "progress"])
          try {
            t = Math.max(t, fs.statSync(join(root, ".agents", "plans", d.name, f + ".md")).mtimeMs);
          } catch {}
        bump(d.name, "plan", t);
      }
  return [...tickets.values()].sort((a, b) => b.last - a.last);
}

export function ticket(key, home = homedir()) {
  if (!validKey(key)) return { error: "invalid ticket key" };
  const { catalog, t3, rows, planRoots, prIndex } = gather(home);
  const lower = key.toLowerCase();
  const mentions = (s) => typeof s === "string" && ticketKeys(s).includes(key);
  const byRef = new Map(catalog.map((c) => [c.name + ":" + c.ref, c]));
  const sessions = new Map();
  const addSession = (c, why) => {
    if (!c) return;
    const s = sessions.get(c.key) || {
      key: c.key,
      source: c.name,
      title: c.title || null,
      cwd: c.cwd || null,
      branch: c.branch || null,
      started: c.started || null,
      last: c.t || null,
      why: [],
    };
    if (!s.why.includes(why)) s.why.push(why);
    sessions.set(c.key, s);
  };
  for (const c of catalog) if (mentions(c.title)) addSession(c, "title names the ticket");
  for (const c of catalog) if (c.branch && c.branch.toLowerCase().includes(lower)) addSession(c, "branch names the ticket");
  const advisor = rows.filter((r) => r.ticket === key);
  for (const r of advisor) {
    const p = r.parents || {};
    addSession(p.t3 && catalog.find((c) => c.key === "T3:" + p.t3), "advisor calls filed under the ticket");
    addSession(p.claude && byRef.get("Claude Code:" + p.claude), "advisor calls filed under the ticket");
    addSession(p.codex && byRef.get("Codex:" + p.codex), "advisor calls filed under the ticket");
  }
  // Pull requests: T3-linked on matched threads, or any T3 PR whose title/branch names the ticket.
  const prs = new Map();
  const addPr = (pr, via) => {
    pr = { ...(prIndex.get(pr.url.toLowerCase()) || {}), ...Object.fromEntries(Object.entries(pr).filter(([, v]) => v != null)) };
    const x = prs.get(pr.url) || { ...pr, via: [] };
    for (const k of ["state", "title", "head", "base", "linkedAt"]) if (x[k] == null && pr[k] != null) x[k] = pr[k];
    if (!x.via.includes(via)) x.via.push(via);
    prs.set(pr.url, x);
  };
  for (const [id, th] of t3.threads)
    for (const pr of th.prs)
      if (sessions.has("T3:" + id) || mentions(pr.title) || (pr.head || "").toLowerCase().includes(lower)) {
        addPr(pr, "linked in T3");
        if (!sessions.has("T3:" + id)) addSession(catalog.find((c) => c.key === "T3:" + id), "linked PR names the ticket");
      }
  // Plan folders for this key under every known project root.
  const plans = [];
  const seen = new Set();
  for (const root of planRoots)
    for (const f of planFolders(null, { cwd: root, tickets: [key] })) {
      const k = f.dir.toLowerCase().replaceAll("\\", "/");
      if (seen.has(k)) continue;
      seen.add(k);
      plans.push({ dir: f.dir, files: f.files });
      for (const file of Object.values(f.files))
        for (const m of file.text.matchAll(PR_URL)) addPr({ url: m[0], repository: m[1], number: Number(m[2]) }, "named in the plan");
    }
  // PRs mentioned in the matched Claude Code session logs.
  for (const s of sessions.values()) {
    const c = catalog.find((x) => x.key === s.key);
    if (c?.file) for (const pr of prMentions(c.file)) addPr(pr, "mentioned in a session");
  }
  // A PR only mentioned in a session, whose title/branch don't name this ticket, is context, not this ticket's work.
  for (const pr of prs.values())
    pr.primary =
      pr.via.some((v) => v !== "mentioned in a session") ||
      mentions(pr.title) ||
      (pr.head || "").toLowerCase().includes(lower);
  // Timeline, newest first.
  const timeline = [];
  for (const s of sessions.values()) {
    if (s.started) timeline.push({ t: s.started, kind: "session", text: `${s.source} session started`, detail: s.title, session: s.key });
    if (s.last) timeline.push({ t: s.last, kind: "session", text: `${s.source} session last active`, detail: s.title, session: s.key });
  }
  for (const r of advisor)
    timeline.push({
      t: r.t,
      kind: "advisor",
      text: `${r.role} advisor · ${r.provider}${r.model ? " " + r.model : ""}`,
      detail: r.outcome + (r.ms != null ? ` · ${Math.round(r.ms / 1000)}s` : ""),
      outcome: r.outcome,
    });
  for (const pr of prs.values())
    if (pr.linkedAt && pr.primary) timeline.push({ t: pr.linkedAt, kind: "pr", text: `PR ${pr.repository || ""}#${pr.number} linked`, detail: pr.title, url: pr.url });
  for (const p of plans)
    for (const [name, f] of Object.entries(p.files)) timeline.push({ t: f.mtimeMs, kind: "plan", text: `${name}.md updated`, detail: p.dir });
  timeline.sort((a, b) => b.t - a.t);
  const list = [...sessions.values()].sort((a, b) => (b.last || 0) - (a.last || 0));
  return {
    key,
    sessions: list,
    advisor,
    prs: [...prs.values()].sort((a, b) => (b.linkedAt || 0) - (a.linkedAt || 0) || (b.number || 0) - (a.number || 0)),
    plans,
    branches: [
      ...new Set(list.map((s) => s.branch).concat([...prs.values()].filter((p) => p.primary).map((p) => p.head)).filter(Boolean)),
    ],
    timeline: timeline.slice(0, 300),
  };
}
