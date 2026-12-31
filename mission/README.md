# Agent Mission Control

See how your coding agents are really doing, from the history they already keep on your machine: what shipped and what it cost, which sessions went in circles and why, corrections you keep repeating (turned into rules), usage limits coming up, and a notification when an agent is waiting on you. Every analysis comes with **Apply** and **Undo**. Works with Claude Code, Codex, Gemini CLI and OpenCode, and with T3 Code if you use it (it is never required). No setup, no account, nothing uploaded unless you ask for an AI analysis, which runs through your own CLI.

## Quick start

Needs Node.js 24 or newer.

```bash
npx agent-team-mission-control           # opens the dashboard at http://127.0.0.1:4178
npx agent-team-mission-control report    # your report card in the terminal (--days 7|30|90, --json)
```

Options: `--port 4179` (or `MISSION_PORT`), `--no-open`. Stop with Ctrl+C. The first pass over your logs can take a minute; numbers fill in while it runs.

The package also carries the full team workflow (skills, rules templates, `install.py`), so nothing needs cloning:

```bash
npx agent-team-mission-control setup                 # open the Set up page
npx agent-team-mission-control install [--dry-run] [--hosts codex,claude] [--replace]
npx agent-team-mission-control doctor                # install.py --doctor
npx agent-team-mission-control init <repo> [--dry-run] [--force]   # AGENTS.md, CLAUDE.md, .agents/skills.json
```

`install` copies the bundled template to `~/.agents/agent-team-template/` (with a `.version` file) and runs `install.py` from there, so skill links never point into the `npx` cache. Started from a clone of the repository, Mission Control installs from the clone instead and makes no copy.

### Set up

On a machine without the team skills, the first visit opens **Set up** (`#setup`) instead of the Report. One step shows at a time, with a step bar, **Back**, **Skip for now** and **Continue**:

1. **Connect your agents:** Node, Python and Git checks, then each agent CLI with its sign-in state. Sign-in opens a terminal running the CLI's own login command. **Use dashboard only** finishes setup without installing anything.
2. **Install team skills:** Preview, then Install for the hosts you pick. When the package carries a newer template than the installed copy, this step and the sidebar offer **Update team skills**.
3. **Set up & test advisors:** advisor routes for your signed-in subscriptions, your main host, a dry run and an optional test call (confirmed first; it uses a little usage).
4. **Personalize:** learning from your corrections, and setting up a project.

**Finish** lists what is ready and what was skipped. Setup reopens at the step you left. Afterwards it lives in **Settings → Setup**, which also has **Remove team workflow** (`install.py --uninstall`). `POST /setup/done` takes `{ mode: "full" | "dashboard" }`; `POST /setup/uninstall` returns `{ ok, output, install }`.

From a checkout of this repository: `npm --prefix mission ci`, then `npm --prefix mission start` (PowerShell 5 users can run the two commands separately). Visit http://127.0.0.1:4178. `npm --prefix mission run report` prints the report card. The running dashboard needs no network service or agent credentials; it only sends anything if you set up phone or webhook notifications.

## Platform mode (preview)

Platform mode is the start of Mission Control as an agent platform: one event log of every session, shown as it happens. It is off unless you start with `MISSION_PLATFORM=1`:

```bash
MISSION_PLATFORM=1 npx agent-team-mission-control          # PowerShell: $env:MISSION_PLATFORM="1"; npx agent-team-mission-control
```

What it adds:

