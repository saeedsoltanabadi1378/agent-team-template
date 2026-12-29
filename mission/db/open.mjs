// Opens Mission Control's SQLite store (docs/platform/storage-schema.md, "Connection setup").
// One writer process holds <db>.lock and the only read-write connection; everyone else reads.
import fs from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { runMigrations, schemaState, APPLICATION_ID } from "./migrate.mjs";

export const defaultDbFile = () => process.env.MISSION_DB_FILE || join(os.homedir(), ".config/agent-team/mission.db");
export const readOnlyForced = () => process.env.MISSION_READONLY === "1";
const BUSY_MS = 5000;

const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });

// ---------------------------------------------------------------------------
// Writer lock: <db>.lock holding { pid, startedAt, token }.
// - Created atomically with its content (write a temp file, then hard-link it into place;
//   link fails if the lock exists), so a reader never sees a half-written lock.
// - Heartbeat: the owner touches the lock's mtime every 60 s (unref'd timer, so it never
//   keeps the process alive). A lock is stale when its pid is not running, OR it was not
//   touched for 3 minutes (covers a dead owner whose pid was reused by another live process,
//   e.g. on Windows; no start-time lookup needed), OR it carries our pid but a token we
//   do not hold (our pid was reused after a crash).
// - Takeover is atomic: the stale lock is renamed to a unique name first; only the process
//   whose rename succeeded and whose renamed file still has the content it judged stale
//   proceeds, then it creates its own lock with the same exclusive link.
// ---------------------------------------------------------------------------
export const LOCK_HEARTBEAT_MS = 60_000;
export const LOCK_STALE_MS = 180_000;
const held = new Map(); // lock path -> { token, timer }
let exitHook = false;

const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM"; // exists, owned by someone else
  }
};

export const lockPath = (file) => file + ".lock";
const tmpName = (path, tag) => `${path}.${tag}-${process.pid}-${randomBytes(6).toString("hex")}`;
const parse = (raw) => {
  try {
    const o = JSON.parse(raw);
    return o && typeof o === "object" ? o : null;
  } catch {
    return null;
  }
};

