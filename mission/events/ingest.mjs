// Observer ingest: reads sessions MC already parses (sources.mjs) and appends them to the
// event log as ADR-001 events. Re-reading is safe: the store skips duplicates by
// (source_tool, source_ref, type).
//
// Split in three steps so the slow part (reading and mapping logs) can run in a worker
// thread while only the fast part (appending) runs on the server's writer connection:
//   selectDue(catalog)        which sessions to read now          (pure)
//   collectBatches(entries)   read and map them to events          (slow; worker-safe, no DB)
//   applyBatches(db, batches) append them and move the watermark   (writer only)
import fs from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { snapshot, providers, catalogKey, SUBAGENT_PATH_RE } from "../sources.mjs";

const CLAUDE = providers[0];
import { loadProjects } from "../projects.mjs";
import { appendEvents, getMeta, setMeta } from "../db/events-store.mjs";
import { sessionToEvents } from "./observe.mjs";
import { claudeSubagentEvents } from "./claude-subagents.mjs";
import { forgetSessions } from "../db/retention.mjs";

export const WATERMARK = "observer.watermark";
// Bump when the observer starts producing events it did not before (2: Claude Code subagent
// transcripts, agent.spawned / agent.ended). Sessions already read sit below the watermark and
// would never be read again, so an upgrade resets the watermark to 0 once (re-reads dedupe).
export const OBSERVER_VERSION = 2;
export const OBSERVER_VERSION_KEY = "observer.version";

// Claude Code subagent transcripts (<project>/<session>/subagents/agent-<id>.jsonl) used to be
// listed as sessions of their own. Their session ids were "obs-" + catalogKey(path) (the same
// walk as sources.mjs: same root, join and depth limit), so recomputing the key over the files
// on disk names exactly those "phantom" sessions. Each comes with its parent log's key (the
// parent is <project>/<session>.jsonl) and the subagent id the reader tags its events with.
// Read-only file walk; files that are gone match nothing.
export function subagentPhantoms(home = homedir()) {
  const root = join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects");
  const out = new Map();
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let list;
    try {
      list = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path, depth + 1);
      else if (e.isFile() && SUBAGENT_PATH_RE.test(path)) {
        const id = "obs-" + catalogKey(path);
        const parentLog = join(dirname(dirname(dirname(path))), basename(dirname(dirname(path))) + ".jsonl");
        out.set(id, { id, parentKey: catalogKey(parentLog), agentId: "agent-" + SUBAGENT_PATH_RE.exec(path)[1] });
      }
    }
  };
  walk(root, 0);
  return [...out.values()];
}

// Removes the phantom sessions whose history is already stored again inside their parent
// session (the parent was re-read by the new observer: an event with a ref the reader gives
// that subagent, `<parentKey>|<agentId>|...` or `<parentKey>|spawn|<agentId>`, under the same
// source tool). Phantoms whose parent was not re-read (e.g. parent logs older than the re-read
// window) are left in place and counted as `pending`, so no history is ever lost.
// Deletion goes through db/retention.mjs (one transaction, a retention.applied record, and
// projection_dirty = 1: call ensureProjections() after a removal).
// Returns { removed, deleted, pending }.
export function cleanupPhantoms(db, { home = homedir(), now = Date.now(), phantoms = subagentPhantoms(home) } = {}) {
  const toolOf = db.prepare("SELECT source_tool FROM events WHERE session_id = ? LIMIT 1");
  const rowOnly = db.prepare("SELECT 1 FROM sessions WHERE id = ?");
  // Prefix range on ux_events_source (source_tool, source_ref, type): '}' sorts right after '|'.
  const replaced = db.prepare("SELECT 1 FROM events WHERE source_tool = ? AND (source_ref = ? OR (source_ref >= ? AND source_ref < ?)) LIMIT 1");
  const ready = [];
  let pending = 0;
  for (const p of phantoms) {
    const tool = toolOf.get(p.id)?.source_tool;
    if (!tool) {
      if (rowOnly.get(p.id)) ready.push(p.id); // a session row with no events left: nothing to lose
      continue;
    }
    const prefix = `${p.parentKey}|${p.agentId}|`;
    if (replaced.get(tool, `${p.parentKey}|spawn|${p.agentId}`, prefix, prefix.slice(0, -1) + "}")) ready.push(p.id);
    else pending++;
  }
  const r = forgetSessions(db, ready, { kind: "sessions", reason: "observer.subagent_phantoms", now });
  return { removed: r.sessions, deleted: r.deleted, pending };
}

