// Server side of token usage: scans Claude Code and Codex session logs
// incrementally (only token counts and model names are kept), and prices them.
import fs from "node:fs";
import { join, dirname, basename } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { PRICES, PRICE_SOURCE, usageFromRow, summarize, fromT3, emptyUsage, add, normalizeModel } from "./usage.mjs";

const DAY = 864e5;
const MARKERS = ['"usage"', '"token_count"', '"turn_context"', '"session_meta"'];
const hash = (p) => createHash("sha256").update(p).digest("hex").slice(0, 20);
const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

// ---- prices: built-in list plus ~/.config/agent-team/prices.json overrides ----
let priceCache = { key: "", prices: PRICES, custom: 0 };
export function prices(home = homedir()) {
  const path = join(home, ".config/agent-team/prices.json");
  let key = "none";
  try {
    const st = fs.statSync(path);
    key = st.mtimeMs + ":" + st.size;
  } catch {}
  if (priceCache.key === key) return priceCache;
  let custom = {};
  if (key !== "none")
    try {
      const raw = JSON.parse(fs.readFileSync(path, "utf8"));
      for (const [m, p] of Object.entries(raw || {}))
        if (/^[\w.:/@-]{1,80}$/.test(m) && p && Number.isFinite(p.input) && Number.isFinite(p.output))
          custom[m.toLowerCase()] = {
            input: p.input,
            output: p.output,
            ...(Number.isFinite(p.cacheRead) ? { cacheRead: p.cacheRead } : {}),
            ...(Number.isFinite(p.cacheWrite) ? { cacheWrite: p.cacheWrite } : {}),
            ...(Number.isFinite(p.cacheWrite1h) ? { cacheWrite1h: p.cacheWrite1h } : {}),
            custom: true,
          };
    } catch {}
  priceCache = { key, prices: { ...PRICES, ...custom }, custom: Object.keys(custom).length };
  return priceCache;
}

// ---- usage-limit signals ----
// Codex token_count events carry rate_limits (used_percent per window, reset time).
// Claude Code writes a synthetic assistant message "You've hit your <kind> limit · resets …".
const HOUR = 36e5;
const window = (w) =>
  w && Number.isFinite(w.used_percent)
    ? { used: w.used_percent, minutes: Number.isFinite(w.window_minutes) ? w.window_minutes : null, resetsAt: Number.isFinite(w.resets_at) ? w.resets_at * 1000 : null }
    : null;
