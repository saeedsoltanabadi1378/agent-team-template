# Storage schema v0 (SQLite event and task store)

Status: Proposed (Phase 0). Owner: `team-db-administrator`. Inputs: ADR-001 (event envelope), ADR-002 (runs and rotation), ADR-003 (agents stay files), ADR-004 (`delegate`, `report`, `approve`), and the plan's requirements.

## Decisions and rationale

| # | Decision | Why |
|---|---|---|
| D1 | **One SQLite file**, `~/.config/agent-team/mission.db` (override: `MISSION_DB_FILE`), opened with Node 24's built-in `node:sqlite` (`DatabaseSync`). | No new runtime dependency. It sits beside the existing JSON and JSONL state. `budget.sqlite3` (`paid.py`) stays separate until the router port (see open questions). |
| D2 | **The `events` table is the source of truth** and is append-only for application code. Each row is one ADR-001 envelope: the envelope fields become columns, and `data` stays JSON text. | Every screen is a projection, so the log must be queryable by project, task, session, instance and time without parsing JSON. |
| D3 | **Three kinds of table.** *Log*: `events`. *Projections* (dropped and rebuilt from the log): `projects`, `tasks`, `sessions`, `agent_instances`, `runs`, `team_plans`, `team_plan_members`, `approvals`, `handoffs`, `usage_daily`. *Durable runtime state* (kept by a rebuild, backed up, reconciled with the log): `subtasks`, `lessons`, `lesson_loads`. *Bookkeeping*: `meta`, `schema_migrations`. | Some content is not in the events, by design: briefs travel as `briefRef`, lesson text and scoring are not event fields. Those rows must survive a rebuild. |
| D4 | **Projections are updated in the same transaction as the event insert,** by the same projector functions that a rebuild replays. | Live views stay consistent with the log, and a rebuild produces exactly the live result. |
| D5 | **Dedupe in the database.** A partial unique index on `(source_tool, source_ref, type) WHERE source_ref IS NOT NULL`, plus `UNIQUE(id)`. Inserts use `ON CONFLICT DO NOTHING`, never `INSERT OR IGNORE`. | Observers can re-read native logs safely. `OR IGNORE` would also silently drop rows that fail `NOT NULL` or `CHECK`, which hides bugs (verified: `ON CONFLICT DO NOTHING` still raises on `NOT NULL`). A projection is applied only when `changes === 1`. |
| D6 | **`seq INTEGER PRIMARY KEY`** (insertion order) plus `id` (ULID) and `ts` (producer time). Timelines order by `ts, seq`, the SSE cursor uses `seq`, and a rebuild replays in `seq` order. | Observers backfill old sessions, so `ts` and ULIDs do not follow insertion order. `seq` gives a gap-free resume cursor, and the rowid is part of every index, so `ORDER BY ts, seq` needs no sort step (verified in the query plans). |
| D7 | **The team rule is enforced in the database:** `UNIQUE (task_id, agent_type) WHERE ended_at IS NULL AND task_id IS NOT NULL AND origin = 'mc'`. Further partial unique indexes allow one running subtask per instance, one pending and one approved team plan per task, and one report per subtask. | The dispatcher cannot create a second live instance even through a bug or a race. Native subagents seen by observers (`origin = 'observed'`) are excluded: MC cannot block them, and ingesting them must never fail. They raise `warning: delegation.outside_mc` instead. |
| D8 | **`STRICT` tables everywhere, `CHECK` constraints on the enums fixed by ADR-001, and `json_valid` checks plus size limits on JSON columns.** No enum checks on `events` other than `source_kind`. | Strong typing at little cost. ADR-001 allows additive types and vendor `x-<vendor>.*` types, and changing a `CHECK` in SQLite means rebuilding the table, which is cheap for a projection and expensive for the log. |
| D9 | **Times are `INTEGER` epoch milliseconds (UTC); money is `INTEGER` micro-USD** (`*_micros`); booleans are `INTEGER` 0 or 1. `usage_daily.day` is the writer's **local** calendar day, as in `paid.py`. | Exact sums for caps, cheap range scans, and day boundaries that match the existing budget logic. |
| D10 | **No foreign keys on `events` or from durable tables to projections** (`lessons.project_id` and `lesson_loads.run_id` are soft references). The projections use real foreign keys with `ON DELETE CASCADE` for "Forget project". | A rebuild must never cascade into the log or the lessons. Rebuilds run with `foreign_keys=OFF` and then `PRAGMA foreign_key_check`. |
| D11 | **JSON is stored as `TEXT` and read with `json_extract` / `->>`.** JSONB and generated columns are available, but JSONB is not used for now. One `VIRTUAL` generated column is used (`lessons.expires_at`), and it is indexed. | Readable rows and simple export. JSONB is an optional later optimization, behind a migration. |
| D12 | **Agent definitions, skills, settings, the project registry (`mission-projects.json`) and retention settings stay files.** `projects` in the database is a projection of the registry plus folders seen in observed sessions (`registered = 0`). | As required. The project `id` is the same `projectId(realpath)` that `projects.mjs` already uses. |
| D13 | **Privacy at the database layer.** No secrets or key material (keychain refs live elsewhere), redaction happens before insert, `message.data.text` is `NULL` unless the user opted in, and a sweep enforces this again. Paths use the display form (`~/…`, repo-relative). Size limits (`data` ≤ 64 KiB, summaries ≤ 4 KB) stop accidental transcript dumps. | ADR-001 rules 1 and 2. The sweep is defense in depth for when the setting is turned off later. |

