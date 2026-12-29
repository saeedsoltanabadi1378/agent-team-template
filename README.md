# Agent Team Template

Two things to get more out of your coding agents:

1. **Mission Control** (works for everyone, no setup needed): a local dashboard and report card built from the history Claude Code, Codex, Gemini CLI or OpenCode already keep on your machine (T3 Code too, if you use it; it isn't needed). It shows what shipped and what it cost per model and task, each session's plan and decisions, sessions that went in circles and what would have prevented it, corrections you keep repeating, usage limits coming up, and notifications when an agent is waiting on you. Its analyses, including an optional **Analyze with AI** run through your own Claude Code or Codex CLI, come with **Apply** (and Undo): rules for CLAUDE.md / AGENTS.md, new or improved skills, and advisor routes and small-task models.

   ```bash
   npx agent-team-mission-control           # dashboard
   npx agent-team-mission-control report    # report card in the terminal
   ```

   See [mission/README.md](mission/README.md).

2. **The team workflow** (optional upgrade): a cross-platform (Windows, macOS, Linux), zero-dependency Python 3 template for running a multi-model AI coding workflow across **Antigravity**, **Claude Code**, **Codex**, and **OpenCode** in any repository. Mission Control picks it up when it is installed (advisor routes, team skill tips, routing around usage limits).

## Team workflow quick start (new machine)

> **Full guide: [INSTALL.md](INSTALL.md).** It covers signing in to each host, registering coordinators, agents and models (`~/.config/agent-team/models.json`), project-specific teams, a prompt to let Claude Code, Codex or Antigravity install it for you, and troubleshooting.

No clone needed: the npm package carries the dashboard and the whole team workflow. Needs Node.js 24+ and Python 3.9+ (3.11 recommended).

```bash
npx agent-team-mission-control           # guided Set up page: sign in, install skills, test advisors
npx agent-team-mission-control install   # or terminal only (--dry-run, --hosts codex,claude)
npx agent-team-mission-control doctor    # verify links, rules, CLIs, and optional key status
```

The template is copied to `~/.agents/agent-team-template/` and installed from there. Update with `npx agent-team-mission-control@latest`. Contributors can still `git clone` and run `python3 install.py` (Windows: `python install.py`); see [INSTALL.md](INSTALL.md#3-install-the-template).

`install.py` wires a single canonical copy of all 13 skills into:
- `~/.agents/skills/` (shared root)
- `~/.codex/skills/` (directory junctions on Windows, symlinks on macOS/Linux)
- `~/.claude/skills/` (junctions/symlinks; also watched by OpenCode)
- `~/.gemini/config/skills.json` (Antigravity global skill discovery)

It also idempotently adds a marked `<!-- agent-team:start --> ... <!-- agent-team:end -->` block to each host's global rules file (`~/.codex/AGENTS.md`, `~/.claude/CLAUDE.md`, `~/.gemini/config/AGENTS.md`, `~/.config/opencode/AGENTS.md`) without overwriting your existing personal rules.

Flags: `--copy`, `--replace`, `--no-backup`, `--uninstall`, `--doctor`, `--dry-run`, `--home <dir>`.

## Bootstrap any repository

```bash
python3 init_project.py /path/to/repo          # Windows: python init_project.py C:\path\to\repo
```

`init_project.py`:
- Auto-detects Node.js, .NET, Python, Go, Rust, Flutter, Maven, or Gradle to pre-fill build/test hints.
- Creates `AGENTS.md`, `CLAUDE.md`, and `.agents/skills.json` (skips existing files unless `--force` is passed).
- Adds `.agents/plans/` to `.gitignore` so local plans are never committed.

## Workflow overview

Trigger the workflow in any host opened at a repo root by asking for the **`team`** workflow (e.g. `Use the team workflow to do PROJ-42`).

### Coordinators & advisor routing (`advisor.py`)

Any of the four hosts can coordinate; `auto` routing always skips the coordinator's own provider. The table shows the built-in defaults; override them per role in `~/.config/agent-team/models.json` (or Mission Control → Models → Routing) and check with `advisor.py ROLE --coordinator HOST --dry-run`.

The defaults use OpenCode only for light roles and `--small`, but you can add it to any role's normal chain, at any position:

```json
{ "roles": { "review": [
  { "provider": "opencode", "model": "nvidia/nemotron-3-ultra-550b-a55b" },
  { "provider": "claude", "model": "sonnet" }
] } }
```

`model: null` means `opencode_model`. In auto routing, an OpenCode failure or rate limit moves on to the next step and never counts toward the paid fallback. On a free tier, keep briefs small and sanitized.

| Tier | Role | Routing order (`auto`) | Notes |
|---|---|---|---|
| Light | `qa` | OpenCode (`nvidia/nemotron-3-ultra-550b-a55b`) -> Antigravity -> Claude -> Codex | Automatic; free-tier failures fall back to subscriptions |
| Light | `research --small` | OpenCode (`nvidia/nemotron-3-ultra-550b-a55b`) -> Antigravity -> Claude -> Codex | Opt-in lightweight brief |
| Light | `implement --small` | OpenCode (`nvidia/nemotron-3-ultra-550b-a55b`) -> Antigravity -> Claude -> Codex | Opt-in small shared/full-stack draft |
| Light | `backend --small` | OpenCode (`nvidia/nemotron-3-ultra-550b-a55b`) -> Antigravity -> Claude -> Codex | Opt-in small backend draft |
| Light | `frontend --small` | OpenCode (`nvidia/nemotron-3-ultra-550b-a55b`) -> Claude -> Antigravity -> Codex | Opt-in small frontend draft |
| Standard | `research` | Antigravity -> Claude -> Codex | Subscriptions only |
| Standard | `implement` | Antigravity -> Claude -> Codex | Shared/full-stack draft; subscriptions only |
| Standard | `db-administrator` | Antigravity (`gemini-4-neon-medium`) -> Claude (`sonnet`) -> Codex | Sanitized database advice only |
| Standard | `backend` | Antigravity (`gemini-4-neon-medium`) -> Claude (`sonnet`) -> Codex | Backend draft; subscriptions only |
| Standard | `frontend` | Claude (`sonnet`) -> Antigravity (`gemini-4-neon-medium`) -> Codex | Frontend draft; subscriptions only |
| UI / FE | `design` | Claude (`sonnet`) -> Antigravity (`gemini-4-neon-medium`) -> Codex | Frontend/UI tasks only; skipped on backend-only work |
| Heavy | `review` | Claude (`sonnet`) -> Antigravity (`claude-opus-5-5-medium`) -> Codex | Subscriptions only |
| Deep | `architecture` | Antigravity (`claude-opus-5-5-high`) -> Claude (`opus`) -> Codex | Subscriptions only |

### Included skills (13)

- `team` — coordinator rules + `scripts/advisor.py` + `scripts/paid.py`
- `team-planner` — local plans under `.agents/plans/<KEY>/` + `scripts/plan.py`
- `team-scout`, `team-architect`, `team-designer`, `team-db-administrator`, `team-backend-developer`, `team-frontend-developer`, `team-developer`, `team-qa`, `team-reviewer`, `team-verifier`
- `team-feature-research` — market-wide deep research for a brand-new capability (tools, libraries, SaaS, standards, competitors), then fit to the stack and a proof-of-concept plan. Runs in the coordinator (needs web access); not an `advisor.py` role

### Optional paid API fallback (`paid.py`)

Direct Anthropic API (`claude-sonnet-4-6`) fallback only runs when `--coordinator-exhausted` is passed **and** all non-coordinator paid subscriptions hit usage limits. Store a key securely on any OS with:

```bash
python3 setup_paid_key.py   # Windows DPAPI | macOS Keychain | Linux 0600 file
```

Ledger defaults to `~/.config/agent-team/budget.sqlite3` ($1 reservation; caps: $5/task, $10/day, $100/month in local timezone or `TEAM_BUDGET_TZ_OFFSET`). Override via `TEAM_API_BUDGET_DB`.

### Mandatory completion report

Every completed task (solo or delegated) ends its chat reply — and updates `.agents/plans/<id>/progress.md` when a plan exists — with an **Agents & models** table listing actual host, model, outcome, and work done. Never include agent/model attribution in issue-tracker comments.

## Database work

The installed host rules assign all database work to a native worker using `team-db-administrator`, including standalone reads, writes, ORM changes, migrations and database-backed tests. For mixed tasks, application developers use the DBA's verified results and contracts. If no worker or connection is available, the database step pauses. The optional `db-administrator` advisor only drafts from sanitized input. This routing is enforced through agent instructions, not database permissions.

## Environment variable overrides

- `TEAM_COORDINATOR` — explicit coordinator host (`antigravity`, `claude`, `codex`, `opencode`)
- `TEAM_MODELS_FILE` — model registry path (default `~/.config/agent-team/models.json`; see [INSTALL.md](INSTALL.md#8-register-models) and `templates/models.example.json`)
- `TEAM_CODEX_MODEL`, `TEAM_OPENCODE_MODEL`, `TEAM_NVIDIA_MODEL` — model overrides
- `TEAM_AGY_BIN`, `TEAM_CLAUDE_BIN`, `TEAM_CODEX_BIN`, `TEAM_OPENCODE_BIN` — custom CLI binary paths
- `TEAM_API_BUDGET_DB`, `TEAM_BUDGET_TZ_OFFSET` — budget ledger path and UTC hour offset
- `TEAM_ANTHROPIC_API_KEY`, `TEAM_ANTHROPIC_KEY_FILE` — optional API key overrides

## Tests

```bash
python3 -m unittest discover -s tests -v
```

## Agent Mission Control

[Launch the optional local dashboard](mission/README.md) for read-only session monitoring.
