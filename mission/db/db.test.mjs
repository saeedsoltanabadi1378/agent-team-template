import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { makeEvent } from "../events/envelope.mjs";
import { openDb, closeDb, dbInfo, acquireLock, releaseLock, lockPath, touchLock, takeOverLock, LOCK_STALE_MS } from "./open.mjs";
import { runMigrations, loadMigrations, checksum, pruneBackups, MIGRATIONS_DIR, APPLICATION_ID } from "./migrate.mjs";
import { appendEvents, listEvents, listSessions, listProjects, latestSeq, getMeta, setMeta, rebuildProjections, ensureProjections, toRow } from "./events-store.mjs";

const tmp = () => fs.mkdtempSync(join(os.tmpdir(), "mc-db-test-"));
const cleanup = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const mem = () => openDb({ file: ":memory:" });
const one = (db, sql, ...a) => Object.values(db.prepare(sql).get(...a) ?? {})[0];

const T0 = Date.parse("2026-12-29T10:00:00.000Z");
const ev = (type, o = {}) =>
  makeEvent({
    type,
    ts: o.ts ?? T0,
    project: o.project ?? "prj_a",
    session: o.session ?? "ses_1",
    agent: o.agent ?? null,
    source: { kind: o.kind ?? "observer", tool: o.tool ?? "claude", ref: o.ref === undefined ? null : o.ref },
    data: o.data ?? {},
  });

// A migrations dir in a temp folder: 0001 copied, plus optional extra files.
function migDir(root, extra = {}) {
  const dir = join(root, "migrations");
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(join(MIGRATIONS_DIR, "0001_init.sql"), join(dir, "0001_init.sql"));
  for (const [f, sql] of Object.entries(extra)) fs.writeFileSync(join(dir, f), sql);
  return dir;
}

test("migration 0001 applies to :memory: and records checksum and user_version", () => {
  const db = mem();
  const [m] = loadMigrations();
  assert.equal(m.version, 1);
  assert.equal(m.name, "init");
  assert.equal(one(db, "PRAGMA user_version"), 1);
  const row = db.prepare("SELECT version, name, checksum, app_version FROM schema_migrations").get();
  assert.deepEqual({ ...row }, { version: 1, name: "init", checksum: m.checksum, app_version: row.app_version });
  assert.match(row.app_version, /\S/);
  assert.equal(one(db, "PRAGMA application_id"), APPLICATION_ID);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(one(db, "PRAGMA integrity_check"), "ok");
  const strict = db.prepare("SELECT count(*) FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' AND strict = 0").get();
  assert.equal(Object.values(strict)[0], 0);
  assert.equal(dbInfo(db).version, 1);
  closeDb(db);
});

test("checksum ignores CRLF vs LF line endings", () => {
  assert.equal(checksum("a\r\nb\r\n"), checksum("a\nb\n"));
  assert.notEqual(checksum("a\nb\n"), checksum("a\nc\n"));
});

test("re-running migrations is a no-op", () => {
  const db = mem();
  const r = runMigrations(db);
  assert.deepEqual(r.applied, []);
  assert.equal(r.to, 1);
  assert.equal(one(db, "SELECT count(*) FROM schema_migrations"), 1);
  closeDb(db);
});

test("a changed migration (checksum mismatch) refuses to open for writing", () => {
  const db = mem();
  db.exec("UPDATE schema_migrations SET checksum = 'tampered'");
  assert.throws(() => runMigrations(db), { code: "ERR_MIGRATION_CHECKSUM" });
  closeDb(db);
});

test("file db: WAL, new-file pragmas, backup before a later migration, mismatch on edit, no-op reopen", () => {
  const root = tmp();
  try {
    const file = join(root, "mission.db");
    const backups = join(root, "backups");
    const dir1 = migDir(join(root, "m1"));
    let db = openDb({ file, backupDir: backups, migrationsDir: dir1 });
    assert.equal(one(db, "PRAGMA journal_mode"), "wal");
    assert.equal(one(db, "PRAGMA synchronous"), 1);
    assert.equal(one(db, "PRAGMA foreign_keys"), 1);
    assert.equal(one(db, "PRAGMA busy_timeout"), 5000);
    assert.equal(one(db, "PRAGMA auto_vacuum"), 2);
    assert.equal(one(db, "PRAGMA application_id"), APPLICATION_ID);
    assert.equal(fs.existsSync(backups), false, "a new file is not backed up");
    closeDb(db);

    // Reopen with nothing pending: no backup, nothing applied.
    db = openDb({ file, backupDir: backups, migrationsDir: dir1 });
    assert.deepEqual(dbInfo(db).migrated.applied, []);
    closeDb(db);
    assert.equal(fs.existsSync(backups), false);

    // A new migration: the existing file is backed up first, then migrated.
    const dir2 = migDir(join(root, "m2"), { "0002_extra.sql": "CREATE TABLE extra (k TEXT PRIMARY KEY) STRICT;\n" });
    db = openDb({ file, backupDir: backups, migrationsDir: dir2 });
    const info = dbInfo(db);
    assert.deepEqual(info.migrated.applied, [2]);
    assert.match(info.migrated.backup, /mission-v1-\d{14}\.db$/);
    assert.equal(one(db, "PRAGMA user_version"), 2);
    closeDb(db);
    const copy = new DatabaseSync(info.migrated.backup, { readOnly: true });
    assert.equal(one(copy, "PRAGMA user_version"), 1);
    copy.close();

    // Editing a released migration refuses.
    fs.writeFileSync(join(dir2, "0002_extra.sql"), "CREATE TABLE extra (k TEXT PRIMARY KEY, x INTEGER) STRICT;\n");
    assert.throws(() => openDb({ file, backupDir: backups, migrationsDir: dir2 }), { code: "ERR_MIGRATION_CHECKSUM" });
    assert.equal(fs.existsSync(lockPath(file)), false, "a failed open releases the lock");

    // Schema newer than the code knows: the writer falls back to read-only.
    db = openDb({ file, backupDir: backups, migrationsDir: dir1 });
    assert.equal(dbInfo(db).readOnly, true);
    assert.equal(dbInfo(db).tooNew, true);
    assert.throws(() => db.exec("CREATE TABLE nope (x INTEGER)"));
    closeDb(db);
    const raw = new DatabaseSync(file);
    assert.throws(() => runMigrations(raw, { file, migrationsDir: dir1 }), { code: "ERR_DB_TOO_NEW" });
    raw.close();
  } finally {
    cleanup(root);
  }
});