## Connection setup

The writer opens the file once, at MC server start:

```js
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(file, { timeout: 5000, enableForeignKeyConstraints: true }); // timeout => busy_timeout
// Only when creating a new file, before the first table:
db.exec("PRAGMA auto_vacuum = INCREMENTAL; PRAGMA application_id = 1296257585;"); // 0x4D435431 "MCT1"
// Every open:
db.exec(`PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;          -- the build default for WAL is FULL (2), so set it explicitly
         PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;
         PRAGMA journal_size_limit = 67108864;  -- 64 MiB cap on the WAL after a checkpoint
         PRAGMA optimize = 0x10002;`);
db.enableDefensive(true);                       // blocks writable_schema and similar hacks
```

- **Readers** open with `{ readOnly: true, timeout: 5000 }`. With `MISSION_READONLY=1`, MC opens only read-only connections. It never creates the file and never migrates or backs up. If the schema is older than the code expects, it shows "database needs upgrade" instead of guessing.
- **The file is created first** with `fs.openSync(file, "a", 0o600)`, so on POSIX the database file (and the WAL and shared-memory files SQLite derives from it) are user-only. On Windows the file inherits the user-profile ACL.
- **The file must be on a local disk.** WAL needs shared memory, so it cannot live on a network share.

## DDL — migration `0001_init`

