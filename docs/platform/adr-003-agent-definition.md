# ADR-003: Agent definition and project overrides

Status: Accepted (2026-12-29)

## Decision
An agent (= a role) is a Markdown file with YAML frontmatter, so it reads like a native agent file and can be reviewed in git.

- Global agents: `~/.config/agent-team/agents/<name>.md`
- Project override: `<repo>/.agents/agents/<name>.md` (kind: override), committed with the project if the team wants
- Built-in agents are generated from `skills/team-*` plus `models.json` (`custom_roles`, `role_options`). Editing one writes a global file, and **Reset to default** removes it.

```markdown
---
name: db-migrator
kind: agent            # or: override
description: Writes and checks database migrations, with a down migration every time
skills: [team-db-administrator, team-qa]
tools:
  allow: [Read, Grep, Edit, "Bash(npx prisma migrate *)", "Bash(npm test *)"]
  deny: ["Bash(git push *)", WebFetch, WebSearch]
  mcp: [postgres-readonly]
models:                # first available wins; the router adds quota and size
  - { engine: claude, model: sonnet, auth: [api_key] }
  - { engine: codex, model: gpt-6.2, auth: [subscription, api_key] }
  - { engine: opencode, model: nvidia/nemotron, auth: [api_key] }
small: { engine: opencode, model: nvidia/nemotron }
hosts: [claude-code, opencode, t3]     # where native agent files are written
memory: { budgetTokens: 1500 }
---
You own schema changes for this repo. Always write a down migration and a test that runs both.
```

## Merge rules (global + project override)
| Field | Override effect |
|---|---|
| `description` | replaces the global value |
| body (instructions) | **appended** under "In this project" |
| `skills` | union |
| `tools.deny` | union (an override can always block more) |
| `tools.allow` | **can only narrow**. Widening needs `tools.allowExtra`, and saving it shows an approval card |
| `models`, `small` | replace the global chain |
| `hosts`, `memory` | replace |

## Rules
- **Agent names** follow `[a-z0-9][a-z0-9-]{0,63}` and are unique across global agents. An override must name an existing global agent.
- **The resolved agent** (global merged with the override) is what goes into `RunSpec` (ADR-002), the team plan and the native file writers.
- **Writing native files** (`.claude/agents/<name>.md`, OpenCode agent files) always shows a diff and records Undo through `changes.mjs`.
- **Versions:** every saved change creates a version (`v7: from a lesson`, `v6: by you`) for the instruction history.

## Consequences
- **Existing setups keep working:** today's `advisor.py <role>` reads the same resolved agents through a compatibility shim.
- **One concept:** "roles" disappear from the UI; Routing becomes the agent's model chain.
