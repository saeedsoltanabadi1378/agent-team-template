# Agent Mission Control

See how your coding agents are really doing, from the history they already keep on your machine: what shipped and what it cost, which sessions went in circles and why, corrections you keep repeating (turned into rules), usage limits coming up, and a notification when an agent is waiting on you. Works with Claude Code, Codex, Gemini CLI, OpenCode and T3 Code. No setup, no account, nothing uploaded.

## Quick start

Needs Node.js 24 or newer.

```bash
npx agent-mission-control           # opens the dashboard at http://127.0.0.1:4178
npx agent-mission-control report    # your report card in the terminal (--days 7|30|90, --json)
```

Options: `--port 4179` (or `MISSION_PORT`), `--no-open`. Stop with Ctrl+C. The first pass over your logs can take a minute; numbers fill in while it runs.

From a checkout of this repository: `npm --prefix mission ci`, then `npm --prefix mission start` (PowerShell 5 users can run the two commands separately). Visit http://127.0.0.1:4178. `npm --prefix mission run report` prints the report card. The running dashboard needs no network service or agent credentials; it only sends anything if you set up phone or webhook notifications.

## Layout

The dashboard is kept deliberately simple: six pages, and two tabs per session.

- **Sidebar:** **Monitor** (**Report · Sessions · Tickets**) and **Optimize** (**Skills · Models · Advisors**), then the Live indicator (amber "Reconnecting…" if the local server stops answering), the **Needs attention** bell and **Settings** (gear). **Advisors** only shows when the team workflow's `advisor.py` is installed. The bell shows how many items are open (`2!` when something is waiting on you) and opens a drawer with all of them. A banner also appears above the page while an item is waiting on you. The sidebar collapses to icons (your choice is remembered); below 1100px it is always icons, and between 760px and 1100px its button opens the full one over the page.
- **Session list (beside the sidebar):** an **All / CLI / T3** source filter, search (Ctrl+K jumps to it) and sessions grouped Today / Yesterday / This week / Older. The dot shows the state: green pulse = activity in the last 2 minutes, orange = waiting on you, red = a problem from Needs attention, grey = idle. ↑/↓ move between sessions. Below 900px the list becomes a drawer opened with the button next to the page title.
- **Session page:** title, state, ticket chips, project, model and start time, with Rename. A summary strip (tasks, run time, tokens, errors; unknown values are left out) sits above two tabs. ←/→ switch tabs, and the last tab you chose is remembered.
  - **Overview:** this session's attention items, its subagents, **Skill tips** (see [Skill tips](#skill-tips)), a **Model tip** when the session did light work on a big model (see [Model right-sizing](#model-right-sizing)) and the latest 10 runs. Select a run for its details.
  - **Activity:** the event stream with search. Selecting the Errors count opens it filtered to errors.