```sql
-- ---------------------------------------------------------------------------
-- 0001_init  (forward-only; never edit after release)
-- All times are INTEGER Unix epoch milliseconds (UTC). Money is INTEGER micro-USD.
-- ---------------------------------------------------------------------------

-- Bookkeeping ---------------------------------------------------------------
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE schema_migrations (
  version     INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL,
  checksum    TEXT    NOT NULL,            -- sha256 of the migration source
  applied_at  INTEGER NOT NULL,
  app_version TEXT    NOT NULL
) STRICT;

-- Source of truth: the append-only event log (ADR-001 envelope) -------------
-- No foreign keys: the log must accept any event even if a projection row
-- does not exist yet, and projections must be droppable without touching it.
CREATE TABLE events (
  seq            INTEGER PRIMARY KEY,      -- local insertion order; SSE cursor
  id             TEXT    NOT NULL UNIQUE CHECK (length(id) BETWEEN 4 AND 64),  -- evt_<ULID>
  v              INTEGER NOT NULL DEFAULT 0 CHECK (v >= 0),
  ts             INTEGER NOT NULL,         -- envelope ts (producer clock)
  recorded_at    INTEGER NOT NULL,         -- when MC stored it
  project_id     TEXT    NOT NULL,
  task_id        TEXT,
  session_id     TEXT    NOT NULL,
  run_id         TEXT,
  agent_type     TEXT,
  agent_instance TEXT,
  source_kind    TEXT    NOT NULL CHECK (source_kind IN ('engine','observer','mc','user')),
  source_tool    TEXT    NOT NULL CHECK (length(source_tool) BETWEEN 1 AND 64),
  source_ref     TEXT,
  type           TEXT    NOT NULL CHECK (length(type) BETWEEN 1 AND 64),
  data           TEXT    NOT NULL DEFAULT '{}'
                 CHECK (json_valid(data) AND json_type(data) = 'object' AND length(data) <= 65536),
  CHECK (agent_instance IS NULL OR agent_type IS NOT NULL)
) STRICT;

CREATE UNIQUE INDEX ux_events_source   ON events(source_tool, source_ref, type) WHERE source_ref IS NOT NULL;
CREATE INDEX        ix_events_session  ON events(session_id, ts);
CREATE INDEX        ix_events_task     ON events(task_id, ts)        WHERE task_id IS NOT NULL;
CREATE INDEX        ix_events_project  ON events(project_id, ts);
CREATE INDEX        ix_events_instance ON events(agent_instance, ts) WHERE agent_instance IS NOT NULL;

-- Projections (rebuildable from events) --------------------------------------
CREATE TABLE projects (
  id               TEXT PRIMARY KEY,       -- projectId(realpath), same as mission-projects.json
  name             TEXT    NOT NULL,
  path             TEXT    NOT NULL,       -- display form (~/...); real path stays in the registry file
  registered       INTEGER NOT NULL DEFAULT 0 CHECK (registered IN (0,1)),
  first_seen_at    INTEGER NOT NULL,
  last_activity_at INTEGER,
  archived_at      INTEGER
) STRICT;
CREATE INDEX ix_projects_recent ON projects(last_activity_at);

CREATE TABLE tasks (
  id              TEXT PRIMARY KEY,
  project_id      TEXT    NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title           TEXT    NOT NULL,
  status          TEXT    NOT NULL CHECK (status IN ('backlog','planning','running','needs_you','review','done','failed','cancelled')),
  worktree        TEXT,                    -- display form
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  ended_at        INTEGER,
  budget_micros   INTEGER,                 -- per-task API cap (null = settings default)
  cost_micros     INTEGER NOT NULL DEFAULT 0,  -- all usage (subscription = estimate)
  api_cost_micros INTEGER NOT NULL DEFAULT 0   -- api_key/cloud spend; counts against caps
) STRICT;
CREATE INDEX ix_tasks_board ON tasks(project_id, status, updated_at);

CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,
  project_id    TEXT    NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id       TEXT    REFERENCES tasks(id) ON DELETE SET NULL,
  title         TEXT,
  started_in    TEXT    NOT NULL CHECK (started_in IN ('mc','claude-code','t3','other')),
  connected     INTEGER NOT NULL DEFAULT 0 CHECK (connected IN (0,1)),
  source_tool   TEXT    NOT NULL,
  source_ref    TEXT,                      -- native session id
  started_at    INTEGER NOT NULL,
  ended_at      INTEGER,
  outcome       TEXT,
  last_event_at INTEGER NOT NULL,
  event_count   INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX        ix_sessions_project ON sessions(project_id, last_event_at);
CREATE INDEX        ix_sessions_recent  ON sessions(last_event_at);
CREATE INDEX        ix_sessions_task    ON sessions(task_id) WHERE task_id IS NOT NULL;
CREATE UNIQUE INDEX ux_sessions_source  ON sessions(source_tool, source_ref) WHERE source_ref IS NOT NULL;

CREATE TABLE agent_instances (
  id                 TEXT PRIMARY KEY,     -- ins_<ULID>; identity survives rotation
  project_id         TEXT    NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id            TEXT    REFERENCES tasks(id) ON DELETE CASCADE,
  session_id         TEXT    NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  agent_type         TEXT    NOT NULL,
  parent_instance_id TEXT    REFERENCES agent_instances(id) ON DELETE SET NULL,
  origin             TEXT    NOT NULL CHECK (origin IN ('mc','observed')),  -- observed = native subagent MC only watched
  state              TEXT    NOT NULL CHECK (state IN ('spawning','idle','busy','rotating','ended')),
  size               TEXT    CHECK (size IN ('small','normal')),
  engine             TEXT,
  model              TEXT,
  auth               TEXT    CHECK (auth IN ('subscription','api_key','cloud')),
  current_run_id     TEXT    REFERENCES runs(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
  rotations          INTEGER NOT NULL DEFAULT 0,
  context_used       INTEGER,
  context_limit      INTEGER,
  spawned_at         INTEGER NOT NULL,
  last_active_at     INTEGER NOT NULL,
  ended_at           INTEGER,
  outcome            TEXT,
  CHECK ((state = 'ended') = (ended_at IS NOT NULL)),
  CHECK (origin = 'observed' OR (size IS NOT NULL AND engine IS NOT NULL AND model IS NOT NULL AND auth IS NOT NULL))
) STRICT;
-- The team rule: one live MC instance per (task, agent type).
CREATE UNIQUE INDEX ux_instances_live ON agent_instances(task_id, agent_type)
  WHERE ended_at IS NULL AND task_id IS NOT NULL AND origin = 'mc';
CREATE INDEX ix_instances_task    ON agent_instances(task_id, spawned_at) WHERE task_id IS NOT NULL;
CREATE INDEX ix_instances_session ON agent_instances(session_id, spawned_at);

CREATE TABLE runs (
  id          TEXT PRIMARY KEY,            -- run_<ULID>; one engine context; rotation = new run
  project_id  TEXT    NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id     TEXT    REFERENCES tasks(id) ON DELETE CASCADE,
  session_id  TEXT    NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  instance_id TEXT    REFERENCES agent_instances(id) ON DELETE CASCADE,
  engine      TEXT    NOT NULL,
  model       TEXT    NOT NULL,
  auth        TEXT    NOT NULL CHECK (auth IN ('subscription','api_key','cloud')),
  size        TEXT    NOT NULL CHECK (size IN ('small','normal')),
  engine_ref  TEXT,                        -- native session/thread id (resume)
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER,
  end_reason  TEXT    CHECK (end_reason IN ('done','rotated','stopped','crashed','failed')),
  in_tokens   INTEGER NOT NULL DEFAULT 0,
  out_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_micros INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX ix_runs_instance ON runs(instance_id, started_at);
CREATE INDEX ix_runs_session  ON runs(session_id, started_at);
CREATE INDEX ix_runs_open     ON runs(started_at) WHERE ended_at IS NULL;   -- crash recovery at start-up

CREATE TABLE team_plans (
  id                      TEXT PRIMARY KEY,
  task_id                 TEXT    NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  revision                INTEGER NOT NULL,
  status                  TEXT    NOT NULL CHECK (status IN ('pending','approved','rejected','superseded')),
  budget_micros           INTEGER,
  proposed_by_instance_id TEXT    REFERENCES agent_instances(id) ON DELETE SET NULL,
  proposed_at             INTEGER NOT NULL,
  resolved_at             INTEGER,
  resolved_by             TEXT,
  UNIQUE (task_id, revision),
  CHECK ((status = 'pending') = (resolved_at IS NULL))
) STRICT;
CREATE UNIQUE INDEX ux_team_plans_pending  ON team_plans(task_id) WHERE status = 'pending';
CREATE UNIQUE INDEX ux_team_plans_approved ON team_plans(task_id) WHERE status = 'approved';

CREATE TABLE team_plan_members (
  plan_id    TEXT    NOT NULL REFERENCES team_plans(id) ON DELETE CASCADE,
  agent_type TEXT    NOT NULL,
  ordinal    INTEGER NOT NULL,
  engine     TEXT    NOT NULL,
  model      TEXT    NOT NULL,
  auth       TEXT    NOT NULL CHECK (auth IN ('subscription','api_key','cloud')),
  size       TEXT    NOT NULL CHECK (size IN ('small','normal')),
  why        TEXT    CHECK (length(why) <= 500),
  est_micros INTEGER,
  PRIMARY KEY (plan_id, agent_type)
) STRICT, WITHOUT ROWID;

CREATE TABLE approvals (
  id           TEXT PRIMARY KEY,           -- requestId
  project_id   TEXT    NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id      TEXT    REFERENCES tasks(id) ON DELETE CASCADE,
  session_id   TEXT    NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  run_id       TEXT    REFERENCES runs(id) ON DELETE SET NULL,
  instance_id  TEXT    REFERENCES agent_instances(id) ON DELETE SET NULL,
  kind         TEXT    NOT NULL CHECK (kind IN ('command','file','network','permission','budget','new_agent')),
  detail       TEXT    NOT NULL CHECK (length(detail) <= 2000),   -- redacted
  grant_key    TEXT,                        -- normalized pattern an allow_task decision covers
  status       TEXT    NOT NULL CHECK (status IN ('pending','resolved','expired','cancelled')),
  decision     TEXT    CHECK (decision IN ('allow_once','allow_task','deny')),
  resolved_by  TEXT,
  requested_at INTEGER NOT NULL,
  resolved_at  INTEGER,
  CHECK ((status = 'resolved') = (decision IS NOT NULL)),
  CHECK ((status = 'pending') = (resolved_at IS NULL))
) STRICT;
CREATE INDEX ix_approvals_pending ON approvals(requested_at) WHERE status = 'pending';
CREATE INDEX ix_approvals_task    ON approvals(task_id, requested_at) WHERE task_id IS NOT NULL;
CREATE INDEX ix_approvals_grant   ON approvals(task_id, kind, grant_key) WHERE decision = 'allow_task';

CREATE TABLE handoffs (
  id               TEXT PRIMARY KEY,       -- summaryRef / handoffRef in events
  task_id          TEXT    REFERENCES tasks(id) ON DELETE CASCADE,
  session_id       TEXT    NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  kind             TEXT    NOT NULL CHECK (kind IN ('report','rotation')),
  subtask_id       TEXT    REFERENCES subtasks(id) ON DELETE SET NULL,
  from_instance_id TEXT    REFERENCES agent_instances(id) ON DELETE SET NULL,
  to_instance_id   TEXT    REFERENCES agent_instances(id) ON DELETE SET NULL,
  summary          TEXT    NOT NULL CHECK (length(summary) <= 4000),       -- ≤ 500 tokens
  artifacts        TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(artifacts) AND json_type(artifacts) = 'array'),
  open_questions   TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(open_questions) AND json_type(open_questions) = 'array'),
  event_id         TEXT    NOT NULL,       -- events.id of the handoff event
  created_at       INTEGER NOT NULL,
  CHECK (kind <> 'report' OR subtask_id IS NOT NULL)
) STRICT;
CREATE INDEX        ix_handoffs_task   ON handoffs(task_id, created_at) WHERE task_id IS NOT NULL;
CREATE INDEX        ix_handoffs_to     ON handoffs(to_instance_id, created_at);
CREATE UNIQUE INDEX ux_handoffs_report ON handoffs(subtask_id) WHERE kind = 'report';

-- Rollup: rebuilt only for days at or after meta.events_pruned_before.
CREATE TABLE usage_daily (
  day         TEXT    NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),  -- writer's local day (as paid.py)
  project_id  TEXT    NOT NULL,
  agent_type  TEXT    NOT NULL DEFAULT '',
  engine      TEXT    NOT NULL,
  model       TEXT    NOT NULL DEFAULT '',
  auth        TEXT    NOT NULL CHECK (auth IN ('subscription','api_key','cloud','unknown')),
  in_tokens   INTEGER NOT NULL DEFAULT 0,
  out_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_micros INTEGER NOT NULL DEFAULT 0,
  samples     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, project_id, agent_type, engine, model, auth)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_usage_auth_day ON usage_daily(auth, day);

-- Durable runtime state (not dropped by rebuild; backed up) -----------------
CREATE TABLE subtasks (
  id               TEXT PRIMARY KEY,       -- = handoffId returned by mc.delegate, = briefRef
  task_id          TEXT    NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_type       TEXT    NOT NULL,
  instance_id      TEXT    REFERENCES agent_instances(id) ON DELETE SET NULL,
  from_instance_id TEXT    REFERENCES agent_instances(id) ON DELETE SET NULL,
  size             TEXT    NOT NULL CHECK (size IN ('small','normal')),
  brief            TEXT    NOT NULL CHECK (json_valid(brief) AND json_type(brief) = 'object' AND length(brief) <= 32768),  -- redacted
  status           TEXT    NOT NULL CHECK (status IN ('needs_approval','queued','running','reported','failed','cancelled')),
  enqueued_at      INTEGER NOT NULL,
  started_at       INTEGER,
  finished_at      INTEGER
) STRICT;
CREATE INDEX        ix_subtasks_queue   ON subtasks(task_id, agent_type, enqueued_at) WHERE status = 'queued';
CREATE INDEX        ix_subtasks_task    ON subtasks(task_id, enqueued_at);
-- An instance works on one subtask at a time ("busy").
CREATE UNIQUE INDEX ux_subtasks_running ON subtasks(instance_id) WHERE status = 'running';

CREATE TABLE lessons (
  id                TEXT PRIMARY KEY,      -- lessonId in lesson.* events
  status            TEXT    NOT NULL CHECK (status IN ('inbox','kept','rejected','expired','archived')),
  scope             TEXT    NOT NULL CHECK (scope IN ('project','agent','all')),
  project_id        TEXT,                  -- soft reference (no FK: survives projection rebuilds)
  agent_type        TEXT,                  -- null = all agents
  source            TEXT    NOT NULL CHECK (source IN ('correction','denied_approval','fail_then_fix','review_finding','repeat_question')),
  source_event_id   TEXT,                  -- events.id the retro cited (source link)
  source_session_id TEXT,
  title             TEXT    NOT NULL CHECK (length(title) <= 200),
  body              TEXT    NOT NULL CHECK (length(body) <= 4000),   -- redacted lesson text
  match             TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(match) AND json_type(match) = 'object'),  -- relevance hints: paths, tools, keywords
  target            TEXT    NOT NULL CHECK (target IN ('memory','instructions','skill','agents_md')),
  target_ref        TEXT,                  -- skill name or repo-relative file
  target_version    INTEGER,               -- agent-definition version created by "Keep"
  proposed_at       INTEGER NOT NULL,
  resolved_at       INTEGER,
  resolved_by       TEXT,
  loaded_count      INTEGER NOT NULL DEFAULT 0,
  last_loaded_at    INTEGER,
  last_used_at      INTEGER,               -- last run where the retro judged it applied
  effect_score      REAL    NOT NULL DEFAULT 0 CHECK (effect_score BETWEEN -1 AND 1),  -- mean of effect samples
  effect_samples    INTEGER NOT NULL DEFAULT 0,
  ttl_days          INTEGER NOT NULL DEFAULT 60 CHECK (ttl_days > 0),
  expires_at        INTEGER GENERATED ALWAYS AS (coalesce(last_used_at, resolved_at) + ttl_days * 86400000) VIRTUAL,
  expiry_flagged_at INTEGER,
  CHECK (scope <> 'project' OR project_id IS NOT NULL),
  CHECK (scope <> 'agent'   OR (agent_type IS NOT NULL AND project_id IS NULL)),
  CHECK (scope <> 'all'     OR (agent_type IS NULL AND project_id IS NULL)),
  CHECK ((status = 'inbox') = (resolved_at IS NULL))
) STRICT;
CREATE INDEX ix_lessons_inbox  ON lessons(agent_type, proposed_at) WHERE status = 'inbox';
CREATE INDEX ix_lessons_kept   ON lessons(agent_type, project_id)  WHERE status = 'kept';
CREATE INDEX ix_lessons_expiry ON lessons(expires_at)              WHERE status = 'kept';

CREATE TABLE lesson_loads (
  lesson_id TEXT    NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  run_id    TEXT    NOT NULL,              -- soft reference to runs.id
  loaded_at INTEGER NOT NULL,
  used      INTEGER CHECK (used IN (0,1)),         -- retro verdict: did the run act on it
  effect    INTEGER CHECK (effect IN (-1,0,1)),    -- retro verdict: hurt / neutral / helped
  PRIMARY KEY (lesson_id, run_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_lesson_loads_run ON lesson_loads(run_id);
```

