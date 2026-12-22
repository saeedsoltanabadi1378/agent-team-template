# AGENTS.md — {{PROJECT_NAME}}

Standing engineering guide for all AI coding agents and human contributors in this repository.

## Overview

- **Project:** {{PROJECT_NAME}}
- **Primary language / framework:** <!-- Fill in -->
- **Key entry points:** <!-- Fill in main app/service/package paths -->

## Build, test, and lint commands

{{STACK_COMMANDS}}

## Architecture & conventions

- Match existing module boundaries, naming conventions, and error-handling patterns.
- Keep controllers/handlers/UI layers thin; keep invariants and core logic in the owning module.
- Never commit secrets, API keys, credentials, or local `.agents/plans/` scratch notes.
- For UI/frontend changes, reuse existing design tokens and components, cover all interactive states (`loading`, `empty`, `error`, `validation`, `disabled`), and check responsiveness and accessibility.

## Git & PR workflow

- Check `git status` and current branch before editing; do not overwrite unrelated local changes.
- Use a short-lived feature branch off the default branch and keep commits focused on the task.
- Run targeted checks before opening a ready-for-review PR; describe rationale, tests run, and any residual risks.
- Never force-push, merge, deploy, or transition tickets without explicit user direction.

## Database work

Route all database work, even standalone read-only queries, to a native worker using `team-db-administrator` before starting that portion. This includes SQL, ORM and persistence code, schema design, migrations, data changes, access, maintenance and database-backed checks. Other roles use the worker's findings and contracts. Only the assigned worker may perform database work. If delegation or access is unavailable, pause that portion and report the blocker. External `db-administrator` advice is for sanitized drafts only.

## Multi-model team workflow

- When asked for the **team** or **multi-model** workflow, follow the global `team` skill (`~/.agents/skills/team/SKILL.md`) and `team-planner` skill (`~/.agents/skills/team-planner/SKILL.md`).
- Store local plans under `.agents/plans/<KEY>/` (git-ignored).
- For a brand-new capability (build vs buy, "what exists for X"), use `team-feature-research` before planning: market first, codebase second.
- Use `design` (`team-designer`) only for frontend/UI tasks; skip on backend-only work.
- Use `backend` (`team-backend-developer`) for backend drafts, `frontend` (`team-frontend-developer`) for frontend drafts, and `implement` (`team-developer`) for shared/full-stack drafts.

## Task completion report (agents & models)

End every completed task's final chat reply (and `.agents/plans/<id>/progress.md` when a plan exists) with an **Agents & models** summary covering the actual host, model, outcome (`success` / `quota` / `error` / `skipped`), and work done for every participant. Never include agent/model attribution in issue-tracker comments.
