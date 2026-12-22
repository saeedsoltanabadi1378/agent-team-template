<!-- agent-team:start -->
## Token-efficient execution

- Keep tool calls and retrieved context narrowly scoped to the current task.
- Use quiet or errors-only output for builds and tests; avoid streaming routine warnings or full logs.
- Avoid rereading unchanged large files, repeating passing checks, or dumping full diffs unless asked.
- Prefer targeted checks while iterating, then one proportionate final verification without sacrificing accuracy.

## Database work

Route all database work, even standalone read-only queries, to a native worker using `team-db-administrator` before starting that portion. This includes SQL, ORM and persistence code, schema design, migrations, data changes, access, maintenance and database-backed checks. Other roles use the worker's findings and contracts. Only the assigned worker may perform database work. If delegation or access is unavailable, pause that portion and report the blocker. External `db-administrator` advice is for sanitized drafts only.

## Multi-model team workflow

{{EXTRA_NOTE}}- When asked for the **team** or **multi-model** workflow, follow the global `team` skill (`~/.agents/skills/team/SKILL.md`) and `team-planner` skill (`~/.agents/skills/team-planner/SKILL.md`), or the active repository's specialized team skill if present.
- Dispatch sanitized external consultations with `{{CMD_PREFIX}} ROLE --coordinator {{COORDINATOR_FLAG}}` (add `--small` for lightweight `research` / `implement` / `backend` / `frontend` drafts; `qa` routes to OpenCode/NVIDIA first automatically; `design`, `review`, and `architecture` stay on subscriptions).

## Task completion report (agents & models)

At the end of every completed task (solo or delegated), include a concise **Agents & models** section at the end of the final chat reply (and record it in `.agents/plans/<id>/progress.md` when a plan exists):

- **Solo task:** one line or a 1-row table listing the agent/host (`{{HOST_NAME}}`), actual model used, and work performed.
- **Multi-agent / delegated task:** a compact Markdown table (`Role / Stage | Agent (Host) | Model | Outcome | Work done`) covering the coordinator, every native subagent, every `advisor.py` dispatch (actual logged model + `success` / `quota` / `error` / `skipped`), and any paid API fallback (model + estimated USD cost or retained reservation).
- **Accuracy & boundary:** report only the actual host and model that ran; never mark an attempted, failed, skipped, or quota-blocked provider as successful, and never guess an unknown model ID (report the configured alias or `(host default)` instead). Keep agent/model reporting in chat and local `progress.md` only — never include it in issue-tracker comments.
<!-- agent-team:end -->
