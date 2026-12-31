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
import { listEvents, listSessions, listProjects, latestSeq, ensureProjections, getMeta, sessionWindow } from "../db/events-store.mjs";
import { applyBatches, registry, upgradeObserver, cleanupPhantoms, WATERMARK } from "./ingest.mjs";
import { createIngestWorker, watchSources, debounce } from "./watch.mjs";
import { displayPath } from "./observe.mjs";
import { toStep } from "./views.mjs";

export const platformEnabled = (env = process.env) => env.MISSION_PLATFORM === "1";

const intOr = (v, d, max) => {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : d;
};
const STEP_PAGE = 2000;
const MAX_STEPS = 50000;
const idParam = (v) => (typeof v === "string" && /^[\w.:@/+|-]{1,128}$/.test(v) ? v : undefined);

// `ingest` (sync, for tests) replaces the worker; `watch: false` turns the folder watchers off.
// `stepPage` / `maxSteps` are test hooks for the /api/v1/steps paging; `phantomEveryMs` /
// `phantomTries` pace the phantom-session cleanup after ingest runs.
export function startPlatform({ home = homedir(), log = console.log, file, ingestEveryMs = 60e3, pushEveryMs = 1000, ingest = null, watch = true, debounceMs = 1500, stepPage = STEP_PAGE, maxSteps = MAX_STEPS, phantomEveryMs = 5 * 60e3, phantomTries = 12 } = {}) {
  const db = openDb(file ? { file } : {});
  const info = dbInfo(db) || {};
  // Before the first ingest (writer only): re-read recent history after an observer upgrade,
  // and remove sessions an older observer stored by mistake. It runs before ensureProjections
  // so a cleanup's rebuild (it marks the projections dirty) happens right away.
  let observer = null;
  if (!info.readOnly) {
    try {
      observer = upgradeObserver(db, { home });
      if (observer.reset) log(`Platform: re-reading recent sessions for the updated observer (v${observer.from} to v${observer.to}).`);
      if (observer.removed) log(`Platform: removed ${observer.removed} subagent transcript(s) stored as sessions of their own (${observer.deleted} event(s)).`);
      if (observer.cleanupError) log("Platform: subagent session cleanup failed, will retry: " + observer.cleanupError);
    } catch (e) {
      log("Platform: observer upgrade check failed: " + (e?.message || e));
    }
  }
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
  // Phantom subagent sessions are removed only once their parent has been re-read (see
  // cleanupPhantoms), which happens over the first ingest runs after an upgrade. So while some
  // are pending, sweep again after runs that stored events: at most every phantomEveryMs and
  // phantomTries times per start (parents older than the re-read window never qualify).
  const sweep = { pending: observer ? observer.pending || (observer.cleanupError ? 1 : 0) : 0, tries: 0, last: 0, stored: false };
  const sweepPhantoms = () => {
    if (!sweep.pending || !sweep.stored || sweep.tries >= phantomTries || Date.now() - sweep.last < phantomEveryMs) return;
    sweep.tries++;
    sweep.last = Date.now();
    sweep.stored = false;
    try {
      const r = cleanupPhantoms(db, { home });
      sweep.pending = r.pending;
      if (r.removed) {
        log(`Platform: removed ${r.removed} subagent transcript(s) stored as sessions of their own (${r.deleted} event(s)).`);
        const p = ensureProjections(db);
        if (p.error) log("Platform: session views may be out of date: " + p.error);
      }
    } catch (e) {
      log("Platform: subagent session cleanup failed, will retry: " + (e?.message || e));
    }
  };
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
        if (r.inserted) sweep.stored = true;
      } while (again);
      sweepPhantoms();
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
  // A folder seen before it was registered (a "seen-" id with the same name as a registered
  // project, or its folder name) is folded into that project: counts are added, and the
  // sessions filter covers both ids. The query reads up to 1000 so real counts are never
  // replaced by a zero row; the merged list is sorted (most recent first, none last), then cut.
  // Folding is deliberately strict: exact (case-sensitive) names only, never a name shared by
  // two registered projects, and when the seen folder's ~ path is known it must be the same.
  const folderName = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop();
  function foldProjects() {
    const reg = new Map(registry(home).map((p) => [p.id, p]));
    const byName = new Map(); // name -> registered project, or null when ambiguous
    for (const r of reg.values())
      for (const k of new Set([r.name, folderName(r.path)].filter(Boolean))) byName.set(k, byName.has(k) && byName.get(k)?.id !== r.id ? null : r);
    const foldTarget = (p) => {
      if (!p.id.startsWith("seen-")) return null;
      const r = byName.get(p.name);
      if (!r) return null;
      if (typeof p.path === "string" && p.path.startsWith("~/") && p.path !== displayPath(r.path, home)) return null;
      return r;
    };
    const rows = new Map();
    const aliases = new Map(); // registered id -> Set of ids whose sessions belong to it
    const regRow = (r) => ({ id: r.id, name: r.name, path: displayPath(r.path, home), registered: true, first_seen_at: null, last_activity_at: null, session_count: 0, running_count: 0 });
    for (const p of listProjects(db, { limit: 1000 })) {
      const r = reg.get(p.id) || foldTarget(p);
      if (!r) {
        // A folder with no sessions left is a leftover row (its sessions moved to another id): skip it.
        if (!p.session_count) continue;
        // A project row created before its session.started arrived carries its id as the name.
        rows.set(p.id, { ...p, registered: false, name: p.name && p.name !== p.id ? p.name : "Unnamed folder" });
        continue;
      }
      const row = rows.get(r.id) || regRow(r);
      row.session_count += p.session_count || 0;
      row.running_count += p.running_count || 0;
      row.last_activity_at = Math.max(row.last_activity_at ?? -1, p.last_activity_at ?? -1) >= 0 ? Math.max(row.last_activity_at ?? -1, p.last_activity_at ?? -1) : null;
      row.first_seen_at = [row.first_seen_at, p.first_seen_at].filter((x) => x != null).reduce((a, b) => Math.min(a, b), Infinity);
      if (row.first_seen_at === Infinity) row.first_seen_at = null;
      rows.set(r.id, row);
      if (!aliases.has(r.id)) aliases.set(r.id, new Set([r.id]));
      aliases.get(r.id).add(p.id);
    }
    for (const r of reg.values()) if (!rows.has(r.id)) rows.set(r.id, regRow(r));
    // Each registered row lists the other ids folded into it (Home maps their sessions' names).
    for (const [id, ids] of aliases) rows.get(id).aliases = [...ids].filter((x) => x !== id);
    return { rows: [...rows.values()], aliases };
  }
  function projectList(limit) {
    const { rows } = foldProjects();
    rows.sort((a, b) => (b.last_activity_at ?? -1) - (a.last_activity_at ?? -1));
    return rows.slice(0, limit);
  }
  // The session filter for a project: itself plus any folder folded into it.
  const sessionScope = (project) => {
    if (!project) return {};
    const ids = foldProjects().aliases.get(project);
    return ids && ids.size > 1 ? { projects: [...ids] } : { project };
  };

  // Returns true when it handled the request.
  function handle(req, res, path) {
    if (!path.startsWith("/api/v1/")) return false;
    if (req.method !== "GET") return json(res, 405, { error: "read-only" }), true;
    const q = new URLSearchParams(req.url.split("?")[1] || "");
    try {
      if (path === "/api/v1/projects") return json(res, 200, { projects: projectList(intOr(q.get("limit"), 100, 1000)) }), true;
      if (path === "/api/v1/sessions") return (q.has("project") && !idParam(q.get("project"))
          ? json(res, 200, { sessions: [] }) // a malformed filter matches nothing, never everything
          : json(res, 200, { sessions: listSessions(db, { ...sessionScope(idParam(q.get("project"))), limit: intOr(q.get("limit"), 50, 200) }) })), true;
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
      if (path === "/api/v1/steps") {
        // One session's events as compact steps (events/views.mjs), oldest first, for the Live
        // page and Replay. `tailFrom` is the log position read before paging: follow the stream
        // from there (steps carry ids, so an event seen twice is dropped by the view).
        // A session longer than maxSteps returns its NEWEST maxSteps events (Live needs the
        // recent end), still oldest first, with truncated: true. The handler is synchronous on
        // the writer's thread, so no event is stored between the window lookup and the paging.
        const session = idParam(q.get("session"));
        if (!session) return json(res, 400, { error: "session required" }), true;
        const tailFrom = latestSeq(db);
        const steps = [];
        const win = sessionWindow(db, session, maxSteps);
        const truncated = win.truncated;
        // Start at the window's first event (inclusive: seq - 1 under the (ts, seq) > cursor).
        let cursor = truncated ? { ts: win.start.ts, seq: win.start.seq - 1 } : null;
        let read = 0;
        while (read < maxSteps) {
          const limit = Math.min(stepPage, maxSteps - read); // exact cap: never past maxSteps
          const page = listEvents(db, { session, order: "ts", limit, ...(cursor ? { afterTs: cursor.ts, afterTsSeq: cursor.seq } : {}) });
          read += page.length;
          for (const e of page) {
            const st = toStep(e);
            if (st) steps.push(st);
          }
          if (page.length < limit) break;
          const last = page[page.length - 1];
          cursor = { ts: last.ts, seq: last.seq };
        }
        return json(res, 200, { session, steps, tailFrom, truncated }), true;
      }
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
  return { db, handle, stop, runIngest, push, projections, observer, phantoms: sweep, watching: watchers.count };
}
