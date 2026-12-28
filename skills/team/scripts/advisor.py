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

A provider that runs out of usage is remembered in exhausted.json (TEAM_EXHAUSTED_FILE) and left out of routing
until its usage resets; see --status, --mark-exhausted and --clear-exhausted.
"""
import argparse
import base64
from datetime import datetime, timedelta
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
# How long a provider stays out after a usage limit whose reset time isn't in the error text (seconds).
EXHAUSTED_DEFAULT = {"antigravity": 5 * 3600, "claude": 5 * 3600, "codex": 5 * 3600, "opencode": 15 * 60}
EXHAUSTED_MIN, EXHAUSTED_MAX = 60, 7 * 86400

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


def exhausted_file():
    explicit = os.environ.get("TEAM_EXHAUSTED_FILE", "").strip()
    return Path(explicit).expanduser() if explicit else Path.home() / ".config" / "agent-team" / "exhausted.json"


def _timestamp(text):
    """Epoch seconds of an ISO-8601 time (no offset = local time), or None."""
    text = re.sub(r"\.\d+", "", str(text).strip())
    text = re.sub(r"[Zz]$", "+00:00", text)
    text = re.sub(r"([+-]\d\d)(\d\d)$", r"\1:\2", text)
    try:
        return datetime.fromisoformat(text).timestamp()
    except (ValueError, OverflowError, OSError):
        return None


def _local_iso(t):
    return datetime.fromtimestamp(t).astimezone().isoformat(timespec="seconds")


def local_time(iso):
    t = _timestamp(iso)
    return datetime.fromtimestamp(t).strftime("%Y-%m-%d %H:%M") if t is not None else str(iso)


_UNIT = r"(?:weeks?|wks?|days?|hours?|hrs?|milliseconds?|msecs?|ms|minutes?|mins?|seconds?|secs?|w|d|h|m|s)(?![a-z])"
_SPAN = re.compile(r"(\d+(?:\.\d+)?)\s*(" + _UNIT + ")", re.I)
_SPANS = r"((?:\d+(?:\.\d+)?\s*" + _UNIT + r"(?:\s*,)?\s*(?:and\s+)?)+)"
_SECONDS = {"w": 7 * 86400, "d": 86400, "h": 3600, "m": 60, "s": 1}
_RESET = r"(?:resets?|try again|retry|available again)"
_CLOCK = r"(\d{1,2})(?![\d-])(?::(\d\d))?\s*([ap]\.?m\.?(?![a-z]))?"
_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")


def _span_seconds(text):
    total = 0.0
    for number, unit in _SPAN.findall(text):
        unit = unit.lower()
        total += float(number) * (0.001 if unit.startswith(("ms", "mil")) else _SECONDS[unit[0]])
    return total


def _hour_minute(hour, minute, half):
    """A clock reading as (hour, minute) on the 24h clock, or None."""
    hour, minute, half = int(hour), int(minute or 0), (half or "").lower()[:1]
    if half:
        if not 1 <= hour <= 12:
            return None
        hour = hour % 12 + (12 if half == "p" else 0)
    return (hour, minute) if hour < 24 and minute < 60 else None


def _month_day(text, now):
    """"resets Mar 14 at 5pm", "try again at Mar 14th, 2026 9:00 AM" as local epoch seconds, or None."""
    found = re.search(_RESET + r"(?:\s+(?:at|on))?\s+(" + "|".join(_MONTHS) + r")[a-z]*\.?\s+(\d{1,2})(?!\d)"
                      r"(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?(?:,?\s*(?:at\s+)?" + _CLOCK + ")?", text, re.I)
    if not found:
        return None
    month, day, year, hour, minute, half = found.groups()
    clock = _hour_minute(hour, minute, half) if minute or half else (0, 0)
    if clock is None:
        return None
    today = datetime.fromtimestamp(now)
    try:
        at = datetime(int(year or today.year), _MONTHS.index(month.lower()) + 1, int(day), *clock)
        if not year and at <= today:
            at = at.replace(year=at.year + 1)
            if at - today > timedelta(days=31):  # not just over New Year: it is a date in the past
                return None
        return at.timestamp()
    except (ValueError, OverflowError, OSError):
        return None


def parse_reset(text, now=None):
    """When a usage-limit message says usage comes back, as epoch seconds clamped to 1 minute..7 days.

    None when it says nothing usable, including a time that has already passed."""
    now = time.time() if now is None else now
    text = str(text or "")
    until = None
    iso = re.search(r"(?:reset|retry|until|again|available)[^\n]{0,40}?"
                    r"(\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)", text, re.I)
    if iso:
        until = _timestamp(iso.group(1))
    if until is None:
        epoch = re.search(r"(?:reset[^\d\n]{0,30}|limit reached\s*\|\s*)(\d{10})(?:\d{3})?(?!\d)", text, re.I)
        if epoch:
            until = float(epoch.group(1))
    if until is None:
        span = re.search(_RESET + r"\s*(?:in|after)\s+" + _SPANS, text, re.I)
        if span:
            until = now + _span_seconds(span.group(1))
    if until is None:
        delay = re.search(r"retry[_-]?delay[\"']?\s*[:=]\s*[\"']?(\d+(?:\.\d+)?\s*(?:ms|s))(?![a-z])", text, re.I)
        if delay:
            until = now + _span_seconds(delay.group(1))
    if until is None:
        after = re.search(r"retry[- ]?after[\"']?\s*[:=]?\s*[\"']?(\d+)(?![\d:-])", text, re.I)
        if after:
            until = now + int(after.group(1))
    if until is None:
        until = _month_day(text, now)
    if until is None:
        clock = re.search(_RESET + r"(\s+at)?\s+" + _CLOCK, text, re.I)
        if clock and any(clock.group(i) for i in (1, 3, 4)):
            reading = _hour_minute(*clock.group(2, 3, 4))
            if reading:
                base = datetime.fromtimestamp(now)
                at = base.replace(hour=reading[0], minute=reading[1], second=0, microsecond=0)
                until = (at if at > base else at + timedelta(days=1)).timestamp()
    if until is None or until <= now:
        return None
    return min(max(until, now + EXHAUSTED_MIN), now + EXHAUSTED_MAX)


def read_exhausted(now=None):
    """Active out-of-usage entries by provider. A missing or damaged file means none. Expired entries, and ones
    with an unreadable time or one more than 7 days ahead, are dropped."""
    now = time.time() if now is None else now
    try:
        entries = json.loads(exhausted_file().read_text(encoding="utf-8"))["providers"]
        items = entries.items()
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return {}
    return {name: entry for name, entry in items
            if exhausted_name(name) and isinstance(entry, dict)
            and now < (_timestamp(entry.get("until")) or 0) <= now + EXHAUSTED_MAX}


def exhausted_name(name):
    """A provider, or "opencode/<OpenCode provider>": OpenCode limits are per OpenCode provider, so one
    provider's limit (such as OpenCode's own free tier) doesn't pause steps that call another."""
    return name in PROVIDERS or bool(isinstance(name, str) and re.fullmatch(r"opencode/[\w.-]{1,60}", name))


