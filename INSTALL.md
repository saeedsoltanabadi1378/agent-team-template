# Install and register the agent team

This guide sets up the multi-model team on a new machine, then shows how to register the four kinds of things the team is made of:

| Thing | What it is | Where it lives |
|---|---|---|
| **Skills** | The role instructions: `team`, `team-planner`, `team-reviewer` and so on | `skills/` in this repo, linked into each host |
| **Coordinators** | The host you chat with. It plans, delegates, applies changes and verifies | Claude Code, Codex, Antigravity (Gemini) or OpenCode |
| **Agents** | The workers. *Native* subagents run inside the coordinator's own host. *External advisors* are other hosts' CLIs, called by `advisor.py` | `skills/team/scripts/advisor.py` |
| **Models** | Which provider and model each role tries, in order | Built-in defaults, overridden by `~/.config/agent-team/models.json` |

**Quick install** (no clone needed; the npm package carries the dashboard and the whole team workflow):

```bash
npx agent-team-mission-control            # opens Mission Control on its Set up page
npx agent-team-mission-control install    # or: install from the terminal only, no browser
```

You can let your agent run it for you (section 1) or follow the steps yourself (sections 2–9).

---

## 1. Let your agent install it

Open Claude Code, Codex or Antigravity in any folder and paste this:

```text
Install the agent-team workflow on this machine with `npx agent-team-mission-control install`,
following the template's INSTALL.md, sections 2 to 6.
- Run `npx agent-team-mission-control install --dry-run` first, then the real install, then
  `npx agent-team-mission-control doctor`, and show me each output.
- Do not sign in to any CLI for me. If a CLI is missing or not signed in, stop and tell me the exact
  command I need to run (for example `claude auth login`, `codex login`, `agy login`).
- Do not create ~/.config/agent-team/models.json unless I ask for different models.
- Do not store any API key. If I want the paid fallback I will run setup_paid_key.py myself.
- Finish with a short table: host, CLI found, signed in, skills visible, and which providers
  `advisor.py --dry-run` will use for `review` and `qa` from this host.
```

Then do section 4 yourself (signing in), restart the host, and check section 6.

---

## 2. Prerequisites

