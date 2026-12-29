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