// Exclusive create with the content already in place. Returns false if the lock exists.
function createLock(path, body) {
  const tmp = tmpName(path, "new");
  fs.writeFileSync(tmp, body, { mode: 0o600, flag: "wx" });
  try {
    fs.linkSync(tmp, path);
    return true;
  } catch (e) {
    if (e.code === "EEXIST") return false;
    if (e.code !== "EPERM" && e.code !== "ENOTSUP" && e.code !== "EXDEV") throw e;
    // No hard links on this file system: fall back to exclusive create + write.
    try {
      const fd = fs.openSync(path, "wx", 0o600);
      fs.writeSync(fd, body);
      fs.closeSync(fd);
      return true;
    } catch (e2) {
      if (e2.code === "EEXIST") return false;
      throw e2;
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

const readLock = (path) => {
  try {
    const raw = fs.readFileSync(path, "utf8");
    return { raw, owner: parse(raw), ageMs: Date.now() - fs.statSync(path).mtimeMs };
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
};

function isStale(path, { owner, ageMs }, staleMs) {
  if (!owner) return ageMs > 5000; // unreadable: stale only once it is clearly abandoned
  if (owner.pid === process.pid) return held.get(path)?.token !== owner.token;
  if (!alive(owner.pid)) return true;
  return ageMs > staleMs;
}

// Renames the stale lock away; true only if we moved exactly the lock we judged stale.
// Exported for tests as takeOverLock.
function takeOver(path, raw) {
  const tmp = tmpName(path, "stale");
  try {
    fs.renameSync(path, tmp);
  } catch (e) {
    if (e.code === "ENOENT") return false; // someone else took it over first
    throw e;
  }
  let moved = null;
  try {
    moved = fs.readFileSync(tmp, "utf8");
  } catch {}
  if (moved === raw) {
    fs.rmSync(tmp, { force: true });
    return true;
  }
  // We moved a fresh lock another process had just created: put it back.
  try {
    fs.linkSync(tmp, path);
  } catch {}
  fs.rmSync(tmp, { force: true });
  return false;
}

function heartbeat(path, token) {
  const r = readLock(path);
  if (!r || r.owner?.token !== token) {
    // Lost (taken over while we were stalled for more than LOCK_STALE_MS): stop touching it.
    const h = held.get(path);
    if (h) clearInterval(h.timer);
    held.delete(path);
    return false;
  }
  const now = new Date();
  fs.utimesSync(path, now, now);
  return true;
}

// Touches the lock now (call after a long synchronous step such as a backup or rebuild).
export { takeOver as takeOverLock };
export const touchLock = (file) => {
  const path = lockPath(file);
  const h = held.get(path);
  return h ? heartbeat(path, h.token) : false;
};

export function acquireLock(file, { staleMs = LOCK_STALE_MS, heartbeatMs = LOCK_HEARTBEAT_MS } = {}) {
  const path = lockPath(file);
  fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 3; attempt++) {
    const token = randomBytes(12).toString("hex");
    if (createLock(path, JSON.stringify({ pid: process.pid, startedAt: Date.now(), token }))) {
      const timer = setInterval(() => {
        try {
          heartbeat(path, token);
        } catch {}
      }, heartbeatMs);
      timer.unref();
      held.set(path, { token, timer });
      if (!exitHook) {
        exitHook = true;
        process.once("exit", () => {
          for (const p of [...held.keys()]) releaseLockPath(p);
        });
      }
      return path;
    }
    const r = readLock(path);
    if (!r) continue; // released meanwhile: retry the create
    if (!isStale(path, r, staleMs)) {
      const o = r.owner;
      throw fail("ERR_DB_LOCKED", `Mission Control database is in use by another writer (pid ${o?.pid ?? "?"}, lock ${path})`, { lock: path, owner: o });
    }
    takeOver(path, r.raw); // whether we or a racing process moved it, retry the exclusive create
  }
  throw fail("ERR_DB_LOCKED", `Mission Control database lock is busy (${path})`, { lock: path });
}

// token: release only that acquisition (a stale handle must not drop a newer lock).
function releaseLockPath(path, token) {
  const h = held.get(path);
  if (!h || (token && h.token !== token)) return;
  clearInterval(h.timer);
  held.delete(path);
  try {
    const r = readLock(path);
    if (r?.owner?.token === h.token) fs.rmSync(path, { force: true });
  } catch {}
}
export const releaseLock = (file) => {
  try {
    releaseLockPath(lockPath(file));
  } catch {}
};

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------
const infos = new WeakMap();
// { file, readOnly, lock, version, latest, needsUpgrade, tooNew, migrated }
export const dbInfo = (db) => infos.get(db) || null;

const memory = (file) => file === ":memory:" || /^file::memory:/.test(file);

function openReader(file) {
  if (!memory(file) && !fs.existsSync(file)) throw fail("ERR_DB_MISSING", `Mission Control database not found: ${file}`);
  const db = new DatabaseSync(file, { readOnly: true, timeout: BUSY_MS });
  db.exec("PRAGMA temp_store = MEMORY;");
  db.enableDefensive(true);
  return db;
}

// Opens the database. Writers take the lock, create the file (0600) and run migrations.
// readOnly (or MISSION_READONLY=1) never creates, migrates or backs up.
// If the file's schema is newer than this code knows, a writer falls back to read-only
// (dbInfo(db).tooNew); it never downgrades.
export function openDb({ file = defaultDbFile(), readOnly = false, migrate = true, backupDir, keepBackups, migrationsDir, appVersion } = {}) {
  if (readOnlyForced()) readOnly = true;
  const mem = memory(file);
  if (readOnly) {
    const db = openReader(file);
    const s = schemaState(db, { migrationsDir });
    infos.set(db, { file, readOnly: true, lock: null, version: s.version, latest: s.latest, needsUpgrade: s.version < s.latest, tooNew: s.version > s.latest, migrated: null });
    return db;
  }

  const lock = mem ? null : acquireLock(file);
  let db;
  try {
    let isNew = true;
    if (!mem) {
      fs.mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      isNew = !fs.existsSync(file) || fs.statSync(file).size === 0;
      fs.closeSync(fs.openSync(file, "a", 0o600)); // user-only before SQLite touches it
    }
    db = new DatabaseSync(file, { timeout: BUSY_MS, enableForeignKeyConstraints: true });
    if (isNew) db.exec(`PRAGMA auto_vacuum = INCREMENTAL; PRAGMA application_id = ${APPLICATION_ID};`);
    db.exec(`PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA temp_store = MEMORY;
             PRAGMA journal_size_limit = 67108864;
             PRAGMA optimize = 0x10002;`);
    db.enableDefensive(true);
    let migrated = null;
    if (migrate) {
      try {
        migrated = runMigrations(db, { file, isNew, backupDir: backupDir ?? (mem ? null : join(dirname(file), "backups")), keepBackups, migrationsDir, appVersion });
      } catch (e) {
        if (e.code !== "ERR_DB_TOO_NEW" || mem) throw e;
        db.close();
        db = null;
        if (lock) releaseLock(file);
        const ro = openReader(file);
        infos.set(ro, { file, readOnly: true, lock: null, version: e.version, latest: e.latest, needsUpgrade: false, tooNew: true, migrated: null });
        return ro;
      }
    }
    if (lock) touchLock(file); // a long backup/migration may have outlasted a heartbeat
    const s = schemaState(db, { migrationsDir });
    infos.set(db, { file, readOnly: false, lock, lockToken: lock ? held.get(lock)?.token : null, version: s.version, latest: s.latest, needsUpgrade: s.version < s.latest, tooNew: false, migrated });
    return db;
  } catch (e) {
    try {
      db?.close();
    } catch {}
    if (lock) releaseLock(file);
    throw e;
  }
}

// Clean shutdown: checkpoint and optimize (writer), close, release the lock.
// Safe to call more than once, on null/undefined (e.g. after a failed openDb, which has
// already released its lock), and after a direct db.close() (the lock is still released).
export function closeDb(db) {
  if (!db) return;
  const info = infos.get(db);
  if (db.isOpen) {
    if (info && !info.readOnly) {
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA optimize;");
      } catch {}
    }
    try {
      db.close();
    } catch {}
  }
  if (info?.lock) releaseLockPath(info.lock, info.lockToken);
}
