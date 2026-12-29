# ADR-004: MC's MCP tools (team rules inside any engine)

Status: Accepted (2026-12-29)

## Decision
MC runs one local MCP server (Streamable HTTP on 127.0.0.1, a token per run or per connected chat). Each connected chat (Claude Code, T3) and each agent MC starts gets its tools, which makes the team rules hold in every tool.

| Tool | Who calls it | Input | Result |
|---|---|---|---|
| `team_plan` | coordinator | `task`, `members[]` (`type`, `size`, `why`), `budgetUsd` | `{ planId, status: "pending" }`; the user approves in MC |
| `wait` | anyone | `id` (a plan, handoff or question), `timeoutSec` ≤ 600 | current status; returns early when it changes |
| `delegate` | coordinator (and agents if the plan allows) | `agentType`, `brief` (`goal`, `acceptance`, `paths[]`, `constraints[]`, `inputs[]`), `size?` | `{ instance, handoffId, status: "started" \| "reused" \| "queued" }` |
| `report` | delegated agent | `handoffId`, `summary` (≤ 500 tokens), `artifacts[]`, `openQuestions[]` | `{ ok }` |
| `ask_user` | anyone | `question`, `options[]?` | `{ questionId }` (then `wait`) |
| `notebook_read` / `notebook_append` | anyone in the task | `section` (plan, decisions or progress), `text` | notebook content / `{ ok }` |
| `approve` | engines (Claude's `--permission-prompt-tool`) | `tool`, `input` | `{ behavior: "allow" \| "deny", message? }`, after the user answers |

## Rules
- **`delegate` enforces the dispatcher.**
  - It allows one live instance per `agentType` per task: it reuses an idle instance and queues work for a busy one.
  - A spawned instance takes its size from the subtask.
  - An agent type that is not in the approved plan returns `{ status: "needs_approval" }` and creates an approval card.
- **Long-running calls** never block the MCP request for more than 10 minutes: callers use `wait`.
- **Every call is recorded** as an ADR-001 event, so a connected chat's delegation shows in Live.
- **Delegation that skips MC** is detected when an observer sees a native subagent without a matching `delegate` call. It produces `warning: delegation.outside_mc`; MC cannot block it.
- **No secrets in tool results;** briefs are redacted like events.

## Consequences
- **Connector install** = add this MCP server to Claude Code and T3, add the approval hook (Claude Code `PreToolUse` → `approve`), and add a rules block telling coordinators to use `delegate`.
- **Works without MC-run engines:** a connected Claude Code chat using its own subscription gets the full team workflow, and MC-run agents use each CLI's own login (phase-0-engines.md).
