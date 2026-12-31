// Event log API on the SQLite store (docs/platform/storage-schema.md). The events table is the
// source of truth; projections are updated in the same transaction by projectEvent(), the
// same function a rebuild replays. This slice projects `projects` and `sessions` only.
import { validateEvent } from "../events/envelope.mjs";
import { dbInfo } from "./open.mjs";

// Bump when projection semantics change: a mismatch at start-up means a full rebuild.
export const PROJECTOR_VERSION = 1;
// Scope for MC's own maintenance records (e.g. retention.applied): stored in the log like any
// event, never projected, so they add no project or session to the views. (No such events
// existed before this rule, so PROJECTOR_VERSION is unchanged.)
export const SYSTEM_PROJECT = "mc-system";
export const SYSTEM_SESSION = "mc-system";
const STARTED_IN = new Set(["mc", "claude-code", "t3", "other"]);

const stmtCache = new WeakMap();
function stmts(db) {
  let s = stmtCache.get(db);
  if (s) return s;
  const p = (sql) => db.prepare(sql);
  s = {
    insert: p(`INSERT INTO events (id, v, ts, recorded_at, project_id, task_id, session_id, run_id, agent_type, agent_instance,
                                   source_kind, source_tool, source_ref, type, data)
               VALUES (:id, :v, :ts, :recorded_at, :project_id, :task_id, :session_id, :run_id, :agent_type, :agent_instance,
                       :source_kind, :source_tool, :source_ref, :type, :data)
               ON CONFLICT DO NOTHING`),
    project: p(`INSERT INTO projects (id, name, path, registered, first_seen_at, last_activity_at)
                VALUES (:id, :name, :path, 0, :ts, :ts)
                ON CONFLICT(id) DO UPDATE SET
                  name = CASE WHEN registered = 0 AND :rename IS NOT NULL THEN :rename ELSE name END,
                  path = CASE WHEN registered = 0 AND :repath IS NOT NULL THEN :repath ELSE path END,
                  first_seen_at = min(first_seen_at, excluded.first_seen_at),
                  last_activity_at = max(coalesce(last_activity_at, excluded.last_activity_at), excluded.last_activity_at)`),
    // Any event: create a placeholder session if session.started has not been seen yet.
    touch: p(`INSERT INTO sessions (id, project_id, started_in, connected, source_tool, started_at, last_event_at, event_count)
              VALUES (:id, :project_id, :started_in, 0, :source_tool, :ts, :ts, 1)
              ON CONFLICT(id) DO UPDATE SET
                last_event_at = max(last_event_at, excluded.last_event_at),
                event_count = event_count + 1`),
    start: p(`INSERT INTO sessions (id, project_id, title, started_in, connected, source_tool, source_ref, started_at, last_event_at, event_count)
              VALUES (:id, :project_id, :title, :started_in, :connected, :source_tool, :source_ref, :ts, :ts, 1)
              ON CONFLICT(id) DO UPDATE SET
                title = coalesce(excluded.title, title),
                started_in = excluded.started_in,
                connected = excluded.connected,
                source_tool = excluded.source_tool,
                source_ref = coalesce(excluded.source_ref, source_ref),
                started_at = excluded.started_at,
                last_event_at = max(last_event_at, excluded.last_event_at),
                event_count = event_count + 1`),
    end: p("UPDATE sessions SET ended_at = :ts, outcome = :outcome WHERE id = :id"),
    getMeta: p("SELECT value FROM meta WHERE key = ?"),
    setMeta: p("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"),
    latest: p("SELECT coalesce(max(seq), 0) AS seq FROM events"),
  };
  stmtCache.set(db, s);
  return s;
}

const str = (x, max = 500) => (typeof x === "string" && x ? x.slice(0, max) : null);
const toMs = (ts) => Math.floor(typeof ts === "number" ? ts : Date.parse(ts));

export const getMeta = (db, key) => stmts(db).getMeta.get(key)?.value ?? null;
export const setMeta = (db, key, value) => void stmts(db).setMeta.run(key, String(value));
export const latestSeq = (db) => Number(stmts(db).latest.get().seq);