### How the tables map to the contracts

- **`sessions` / `tasks` / `runs` / `agent_instances`.**
  - A session (`ses_`) belongs to one project and at most one task.
  - An instance (`ins_`) is the identity of an agent in a task. It survives rotation.
  - A run (`run_`) is one engine context: `start()` creates the first run, and each `rotate()` ends the current run (`end_reason = 'rotated'`), opens a new one and increments `rotations`.
  - `agent_instances.current_run_id` is a deferred FK, so the instance and its run can be written in either order inside one transaction.
- **`subtasks.id` is the `handoffId`** that `mc.delegate` returns and the `briefRef` in `agent.spawned`. The status runs `needs_approval` → `queued` → `running` → `reported` (or `failed` / `cancelled`). `report` writes a `handoffs` row (`kind = 'report'`) and closes the subtask in the same transaction. Rotation summaries are `handoffs` rows with `kind = 'rotation'` (the `handoffRef` in `agent.rotated`).
- **`approvals.grant_key`** is the normalized pattern that an `allow_task` decision covers, for example `Bash(npm test *)`. Before asking the user again, the `approve` path looks up an existing grant (Q5).
- **`lessons`**:
  - `scope = 'project'` requires `project_id`; `agent_type` may be null (all agents in that project).
  - `'agent'` means one agent everywhere. `'all'` means every agent everywhere.
  - `expires_at = coalesce(last_used_at, resolved_at) + ttl_days` (default 60). A sweep sets `expiry_flagged_at`, and the user (or the expiry rule) then moves the lesson to `expired`.
  - Each load writes a `lesson_loads` row and updates `loaded_count` and `last_loaded_at` in the same transaction. The retro step fills in `used` and `effect`, updates `last_used_at`, and keeps the running mean in `effect_score` and `effect_samples`.

