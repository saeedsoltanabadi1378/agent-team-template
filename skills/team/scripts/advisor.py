"""Run a bounded external consultation outside the project directory.

Works across Windows/macOS/Linux, any repository, and any coordinator
(Codex, Claude Code, Antigravity or OpenCode). In auto routing:
- The coordinator's own provider is always skipped.
- Light roles (qa, plus research/implement/backend/frontend with --small) try OpenCode (NVIDIA) first and
  automatically fall back to the subscription providers on any failure.
- Heavy roles (design, review, architecture, and standard research/implement/backend/frontend) use
  Antigravity / Claude Code / Codex subscriptions by default. models.json can add OpenCode to any of them.
models.json (TEAM_MODELS_FILE) can change every chain, add custom roles backed by any installed skill
("custom_roles"), and set per role when small tasks apply and which providers/models they use ("role_options").
"""
import argparse
import base64
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

IS_WIN = sys.platform == "win32"
IS_MAC = sys.platform == "darwin"

PROVIDERS = ("antigravity", "claude", "codex", "opencode")
SUBSCRIPTIONS = {"antigravity", "claude", "codex"}
ALIASES = {"gemini": "antigravity", "nvidia": "opencode"}
NVIDIA_DEFAULT_MODEL = "nvidia/nemotron-3-ultra-550b-a55b"
LIGHT_ROLES_ALWAYS = {"qa"}
LIGHT_ROLES_SMALL = {"qa", "research", "implement", "backend", "frontend"}

# Ordered subscription candidates per role: (provider, model). None = provider's configured default.
# Consecutive candidates belong to different subscriptions so a usage limit can fail over.
roles = {
    "qa": ([("antigravity", "gemini-4-hydrogen-low"), ("claude", "sonnet"), ("codex", None)],
           "Prioritize boundary tests and expected results."),
    "research": ([("antigravity", "gemini-4-carbon-medium"), ("claude", "sonnet"), ("codex", None)],
                 "Trace dependencies, evidence and unknowns."),
    "implement": ([("antigravity", "gemini-4-neon-medium"), ("claude", "sonnet"), ("codex", None)],
                  "Draft a minimal code patch and targeted tests."),
    "db-administrator": ([("antigravity", "gemini-4-neon-medium"), ("claude", "sonnet"), ("codex", None)],
                         "Draft database guidance with scope, verification and recovery steps. Do not execute."),
    "backend": ([("antigravity", "gemini-4-neon-medium"), ("claude", "sonnet"), ("codex", None)],
                "Draft a minimal backend patch and targeted regression tests."),
    "frontend": ([("claude", "sonnet"), ("antigravity", "gemini-4-neon-medium"), ("codex", None)],
                 "Draft a minimal frontend patch and targeted UI/component tests."),
    "review": ([("claude", "sonnet"), ("antigravity", "claude-opus-5-5-medium"), ("codex", None)],
               "Identify concrete regressions and missing tests."),
    "architecture": ([("antigravity", "claude-opus-5-5-high"), ("claude", "opus"), ("codex", None)],
                     "Assess consistency boundaries, contracts and rollout risks."),
    "design": ([("claude", "sonnet"), ("antigravity", "gemini-4-neon-medium"), ("codex", None)],
               "Produce a concise UI/UX spec or critique covering layout, states, design-system reuse, responsiveness, accessibility, and RTL/i18n."),
}
SKILLS = {"research": "scout", "architecture": "architect", "implement": "developer",
          "db-administrator": "db-administrator",
          "backend": "backend-developer", "frontend": "frontend-developer",
          "review": "reviewer", "qa": "qa", "design": "designer"}
