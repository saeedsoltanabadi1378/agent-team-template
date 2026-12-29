// Observer ingest: reads sessions MC already parses (sources.mjs) and appends them to the
// event log as ADR-001 events. Re-reading is safe: the store skips duplicates by
// (source_tool, source_ref, type).
import { homedir } from "node:os";
import { snapshot } from "../sources.mjs";
import { loadProjects } from "../projects.mjs";
import { appendEvents, getMeta, setMeta } from "../db/events-store.mjs";
import { sessionToEvents } from "./observe.mjs";

const WATERMARK = "observer.watermark";
const MAX_TRIES = 3;
const tries = new Map(); // session key -> failed attempts in this process

function registry(home) {
  try {
    return loadProjects(home).map((p) => ({ id: p.id, name: p.name, path: p.path }));
  } catch {
    return [];
  }
}

// Ingest sessions changed since the last run, oldest first, at most `limit` per call, only
// within the last `days` (older history is left alone). Sessions active in the last
// `activeMs` are read again every run: a T3 thread's time only moves when a new turn starts,
// so a turn that was still running last time would otherwise be missed (re-reads dedupe).
// Known limit: snapshot() keeps the newest 1200 events of a session, so a very long session
// seen for the first time is stored from that window only.
export function ingestObserved(db, { home = homedir(), limit = 20, days = 7, activeMs = 2 * 36e5, now = Date.now(), snap = snapshot, projects } = {}) {
  const watermark = Number(getMeta(db, WATERMARK) || 0);
  const floor = Math.max(Math.min(watermark, now - activeMs), now - days * 864e5);
  const { catalog = [] } = snap(home, "") || {};
  const due = catalog
    .filter((c) => c && c.key && Number.isFinite(c.t) && c.t > floor)
    .sort((a, b) => a.t - b.t)
    .slice(0, limit);
  const list = projects ?? registry(home);
  const totals = { sessions: 0, inserted: 0, duplicates: 0, rejected: 0, failed: 0 };
  let last = watermark;
  let blocked = false; // a failed session holds the watermark below it until it succeeds or gives up
  for (const entry of due) {
    try {
      const { events = [] } = snap(home, entry.key) || {};
      const r = appendEvents(db, sessionToEvents(entry, events, { projects: list, home }));
      totals.sessions++;
      totals.inserted += r.inserted || 0;
      totals.duplicates += r.duplicates || 0;
      totals.rejected += r.rejected || 0;
      tries.delete(entry.key);
      if (!blocked) last = Math.max(last, entry.t);
    } catch {
      totals.failed++;
      const n = (tries.get(entry.key) || 0) + 1;
      tries.set(entry.key, n);
      // Retried on the next runs; after MAX_TRIES it no longer holds the others back.
      if (n < MAX_TRIES) blocked = true;
      else if (!blocked) last = Math.max(last, entry.t);
    }
  }
  if (last > watermark) setMeta(db, WATERMARK, last);
  return totals;
}
