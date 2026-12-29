// Forward-only migration runner (docs/platform/storage-schema.md, "Migration approach").
// Migrations are mission/db/migrations/NNNN_<name>.sql, contiguous from 0001, immutable once
// released. Each one runs in its own BEGIN IMMEDIATE transaction together with its
// schema_migrations row and PRAGMA user_version, so the two can never drift apart.
import fs from "node:fs";
import { basename, extname, join } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export const APPLICATION_ID = 1296257585; // 0x4D435431 "MCT1"
export const MIGRATIONS_DIR = fileURLToPath(new URL("./migrations/", import.meta.url));
const FILE_RE = /^(\d{4})_([a-z0-9_]+)\.(sql|mjs)$/;

const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });

// sha256 of the source with line endings normalized to LF and any BOM dropped, so a
// checkout with core.autocrlf (CRLF on Windows) has the same checksum as the release.
export const checksum = (text) =>
  createHash("sha256").update(String(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")).digest("hex");

const appVersionDefault = () => {
  try {
    return JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version || "unknown";
  } catch {
    return "unknown";
  }
};

// [{ version, name, file, sql, checksum }] sorted by version; throws on gaps or duplicates.
export function loadMigrations(dir = MIGRATIONS_DIR) {
  const list = [];
  for (const f of fs.readdirSync(dir).sort()) {
    const m = FILE_RE.exec(f);
    if (!m) continue;
    if (m[3] === "mjs") throw fail("ERR_MIGRATION_UNSUPPORTED", `.mjs migrations are not supported yet: ${f}`);
    const sql = fs.readFileSync(join(dir, f), "utf8");
    list.push({ version: Number(m[1]), name: m[2], file: f, sql, checksum: checksum(sql) });
  }
  list.forEach((m, i) => {
    if (m.version !== i + 1) throw fail("ERR_MIGRATION_SEQUENCE", `migrations must be contiguous from 0001; found ${m.file} at position ${i + 1}`);
  });
  return list;
}

const pragma = (db, name) => Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0];
const hasTable = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name);

// { version: PRAGMA user_version, latest: newest known migration }
export function schemaState(db, { migrationsDir } = {}) {
  const latest = loadMigrations(migrationsDir).length;
  return { version: Number(pragma(db, "user_version")), latest };
}

// Pre-migration backups: <base>-v<old>-<yyyymmddHHMMss>[-n].db, newest `keep` kept.
const stamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
const backupBase = (file) => basename(file, extname(file)) || "mission";
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function pruneBackups(dir, base = "mission", keep = 3) {
  if (!fs.existsSync(dir)) return [];
  const re = new RegExp(`^${escapeRe(base)}-v\\d+-\\d{14}(-\\d+)?\\.db$`);
  const files = fs
    .readdirSync(dir)
    .filter((f) => re.test(f))
    .map((f) => ({ f, t: fs.statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t || (a.f < b.f ? 1 : -1));
  const removed = [];
  for (const { f } of files.slice(Math.max(0, keep))) {
    fs.rmSync(join(dir, f), { force: true });
    removed.push(f);
  }
  return removed;
}

export function backupDb(db, { file, backupDir, version, keep = 3 }) {
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const base = backupBase(file);
  let target = join(backupDir, `${base}-v${version}-${stamp()}.db`);
  for (let n = 1; fs.existsSync(target); n++) target = join(backupDir, `${base}-v${version}-${stamp()}-${n}.db`);
  db.prepare("VACUUM INTO ?").run(target); // consistent, compacted copy
  try {
    fs.chmodSync(target, 0o600);
  } catch {}
  pruneBackups(backupDir, base, keep);
  return target;
}

// Applies pending migrations. Returns { from, to, applied: [versions], backup }.
// Throws ERR_DB_TOO_NEW (schema newer than this code), ERR_MIGRATION_CHECKSUM (a released
// migration changed), ERR_DB_FOREIGN (not a Mission Control database) or ERR_MIGRATION_FAILED.
export function runMigrations(db, { file = ":memory:", isNew = false, backupDir = null, keepBackups = 3, migrationsDir, appVersion } = {}) {
  const known = loadMigrations(migrationsDir);
  const latest = known.length;
  const from = Number(pragma(db, "user_version"));
  const appId = Number(pragma(db, "application_id"));
  if (appId !== 0 && appId !== APPLICATION_ID) throw fail("ERR_DB_FOREIGN", `${file} is not a Mission Control database (application_id ${appId})`);
  if (from > latest) {
    throw fail("ERR_DB_TOO_NEW", `database schema v${from} is newer than this Mission Control knows (v${latest}); update Mission Control`, { version: from, latest });
  }
  const tracked = hasTable(db, "schema_migrations");
  if (from === 0 && !tracked && db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
    throw fail("ERR_DB_FOREIGN", `${file} already has tables but no Mission Control schema; refusing to migrate it`);
  }
  if (tracked) {
    const rows = db.prepare("SELECT version, name, checksum FROM schema_migrations ORDER BY version").all();
    const max = rows.length ? rows[rows.length - 1].version : 0;
    if (max !== from) throw fail("ERR_DB_INCONSISTENT", `schema_migrations (v${max}) and user_version (v${from}) disagree`);
    for (const r of rows) {
      const m = known[r.version - 1];
      if (!m || m.checksum !== r.checksum) {
        throw fail("ERR_MIGRATION_CHECKSUM", `migration ${String(r.version).padStart(4, "0")}_${r.name} changed after it was applied (checksum mismatch); refusing to open for writing`, { version: r.version });
      }
    }
  } else if (from !== 0) {
    throw fail("ERR_DB_INCONSISTENT", `user_version is v${from} but schema_migrations is missing`);
  }

  const pending = known.filter((m) => m.version > from);
  if (!pending.length) return { from, to: from, applied: [], backup: null };

  let backup = null;
  if (!isNew && backupDir && file !== ":memory:") backup = backupDb(db, { file, backupDir, version: from, keep: keepBackups });

  const version = appVersion ?? appVersionDefault();
  const record = (m) =>
    db.prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at, app_version) VALUES (?, ?, ?, ?, ?)").run(m.version, m.name, m.checksum, Date.now(), version);
  const applied = [];
  for (const m of pending) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(m.sql);
      record(m);
      db.exec(`PRAGMA user_version = ${m.version}`);
      db.exec("COMMIT");
    } catch (e) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw fail("ERR_MIGRATION_FAILED", `migration ${m.file} failed: ${e.message}` + (backup ? `; the pre-migration backup is ${backup}` : ""), { cause: e, version: m.version, backup });
    }
    applied.push(m.version);
  }

  const fk = db.prepare("PRAGMA foreign_key_check").all();
  if (fk.length) throw fail("ERR_MIGRATION_FAILED", `foreign_key_check reported ${fk.length} problem(s) after migrating`, { backup });
  const ok = db.prepare("PRAGMA integrity_check").all().map((r) => Object.values(r)[0]);
  if (ok.length !== 1 || ok[0] !== "ok") throw fail("ERR_MIGRATION_FAILED", `integrity_check failed after migrating: ${ok.slice(0, 3).join("; ")}`, { backup });
  return { from, to: applied[applied.length - 1], applied, backup };
}
