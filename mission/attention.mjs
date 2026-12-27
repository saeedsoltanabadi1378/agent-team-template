// "Needs attention": things across all sessions that are waiting on the user
// or look broken. Read-only, local sources only. Every item carries a stable id
// (so the browser can dismiss it until it changes), a severity, an age and,
// when known, the session key the dashboard can open.
import fs from "node:fs";
import { join, basename } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { title, redact, claudeTitle } from "./sources.mjs";
import { dispatchLogPath, scoreRows } from "./team.mjs";
import { checkIns } from "./changes.mjs";

const MIN = 60000;
export const limits = {
  recent: 24 * 60 * MIN, // failures, quota and sign-in problems
  liveFile: 6 * 60 * MIN, // Claude sessions touched this recently can still be waiting
  longRun: 45 * MIN, // a T3 run still "running" after this long
  background: 30 * MIN, // background command with no result after this long
  chainGap: 2 * MIN, // advisor attempts closer than this belong to one call
};
const signIn = {
  claude: "Run `claude auth login` in a terminal",
  codex: "Run `codex login` in a terminal",
  antigravity: "Run `agy login` in a terminal",
  opencode: "Add the NVIDIA provider key in OpenCode's provider settings",
};
const names = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode (NVIDIA)",
  "anthropic-api": "Anthropic API",
};
// T3 reports provider instances like "claudeAgent"; map them to display names.
const providerName = (p) =>
  names[p] ||
  (/claude/i.test(p || "") ? names.claude : /codex/i.test(p || "") ? names.codex : /antigravity|gemini/i.test(p || "") ? names.antigravity : /opencode/i.test(p || "") ? names.opencode : null);
const safeId = (x) => (typeof x === "string" && /^[\w.:@-]{1,120}$/.test(x) ? x : null);
const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};
const short = (x, max = 160) => {
  const t = title(redact(typeof x === "string" ? x : "") || "");
  return t ? (t.length > max ? t.slice(0, max - 1) + "…" : t) : null;
};
export const claudeKey = (path) => createHash("sha256").update(path).digest("hex").slice(0, 20);

// ---------- T3 ----------
export function t3Attention(db, now = Date.now()) {
  const items = [];
  const threads = new Map(
    db
      .prepare("select thread_id id, title from orchestration_v2_projection_threads where deleted_at is null")
      .all()
      .map((r) => [r.id, title(r.title)]),
  );
  const nativeIds = new Set();
  for (const r of db
    .prepare(
      "select runtime_request_id id, thread_id, kind, created_at, payload_json p from orchestration_v2_projection_runtime_requests where status not in ('resolved','cancelled','expired','failed') order by created_at desc limit 50",
    )
    .all()) {
    const thread = safeId(r.thread_id);
    if (!thread || !threads.has(thread)) continue;
    const p = parse(r.p) || {};
    const native = safeId(p.nativeRequestRef?.nativeId);
    if (native) nativeIds.add(native);
    const t = Date.parse(r.created_at);
    items.push({
      id: "t3-request:" + createHash("sha256").update(String(r.id)).digest("hex").slice(0, 16),
      severity: "action",
      kind: r.kind === "user_input" ? "question" : "approval",
      title: r.kind === "user_input" ? "Waiting for your answer" : "Waiting for your approval",
      detail: threads.get(thread) || "Untitled T3 thread",
      source: "T3",
      session: "T3:" + thread,
      t,
    });
  }
  const runs = db
    .prepare(
      "select run_id, thread_id, status, requested_at, completed_at, provider, payload_json p from orchestration_v2_projection_runs where requested_at >= ? order by requested_at",
    )
    .all(new Date(now - Math.max(limits.recent, 7 * 24 * 60 * MIN)).toISOString());
  const latest = new Map();
  for (const r of runs) latest.set(r.thread_id, r);
  for (const r of latest.values()) {
    const thread = safeId(r.thread_id);
    if (!thread || !threads.has(thread)) continue;
    const t = Date.parse(r.completed_at || r.requested_at);
    const model = safeId(parse(r.p)?.modelSelection?.model);
    const who = [providerName(r.provider) || safeId(r.provider), model].filter(Boolean).join(" · ");
    if (r.status === "failed" && now - t < limits.recent)
      items.push({
        id: "t3-failed:" + createHash("sha256").update(String(r.run_id)).digest("hex").slice(0, 16),
        severity: "warn",
        kind: "failed-run",
        title: "Last run failed" + (who ? " (" + who + ")" : ""),
        detail: threads.get(thread) || "Untitled T3 thread",
        source: "T3",
        session: "T3:" + thread,
        t,
      });
    if (r.status === "running" && now - Date.parse(r.requested_at) > limits.longRun)
      items.push({
        id: "t3-long:" + createHash("sha256").update(String(r.run_id)).digest("hex").slice(0, 16),
        severity: "info",
        kind: "long-run",
        title: "Still running after " + Math.round((now - Date.parse(r.requested_at)) / MIN) + " min" + (who ? " (" + who + ")" : ""),
        detail: (threads.get(thread) || "Untitled T3 thread") + " · may be stuck, or just a long task",
        source: "T3",
        session: "T3:" + thread,
        t: Date.parse(r.requested_at),
      });
  }
  return { items, nativeIds };
}