def opencode_exhausted_key(via=None):
    return f"opencode/{via or opencode_provider()}"


def step_exhausted(entries, name, via=None):
    """The out-of-usage entry that stops a step, if any: its provider's, or for OpenCode its OpenCode provider's."""
    if name in entries:
        return entries[name]
    return entries.get(opencode_exhausted_key(via)) if name == "opencode" else None


def write_exhausted(providers):
    """Atomically replace the state file. Failures only warn: bookkeeping must never break a dispatch."""
    path = exhausted_file()
    temp = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, prefix=path.name,
                                         suffix=".tmp", delete=False) as f:
            temp = f.name
            json.dump({"providers": providers}, f, indent=2)
        for attempt in range(5):
            try:
                os.replace(temp, path)
                return True
            except PermissionError:  # Windows: another process is reading the file
                if attempt == 4:
                    raise
                time.sleep(0.05)
    except OSError as error:
        print(f"warning: could not write {path}: {error}", file=sys.stderr)
        if temp:
            Path(temp).unlink(missing_ok=True)
    return False


def _reason(text):
    """A short note for the state file, without addresses, links, paths or key-like strings."""
    text = re.sub(r"\S+@\S+|\w+://\S+|(?:[A-Za-z]:)?[\\/]\S+|[A-Za-z0-9_+=-]{24,}", "...", str(text))
    return " ".join(re.sub(r"[^ -~\u00b7]", " ", text).split())[:200]