// Envelope -> events row.
export function toRow(e, recordedAt = Date.now()) {
  return {
    id: e.id,
    v: e.v,
    ts: toMs(e.ts),
    recorded_at: recordedAt,
    project_id: e.project,
    task_id: e.task ?? null,
    session_id: e.session,
    run_id: e.run ?? null,
    agent_type: e.agent?.type ?? null,
    agent_instance: e.agent ? (e.agent.instance ?? null) : null,
    source_kind: e.source.kind,
    source_tool: e.source.tool,
    source_ref: e.source.ref ?? null,
    type: e.type,
    data: JSON.stringify(e.data ?? {}),
  };
}

// events row -> ADR-001 envelope, plus the local `seq`.
export function toEnvelope(r) {
  return {
    seq: r.seq,
    v: r.v,
    id: r.id,
    ts: new Date(r.ts).toISOString(),
    project: r.project_id,
    task: r.task_id,
    session: r.session_id,
    run: r.run_id,
    agent: r.agent_type ? { type: r.agent_type, instance: r.agent_instance } : null,
    source: { kind: r.source_kind, tool: r.source_tool, ref: r.source_ref },
    type: r.type,
    data: JSON.parse(r.data),
  };
}

const startedIn = (data, tool) => {
  const s = String(data?.startedIn ?? "").toLowerCase();
  if (STARTED_IN.has(s)) return s;
  if (s === "claude" || s === "claude_code" || s === "claudecode") return "claude-code";
  if (tool === "mc") return "mc";
  if (tool === "t3") return "t3";
  if (tool === "claude" || tool === "claude-code") return "claude-code";
  return "other";
};

// The projector: applies one stored event (a toRow() row with its data parsed) to the
// projection tables. Deterministic, so replaying the log in seq order gives the live result.
export function projectEvent(db, row, data = JSON.parse(row.data)) {
  if (row.session_id === SYSTEM_SESSION && row.source_kind === "mc") return; // maintenance records: no project or session row
  const s = stmts(db);
  const start = row.type === "session.started";
  s.project.run({
    id: row.project_id,
    name: (start && str(data.projectName, 200)) || row.project_id,
    path: (start && str(data.cwd, 1000)) || "",
    ts: row.ts,
    rename: start ? str(data.projectName, 200) : null,
    repath: start ? str(data.cwd, 1000) : null,
  });
  const base = { id: row.session_id, project_id: row.project_id, source_tool: row.source_tool, ts: row.ts };
  if (start) {
    s.start.run({ ...base, title: str(data.title), started_in: startedIn(data, row.source_tool), connected: data.connected ? 1 : 0, source_ref: row.source_ref });
  } else {
    s.touch.run({ ...base, started_in: startedIn(null, row.source_tool) });
  }
  if (row.type === "session.ended") s.end.run({ id: row.session_id, ts: row.ts, outcome: str(data.outcome, 200) });
}

const isConstraint = (e) => e?.code === "ERR_SQLITE_ERROR" && ((e.errcode & 0xff) === 19 || (e.errcode & 0xff) === 20);