test("a failing migration rolls back with user_version and names the backup", () => {
  const root = tmp();
  try {
    const file = join(root, "mission.db");
    const backups = join(root, "backups");
    closeDb(openDb({ file, backupDir: backups, migrationsDir: migDir(join(root, "m1")) }));
    const bad = migDir(join(root, "m2"), { "0002_bad.sql": "CREATE TABLE ok_one (x INTEGER) STRICT;\nCREATE TABLE broken (;\n" });
    assert.throws(() => openDb({ file, backupDir: backups, migrationsDir: bad }), (e) => e.code === "ERR_MIGRATION_FAILED" && /backup/.test(e.message));
    const raw = new DatabaseSync(file, { readOnly: true });
    assert.equal(one(raw, "PRAGMA user_version"), 1);
    assert.equal(one(raw, "SELECT count(*) FROM sqlite_schema WHERE name = 'ok_one'"), 0);
    raw.close();
  } finally {
    cleanup(root);
  }
});

test("pruneBackups keeps the newest three", () => {
  const root = tmp();
  try {
    const names = [1, 2, 3, 4, 5].map((i) => `mission-v1-2026122910000${i}.db`);
    names.forEach((f, i) => {
      fs.writeFileSync(join(root, f), "x");
      const t = new Date(T0 + i * 1000);
      fs.utimesSync(join(root, f), t, t);
    });
    fs.writeFileSync(join(root, "other.db"), "x");
    assert.deepEqual(pruneBackups(root, "mission", 3).sort(), names.slice(0, 2));
    assert.deepEqual(fs.readdirSync(root).sort(), [...names.slice(2), "other.db"].sort());
  } finally {
    cleanup(root);
  }
});

test("append stores the envelope; duplicates by id and by (source_tool, source_ref, type) are skipped", () => {
  const db = mem();
  const a = ev("session.started", { ref: "k|session", data: { title: "Hi", startedIn: "claude-code", connected: false, projectName: "alpha" } });
  const b = ev("message", { ts: T0 + 1000, ref: "k|1|message|0", agent: { type: "coordinator", instance: "ins_1" }, data: { role: "agent", text: null } });
  assert.deepEqual(appendEvents(db, [a, b]), { inserted: 2, duplicates: 0, rejected: 0, error: null, projectionFailed: 0, lastSeq: 2 });
  // Same ids again.
  let r = appendEvents(db, [a, b]);
  assert.equal(r.inserted, 0);
  assert.equal(r.duplicates, 2);
  // New ids, same source ref and type (an observer re-reading the log).
  r = appendEvents(db, ev("message", { ts: T0 + 1000, ref: "k|1|message|0" }));
  assert.equal(r.duplicates, 1);
  // Same ref, different type is a different event; null refs are never deduped by source.
  r = appendEvents(db, [ev("tool.call", { ref: "k|1|message|0" }), ev("x-mc.note", {}), ev("x-mc.note", {})]);
  assert.equal(r.inserted, 3);
  assert.equal(latestSeq(db), 5);

  const row = db.prepare("SELECT * FROM events WHERE seq = 2").get();
  assert.equal(row.ts, T0 + 1000);
  assert.equal(row.agent_type, "coordinator");
  assert.equal(row.agent_instance, "ins_1");
  assert.equal(row.source_kind, "observer");
  assert.equal(row.source_tool, "claude");
  assert.equal(row.source_ref, "k|1|message|0");
  assert.equal(typeof row.recorded_at, "number");
  assert.deepEqual(JSON.parse(row.data), { role: "agent", text: null });
  const [back] = listEvents(db, { afterSeq: 1, limit: 1 });
  const { seq, ...env } = back;
  assert.equal(seq, 2);
  assert.deepEqual(env, b);
  closeDb(db);
});