### Contract for application code (types and errors)

- **Errors:** `node:sqlite` throws `ERR_SQLITE_ERROR` with an extended `errcode`. Map them as follows:

  | `errcode` | Meaning | How to handle it |
  |---|---|---|
  | `2067` | UNIQUE | A dispatcher race on `ux_instances_live` or `ux_subtasks_running`: re-read, then reuse or queue. |
  | `787` | FOREIGN KEY | Missing parent row. |
  | `275` | CHECK | Bad enum, size or JSON value. |
  | `1299` | NOT NULL | Missing required field. |
  | `3091` | DATATYPE | Wrong type for a `STRICT` column. |
  | `5` | BUSY | Database busy. Retry once, then report. |
  | `8` | READONLY | Write attempted on a read-only connection. |

  Codes 2067, 3091 and 8 were observed in the check. The others are standard SQLite codes.
- **Event insert** returns `changes`. `0` means a duplicate: skip the projector, and the caller treats the event as already recorded.
- **Nullability:** see the DDL. Notably, `events.task_id`, `run_id`, `agent_type`, `agent_instance` and `source_ref` are nullable. For observed instances, `engine`, `model`, `auth` and `size` are nullable.

## Migration approach

- **Files:** `mission/db/migrations/NNNN_<name>.sql`, or `.mjs` exporting `up(db)` for steps that move data. Numbers are contiguous from `0001`. A migration is **immutable once released**, and its sha256 is recorded in `schema_migrations.checksum`. A checksum mismatch at start-up stops MC from opening the database for writing.
- **Version tracking:** both `PRAGMA user_version` (fast check, kept in the file header) and the `schema_migrations` table (history: name, checksum, time, app version). Setting `user_version` inside the migration transaction **rolls back with it** (verified), so the two cannot drift apart.
- **Forward-only.** There are no down migrations. If `user_version` is greater than the newest migration the app knows, MC opens the database **read-only** and asks the user to update MC. It never downgrades. Recovery from a bad migration is "restore the pre-migration backup", via `mc db restore <file>` with the server stopped.
- **Runner** (writer only, at start-up, before serving):
  1. Take the writer lock (see Concurrency). If `MISSION_READONLY=1`, skip the whole runner.
  2. If pending migrations exist and the file is not new, **back it up first** with `VACUUM INTO '~/.config/agent-team/backups/mission-v<old>-<yyyymmddHHMMss>.db'` (a consistent, compacted copy), set the copy to `0600`, and keep the last 3 pre-migration backups.
  3. For each pending migration: `BEGIN IMMEDIATE` → run it → `INSERT INTO schema_migrations` → `PRAGMA user_version = N` → `COMMIT`. On any error, `ROLLBACK`, stop, and point to the backup.
  4. Run `PRAGMA foreign_key_check` (it must be empty) and `PRAGMA integrity_check` (only after migrations, not on every start).