const storedVersion = (db) => {
  const raw = getMeta(db, OBSERVER_VERSION_KEY);
  return typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : 0; // non-numeric = missing
};

// Runs once per start on the writer, before the first ingest and before ensureProjections.
// 1. version (its own BEGIN IMMEDIATE transaction): when the stored observer.version is lower,
//    missing or not a number, reset the watermark to 0 so recent history is read again
//    (re-reads dedupe), and record the version. A newer stored version is left alone. The reset
//    only re-reads what selectDue still covers (sessions changed in the last `days`, 7 by default).
// 2. cleanup (when `home` is given; every start, whatever the version): cleanupPhantoms in a
//    separate transaction. If it fails, step 1 still stands; the error is returned in
//    `cleanupError` and the cleanup simply runs again next start (or after the next ingest).
// Returns { from, to, reset, removed, deleted, pending, cleanupError }.
export function upgradeObserver(db, { version = OBSERVER_VERSION, home = null, now = Date.now() } = {}) {
  let from;
  let reset = false;
  db.exec("BEGIN IMMEDIATE");
  try {
    from = storedVersion(db);
    if (from < version) {
      if (Number(getMeta(db, WATERMARK) || 0) > 0) {
        setMeta(db, WATERMARK, 0);
        reset = true;
      }
      setMeta(db, OBSERVER_VERSION_KEY, version);
    }
    db.exec("COMMIT");
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw e;
  }
  const out = { from, to: Math.max(from, version), reset, removed: 0, deleted: 0, pending: 0, cleanupError: null };
  if (!home) return out;
  try {
    Object.assign(out, cleanupPhantoms(db, { home, now }));
  } catch (e) {
    out.cleanupError = String(e?.message || e).slice(0, 500);
  }
  return out;
}
// A failing backlog session is retried for at least RETRY_MS and MAX_TRIES attempts before it
// stops holding the watermark (watcher-driven runs can come every few seconds).
const MAX_TRIES = 3;
const RETRY_MS = 3 * 60e3;
const tries = new Map(); // session key -> { n, first } failed attempts in this process

export function registry(home) {
  try {
    return loadProjects(home).map((p) => ({ id: p.id, name: p.name, path: p.path }));
  } catch {
    return [];
  }
}

// Which sessions to read now, at most `limit`:
// 1. active ones (changed in the last `activeMs`), newest first: these make Live feel live, and
//    are read every run (a T3 thread's time only moves when a new turn starts, so a turn still
//    running last time would otherwise be missed; re-reads dedupe);
// 2. then the backlog: sessions changed since the watermark, oldest first, within `days`.
// Only backlog sessions move the watermark (see applyBatches).
// Known limit: snapshot() keeps the newest 1200 events of a session, so a very long session
// seen for the first time is stored from that window only.
export function selectDue(catalog = [], { watermark = 0, now = Date.now(), days = 7, activeMs = 2 * 36e5, limit = 20 } = {}) {
  const ok = catalog.filter((c) => c && c.key && Number.isFinite(c.t));
  const activeFrom = now - activeMs;
  const active = ok.filter((c) => c.t > activeFrom).sort((a, b) => b.t - a.t);
  const backlog = ok.filter((c) => c.t <= activeFrom && c.t > Math.max(watermark, now - days * 864e5)).sort((a, b) => a.t - b.t);
  const pick = ({ key, name, ref, title, cwd, t, provider }, isActive) => ({ key, name, ref, title, cwd, t, provider, active: isActive });
  // Keep a quarter of the slots for history so a busy team (20+ active sessions) can't starve
  // it, while live sessions always get the rest.
  const reserve = Math.min(backlog.length, Math.floor(limit / 4));
  const live = active.slice(0, Math.max(0, limit - reserve));
  const old = backlog.slice(0, limit - live.length).map((c) => pick(c, false));
  // If the cut falls between sessions with the same time, the watermark must stay below that
  // time or the unread ones would be skipped (they are not newer than the watermark).
  const next = backlog[old.length];
  if (old.length && next && next.t === old[old.length - 1].t) old[old.length - 1].tieCut = true;
  return [...live.map((c) => pick(c, true)), ...old];
}