test("invalid events are rejected with the first error; valid ones in the batch still land", () => {
  const db = mem();
  const good = ev("message", {});
  const bad = { ...ev("message", {}), source: { kind: "bogus", tool: "claude", ref: null } };
  const r = appendEvents(db, [bad, good, { nope: true }]);
  assert.equal(r.inserted, 1);
  assert.equal(r.rejected, 2);
  assert.match(r.error, /^event 0: source\.kind/);
  assert.equal(latestSeq(db), 1);
  assert.deepEqual(appendEvents(db, []), { inserted: 0, duplicates: 0, rejected: 0, error: null, projectionFailed: 0, lastSeq: null });
  closeDb(db);
});

test("projects and sessions projections", () => {
  const db = mem();
  // An event before session.started creates a placeholder session.
  appendEvents(db, ev("message", { ts: T0 + 5000, ref: "r1" }));
  let s = listSessions(db)[0];
  assert.equal(s.started_in, "claude-code");
  assert.equal(s.event_count, 1);
  assert.equal(s.title, null);

  appendEvents(db, [
    ev("session.started", { ref: "k|session", data: { title: "Fix login", startedIn: "claude", connected: true, projectName: "alpha", cwd: "~/alpha" } }),
    ev("turn.completed", { ts: T0 + 9000, ref: "r2" }),
    ev("session.ended", { ts: T0 + 10000, ref: "r3", data: { outcome: "done" } }),
  ]);
  s = listSessions(db)[0];
  assert.equal(s.id, "ses_1");
  assert.equal(s.project_id, "prj_a");
  assert.equal(s.title, "Fix login");
  assert.equal(s.started_in, "claude-code");
  assert.equal(s.connected, 1);
  assert.equal(s.source_tool, "claude");
  assert.equal(s.source_ref, "k|session");
  assert.equal(s.started_at, T0);
  assert.equal(s.last_event_at, T0 + 10000);
  assert.equal(s.event_count, 4);
  assert.equal(s.ended_at, T0 + 10000);
  assert.equal(s.outcome, "done");
  assert.equal(s.task_id, null);

  let p = db.prepare("SELECT * FROM projects WHERE id = 'prj_a'").get();
  assert.equal(p.name, "alpha");
  assert.equal(p.path, "~/alpha");
  assert.equal(p.registered, 0);
  assert.equal(p.first_seen_at, T0);
  assert.equal(p.last_activity_at, T0 + 10000);

  // A registered project keeps its registry name; startedIn outside the enum maps to a known value.
  db.exec("UPDATE projects SET registered = 1, name = 'Alpha (registry)' WHERE id = 'prj_a'");
  appendEvents(db, ev("session.started", { session: "ses_2", ts: T0 + 20000, tool: "t3", ref: "k2|session", data: { startedIn: "weird", projectName: "renamed" } }));
  p = db.prepare("SELECT name, registered, last_activity_at FROM projects WHERE id = 'prj_a'").get();
  assert.deepEqual({ ...p }, { name: "Alpha (registry)", registered: 1, last_activity_at: T0 + 20000 });
  const sessions = listSessions(db, { project: "prj_a" });
  assert.deepEqual(sessions.map((x) => x.id), ["ses_2", "ses_1"]);
  assert.equal(sessions[0].started_in, "t3");
  assert.equal(listSessions(db, { project: "prj_none" }).length, 0);
  assert.equal(getMeta(db, "projection_seq"), String(latestSeq(db)));
  assert.equal(getMeta(db, "projector_version"), "1");

  // Replaying the log gives the live result.
  // (registered/name come from the registry file, whose merge is not in this slice.)
  const live = db.prepare("SELECT * FROM sessions ORDER BY id").all();
  assert.equal(rebuildProjections(db), 5);
  assert.deepEqual(db.prepare("SELECT * FROM sessions ORDER BY id").all(), live);
  assert.deepEqual({ ...db.prepare("SELECT name, registered FROM projects").get() }, { name: "renamed", registered: 0 });
  closeDb(db);
});

test("a projector failure keeps the event, logs projection.failed and marks projections dirty", () => {
  const db = mem();
  db.exec("CREATE TRIGGER boom BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'boom'); END");
  const r = appendEvents(db, ev("session.started", { ref: "k|session", data: { projectName: "alpha" } }));
  assert.equal(r.inserted, 1);
  assert.equal(r.projectionFailed, 1);
  assert.equal(getMeta(db, "projection_dirty"), "1");
  assert.equal(one(db, "SELECT count(*) FROM projects"), 0, "the savepoint rolled back the partial projection");
  const [stored, note] = listEvents(db);
  assert.equal(stored.type, "session.started");
  assert.equal(note.type, "error");
  assert.equal(note.data.code, "projection.failed");
  assert.equal(note.data.eventId, stored.id);
  assert.equal(getMeta(db, "projection_seq"), "2");
  db.exec("DROP TRIGGER boom");
  rebuildProjections(db);
  assert.equal(getMeta(db, "projection_dirty"), "0");
  assert.equal(one(db, "SELECT count(*) FROM sessions"), 1);
  closeDb(db);
});

