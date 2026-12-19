"""Local fallback ledger in micro-USD. Never retry an ambiguous charge."""
import datetime as dt
import http.client
import json
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import subprocess
import sys

MODEL = "claude-sonnet-4-6"
USD = 1000000
DB = Path(os.environ.get("TEAM_API_BUDGET_DB", str(Path.home() / ".config" / "agent-team" / "budget.sqlite3")))
KEYRING_SERVICE = "agent-team-anthropic"
KEYRING_ACCOUNT = "api-key"


def today_iso():
    offset = os.environ.get("TEAM_BUDGET_TZ_OFFSET", "").strip()
    if offset:
        tz = dt.timezone(dt.timedelta(hours=float(offset)))
        return dt.datetime.now(tz).date().isoformat()
    return dt.datetime.now().astimezone().date().isoformat()


def reserve(db, ticket, day):
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS spend(day TEXT,ticket TEXT,cost INTEGER)")
        for field, value, cap in [("ticket", ticket, 5), ("day", day, 10), ("substr(day,1,7)", day[:7], 100)]:
            used = db.execute(f"SELECT coalesce(sum(cost),0) FROM spend WHERE {field}=?", (value,)).fetchone()[0]
            if used + USD > cap * USD:
                raise ValueError("budget")
        return db.execute("INSERT INTO spend VALUES(?,?,?)", (day, ticket, USD)).lastrowid


def _read_private_file(path):
    mode = stat.S_IMODE(path.stat().st_mode)
    if mode & 0o077:
        raise ValueError("insecure key file permissions (expected 0600)")
    return path.read_text(encoding="utf-8").strip()


def key():
    env_key = os.environ.get("TEAM_ANTHROPIC_API_KEY", "").strip()
    if env_key:
        return env_key

    if sys.platform == "win32":
        candidates = []
        explicit = os.environ.get("TEAM_ANTHROPIC_KEY_FILE", "").strip()
        if explicit:
            candidates.append(Path(explicit))
        candidates.extend([
            Path.home() / ".config" / "agent-team" / "anthropic.dpapi",
            Path.home() / ".anthropic-api-key",
        ])
        chosen = next((p for p in candidates if p.is_file()), None)
        if chosen is None:
            raise FileNotFoundError("Anthropic DPAPI key file not found")
        script = (
            "$ErrorActionPreference='Stop';"
            "$secret=Get-Content -LiteralPath $env:AGENT_TEAM_KEY_FILE | ConvertTo-SecureString;"
            "[Console]::Write(([System.Net.NetworkCredential]::new('', $secret)).Password)"
        )
        env = dict(os.environ, AGENT_TEAM_KEY_FILE=str(chosen))
        return subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
            capture_output=True, check=True, timeout=15, env=env,
        ).stdout.decode("ascii").strip()

    if sys.platform == "darwin":
        sec = shutil.which("security")
        if sec:
            res = subprocess.run(
                [sec, "find-generic-password", "-s", KEYRING_SERVICE, "-w"],
                capture_output=True, encoding="utf-8", timeout=15,
            )
            if res.returncode == 0 and res.stdout.strip():
                return res.stdout.strip()
        key_file = Path.home() / ".config" / "agent-team" / "anthropic.key"
        if key_file.is_file():
            return _read_private_file(key_file)
        raise FileNotFoundError("Anthropic API key not found in macOS Keychain or ~/.config/agent-team/anthropic.key")

    secret_tool = shutil.which("secret-tool")
    if secret_tool:
        res = subprocess.run(
            [secret_tool, "lookup", "service", KEYRING_SERVICE, "account", KEYRING_ACCOUNT],
            capture_output=True, encoding="utf-8", timeout=15,
        )
        if res.returncode == 0 and res.stdout.strip():
            return res.stdout.strip()
    key_file = Path.home() / ".config" / "agent-team" / "anthropic.key"
    if key_file.is_file():
        return _read_private_file(key_file)
    raise FileNotFoundError("Anthropic API key not found in secret-tool or ~/.config/agent-team/anthropic.key")


def send(secret, prompt):
    conn = http.client.HTTPSConnection("api.anthropic.com", timeout=120)
    try:
        body = json.dumps(dict(model=MODEL, max_tokens=4096, messages=[dict(role="user", content=prompt)]))
        conn.request(
            "POST", "/v1/messages", body,
            {"x-api-key": secret, "anthropic-version": "2023-06-01", "content-type": "application/json"},
        )
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("HTTP failure")
        return json.load(response)
    finally:
        conn.close()


def fallback(prompt, ticket):
    db = None
    try:
        # Bound input bytes and output tokens well below $1 at $3/$15 per million.
        if len(prompt.encode()) > 60000:
            raise ValueError("oversized")
        secret = key()
        if not secret.startswith("sk-ant-"):
            raise ValueError("credential")
        day = today_iso()
        db_path = Path(DB)
        db_path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(db_path, timeout=10)
        rid = reserve(db, ticket.upper(), day)
        result = send(secret, prompt)
        usage = result["usage"]
        cost = 3 * usage["input_tokens"] + 15 * usage["output_tokens"]
        if not 0 < cost <= USD or result["model"] != MODEL:
            raise ValueError("pricing")
        with db:
            db.execute("UPDATE spend SET cost=? WHERE rowid=?", (cost, rid))
        print(f"Anthropic API {MODEL}: estimated USD {cost / USD:.6f}, {result['stop_reason']}", file=sys.stderr)
        print("".join(p["text"] for p in result["content"] if p["type"] == "text"))
        return 0 if result["stop_reason"] == "end_turn" else 1
    except Exception as exc:
        print(f"Paid fallback stopped ({type(exc).__name__}); check budget/key/network. Unconfirmed calls retain reservation.", file=sys.stderr)
        return 75
    finally:
        if db is not None:
            db.close()