def mark_exhausted(provider, until=None, source="advisor", role=None, reason="", now=None):
    now = time.time() if now is None else now
    entries = read_exhausted(now)
    if until is None:
        until = now + EXHAUSTED_DEFAULT[provider.split("/")[0]]
        # A guess never shortens a time that is already known.
        until = max(until, _timestamp(entries.get(provider, {}).get("until")) or 0)
    entries[provider] = {"until": _local_iso(until), "since": _local_iso(now), "source": source,
                         "role": role, "reason": _reason(reason)}
    write_exhausted(entries)
    return entries[provider]


def note_quota(provider, role, text):
    """Remember a usage limit reported by a provider, reading the reset time next to the limit message."""
    hits = list(quota.finditer(text))
    # Only the matched phrase is kept: the rest of the line may hold brief text or secrets.
    phrase = hits[-1].group(0)[:80] if hits else "usage limit"
    if hits:  # read the reset time next to the limit message
        text = text[max(0, hits[-1].start() - 100):hits[-1].start() + 300]
    entry = mark_exhausted(provider, parse_reset(text), role=role, reason=phrase)
    print(f"{provider}: skipping it until {local_time(entry['until'])}", file=sys.stderr)


def strip_echo(text, prompt):
    """CLI output without the prompt it echoes back, so words in the brief aren't read as the CLI's own errors."""
    text = text.replace("\r\n", "\n")
    prompt = prompt.replace("\r\n", "\n")
    text = text.replace(prompt, "\n")
    lines = {line.strip() for line in prompt.split("\n") if line.strip()}
    for line in sorted((x for x in lines if len(x) >= 40), key=len, reverse=True):
        text = text.replace(line, "")  # long lines also when the CLI prefixes or quotes them
    return "\n".join(x for x in text.split("\n") if x.strip().lstrip(">| ") not in lines)


def until_argument(value, now=None):
    """--until: a duration (2h, 90m, 1h30m) or an ISO time; epoch seconds, or None when unusable."""
    now = time.time() if now is None else now
    value = value.strip()
    if re.fullmatch(r"(?:\d+(?:\.\d+)?\s*" + _UNIT + r"\s*)+", value, re.I):
        until = now + _span_seconds(value)
    else:
        until = _timestamp(value)
    if until is None or until <= now:
        return None
    return min(until, now + EXHAUSTED_MAX)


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
        # An OpenCode step may name its own provider; otherwise it uses opencode_provider.
        via = item.get("opencode_provider") if isinstance(item, dict) and name == "opencode" else None
        if name not in allowed or not (model is None or (isinstance(model, str) and model.strip())) or not (
            via is None or (isinstance(via, str) and OPENCODE_PROVIDER_RE.fullmatch(via.strip()))
        ):
            print(f"warning: models.json {label} {role!r} has an invalid entry {item!r}; using the default",
                  file=sys.stderr)
            return None
        step = (name, model.strip() if model else None)
        out.append(step + (via.strip(),) if via else step)
    return out or None


def step_via(step):
    """The OpenCode provider a chain step names itself, or None to use opencode_provider()."""
    return step[2] if len(step) > 2 else None