test("listEvents: seq cursor for tails, ts order for session timelines", () => {
  const db = mem();
  // Backfill out of order: the later event is inserted first.
  appendEvents(db, [
    ev("message", { ts: T0 + 3000, ref: "c" }),
    ev("message", { ts: T0 + 1000, ref: "a" }),
    ev("message", { ts: T0 + 2000, ref: "b" }),
    ev("message", { ts: T0 + 500, session: "ses_2", project: "prj_b", ref: "z" }),
    ev("message", { ts: T0 + 4000, ref: "d" }),
  ]);
  const seqs = (l) => l.map((e) => e.seq);
  assert.deepEqual(seqs(listEvents(db, { limit: 2 })), [1, 2]);
  assert.deepEqual(seqs(listEvents(db, { afterSeq: 2, limit: 2 })), [3, 4]);
  assert.deepEqual(seqs(listEvents(db, { afterSeq: 4 })), [5]);
  assert.deepEqual(listEvents(db, { afterSeq: 5 }), []);
  assert.deepEqual(seqs(listEvents(db, { project: "prj_b" })), [4]);
  // Session timeline orders by ts, seq and pages with (afterTs, afterTsSeq).
  const page1 = listEvents(db, { session: "ses_1", limit: 2 });
  assert.deepEqual(page1.map((e) => e.source.ref), ["a", "b"]);
  const last = page1[page1.length - 1];
  const page2 = listEvents(db, { session: "ses_1", afterTs: last.ts, afterTsSeq: last.seq });
  assert.deepEqual(page2.map((e) => e.source.ref), ["c", "d"]);
  // With afterSeq the session query is a tail (seq order).
  assert.deepEqual(seqs(listEvents(db, { session: "ses_1", afterSeq: 1 })), [2, 3, 5]);
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT seq FROM events WHERE session_id = ? ORDER BY ts, seq").all("ses_1").map((r) => r.detail).join(" | ");
  assert.match(plan, /ix_events_session/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
  closeDb(db);
});

test("meta get and set", () => {
  const db = mem();
  assert.equal(getMeta(db, "nope"), null);
  setMeta(db, "k", 42);
  setMeta(db, "k", "43");
  assert.equal(getMeta(db, "k"), "43");
  closeDb(db);
});

test("read-only connections cannot write; MISSION_READONLY=1 never creates a file", () => {
  const root = tmp();
  const prev = process.env.MISSION_READONLY;
  try {
    const file = join(root, "mission.db");
    const w = openDb({ file, backupDir: join(root, "backups") });
    appendEvents(w, ev("message", { ref: "a" }));
    closeDb(w);
    const ro = openDb({ file, readOnly: true });
    assert.equal(dbInfo(ro).readOnly, true);
    assert.equal(listEvents(ro).length, 1);
    assert.throws(() => appendEvents(ro, ev("message", { ref: "b" })), (e) => (e.errcode & 0xff) === 8 || /readonly/i.test(e.message));
    closeDb(ro);

    process.env.MISSION_READONLY = "1";
    const missing = join(root, "sub", "none.db");
    assert.throws(() => openDb({ file: missing }), { code: "ERR_DB_MISSING" });
    assert.equal(fs.existsSync(join(root, "sub")), false);
    const forced = openDb({ file });
    assert.equal(dbInfo(forced).readOnly, true);
    assert.equal(fs.existsSync(lockPath(file)), false, "read-only takes no lock");
    closeDb(forced);
  } finally {
    if (prev === undefined) delete process.env.MISSION_READONLY;
    else process.env.MISSION_READONLY = prev;
    cleanup(root);
  }
});

test("the lock file stops a second writer; a stale lock is taken over", () => {
  const root = tmp();
  try {
    const file = join(root, "mission.db");
    const opts = { file, backupDir: join(root, "backups") };
    const w = openDb(opts);
    const owner = JSON.parse(fs.readFileSync(lockPath(file), "utf8"));
    assert.equal(owner.pid, process.pid);
    assert.equal(typeof owner.startedAt, "number");
    assert.match(owner.token, /^[0-9a-f]{24}$/);
    assert.throws(() => openDb(opts), { code: "ERR_DB_LOCKED" });
    // A reader is still fine while the writer holds the lock.
    const ro = openDb({ file, readOnly: true });
    closeDb(ro);
    closeDb(w);
    assert.equal(fs.existsSync(lockPath(file)), false);

    // Stale: a pid that is not running.
    let dead = 999999;
    for (;;) {
      try {
        process.kill(dead, 0);
        dead++;
      } catch (e) {
        if (e.code === "ESRCH") break;
        dead++;
      }
    }
    fs.writeFileSync(lockPath(file), JSON.stringify({ pid: dead, startedAt: 1 }));
    const w2 = openDb(opts);
    assert.equal(JSON.parse(fs.readFileSync(lockPath(file), "utf8")).pid, process.pid);
    closeDb(w2);

    // acquireLock / releaseLock directly.
    acquireLock(file);
    assert.throws(() => acquireLock(file), { code: "ERR_DB_LOCKED" });
    releaseLock(file);
    assert.equal(fs.existsSync(lockPath(file)), false);
  } finally {
    cleanup(root);
  }
});

const ago = (path, ms) => {
  const t = new Date(Date.now() - ms);
  fs.utimesSync(path, t, t);
};
const leftovers = (root) => fs.readdirSync(root).filter((f) => /\.lock\./.test(f));

test("a lock whose pid was reused by another live process goes stale without a heartbeat", () => {
  const root = tmp();
  try {
    const file = join(root, "mission.db");
    const lock = lockPath(file);
    // A live pid that is not ours (the parent process), as when Windows reuses a dead owner's pid.
    const other = { pid: process.ppid, startedAt: Date.now() - 86400000, token: "a".repeat(24) };
    fs.writeFileSync(lock, JSON.stringify(other));
    assert.throws(() => acquireLock(file), { code: "ERR_DB_LOCKED" }, "a fresh lock with a live pid is respected");
    ago(lock, LOCK_STALE_MS + 1000);
    acquireLock(file);
    const now = JSON.parse(fs.readFileSync(lock, "utf8"));
    assert.equal(now.pid, process.pid);
    assert.notEqual(now.token, other.token);
    // The heartbeat keeps our own lock fresh.
    ago(lock, LOCK_STALE_MS + 1000);
    assert.equal(touchLock(file), true);
    assert.ok(Date.now() - fs.statSync(lock).mtimeMs < 60000);
    releaseLock(file);
    // Our pid with a token we do not hold: our pid was reused after a crash.
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: 1, token: "b".repeat(24) }));
    acquireLock(file);
    // A lost lock (another process took it over) is not touched or deleted by us.
    fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, startedAt: Date.now(), token: "c".repeat(24) }));
    assert.equal(touchLock(file), false);
    releaseLock(file);
    assert.equal(JSON.parse(fs.readFileSync(lock, "utf8")).token, "c".repeat(24));
    assert.deepEqual(leftovers(root), []);
  } finally {
    cleanup(root);
  }
});

