// Platform Phase 1 ("watch"): the event log behind the new Live, Sessions and Replay views.
// Off unless MISSION_PLATFORM=1 while it is being built. Read-only routes only:
//   GET /api/v1/projects?limit=               projects seen in the log plus registered ones (names,
//       session and running counts; paths in ~ form), most recent activity first
//   GET /api/v1/sessions?project=&limit=      newest sessions (projection)
//   GET /api/v1/events?session=&after=&limit= events (ADR-001 envelopes with seq); without `after` a
//       session comes in time order, with `after` (a seq cursor) always in seq order
//   GET /api/v1/events/stream?after=          Server-Sent Events: new events as they are stored
import { homedir } from "node:os";
import { openDb, closeDb, dbInfo } from "../db/open.mjs";
import { listEvents, listSessions, listProjects, latestSeq, ensureProjections, getMeta } from "../db/events-store.mjs";
import { applyBatches, registry, WATERMARK } from "./ingest.mjs";
import { createIngestWorker, watchSources, debounce } from "./watch.mjs";
import { displayPath } from "./observe.mjs";

export const platformEnabled = (env = process.env) => env.MISSION_PLATFORM === "1";

const intOr = (v, d, max) => {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : d;
};
const idParam = (v) => (typeof v === "string" && /^[\w.:@/+|-]{1,160}$/.test(v) ? v : undefined);