- **Skills page:** see [Skill suggestions](#skill-suggestions) and [Skill tips](#skill-tips). **Your skills** lists installed skills once each, with search and usage counts (skill calls plus advisor calls). Select one for its page (`#skill:<name>`): the instructions rendered (or the raw `SKILL.md`), extra frontmatter fields, related tips, usage over 90 days with links to recent sessions, its advisor models when it is an advisor skill, and where it is installed for each host with copyable paths. A newly added skill is pinned to the top and marked New.
- **Models page:** see [Model right-sizing](#model-right-sizing).
- **Advisors page:** for each advisor skill (`team-qa`, `team-scout`, …) the ordered list of provider + model that `advisor.py` tries. Number 1 is tried first; the rest are fallbacks when it fails or hits a usage limit. Change a provider or model (empty = the provider's default), reorder with ↑/↓, add or remove fallbacks, then **Save**. This writes `~/.config/agent-team/models.json` (or `TEAM_MODELS_FILE`), which new advisor calls use straight away; **Reset to defaults** deletes it. **Default models** sets the Codex model used when a step leaves it empty and the OpenCode model for small tasks.
- **Set up page** (`#setup`; `npm --prefix mission run setup` opens it). This is the first-run page. It is opened automatically on a machine where the team skills aren't installed yet, and is listed in the sidebar until setup is finished; after that, Settings → **Open setup** brings it back. Its steps:
  1. **This computer** checks for Python, Git and Node.
  2. **Agent CLIs** finds Claude Code, Codex, Antigravity (`agy`) and OpenCode, with their version and sign-in state: `claude auth status`, `codex login status`, `agy usage`, `opencode auth list`. Only yes/no and the sign-in method are kept, never the account. A missing CLI gets its install command. **Sign in** asks first, then opens a terminal window running that CLI's own login and re-checks every 3 seconds until it's signed in.
  3. **Install skills and rules** runs `install.py --hosts …` for the hosts you tick. The CLIs that were found are ticked by default. **Preview changes** runs `--dry-run` first, and if a skill folder already exists you're offered `--replace`, which backs it up.
  4. **Advisor routes** removes providers that aren't signed in from each role's chain and writes `models.json`. The previous file is kept as `models.json.bak`.
  5. **Your main host** runs `advisor.py review --dry-run` for the coordinator you pick, plus one optional real call, which it confirms first.
  6. **Extras** covers Learn from my corrections, `init_project.py` for a repository (preview, then apply) and the paid fallback key. The key is passed to `setup_paid_key.py --stdin` and never shown again.

  All commands are fixed programs with fixed arguments.
- Colours, type sizes and spacing come from CSS variables at the top of `style.css`.

The initial view is the **Report** (`#report`). **Sessions** opens the last session you looked at, else the most recently started T3 conversation, falling back to the newest local record. The URL fragment keeps the selection across reloads and can be bookmarked (`#report`, `#skills`, `#skill:<name>`, `#models`, `#advisors`, `#ticket:KEY` or a session key). Rename saves a browser-local nickname, leaving the provider record untouched. CLI files and T3 conversations may represent the same work and are kept separate. The server keeps polling while the page is connected.

## Report

The home page answers one question: is the time and money you put into coding agents turning into shipped work? Pick 7, 30 or 90 days. A session counts when its last real activity falls in the window (log files touched later, for example by a title update, don't count).

- **Summary:** share of code-changing sessions that shipped, cost per shipped session, sessions that went sideways (and roughly what they spent after things went wrong), and what smaller models could have saved (from [Model right-sizing](#model-right-sizing)).
- **Outcomes:** every session gets one outcome. Sessions without code changes (questions, research, reviews) are left out of the rates.

| Outcome | Means |
|---|---|
| Merged | A commit it made is on the default branch (also after a squash merge that kept the commit's subject), or it ran `gh pr merge` |
| Shipped | It committed, pushed or opened a PR |
| Reverted | A commit it made was reverted later (`Revert "…"` or "This reverts commit …") |
| Tested, not committed | It changed code and its last test run passed |
| Unfinished | It changed code but neither committed nor ended on a passing test |

  Commits are matched to a session by time (from a minute before it started to two minutes after its last activity) in the repository it worked in, and only for sessions that ran `git commit` or `git push`. Mission Control runs `git log` and `git rev-list` locally for that; nothing else touches your repositories.
- **What gets shipped:** ship rate, reverts and cost per shipped session by model, kind of task (database, frontend, docs, code), agent and skill used. Groups need 2 or more sessions.
- **Usage limits:** see [Usage limits](#usage-limits).
- **Sessions that went sideways:** see below.
- **Learned rules:** see [Learned rules](#learned-rules).
- **Skill tips:** the top three from the Skills page.

`npx agent-mission-control report` prints the same report card in a terminal. `GET /report?days=30` returns it as JSON.

### Sessions that went sideways

| Signal | Shown when |
|---|---|
| Failing test loop | 3 or more failing test or build runs in a row, with edits in between |
| Churn | One code file edited 8 or more times (docs and plan files don't count) |
| Spent, nothing shipped | $5 or more (API-equivalent) on a session that changed code and ended unfinished |
| Stopped by you | You interrupted the agent 2 or more times |
| Tool errors | 10 or more failed tool calls, a quarter or more of all calls |

Each one shows where it went wrong (minutes into the session), roughly what was spent after that point (by share of actions taken after it, an estimate), and what to do differently next time.

### Learned rules

When you correct an agent the same way in two or more sessions ("no, use pnpm", "don't touch the lockfile", "always run the linter first"), Mission Control drafts a one-line rule for it. You edit the draft, pick where it goes (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, or the project's `CLAUDE.md` / `AGENTS.md` when every correction came from one project) and press **Add rule**. Rules go in a marked "Learned from your corrections (added by Mission Control)" block; **Undo** removes exactly that line. Applied rules are recorded in `~/.config/agent-team/mission-learned.json`.

Only standing preferences become rules (messages with "don't", "never", "always", "instead of", "stop", "no need to" and similar). One-off redirects such as "no, for now do the handover" are skipped.

This reads your own messages in the agent logs, so it is **off until you turn it on** (on the Report page, or **Learn from my corrections** in Settings). Until then the Report only says how many repeated corrections it found, without any text. The text never leaves your machine.

## Usage limits

Mission Control forecasts when a provider will hit its usage limit, and shows it on the Report and as a **Check** item in Needs attention.

- **Codex** reports its own limits (`rate_limits` in its session logs: percent used and reset time for the 5-hour and weekly windows). The forecast projects the percentage at the current pace: the last hour for the 5-hour window, the average since the window opened for the weekly one. It warns once 40% (5-hour) or 25% (weekly) is used and the projection runs out before the reset.
- **Claude Code** reports nothing until a limit is hit ("You've hit your session limit · resets 4pm"). Mission Control learns from those hits: the API-equivalent spend in the 5 hours (or 7 days, for weekly limits) before each past hit is that window's budget. The forecast compares the current window to the median of those, at the last hour's pace. Its confidence grows with the number of past hits.

**Route … off Claude until it resets** (shown when you use the team workflow) moves every advisor role that tries that provider first to its fallbacks, by rewriting `~/.config/agent-team/models.json`. The previous file is kept, and the routes are restored automatically after the reset (or with **Restore now**). If you edited `models.json` in between, it is left as you made it. With **Auto-route advisors around limits** on in Settings, this happens on its own when a provider is about to run out within 2 hours. State is in `~/.config/agent-team/mission-route.json`.

## Notifications

So you don't have to watch the dashboard: while Mission Control is running, new Needs-attention items are sent as notifications. Items already open when it starts are not sent.

- **Desktop:** on by default. Windows toast (PowerShell), macOS Notification Center (`osascript`), Linux `notify-send`.
- **Phone:** paste an [ntfy](https://ntfy.sh) topic URL (pick a hard-to-guess topic name) and install the ntfy app.
- **Slack or Discord:** paste an incoming-webhook URL.
- **What:** an agent is waiting on you (on), usage limit ahead (on), problems such as failed runs (off).

Phone and webhook messages carry only the item's title, for example "Needs you: Waiting for your answer", never question text, session names or paths. **Send a test** in Settings checks every channel. Settings live in `~/.config/agent-team/mission-settings.json` (or `MISSION_SETTINGS_FILE`); the browser never sees the full webhook URLs. `MISSION_BACKGROUND=0` turns off notifications, forecasts and auto-restore for that run.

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

A tip only appears when a matching skill is installed: the `team-*` skill named in the table, or else any installed skill whose name or description fits (for example `code-review` for review tips, a skill describing "database migrations" for database tips). Using that skill in the session silences the tip. Each tip shows its counts, **Copy instruction** (a sentence to paste into a prompt, `CLAUDE.md` or `AGENTS.md`), the sessions it came from (Skills page) and **Dismiss**. A dismissed tip returns when it appears in more sessions than when you dismissed it; **Show N dismissed** brings them all back. Right after the server starts the counts are partial until the log scan finishes, and the card says so.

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

Open **Tickets** in the sidebar, use a ticket button in a session header, or go to `#ticket:KEY` to see everything recorded for one ticket:

- **Sessions:** a session matches when its title names the key, its T3 branch names it, an advisor call filed under it came from that session, or one of its linked PRs names it.
- **Pull requests:** PRs T3 linked, PRs named in the plan folder, and PRs mentioned in matching Claude Code sessions, with state, title and branch when T3 has them. PRs that were only mentioned and whose title and branch don't name the ticket go under "Also mentioned".
- **Advisors:** every `advisor.py` attempt with `--ticket KEY`, by role and model.
- **Timeline:** sessions, advisor attempts, linked PRs and plan file updates, newest first.
- **Plan folder:** `.agents/plans/KEY/` (`progress.md`, `plan.md`, `decisions.md`). It's looked up in T3 workspaces, Claude Code session folders and their parent folders.

Keys look like `ABC-123`. Look-alikes such as `UTF-8` or `SHA-256` are ignored; set `MISSION_NOT_TICKETS` to change that list. `GET /tickets` and `GET /ticket?key=KEY` return the data as JSON.

## Needs attention

**Needs attention** in the sidebar lists things, across all sessions, that are waiting on you or look broken. It checks every 10 seconds, and the tab title shows the count (with `!` when something is waiting on you).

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

GET /events returns the session catalog. GET /events?session=KEY streams snapshots over SSE every two seconds when changed. Events include provider, agentId, sessionId, timestamp (epoch ms), type, status, nullable taskId and parentAgentId, payload and optional usage or links. History comes directly from local stores. No new activity database, hooks or provider configuration changes. The dashboard writes files only when you approve a skill suggestion, save advisor routes, apply a recommended model change, add a learned rule, route around a usage limit (and restore it), or change Settings. It runs a CLI only when you press **Suggest with AI**, plus the read-only `advisor.py --routing-json` for the Advisors page, read-only `git log` / `git rev-list` for outcomes, and the system notifier for desktop notifications. It sends something off the machine only to the ntfy or webhook URL you set. Keep the listener local. Host and origin checks restrict browser access, but other processes on your machine can read it. Message and reasoning bodies, raw command lines, arguments and outputs are withheld, except your own correction messages once you turn on **Learn from my corrections**. Identifiers, tool/model names and file/project basenames are filtered metadata and may still be sensitive.

## Interpretation

Only agents observed in the selected session appear. Activity is inferred from the latest observation for 90 seconds. Idle does not prove a process exited. Tool and file events may be requests, not verified changes. No inferred billing.

The selected window includes one CLI file (last 2 MB and 90 normalized events), up to 180 OpenCode messages, or up to 100 T3 runs and 600 items, capped at 1,200 observations. Partial lines are ignored. Large single-document JSON files may be unavailable. CLI and T3 can both report the same work. Counts are scoped to the selected session. Tasks require IDs. Token counts are the latest available report for the latest provider in this session. Codex duration starts at the first visible turn record. Warnings include unreadable sources.

Run `npm --prefix mission test` for isolated fixtures. With Chrome installed and the server running, `node mission/verify.mjs` checks the navigation, tabs, search, run details, the Skills approve and AI flows (mocked, so no files are written and no CLI runs), a skill detail page, the Models page, Advisors edit/discard (never saved) and the narrow layout. Set BROWSER_CHANNEL=msedge for Edge.

## Releasing

`npm publish` from `mission/`. The `prepack` script (`build.mjs`) bundles the dashboard into `dist/ui.js`, so the published package has no runtime dependencies; a checkout keeps building from `ui.tsx` on start. Run `npm test`, and `node verify.mjs` against a running server (`MISSION_PORT=4199 MISSION_BACKGROUND=0 npm start`), first.
