# Agent Mission Control

Use Node 24 with npm. From the repository root run `npm --prefix mission ci && npm --prefix mission start` on a fresh checkout (PowerShell 5 users can run the two commands separately). After setup use **npm --prefix mission start**. Visit http://127.0.0.1:4178 and stop with Ctrl+C. MISSION_PORT overrides the port. Installation downloads packages. The running dashboard requires no network service or agent credentials; only the optional, opt-in **AI hints** button (see Skill hints) calls your local `claude` or `codex` CLI, which uses that CLI's own sign-in.

## Layout

- **Top bar:** **Sessions · Tickets · Skills · Advisors** views, the Live indicator (amber "Reconnecting…" if the local server stops answering), the **Needs attention** bell and Demo mode. The bell shows how many items are open (`2!` when something is waiting on you) and opens a drawer with all of them. A banner also appears above the page while an item is waiting on you.
- **Session list (left):** search (Ctrl+K jumps to it), source chips (All, Claude Code, Codex, T3 …, plus All T3) and sessions grouped Today / Yesterday / This week / Older. The dot shows the state: green pulse = activity in the last 2 minutes, orange = waiting on you, red = a problem from Needs attention, grey = idle. ↑/↓ move between sessions. Below 1100px the list becomes a drawer opened with ☰.
- **Session page:** title, state, ticket chips, project, source, model and start time, with Rename and Copy ID. A summary strip (agents, tasks, duration, tokens, errors; unknown values are left out) sits above four tabs. ←/→ switch tabs, and the last tab you chose is remembered.
  - **Overview:** this session's attention items, the workflow diagram and the latest runs.
  - **Plan & decisions:** plan files, progress and questions asked in the session.
  - **Agents:** the office floor / flow map, parallel execution and the full run history.
  - **Activity:** the event stream with search and filters.
- **Tickets**, **Skills** and **Advisors** are their own pages (see below). Colours, type sizes and spacing come from CSS variables at the end of `style.css`.

The initial view pins the most recently started T3 conversation, falling back to the newest local record. The URL fragment keeps the selection across reloads and can be bookmarked (`#advisors`, `#ticket:KEY`, or a session key). Rename saves a browser-local nickname, leaving the provider record untouched. CLI files and T3 conversations may represent the same work and are kept separate.

The office floor is on the Agents tab. Each animated desk shows a provider thread, its model, status and recent operation. The badge above a desk counts simultaneous tool calls when more than one is in progress. Hover or focus a teammate to highlight their desk, select either to inspect, or use Expand office to hide the roster. The skyline and screen decorations are illustrative. Select a desk to inspect its events. The colored run strip goes from oldest to newest. Select a segment or history row for that run. Skill labels distinguish explicit tool invocations, instruction file reads and advisor requests. The latter two are inferred from tool arguments and do not confirm execution. Command categories are inferred from fixed patterns. Missing signals stay unavailable. Switch to Flow map for explicit T3 transfers and reported relationships. Demo mode switches the display to synthetic browser-only data. Exit demo returns to the live stream. The server keeps polling while the page is connected.

## Parallel execution

Select **Runs** for recorded agent runs or **Tools** for timed operations. Each horizontal bar is a measured interval. Stripes mean the source reports work in progress. Rows split when operations overlap on the same agent. Amber shading marks concurrent work on one agent, green marks multiple agents. Hover for exact times or click to inspect. Peak counts are independent maxima. Overlap duration counts wall time once even when three operations coincide.