export function limitSignal(f, line) {
  const r = parse(line);
  if (!r) return;
  const t = Date.parse(r.timestamp);
  if (!Number.isFinite(t)) return;
  const rl = r.payload?.rate_limits || r.payload?.info?.rate_limits;
  if (rl && typeof rl === "object") {
    const sample = { t, id: typeof rl.limit_id === "string" ? rl.limit_id : "codex", primary: window(rl.primary), secondary: window(rl.secondary) };
    if (sample.primary || sample.secondary) {
      f.rateLimits.push(sample);
      if (f.rateLimits.length > 400) f.rateLimits.splice(0, f.rateLimits.length - 400);
    }
    return;
  }
  if (r.type === "assistant" && r.message?.model === "<synthetic>" && Array.isArray(r.message.content)) {
    for (const b of r.message.content) {
      const m = typeof b?.text === "string" ? /^You['’]ve hit your ([\w -]{1,30}?) limit\b(?:\s*·\s*resets\s+(.{1,60}))?/.exec(b.text) : null;
      if (m) {
        f.limitHits.push({ t, kind: m[1].trim().toLowerCase(), resets: m[2] ? m[2].trim() : null });
        if (f.limitHits.length > 200) f.limitHits.shift();
        return;
      }
    }
  }
}

// ---- incremental per-file scan ----
const files = new Map(); // path -> { size, offset, state, buckets: Map("day|model|side" -> usage) }
const seen = new Set(); // Claude message ids already counted (resumed sessions copy history)

export function scanFile(path, host) {
  let st;
  try {
    st = fs.statSync(path);
  } catch {
    return files.get(path) || null;
  }
  let f = files.get(path);
  if (f && f.size === st.size) return f;
  if (!f || st.size < f.size)
    f = { size: 0, offset: 0, state: {}, buckets: new Map(), hours: new Map(), limitHits: [], rateLimits: [], host, sub: /[\\/]subagents[\\/]/.test(path) };
  const fd = fs.openSync(path, "r");
  try {
    const chunk = Buffer.alloc(8 * 1024 * 1024);
    let pos = f.offset,
      carry = "";
    while (pos < st.size) {
      const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, st.size - pos), pos);
      if (!n) break;
      pos += n;
      const text = carry + chunk.toString("utf8", 0, n);
      const end = text.lastIndexOf("\n");
      if (end === -1) {
        carry = text;
        continue;
      }
      carry = text.slice(end + 1);
      for (const line of text.slice(0, end).split("\n")) {
        if (!MARKERS.some((m) => line.includes(m))) continue;
        if (line.includes('"rate_limits"') || line.includes("hit your")) limitSignal(f, line);
        const u = usageFromRow(parse(line), f.state, seen);
        if (!u) continue;
        const day = Number.isFinite(u.t) ? Math.floor(u.t / DAY) : 0;
        const side = f.sub || u.sidechain ? "subagent" : "main";
        const k = day + "|" + (u.model || "") + "|" + side;
        add(f.buckets.get(k) || f.buckets.set(k, { ...emptyUsage(), day, model: u.model, side }).get(k), u);
        if (Number.isFinite(u.t)) {
          const hour = Math.floor(u.t / HOUR);
          const hk = hour + "|" + (u.model || "");
          add(f.hours.get(hk) || f.hours.set(hk, { ...emptyUsage(), hour, model: u.model }).get(hk), u);
        }
      }
    }
    f.offset = pos - Buffer.byteLength(carry);
    f.size = f.offset;
  } finally {
    fs.closeSync(fd);
  }
  files.set(path, f);
  return f;
}