test("takeover is atomic: only the lock judged stale is removed", () => {
  const root = tmp();
  try {
    const file = join(root, "mission.db");
    const lock = lockPath(file);
    const stale = JSON.stringify({ pid: 1, startedAt: 1, token: "d".repeat(24) });
    const fresh = JSON.stringify({ pid: process.ppid, startedAt: Date.now(), token: "e".repeat(24) });
    // A racing process already replaced the stale lock with its fresh one: we must put it back.
    fs.writeFileSync(lock, fresh);
    assert.equal(takeOverLock(lock, stale), false);
    assert.equal(fs.readFileSync(lock, "utf8"), fresh);
    // Someone else already moved it: nothing to do.
    fs.rmSync(lock);
    assert.equal(takeOverLock(lock, stale), false);
    // The lock we judged: moved away and deleted.
    fs.writeFileSync(lock, stale);
    assert.equal(takeOverLock(lock, stale), true);
    assert.equal(fs.existsSync(lock), false);
    assert.deepEqual(leftovers(root), []);
  } finally {
    cleanup(root);
  }
});

test("closeDb is safe twice, on null, after a direct close and with a stale handle", () => {
  const root = tmp();
  try {
    const file = join(root, "mission.db");
    const opts = { file, backupDir: join(root, "backups") };
    closeDb(null);
    closeDb(undefined);
    const w1 = openDb(opts);
    closeDb(w1);
    closeDb(w1);
    const w2 = openDb(opts);
    closeDb(w1); // stale handle: must not drop w2's lock
    assert.equal(fs.existsSync(lockPath(file)), true);
    w2.close(); // closed directly, not via closeDb
    closeDb(w2);
    assert.equal(fs.existsSync(lockPath(file)), false);
    // A failed open releases its lock itself; closeDb on the absent handle is a no-op.
    let failed = null;
    assert.throws(() => {
      failed = openDb({ ...opts, migrationsDir: join(root, "missing") });
    });
    closeDb(failed);
    assert.equal(fs.existsSync(lockPath(file)), false);
    closeDb(openDb(opts)); // and the file can be opened again
  } finally {
    cleanup(root);
  }
});

const insertRaw = (db, e) =>
  db
    .prepare(
      "INSERT INTO events (id, v, ts, recorded_at, project_id, task_id, session_id, run_id, agent_type, agent_instance, source_kind, source_tool, source_ref, type, data) VALUES (:id, :v, :ts, :recorded_at, :project_id, :task_id, :session_id, :run_id, :agent_type, :agent_instance, :source_kind, :source_tool, :source_ref, :type, :data)",
    )
    .run(toRow(e));