// `ingest` (sync, for tests) replaces the worker; `watch: false` turns the folder watchers off.
export function startPlatform({ home = homedir(), log = console.log, file, ingestEveryMs = 60e3, pushEveryMs = 1000, ingest = null, watch = true, debounceMs = 1500 } = {}) {
  const db = openDb(file ? { file } : {});
  const info = dbInfo(db) || {};
  // Bring the sessions and projects views in step with the log before serving (writer only).
  const projections = info.readOnly ? { readOnly: true } : ensureProjections(db);
  if (projections.rebuilt) log(`Platform: rebuilt the session views (${projections.reason}).`);
  if (projections.error) log("Platform: session views may be out of date: " + projections.error);
  const clients = new Set();

  // Reading logs happens in a worker; at most one run at a time, and a change seen while a
  // run is going schedules exactly one more.
  const worker = ingest || info.readOnly ? null : createIngestWorker();
  let running = false;
  let again = false;
  let forget = []; // sessions the last run failed to store: the worker re-sends them in full
  const runIngest = async () => {
    if (info.readOnly) return;
    if (running) return void (again = true);
    running = true;
    try {
      do {
        again = false;
        const r = ingest
          ? ingest(db, { home })
          : applyBatches(db, await worker.collect({ home, watermark: Number(getMeta(db, WATERMARK) || 0), projects: registry(home), forget }), { now: Date.now() });
        forget = r.failedKeys || [];
        if (r.inserted) log(`Platform: stored ${r.inserted} new event(s) from ${r.sessions} session(s).`);
      } while (again);
    } catch (e) {
      log("Platform: ingest failed: " + (e?.message || e));
    } finally {
      running = false;
    }
    // A change seen during a failed run is not lost: run once more (only changes set it).
    if (again && !stopped) {
      again = false;
      setTimeout(() => void runIngest(), 1000).unref?.();
    }
  };
  let stopped = false;
  const soon = debounce(() => void runIngest(), debounceMs, { maxWait: 3000 });
  const watchers =
    watch && !info.readOnly
      ? watchSources(home, soon, { onError: (name, e) => log(`Platform: can't watch ${name} logs (${e?.code || e?.message || e}); the minute timer still reads them.`) })
      : { count: 0, close() {} };
  // Each stream keeps its own cursor: a client that is behind (500-row pages, or a full
  // buffer) catches up on later ticks; clients that are up to date get a heartbeat.
  const push = () => {
    if (!clients.size) return;
    try {
      const top = latestSeq(db);
      for (const res of clients) {
        if (res.writableNeedDrain) continue;
        if (res.cursor >= top) {
          res.write(": heartbeat\n\n");
          continue;
        }
        const rows = listEvents(db, { afterSeq: res.cursor, limit: 500, order: "seq" });
        for (const e of rows) res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
        if (rows.length) res.cursor = rows[rows.length - 1].seq;
      }
    } catch (e) {
      log("Platform: stream push failed: " + (e?.message || e));
    }
  };
  setTimeout(() => void runIngest(), 2000).unref?.();
  const ingestTimer = setInterval(() => void runIngest(), ingestEveryMs);
  const pushTimer = setInterval(push, pushEveryMs);
  ingestTimer.unref?.();
  pushTimer.unref?.();

  const json = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };

  // Event-log projects merged with the registry (a small file): registered ones keep their own
  // name and are listed even before their first session; no absolute paths leave the server.
  // The query reads up to 1000 so a registered project's real counts are never replaced by a
  // zero row; the merged list is sorted (most recent activity first, none last) and cut after.
  function projectList(limit) {
    const reg = new Map(registry(home).map((p) => [p.id, p]));
    const rows = listProjects(db, { limit: 1000 }).map((p) => {
      const r = reg.get(p.id);
      // A project row created before its session.started arrived carries its id as the name.
      const name = r?.name || (p.name && p.name !== p.id ? p.name : "Unnamed folder");
      return { ...p, registered: Boolean(r), name, path: r ? displayPath(r.path, home) : p.path };
    });
    const seen = new Set(rows.map((p) => p.id));
    for (const r of reg.values())
      if (!seen.has(r.id)) rows.push({ id: r.id, name: r.name, path: displayPath(r.path, home), registered: true, first_seen_at: null, last_activity_at: null, session_count: 0, running_count: 0 });
    rows.sort((a, b) => (b.last_activity_at ?? -1) - (a.last_activity_at ?? -1));
    return rows.slice(0, limit);
  }

  // Returns true when it handled the request.
  function handle(req, res, path) {
    if (!path.startsWith("/api/v1/")) return false;
    if (req.method !== "GET") return json(res, 405, { error: "read-only" }), true;
    const q = new URLSearchParams(req.url.split("?")[1] || "");
    try {
      if (path === "/api/v1/projects") return json(res, 200, { projects: projectList(intOr(q.get("limit"), 100, 1000)) }), true;
      if (path === "/api/v1/sessions") return json(res, 200, { sessions: listSessions(db, { project: idParam(q.get("project")), limit: intOr(q.get("limit"), 50, 200) }) }), true;
      if (path === "/api/v1/events")
        return (
          json(res, 200, {
            events: listEvents(db, {
              session: idParam(q.get("session")),
              project: idParam(q.get("project")),
              afterSeq: intOr(q.get("after"), 0, Number.MAX_SAFE_INTEGER),
              limit: intOr(q.get("limit"), 500, 2000),
              ...(q.has("after") ? { order: "seq" } : {}),
            }),
            latestSeq: latestSeq(db),
          }),
          true
        );
      if (path === "/api/v1/events/stream") {
        const last = req.headers["last-event-id"];
        const cursor = intOr(last ?? q.get("after"), latestSeq(db), Number.MAX_SAFE_INTEGER);
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
        res.cursor = cursor;
        res.write(": connected\n\n");
        clients.add(res);
        res.on("close", () => clients.delete(res));
        return true;
      }
      return json(res, 404, { error: "not found" }), true;
    } catch (e) {
      return json(res, 500, { error: "event log unavailable" }), true;
    }
  }

  function stop() {
    stopped = true;
    clearInterval(ingestTimer);
    clearInterval(pushTimer);
    soon.cancel();
    watchers.close();
    worker?.terminate();
    for (const res of clients) res.end();
    clients.clear();
    closeDb(db);
  }
  return { db, handle, stop, runIngest, push, projections, watching: watchers.count };
}
