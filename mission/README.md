# Agent Mission Control

Use Node 24 with npm. From the repository root run `npm --prefix mission ci && npm --prefix mission start` on a fresh checkout (PowerShell 5 users can run the two commands separately). After setup use **npm --prefix mission start**. Visit http://127.0.0.1:4178 and stop with Ctrl+C. MISSION_PORT overrides the port. Installation downloads packages. The running dashboard needs no network service or agent credentials.

## Layout

The dashboard is kept deliberately simple: five pages, and two tabs per session.

- **Top bar:** **Sessions · Tickets · Skills · Models · Advisors**, the Live indicator (amber "Reconnecting…" if the local server stops answering) and the **Needs attention** bell. The bell shows how many items are open (`2!` when something is waiting on you) and opens a drawer with all of them. A banner also appears above the page while an item is waiting on you.
- **Session list (left):** search (Ctrl+K jumps to it) and sessions grouped Today / Yesterday / This week / Older. The dot shows the state: green pulse = activity in the last 2 minutes, orange = waiting on you, red = a problem from Needs attention, grey = idle. ↑/↓ move between sessions. Below 1100px the list becomes a drawer opened with ☰.
- **Session page:** title, state, ticket chips, project, model and start time, with Rename. A summary strip (tasks, run time, tokens, errors; unknown values are left out) sits above two tabs. ←/→ switch tabs, and the last tab you chose is remembered.
  - **Overview:** this session's attention items, its subagents, **Skill tips** (see [Skill tips](#skill-tips)), a **Model tip** when the session did light work on a big model (see [Model right-sizing](#model-right-sizing)) and the latest 10 runs. Select a run for its details.
  - **Activity:** the event stream with search. Selecting the Errors count opens it filtered to errors.