Auto range shows five minutes for recent work and fits older history. Choose Fit history to inspect the entire loaded window. Overlaps only hides bars that never overlap within the displayed range. [All T3 sessions](http://127.0.0.1:4178/#all-t3) combines the latest 100 T3 runs and 600 items across conversations. It does not combine standalone CLI files with T3. Demo mode shows synthetic parallel agents.

T3 provides explicit run and operation times. Standalone Codex contributes completed turns with matching start and end IDs. Sources without reliable timing stay out of concurrency counts. Overlap indicates shared elapsed time, not simultaneous CPU use. The office uses recent activity and may differ from the running count.

## Session workflow

Open **Overview → Workflow** for a single session. To explore with sample data, choose **Demo**, then **Overview**.

T3 sessions group linked subagents under their coordinator. On **Overview** or **Agents**, select a subagent to inspect its history without leaving the session. Repeated dispatches to one worker share one card. The execution graph and handoffs retain each linked dispatch, including older ones outside the normal stage window. Following a linked child session opens its parent. Independent sessions stay separate.

- **Execution graph → Agent communication** shows assignments, follow-ups, messages, results and errors in timestamp order. Arrows run from sender to recipient. Select an agent to filter, or select an arrow for timing and delivery evidence. **Between subagents** isolates recorded worker-to-worker exchanges. Coordinator activity alone does not establish direct communication. Demo includes an example between Explore and Layout.
- The steps below the communication graph follow recorded actions in time order. Select either end of a connection to inspect that exchange. Adjacent local actions with the same stage, actor and outcome share a card. Select it for the individual steps. Use **Show earlier steps** to expand a long run.
- **Agent handoffs** shows the sender and recipient when recorded. Filter by stage or participant. A dispatch acknowledgement confirms the tool call only. Advisor results appear at their recorded times. An immediate repeat of the same advisor role after a failure is labeled as a retry. Missing results stay unknown.
- Direct messages show the recipient and omit the message body. Messages and transfers use the most recent active stage, or Communication if no stage has started. A step labeled “Next” indicates order and does not establish a dependency. Both views retain recorded agent exchanges in addition to the latest 60 actions per stage.
- Expand **Stage summary** for session totals and the stage diagram.

- **Diagram:** the nine stages as boxes, left to right. Each box shows its number of steps, who did them (the coordinator, a subagent, or an advisor with provider and model) and a status: done, last attempt failed, outcome not recorded, reading only, or not seen. Solid arrows are forward hand-offs; arcs above skip stages. Dashed orange arcs below are loops back (rework, for example Verify → Implement after a failed test). Thicker lines and ×N mean more hand-offs. START and LATEST mark where the session began and where it is now. Select a stage to highlight its arrows and list its steps with times, actors and results.
- **Sequence:** the order the stages actually happened in, with repeated steps merged (for example Implement → Verify ✗ → Implement → Verify → Review → Deliver).
- **Sources:** Claude Code and Codex sessions use the whole log; T3 sessions use T3's turn items; advisor calls come from the dispatch log or are inferred from `advisor.py` commands.
- **Classification uses fixed patterns:**
  - skills invoked (by name: planner, scout, architect, designer, developer, qa, reviewer, verifier/build)
  - subagents (Explore counts as research, Plan as architecture, others by their description)
  - file edits (plan files count as planning, memory notes are ignored)
  - test, build and lint commands
  - commits, pushes, PRs and issue-tracker updates (tracker updates before any edit count as planning)

  Reading code counts as light research. Commands, arguments and outputs are never sent to the page, only stage labels (the one exception is **New skill ideas**, which shows allow-listed program and subcommand names such as `git commit`, never arguments).

## Insights

**Session → Insights** analyses one session's recorded workflow (`insights.mjs`, computed in the browser):

- **Bottlenecks** — time split between agents in parallel, waiting on one agent and the coordinator alone; the longest assignment; back-to-back assignments to different agents that might have run in parallel.
- **Rework** — stages in the order they happened, returns to an earlier build stage, and failed tests, QA or review.
- **Communication** — exchanges through the coordinator vs. directly between subagents, follow-ups, results never acknowledged, assignments with no recorded result, identical briefs sent more than once.
- **Agent performance** — per agent: assignments, follow-ups, success on recorded results, median/longest time, busy time.

Each finding cites the steps behind it; selecting one opens that step under **Overview → Workflow → Agent handoffs**. Findings are prompts to investigate, not verdicts.

**Insights** (top bar) covers advisor calls across all sessions from the dispatch log (`/insights`, `insights-data.mjs`): first-try vs. eventual success (a request includes its fallbacks), per-model quota/auth/error and fallback counts, per-role repeat rounds, a weekly trend, and **skill effectiveness** — each role's skill compared before and after its latest change in this repository's git history (at least 5 requests per side). Native subagents are only covered per session.

### Tokens & cost

Token counts come from what each tool already records; nothing is estimated from text length.

- **T3 sessions** — T3's own per-turn usage for the thread and its child threads (`t3-usage.mjs`), one row per agent. Claude's in-session subagents appear as unattributed tokens without a model.
- **Claude Code / Codex sessions** — the session log (Claude: per message, deduplicated across resumed sessions; Codex: running totals, ignoring history replayed into forks). Claude subagent logs count as separate agents.
- **Team view** — every Claude Code and Codex log from the last 90 days (`usage-data.mjs`, read incrementally in the background; about 20 seconds on the first pass), by model, host, main sessions vs. subagents, and week.

Cost is an **API-equivalent estimate** at public list prices (`usage.mjs`, checked 2026-12-22): input, 5-minute and 1-hour cache writes (1.25× and 2× input on Anthropic models), cache reads, and output are priced separately. Subscription plans aren't billed per token. Models without a known price (currently Gemini) show their tokens as unpriced; add rates in `~/.config/agent-team/prices.json`, e.g. `{ "gemini-4-carbon": { "input": 4, "output": 10, "cacheRead": 0.2 } }` (USD per million tokens).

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

Questions T3 already reports aren't repeated from the Claude Code files. **Open** selects the session when it's in the catalog. **Dismiss** hides an item in this browser until something new happens (a new item has a new id). Question text is redacted and shortened. "Check" items are hints: a long run may just be a long task, and a background command may have ended with its session. `GET /attention` returns the same list as JSON. Hidden in demo mode.

## Skills

Open **Skills** in the top bar to see every skill the hosts can load on this machine, or go to `#skills`. The list groups them as this template's skills, your other user skills, project skills (from `.claude/skills`, `.codex/skills` or `.agents/skills` in the folders your sessions ran in, and their parent folders) and plugin or built-in skills that sessions used but that aren't in a skills folder. Filter by Template, Project, Plugin or Unused, or search by name and description.

- **Summary:** how many skills are installed, used and unused; the ten most used, split into invoked (a skill call or a slash command), instructions read (an agent opened `SKILL.md`) and advisor calls; and a grid showing whether each template skill is installed for Claude Code, Codex and the shared `~/.agents/skills` folder (which Antigravity reads through `~/.gemini/config/skills.json`). A copy instead of a link is marked, because edits to the template don't reach a copy.
- **Skill page:** the description, the advisor role that loads it, where it's installed (linked or copy), counts, the sessions that used it most recently (click to open) and the `SKILL.md` instructions. Secrets are masked.

Usage comes from Claude Code and Codex session logs changed in the last 90 days (`MISSION_SKILL_DAYS` changes this). The first load reads them all, which can take a few seconds; after that only new lines are read. Advisor calls come from the dispatch log. `GET /skills` returns the list as JSON and `GET /skill?id=` returns one skill's text. Hidden in demo mode.

## Skill hints

The app suggests skills from what your sessions actually did (`hints.mjs` rules, `hints-data.mjs` scanning, `ai-hints.mjs` for the optional AI step).

- **Session → Overview → Skill hints:** fixed rules over the session's recorded actions, suggesting only skills you have installed:
  - *Missed skill* — database files edited (`.sql`, `migrations/`, `schema.prisma`, `alembic/`, `knexfile`, `drizzle`, `.db`/`.sqlite`) without `team-db-administrator`; three or more UI files without a designer/frontend skill; a large change without `team-planner`; code edits with no test run.
  - *Rework* — two or more failed check → edit → failed check cycles, or three back-edges to Implement: try `team-qa` / `team-reviewer`.
  - *Unreviewed delivery* — commit, push or PR with no review after the last edit.
  - *Read but not invoked* — Claude Code only (Codex activates a skill by reading it).
  Rules that rely on something being *absent* stay silent when a log could not be read fully (for example Codex `exec` calls it cannot unwrap). A skill counts as used when it was called, typed as a slash command, read (Codex), used through an advisor role or named in a delegated brief. Claude Code subagent logs are merged into their parent session.
- **Skills → Suggestions:** the same hints added up over the last 90 days (up to 300 sessions; logs are read 64 MB at a time in the background, and the page says while it is still reading), plus installed skills with no recorded use in Claude Code / Codex logs or advisor calls.
- **Skills → New skill ideas:** command sequences of three or more steps that repeat in at least three sessions, shown as allow-listed program + subcommand verbs only (git, npm, npx, pnpm, yarn, node, python, pytest, uv, pip, cargo, go, dotnet, docker, gh, make). Arguments, paths and other programs are dropped.
- **Dismiss / snooze:** each hint can be dismissed or snoozed for 7 days; this is stored in the browser (`mission.hints`).
- **Copy instruction:** every hint shows a ready-to-paste instruction (for example "Before committing or pushing, run the team-reviewer skill on the current diff and address its findings.") with a **Copy** button, to paste into your next prompt or a `CLAUDE.md` / `AGENTS.md` rule.
- **Create skill:** each New skill idea has **Create skill**, which opens an editable draft (name, one-line description, steps with placeholders for the arguments you use). Confirming writes `~/.agents/skills/<name>/SKILL.md` and links that folder into `~/.claude/skills` and `~/.codex/skills` where those hosts are installed (junctions on Windows, the same layout as `install.py`; `CLAUDE_CONFIG_DIR` and `CODEX_HOME` are honoured). It never overwrites: a name that exists in any of those folders is refused, and if a link fails everything this attempt created is removed. Names are lowercase words joined by single hyphens (no Windows reserved names); descriptions are one line up to 600 characters; bodies up to 16 KB and may not contain Claude Code's load-time command syntax (`` !`…` `` or ```` ```! ````). Draft descriptions say to use the skill only when asked, so a skill that pushes won't run on its own.
- **AI hints (optional):** off until you tick the opt-in box (stored in the browser). Choosing Claude or Codex runs that CLI once with a summary of stage ids and counts, activity counts, rule hints and your installed skill names and descriptions — no file paths, commands, titles or messages. Claude runs `claude.exe -p` with no tools, no MCP servers, no settings and no saved session; Codex runs `codex exec` read-only, ephemeral and with user config ignored, in a temporary folder. One run at a time, 120 s timeout. Only same-origin `POST /hints/ai` requests are accepted; set `MISSION_AI_HINTS=0` to turn the feature off on the server.

`GET /skills/hints` returns the aggregated hints and ideas, `GET /hints/ai/status` whether AI hints are enabled and which CLIs were found, and same-origin `POST /skills/create` creates a skill (201, or 400/409/413 with a reason). Hidden in demo mode except for sample session hints.

## Advisors & routing

Open **Advisors** in the top bar for team-wide views that are not tied to a session. The page loads only while shown and refreshes every 15 seconds.

- **Scoreboard:** every `advisor.py` attempt from the metadata-only dispatch log (`~/.config/agent-team/dispatches.jsonl`, or `TEAM_DISPATCH_LOG`). Pick a window (24h, 7d, 30d, All) and group by provider and model, by role, or by role and model. Columns: attempts, success rate, an outcome bar (success, quota, sign-in, error), median time of successful attempts and when it was last used. These count attempts, not tasks: one call that falls back counts once per provider tried. Success means a non-empty reply, not that the advice was right.
- **Routing:** the order each role tries for the chosen coordinator, including the `--small` order, which provider is skipped as the coordinator, and whether `~/.config/agent-team/models.json` or the built-in defaults apply. It comes from `advisor.py --routing-json`, so it always matches what the engine will do. Each step shows that role's 30-day success rate on that exact provider and model. Select **Configure models & order** to edit models, reorder or add/remove fallback steps per role, set default Codex/OpenCode models, save to `~/.config/agent-team/models.json` (`PUT /team/models`), or reset back to built-in defaults (`DELETE /team/models`).

To get the routing, the server runs `python <advisor.py> --routing-json` locally. It does this at most once a minute, or sooner when `advisor.py`, `models.json` or the Codex config changes. The command makes no provider calls and logs nothing. It uses the installed `~/.agents/skills/team/scripts/advisor.py`, falling back to this repository's copy. Set `MISSION_ADVISOR` to use another path, or `MISSION_PYTHON` to pick the interpreter. `GET /team` returns both views as JSON. The panel is hidden in demo mode.

## Coverage

- Claude Code 2.1.348 reads ~/.claude/projects JSONL (CLAUDE_CONFIG_DIR supported). Tool requests, edit basenames, message metadata and reported output tokens.
- Codex CLI 0.178.0 reads ~/.codex/sessions JSONL (CODEX_HOME supported). Turn IDs, cumulative reported tokens, tool requests and lifecycle events.
- Gemini CLI reads ~/.gemini/tmp/*/chats/session-*.json or JSONL. Fixture tested only. Antigravity 1.5.32 is a separate T3 lane.
- OpenCode 2.5.1 reads ~/.local/share/opencode/opencode.db session_message and session_v2 in read-only mode. Input plus output tokens and cost come from session totals. No calls to its generation API.
- T3 reads ~/.t3/userdata/statev2.sqlite v2 projections for recent runs, items, workspace basename and explicit handoffs. T3 thread IDs identify sessions and run IDs identify tasks. Schemas may change across versions.

GET /events returns the session catalog. GET /events?session=KEY streams snapshots over SSE every two seconds when changed. Events include provider, agentId, sessionId, timestamp (epoch ms), type, status, nullable taskId and parentAgentId, payload and optional usage or links. History comes directly from local stores. No new activity database, hooks or provider configuration changes; the only commands run are the read-only `advisor.py --routing-json` above and, when you press the opt-in AI hints button, one `claude` or `codex` call. The dashboard writes files only when you ask it to: `models.json` (Configure models) and a new skill folder (Create skill). Keep the listener local. Host and origin checks restrict browser access, but other processes on your machine can read it. Message and reasoning bodies, raw command lines, arguments and outputs are withheld. Identifiers, tool/model names and file/project basenames are filtered metadata and may still be sensitive.

## Interpretation

Only agents observed in the selected session appear. Activity is inferred from the latest observation for 90 seconds. Idle does not prove a process exited. Recent concurrent desks suggest parallel work. Connections animate for ten seconds after recorded transfers. Direct recipient, child and dependency IDs appear below the graph when reported. Absence of links does not imply agents worked independently. Tool and file events may be requests, not verified changes. No inferred billing.

The selected window includes one CLI file (last 2 MB and 90 normalized events), up to 180 OpenCode messages, or up to 100 T3 runs and 600 items, capped at 1,200 observations. Partial lines are ignored. Large single-document JSON files may be unavailable. CLI and T3 can both report the same work. Counts are scoped to the selected session. Tasks require IDs and pending means no terminal record observed. Token counts are the latest available report for the latest provider in this session. Codex duration starts at the first visible turn record. Warnings include unreadable sources.

Run `npm --prefix mission test` for isolated fixtures. With Chrome installed and the server running, `node mission/verify.mjs` checks demo controls, narrow layout and a live timestamp change. Generate a real agent event within 90 seconds. Set BROWSER_CHANNEL=msedge for Edge.
