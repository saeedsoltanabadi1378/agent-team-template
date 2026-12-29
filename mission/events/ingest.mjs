// Observer ingest: reads sessions MC already parses (sources.mjs) and appends them to the
// event log as ADR-001 events. Re-reading is safe: the store skips duplicates by
// (source_tool, source_ref, type).
//
// Split in three steps so the slow part (reading and mapping logs) can run in a worker
// thread while only the fast part (appending) runs on the server's writer connection:
//   selectDue(catalog)        which sessions to read now          (pure)
//   collectBatches(entries)   read and map them to events          (slow; worker-safe, no DB)
//   applyBatches(db, batches) append them and move the watermark   (writer only)
import { homedir } from "node:os";
import { snapshot } from "../sources.mjs";
import { loadProjects } from "../projects.mjs";
import { appendEvents, getMeta, setMeta } from "../db/events-store.mjs";
import { sessionToEvents } from "./observe.mjs";

export const WATERMARK = "observer.watermark";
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
      const { events = [] } = snap(home, entry.key) || {};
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
