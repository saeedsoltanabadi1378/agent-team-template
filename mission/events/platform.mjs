// Platform Phase 1 ("watch"): the event log behind the new Live, Sessions and Replay views.
// Off unless MISSION_PLATFORM=1 while it is being built. Read-only routes only:
//   GET /api/v1/sessions?project=&limit=      newest sessions (projection)
//   GET /api/v1/events?session=&after=&limit= events (ADR-001 envelopes with seq); without `after` a
//       session comes in time order, with `after` (a seq cursor) always in seq order
//   GET /api/v1/events/stream?after=          Server-Sent Events: new events as they are stored
import { homedir } from "node:os";
import { openDb, closeDb, dbInfo } from "../db/open.mjs";
import { listEvents, listSessions, latestSeq, ensureProjections } from "../db/events-store.mjs";
import { ingestObserved } from "./ingest.mjs";

export const platformEnabled = (env = process.env) => env.MISSION_PLATFORM === "1";

const intOr = (v, d, max) => {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : d;
};
const idParam = (v) => (typeof v === "string" && /^[\w.:@/+|-]{1,160}$/.test(v) ? v : undefined);

export function startPlatform({ home = homedir(), log = console.log, file, ingestEveryMs = 60e3, pushEveryMs = 1000, ingest = ingestObserved } = {}) {
  const db = openDb(file ? { file } : {});
  const info = dbInfo(db) || {};
  // Bring the sessions and projects views in step with the log before serving (writer only).
  const projections = info.readOnly ? { readOnly: true } : ensureProjections(db);
  if (projections.rebuilt) log(`Platform: rebuilt the session views (${projections.reason}).`);
  if (projections.error) log("Platform: session views may be out of date: " + projections.error);
  const clients = new Set();

  const runIngest = () => {
    if (info.readOnly) return;
    try {
      const r = ingest(db, { home });
      if (r.inserted) log(`Platform: stored ${r.inserted} new event(s) from ${r.sessions} session(s).`);
    } catch (e) {
      log("Platform: ingest failed: " + (e?.message || e));
    }
  };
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
  setTimeout(runIngest, 2000).unref?.();
  const ingestTimer = setInterval(runIngest, ingestEveryMs);
  const pushTimer = setInterval(push, pushEveryMs);
  ingestTimer.unref?.();
  pushTimer.unref?.();

  const json = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };

  // Returns true when it handled the request.
  function handle(req, res, path) {
    if (!path.startsWith("/api/v1/")) return false;
    if (req.method !== "GET") return json(res, 405, { error: "read-only" }), true;
    const q = new URLSearchParams(req.url.split("?")[1] || "");
    try {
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
    clearInterval(ingestTimer);
    clearInterval(pushTimer);
    for (const res of clients) res.end();
    clients.clear();
    closeDb(db);
  }
  return { db, handle, stop, runIngest, push, projections };
}