def role_candidates(role, models=None):
    """Ordered (provider, model[, opencode provider]) chain for a role: models.json "roles" entry (may include opencode) or the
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
    for step in candidates:
        name, model, via = step[0], step[1], step_via(step)
        if provider == "auto" and name == coordinator:
            continue  # the coordinator's own provider is reserved for the coordinator and its native workers
        if provider not in ("auto", name):
            continue
        if name == "opencode":
            model = model or opencode_model()
            via = via if via and via != opencode_provider() else None
            # The default small chain is OpenCode plus the role chain, which may name the same model.
            if ((name, model, via) if via else (name, model)) in planned:
                continue
            planned.append((name, model, via) if via else (name, model))
            continue
        model = model or (codex_model() if name == "codex" else None)
        planned.append((name, model))
    return planned


def shown_model(step):
    """How a planned step's model is shown and logged: OpenCode models with their provider."""
    if step[0] == "opencode":
        return f"{step_via(step) or opencode_provider()}/{step[1]}"
    return step[1]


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
            "chain": [list(s) for s in role_candidates(role, models)],
            "small_chain": [list(s) for s in small_candidates(role, models)] if small_chain is not None else None,
            "plans": {c: {"normal": [list(s) for s in plan_candidates(role, c)],
                          "small": [list(s) for s in plan_candidates(role, c, small=True)] if light == "small" else None}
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


OPENCODE_PROVIDER_RE = re.compile(r"[\w.-]{1,60}")


def opencode_provider():
    """OpenCode provider id the light model is called through (models.json "opencode_provider", default nvidia)."""
    configured = load_models().get("opencode_provider")
    configured = configured.strip() if isinstance(configured, str) else ""
    value = os.environ.get("TEAM_OPENCODE_PROVIDER") or configured or "nvidia"
    return value if OPENCODE_PROVIDER_RE.fullmatch(value) else "nvidia"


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


def consult_opencode(model, prompt, via=None):
    """Return (returncode, reply, stderr) via OpenCode's stateless generate endpoint. `via`: the provider
    to call the model through, default opencode_provider()."""
    svc = _read_opencode_service() or _wake_opencode_service()
    if not svc:
        return 1, "", "OpenCode service state missing; check opencode-cli"
    body = json.dumps({"prompt": prompt, "model": {"providerID": via or opencode_provider(), "id": model}}).encode("utf-8")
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


def consult(provider, model, prompt, via=None):
    """Return (returncode, reply, stderr). `via`: an OpenCode step's own provider."""
    if provider == "opencode":
        return consult_opencode(model, prompt, via) if via else consult_opencode(model, prompt)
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
          small=False, skills_dir=None, skill_prefix="team-", skill_map=None, ignore_exhausted=False):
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

    sub_exhausted = set()
    for step in candidates:
        name, model, via = step[0], step[1], step_via(step)
        out = None if ignore_exhausted else step_exhausted(read_exhausted(), name, via)
        if out:
            shown_name = opencode_exhausted_key(via) if name == "opencode" and name not in read_exhausted() else name
            print(f"{shown_name}: out of usage until {local_time(out['until'])}; skipped", file=sys.stderr)
            now = _iso(time.time())
            record_dispatch(role=role, provider=name,
                            model=shown_model(step),
                            coordinator=coordinator, ticket=ticket, outcome="skipped", exit=None,
                            start=now, end=now)
            if provider != "auto":
                print("Pass --ignore-exhausted to try it anyway.", file=sys.stderr)
                return 75
            if name in SUBSCRIPTIONS:
                sub_exhausted.add(name)
            continue
        if name == "opencode":
            print(f"{role}: opencode {shown_model(step)} [coordinator={coordinator}]", file=sys.stderr)
        else:
            print(f"{role}: {name} {model or '(default model)'} [coordinator={coordinator}]", file=sys.stderr)

        started = time.time()
        shown = shown_model(step)

        def note(outcome, exit_code=None, _name=name, _model=shown, _start=started):
            record_dispatch(role=role, provider=_name, model=_model, coordinator=coordinator,
                            ticket=ticket, outcome=outcome, exit=exit_code,
                            start=_iso(_start), end=_iso(time.time()))

        try:
            code, reply, err = consult(name, model, prompt, via=via) if via else consult(name, model, prompt)
        except (OSError, subprocess.TimeoutExpired) as error:
            note("error")
            if name == "opencode" and provider == "auto":
                print(f"opencode: unavailable/failed ({type(error).__name__}); falling back", file=sys.stderr)
            else:
                print(f"{name}: {type(error).__name__}", file=sys.stderr)
            continue

        diagnostic = strip_echo(err + "\n" + reply if code else reply[:200], prompt)
        is_quota = (name == "opencode" and code == 429) or bool(code and quota.search(diagnostic))
        is_auth = (name == "opencode" and code == 401) or bool(code and auth.search(diagnostic))

        if is_quota:
            note("quota", code)
            # An OpenCode limit belongs to the OpenCode provider that reported it.
            note_quota(opencode_exhausted_key(via) if name == "opencode" else name, role, diagnostic)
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
                print(f"opencode: not signed in / {via or opencode_provider()} key missing in OpenCode", file=sys.stderr)
                return 1
            if code or not reply:
                detail = f"exit {code}" if code else "empty reply"
                if provider == "auto":
                    print(f"opencode: unavailable/failed ({detail}); falling back", file=sys.stderr)
                    continue
                print(f"opencode: failed ({detail}); check the OpenCode {via or opencode_provider()} provider", file=sys.stderr)
                return 1
            print(reply)
            return 0

        if is_quota:
            sub_exhausted.add(name)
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
    if provider == "auto" and coordinator_exhausted and len(sub_exhausted) >= required_subs:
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
    parser.add_argument("--ignore-exhausted", action="store_true",
                        help="Call providers even while they are marked as out of usage")
    state = parser.add_mutually_exclusive_group()
    state.add_argument("--status", action="store_true",
                       help="Print the providers that are out of usage as JSON, then exit")
    state.add_argument("--mark-exhausted", metavar="PROVIDER", type=str.lower, choices=PROVIDERS + tuple(ALIASES),
                       help="Record that a provider is out of usage, then exit")
    state.add_argument("--clear-exhausted", metavar="PROVIDER", type=str.lower,
                       choices=PROVIDERS + tuple(ALIASES) + ("all",),
                       help="Forget that a provider (or all) is out of usage, then exit")
    parser.add_argument("--until", help="With --mark-exhausted: a duration (2h, 90m) or ISO time; "
                                        "default 5h, or 15m for opencode")
    parser.add_argument("--skills-dir", default=default_skills_dir,
                        help="Override root directory containing role skills")
    parser.add_argument("--skill-prefix", default=default_skill_prefix,
                        help="Override role skill directory prefix (e.g. team-)")
    args = parser.parse_args(argv)
    if args.until and not args.mark_exhausted:
        parser.error("--until needs --mark-exhausted")
    if args.mark_exhausted:
        name = ALIASES.get(args.mark_exhausted, args.mark_exhausted)
        until = None
        if args.until:
            until = until_argument(args.until)
            if until is None:
                parser.error("--until takes a duration (2h, 90m) or a future ISO time")
        mark_exhausted(name, until, source="manual", role=args.role, reason="marked by hand")
    if args.clear_exhausted:
        name = ALIASES.get(args.clear_exhausted, args.clear_exhausted)
        entries = {} if name == "all" else read_exhausted()
        entries.pop(name, None)
        if name == "opencode":  # also each OpenCode provider's own limit
            entries = {k: v for k, v in entries.items() if not k.startswith("opencode/")}
        if not write_exhausted(entries):
            return 1
    if args.status or args.mark_exhausted or args.clear_exhausted:
        print(json.dumps({"exhausted": read_exhausted()}))
        return 0
    if args.routing_json:
        matrix = routing_matrix(allowed_roles or tuple(roles), skill_map, args.skill_prefix)  # custom roles added inside
        print(json.dumps({**matrix, "exhausted": read_exhausted()}))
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
        exhausted = {} if args.ignore_exhausted else read_exhausted()
        for n, step in enumerate(planned, 1):
            name = step[0]
            shown = shown_model(step) or "(host default model)"
            out = step_exhausted(exhausted, name, step_via(step))
            if out:
                shown += f" (out of usage until {local_time(out['until'])}, will skip)"
            print(f"  {n}. {name} {shown}")
        if not planned:
            print("  (none: no external advisor for this role; the coordinator uses its native workers)")
        return 0
    brief = sys.stdin.read(12001).strip()
    if not brief or len(brief) > 12000:
        parser.error("Provide 1-12000 characters on stdin.")
    return route(args.role, brief, coordinator, provider, args.ticket, args.coordinator_exhausted, args.small,
                 args.skills_dir, args.skill_prefix, skill_map=skill_map, ignore_exhausted=args.ignore_exhausted)


if __name__ == "__main__":
    sys.exit(main())