- **Table-rebuild migrations** (SQLite cannot drop a `CHECK` or change a column type): set `PRAGMA foreign_keys=OFF` *before* `BEGIN` → create `x_new` → copy → drop `x` → rename → recreate the indexes → `foreign_key_check` → `COMMIT` → `foreign_keys=ON`.
  - For projection tables, prefer "drop, recreate, then rebuild from the log" to copying.
- **`events` only changes additively:** new nullable columns and new indexes. Envelope `v: 1` does **not** rewrite old rows. Rows keep their `v`, and readers convert on read with the published converter. A bulk rewrite, if ever needed, is its own migration, runs in chunks, and has a backup.
- **A change to projection semantics** without a schema change bumps `meta.projector_version`. That triggers a rebuild, not a migration.
- **Tests:** `node --test` applies every migration to `:memory:`, and to a fixture database from each released version. Each migration then gets checked with `foreign_key_check` and `integrity_check`.

## Retention (proposal; settings live in `mission-settings.json`)

| Data | Default | Action |
|---|---|---|
| `message.data.text` (stored only when "Keep full message text" is on) | 30 days; all of it at once when the setting is turned off | `UPDATE … SET data = json_set(data,'$.text',NULL)` |
| Detail events: `tool.call`, `tool.result`, `file.changed`, `message`, `context.usage` | 180 days (choices: 30, 90, 180, 365, forever) | delete |
| Milestone events: `session.*`, `task.*`, `team_plan.*`, `agent.*`, `approval.*`, `handoff`, `usage`, `route.changed`, `lesson.*`, `warning`, `error`, unknown or `x-*` types | while the project exists | keep |
| `subtasks.brief` | 180 days after the task ends | set to `'{}'` |
| Lessons `rejected` | 90 days | delete |
| Lessons `kept` / `expired` | until the user deletes them | keep (small) |
| Pre-migration backups | last 3 | delete older |
| "Forget project" (user action) | immediately | delete its events and all its projection, lesson and usage rows in one transaction, then `PRAGMA incremental_vacuum` |

- **The only `UPDATE` / `DELETE` statements allowed on `events`** are these retention, redaction and "forget" operations. They live in one module (`mission/db/retention.mjs`) and run daily, or on demand.
- **They run in chunks by `seq`** (`WHERE seq BETWEEN ? AND ? AND ts < ?`, about 5,000 rows per transaction). This uses the primary key, so the log needs no extra `ts` index and the event loop is never blocked for long. After a delete, `PRAGMA incremental_vacuum(2000)` returns pages in steps.
- **No resurrection.** After a prune, `meta.events_pruned_before` is set to the cutoff (it only ever moves forward). Observers must skip native detail records older than the cutoff. Without that, a re-scan of old Claude or T3 logs would import pruned events again, because dedupe cannot detect rows that no longer exist.
- **Usage events stay** while the project exists, so `usage_daily` and the task costs can always be rebuilt. At about 200 B each, they cost a few tens of MB a year for a heavy user.

## Rebuild strategy

- **Live:** for each event, `INSERT` (dedupe) → `SAVEPOINT proj` → `project(db, event)` → `RELEASE`.
  - If the projector throws, roll back to the savepoint, **keep the event** (the log is the truth), emit `error` with code `projection.failed`, and set `meta.projection_dirty = 1`.
  - `meta.projection_seq` records the last `seq` applied.
- **At start-up:**
  - If `meta.projector_version` differs from the code, or `projection_dirty = 1`, do a full rebuild.
  - Otherwise, if `projection_seq < max(seq)`, catch up incrementally.