- **Event log:** one local SQLite file, `~/.config/agent-team/mission.db` (`node:sqlite`, no extra packages). Sessions from Claude Code (including each subagent's own transcript), Codex, Gemini CLI, OpenCode and T3 are turned into the same event types. Folder and database watchers plus a background worker keep it one to two seconds behind (up to about four while a busy session is being read); recently active sessions are read first.
- **Home** (`#home`, the start page in platform mode): what needs you, what is running, recent sessions and all projects. A project switcher sits in the sidebar, and **Ctrl+K** (⌘K on a Mac) opens the command palette.
- **Projects:** your registered projects and the folders your sessions worked in, each with **Add as project**. A project page has **Sessions** and **Knowledge** tabs; history from before you registered a folder is kept with it (exact folder name, and the same path when known).
- **Agents in a session:** every subagent appears with its type, its task description and who started it, including nested subagents.

Privacy and data:

- Message text is not stored. Paths are kept in display form (`~/…` or the folder name). Secrets that match the usual key patterns are redacted.
- Nothing leaves the machine. There is no telemetry.
- Retention limits (message text 30 days, detail events 180 days) are planned and not enforced yet. Any deletion Mission Control makes is recorded in the log as counts only (`retention.applied`).
- To start over, stop Mission Control and delete `~/.config/agent-team/mission.db*`; it is rebuilt from your logs on the next start (recent sessions first).

Read-only API (GET only, same host and origin checks as the dashboard): `/api/v1/projects`, `/api/v1/sessions?project=`, `/api/v1/events?session=&after=`, `/api/v1/steps?session=` (one session as compact steps, newest 50,000) and `/api/v1/events/stream` (server-sent events; reconnect with `?after=<seq>`). The event format is described in `docs/platform/adr-001-event-schema.md`.

## Layout

Mission Control has five main views and three tabs on each session. It uses a dark-only analytics layout with slate surfaces, quiet borders, system fonts and CSS tokens. No fonts or runtime packages are downloaded.

- **Sidebar:** Monitor (Report and Sessions), Workspace (Projects), Optimize (Skills and Models), Live, Needs attention and Settings. Below 1100px the sidebar becomes an icon rail; its flyout and the session list drawer keep their existing keyboard controls.
- **Session list:** source filters, search (Ctrl+K), date groups and status shapes. Up and Down move between rows. Below 900px the list opens as a drawer.
  - **Session page:** the title row carries state and session context; an instrument strip summarizes tasks, runtime, tokens and errors. Overview, Plan & decisions and Activity remain keyboard-operable tabs. Overview includes the stage map, agent communication graph (with a between-subagents filter), and the time-ordered workflow; its communication graph scrolls inside its panel on narrow screens. Attention stays above the workflow, with skill and model tips and latest runs below it.
- **Skills:** suggestions, skill tips, usage overview and installed skills. Skill rows show 13-week trends when the server supplies them. The skill page keeps instructions, recent sessions, advisor models, tips and installed locations.
- **Models:** Recommendations, Routing and Changes keep their existing hash routes. Recommendations load weekly spend after the panel opens.

At 760px, content padding and chart height shrink, trend columns hide and tables scroll inside their panels. The page does not scroll sideways at 390px.

The initial view is the **Report** (`#report`). **Sessions** opens the last session you looked at, else the most recently started T3 conversation, falling back to the newest local record. The URL fragment keeps the selection across reloads and can be bookmarked (`#report`, `#skills`, `#skill:<name>`, `#models`, `#models/routing`, `#models/changes/<id>`, `#projects`, `#project:<id>`, `#project:<id>/knowledge`, `#project:<id>/shared` or a session key). Rename saves a browser-local nickname, leaving the provider record untouched. CLI files and T3 conversations may represent the same work and are kept separate. The server keeps polling while the page is connected.

## Report

The home page answers one question: is the time and money you put into coding agents turning into shipped work? Pick 7, 30 or 90 days. A session counts when its last real activity falls in the window (log files touched later, for example by a title update, don't count).

The summary uses a ruled KPI strip. Spend that landed plots each code session above the baseline when merged or shipped and below it for unfinished, tested or reverted work. Select a bar to open the session; the Details disclosure includes a table view. The ledger is hidden when the server does not provide history. For 7- and 30-day windows, KPI deltas load after the first report response; unavailable history appears as **No earlier data**.

- **Summary:** share of code-changing sessions that shipped, cost per shipped session, sessions that went sideways (and roughly what they spent after things went wrong), and what smaller models could have saved (from [Model right-sizing](#model-right-sizing)).
- **Since your last changes:** up to three recent changes with their result, hurting ones first. Each opens its entry on the [Changes tab](#changes-and-their-results). It always looks at the last 90 days and is hidden when there is nothing to show.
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
- **Skill tips:** the top three from the Skills page, each with **Apply…**.
- **Analyze with AI:** see below.

`npx agent-team-mission-control report` prints the same report card in a terminal. `GET /report?days=30` returns it as JSON (`report --json` prints it without the dashboard's route and settings fields). Its `ledger` has one entry per session in the window, oldest first: `{ key, title, t, cost, outcome, sideways }`, where `t` is when the session ended (epoch ms), `cost` is API-equivalent USD (0 when unpriced) and `outcome` is `merged`, `shipped`, `reverted`, `tested`, `unfinished` or `no-code`. Ledger titles are never sent to an AI CLI.

`GET /report/previous?days=7` (or `30`) returns `{ days, previous }` for the window right before the current one: `previous` is `{ shipRate, costPerShipped, cost, sideways, codeSessions }`, defined as in the report summary. It is `null` with fewer than 5 code-changing sessions, when no log reaches back to the start of that window, or an agent used in the current window has none that does (checked per agent: Claude Code deletes transcripts after about 30 days by default), when that window can't be read in full, and for any other `days`. It is read only when asked for.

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
- **What:** an agent is waiting on you (on), usage limit ahead (on), results of your changes (on), problems such as failed runs (off).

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

`GET /skills` lists the installed skills with their usage. Each skill has `weekly` (also at `usage.weekly`): 13 counts of invocations (called or typed, not read as a file) in 7-day buckets ending now, oldest first.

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

**Routing suggestions** (Recommendations tab, below the recommended changes) appear when a role's first choice keeps hitting its quota or failing over the last 7 days. Each shows the old and new order; **Apply…** asks first, **Not now** hides it in this browser.

## Changes and their results

The **Changes** tab of the Models page lists everything you changed (model fixes, routes, temporary auto-routing, learned rules, created skills), newest first, with filters by kind. Where there is enough data, each shows a before and after comparison and a verdict: **Helping**, **Hurting**, **No clear change yet**, **Not enough history** or **Waiting for logs**. It takes 8 comparable sessions (or 8 advisor calls for a route change) on each side. These are comparisons, not proof: task mix and model releases can explain a difference too. **Keep** marks a result as seen; **Undo…** asks first and takes back only that change, and is offered only while the file still holds what the change wrote.

## Plans and decisions

Each session's **Plan & decisions** tab gathers what was planned and decided in it, with no ticket system needed:

- **Plan:** plans proposed in plan mode (Claude Code `ExitPlanMode`, with approved / revised), the latest checklist (`TodoWrite`, Codex `update_plan`) and the `plan.md` of a plan folder the session worked in.
- **Decisions:** every question the agent asked you (`AskUserQuestion`, Codex `request_user_input`) with the options and the answer you picked (or "Pending"), plus the folder's `decisions.md`.
- **Progress:** the folder's `progress.md`.

Plan folders are `.agents/plans/<id>/` (the team-planner layout). A folder counts when the session edited or referenced it, when an advisor call from the session used its id, or when the session title names the id. When several match, pick one above the tabs. Text is shown as written, with anything that looks like a secret masked; it is read on this machine only.

## Projects

Introduce your projects to Mission Control, see what your agents actually know about each one, and keep one shared source of knowledge that every agent reads. Everything stays in files in the project, because files are the only thing agents read.

- **Projects list** (`#projects`): the projects you added, plus folders your sessions worked in over the last 90 days (git top level, else the folder) that you can add with one click. **Add project** takes a folder path (not your home folder or above it); the list is kept in `~/.config/agent-team/mission-projects.json`. **Remove from list** never deletes files.
- **Profile:** what the project is, its stack, build/test/lint commands (pre-filled from `package.json` and its lockfile, `.sln`/`.csproj`, `pyproject.toml`/`requirements.txt`, `go.mod`, `Cargo.toml`, `pubspec.yaml`, Maven or Gradle), key paths and areas not to touch. **Preview changes** shows the diff; **Apply** writes it into a marked `<!-- mission:profile:start -->` block in `AGENTS.md` (created if missing) so every agent sees it.
- **Knowledge:** every file agents load for the project, which agents read it and roughly how many tokens it costs per session.
  - Repository: `AGENTS.md` (root and nested), `CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules`, `@imports`, `GEMINI.md`, project skills, `.mcp.json`, `opencode.json` instructions, `.cursor/rules`, `.cursorrules`, `.github/copilot-instructions.md`, and `docs/agents/*.md`.
  - Yours: `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.config/opencode/AGENTS.md` and Claude Code's memory for the project.
  - Imports outside the repository are followed only for `.md`, `.mdc` and `.txt` files.

  Findings:

  | Finding | Shown when |
  |---|---|
  | Duplicate | The same line (30+ characters) is in two files, at least one in the repository; medium when one agent loads both |
  | Contradiction | Files name different package managers, or one says "always X" and another "never X" |
  | Stale path | A path in backticks or a link doesn't exist in the repository |
  | Stale command | `npm run`/`pnpm`/`yarn`/`bun` names a script `package.json` doesn't have |
  | Pointer | `CLAUDE.md` or `GEMINI.md` keeps its own content although `AGENTS.md` exists |
  | Gap | Sessions in this project read the same file early in 3+ sessions without any knowledge file naming it, the same command failed in 2+ sessions, or (with **Learn from my corrections** on) you corrected agents the same way twice |

  Gaps look at the last 30 days of Claude Code and Codex sessions; commands are redacted. **Analyze with AI** sends excerpts of the repository's own instruction files to your `claude`, `codex` or `opencode` CLI (the same way as other AI runs, see below). `CLAUDE.local.md`, memory and your personal instruction files are never sent.
- **Shared knowledge:** `AGENTS.md` is the single source; Codex and OpenCode read it directly. **Make CLAUDE.md a pointer** / **Make GEMINI.md a pointer** replaces the file with `@AGENTS.md` and, by default, moves its own content into a marked block in `AGENTS.md`. **Create docs/agents/<topic>.md** adds a topic file and lists it under "Shared knowledge" in `AGENTS.md`, so agents read it only when the task needs it. **Promote** copies a Claude Code memory note or a learned rule into `AGENTS.md` or a topic file; memory notes and rules learned for your personal instruction files are personal, so Apply stays off until you confirm the text may be published with the repository. The memory file and learned rules are never changed.

Every write shows a diff first, keeps each file's line endings and byte-order mark, and is refused if a file changed since the preview or a Mission Control block is missing its start or end marker. **Undo** (here or on the Changes tab) restores the exact earlier content and deletes files Apply created, and is refused if you edited the file since. Snapshots for undo are kept in `~/.config/agent-team/mission-project-changes.json`; the Changes history records only ids. Nothing is committed or pushed.

## Analyze with AI and Apply

Every analysis can be applied, and undone:

- **Skill tips**, the Report's skill tips and **Sessions that went sideways** have **Apply…** next to their instruction: edit the line, pick where it goes (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, or the session's project `CLAUDE.md` / `AGENTS.md`) and press **Apply**. The line goes into a marked "Suggested by analysis (added by Mission Control)" block; **Undo** removes exactly that line.
- **Analyze with AI** (Report) runs your local `claude`, `codex` or `opencode` CLI once over the selected window. It sends only numbers and names: outcomes, cost and ship rate by model, agent, task kind and skill; the kinds of trouble in sessions that went sideways with the fix Mission Control suggests; skill-tip titles; installed skill names and descriptions; advisor roles with their chains and health; and, only with **Learn from my corrections** on, the drafted correction rules. Never session titles, messages, project names, paths, commands or file names. It returns up to 6 recommendations, each one action: a **rule** for Claude Code and/or Codex, a **new skill**, or an **advisor route** change (chain and/or small-task mode). Each has **Apply** and, for rules and routes, **Undo**. Anything that fails the same checks as hand edits (one-line rules, valid skill names and bodies, known roles and providers) is dropped. The last result is kept in `~/.config/agent-team/mission-analysis.json`.
- **Review with AI** (a skill's page) sends that skill's `SKILL.md` and its usage counts to the CLI and gets back a clearer description and instructions. **Apply to SKILL.md** keeps the other frontmatter fields; **Undo** puts the old file back if it wasn't edited since. A file changed after the review is never overwritten.
- **Model** recommendations (Models page) and **Routing suggestions** already apply and undo as described above; **Learned rules** too.

**Watch the process.** Every AI run (Analyze with AI, Review with AI, Ask AI for better ideas) shows **Working…** while it runs and **How this was made** afterwards: each step with its time (reading logs, building the summary, starting the CLI, first output, answer complete with turns and API-equivalent cost or token counts, exit code), the exact command and what was removed from its environment, the **prompt sent**, the model's **thinking** and **answer** streaming in as they are written (Claude Code runs with `--output-format stream-json --include-partial-messages`; Codex shows its reasoning and answer items as they complete), the **checks** (which suggestions were kept, and why each dropped one was dropped), the raw CLI output and any stderr. Each part can be copied. A run that was going when you reloaded keeps updating. `GET /ai/trace?key=sessions|skill-ideas|skill-review:<id>` returns it; the last run per key is kept in `~/.config/agent-team/mission-ai-traces.json` (local only).

Claude Code and Codex run with tools disabled, in an empty temp folder, with API keys scrubbed from their environment. OpenCode is asked through its local service's stateless generate endpoint (no session, no tools) with the OpenCode provider and model from Routing (`TEAM_OPENCODE_PROVIDER` / `TEAM_OPENCODE_MODEL` override them); that is usually a third-party model (NVIDIA by default), so the summary, or for skill review the whole `SKILL.md`, is sent there. One run at a time. Applied rules and route changes are listed on the Changes tab ("Rule from analysis"). Set `MISSION_AI_HINTS=0` to hide the AI buttons.

## Providers & keys

Settings → **Providers & keys**:

- **OpenCode (small advisor tasks):** the provider (default `nvidia`; any OpenCode provider such as `openrouter` or `groq`) and the model, saved to `models.json`. The page only ever learns which providers have a key, never the key. Where the key lives depends on the OpenCode version:
  - **OpenCode 2** keeps keys in its own database, so add and remove them in OpenCode (provider settings, or **Connect NVIDIA** on the Set up page). Mission Control asks `opencode-cli auth list --format json` which providers are connected (cached for a minute, asked again on Save) and keeps only the provider ids. If OpenCode doesn't answer, the status is **Unknown**, not **No key**. It does not read `auth.json`: OpenCode 2 imports that file once, when it creates its database, and ignores it afterwards.
  - **OpenCode 1** uses `auth.json` (`$XDG_DATA_HOME/opencode/auth.json`, default `~/.local/share/opencode/auth.json`). Settings can save a key there and remove it.
  - **Which CLI is asked:** `TEAM_OPENCODE_BIN`, then the desktop app's CLI (on Windows `%LOCALAPPDATA%\Programs\ai.opencode.desktop\opencode-cli.exe`), then `opencode-cli` or `opencode` on `PATH`. `advisor.py` uses the same order, so an old npm `opencode` (v1) on `PATH` doesn't take the desktop app's place.
- **Paid fallback (Anthropic API key):** saved with `setup_paid_key.py` (Windows DPAPI, macOS Keychain or a 0600 file) and never shown again.

Agent CLI sign-in (Claude Code, Codex, Antigravity, OpenCode) is on the Set up page.

## Needs attention

**Needs attention** in the sidebar lists things, across all sessions, that are waiting on you, look broken or have a result for you. It checks every 10 seconds, and the tab title shows the count (with `!` when something is waiting on you).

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
| **Result** | A change of yours has enough data to judge. **Review** opens it; **Keep** or **Undo** closes the item | Change history and session or dispatch logs |

Questions T3 already reports aren't repeated from the Claude Code files. **Open** selects the session when it's in the catalog. **Dismiss** hides an item in this browser until something new happens (a new item has a new id). Question text is redacted and shortened. "Check" items are hints: a long run may just be a long task, and a background command may have ended with its session. `GET /attention` returns the same list as JSON; advisor sign-in and quota items also carry `provider`.

## Changes API

Every change made here is appended to `~/.config/agent-team/mission-changes.jsonl` (names, ids, route chains, custom roles' one-line tasks and times only; never rule text, prompts or full paths). Undo still uses the state files; the history never blocks a change. `MISSION_READONLY=1` stops reads from writing anything. One example body per endpoint is in [`fixtures/`](fixtures) (`changes.json` mixes verdicts that would not normally appear together).

POSTs take `Content-Type: application/json` and the page's own Origin, like the other writes. Times are epoch ms.

| Endpoint | Body | 200 |
|---|---|---|
| `GET /changes`, `?scan=0` | | `{ scan: { complete, left }, changes: [change] }`, newest first. `scan=0` answers from cached figures and never reads session logs (use it for the Report strip) |
| `POST /changes/keep` | `{ id }` | `{ ok, changeId, keptAt }` |
| `POST /changes/undo` | `{ id, base? }` (`base` for route changes) | `{ ok, changeId, undoId, routing? }` |
| `POST /models/fixes/apply`, `/undo` | `{ id, days }` | `{ ok, changeId, fixes }`; each fix has `changeId` (null unless applied). `changeId` is null if the history could not be written |
| `GET /team` | | `routing.models_hash`: send it back as `base` (`"none"` = no file) |
| `PUT /team/models` | routes plus `base?` | `{ ok, models_file, routing, changeId }` |
| `DELETE /team/models?base=` | | same |
| `GET /advisors/health?days=7\|30\|90` | | `{ days, from, status, base, route, total, roles, suggestions, exhausted }`; `exhausted` holds the providers advisor.py marked as out of usage (`{ until, since, source, role, reason }`); `total` is `{ requests, firstTry, fallbackUsed, quota, errors, medianMs }` over all roles, or `null` with no calls |
| `POST /advisors/suggestions/apply` | `{ id, base }` | `{ ok, changeId, routing }` |
| `POST /advisors/exhausted/clear` | `{ provider }` (a provider or `all`) | `{ exhausted }` |
| `GET /analysis` | | `{ analysis: { at, provider, model, days, items } \| null, ai }` |
| `POST /analysis/run` | `{ provider: "claude"\|"codex"\|"opencode", days }` | `{ analysis }` |
| `POST /analysis/apply`, `/undo` | `{ id, targets? }` (`targets`: rule target ids) | `{ analysis }`; each item has `applied` (null when not applied) |
| `GET /instructions?session=` | | `{ targets, applied }` (instructions applied from analyses) |
| `POST /instructions/apply` | `{ text, target, session? }` | `{ id, applied }` |
| `POST /instructions/undo` | `{ id }` | `{ applied }` |
| `GET /skills/review?id=` | | `{ review \| null }` |
| `POST /skills/review`, `/apply`, `/undo` | `{ id, provider? }` | `{ review }` |
| `GET /providers` | | `{ opencode: { provider, model, connected, unknown, keyStore, authFile }, paidKey: { saved }, modelsFile }` (never a key). `keyStore` is `auth.json` (OpenCode 1) or `opencode` (OpenCode 2); `unknown`: OpenCode didn't say what is connected |
| `GET /providers/opencode/models?provider=` | | `{ provider, models: [{ id, name, context, free, toolCall, reasoning }], source, updatedAt, error? }` from OpenCode's cached catalog (`$XDG_CACHE_HOME/opencode/models.json`, default `~/.cache/opencode/models.json`): text models only, chat models first; default provider: the configured one |
| `POST /providers/opencode` | `{ provider, model, key? }` | same as `GET /providers` |
| `POST /providers/opencode/remove-key` | `{ provider }` | same |

**change**: `id, at, kind, action, source, ref, canUndo, why?, keptAt?, undoneAt?, undoOf?, of?, impact`, plus what applies to the kind: `fixKind, group, agentType, host, target, skill, hosts, provider, until, alias{from,to}, model{from,to}, roles, diff, defaults`; auto-route moves add `active` (show Restore now), `restore` (`restored` or `skipped`) and `restoredAt`. No titles are served: build them from these names.

- `kind`: `fix` `route` `auto` `rule` `skill`
- `action`: `apply` (fix, rule, auto) `undo` `set` `reset` (route) `restore` `restore-skipped` (auto) `create` (skill)
- `source`: `mission` `auto` `external` `setup` `backfill` `suggestion`
- `diff`: `[{ role, before, after, meta? }]`, each side a chain `[{ provider, model }]` or null (not known); `meta: { before, after }` is set when a role's custom-role or small-task settings changed (`{ custom: { skill, task }, options: { small, small_chain } }` or null); `defaults`: `[{ key: "codex_model"|"opencode_model"|"opencode_provider", from, to }]`

**impact**: `{ verdict, unit: "sessions"|"calls"|null, scope, note, need, before: {n,from,to}|null, after, coverageFrom, measures, flags: { mixed, pooled, active, otherChanges }, adoption: {onTarget,total}|null, duringMove: {requests,worked,quota,errors}|null }`

- `verdict`: `helping` `hurting` `unclear` `no-baseline` `scanning` `none`
- `measures[]`: `{ key, unit, before, after, delta, material, good }` plus `beforeCount`/`afterCount` `{k,n}` on ratios with few samples. `delta` is after − before in the same unit (ratios are 0..1, so ×100 = points; for cost, percent = delta / before); null when not compared. `good` is null when there is no direction.
- cost measures also carry `beforePriced`/`afterPriced`: sessions with a known price, the only ones the cost figure uses
- `key` (unit): `cost_per_shipped` `cost_per_run` (`usd`); `ship_rate` `sideways_rate` `compliance` `first_try_rate` (`ratio`); `errors_per_session` `interrupts_per_session` `failed_attempts_per_call` `uses` (`count`); `median_ms` (`ms`)

**health**: `roles.<role>` = `{ requests, firstTry, quota, errors, fallbackUsed, medianMs, providers: [{ provider, model, tried, worked, quota, errors, medianMs }] }` (counts, not rates). `suggestions[]` = `{ id, role, reason, days, calls, before, after, evidence: { kind: "quota"|"failures", provider, count, requests, coordinators } }`. `route` is the active temporary move `{ provider, until, auto }` or null.

**How impact is judged.** Sessions that started after a change are compared with earlier ones of the same kind of task (8 or more code-changing sessions each side; kinds are pooled only if none has enough), leaving out sessions that ended under a day ago. The windows stop at the previous and next change to the same thing. A rate must move 15 points and 3 sessions, cost per shipped 20% with 4 priced, shipped sessions each side (and not merely because of a smaller ship-rate gap); disagreeing headline measures are "Mixed" (`flags.mixed`, also set when another change came the same day). Route changes compare advisor requests (8 each side, not the last hour, not calls made during a temporary move); failed attempts count only when 3 more or fewer requests had one. The question-session rule and skills only report use, never helping or hurting. Figures come from a session scan refreshed at most every 10 minutes; a closed or kept change keeps a snapshot.

**Suggestions** appear when a role's first choice hit its quota 4 times in 7 days (or failed 4 times and half its tries), and moving the next healthy provider ahead changes what is tried first for the coordinators seen.

**Check-ins** are `GET /attention` items with `kind: "check-in"` (see `fixtures/attention-check-in.json`): raised for helping, hurting, or unclear with 8 on both sides, until kept or undone. `change` is the change id and `changeKind` its `kind`. Setting: `notify.checkIns` (default on). Phone and webhook messages carry only the title.

**Errors** are `{ error, code, conflicts? }`:

| Status | `code` | Meaning |
|---|---|---|
| 409 | `stale` | `models.json` differs from `base`; the body has the current `base` |
| 409 | `conflict` | what the change wrote has changed since; `conflicts` lists roles / default keys, or `file`. Nothing was touched |
| 409 | `auto-route` | temporary routing is active; restore first |
| 409 | `undone`, `not-undoable`, `not-keepable`, `exists` | |
| 404 | `missing` | no such change |
| 400 / 413 | `invalid` / `too-large` | |
| 503 | `unavailable` | the history could not be written (Keep) |

## Coverage

- Claude Code 2.1.348 reads ~/.claude/projects JSONL (CLAUDE_CONFIG_DIR supported). Tool requests, edit basenames, message metadata and reported output tokens.
- Codex CLI 0.178.0 reads ~/.codex/sessions JSONL (CODEX_HOME supported). Turn IDs, cumulative reported tokens, tool requests and lifecycle events.
- Gemini CLI reads ~/.gemini/tmp/*/chats/session-*.json or JSONL. Fixture tested only. Antigravity 1.5.32 is a separate T3 lane.
- OpenCode 2.5.1 reads ~/.local/share/opencode/opencode.db session_message and session_v2 in read-only mode. Input plus output tokens and cost come from session totals. No calls to its generation API.
- T3 reads ~/.t3/userdata/statev2.sqlite v2 projections for recent runs, items, workspace basename and explicit handoffs. T3 thread IDs identify sessions and run IDs identify tasks. Schemas may change across versions.

GET /events returns the session catalog. GET /events?session=KEY streams snapshots over SSE every two seconds when changed. Events include provider, agentId, sessionId, timestamp (epoch ms), type, status, nullable taskId and parentAgentId, payload and optional usage or links. History comes directly from local stores. No hooks or provider configuration changes, and no activity database unless platform mode is on (see above). The dashboard writes files only when you approve a skill suggestion, save advisor routes, apply a recommended model change, add a learned rule, apply an instruction or AI recommendation, apply a skill review, apply a Projects change (profile, pointer, topic, note or promotion), save a provider key, route around a usage limit (and restore it), or change Settings. It runs a CLI only when you press **Ask AI for better ideas**, **Analyze with AI** (Report or a project's Knowledge tab) or **Review with AI**, plus the read-only `advisor.py --routing-json` for the Routing tab, read-only `git log` / `git rev-list` for outcomes, and the system notifier for desktop notifications. It sends something off the machine only to the ntfy or webhook URL you set. Keep the listener local. Host and origin checks restrict browser access, but other processes on your machine can read it. Message and reasoning bodies, raw command lines, arguments and outputs are withheld, except your own correction messages once you turn on **Learn from my corrections**. Identifiers, tool/model names and file/project basenames are filtered metadata and may still be sensitive.

## Interpretation

Only agents observed in the selected session appear. Activity is inferred from the latest observation for 90 seconds. Idle does not prove a process exited. Tool and file events may be requests, not verified changes. No inferred billing.

The selected window includes one CLI file (last 2 MB and 90 normalized events), up to 180 OpenCode messages, or up to 100 T3 runs and 600 items, capped at 1,200 observations. Partial lines are ignored. Large single-document JSON files may be unavailable. CLI and T3 can both report the same work. Counts are scoped to the selected session. Tasks require IDs. Token counts are the latest available report for the latest provider in this session. Codex duration starts at the first visible turn record. Warnings include unreadable sources.

Run `npm --prefix mission test` for isolated fixtures. With Chrome installed and a server started with `MISSION_READONLY=1` (or with a temporary home folder; without either, the check's unmocked steps can write change history into your own), `node mission/verify.mjs` checks the navigation, tabs, search, run details, the Skills approve and AI flows (mocked, so no files are written and no CLI runs), a skill detail page, the Plan & decisions tab, a tip's Apply box (cancelled), the Models page and its tabs (Routing edit/discard, small-task mode and adding a role, never saved; Changes, suggestions, check-ins and the Report strip from the example bodies in `fixtures/`, so nothing is written) and the narrow layout. Set BROWSER_CHANNEL=msedge for Edge.

## Releasing

`npm publish` from `mission/`. The `prepack` script (`build.mjs`) bundles the dashboard into `dist/ui.js`, so the published package has no runtime dependencies; a checkout keeps building from `ui.tsx` on start. Run `npm test`, and `node verify.mjs` against a running server (`MISSION_PORT=4199 MISSION_BACKGROUND=0 MISSION_READONLY=1 npm start`), first.