// Appends events in one BEGIN IMMEDIATE transaction. Invalid events are rejected (not
// stored); duplicates (same id, or same source.tool + source.ref + type) are skipped.
// A projector failure keeps the event, records an `error` event (projection.failed) and
// sets meta.projection_dirty = 1 so the next start-up rebuilds.
// Returns { inserted, duplicates, rejected, error, projectionFailed, lastSeq }.
export function appendEvents(db, events) {
  const list = Array.isArray(events) ? events : [events];
  const out = { inserted: 0, duplicates: 0, rejected: 0, error: null, projectionFailed: 0, lastSeq: null };
  const reject = (i, msg) => {
    out.rejected++;
    out.error ??= `event ${i}: ${msg}`;
  };
  const rows = [];
  list.forEach((e, i) => {
    const errs = validateEvent(e);
    if (errs.length) reject(i, errs[0]);
    else rows.push([i, e]);
  });
  if (!rows.length) return out;

  const s = stmts(db);
  const now = Date.now();
  const nested = db.isTransaction; // inside a caller's transaction: a savepoint instead
  db.exec(nested ? "SAVEPOINT append" : "BEGIN IMMEDIATE");
  try {
    for (const [i, e] of rows) {
      const row = toRow(e, now);
      let r;
      try {
        r = s.insert.run(row);
      } catch (err) {
        if (!isConstraint(err)) throw err;
        reject(i, err.message);
        continue;
      }
      if (r.changes !== 1) {
        out.duplicates++;
        continue;
      }
      out.inserted++;
      out.lastSeq = Number(r.lastInsertRowid);
      db.exec("SAVEPOINT proj");
      try {
        projectEvent(db, row, e.data);
        db.exec("RELEASE proj");
      } catch (err) {
        db.exec("ROLLBACK TO proj; RELEASE proj");
        out.projectionFailed++;
        setMeta(db, "projection_dirty", 1);
        // Logged, not projected: the rebuild that projection_dirty triggers replays it.
        const note = s.insert.run({
          ...row,
          id: `evt_proj_${row.id}`.slice(0, 64),
          v: 0,
          task_id: row.task_id,
          run_id: null,
          agent_type: null,
          agent_instance: null,
          source_kind: "mc",
          source_tool: "mc",
          source_ref: null,
          type: "error",
          data: JSON.stringify({ code: "projection.failed", message: String(err?.message || err).slice(0, 500), eventId: row.id }),
        });
        if (note.changes === 1) out.lastSeq = Number(note.lastInsertRowid);
      }
    }
    if (out.lastSeq != null) setMeta(db, "projection_seq", out.lastSeq);
    if (getMeta(db, "projector_version") == null) setMeta(db, "projector_version", PROJECTOR_VERSION);
    db.exec(nested ? "RELEASE append" : "COMMIT");
  } catch (err) {
    if (db.isTransaction) db.exec(nested ? "ROLLBACK TO append; RELEASE append" : "ROLLBACK");
    throw err;
  }
  return out;
}

const COLS = "seq, id, v, ts, project_id, task_id, session_id, run_id, agent_type, agent_instance, source_kind, source_tool, source_ref, type, data";
const clampLimit = (n, max = 5000) => Math.min(max, Math.max(1, Math.floor(Number(n) || 0) || 1));

// Two orders, chosen by the arguments:
// - Live tail / SSE resume (afterSeq > 0, or no session): WHERE seq > afterSeq ORDER BY seq.
//   seq is gap-free insertion order, so the last returned seq is the next cursor (Q2).
// - Session timeline (session given, afterSeq = 0): ORDER BY ts, seq on ix_events_session,
//   which needs no sort (Q3). Page with afterTs + afterTsSeq (the last row's ts and seq).
// `order: "seq" | "ts"` overrides the choice.
export function listEvents(db, { session, project, afterSeq = 0, afterTs = null, afterTsSeq = 0, limit = 500, order } = {}) {
  const mode = order ?? (session && !afterSeq ? "ts" : "seq");
  const where = [];
  const args = [];
  if (session) where.push("session_id = ?"), args.push(session);
  if (project) where.push("project_id = ?"), args.push(project);
  let sql;
  if (mode === "ts") {
    if (afterTs != null) where.push("(ts, seq) > (?, ?)"), args.push(toMs(afterTs), Number(afterTsSeq) || 0);
    else if (afterSeq) where.push("seq > ?"), args.push(Number(afterSeq));
    sql = `SELECT ${COLS} FROM events ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ts, seq LIMIT ?`;
  } else {
    where.unshift("seq > ?"), args.unshift(Number(afterSeq) || 0);
    sql = `SELECT ${COLS} FROM events WHERE ${where.join(" AND ")} ORDER BY seq LIMIT ?`;
  }
  args.push(clampLimit(limit));
  return db.prepare(sql).all(...args).map(toEnvelope);
}

