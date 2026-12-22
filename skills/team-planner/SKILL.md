---
name: team-planner
description: Plan, clarify, or resume engineering tasks and tickets using persistent local plans across any project. Planning alone does not authorize implementation or publication.
---

# Team Planner

Route all database work, including SQL, ORM, migrations and database-backed checks, through the native `team-db-administrator` worker. Use its findings for your part.

Work from the active workspace/repository root. For team runs follow the team routing policy from the start (any host may coordinate; see `../team/SKILL.md`): an external research advisor analyzes the brief, an external review advisor critiques the proposed plan, and the coordinator maintains local records. For standalone planning use the current chat unless delegation is requested. Read the workspace `AGENTS.md`, `CLAUDE.md`, and relevant docs first. Respect chat-only and no-write requests.

1. Run `python3 ~/.agents/skills/team-planner/scripts/plan.py <KEY>` (Windows PowerShell: `python "$HOME\.agents\skills\team-planner\scripts\plan.py" <KEY>`) with the actual ticket/issue key (e.g. `PROJ-42`, `GH-99`) or a stable slug (`local-<slug>`) for unticketed tasks. Check existing folders under `.agents/plans/` first and reuse the same identifier on resume. The helper creates only missing files under `<project-root>/.agents/plans/<id>/`. Read all three (`plan.md`, `decisions.md`, `progress.md`) before editing. If an unticketed task later gets a key, record the mapping and reuse the existing plan.
2. Compare issue descriptions, requirements, relevant code, and existing decisions. Distinguish observed behavior from assumptions. Fill `plan.md` proportionately using testable acceptance examples and scoped steps with owners. Consult `team-scout` for tracing and `team-architect` for significant design trade-offs. Never send entire plan files to external providers.
3. Present a concise summary with local file links. For material uncertainty, propose options and a recommendation, record pending decisions, and pause dependent work. Record answers with source and date in `decisions.md`; never infer approval from silence. Clear authorized tasks need no extra approval. Stop at planning for plan-only requests.
4. The coordinator owns `progress.md`:
   - Record actual assignments (`Role/stage | agent (host) | model | outcome | contribution`), checkpoints, blockers, and the next action after each meaningful stage and before handoffs. Update the checklist, verification evidence, and PR/issue links as they become available.
   - Never mark a proposed test as executed. A saved plan is not authority for new actions.
   - On resume: verify the working tree, branch, issue, and PR state before proceeding; reconcile drift and preserve decision history.
   - End the final chat reply with an **Agents & models** summary (actual host, model, any subagents/advisors, outcome, and work done) — in chat and `progress.md` only, never in issue-tracker comments.
5. Keep records local, concise, and free of secrets, personal data, and raw logs. Do not commit `.agents/plans/` to project repositories unless the project tracks them.