| Need | Version | Check |
|---|---|---|
| Node.js | 24 or newer (runs the installer and the Mission Control dashboard) | `node --version` |
| Python | 3.11 or newer (3.9 works, but then Codex's model is read only from `TEAM_CODEX_MODEL` or `models.json`) | `python --version` (macOS/Linux: `python3`) |
| At least **one** host, ideally **two or more** | current | see section 4 |
| Git (optional) | any | only to install from a clone (section 3, *From a clone*) |

The scripts use only the Python standard library. Nothing gets installed with pip.

**Windows:** run the commands in PowerShell or Git Bash. The installer links skills with **directory junctions**, which need no admin rights and no Developer Mode.

One host on its own still works: it coordinates and uses its own native subagents. The multi-model part (an independent reviewer from a different model family, failover when you hit a usage limit) needs at least two hosts signed in.

---

## 3. Install the template

```bash
npx agent-team-mission-control
```

Mission Control opens on its **Set up** page and walks you through sections 3 to 6, one step at a time:

1. **Connect your agents:** checks Node, Python and Git, finds the Claude Code, Codex, Antigravity and OpenCode CLIs and checks whether each is signed in. If one isn't, it asks first, then opens a terminal running that CLI's own login command. **Use dashboard only** skips the rest.
2. **Install team skills:** copies the team template to `~/.agents/agent-team-template/` and links its skills and rules into the hosts you pick, previewing the changes first.
3. **Set up & test advisors:** writes `models.json` so advisors skip providers that aren't signed in, then checks your main host with a dry run and one optional real advisor call.
4. **Personalize:** learning from your corrections, and setting up a project.

You can skip any step and come back from Settings. It never signs in for you or sees your password; signing in always happens in the CLI's own terminal or browser window. The paid fallback key is in **Settings → Providers & keys**.

**Terminal only:**

```bash
npx agent-team-mission-control install --dry-run   # show what will change; writes nothing
npx agent-team-mission-control install             # --hosts codex,claude for only some hosts
npx agent-team-mission-control doctor
```

**Keep it as a command:** `npm install -g agent-team-mission-control`, then `agent-mission` (or `agent-team-mission-control`).

**From a clone** (contributors, or machines without Node). Mission Control started from a clone installs from that clone and makes no copy:

```bash
git clone <your-repo-url> agent-team-template
cd agent-team-template
python3 install.py --dry-run   # Windows: python install.py --dry-run
python3 install.py
```

`install.py` keeps **one copy** of the skills (`~/.agents/agent-team-template/`, or your clone) and links it everywhere, so updating that copy updates every host at once. The copy has a fixed place in your home folder because npm's own folders move (the `npx` cache is cleaned, and global packages move when you switch Node versions):

| Host | Skills it sees | Global rules file it reads (a marked block is added) |
|---|---|---|
| Shared root | `~/.agents/skills/` | — |
| Claude Code | `~/.claude/skills/` | `~/.claude/CLAUDE.md` |
| Codex | `~/.codex/skills/` | `~/.codex/AGENTS.md` |
| Antigravity (Gemini) | `~/.gemini/config/skills.json` → `~/.agents/skills` | `~/.gemini/config/AGENTS.md` |
| OpenCode | `~/.claude/skills/` (OpenCode reads it too) | `~/.config/opencode/AGENTS.md` |

The rules block sits between `<!-- agent-team:start -->` and `<!-- agent-team:end -->`. Everything outside it is yours: the installer never overwrites it, and `--uninstall` removes only the block.

| Flag | Use it when |
|---|---|
| `--dry-run` | You want to see the changes first |
| `--copy` | Links aren't possible (some synced or network drives). You must re-run after every `git pull` |
| `--replace` | A skill folder with the same name already exists and isn't a link. It's backed up first unless you add `--no-backup` |
| `--home <dir>` | You're installing for a different home folder |
| `--hosts codex,claude` | You only use some hosts. Skills and rules go only to those (`codex`, `claude`, `antigravity`, `opencode`; default all). Works with `--doctor` too |
| `--doctor` | Checking the install (section 6) |
| `--uninstall` | Removing the links, the `skills.json` entry and the rules blocks |

---

## 4. Install and sign in to each host

`advisor.py` runs each host's **CLI** without a window, using that CLI's own login. Install each CLI from its vendor's documentation, then sign in once in a normal terminal:

| Host | CLI | Sign in | Check | Models it can use |
|---|---|---|---|---|
| Claude Code | `claude` | `claude auth login` | `claude auth status` | aliases `sonnet`, `opus` or a full model ID |
| Codex | `codex` | `codex login` | `codex login status` | `model` in `~/.codex/config.toml` |
| Antigravity (Gemini) | `agy` | `agy login` | `agy usage` | `agy models` |
| OpenCode (optional, free tier) | `opencode-cli` (desktop app) or `opencode` | add the NVIDIA provider and its API key in OpenCode's provider settings | open OpenCode and send one message | `nvidia/...` model IDs |

If a CLI is installed somewhere `advisor.py` doesn't look, set its path: `TEAM_CLAUDE_BIN`, `TEAM_CODEX_BIN`, `TEAM_AGY_BIN`, `TEAM_OPENCODE_BIN`.

> **Restart each host after installing.** Hosts load skills and global rules when a session starts.

---

## 5. Register the coordinator

Every host can coordinate. The coordinator is simply **the chat you're typing in**. Open the host at the root of a repository and ask:

```text
Use the team workflow to <task or ticket key>
```

| You chat in | `--coordinator` | Its native workers | External advisors it can call |
|---|---|---|---|
| Claude Code | `claude` | `Agent` subagents | Antigravity, Codex (+ OpenCode for light roles) |
| Codex | `codex` | `spawn_agent` workers | Antigravity, Claude Code (+ OpenCode) |
| Antigravity (Gemini) | `antigravity` | `invoke_subagent` subagents | Claude Code, Codex (+ OpenCode) |
| OpenCode | `opencode` | `explore` / `general` agents | Antigravity, Claude Code, Codex. Small tasks only on the free tier |

Rules that matter:

- **The coordinator never calls its own provider as an advisor.** That subscription is kept for the coordinator and its native workers. So "Claude reviews" only happens when you coordinate from Codex or Antigravity.
- The global rules block already tells each host its own `--coordinator` value. `advisor.py` also detects the host from environment variables. To force one, set `TEAM_COORDINATOR=claude|codex|antigravity|opencode`.
- Modes: **Default** (external advisors, subscriptions first), **Deep** (also runs `architecture` before coding), **Budget** (only the coordinator's own subscription; you must ask for it).

---

## 6. Verify

```bash
python3 install.py --doctor
```

Every line under **Skills** and **Host rules** should say `OK`. A `MISS` under **CLIs** only matters for hosts you plan to use.

Then check the routing without spending any quota. A dry run makes no calls and needs no brief:

```bash
python3 ~/.agents/skills/team/scripts/advisor.py review --coordinator claude --dry-run
python3 ~/.agents/skills/team/scripts/advisor.py qa     --coordinator codex  --dry-run
```

On Windows PowerShell use `python "$HOME\.agents\skills\team\scripts\advisor.py" review --coordinator claude --dry-run`.

The output lists, in order, every provider and model that call would try.

Finally, one real call with a harmless brief proves the logins work:

```bash
echo "Suggest three boundary tests for a function that parses an ISO date string." \
  | python3 ~/.agents/skills/team/scripts/advisor.py qa --coordinator claude
```

The exit code tells you what happened:

| Exit | Meaning |
|---|---|
| `0` | The advisor's reply is printed |
| `1` | A provider failed or isn't signed in. The message names which one |
| `75` | No external advisor was left (all failed or hit their limits). The coordinator should use its native workers |

Inside each host, also confirm the skills are visible:

| Host | How to check |
|---|---|
| Claude Code | Type `/` and look for `team`, `team-planner` and the other `team-*` skills |
| Codex | Ask "list your skills" or open the skills picker |
| Antigravity | Ask "list your skills" |

---

## 7. Register agents (roles and skills)

Each **role** that `advisor.py` accepts maps to one skill. The skill's `SKILL.md` is put at the top of the brief, so every provider gets the same instructions:

| Role | Skill | Used for |
|---|---|---|
| `research` | `team-scout` | Trace code, dependencies and unknowns |
| `architecture` | `team-architect` | Boundaries, contracts, rollout risk (Deep mode) |
| `design` | `team-designer` | UI/UX spec or critique. Frontend work only |
| `db-administrator` | `team-db-administrator` | Database advice only. Assign execution to a native DBA worker. |
| `backend` | `team-backend-developer` | Backend patch and test draft |
| `frontend` | `team-frontend-developer` | Frontend patch and test draft |
| `implement` | `team-developer` | Shared or full-stack draft |
| `qa` | `team-qa` | Boundary and regression tests |
| `review` | `team-reviewer` | Independent review of a plan or diff |

These skills are not advisor roles. The coordinator or its native workers use them directly:

| Skill | What it does |
|---|---|
| `team` | Coordinator rules |
| `team-planner` | Local plans in `.agents/plans/<KEY>/` |
| `team-verifier` | Local builds and tests |
| `team-feature-research` | Needs web access, which advisors don't have |

Advisors get **no tools**: no files, no shell, no web. The coordinator sends them a short, sanitized brief of at most 12,000 characters and checks what comes back.

### Add your own skill

1. Create `skills/<name>/SKILL.md` with front matter (`name`, `description`), then re-run `python3 install.py`. New skills need the re-run; changes to existing skills don't.
2. For Codex's skill picker, add `skills/<name>/agents/openai.yaml` with `interface.display_name` and `short_description`.

### A project-specific team

A project can ship its own stricter versions of the skills without touching this template. For example, `acme-reviewer` with the project's build rules.

1. Put them in the project: `<repo>/.agents/skills/acme-*/SKILL.md`.
   - **Codex** reads `.agents/skills/` in the repo.
   - **Antigravity** reads the folders listed in `<repo>/.agents/skills.json`. `init_project.py` creates it; add `{"path": ".agents/skills"}`.
   - **Claude Code** reads `<repo>/.claude/skills/`. Link each skill there:
     - macOS/Linux: `ln -s ../../.agents/skills/acme-reviewer .claude/skills/acme-reviewer`
     - Windows: `New-Item -ItemType Junction -Path .claude\skills\acme-reviewer -Target .agents\skills\acme-reviewer`
2. Add `acme-team/scripts/advisor.py`: a thin wrapper that loads `~/.agents/skills/team/scripts/advisor.py` and calls its `main()` with:
   - `default_skills_dir`: the project's `.agents/skills` folder
   - `default_skill_prefix`: `"acme-"`
   - `allowed_roles`: for example `("qa", "research", "backend", "db-administrator", "review", "architecture")` for a backend-only project
   - `skill_map`: role → skill-name suffix
   - `ticket_pattern`: the project's ticket key format, for example `r"ACME-[0-9]+|UNTICKETED"`

   Routing, failover, logging and model settings all stay in the shared engine.
3. In the project's `AGENTS.md`, tell the coordinator to use `acme-team` instead of `team`.

---

## 8. Register models

### Built-in defaults

Each role has an ordered **chain** of providers. The built-in chains hold subscriptions only. The first provider that isn't the coordinator and doesn't fail answers. `qa` always uses its small-task chain (OpenCode first). `research`, `implement`, `backend` and `frontend` use it only with `--small`. If OpenCode fails, the chain falls back to the subscriptions. All of this can be changed per role (below, or in Mission Control → Models → Routing).

| Role | Default chain |
|---|---|
| `qa` | Antigravity `gemini-4-hydrogen-low` → Claude `sonnet` → Codex |
| `research` | Antigravity `gemini-4-carbon-medium` → Claude `sonnet` → Codex |
| `implement`, `backend`, `db-administrator` | Antigravity `gemini-4-neon-medium` → Claude `sonnet` → Codex |
| `frontend`, `design` | Claude `sonnet` → Antigravity `gemini-4-neon-medium` → Codex |
| `review` | Claude `sonnet` → Antigravity `claude-opus-5-5-medium` → Codex |
| `architecture` | Antigravity `claude-opus-5-5-high` → Claude `opus` → Codex |

"Codex" means the model in `~/.codex/config.toml`.

### Your own models: `~/.config/agent-team/models.json`

Copy [`templates/models.example.json`](templates/models.example.json) to `~/.config/agent-team/models.json`, or set `TEAM_MODELS_FILE` to another path. Then keep only what you want to change:

```json
{
  "codex_model": "gpt-6.3-astra",
  "opencode_model": "nvidia/nemotron-3-ultra-550b-a55b",
  "roles": {
    "review": [
      { "provider": "antigravity", "model": "gemini-4-carbon-high" },
      { "provider": "claude", "model": "opus" },
      { "provider": "codex", "model": null }
    ]
  }
}
```

- `provider` is `antigravity` (or `gemini`), `claude`, `codex` or `opencode` (or `nvidia`). Put providers in a different order to change who goes first.
- An `opencode` step uses its own `model`, or `opencode_model` when `null`. If it fails or is rate limited in auto routing, the next step is tried, and it never counts toward the paid fallback. An OpenCode coordinator skips it. On a free tier, keep briefs for such a role small and sanitized.
- `model: null` means "that CLI's default model".
- A role you leave out keeps its built-in chain. If an entry is invalid, `advisor.py` prints a warning and uses the built-in chain for that role. A broken file never blocks a dispatch.
- Order of precedence:
  - **Codex:** `TEAM_CODEX_MODEL`, then `models.json` `codex_model`, then `~/.codex/config.toml`.
  - **OpenCode:** `TEAM_OPENCODE_MODEL` (or `TEAM_NVIDIA_MODEL`), then `models.json` `opencode_model`, then the default.
- The file lives outside the repo, so `git pull` never overwrites it and each person keeps their own.

**Small tasks.** `role_options` sets, per role, when the cheap small-task chain is used (`"small": "never" | "small" | "always"`, where `small` means "when the call passes `--small`") and which providers and models it tries (`small_chain`, which may include `opencode`). Without a `small_chain` it is OpenCode, then the role's normal chain (only the normal chain when that already starts with `opencode`). `opencode_provider` picks the OpenCode provider (default `nvidia`; any provider OpenCode supports, such as `openrouter` or `groq`). Mission Control → Settings → **Providers & keys** saves that provider's API key into OpenCode for you.

```json
{
  "opencode_provider": "openrouter",
  "opencode_model": "qwen/qwen3-coder",
  "role_options": {
    "research": { "small": "never" },
    "review": { "small": "small", "small_chain": [
      { "provider": "opencode", "model": null },
      { "provider": "claude", "model": "haiku" }
    ] }
  }
}
```

**Your own advisor roles.** Any installed skill can join the advisor team. Add it under `custom_roles` with the skill's folder name and a one-line task; its chain goes under `roles` as usual (default: Claude `sonnet`, then Codex). Then call `advisor.py security …` like any built-in role. Mission Control's skill page has **Add to advisor team**, and the Routing tab has **Add a skill to the advisor team**.

```json
{
  "custom_roles": { "security": { "skill": "my-security-review", "task": "Find security issues and missing checks." } },
  "roles": { "security": [ { "provider": "claude", "model": "opus" }, { "provider": "codex", "model": null } ] }
}
```

Find valid model names with `agy models` (Antigravity), `claude --help` (`--model` takes `sonnet`, `opus` or a full ID) and your Codex account's model list. **Always confirm with `--dry-run`** (section 6) after editing.

Tips for choosing:

- **Reviewers and QA should come from a different model family** than the code's author. An independent reviewer catches more.
- Put cheap, fast models on `qa` and `--small` drafts. Put your strongest models on `review` and `architecture`.
- The **paid API fallback** isn't part of `models.json` (section 9).

---

## 9. Optional extras

### Paid API fallback

A direct Anthropic API call, used only when every non-coordinator subscription has hit its limit **and** the coordinator passes `--coordinator-exhausted`.

```bash
python3 setup_paid_key.py
```

The key is stored with Windows DPAPI, the macOS Keychain or a Linux file with 0600 permissions. It is never put in the repo. The fallback reserves $1 per call and caps spending at $5 per task, $10 per day and $100 per month. The ledger is `~/.config/agent-team/budget.sqlite3`; set `TEAM_API_BUDGET_DB` to move it.

### Bootstrap a repository

```bash
python3 init_project.py /path/to/repo
```

This writes `AGENTS.md`, `CLAUDE.md` and `.agents/skills.json`, filling in build and test commands from the detected stack, and adds `.agents/plans/` to `.gitignore`. Existing files are skipped unless you pass `--force`.

### Mission Control dashboard

```bash
npx agent-team-mission-control    # from a clone: npm --prefix mission ci && npm --prefix mission start
```

Open http://127.0.0.1:4178. Nothing is written until you press Apply, Save or Approve somewhere. The sidebar has **Report**, **Sessions**, **Skills** and **Models**; each session has Overview, **Plan & decisions** and Activity tabs. **Report** can **Analyze with AI** (your local Claude Code or Codex CLI) and every recommendation, tip and "what to do differently" has **Apply** (a line in CLAUDE.md / AGENTS.md, a new skill or a route change, each with Undo). **Skills** suggests new skills from workflows you repeat, and each skill's page can **Review with AI** and apply the rewrite. **Models** shows light work that ran on a bigger model than it needed, and its **Routing** tab sets which provider and model each advisor role tries, its small-task models, and lets you add any skill to the advisor team. **Settings → Providers & keys** holds the OpenCode provider and key and the paid fallback key. The **Needs attention** bell lists sessions waiting on your answer or approval, advisor CLIs that need signing in, failed calls and stuck runs. T3 Code is optional. See [mission/README.md](mission/README.md).

### Dispatch log

`advisor.py` appends one line of **metadata only** per attempt to `~/.config/agent-team/dispatches.jsonl`: role, provider, model, outcome and times. It never stores the brief or the reply. Set `TEAM_DISPATCH_LOG=off` to disable it, or set it to a path to move the log.

---

## 10. Update and uninstall

```bash
npx agent-team-mission-control@latest           # the sidebar shows "Update skills"; or, in a terminal:
npx agent-team-mission-control@latest install
npx agent-team-mission-control doctor
```

From a clone: `git pull` (linked installs pick up skill changes immediately), then `python3 install.py` only when a skill was added or removed, or with `--copy`.

Restart the hosts after an update.

To remove everything the installer added, use **Settings → Setup → Remove team workflow**, or run `python3 ~/.agents/agent-team-template/install.py --uninstall` (from a clone: `python3 install.py --uninstall`). Your own rules and your `models.json` stay.

---

## 11. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `<host>: not signed in for this environment` | Run that CLI's sign-in command (section 4) in a normal terminal. Hosts that isolate their profile, such as Antigravity under a wrapper that changes `GEMINI_HOME`, may lack a CLI login for their own provider. Auto routing skips that provider anyway |
| Exit `75`, "No remaining advisor" | Every candidate failed or hit its limit. Check `--dry-run`, sign in, or wait for the limit to reset. The coordinator continues with native workers |
| `Cannot detect the coordinator` | Pass `--coordinator ...` or set `TEAM_COORDINATOR` |
| `Provide 1-12000 characters on stdin` | The brief is empty or too long. Split a large review into several calls |
| Skills don't show up in a host | Restart the host, then run `install.py --doctor`. In Antigravity, check that `~/.gemini/config/skills.json` lists `~/.agents/skills` |
| `--doctor` shows `MISS` for a CLI you have | Set `TEAM_<HOST>_BIN` to its full path |
| `warning: ignoring .../models.json` | The JSON is invalid. Built-in models are used until it's fixed |
| A skill folder already exists and isn't a link | Run `install.py --replace` (it backs up the old folder first) |
| OpenCode always falls back | Normal on the free tier. Check that the NVIDIA provider is configured in OpenCode |
| OpenCode fails with `Database is not empty and has no session table` | An old CLI (v1, usually the npm `opencode-ai` package) is opening the database of a newer OpenCode 2 desktop app. `advisor.py` and Mission Control prefer the desktop app's own CLI (on Windows `%LOCALAPPDATA%\Programs\ai.opencode.desktop\opencode-cli.exe`) over `PATH`. If you still see it, check that the desktop app is installed or set `TEAM_OPENCODE_BIN` to its `opencode-cli`. To use it in your own terminal too, remove the old package (`npm uninstall -g opencode-ai`) or put the desktop CLI earlier on `PATH` |

## Security notes

- Advisors receive only the sanitized brief. Never put secrets, customer data, raw tickets or whole files in one.
- Advisor CLIs run in a temporary folder with no tools: Claude with `--tools ""`, Codex read-only and ignoring your config, Antigravity sandboxed. Their replies are suggestions that the coordinator checks before applying anything.
- Agent and model attribution stays in chat and in local `progress.md`. It never goes into issue-tracker comments.