// Where the newest `n` events of a session start, for "the recent end" of a long session.
// Returns { start: { ts, seq } | null, truncated }: `start` is the n-th newest event in
// (ts, seq) order, and truncated says older events exist. start is null when the session has
// fewer than n events (read it all). Read from `start` inclusive with
// listEvents({ session, order: "ts", afterTs: start.ts, afterTsSeq: start.seq - 1 }).
// Plan: ix_events_session walked backwards as a covering index (session_id, ts, rowid);
// no sort and no table reads, n index entries stepped over.
export function sessionWindow(db, session, n) {
  const k = Math.max(1, Math.floor(Number(n) || 0));
  const rows = db.prepare("SELECT ts, seq FROM events WHERE session_id = ? ORDER BY ts DESC, seq DESC LIMIT 2 OFFSET ?").all(session, k - 1);
  return { start: rows[0] ? { ts: rows[0].ts, seq: rows[0].seq } : null, truncated: rows.length > 1 };
}

// Session rows (snake_case columns as in the DDL), most recent activity first.
// - neither filter: all sessions (ix_sessions_recent, backwards, no sort);
// - `project` (one id) and/or `projects` (array): sessions in the union of those ids.
//   Ids must match the envelope id rule ([\w.:@/+-], 1-128 chars); invalid entries are ignored, duplicates are
//   dropped, and at most MAX_PROJECT_FILTER ids are used. A non-empty `projects` array with no
//   valid id (and no valid `project`) returns [] (never "all sessions").
//   One id: ix_sessions_project seek, no sort. Several: one ix_sessions_project seek per id,
//   then a temp B-tree for the ORDER BY over those projects' sessions (top-N kept by LIMIT).
// Ids are always bound parameters; only the number of `?` placeholders varies.
export const MAX_PROJECT_FILTER = 50;
const PROJECT_ID_RE = /^[\w.:@/+-]{1,128}$/; // same id rule as events/envelope.mjs
const validProjectId = (x) => typeof x === "string" && PROJECT_ID_RE.test(x);
export function listSessions(db, { project, projects, limit = 50 } = {}) {
  const n = clampLimit(limit, 1000);
  // Only a missing (undefined/null) or empty `project` and an empty `projects` array mean
  // "no filter". Any other value that fails validation filters to nothing, never to everything.
  const filtered = (project != null && project !== "") || (Array.isArray(projects) && projects.length > 0);
  if (!filtered) return db.prepare("SELECT * FROM sessions ORDER BY last_event_at DESC, rowid DESC LIMIT ?").all(n);
  const ids = [...new Set([project, ...(Array.isArray(projects) ? projects : [])].filter(validProjectId))].slice(0, MAX_PROJECT_FILTER);
  if (!ids.length) return [];
  const where = ids.length === 1 ? "project_id = ?" : `project_id IN (${ids.map(() => "?").join(", ")})`;
  return db.prepare(`SELECT * FROM sessions WHERE ${where} ORDER BY last_event_at DESC, rowid DESC LIMIT ?`).all(...ids, n);
}

// Projects, most recent activity first (never-active ones last), with session counts.
// running_count = sessions not ended whose last event is within runningWindowMs of `now`.
// Plan: ix_projects_recent scanned backwards (LIMIT stops it early; no sort step), and per
// project two seeks on ix_sessions_project: a covering count, and a (project_id,
// last_event_at) range for running sessions with an ended_at check on each matching row.
export function listProjects(db, { limit = 100, now = Date.now(), runningWindowMs = 600000 } = {}) {
  return db
    .prepare(
      `SELECT p.id, p.name, p.path, p.registered, p.first_seen_at, p.last_activity_at,
              (SELECT count(*) FROM sessions s WHERE s.project_id = p.id) AS session_count,
              (SELECT count(*) FROM sessions s
                WHERE s.project_id = p.id AND s.last_event_at >= :since AND s.ended_at IS NULL) AS running_count
         FROM projects p
        ORDER BY p.last_activity_at DESC, p.rowid DESC
        LIMIT :limit`,
    )
    .all({ since: Math.floor(now - runningWindowMs), limit: clampLimit(limit, 1000) });
}

