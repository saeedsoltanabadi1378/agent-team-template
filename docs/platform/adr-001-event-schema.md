# ADR-001: Event schema v0

Status: Accepted (2026-12-29)

## Context
Every screen (Live graph, timeline and lanes; Replay; Tasks; stats; lessons) must come from one record of what happened. That record must cover both runs MC starts and sessions MC only watches. Engines and observers each speak their own format.

## Decision
- **One append-only event log, one envelope.** Engines and observers convert their native messages into these events; nothing else writes to the log.
- **Every screen is a projection,** meaning a view rebuilt from the log.

### Envelope
```json
{
  "v": 0,
  "id": "evt_01JH…",
  "ts": "2026-12-29T14:32:08.123Z",
  "project": "prj_…",
  "task": "tsk_… | null",
  "session": "ses_…",
  "run": "run_… | null",
  "agent": { "type": "qa-tester", "instance": "ins_…" },
  "source": { "kind": "engine | observer | mc | user", "tool": "claude | codex | opencode | t3 | gemini | antigravity | mc", "ref": "native id or null" },
  "type": "tool.call",
  "data": {}
}
```
- `id` is a ULID, so it sorts by time.
- `agent` is `null` for task- and session-level events.
- **Dedupe key:** `(source.tool, source.ref, type)` when `ref` is set. Observers re-reading the same log must not create duplicates.

### Types (v0)
| Type | `data` |
|---|---|
| `session.started` / `session.ended` | `title`, `startedIn` (mc, claude-code, t3 or other), `connected` (bool), `cwd?` (repo folder, so a rebuild can find the project), `outcome` |
| `task.created` / `task.status` | `title`, `status` (backlog, planning, running, needs_you, review, done, failed, cancelled), `worktree` |
| `team_plan.proposed` / `team_plan.resolved` | `members[]` (`type`, `engine`, `model`, `auth`, `size`, `why`, `estUsd`), `budgetUsd`, `decision`, `by` |
| `agent.spawned` | `parentInstance`, `size` (small or normal), `engine`, `model`, `auth`, `briefRef`, `label` (added 2026-12-31, additive: short task description, e.g. a subagent's description; observers emit one per newly seen subagent with the child as `agent`) |
| `agent.reused` / `agent.queued` | `subtask`, `queueLength` |
| `agent.rotated` | `fromModel`, `toModel`, `reason` (context, size_up or size_down), `handoffRef` |
| `agent.ended` | `outcome`, `summaryRef` |
| `message` | `role` (user, agent or system), `text` (null unless "keep full message text" is on), `tokens` |
| `turn.completed` | `tokens`, `durationMs` (added 2026-12-29, additive: one agent turn finished) |
| `tool.call` / `tool.result` | `tool`, `argsSummary` (redacted, ≤ 500 chars), `ok`, `durationMs`, `resultSummary` |
| `file.changed` | `path` (repo-relative), `added`, `removed` |
| `approval.requested` / `approval.resolved` | `requestId`, `kind` (command, file, network, permission, budget or new_agent), `detail` (redacted), `decision` (allow_once, allow_task or deny), `by` |
| `handoff` | `from`, `to`, `summary` (≤ 500 tokens), `artifacts[]` (diff, tests, file or url) |
| `usage` | `inTokens`, `outTokens`, `costUsd`, `auth` (subscription or api_key), `windowPct` |
| `context.usage` | `used`, `limit`, `layers` (`definition`, `knowledge`, `skills`, `memory`, `notebook`, `brief`, `working`) |
| `route.changed` | `agentType`, `fromEngine`, `toEngine`, `reason` (quota, cap or manual) |
| `lesson.loaded` | `lessonId`, `agentType`, `instance` (lets lesson scoring be rebuilt from the log) |
| `retention.applied` | `cutoffTs`, `kind` (text, detail or sessions), `deleted`; for `kind: "sessions"` also `reason` and `sessions` (counts only, no ids or paths). Recorded in the system scope (project and session `mc-system`), which projections and views ignore |
| `lesson.proposed` / `lesson.resolved` | `lessonId`, `agentType`, `source` (correction, denied_approval, fail_then_fix, review_finding or repeat_question), `target`, `scope`, `decision` |
| `warning` / `error` | `code` (for example `delegation.outside_mc` or `budget.cap`), `message` |

### Rules
1. **Redact before storing.** Use the existing secret masking in `sources.mjs`; paths are repo-relative or shortened to `~`.
2. **Message text is optional.** It is stored only when the user turns on "Keep full message text"; otherwise `text` is `null`.
3. **Versioning.** Within `v: 0`, changes are additive (new types and optional fields). Removing or renaming anything means `v: 1`, plus a published converter.
4. **Readers ignore unknown types and fields,** so third-party engines can add `x-<vendor>.*` types. MC's own observer uses `x-mc.*` for internal kinds that have no v0 type yet.
5. **Observed sessions use display paths:** `file.changed.path` is the file name, and `session.started.cwd` is `~/…` or the folder name. Repo-relative paths arrive with MC-run engines in Phase 3.

## Consequences
- **Observers** are rewritten as event producers, and the existing parsers remain the source of truth for watched tools.
- **Storage** follows this envelope (see `storage-schema.md`, owned by the DB-administrator worker).
- **The format is public,** which makes it an open-source contract: publish it as JSON Schema in Phase 1.