// ---------- Claude Code session files ----------
const tailCache = new Map();
function tail(path, size, mtimeMs, bytes = 512 * 1024) {
  const hit = tailCache.get(path);
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit.rows;
  const fd = fs.openSync(path, "r");
  try {
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString("utf8").split("\n");
    if (size > len) lines.shift(); // partial first line
    const rows = lines.map(parse).filter(Boolean);
    tailCache.set(path, { mtimeMs, size, rows });
    return rows;
  } finally {
    fs.closeSync(fd);
  }
}

export function claudeFileAttention(rows, { key, label, now = Date.now(), skip = new Set() }) {
  const asks = new Map(),
    answered = new Set(),
    started = new Map(),
    finished = new Set();
  for (const r of rows) {
    const t = Date.parse(r.timestamp);
    if (!Number.isFinite(t)) continue; // duplicate records without timestamps
    const content = Array.isArray(r.message?.content) ? r.message.content : [];
    for (const b of content) {
      if (b.type === "tool_use" && (b.name === "AskUserQuestion" || b.name === "ExitPlanMode") && safeId(b.id))
        asks.set(b.id, { t, name: b.name, input: b.input || {} });
      if (b.type === "tool_result" && b.tool_use_id) {
        answered.add(b.tool_use_id);
        const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content || "");
        const bg = text.match(/running in background with ID: (\w+)/)?.[1];
        if (bg && !started.has(bg)) started.set(bg, t);
      }
    }
    const text = typeof r.message?.content === "string" ? r.message.content : content.length ? JSON.stringify(content) : "";
    for (const m of text.matchAll(/<task-id>(\w+)<\/task-id>/g)) finished.add(m[1]);
  }
  const items = [];
  for (const [id, a] of asks) {
    if (answered.has(id) || skip.has(id)) continue;
    const q = a.input.questions?.[0];
    items.push({
      id: "claude-ask:" + id,
      severity: "action",
      kind: a.name === "ExitPlanMode" ? "approval" : "question",
      title: a.name === "ExitPlanMode" ? "Plan waiting for your approval" : "Waiting for your answer",
      detail: [short(q?.question) || null, label].filter(Boolean).join(" · "),
      source: "Claude Code",
      session: key,
      t: a.t,
    });
  }
  for (const [bg, t] of started)
    if (!finished.has(bg) && now - t > limits.background)
      items.push({
        id: "claude-bg:" + key + ":" + bg,
        severity: "info",
        kind: "background",
        title: "Background command has no result after " + Math.round((now - t) / MIN) + " min",
        detail: (label || "Claude Code session") + " · it may still be running, or the session ended first",
        source: "Claude Code",
        session: key,
        t,
      });
  return items;
}

