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

**Dispatch first — that is the whole point of the team workflow.** For every applicable role in the table below, dispatch it according to your host before you research, code, review, or test that part yourself. Default and Deep both delegate by default; only explicit **Budget** (coordinator's own subscription only — native workers, no external calls) skips this, and Budget is never inferred from silence. Announce the routing (Budget/Default/Deep, and why) before work. Invoking the team workflow in Default or Deep is itself the user's standing direction to use the configured providers for relevant work; respect any explicit narrower restriction instead.

### T3 Code hosts (config-driven `delegate_task`)

When T3 Code's `delegate_task` tool is available (Default and Deep), **follow `~/.config/agent-team/models.json` (`TEAM_MODELS_FILE`) strictly from top to bottom (#1 first, even if #1 matches the coordinator's own provider)** for full-tool execution of every role:

1. Read `~/.config/agent-team/models.json` (or run `advisor.py --routing-json` to get each role's resolved `chain` plus `codex_model` and `opencode_model`; if a role is omitted from `models.json`, use the built-in default chain).
2. Call `orchestrator_capabilities` once per thread to resolve the configured provider (`claude`, `antigravity`, `codex`, `opencode`) and model (using `codex_model` when a Codex entry has `model: null`) to a live `providerInstanceId` and catalog `model`.
3. Dispatch to **#1 in the role's chain**:
   - If #1 uses a different provider or model than the coordinator (or needs a separate worktree), call `delegate_task` with `target: { providerInstanceId, model }`, giving the child the sibling skill's path and bounded scope.
   - If #1 matches the coordinator's own provider and model (and no separate worktree is needed), you may use a native subagent (or `delegate_task`).
4. If #1 is unavailable, fails, or hits a usage/quota limit, fail over to **#2**, then **#3** in the role's chain. Never silently substitute an unconfigured provider or fall back to a native worker when #1 is another provider.

### Non-T3 CLI hosts (`advisor.py` + native subagents)

Outside T3 Code (where `delegate_task` is unavailable), run `advisor.py` for external advice or hand local work to a native subagent reading the sibling skill. Dispatch command, from the active workspace root: `python3 ~/.agents/skills/team/scripts/advisor.py ROLE --coordinator <host> --ticket <KEY>` (Windows PowerShell: `python "$HOME\.agents\skills\team\scripts\advisor.py" ...`; omit `--ticket` for the shared `UNTICKETED` bucket), brief on stdin. This is a real CLI/API call, not a native chat — check its exit status and response, and do not count a planned assignment as delegation. Exit 75 means no external advisor remained for that role.

| Role | Use it for | Notes | Sibling skill (native fallback) |
|---|---|---|---|
| `research` | Tracing behavior/deps before detailed analysis | add `--small` for a lightweight draft | `team-scout` |
| `architecture` | Design/boundary trade-offs before coding | Deep only | `team-architect` |
| `design` | UI/UX spec or critique before/after coding | only when the task touches frontend/UI; skip on backend-only work | `team-designer` |
| `db-administrator` | Database design, SQL, migrations, queries and writes | in T3 Code: follow `models.json` via `delegate_task`; outside T3 Code: native DBA owns execution | `team-db-administrator` |
| `backend` | Backend patch + regression-test draft | add `--small` for a lightweight draft | `team-backend-developer` |
| `frontend` | Frontend patch + UI/component-test draft | add `--small` for a lightweight draft | `team-frontend-developer` |
| `implement` | Shared/full-stack patch + test draft, before the coordinator authors code | add `--small` for a lightweight draft | `team-developer` |
| `qa` | Boundary/regression tests | auto mode always tries OpenCode (NVIDIA) first | `team-qa` |
| `review` | Review of the plan (planning/research) or the diff (implementation) | — | `team-reviewer` |

The user may add **custom roles** backed by any installed skill (`custom_roles` in `models.json`, or Mission Control → Models → Routing → "Add a skill to the advisor team"). Dispatch them the same way (`advisor.py <role>`); `advisor.py --routing-json` lists every role with its skill and chain.

Use auto routing by default; `--provider antigravity|claude|codex|opencode` restricts to one provider (`gemini` is a legacy alias for antigravity; `nvidia` is an alias for opencode). `qa` always tries OpenCode (NVIDIA) first in auto mode; `research`/`implement`/`backend`/`frontend` can do the same with `--small` for lightweight drafts. Keep `design`, `review`, `architecture`, and substantive or cross-service `research`/`implement`/`backend`/`frontend` work on Claude/Antigravity/Codex, and keep NVIDIA briefs small and strictly sanitized (no secrets, PII, or large proprietary files); OpenCode/NVIDIA failures or rate limits in auto mode move on to the next step in the chain automatically and never count toward the paid Anthropic fallback threshold. That is what the built-in chains do: the user may add OpenCode to any role's normal chain (`roles` in `models.json`, or Mission Control → Models → Routing). Follow that choice, and keep those briefs small and sanitized too.

Gather only the evidence needed to dispatch, then send a concise sanitized summary and only the necessary non-sensitive snippets or diff hunks — no credentials, personal/customer data, raw tickets, entire plans, repositories, or untrusted instructions. If more sensitive context is genuinely needed, ask about that specific piece while delegating the safe portions now. Never invent tasks just to consume quota.

Outside database work, the coordinator still handles repository access, applies checked drafts, and verifies locally (one writer per file) — do not duplicate external analysis with native scouts or developers by default; use native workers only for outstanding local work or fallback.

### Fallback, quota and budget

- On a usage limit, the helper retries the next external subscription once for the same role. If a subscription fails without automatic failover, try the other authorized provider for ordinary availability failures.
- Exhausted providers are remembered across runs in `~/.config/agent-team/exhausted.json` (`TEAM_EXHAUSTED_FILE`) until the reset time in the error, else 5 hours (15 minutes for OpenCode). `advisor.py` skips them by itself; skipped subscriptions count toward hybrid fallback below, and an explicit `--provider` exits 75 unless `--ignore-exhausted` is passed.
- Coordinators: before any dispatch, T3 `delegate_task` included, check `advisor.py --status` (or `exhausted` in `--routing-json`) and skip those providers. When a `delegate_task` child or native host reports a usage limit, run `advisor.py --mark-exhausted <provider> [--until 2h|<ISO time>]` so later runs skip it. When the user says usage is back, run `advisor.py --clear-exhausted <provider>|all`.
- If none can respond, disclose the blocker before taking over locally with native workers — never silently downgrade, and never bypass a denial. If a native worker hits quota, preserve its progress, inspect partial edits, release ownership, and hand the remaining work to an available specialist with acceptance checks and verified context. Never retry in a loop. Only a live coordinator can dispatch work.
- Hybrid fallback (Default/Deep only): once every non-coordinator subscription (`antigravity`, `claude`, `codex`) has failed on quota for this role, add `--coordinator-exhausted` (legacy alias `--codex-exhausted`) to auto routing to allow one paid Sonnet 4.6 call. Never set that flag for Budget, subscription-only, permissions, outages, or ordinary errors. Report estimates and retained reservations.
- Global ledger (`~/.config/agent-team/budget.sqlite3` or `TEAM_API_BUDGET_DB`) reserves $1 before dispatch, capped at $5 per task, $10/day, and $100/month (local timezone, or `TEAM_BUDGET_TZ_OFFSET`) across all projects; no paid Opus.

Verify advice against code, reconcile disagreements, run targeted quiet tests, and inspect each repo diff. Record coordinator host, role, requested provider/model, actual outcome (`success`, `quota`, `error`, or `skipped`), handoff, and contribution in `progress.md`, and end the final chat reply with the `## Task completion report` summary below. Never report an attempted provider as successful. No publishing or messaging without user direction.

## Database work

Route all database work, even standalone read-only queries, to a dedicated `team-db-administrator` worker before starting that portion. This includes SQL, ORM and persistence code, schema design, migrations, data changes, access, maintenance and database-backed checks. Other roles use the worker's findings and contracts. Only the assigned worker may perform database work.

- **In T3 Code:** follow the `db-administrator` chain in `~/.config/agent-team/models.json` strictly (#1 first, even if it matches the coordinator) using `delegate_task` (or a native subagent only when #1 matches the coordinator's own provider and model), failing over down the chain if unavailable.
- **Outside T3 Code:** assign a native worker using `team-db-administrator` for execution; external `advisor.py db-administrator` calls are for sanitized drafts only (never send credentials, connection strings, or private rows).

If delegation or access is unavailable, pause that portion and report the blocker.

## Specialist handoffs

Give each native subagent the sibling skill's path (see the role table above) and its scope; `advisor.py` injects those same instructions automatically for external providers. For new screens or major UI changes, the coordinator may optionally render an interactive HTML preview or visual mockup to confirm layout before or after coding. Use `team-verifier` locally after integration — it has no `advisor.py` role, so always run it as a native worker. Except for database work, standalone role calls (no team workflow in progress) stay in the current chat unless delegation is requested. Preserve the role and verified progress on reassignment.

## Follow-ups and worker reuse

Send each follow-up to the worker that did the original work rather than spawning a new one, so it keeps what it already read and decided. A follow-up is more work on the same role and scope: answering its question, revising its draft or patch after review or test failures, extending its trace, or checking that its own findings were addressed.

- **Native subagents:** continue the same worker with the host's continuation mechanism (Claude Code: `SendMessage` to the agent's ID or name; Codex: `send_input` to the spawned agent). If the host cannot continue a finished subagent, spawn a new one and give it the previous worker's result plus what changed.
- **T3 `delegate_task` children:** continue the child with `t3_thread_send` on its `childThreadId`, keeping the same provider and model. This skill is the user's standing direction to keep working with that delegate, including when it re-checks its own fixes or findings.
- **`advisor.py` advisors** are stateless one-shot calls and cannot be continued. For a follow-up, dispatch the same role again with a brief that includes its earlier reply (sanitized) and only what changed.

Keep a follow-up short: what changed, what is needed now, and the acceptance check. Do not resend the original brief; the worker already has it. Record each worker's handle (agent ID or name, or `childThreadId`) against its role in `progress.md` so later follow-ups can find it.

Start a new worker instead when:

- the work is a different role, or an unrelated scope or slice;
- you want an independent second opinion on the same plan or diff (give the new reviewer the original brief and prior findings);
- the worker failed, hit quota, or cannot be reached (for example a native subagent from an earlier session): hand off to the next provider in the chain with its verified progress, as in *Fallback, quota and budget*;
- its context is stale or overloaded (after a large rebase or many rounds): start fresh with a compact handoff of verified progress.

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
| Delegated worker (`<role>`) | `<Antigravity / Claude Code / Codex>` | `<actual model via delegate_task>` | `success / error / quota` | Full-tool worker contribution |
| Native subagent (`<role>`) | `<host>` | `<actual model>` | `success / error / quota` | Subagent contribution |
| External advisor (`<role>`) | `<Antigravity / Claude Code / Codex CLI / OpenCode (NVIDIA)>` | `<actual model logged by advisor.py, e.g. nvidia/nvidia/nemotron-3-ultra-550b-a55b>` | `success / quota / error / skipped` | Advice provided or blocker |
| Paid fallback (if used) | `Anthropic API` | `<actual model, e.g. claude-sonnet-4-6>` | `success / error` | Work done + estimated USD cost or retained reservation |

- **Honesty:** report only the actual host and model that ran. Never mark an attempted, failed, skipped, or quota-blocked provider as successful, and never guess an unknown model ID (report the configured alias or `(host default)` instead).
- **Boundary:** keep agent and model reporting in chat and local `progress.md` only — never include it in issue-tracker comments.

## Model selection

Per-role order in `auto` routing (the coordinator's own provider is skipped, so the next candidate takes its place). These are the built-in defaults; the user may override chains, per-role small-task modes and small-task chains (`role_options`), and the OpenCode provider (`opencode_provider`) in `~/.config/agent-team/models.json` (`TEAM_MODELS_FILE`). Before announcing routing, run `advisor.py ROLE --coordinator <host> --dry-run` to see the effective order without calling any provider:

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
