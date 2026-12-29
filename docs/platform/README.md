# Agent platform: design records

Mission Control is becoming an open-source, local-first platform for planning, running, watching and improving multi-agent work. The build plan lives locally in `.agents/plans/local-agent-platform/`, and the UI concept is a 21-screen dark design canvas.

## Phase 0 (foundations)
| Doc | What it settles | Status |
|---|---|---|
| [phase-0-engines.md](phase-0-engines.md) | What each engine supports on this machine, plus provider terms (Claude subscription only through connected Claude Code) | Findings |
| [adr-001-event-schema.md](adr-001-event-schema.md) | The one event log every screen is built from | Proposed |
| [adr-002-engine-adapter.md](adr-002-engine-adapter.md) | How MC drives Claude, Codex, OpenCode and ACP agents | Proposed |
| [adr-003-agent-definition.md](adr-003-agent-definition.md) | The agent file format and how project overrides merge | Proposed |
| [adr-004-mcp-tools.md](adr-004-mcp-tools.md) | `team_plan`, `delegate`, `report`, `wait`, `ask_user`, `notebook`, `approve` | Proposed |
| [storage-schema.md](storage-schema.md) | SQLite (`node:sqlite`) schema, migrations, retention, concurrency | Proposed |

Phase 0 is done once the user accepts these records and the pending decisions are answered.