function roots(home) {
  return [
    ["claude", join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects")],
    ["codex", join(process.env.CODEX_HOME || join(home, ".codex"), "sessions")],
  ];
}

let listing = { at: 0, list: [], byKey: new Map() };
export function logFiles(home, since, force = false) {
  return list(home, since, force);
}
function list(home, since, force = false) {
  if (!force && listing.home === home && Date.now() - listing.at < 30000) return listing.list.filter((f) => f.mtime >= since);
  const out = [];
  for (const [host, root] of roots(home)) {
    const walk = (d, depth) => {
      let entries = [];
      try {
        entries = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const p = join(d, e.name);
        if (e.isDirectory() && depth < 6) walk(p, depth + 1);
        else if (e.isFile() && e.name.endsWith(".jsonl"))
          try {
            const st = fs.statSync(p);
            out.push({ path: p, host, mtime: st.mtimeMs, size: st.size });
          } catch {}
      }
    };
    walk(root, 0);
  }
  out.sort((a, b) => a.mtime - b.mtime);
  listing = { at: Date.now(), home, list: out, byKey: new Map(out.map((f) => [hash(f.path), f])) };
  return out.filter((f) => f.mtime >= since);
}

// ---- team-wide totals (async: yields between files so the server stays responsive) ----
let scan = { running: null, done: 0, total: 0, finished: 0 };
async function scanAll(home, since) {
  const todo = list(home, since, true).filter((f) => f.mtime >= since && f.size < 1024 * 1024 * 1024);
  scan.total = todo.length;
  scan.done = 0;
  for (const f of todo) {
    try {
      scanFile(f.path, f.host);
    } catch {}
    scan.done++;
    await new Promise((r) => setImmediate(r));
  }
  scan.finished = Date.now();
}

export function teamUsage(home = homedir(), { days = 90, now = Date.now() } = {}) {
  const since = now - days * DAY;
  if (!scan.running && Date.now() - scan.finished > 60000)
    scan.running = scanAll(home, since).finally(() => (scan.running = null));
  const { prices: table, custom } = prices(home);
  const rows = [];
  for (const [path, f] of files) {
    const meta = listing.byKey.get(hash(path));
    if (meta && meta.mtime < since) continue;
    for (const b of f.buckets.values()) if (b.day * DAY >= since - DAY) rows.push({ ...b, host: f.host });
  }
  const weeks = [];
  for (let w = Math.ceil(days / 7) - 1; w >= 0; w--) {
    const from = now - (w + 1) * 7 * DAY,
      to = now - w * 7 * DAY;
    const inWeek = rows.filter((r) => r.day * DAY >= from - DAY && r.day * DAY < to);
    weeks.push({ from, to, ...summarize(inWeek, { prices: table }).total });
  }
  const first = weeks.findIndex((w) => w.tokens > 0);
  weeks.splice(0, Math.min(first < 0 ? weeks.length - 4 : first, weeks.length - 4));
  return {
    days,
    scanning: !!scan.running || !scan.finished,
    progress: scan.total ? { done: scan.done, total: scan.total } : null,
    priceSource: PRICE_SOURCE,
    customPrices: custom,
    ...summarize(rows, { prices: table, by: (r) => normalizeModel(r.model) || "unknown" }),
    hosts: summarize(rows, { prices: table, by: (r) => r.host }).groups,
    sides: summarize(rows, { prices: table, by: (r) => r.side }).groups,
    weeks,
  };
}

// ---- one session ----
const names = { claude: "Claude Code", codex: "Codex" };
export function logSessionUsage(key, home = homedir()) {
  let meta = listing.byKey.get(key);
  if (!meta) {
    list(home, 0, true);
    meta = listing.byKey.get(key);
  }
  if (!meta) return null;
  const parts = [{ path: meta.path, agent: "Coordinator", kind: "coordinator" }];
  if (meta.host === "claude") {
    const dir = join(dirname(meta.path), basename(meta.path, ".jsonl"), "subagents");
    try {
      for (const e of fs.readdirSync(dir))
        if (e.endsWith(".jsonl"))
          parts.push({
            path: join(dir, e),
            agent: "Subagent " + e.replace(/^agent-|\.jsonl$/g, "").slice(0, 8),
            kind: "subagent",
          });
    } catch {}
  }
  const rows = [];
  for (const p of parts) {
    const f = scanFile(p.path, meta.host);
    if (!f) continue;
    for (const b of f.buckets.values())
      rows.push({
        ...b,
        agent: b.side === "subagent" && p.kind === "coordinator" ? "Subagents (in-session)" : p.agent,
      });
  }
  return shapeSession(rows, "log", names[meta.host] + " session log", home);
}

// T3: per-turn usage recorded by T3 (main agent of each thread in the family).
export function t3SessionUsage(turns, threads = [], home = homedir()) {
  if (!turns?.length) return null;
  const label = new Map(threads.map((t) => [t.id, t.depth === 0 ? "Coordinator" : t.name || "Subagent"]));
  const rows = fromT3(turns).map((r) => ({
    ...r,
    agent: label.get(r.thread) || (threads.length ? "Subagent" : "Coordinator"),
  }));
  // Claude in-session subagents: tokens without a model or cache split.
  for (const t of turns)
    if (t.otherInput || t.otherOutput)
      rows.push({
        t: t.t,
        model: null,
        agent: (label.get(t.threadId) || "Coordinator") + " · in-session subagents",
        input: t.otherInput || 0,
        output: t.otherOutput || 0,
        cacheRead: 0,
        cacheWrite: 0,
        cacheWrite1h: 0,
      });
  const partial = turns.filter((t) => t.status === "partial").length;
  return { ...shapeSession(rows, "t3", "T3 turn records", home), partial };
}

function shapeSession(rows, source, label, home) {
  const { prices: table } = prices(home);
  const s = summarize(rows, { prices: table });
  return {
    source,
    label,
    priceSource: PRICE_SOURCE,
    total: s.total,
    models: s.groups,
    agents: summarize(rows, { prices: table, by: (r) => r.agent || "Coordinator" }).groups,
  };
}