- **Full rebuild** (`mc db rebuild`, or automatic as above). Run it in maintenance mode, while the writer buffers incoming events to the spool:
  1. Back up with `VACUUM INTO`.
  2. `PRAGMA foreign_keys=OFF`, then `BEGIN IMMEDIATE`.
  3. `DELETE FROM` every projection table (child tables first).
  4. Rebuild `projects` from `mission-projects.json` plus the distinct `events.project_id` values.
  5. Replay the events `ORDER BY seq`, in chunks of 5,000, through the same projector.
  6. Reconcile the durable tables: subtask `status` from the `agent.*` and `handoff` events, lesson `status` from `lesson.resolved`. Their content is never deleted.
  7. Run `PRAGMA foreign_key_check`. It must report nothing (soft references are not FKs); otherwise `ROLLBACK` and report the problem.
  8. Set `projector_version` and `projection_seq`, clear `projection_dirty`, `COMMIT`, then `foreign_keys=ON`, `ANALYZE` and `PRAGMA optimize`.
- **Large logs:** run the replay in a `worker_thread` with its own connection; the live writer is paused. A zero-downtime rebuild into shadow tables can come later if needed.

## Concurrency

- **One writer process.** The MC server holds the only read-write connection. At start it takes `~/.config/agent-team/mission.db.lock` (exclusive create, holding the pid and start time). A stale lock, whose pid is gone, is taken over.
  - A second MC process opens the database read-only and sends its writes to the owner over HTTP.
  - `mc` CLI commands that write (`db rebuild`, `db restore`, retention) ask the running server, or run only when no server holds the lock.
- **Producers outside the server** (Claude Code hooks, connectors) `POST` events to the server. If it is down, they append JSONL to `~/.config/agent-team/spool/` (mode `0600`). The writer ingests the spool at start-up, idempotently, thanks to `id` and dedupe.
- **The MCP server runs inside the MC process,** so its calls (`delegate`, `report`, `approve`) are plain function calls on the writer connection.
- **Batched writes:** queued events are flushed every 25 ms, or at 256 events, in one `BEGIN IMMEDIATE` transaction. With WAL and `synchronous=NORMAL`, a commit is a WAL append. A power loss can lose the last few commits but never corrupts the file. Observer events can be re-read, and MC-originated events are at risk only within that window.
- **Read-modify-write transactions** use `BEGIN IMMEDIATE` and are synchronous, so with one writer they are atomic: dispatcher reuse-or-queue, cap check-and-reserve, plan approval.
- **`DatabaseSync` blocks the event loop** for every statement. Hot-path queries must be indexed and use `LIMIT`. Replay export, long-range stats, rebuild and backup go to a `worker_thread` with their own `readOnly` connection, or use the async `backup()` function.
- **Readers** get WAL snapshot isolation. Readers never block the writer, and the writer never blocks readers (verified). Do not hold read cursors (`iterate()`) open across `await`, because a long-lived reader stops checkpoints and grows the WAL.
- **Checkpoints:** automatic every 1,000 pages. On clean shutdown, run `PRAGMA wal_checkpoint(TRUNCATE)` and `PRAGMA optimize`. Every connection sets `busy_timeout` to 5000 ms.

## Key queries and the index each uses

Plans were checked with `EXPLAIN QUERY PLAN` on SQLite 3.53.1, after `ANALYZE`, with realistic row counts for the lessons and tasks tables.

| # | Purpose | Query (abridged) | Index / plan |
|---|---|---|---|
| Q1 | Ingest with dedupe | `INSERT INTO events (…) VALUES (…) ON CONFLICT DO NOTHING` → check `changes` | `ux_events_source` (partial) + `UNIQUE(id)` |
| Q2 | Live tail / SSE resume | `SELECT … FROM events WHERE seq > :cursor ORDER BY seq LIMIT 500` | rowid range (`INTEGER PRIMARY KEY`) |
| Q3 | Session replay and timeline | `SELECT … FROM events WHERE session_id = :s ORDER BY ts, seq` (page with the row value `AND (ts, seq) > (:ts, :seq)`; that plan was not checked) | `ix_events_session`, no sort step |
| Q4 | Task graph, agent lane, project activity | `… WHERE task_id = :t AND ts >= :from ORDER BY ts, seq`; `… WHERE agent_instance = :i AND ts BETWEEN :a AND :b`; `… WHERE project_id = :p AND ts >= :from ORDER BY ts DESC LIMIT 200` | `ix_events_task`, `ix_events_instance`, `ix_events_project` |
| Q5 | `delegate` (one transaction) | live instance: `SELECT id, state FROM agent_instances WHERE task_id=:t AND agent_type=:a AND ended_at IS NULL AND origin='mc'`; plan check: `SELECT m.* FROM team_plans p JOIN team_plan_members m ON m.plan_id=p.id WHERE p.task_id=:t AND p.status='approved' AND m.agent_type=:a`; next item: `SELECT id, brief FROM subtasks WHERE task_id=:t AND agent_type=:a AND status='queued' ORDER BY enqueued_at LIMIT 1` | `ux_instances_live`; `ux_team_plans_approved` + members PK; `ix_subtasks_queue` |
| Q6 | Approvals inbox and `allow_task` grant | `SELECT … FROM approvals WHERE status='pending' ORDER BY requested_at`; `SELECT 1 FROM approvals WHERE task_id=:t AND kind=:k AND grant_key=:g AND decision='allow_task' LIMIT 1` | `ix_approvals_pending`; `ix_approvals_grant` (covering) |
| Q7 | Budget caps (task, day, month) | `SELECT api_cost_micros, budget_micros FROM tasks WHERE id=:t`; `SELECT coalesce(sum(cost_micros),0) FROM usage_daily WHERE auth='api_key' AND day=:d`; `… AND day >= :monthStart AND day < :nextMonth` | tasks PK; `ix_usage_auth_day`; `usage_daily` PK range |
| Q8 | Lessons to load, and the expiry sweep | `SELECT … FROM lessons WHERE status='kept' AND agent_type=:a AND (project_id IS NULL OR project_id=:p) UNION ALL SELECT … FROM lessons WHERE status='kept' AND agent_type IS NULL AND (project_id IS NULL OR project_id=:p)`; `SELECT id FROM lessons WHERE status='kept' AND expires_at < :now AND expiry_flagged_at IS NULL` | `ix_lessons_kept` (two seeks; the single-`OR` form scans the partial index, which is fine for the small kept set); `ix_lessons_expiry` on the generated column |