// Reads each session and maps it. Never throws: a failure is returned as { key, t, error }.
// `memo` (a Map kept by the long-lived worker) skips sessions whose events haven't changed
// since the last read: they come back as { unchanged: true } with no events to copy or dedupe.
export function collectBatches(home, entries, { snap = snapshot, projects = [], memo = null } = {}) {
  return entries.map((entry) => {
    const head = { key: entry.key, t: entry.t, active: !!entry.active, ...(entry.tieCut ? { tieCut: true } : {}) };
    try {
      const shot = snap(home, entry.key) || {};
      let events = shot.events || [];
      // Claude Code subagents live in their own transcripts next to the parent log.
      if (shot.logPath && entry.name === CLAUDE) {
        const subs = claudeSubagentEvents(shot.logPath, events.find((e) => e?.agentId)?.sessionId || entry.ref || null);
        if (subs.length) events = events.concat(subs);
      }
      const stamp = `${events.length}|${events.reduce((m, e) => Math.max(m, e?.timestamp || 0), 0)}`;
      if (memo && memo.get(entry.key) === stamp) return { ...head, unchanged: true, events: [] };
      const mapped = sessionToEvents(entry, events, { projects, home });
      memo?.set(entry.key, stamp);
      return { ...head, events: mapped };
    } catch (e) {
      return { ...head, error: String(e?.message || e) };
    }
  });
}

// Appends the batches in order. Backlog sessions move the watermark; a failed one holds it
// below itself until it is stored or has failed MAX_TRIES times. Active sessions never move
// it (they are read again every run anyway).
export function applyBatches(db, batches = [], { now = Date.now() } = {}) {
  const watermark = Number(getMeta(db, WATERMARK) || 0);
  const totals = { sessions: 0, inserted: 0, duplicates: 0, rejected: 0, failed: 0, failedKeys: [] };
  let last = watermark;
  let blocked = false;
  for (const b of batches) {
    let ok = !b.error;
    if (ok)
      try {
        const r = appendEvents(db, b.events || []);
        totals.sessions++;
        totals.inserted += r.inserted || 0;
        totals.duplicates += r.duplicates || 0;
        totals.rejected += r.rejected || 0;
      } catch {
        ok = false;
      }
    const mark = b.tieCut ? b.t - 1 : b.t;
    if (ok) {
      tries.delete(b.key);
      if (!blocked && !b.active) last = Math.max(last, mark);
      continue;
    }
    totals.failed++;
    totals.failedKeys.push(b.key);
    if (b.active) continue;
    const prev = tries.get(b.key) || { n: 0, first: now };
    const cur = { n: prev.n + 1, first: prev.first };
    if (cur.n < MAX_TRIES || now - cur.first < RETRY_MS) {
      tries.set(b.key, cur);
      blocked = true;
    } else {
      tries.delete(b.key); // given up: a later failure starts a fresh budget
      if (!blocked) last = Math.max(last, mark);
    }
  }
  if (last > watermark) setMeta(db, WATERMARK, last);
  return totals;
}

// The three steps in one synchronous call (tests, and the fallback when workers are unavailable).
export function ingestObserved(db, { home = homedir(), limit = 20, days = 7, activeMs = 2 * 36e5, now = Date.now(), snap = snapshot, projects } = {}) {
  const watermark = Number(getMeta(db, WATERMARK) || 0);
  const { catalog = [] } = snap(home, "") || {};
  const due = selectDue(catalog, { watermark, now, days, activeMs, limit });
  return applyBatches(db, collectBatches(home, due, { snap, projects: projects ?? registry(home) }), { now });
}