test("ensureProjections: no-op when current, catch-up, rebuild on dirty or version change", () => {
  const db = mem();
  const idle = { rebuilt: false, caughtUp: 0, reason: null, readOnly: false, error: null };
  assert.deepEqual(ensureProjections(db), idle);
  assert.equal(getMeta(db, "projector_version"), "1");
  appendEvents(db, [ev("session.started", { ref: "s", data: { title: "T" } }), ev("message", { ts: T0 + 1, ref: "m1" })]);
  assert.deepEqual(ensureProjections(db), idle);

  // Events stored without the projector (e.g. a bulk ingest) are caught up incrementally.
  insertRaw(db, ev("message", { ts: T0 + 2, ref: "m2" }));
  assert.deepEqual(ensureProjections(db), { ...idle, caughtUp: 1 });
  assert.equal(listSessions(db)[0].event_count, 3);
  assert.equal(getMeta(db, "projection_seq"), "3");
  assert.deepEqual(ensureProjections(db), idle);

  setMeta(db, "projection_dirty", 1);
  db.exec("UPDATE sessions SET event_count = 99");
  let r = ensureProjections(db);
  assert.equal(r.rebuilt, true);
  assert.equal(r.reason, "dirty");
  assert.equal(getMeta(db, "projection_dirty"), "0");
  assert.equal(listSessions(db)[0].event_count, 3);

  setMeta(db, "projector_version", 0);
  r = ensureProjections(db);
  assert.deepEqual([r.rebuilt, r.reason], [true, "projector_version"]);
  assert.equal(getMeta(db, "projector_version"), "1");

  db.exec("DELETE FROM meta WHERE key = 'projector_version'");
  assert.equal(ensureProjections(db).reason, "missing_meta");

  // A catch-up whose projector fails falls back to a full rebuild.
  insertRaw(db, ev("message", { ts: T0 + 3, ref: "m3" }));
  db.exec("CREATE TRIGGER boom2 BEFORE UPDATE ON sessions BEGIN SELECT RAISE(ABORT, 'catch-up boom'); END");
  r = ensureProjections(db);
  assert.equal(r.reason, "catch_up_failed");
  // The rebuild replays through the same failing projector, so it fails too and is reported.
  assert.equal(r.rebuilt, false);
  assert.match(r.error, /catch-up boom/);
  assert.equal(getMeta(db, "projection_dirty"), "1");
  db.exec("DROP TRIGGER boom2");
  r = ensureProjections(db);
  assert.deepEqual([r.rebuilt, r.reason, r.error], [true, "dirty", null]);
  assert.equal(listSessions(db)[0].event_count, 4);
  assert.equal(latestSeq(db), 4);
  closeDb(db);
});

test("ensureProjections does nothing on read-only connections", () => {
  const root = tmp();
  try {
    const file = join(root, "mission.db");
    const w = openDb({ file, backupDir: join(root, "backups") });
    appendEvents(w, ev("message", { ref: "a" }));
    setMeta(w, "projection_dirty", 1);
    closeDb(w);
    const ro = openDb({ file, readOnly: true });
    assert.deepEqual(ensureProjections(ro), { rebuilt: false, caughtUp: 0, reason: null, readOnly: true, error: null });
    closeDb(ro);
    const bare = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(ensureProjections(bare).readOnly, true);
    } finally {
      bare.close();
    }
    const check = new DatabaseSync(file, { readOnly: true });
    assert.equal(one(check, "SELECT value FROM meta WHERE key = 'projection_dirty'"), "1");
    check.close();
  } finally {
    cleanup(root);
  }
});

