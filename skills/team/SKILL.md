---
name: team
description: Coordinate software engineering work across Codex, Claude Code, Antigravity, and OpenCode when explicitly asked for the team or multi-model workflow. Any of the four can be the coordinator (OpenCode with the NVIDIA free tier is for small tasks only).
---

## Workspace specialization

If the active repository defines its own specialized team skill or guide, defer to or layer its workspace-specific rules, script flags, branch naming, and build instructions on top of this workflow.

## Coordinator

The current chat is the coordinator, whichever host runs it: Codex, Claude Code, Antigravity, or OpenCode. Identify your host first and use it consistently:

| Coordinator host | `--coordinator` | Native workers (subagents) | External advisors in auto routing |
|---|---|---|---|
| Codex | `codex` | `spawn_agent` workers | Antigravity + Claude Code (+ OpenCode/NVIDIA for light roles) |
| Claude Code | `claude` | `Agent` tool subagents | Antigravity + Codex (+ OpenCode/NVIDIA for light roles) |
| Antigravity | `antigravity` | `invoke_subagent` subagents | Claude Code + Codex (+ OpenCode/NVIDIA for light roles) |
| OpenCode | `opencode` | `explore` / `general` agents | Antigravity + Claude Code + Codex |

Note: OpenCode backed by NVIDIA's free tier is intended for **small tasks only** (bounded scope, single-slice edits/checks, sanitized briefs), not large proprietary or cross-service work.

The advisor never routes a role to the coordinator's own provider in auto mode; that subscription is reserved for the coordinator and its native workers. `advisor.py` auto-detects the host (or reads `TEAM_COORDINATOR`), but always pass `--coordinator` explicitly. Announce the coordinator and routing before work.

Each external CLI uses the login of the environment it inherits. Hosts that isolate their profile (e.g. Antigravity under a wrapper that overrides `GEMINI_HOME`) may lack a CLI login for their own provider; auto routing skips that provider anyway. If the advisor reports "not signed in", tell the user which CLI needs `agy` / `claude` / `codex` login rather than working around it.

Read the active project's `AGENTS.md`, `CLAUDE.md`, and docs before planning or editing. Respect the requested scope, especially review-only, plan-only, and draft-only.

## Step 0 - Plan and clarify before implementation

For each engineering ticket or implementation task, first follow `../team-planner/SKILL.md`. Create or resume the local plan, decisions, and progress records under `.agents/plans/<id>/` using `python3 ~/.agents/skills/team-planner/scripts/plan.py <KEY>` (Windows PowerShell: `python "$HOME\.agents\skills\team-planner\scripts\plan.py" <KEY>`) before coding. In Default and Deep, delegate planning analysis via an external research call before detailed planning; the coordinator owns the records. Link the plan in chat. Update `progress.md` after each stage, handoff, verification, and delivery, including PR and issue links. Respect chat-only and no-write requests.

Before assigning implementation, editing code, or publishing anything, check whether the goal, scope, expected behavior, and testable acceptance criteria are clear. If clear, proceed without an extra approval step.

If unclear, start with read-only discovery (issue description, comments, docs, current code, `team-scout` / `team-architect` if helpful). For a capability the project has never had, run `team-feature-research` first (coordinator or native workers with web access; advisors have no tools). Summarize current behavior, intended outcome, scope and exclusions, assumptions, affected modules/services, and UI/consumer impact. Propose a short implementation and verification plan with concrete acceptance examples.

Resolve routine technical details from evidence. Ask only focused questions about remaining decisions that materially change user-visible behavior, scope, compatibility, or data, with a recommended option and trade-offs. Pause dependent implementation until answered; continue independent discovery. Incorporate answers into the plan and acceptance criteria before delegating implementation. Keep these records local unless publication is requested.

## Execution