quota = re.compile(r"hit your (?:\w+ )?limit|(?:usage|session|weekly|rate|request|capacity|credit)[ _-]?limit (?:reached|exceeded)|quota (?:has been )?(?:exceeded|exhausted|reached)|out of (?:credits|usage)|resource_exhausted|rate_limit_error|too many requests|(?:http|status)[: ]+429", re.I)
auth = re.compile(r"authentication required|authentication (?:failed|timed out)|not logged in|please (?:log ?in|sign in)|/login", re.I)
# Host session markers are not passed to child CLIs (nested-session guards, parent server attach).
STRIP = ("CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "ANTIGRAVITY_", "CODEX_THREAD_ID", "CODEX_SANDBOX")


def models_file():
    explicit = os.environ.get("TEAM_MODELS_FILE", "").strip()
    return Path(explicit).expanduser() if explicit else Path.home() / ".config" / "agent-team" / "models.json"


def load_models():
    """Optional user model registry (see INSTALL.md). A missing file means the built-in defaults."""
    path = models_file()
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        print(f"warning: ignoring {path}: {error}", file=sys.stderr)
        return {}
    if not isinstance(data, dict):
        print(f"warning: ignoring {path}: expected a JSON object", file=sys.stderr)
        return {}
    return data


ROLE_NAME = re.compile(r"[a-z0-9][a-z0-9_-]{0,40}")
SKILL_NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
LIGHT_MODES = ("never", "small", "always")
DEFAULT_CUSTOM_CHAIN = [("claude", "sonnet"), ("codex", None)]


def custom_roles(models=None):
    """User-added advisor roles from models.json "custom_roles": {role: {skill, task}}.

    The skill is the full folder name of an installed skill (e.g. "my-security-review"). Built-in names
    can't be replaced here; change their chain under "roles" instead."""
    raw = (load_models() if models is None else models).get("custom_roles")
    out = {}
    for role, info in (raw.items() if isinstance(raw, dict) else ()):
        if role in roles or not ROLE_NAME.fullmatch(str(role)) or not isinstance(info, dict):
            continue
        skill = str(info.get("skill") or "").strip()
        if not SKILL_NAME.fullmatch(skill) or len(skill) > 64:
            print(f"warning: models.json custom role {role!r} needs a valid skill folder name; ignored",
                  file=sys.stderr)
            continue
        task = str(info.get("task") or "").strip()[:400] or "Give concise, concrete advice for this task."
        out[role] = {"skill": skill, "task": task}
    return out


def all_roles(models=None):
    """Built-in role names, then custom ones."""
    return list(roles) + [r for r in custom_roles(models) if r not in roles]


def role_task(role, models=None):
    return roles[role][1] if role in roles else custom_roles(models)[role]["task"]


def role_skill_dir(role, skill_map=None, skill_prefix="team-", models=None):
    """Folder name of the skill whose instructions brief this role."""
    if role in roles or (skill_map and role in skill_map):
        return skill_prefix + (skill_map or SKILLS)[role]
    return custom_roles(models)[role]["skill"]


def _options(role, models=None):
    opts = ((load_models() if models is None else models).get("role_options") or {})
    opts = opts.get(role) if isinstance(opts, dict) else None
    return opts if isinstance(opts, dict) else {}


def light_mode(role, models=None):
    """When a role tries its small-task chain first: never, with --small, or always."""
    mode = _options(role, models).get("small")
    if mode in LIGHT_MODES:
        return mode
    return "always" if role in LIGHT_ROLES_ALWAYS else "small" if role in LIGHT_ROLES_SMALL else "never"


def _chain(role, chain, allowed, label):
    out = []
    for item in chain if isinstance(chain, list) else [None]:
        name = ALIASES.get(str(item.get("provider", "")).lower(), str(item.get("provider", "")).lower()) \
            if isinstance(item, dict) else None
        model = item.get("model") if isinstance(item, dict) else None
        if name not in allowed or not (model is None or (isinstance(model, str) and model.strip())):
            print(f"warning: models.json {label} {role!r} has an invalid entry {item!r}; using the default",
                  file=sys.stderr)
            return None
        out.append((name, model.strip() if model else None))
    return out or None


def role_candidates(role, models=None):
    """Ordered (provider, model) chain for a role: models.json "roles" entry (may include opencode) or the
    built-in one, which holds subscriptions only."""
    models = load_models() if models is None else models
    default = list(roles[role][0]) if role in roles else list(DEFAULT_CUSTOM_CHAIN)
    chain = (models.get("roles") or {}).get(role)
    if chain is None:
        return default
    return _chain(role, chain, set(PROVIDERS), "role") or default


def small_candidates(role, models=None):
    """The small-task chain: role_options.<role>.small_chain (may include opencode), else OpenCode then the
    role's normal chain. A normal chain that already starts with OpenCode is used as it is, so the model
    chosen there goes first."""
    models = load_models() if models is None else models
    custom = _options(role, models).get("small_chain")
    if custom is not None:
        chain = _chain(role, custom, set(PROVIDERS), "small chain of role")
        if chain:
            return chain
    chain = role_candidates(role, models)
    return chain if chain[0][0] == "opencode" else [("opencode", None)] + chain


def plan_candidates(role, coordinator, provider="auto", small=False):
    """The attempts route() will make, in order, with resolved models."""
    if provider == "opencode":
        candidates = [c for c in role_candidates(role) if c[0] == "opencode"] or [("opencode", None)]
    else:
        mode = light_mode(role)
        if provider == "auto" and coordinator != "opencode" and (
            mode == "always" or (small and mode == "small")
        ):
            candidates = small_candidates(role)
        else:
            candidates = role_candidates(role)
    planned = []
    for name, model in candidates:
        if provider == "auto" and name == coordinator:
            continue  # the coordinator's own provider is reserved for the coordinator and its native workers
        if provider not in ("auto", name):
            continue
        if name == "opencode":
            model = model or opencode_model()
            # The default small chain is OpenCode plus the role chain, which may name the same model.
            if (name, model) in planned:
                continue
        else:
            model = model or (codex_model() if name == "codex" else None)
        planned.append((name, model))
    return planned


def routing_matrix(role_names=None, skill_map=None, skill_prefix="team-"):
    """Effective routing for dashboards: per role, the chain and the attempts for each coordinator."""
    path = models_file()
    models = load_models()
    out = {"models_file": str(path) if path.is_file() else None, "coordinators": list(PROVIDERS),
           "codex_model": codex_model(), "opencode_model": opencode_model(),
           "opencode_provider": opencode_provider(), "roles": {}}
    names = list(role_names or roles)
    names += [r for r in custom_roles(models) if r not in names]
    for role in names:
        mode = light_mode(role, models)
        light = None if mode == "never" else mode
        small_chain = _options(role, models).get("small_chain")
        out["roles"][role] = {
            "skill": role_skill_dir(role, skill_map, skill_prefix, models),
            "task": role_task(role, models),
            "custom": role not in roles,
            "light": light,
            "light_default": "always" if role in LIGHT_ROLES_ALWAYS else "small" if role in LIGHT_ROLES_SMALL else None,
            "chain": [[n, m] for n, m in role_candidates(role, models)],
            "small_chain": [[n, m] for n, m in small_candidates(role, models)] if small_chain is not None else None,
            "plans": {c: {"normal": [[n, m] for n, m in plan_candidates(role, c)],
                          "small": [[n, m] for n, m in plan_candidates(role, c, small=True)] if light == "small" else None}
                      for c in PROVIDERS},
        }
    return out


def detect_coordinator():
    explicit = os.environ.get("TEAM_COORDINATOR", "").strip().lower()
    if explicit:
        return ALIASES.get(explicit, explicit)
    if os.environ.get("ANTIGRAVITY_AGENT") or os.environ.get("ANTIGRAVITY_CONVERSATION_ID"):
        return "antigravity"
    if os.environ.get("CLAUDECODE"):
        return "claude"
    if os.environ.get("CODEX_THREAD_ID") or os.environ.get("CODEX_SANDBOX"):
        return "codex"
    if os.environ.get("OPENCODE") or os.environ.get("OPENCODE_CLIENT") or os.environ.get("OPENCODE_SESSION_ID"):
        return "opencode"
    return None


def child_env():
    return {k: v for k, v in os.environ.items() if not k.startswith(STRIP)}


def codex_model():
    model = os.environ.get("TEAM_CODEX_MODEL", "").strip() or load_models().get("codex_model")
    if isinstance(model, str) and model.strip():
        return model.strip()
    try:
        import tomllib
        with open(Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")) / "config.toml", "rb") as f:
            return tomllib.load(f).get("model")
    except Exception:
        return None


def which(name, *fallbacks):
    found = shutil.which(name)
    if found:
        return found
    for path in fallbacks:
        if Path(path).exists():
            return str(path)
    return name


def agy_cli():
    explicit = os.environ.get("TEAM_AGY_BIN", "").strip()
    if explicit:
        return explicit
    if IS_WIN:
        return which("agy.exe", Path.home() / ".gemini/bin/agy.exe", Path.home() / "AppData/Local/agy/bin/agy.exe")
    return which("agy", Path.home() / ".gemini/bin/agy", Path.home() / ".local/bin/agy",
                 "/usr/local/bin/agy", "/opt/homebrew/bin/agy")


def claude_cli():
    explicit = os.environ.get("TEAM_CLAUDE_BIN", "").strip()
    if explicit:
        return explicit
    if IS_WIN:
        return which(
            "claude.exe",
            Path.home() / "AppData/Roaming/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe",
            Path.home() / ".local/bin/claude.exe",
        )
    return which("claude", Path.home() / ".local/bin/claude", "/usr/local/bin/claude", "/opt/homebrew/bin/claude")


def codex_cli():
    explicit = os.environ.get("TEAM_CODEX_BIN", "").strip()
    if explicit:
        return explicit
    if IS_WIN:
        return which("codex.exe", "codex")
    return which("codex", Path.home() / ".local/bin/codex", "/usr/local/bin/codex", "/opt/homebrew/bin/codex")


def opencode_desktop_clis():
    """Where OpenCode Desktop keeps its bundled CLI."""
    if IS_WIN:
        local = os.environ.get("LOCALAPPDATA", "").strip()
        base = (Path(local) if local else Path.home() / "AppData/Local") / "Programs/ai.opencode.desktop"
        return [base / "opencode-cli.exe", base / "resources/opencode-cli.exe"]
    if IS_MAC:
        app = "OpenCode.app/Contents/Resources/opencode-cli"
        return [Path("/Applications") / app, Path.home() / "Applications" / app]
    return []


def opencode_cli():
    """The desktop app's CLI wins over PATH: an old npm "opencode" (v1) can't open a v2 database."""
    explicit = os.environ.get("TEAM_OPENCODE_BIN", "").strip()
    if explicit:
        return explicit
    for candidate in opencode_desktop_clis():
        if candidate.is_file():
            return str(candidate)
    for name in ("opencode-cli", "opencode"):
        found = shutil.which(name)
        if found:
            return found
    if not IS_WIN:
        for name in ("opencode-cli", "opencode"):
            candidate = Path.home() / ".local/bin" / name
            if candidate.is_file():
                return str(candidate)
    return "opencode-cli"


def opencode_provider():
    """OpenCode provider id the light model is called through (models.json "opencode_provider", default nvidia)."""
    configured = load_models().get("opencode_provider")
    configured = configured.strip() if isinstance(configured, str) else ""
    value = os.environ.get("TEAM_OPENCODE_PROVIDER") or configured or "nvidia"
    return value if re.fullmatch(r"[\w.-]{1,60}", value) else "nvidia"


def opencode_model():
    configured = load_models().get("opencode_model")
    configured = configured.strip() if isinstance(configured, str) else ""
    return (os.environ.get("TEAM_OPENCODE_MODEL") or os.environ.get("TEAM_NVIDIA_MODEL")
            or configured or NVIDIA_DEFAULT_MODEL)


def _opencode_state_file():
    state_root = Path(os.environ.get("XDG_STATE_HOME", str(Path.home() / ".local" / "state")))
    return state_root / "opencode" / "service.json"


def _read_opencode_service():
    state = _opencode_state_file()
    if not state.exists():
        return None
    try:
        data = json.loads(state.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    url, password = data.get("url"), data.get("password")
    return (url, password) if url and password else None


def _wake_opencode_service():
    subprocess.run(
        [opencode_cli(), "api", "GET", "/api/info"],
        capture_output=True, env=child_env(), encoding="utf-8", errors="replace", timeout=20,
    )
    return _read_opencode_service()


def consult_opencode(model, prompt):
    """Return (returncode, reply, stderr) via OpenCode's stateless generate endpoint."""
    svc = _read_opencode_service() or _wake_opencode_service()
    if not svc:
        return 1, "", "OpenCode service state missing; check opencode-cli"
    body = json.dumps({"prompt": prompt, "model": {"providerID": opencode_provider(), "id": model}}).encode("utf-8")
    for attempt in range(2):
        url, password = svc
        token = base64.b64encode(f"opencode:{password}".encode("utf-8")).decode("ascii")
        req = urllib.request.Request(
            url.rstrip("/") + "/api/experimental/generate/text",
            data=body,
            method="POST",
            headers={"Authorization": "Basic " + token, "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=150) as resp:
                payload = json.loads(resp.read().decode("utf-8", "replace"))
                text = (payload.get("data") or {}).get("text", "").strip()
                return 0, text, ""
        except urllib.error.HTTPError as e:
            if e.code == 404 and attempt == 0:
                time.sleep(0.5)
                continue
            return e.code, "", e.read().decode("utf-8", "replace").strip()
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            timed_out = isinstance(e, TimeoutError) or (
                isinstance(e, urllib.error.URLError) and isinstance(getattr(e, "reason", None), TimeoutError)
            )
            if attempt == 0 and not timed_out:
                svc = _wake_opencode_service()
                if svc:
                    continue
            return 1, "", str(e)
        except (ValueError, AttributeError):
            return 1, "", "OpenCode returned an unreadable response"
    return 1, "", "OpenCode request failed"


def consult(provider, model, prompt):
    """Return (returncode, reply, stderr)."""
    if provider == "opencode":
        return consult_opencode(model, prompt)
    with tempfile.TemporaryDirectory() as cwd:
        stdin, timeout, last = prompt, 150, None
        if provider == "antigravity":
            command = [agy_cli(), "--sandbox", "--disable-slash-commands", "--model", model,
                       "--print-timeout", "120s", "--print", prompt]
            stdin = ""
        elif provider == "claude":
            command = [claude_cli(), "--model", model, "--tools", "", "--strict-mcp-config",
                       "--no-session-persistence", "-p"]
        else:
            # User config is ignored so no MCP servers/connectors reach the advisor; auth still loads.
            last = Path(cwd) / "last-message.txt"
            command = [codex_cli(), "exec", "--sandbox", "read-only",
                       "--skip-git-repo-check", "--ephemeral", "--ignore-user-config",
                       "--ignore-rules", "--color", "never", "-o", str(last)]
            if model:
                command += ["-m", model]
            command.append("-")
            timeout = 300
        result = subprocess.run(command, cwd=cwd, input=stdin, capture_output=True, env=child_env(),
                                encoding="utf-8", errors="replace", timeout=timeout)
        reply = result.stdout.strip()
        if last is not None:
            reply = last.read_text(encoding="utf-8", errors="replace").strip() if last.exists() else ""
            if result.returncode:
                reply = reply or result.stdout.strip()
        return result.returncode, reply, result.stderr


DISPATCH_PARENTS = {
    "claude": "CLAUDE_CODE_SESSION_ID",
    "t3": "T3CODE_THREAD_ID",
    "codex": "CODEX_THREAD_ID",
    "gemini": "GEMINI_SESSION_ID",
    "opencode": "OPENCODE_SESSION_ID",
}
SAFE_ID = re.compile(r"^[\w.:@-]{1,120}$")


def record_dispatch(**fields):
    """Append one metadata-only line per advisor attempt for local dashboards.

    Never records the brief, prompt or reply. TEAM_DISPATCH_LOG=off disables it.
    Failures are ignored: monitoring must never break a dispatch.
    """
    target = os.environ.get("TEAM_DISPATCH_LOG", "")
    if target.lower() in ("off", "0", "false", "none"):
        return
    try:
        path = Path(target) if target else Path.home() / ".config" / "agent-team" / "dispatches.jsonl"
        parents = {k: os.environ[v] for k, v in DISPATCH_PARENTS.items()
                   if SAFE_ID.match(os.environ.get(v, ""))}
        line = {"v": 1, "parents": parents, "pid": os.getpid(), **fields}
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(line, ensure_ascii=False) + "\n")
    except Exception:
        pass


def _iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + f".{int(t % 1 * 1000):03d}Z"


def route(role, brief, coordinator, provider="auto", ticket="UNTICKETED", coordinator_exhausted=False,
          small=False, skills_dir=None, skill_prefix="team-", skill_map=None):
    task = role_task(role)
    candidates = plan_candidates(role, coordinator, provider, small)

    skills_root = Path(skills_dir) if skills_dir else Path(__file__).resolve().parents[2]
    path = skills_root / role_skill_dir(role, skill_map, skill_prefix) / "SKILL.md"
    if not path.is_file() and role not in roles:
        # Custom roles may point at a skill installed for one host only.
        for root in (Path.home() / ".agents" / "skills", Path.home() / ".claude" / "skills",
                     Path.home() / ".codex" / "skills"):
            if (root / role_skill_dir(role) / "SKILL.md").is_file():
                path = root / role_skill_dir(role) / "SKILL.md"
                break
    instructions = path.read_text(encoding="utf-8").split("---", 2)[2].strip()
    prompt = instructions + "\n" + task + " Use only supplied data. No tools, files or actions. Be concise. Data:\n" + brief

    sub_exhausted = 0
    for name, model in candidates:
        if name == "opencode":
            print(f"{role}: opencode {opencode_provider()}/{model} [coordinator={coordinator}]", file=sys.stderr)
        else:
            print(f"{role}: {name} {model or '(default model)'} [coordinator={coordinator}]", file=sys.stderr)

        started = time.time()
        shown = f"{opencode_provider()}/{model}" if name == "opencode" else model

        def note(outcome, exit_code=None, _name=name, _model=shown, _start=started):
            record_dispatch(role=role, provider=_name, model=_model, coordinator=coordinator,
                            ticket=ticket, outcome=outcome, exit=exit_code,
                            start=_iso(_start), end=_iso(time.time()))

        try:
            code, reply, err = consult(name, model, prompt)
        except (OSError, subprocess.TimeoutExpired) as error:
            note("error")
            if name == "opencode" and provider == "auto":
                print(f"opencode: unavailable/failed ({type(error).__name__}); falling back", file=sys.stderr)
            else:
                print(f"{name}: {type(error).__name__}", file=sys.stderr)
            continue

        diagnostic = err + "\n" + reply if code else reply[:200]
        is_quota = (name == "opencode" and code == 429) or bool(code and quota.search(diagnostic))
        is_auth = (name == "opencode" and code == 401) or bool(code and auth.search(diagnostic))

        if is_quota:
            note("quota", code)
        elif is_auth:
            note("auth", code)
        elif code or not reply:
            note("error", code)
        else:
            note("success", 0)

        if name == "opencode":
            if is_quota:
                if provider == "auto":
                    print("opencode: usage limit; falling back", file=sys.stderr)
                    continue
                print("opencode: usage limit", file=sys.stderr)
                return 75
            if is_auth:
                if provider == "auto":
                    print("opencode: unavailable/not signed in; falling back", file=sys.stderr)
                    continue
                print(f"opencode: not signed in / {opencode_provider()} key missing in OpenCode", file=sys.stderr)
                return 1
            if code or not reply:
                detail = f"exit {code}" if code else "empty reply"
                if provider == "auto":
                    print(f"opencode: unavailable/failed ({detail}); falling back", file=sys.stderr)
                    continue
                print(f"opencode: failed ({detail}); check the OpenCode {opencode_provider()} provider", file=sys.stderr)
                return 1
            print(reply)
            return 0

        if is_quota:
            sub_exhausted += 1
            print(f"{name}: usage limit", file=sys.stderr)
            continue
        if is_auth:
            print(f"{name}: not signed in for this environment (CLI login missing; check GEMINI_HOME/CODEX_HOME/"
                  "CLAUDE_CONFIG_DIR of the coordinator host)", file=sys.stderr)
            return 1
        if code or not reply:
            print(f"{name}: failed (exit {code}); check provider", file=sys.stderr)
            return 1
        print(reply)
        return 0

    required_subs = len(SUBSCRIPTIONS - ({coordinator} if coordinator in SUBSCRIPTIONS else set()))
    if provider == "auto" and coordinator_exhausted and sub_exhausted >= required_subs:
        paid_mod = sys.modules.get("paid")
        if paid_mod is None:
            scripts_dir = str(Path(__file__).resolve().parent)
            if scripts_dir not in sys.path:
                sys.path.insert(0, scripts_dir)
            import paid as paid_mod
        started = time.time()
        code = paid_mod.fallback(prompt, ticket)
        record_dispatch(role=role, provider="anthropic-api", model=None, coordinator=coordinator,
                        ticket=ticket, outcome="success" if code == 0 else "error", exit=code,
                        start=_iso(started), end=_iso(time.time()))
        return code
    print(f"No remaining advisor; coordinator ({coordinator}) should use its native workers or report the blocker.",
          file=sys.stderr)
    return 75


def main(argv=None, default_skills_dir=None, default_skill_prefix="team-",
         ticket_pattern=r"[A-Z0-9][A-Z0-9_-]{0,31}",
         ticket_error="Expected ticket/bucket key matching [A-Z0-9][A-Z0-9_-]{0,31} (e.g. PROJ-42 or UNTICKETED)",
         allowed_roles=None, skill_map=None):
    # Windows pipes may default to cp1252. Project wrappers also call main().
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("role", nargs="?", choices=(list(allowed_roles) + [r for r in custom_roles() if r not in allowed_roles])
                        if allowed_roles else all_roles())
    parser.add_argument("--coordinator", type=str.lower, choices=PROVIDERS + tuple(ALIASES),
                        help="host running this workflow; default: $TEAM_COORDINATOR or auto-detect")
    parser.add_argument("--provider", type=str.lower, choices=("auto",) + PROVIDERS + tuple(ALIASES),
                        default="auto")
    parser.add_argument("--ticket", "--bucket", dest="ticket", default="UNTICKETED", type=str.upper,
                        help="budget bucket / issue key (e.g. PROJ-42, GH-99, UNTICKETED)")
    parser.add_argument("--coordinator-exhausted", "--codex-exhausted", dest="coordinator_exhausted",
                        action="store_true",
                        help="coordinator's own subscription has no worker left (enables paid Sonnet fallback)")
    parser.add_argument("--small", action="store_true",
                        help="Use the role's small-task chain (default: OpenCode first) when its small mode allows it; qa always does in auto mode")
    parser.add_argument("--routing-json", action="store_true",
                        help="Print every role's effective routing for every coordinator as JSON, then exit (no calls)")
    parser.add_argument("--dry-run", action="store_true",
                        help="Print the providers and models this call would try, in order, then exit (no brief, no calls)")
    parser.add_argument("--skills-dir", default=default_skills_dir,
                        help="Override root directory containing role skills")
    parser.add_argument("--skill-prefix", default=default_skill_prefix,
                        help="Override role skill directory prefix (e.g. team-)")
    args = parser.parse_args(argv)
    if args.routing_json:
        print(json.dumps(routing_matrix(allowed_roles or tuple(roles), skill_map, args.skill_prefix)))  # custom roles added inside
        return 0
    if not args.role:
        parser.error("the following arguments are required: role")
    if not re.fullmatch(ticket_pattern, args.ticket):
        parser.error(ticket_error)
    coordinator = ALIASES.get(args.coordinator, args.coordinator) if args.coordinator else detect_coordinator()
    if coordinator not in PROVIDERS:
        parser.error("Cannot detect the coordinator; pass --coordinator codex|claude|antigravity|opencode")
    provider = ALIASES.get(args.provider, args.provider)
    if args.dry_run:
        source = models_file() if models_file().is_file() else "built-in defaults"
        print(f"{args.role} [coordinator={coordinator}, provider={provider}, small={args.small}] models: {source}")
        planned = plan_candidates(args.role, coordinator, provider, args.small)
        for n, (name, model) in enumerate(planned, 1):
            shown = f"{opencode_provider()}/{model}" if name == "opencode" else (model or "(host default model)")
            print(f"  {n}. {name} {shown}")
        if not planned:
            print("  (none: no external advisor for this role; the coordinator uses its native workers)")
        return 0
    brief = sys.stdin.read(12001).strip()
    if not brief or len(brief) > 12000:
        parser.error("Provide 1-12000 characters on stdin.")
    return route(args.role, brief, coordinator, provider, args.ticket, args.coordinator_exhausted, args.small,
                 args.skills_dir, args.skill_prefix, skill_map=skill_map)


if __name__ == "__main__":
    sys.exit(main())