test("listProjects: newest activity first, with session and running counts", () => {
  const db = mem();
  const now = T0 + 3600000;
  appendEvents(db, [
    // prj_a: one running (recent, not ended), one ended, one idle past the window.
    ev("session.started", { project: "prj_a", session: "a1", ts: now - 60000, ref: "a1", data: { projectName: "alpha", cwd: "~/alpha" } }),
    ev("session.started", { project: "prj_a", session: "a2", ts: now - 120000, ref: "a2" }),
    ev("session.ended", { project: "prj_a", session: "a2", ts: now - 90000, ref: "a2e", data: { outcome: "done" } }),
    ev("session.started", { project: "prj_a", session: "a3", ts: now - 900000, ref: "a3" }),
    // prj_b: older activity, one session exactly at the window edge (counts as running).
    ev("session.started", { project: "prj_b", session: "b1", ts: now - 600000, ref: "b1", data: { projectName: "beta" } }),
  ]);
  db.exec("INSERT INTO projects (id, name, path, registered, first_seen_at) VALUES ('prj_new', 'fresh', '~/fresh', 1, 1)");
  const rows = listProjects(db, { now });
  assert.deepEqual(
    rows.map((r) => [r.id, r.session_count, r.running_count]),
    [["prj_a", 3, 1], ["prj_b", 1, 1], ["prj_new", 0, 0]],
  );
  assert.deepEqual(Object.keys(rows[0]), ["id", "name", "path", "registered", "first_seen_at", "last_activity_at", "session_count", "running_count"]);
  assert.deepEqual({ ...rows[0] }, { id: "prj_a", name: "alpha", path: "~/alpha", registered: 0, first_seen_at: now - 900000, last_activity_at: now - 60000, session_count: 3, running_count: 1 });
  assert.equal(rows[2].last_activity_at, null);
  assert.deepEqual(listProjects(db, { now, runningWindowMs: 30000 }).map((r) => r.running_count), [0, 0, 0]);
  assert.deepEqual(listProjects(db, { now, limit: 1 }).map((r) => r.id), ["prj_a"]);
  const plan = db
    .prepare(`EXPLAIN QUERY PLAN SELECT p.id, (SELECT count(*) FROM sessions s WHERE s.project_id = p.id),
              (SELECT count(*) FROM sessions s WHERE s.project_id = p.id AND s.last_event_at >= 0 AND s.ended_at IS NULL)
              FROM projects p ORDER BY p.last_activity_at DESC, p.rowid DESC LIMIT 100`)
    .all()
    .map((r) => r.detail)
    .join(" | ");
  assert.match(plan, /ix_projects_recent/);
  assert.match(plan, /ix_sessions_project/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
  closeDb(db);
});

test("listSessions: project and projects filters merge, order, limit and ignore invalid ids", () => {
  const db = mem();
  appendEvents(db, [
    ev("session.started", { project: "prj_a", session: "a1", ts: T0 + 1000, ref: "a1" }),
    ev("session.started", { project: "prj_b", session: "b1", ts: T0 + 3000, ref: "b1" }),
    ev("session.started", { project: "prj_a", session: "a2", ts: T0 + 4000, ref: "a2" }),
    ev("session.started", { project: "prj_c", session: "c1", ts: T0 + 5000, ref: "c1" }),
    ev("session.started", { project: "prj_b", session: "b2", ts: T0 + 2000, ref: "b2" }),
    // Same last_event_at as a1: the later row (higher rowid) comes first.
    ev("session.started", { project: "prj_b", session: "b3", ts: T0 + 1000, ref: "b3" }),
  ]);
  const ids = (o) => listSessions(db, o).map((s) => s.id);
  assert.deepEqual(ids({ projects: ["prj_a", "prj_b"] }), ["a2", "b1", "b2", "b3", "a1"]);
  assert.deepEqual(ids({ projects: ["prj_a", "prj_b"], limit: 2 }), ["a2", "b1"]);
  assert.deepEqual(ids({ project: "prj_c", projects: ["prj_a"] }), ["c1", "a2", "a1"], "union of project and projects");
  assert.deepEqual(ids({ projects: ["prj_a", "prj_a", "", null, 42, {}, "x".repeat(129), "prj_none"] }), ["a2", "a1"]);
  assert.deepEqual(ids({ projects: ["", null] }), [], "only invalid ids: nothing, not everything");
  assert.deepEqual(ids({ project: "prj_a" }), ["a2", "a1"], "single id still works");
  assert.deepEqual(ids({ project: "" }), ["c1", "a2", "b1", "b2", "b3", "a1"], "empty project means no filter, as before");
  assert.deepEqual(ids({ projects: [] }), ids({}));
  const many = Array.from({ length: 60 }, (_, i) => `prj_x${i}`).concat("prj_c");
  assert.deepEqual(ids({ projects: many }), [], "at most 50 ids are used");
  const row = listSessions(db, { projects: ["prj_a", "prj_b"] })[0];
  assert.deepEqual(Object.keys(row), Object.keys(listSessions(db, { project: "prj_a" })[0]));
  const plan = db
    .prepare("EXPLAIN QUERY PLAN SELECT * FROM sessions WHERE project_id IN (?, ?, ?) ORDER BY last_event_at DESC, rowid DESC LIMIT ?")
    .all("prj_a", "prj_b", "prj_c", 50)
    .map((r) => r.detail)
    .join(" | ");
  assert.match(plan, /ix_sessions_project/);
  closeDb(db);
});

test("listSessions: an invalid single project id returns nothing, not every session", () => {
  const db = mem();
  appendEvents(db, [ev("session.started", { project: "prj_a", session: "a1", ref: "a1" }), ev("session.started", { project: "prj_b", session: "b1", ref: "b1" })]);
  for (const bad of ["p".repeat(129), "p".repeat(160), "prj a", "prj;drop", "prj'a", 42, {}]) {
    assert.deepEqual(listSessions(db, { project: bad }), [], `project ${JSON.stringify(bad)}`);
  }
  assert.deepEqual(listSessions(db, { project: "p".repeat(129), projects: ["prj_a"] }).map((s) => s.id), ["a1"], "valid ids in the union still count");
  for (const none of [undefined, null, ""]) assert.equal(listSessions(db, { project: none }).length, 2);
  assert.deepEqual(listSessions(db, { projects: ["prj a", "p".repeat(129)] }), []);
  closeDb(db);
});

test("agent.spawned / agent.ended only touch their session; live and rebuild agree", () => {
  const db = mem();
  const child = { type: "Explore", instance: "obs-agent_abc" };
  const r = appendEvents(db, [
    ev("session.started", { ref: "k|session", data: { title: "T", projectName: "alpha" } }),
    ev("agent.spawned", { ts: T0 + 1000, ref: "k|spawn|abc", agent: child, data: { parentInstance: "obs-main", label: "find the bug", engine: null, model: null, size: null, auth: null } }),
    ev("tool.call", { ts: T0 + 1500, ref: "k|sub|1", agent: child, data: { tool: "Read" } }),
    ev("agent.ended", { ts: T0 + 2000, ref: "k|sub|end", agent: child, data: { outcome: "done" } }),
    // An agent event for a session never started creates a placeholder, as any event does.
    ev("agent.spawned", { session: "ses_x", ts: T0 + 3000, ref: "x|spawn", agent: child, data: { parentInstance: null } }),
  ]);
  assert.deepEqual([r.inserted, r.projectionFailed, r.rejected], [5, 0, 0]);
  assert.equal(getMeta(db, "projection_dirty"), null);
  const s = listSessions(db, { project: "prj_a" }).find((x) => x.id === "ses_1");
  assert.deepEqual([s.event_count, s.last_event_at, s.ended_at, s.outcome], [4, T0 + 2000, null, null], "agent.ended does not end the session");
  assert.equal(one(db, "SELECT count(*) FROM agent_instances"), 0, "instances are not projected in this slice");
  const live = db.prepare("SELECT * FROM sessions ORDER BY id").all();
  rebuildProjections(db);
  assert.deepEqual(db.prepare("SELECT * FROM sessions ORDER BY id").all(), live);
  assert.deepEqual(ensureProjections(db), { rebuilt: false, caughtUp: 0, reason: null, readOnly: false, error: null });
  closeDb(db);
});

test("sessionWindow finds where the newest n events start, using the index backwards", async () => {
  const { sessionWindow } = await import("./events-store.mjs");
  const db = mem();
  appendEvents(db, [3, 1, 2, 2, 5].map((k, i) => ev("message", { ts: T0 + k * 1000, ref: "w" + i })));
  // (ts, seq) order: seq2(1s) seq3(2s) seq4(2s) seq1(3s) seq5(5s)
  assert.deepEqual(sessionWindow(db, "ses_1", 3), { start: { ts: T0 + 2000, seq: 4 }, truncated: true });
  assert.deepEqual(sessionWindow(db, "ses_1", 5), { start: { ts: T0 + 1000, seq: 2 }, truncated: false });
  assert.deepEqual(sessionWindow(db, "ses_1", 6), { start: null, truncated: false });
  assert.deepEqual(sessionWindow(db, "ses_none", 1), { start: null, truncated: false });
  const w = sessionWindow(db, "ses_1", 3);
  assert.deepEqual(listEvents(db, { session: "ses_1", order: "ts", afterTs: w.start.ts, afterTsSeq: w.start.seq - 1 }).map((e) => e.seq), [4, 1, 5]);
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT ts, seq FROM events WHERE session_id = ? ORDER BY ts DESC, seq DESC LIMIT 2 OFFSET ?").all("ses_1", 2).map((r) => r.detail).join(" | ");
  assert.match(plan, /COVERING INDEX ix_events_session/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
  closeDb(db);
});

test("forgetSessions deletes sessions, records retention.applied in the system scope, nests in a transaction", async () => {
  const { forgetSessions } = await import("./retention.mjs");
  const db = mem();
  appendEvents(db, [ev("session.started", { session: "keep", ref: "k" }), ev("message", { session: "gone", ref: "g1" }), ev("message", { session: "gone", ref: "g2" })]);
  assert.deepEqual(forgetSessions(db, []), { sessions: 0, deleted: 0 });
  assert.deepEqual(forgetSessions(db, ["nope"]), { sessions: 0, deleted: 0 });
  assert.equal(getMeta(db, "projection_dirty"), null, "nothing removed, nothing dirty");
  // Inside a caller's transaction: a rollback undoes the deletion and its record together.
  db.exec("BEGIN IMMEDIATE");
  assert.deepEqual(forgetSessions(db, ["gone", "gone"], { reason: "test" }), { sessions: 1, deleted: 2 });
  db.exec("ROLLBACK");
  assert.equal(listEvents(db, { session: "gone" }).length, 2);
  assert.equal(listEvents(db, { session: "mc-system" }).length, 0);
  // On its own.
  assert.deepEqual(forgetSessions(db, ["gone"], { reason: "test" }), { sessions: 1, deleted: 2 });
  const [note] = listEvents(db, { session: "mc-system" });
  assert.deepEqual([note.type, note.project, note.source.kind, note.data], ["retention.applied", "mc-system", "mc", { kind: "sessions", reason: "test", sessions: 1, deleted: 2 }]);
  assert.equal(getMeta(db, "projection_dirty"), "1");
  assert.deepEqual(listSessions(db).map((s) => s.id), ["keep"], "the system record adds no session");
  assert.equal(one(db, "SELECT count(*) FROM projects WHERE id = 'mc-system'"), 0);
  rebuildProjections(db);
  assert.deepEqual(listSessions(db).map((s) => s.id), ["keep"]);
  assert.equal(one(db, "SELECT count(*) FROM projects WHERE id = 'mc-system'"), 0);
  closeDb(db);
});

test("appendEvents inside a caller's transaction: a failure rolls back only its savepoint", () => {
  const db = mem();
  // A non-constraint error (malformed JSON in a trigger) is thrown, not counted as rejected.
  db.exec("CREATE TRIGGER boom BEFORE INSERT ON events WHEN NEW.type = 'x-test.boom' BEGIN SELECT json('{'); END");
  db.exec("BEGIN IMMEDIATE");
  setMeta(db, "outer", "kept");
  assert.throws(() => appendEvents(db, [ev("message", { ref: "a" }), ev("x-test.boom", { ref: "b" })]), /malformed JSON/);
  assert.equal(db.isTransaction, true, "the caller's transaction is still open");
  assert.equal(latestSeq(db), 0, "the batch's first event was rolled back with its savepoint");
  assert.equal(appendEvents(db, ev("message", { ref: "c" })).inserted, 1, "the transaction is still usable");
  db.exec("COMMIT");
  assert.equal(getMeta(db, "outer"), "kept");
  assert.deepEqual(listEvents(db).map((e) => e.source.ref), ["c"]);
  assert.equal(getMeta(db, "projection_seq"), "1");
  closeDb(db);
});