- **Skills page:** see [Skill suggestions](#skill-suggestions) and [Skill tips](#skill-tips). **Your skills** lists installed skills once each, with search and usage counts (skill calls plus advisor calls). Select one for its page (`#skill:<name>`): the instructions rendered (or the raw `SKILL.md`), extra frontmatter fields, related tips, usage over 90 days with links to recent sessions, its advisor models when it is an advisor skill, and where it is installed for each host with copyable paths. A newly added skill is pinned to the top and marked New.
- **Models page:** see [Model right-sizing](#model-right-sizing).
- **Advisors page:** for each advisor skill (`team-qa`, `team-scout`, …) the ordered list of provider + model that `advisor.py` tries. Number 1 is tried first; the rest are fallbacks when it fails or hits a usage limit. Change a provider or model (empty = the provider's default), reorder with ↑/↓, add or remove fallbacks, then **Save**. This writes `~/.config/agent-team/models.json` (or `TEAM_MODELS_FILE`), which new advisor calls use straight away; **Reset to defaults** deletes it. **Default models** sets the Codex model used when a step leaves it empty and the OpenCode model for small tasks.
- Colours, type sizes and spacing come from CSS variables at the end of `style.css`.

The initial view pins the most recently started T3 conversation, falling back to the newest local record. The URL fragment keeps the selection across reloads and can be bookmarked (`#skills`, `#skill:<name>`, `#models`, `#advisors`, `#ticket:KEY` or a session key). Rename saves a browser-local nickname, leaving the provider record untouched. CLI files and T3 conversations may represent the same work and are kept separate. The server keeps polling while the page is connected.

## Skill suggestions

**Suggested for you** looks for step sequences your agents repeat across at least 3 sessions in the last 90 days. A step is a shell command reduced to program + subcommand (`dotnet test`, never its arguments), a skill call, a subagent type, or a connector (MCP) tool name. Host bookkeeping tools (T3, the desktop app's plan/wrap-up tools, artifact publishing) are ignored.

Before showing them, the list is cleaned up, and the hidden counts are shown under the list:

- **git-only:** every step is git. Agents already do these without a skill.
- **single-tool:** one build tool, alone or with git (for example `dotnet build → dotnet test → git commit`), or browser-automation clicks alone. A skill, subagent or connector step counts as its own tool.
- **near-duplicates merged:** the same steps in another order or length are folded into the strongest suggestion ("N similar merged").
- **already covered by your skills:** most steps are named in an installed skill's name or description. **Show covered** lists them with the skill that seems to cover them, and you can still approve one.

Each suggestion has **Approve & add** (creates `~/.agents/skills/<name>/SKILL.md` from the draft and links it for Claude Code and Codex where installed), **Edit first** (change name, description and instructions before approving) and **Dismiss** (hidden in this browser). The drafts are templates with `<fill in arguments>` placeholders, so editing first is usually worth it.

**Ask AI for better ideas** runs your local `claude` or `codex` CLI once (tools disabled, empty temp folder, API keys scrubbed from its environment). It sends only the top step patterns with their counts and your installed skill names and descriptions — no file paths, command arguments, messages or session titles — and asks for up to 3 new skills with full instructions. Ideas that fail the same checks as **Create** or reuse an installed name are dropped. Approve them the same way. Set `MISSION_AI_HINTS=0` to hide the button. `GET /skills/hints` and `POST /skills/ai` return the same data as JSON.

## Skill tips

**Tips for your skills** (Skills page) and **Skill tips** (session Overview) point out where a session skipped an installed skill that fits the work. They use fixed rules over each session's counts from Claude Code and Codex logs:

| Tip | Shown when | Points to |
|---|---|---|
| Database work without … | database or migration files edited without the DB skill | `team-db-administrator` |
| Frontend edits without … | 3+ UI or style files edited without the frontend or design skill | `team-frontend-developer` / `team-designer` |
| Large change without … | 8+ code edits with no planning step | `team-planner` |
| Code edits without test runs | 3+ code edits with no test run | `team-qa` / `team-verifier` |
| Repeated rework loops / Rework without review | 2+ fix-and-recheck cycles, or repeated back-tracking with a failed test | `team-qa`, `team-reviewer` |
| Changes shipped without … | commit, push or PR after edits with no review after the last edit | `team-reviewer` |
| Skills read directly without invoking | a `SKILL.md` was opened as a file instead of invoked (Claude Code) | invoke it as a skill |
| Not used in N days | an installed skill with no recorded use | – |

A tip only appears when the matching skill is installed. Each tip shows its counts, **Copy instruction** (a sentence to paste into a prompt, `CLAUDE.md` or `AGENTS.md`), the sessions it came from (Skills page) and **Dismiss**. A dismissed tip returns when it appears in more sessions than when you dismissed it; **Show N dismissed** brings them all back. Right after the server starts the counts are partial until the log scan finishes, and the card says so.

## Model right-sizing

The **Models** page finds work that a smaller model could have done, over the last 7, 30 or 90 days of Claude Code and Codex logs.

- Each session log and each subagent log is one run. Its model is the one that used the most tokens; its work is counted from tool calls (edits, files touched, commands, subagents started).
- A **main session** is light when it made at most 3 edits in at most 2 files, used at most 25 tool calls, wrote under 20k output tokens and started no subagents (a session that coordinates others keeps its model).
- A **subagent** is light when it only read and searched (40 tool calls or fewer) or made a few small edits. Subagents are grouped by type (`general-purpose`, `Explore`, …).
- Suggestions go one tier down only, by output price: Opus/Fable → Sonnet, GPT-6.3 → GPT-6.2, and Sonnet → Haiku for read-only subagents. The saving reprices the same tokens at the smaller model's list price; a smaller model may need more tokens, so treat it as an upper bound.
- Subagent groups have **Copy instruction** (for example `When you spawn general-purpose subagents for read-only searching, pass model: "haiku".`) to paste into `CLAUDE.md`, or set `model:` in the agent file under `.claude/agents/`. Main-session groups list the sessions; start such work with `/model sonnet` or `codex -m gpt-6.2-sol`.
- A session's Overview shows a **Model tip** when that session is one of the light runs (30-day window).

**Recommended changes** (top of the Models page) turns the findings into fixes you can apply. Each is one small edit to one file, shown exactly before anything is written:

| Change | File | What it writes |
|---|---|---|
| Use a smaller model for light subagents of a type | `~/.claude/CLAUDE.md` | one rule line in a marked "Model choices (added by Mission Control)" block, e.g. `When you spawn general-purpose subagents for read-only searching, pass model: "haiku".` One rule per subagent type; Haiku rules only ever cover read-only searching |
| Same, for a custom agent | `~/.claude/agents/<type>.md` | sets `model:` in its frontmatter (used instead of a rule when the agent file exists) |
| Let Opus hand code reading to a Sonnet subagent | `~/.claude/CLAUDE.md` | a rule to delegate read-only searching to an Explore subagent on Sonnet, for question-only sessions |
| A light Codex profile | `~/.codex/config.toml` | a `[profiles.light]` table with the smaller model; start quick sessions with `codex -p light`. Refused if you already have a `[profiles.light]` |

**Apply…** asks you to confirm the file, then writes it. Applied changes show the date and **Undo**, which removes exactly what was added (or restores the previous `model:`), leaving the rest of the file as it was. Rules you applied earlier stay listed, so they can be undone even if the findings change. Changes take effect in new sessions. Applied changes are recorded in `~/.config/agent-team/mission-applied.json`. `GET /models/fixes`, `POST /models/fixes/apply` and `POST /models/fixes/undo` (`{"id": "...", "days": 30}`) do the same as JSON.

Costs are API-equivalent estimates at the list prices in `usage.mjs` (plus `~/.config/agent-team/prices.json`); on a subscription the gain is usage limits and speed. `GET /models/rightsize?days=30` returns the data as JSON. Numbers grow while the first log pass is still running.

## Ticket view

Open **Tickets** in the top bar, use a ticket button in a session header, or go to `#ticket:KEY` to see everything recorded for one ticket:

- **Sessions:** a session matches when its title names the key, its T3 branch names it, an advisor call filed under it came from that session, or one of its linked PRs names it.
- **Pull requests:** PRs T3 linked, PRs named in the plan folder, and PRs mentioned in matching Claude Code sessions, with state, title and branch when T3 has them. PRs that were only mentioned and whose title and branch don't name the ticket go under "Also mentioned".
- **Advisors:** every `advisor.py` attempt with `--ticket KEY`, by role and model.
- **Timeline:** sessions, advisor attempts, linked PRs and plan file updates, newest first.
- **Plan folder:** `.agents/plans/KEY/` (`progress.md`, `plan.md`, `decisions.md`). It's looked up in T3 workspaces, Claude Code session folders and their parent folders.

Keys look like `ABC-123`. Look-alikes such as `UTF-8` or `SHA-256` are ignored; set `MISSION_NOT_TICKETS` to change that list. `GET /tickets` and `GET /ticket?key=KEY` return the data as JSON.

## Needs attention

The bell in the top bar lists things, across all sessions, that are waiting on you or look broken. It checks every 10 seconds, and the tab title shows the count (with `!` when something is waiting on you).

| Severity | What triggers it | Source |
|---|---|---|
| **Needs you** | A T3 thread waiting for your answer or approval | T3 pending runtime requests |
| **Needs you** | A Claude Code question (`AskUserQuestion`) or plan (`ExitPlanMode`) with no reply, in a session touched in the last 6 hours | Claude Code session files (last 512 KB) |
| **Needs you** | An advisor CLI that isn't signed in, with the exact sign-in command. Clears when that provider next succeeds | Dispatch log, last 24 hours |
| **Problem** | An advisor provider at its usage limit. Clears when it next succeeds | Dispatch log |
| **Problem** | An advisor call where every provider failed | Dispatch log (attempts less than 2 minutes apart count as one call) |
| **Problem** | A T3 thread whose latest run failed in the last 24 hours | T3 runs |
| **Check** | A T3 run still running after 45 minutes | T3 runs |
| **Check** | A Claude Code background command with no result after 30 minutes | Claude Code session files |

Questions T3 already reports aren't repeated from the Claude Code files. **Open** selects the session when it's in the catalog. **Dismiss** hides an item in this browser until something new happens (a new item has a new id). Question text is redacted and shortened. "Check" items are hints: a long run may just be a long task, and a background command may have ended with its session. `GET /attention` returns the same list as JSON.

## Coverage

- Claude Code 2.1.348 reads ~/.claude/projects JSONL (CLAUDE_CONFIG_DIR supported). Tool requests, edit basenames, message metadata and reported output tokens.
- Codex CLI 0.178.0 reads ~/.codex/sessions JSONL (CODEX_HOME supported). Turn IDs, cumulative reported tokens, tool requests and lifecycle events.
- Gemini CLI reads ~/.gemini/tmp/*/chats/session-*.json or JSONL. Fixture tested only. Antigravity 1.5.32 is a separate T3 lane.
- OpenCode 2.5.1 reads ~/.local/share/opencode/opencode.db session_message and session_v2 in read-only mode. Input plus output tokens and cost come from session totals. No calls to its generation API.
- T3 reads ~/.t3/userdata/statev2.sqlite v2 projections for recent runs, items, workspace basename and explicit handoffs. T3 thread IDs identify sessions and run IDs identify tasks. Schemas may change across versions.

GET /events returns the session catalog. GET /events?session=KEY streams snapshots over SSE every two seconds when changed. Events include provider, agentId, sessionId, timestamp (epoch ms), type, status, nullable taskId and parentAgentId, payload and optional usage or links. History comes directly from local stores. No new activity database, hooks or provider configuration changes. The dashboard writes files only when you approve a skill suggestion, save advisor routes or apply a recommended model change, and runs a CLI only when you press **Suggest with AI** (plus the read-only `advisor.py --routing-json` for the Advisors page). Keep the listener local. Host and origin checks restrict browser access, but other processes on your machine can read it. Message and reasoning bodies, raw command lines, arguments and outputs are withheld. Identifiers, tool/model names and file/project basenames are filtered metadata and may still be sensitive.

## Interpretation

Only agents observed in the selected session appear. Activity is inferred from the latest observation for 90 seconds. Idle does not prove a process exited. Tool and file events may be requests, not verified changes. No inferred billing.

The selected window includes one CLI file (last 2 MB and 90 normalized events), up to 180 OpenCode messages, or up to 100 T3 runs and 600 items, capped at 1,200 observations. Partial lines are ignored. Large single-document JSON files may be unavailable. CLI and T3 can both report the same work. Counts are scoped to the selected session. Tasks require IDs. Token counts are the latest available report for the latest provider in this session. Codex duration starts at the first visible turn record. Warnings include unreadable sources.

Run `npm --prefix mission test` for isolated fixtures. With Chrome installed and the server running, `node mission/verify.mjs` checks the navigation, tabs, search, run details, the Skills approve and AI flows (mocked, so no files are written and no CLI runs), a skill detail page, the Models page, Advisors edit/discard (never saved) and the narrow layout. Set BROWSER_CHANNEL=msedge for Edge.