Other indexed queries (not detailed here):
- Home: recent sessions use `ix_sessions_recent`.
- Tasks board: `ix_tasks_board` with a small sort over the matching rows.
- Lessons inbox: `ix_lessons_inbox`.
- Crash recovery at start-up: open runs use `ix_runs_open`. Each one gets an `agent.ended` event with outcome `crashed`, or a resume through `engine_ref`.

## Verified vs assumed

**Verified** on this machine: Node v24.18.0, `node:sqlite` with bundled SQLite 3.53.1, using a throwaway database in the scratchpad.
- **The full DDL above executes cleanly,** both in `:memory:` and on a file database inside a `BEGIN IMMEDIATE` migration transaction.
- **Pragmas and connection options:**
  - `journal_mode=WAL` takes effect on a file database.
  - The `{ timeout: 5000 }` option sets `busy_timeout` to 5000.
  - `enableForeignKeyConstraints` defaults to on (`foreign_keys = 1`).
  - `synchronous=NORMAL` takes effect. The build default for WAL is `FULL`.
  - `auto_vacuum=INCREMENTAL` and `application_id` persist when set before the first table.
- **Migrations:** `user_version` rolls back together with its transaction.
- **Supported SQLite features:**
  - `STRICT` tables, confirmed through `pragma_table_list.strict`.
  - JSON functions (`json_valid`, `json_type`, `json_extract`, `->>`, `json_set`) and JSONB.
  - `VIRTUAL` generated columns, including an index on one.
  - Partial unique indexes and deferred FKs.
  - FTS5, the session extension, `dbstat` and math functions are compiled in.
- **Constraint behavior:**
  - The dedupe semantics hold: a duplicate `(tool, ref, type)` is ignored, the same ref with another type is kept, null refs are never deduped, and replaying the same `id` is ignored.
  - `ON CONFLICT DO NOTHING` still raises on `NOT NULL` violations.
  - The one-live-instance index rejects a second live instance, allows one after the first has ended, and does not block observed instances.
  - The one-running-subtask, one-approved-plan and lesson-scope checks work.
- **Concurrency:** a `readOnly` connection reads the last committed snapshot during an open write transaction and cannot write.
- **Backups:** `VACUUM INTO` works, and so does the async `backup(db, path)` export.
- **Rebuild pattern:** with `foreign_keys=OFF`, no cascade fires and `foreign_key_check` reports the orphans. `enableDefensive(true)` blocks `writable_schema`.
- **Error codes:** the `errcode` values 2067 (UNIQUE) and 3091 (DATATYPE) were observed. No `ExperimentalWarning` was printed by this Node build.
- **Query plans:** all Q1–Q8 plans are as listed.

**Assumed, not verified:**
- **Durability:** that `synchronous=NORMAL` gives durability against application crashes in WAL mode (SQLite documentation, not tested with a kill or power loss).
- **Windows file sharing:** WAL behavior when another process (an antivirus scanner, or a cloud-synced `~/.config`) holds the file.
- **File modes:** that SQLite creates `-wal` and `-shm` with the main file's mode on POSIX. Nothing was tested on POSIX here.
- **Unobserved error codes:** the values 787, 275, 1299, 5 and 8 were not observed in the check; they are standard SQLite codes.
- **Timing:** the batch and flush timings (25 ms / 256 events) and the size estimates (about 1 KB per detail event, about 200 B per `usage` event).
- **API stability:** that `node:sqlite`'s API stays stable across Node 24 minor versions. Check its stability status before release.
- **Load:** behavior beyond a few million events. The plans were checked with small to medium row counts, not a load test.

## Open questions

1. **Lesson loads as events.** Should loads and scoring become events? An additive v0 `lesson.loaded` (`lessonId`, `runId`) would make `lesson_loads` rebuildable. Today `lesson_loads` and `lessons` are durable state.
2. **A working folder on `session.started`.** Should `session.started.data` gain an optional `cwd` (display form)? Without it, a rebuild cannot recover the name and path of an unregistered project from the log alone.
3. **Retention as an event.** Should retention emit an additive `retention.applied` event (cutoff and counts), so that pruning shows up in the log?
4. **Caps across both stores.** Caps currently live in `budget.sqlite3` (`paid.py`, used by `advisor.py`) and in MC's `usage_daily`. Should MC's cap check add up both stores (read `budget.sqlite3` read-only), or should `advisor.py` move to MC's HTTP API when the router is ported?
5. **Retention defaults.** The defaults (30-day message text, 180-day detail events) need product sign-off, along with whether old sessions without a task should be pruned entirely.
6. **Brief text.** Is the redacted brief (`goal` and so on) acceptable to store by default, or should it count as "message text" and be opt-in too?