// Rebuilds the projections this slice owns (projects, sessions) by replaying the log in seq
// order through projectEvent(). Partial version of the doc's full rebuild: no registry merge,
// backup or worker thread yet. Returns the number of events replayed.
export function rebuildProjections(db, { chunk = 5000 } = {}) {
  db.exec("PRAGMA foreign_keys = OFF");
  let n = 0;
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec("DELETE FROM sessions; DELETE FROM projects;");
      const page = db.prepare(`SELECT ${COLS} FROM events WHERE seq > ? ORDER BY seq LIMIT ?`);
      for (let after = 0; ; ) {
        const rows = page.all(after, chunk);
        if (!rows.length) break;
        for (const r of rows) projectEvent(db, r);
        after = rows[rows.length - 1].seq;
        n += rows.length;
      }
      const fk = db.prepare("PRAGMA foreign_key_check").all();
      if (fk.length) throw Object.assign(new Error(`foreign_key_check reported ${fk.length} problem(s) after rebuild`), { code: "ERR_REBUILD_FK" });
      setMeta(db, "projector_version", PROJECTOR_VERSION);
      setMeta(db, "projection_seq", latestSeq(db));
      setMeta(db, "projection_dirty", 0);
      db.exec("COMMIT");
    } catch (e) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw e;
    }
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
  return n;
}

// Start-up check (storage-schema.md, "Rebuild strategy"), on the writer connection:
// - full rebuild when meta.projection_dirty = 1, when meta.projector_version differs from
//   PROJECTOR_VERSION, or when either it or projection_seq is missing on a non-empty log;
// - otherwise, if projection_seq < latestSeq, replay just the newer events (catch-up). A
//   projector failure during catch-up falls back to a full rebuild.
// No-op on read-only connections. A failing rebuild rolls back, leaves projection_dirty
// set and the log untouched, and is reported in `error` instead of thrown.
// Returns { rebuilt: boolean, caughtUp: number, reason: string | null, readOnly: boolean, error: string | null }.
export function ensureProjections(db, { chunk = 5000 } = {}) {
  const out = { rebuilt: false, caughtUp: 0, reason: null, readOnly: false, error: null };
  if (dbInfo(db)?.readOnly || writeRefused(db)) return { ...out, readOnly: true };
  const last = latestSeq(db);
  const version = getMeta(db, "projector_version");
  const seqMeta = getMeta(db, "projection_seq");
  const done = Number(seqMeta ?? 0);
  if (getMeta(db, "projection_dirty") === "1") out.reason = "dirty";
  else if (version != null && version !== String(PROJECTOR_VERSION)) out.reason = "projector_version";
  else if (last > 0 && (version == null || seqMeta == null)) out.reason = "missing_meta";
  else if (done > last) out.reason = "projection_ahead";

  if (!out.reason) {
    if (version == null) setMeta(db, "projector_version", PROJECTOR_VERSION); // empty log
    if (done >= last) return out;
    try {
      out.caughtUp = catchUp(db, done, chunk);
      return out;
    } catch (e) {
      out.reason = "catch_up_failed";
    }
  }
  try {
    rebuildProjections(db, { chunk });
    out.rebuilt = true;
  } catch (e) {
    out.error = String(e?.message || e).slice(0, 500);
    try {
      setMeta(db, "projection_dirty", 1);
    } catch {}
  }
  return out;
}

// True for a connection that cannot write (opened outside openDb with readOnly: true).
// BEGIN IMMEDIATE succeeds on a read-only connection, so probe with a no-op write instead.
function writeRefused(db) {
  try {
    db.exec("SAVEPOINT ro_probe; DELETE FROM meta WHERE 0; RELEASE ro_probe;");
    return false;
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK TO ro_probe; RELEASE ro_probe;");
    if ((e?.errcode & 0xff) === 8) return true;
    throw e;
  }
}

function catchUp(db, after, chunk) {
  let n = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    const page = db.prepare(`SELECT ${COLS} FROM events WHERE seq > ? ORDER BY seq LIMIT ?`);
    for (;;) {
      const rows = page.all(after, chunk);
      if (!rows.length) break;
      for (const r of rows) projectEvent(db, r);
      after = rows[rows.length - 1].seq;
      n += rows.length;
    }
    setMeta(db, "projection_seq", after);
    db.exec("COMMIT");
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw e;
  }
  return n;
}
