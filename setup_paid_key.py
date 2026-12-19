"""Store an Anthropic API key securely for the optional paid fallback.

- Windows: DPAPI-encrypted file at ~/.config/agent-team/anthropic.dpapi
- macOS: Keychain item (agent-team-anthropic), or 0600 file with --file
- Linux/POSIX: 0600 file at ~/.config/agent-team/anthropic.key
"""
import argparse
import getpass
import os
from pathlib import Path
import shutil
import subprocess
import sys

KEYRING_SERVICE = "agent-team-anthropic"
KEYRING_ACCOUNT = "api-key"
CONFIG_DIR = Path.home() / ".config" / "agent-team"


def save_windows(secret: str) -> Path:
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    target = CONFIG_DIR / "anthropic.dpapi"
    script = (
        "$ErrorActionPreference='Stop';"
        "$plain=[Console]::In.ReadToEnd().Trim();"
        "$sec=ConvertTo-SecureString -String $plain -AsPlainText -Force;"
        "$sec | ConvertFrom-SecureString | Set-Content -LiteralPath $env:AGENT_TEAM_KEY_FILE -Encoding ascii"
    )
    env = dict(os.environ, AGENT_TEAM_KEY_FILE=str(target))
    subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
        input=secret, text=True, check=True, timeout=20, env=env,
    )
    return target


def save_posix_file(secret: str) -> Path:
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    target = CONFIG_DIR / "anthropic.key"
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            stream.write(secret + "\n")
    finally:
        os.chmod(target, 0o600)
    return target


def save_macos_keychain(secret: str) -> str:
    sec = shutil.which("security")
    if not sec:
        raise RuntimeError("macOS 'security' command not found; rerun with --file")
    subprocess.run(
        [sec, "add-generic-password", "-U", "-s", KEYRING_SERVICE, "-a", KEYRING_ACCOUNT, "-w", secret],
        check=True, capture_output=True, text=True, timeout=15,
    )
    return f"macOS Keychain ({KEYRING_SERVICE})"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--stdin", action="store_true", help="Read API key from stdin instead of prompting")
    parser.add_argument("--file", action="store_true", help="On macOS, save to a 0600 file instead of Keychain")
    args = parser.parse_args(argv)

    secret = sys.stdin.read().strip() if args.stdin else getpass.getpass("Anthropic API key (sk-ant-...): ").strip()
    if not secret.startswith("sk-ant-"):
        print("Error: expected a key starting with 'sk-ant-'.", file=sys.stderr)
        return 1

    if sys.platform == "win32":
        dest = save_windows(secret)
    elif sys.platform == "darwin" and not args.file:
        dest = save_macos_keychain(secret)
    else:
        dest = save_posix_file(secret)

    print(f"Saved Anthropic API key securely to: {dest}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