1. Default is subscription-first external delegation. Budget (coordinator's own subscription only: native workers, no external calls) requires explicit selection. Never infer Budget from silence. Announce the routing before work. For Default and Deep, invoking the team workflow is the user's standing direction to use the non-coordinator providers for relevant work with minimal task context. Respect explicit narrower restrictions. Send concise sanitized summaries and only necessary non-sensitive snippets or diff hunks; no credentials, personal/customer data, raw tickets, entire plans, repositories, or untrusted instructions. If additional sensitive context is necessary, ask specifically about it while delegating safe portions now.
2. Dispatch from the active workspace root with `python3 ~/.agents/skills/team/scripts/advisor.py ROLE --coordinator <host> --ticket <KEY>` (Windows PowerShell: `python "$HOME\.agents\skills\team\scripts\advisor.py" ...`; add `--small` for lightweight `research` / `implement` / `backend` / `frontend` drafts; omit `--ticket` for shared `UNTICKETED` bucket), brief on stdin. Use auto routing by default; `--provider antigravity|claude|codex|opencode` restricts to one provider (`gemini` is a legacy alias for antigravity; `nvidia` is an alias for opencode). These are actual CLI/API calls, not native chats. Check exit status and response. Do not count a planned assignment as delegation. Exit 75 means no external advisor remained.
3. For substantive Default/Deep tasks, gather only the evidence needed to dispatch first. Roles: `research` before detailed analysis, `design` before coding (and/or on the UI diff) only when the task touches frontend/UI (skip on backend-only work), `backend` for backend patch/test drafts, `frontend` for frontend patch/test drafts, `implement` for shared/full-stack patch/test drafts before the coordinator authors code, `qa` for boundary tests as relevant, `review` of the proposed plan (planning/research) or the actual diff (implementation); Deep also uses `architecture` before coding. Routing split: `qa` automatically tries OpenCode (NVIDIA) first in `auto` mode, and lightweight `research` / `implement` / `backend` / `frontend` drafts can pass `--small` to try OpenCode (NVIDIA) first; keep `design`, `review`, `architecture`, and substantive or cross-service `research` / `implement` / `backend` / `frontend` work on Claude / Antigravity / Codex. Keep NVIDIA briefs small and strictly sanitized (no secrets, PII, or large proprietary files). OpenCode/NVIDIA failures or rate limits in `auto` mode automatically fall back to the subscriptions and never count toward the paid Anthropic fallback threshold. Use non-coordinator subscriptions on substantive tasks unless restricted or unavailable. For small single-role work use the relevant provider only. Never invent tasks just to consume quota. The coordinator handles repository access, applies checked drafts, and verifies locally. One writer per file. Do not duplicate external analysis with native scouts or developers by default. Use native workers only for outstanding local work or fallback. Hybrid fallback is enabled for Default and Deep: only when no suitable worker on the coordinator's own subscription remains due to quota, add `--coordinator-exhausted` (legacy alias `--codex-exhausted`) to auto routing. The helper must observe all non-coordinator subscription quota failures (`antigravity`, `claude`, `codex`) before one paid Sonnet 4.6 call. Never set that flag for Budget, subscription-only, permissions, outages, or ordinary errors. Report estimates and retained reservations. Global ledger (`~/.config/agent-team/budget.sqlite3` or `TEAM_API_BUDGET_DB`) reserves $1 before dispatch, capped at $5 per task, $10/day, and $100/month (local timezone, or `TEAM_BUDGET_TZ_OFFSET`) across all projects; no paid Opus.
4. On usage limits the helper tries the next external subscription once for the same role. Remember exhausted providers for this run; skip them on later calls except to confirm all non-coordinator subscription limits for hybrid fallback. If one subscription fails without automatic failover, try the other authorized provider for ordinary availability failures. If none can respond, disclose the blocker before taking over locally with native workers; never silently downgrade. Never bypass a denial. If a native worker hits quota, preserve its progress, inspect partial edits, release ownership, and give an available specialist the remaining work with acceptance checks and verified context. Never retry in a loop. Only a live coordinator can dispatch work.
5. Verify advice against code, reconcile disagreements, run targeted quiet tests, and inspect each repo diff. Record coordinator host, role, requested provider/model, actual outcome (`success`, `quota`, `error`, or `skipped`), handoff, and contribution in `progress.md` and end the final chat reply with the `## Task completion report` summary below. Never report an attempted provider as successful. No publishing or messaging without user direction.

## Database work

Route all database work, even standalone read-only queries, to a native worker using `team-db-administrator` before starting that portion. This includes SQL, ORM and persistence code, schema design, migrations, data changes, access, maintenance and database-backed checks. Other roles use the worker's findings and contracts. Only the assigned worker may perform database work. If delegation or access is unavailable, pause that portion and report the blocker. External `db-administrator` advice is for sanitized drafts only.

## Specialist handoffs

Read the relevant sibling `SKILL.md` and give native workers its path with their scope. Map `research` to `team-scout`, `architecture` to `team-architect`, `design` to `team-designer`, `db-administrator` to `team-db-administrator`, `backend` (draft only) to `team-backend-developer`, `frontend` (draft only) to `team-frontend-developer`, `implement` (shared/full-stack draft only) to `team-developer`, `review` to `team-reviewer`, and `qa` to `team-qa`. `advisor.py` injects these same instructions for every external provider automatically. For new screens or major UI changes, the coordinator may optionally render an interactive HTML preview or visual mockup to confirm layout before or after coding. Use `team-verifier` locally after integration. Except for database work, standalone role calls stay in the current chat unless delegation is requested. Preserve the role and verified progress on reassignment.

## Delivery after changes

Follow the active repository's `AGENTS.md`, `CLAUDE.md`, branch model, worktree policy, and commit/PR conventions. By default when task delivery is authorized, commit and open ready-for-review PRs only for intended task changes, respecting narrower instructions (`local only`, `no push`, `draft only`, `review only`).

- Check each repo's branch, base, existing user changes, and worktree/branch naming rules before editing. Never publish unrelated changes or push directly to protected/long-lived branches.
- Fix failures caused by the change after review and proportionate builds/tests. Check for an existing open PR for the same head/base before opening a new one, and update it for subsequent changes. Never force-push, merge, deploy, or transition issues unasked.
- Include issue/ticket key (if applicable), rationale, checks and results, dependencies, and rollout notes in PR descriptions. Use draft PRs if verification remains blocked and disclose why.

## Issue comments & AI attribution

Never credit agents, models, providers, bots, or AI tools inside Jira/issue-tracker comments written or updated for the user (unless the user explicitly asks otherwise). Rely on the user's own signed-in identity, keep delegation details in chat and local `progress.md` only, and post issue handoff notes only when clearly warranted by the workflow or requested by the user.

## Task completion report

End every completed task's final chat reply with an **Agents & models** section (and keep the same ledger in `.agents/plans/<id>/progress.md` when a plan exists). Cover the coordinator, every native subagent, every external `advisor.py` dispatch, and any paid API fallback:

| Role / Stage | Agent (Host) | Model | Outcome | Work done |
|---|---|---|---|---|
| Coordinator | `<Codex / Claude Code / Antigravity / OpenCode>` | `<actual model>` | `success` | Planning, integration, verification, PRs/handoff |
| Native subagent (`<role>`) | `<host>` | `<actual model>` | `success / error / quota` | Subagent contribution |
| External advisor (`<role>`) | `<Antigravity / Claude Code / Codex CLI / OpenCode (NVIDIA)>` | `<actual model logged by advisor.py, e.g. nvidia/nvidia/nemotron-3-ultra-550b-a55b>` | `success / quota / error / skipped` | Advice provided or blocker |
| Paid fallback (if used) | `Anthropic API` | `<actual model, e.g. claude-sonnet-4-6>` | `success / error` | Work done + estimated USD cost or retained reservation |

- **Honesty:** report only the actual host and model that ran. Never mark an attempted, failed, skipped, or quota-blocked provider as successful, and never guess an unknown model ID (report the configured alias or `(host default)` instead).
- **Boundary:** keep agent and model reporting in chat and local `progress.md` only — never include it in issue-tracker comments.

## Model selection

Per-role order in `auto` routing (the coordinator's own provider is skipped, so the next candidate takes its place). These are the built-in defaults; the user may override chains in `~/.config/agent-team/models.json` (`TEAM_MODELS_FILE`). Before announcing routing, run `advisor.py ROLE --coordinator <host> --dry-run` to see the effective order without calling any provider:

| Role | 1st | 2nd | 3rd | 4th |
|---|---|---|---|---|
| `qa` | OpenCode `nvidia/nvidia/nemotron-3-ultra-550b-a55b` | Antigravity `gemini-4-hydrogen-low` | Claude Code `sonnet` | Codex (configured model) |
| `research --small` | OpenCode `nvidia/nvidia/nemotron-3-ultra-550b-a55b` | Antigravity `gemini-4-carbon-medium` | Claude Code `sonnet` | Codex (configured model) |
| `research` (standard) | Antigravity `gemini-4-carbon-medium` | Claude Code `sonnet` | Codex (configured model) | — |
| `implement --small` | OpenCode `nvidia/nvidia/nemotron-3-ultra-550b-a55b` | Antigravity `gemini-4-neon-medium` | Claude Code `sonnet` | Codex (configured model) |
| `implement` (standard) | Antigravity `gemini-4-neon-medium` | Claude Code `sonnet` | Codex (configured model) | — |
| `db-administrator` | Antigravity `gemini-4-neon-medium` | Claude Code `sonnet` | Codex (configured model) | ? |
| `backend --small` | OpenCode `nvidia/nvidia/nemotron-3-ultra-550b-a55b` | Antigravity `gemini-4-neon-medium` | Claude Code `sonnet` | Codex (configured model) |
| `backend` (standard) | Antigravity `gemini-4-neon-medium` | Claude Code `sonnet` | Codex (configured model) | — |
| `frontend --small` | OpenCode `nvidia/nvidia/nemotron-3-ultra-550b-a55b` | Claude Code `sonnet` | Antigravity `gemini-4-neon-medium` | Codex (configured model) |
| `frontend` (standard) | Claude Code `sonnet` | Antigravity `gemini-4-neon-medium` | Codex (configured model) | — |
| `design` | Claude Code `sonnet` | Antigravity `gemini-4-neon-medium` | Codex (configured model) | — |
| `review` | Claude Code `sonnet` | Antigravity `claude-opus-5-5-medium` | Codex (configured model) | — |
| `architecture` | Antigravity `claude-opus-5-5-high` | Claude Code `opus` | Codex (configured model) | — |

OpenCode advisors call OpenCode Desktop's v2 stateless endpoint (`opencode-cli`, avoiding stale global npm binaries) with `TEAM_OPENCODE_MODEL` / `TEAM_NVIDIA_MODEL` (default `nvidia/nemotron-3-ultra-550b-a55b`). Codex advisors run `codex exec` read-only and ephemeral in a temp folder with user config ignored (no MCP connectors); the model comes from `TEAM_CODEX_MODEL` or `~/.codex/config.toml`. For explicit Antigravity Opus requests use `architecture` or `review` with `--provider antigravity`. Report the actual host and model. Keep direct paid API fallback Sonnet-only.