function claudeAttention(home, now, skip) {
  const root = join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects");
  const items = [],
    refs = new Map();
  if (!fs.existsSync(root)) return { items, refs };
  for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    for (const f of fs.readdirSync(join(root, dir.name), { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
      const path = join(root, dir.name, f.name);
      const ref = safeId(basename(f.name, ".jsonl"));
      const key = claudeKey(path);
      if (ref) refs.set(ref, key);
      const st = fs.statSync(path);
      if (now - st.mtimeMs > limits.liveFile) continue;
      let label = null;
      try {
        label = claudeTitle(path, st.size, st.mtimeMs);
      } catch {}
      items.push(...claudeFileAttention(tail(path, st.size, st.mtimeMs), { key, label, now, skip }));
    }
  }
  return { items, refs };
}

// ---------- advisor dispatch log ----------
export function dispatchAttention(rows, { now = Date.now(), sessionFor = () => null } = {}) {
  const items = [];
  const recent = rows.filter((r) => now - r.t < limits.recent);
  // Sign-in and quota problems stay until that provider succeeds again.
  const lastOk = new Map();
  for (const r of rows) if (r.outcome === "success") lastOk.set(r.provider, Math.max(lastOk.get(r.provider) || 0, r.t));
  for (const kind of ["auth", "quota"]) {
    const latest = new Map();
    for (const r of recent) if (r.outcome === kind) latest.set(r.provider, r);
    for (const [provider, r] of latest) {
      if ((lastOk.get(provider) || 0) > r.t) continue;
      items.push({
        id: `advisor-${kind}:${provider}:${r.t}`,
        provider,
        severity: kind === "auth" ? "action" : "warn",
        kind: kind === "auth" ? "sign-in" : "quota",
        title:
          kind === "auth"
            ? `${names[provider] || provider} CLI is not signed in`
            : `${names[provider] || provider} hit its usage limit`,
        detail:
          kind === "auth"
            ? (signIn[provider] || "Sign in to that CLI") + ", then the next advisor call will use it again"
            : "Advisor calls skip it until the limit resets" + (r.model ? ` · last model ${r.model}` : ""),
        source: "Advisor log",
        session: sessionFor(r),
        t: r.t,
      });
    }
  }
  // One advisor call = consecutive attempts for the same parent session and role.
  const chains = [];
  for (const r of recent) {
    const k = JSON.stringify(r.parents || {}) + "|" + r.role + "|" + (r.ticket || "");
    const last = chains.findLast((c) => c.k === k);
    if (last && r.t - last.end < limits.chainGap) {
      last.rows.push(r);
      last.end = r.t + (r.ms || 0);
    } else chains.push({ k, rows: [r], end: r.t + (r.ms || 0) });
  }
  for (const c of chains) {
    if (c.rows.some((r) => r.outcome === "success")) continue;
    if (c.rows.every((r) => r.outcome === "auth" || r.outcome === "quota")) continue; // already reported above
    const r0 = c.rows[0];
    items.push({
      id: `advisor-failed:${r0.role}:${r0.t}`,
      severity: "warn",
      kind: "advisor-failed",
      title: `${r0.role} advisor got no answer`,
      detail: "Tried " + c.rows.map((r) => `${names[r.provider] || r.provider} (${r.outcome})`).join(" → "),
      source: "Advisor log",
      session: sessionFor(r0),
      t: c.rows.at(-1).t,
    });
  }
  return items;
}

function dispatchRows(home) {
  const path = dispatchLogPath(home);
  if (!path || !fs.existsSync(path)) return [];
  return scoreRows(fs.readFileSync(path, "utf8"), 20000, { links: true });
}

export function attention(home = homedir(), now = Date.now()) {
  const items = [],
    warnings = [];
  let nativeIds = new Set(),
    refs = new Map();
  const t3Path = join(home, ".t3/userdata/statev2.sqlite");
  if (fs.existsSync(t3Path))
    try {
      const db = new DatabaseSync(t3Path, { readOnly: true });
      try {
        const r = t3Attention(db, now);
        items.push(...r.items);
        nativeIds = r.nativeIds;
      } finally {
        db.close();
      }
    } catch {
      warnings.push("T3 state unreadable");
    }
  try {
    const r = claudeAttention(home, now, nativeIds); // T3 already reports its own Claude questions
    items.push(...r.items);
    refs = r.refs;
  } catch {
    warnings.push("Claude Code sessions unreadable");
  }
  try {
    const sessionFor = (r) =>
      r.parents?.t3 ? "T3:" + r.parents.t3 : r.parents?.claude ? refs.get(r.parents.claude) || null : null;
    items.push(...dispatchAttention(dispatchRows(home), { now, sessionFor }));
  } catch {
    warnings.push("advisor dispatch log unreadable");
  }
  try {
    items.push(...checkIns(home, now)); // results of changes, from cached figures only
  } catch {
    warnings.push("change history unreadable");
  }
  const rank = { action: 0, warn: 1, info: 2 };
  items.sort((a, b) => rank[a.severity] - rank[b.severity] || b.t - a.t);
  return { items: items.slice(0, 100), warnings, checked: now };
}
