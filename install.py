"""Install, verify (--doctor), or uninstall the global agent-team workflow on any machine.

Zero third-party dependencies. Supports Windows (NTFS directory junctions), macOS, and Linux.
"""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

IS_WIN = sys.platform == "win32"
REPO_ROOT = Path(__file__).resolve().parent
SKILLS_SRC = REPO_ROOT / "skills"
BLOCK_TEMPLATE = REPO_ROOT / "templates" / "host-rules" / "managed-block.md"
START_MARKER = "<!-- agent-team:start -->"
END_MARKER = "<!-- agent-team:end -->"
GLOBAL_SKILLS_ENTRY = {"path": "~/.agents/skills"}
HOST_FLAGS = ("codex", "claude", "antigravity", "opencode")

HOSTS = [
    ("Codex", ("codex",), ".codex/AGENTS.md", ""),
    ("Claude Code", ("claude",), ".claude/CLAUDE.md", ""),
    ("Antigravity", ("antigravity",), ".gemini/config/AGENTS.md", ""),
    (
        "OpenCode",
        ("opencode",),
        ".config/opencode/AGENTS.md",
        "- When running on a free tier (e.g. NVIDIA NIM), use OpenCode for **small tasks only** (bounded scope, single-slice edits/checks, sanitized prompts).\n",
    ),
]


def discover_skills() -> list[str]:
    return sorted(p.name for p in SKILLS_SRC.iterdir() if p.is_dir() and (p / "SKILL.md").is_file())


def is_link_or_junction(path: Path) -> bool:
    if path.is_symlink():
        return True
    if hasattr(os.path, "isjunction") and os.path.isjunction(path):
        return True
    if IS_WIN and path.exists():
        try:
            st = os.lstat(path)
            return bool(getattr(st, "st_reparse_tag", 0))
        except OSError:
            return False
    return False


def remove_link(path: Path) -> None:
    if path.is_symlink() and not (IS_WIN and path.is_dir()):
        path.unlink()
        return
    if IS_WIN:
        subprocess.run(["cmd", "/c", "rmdir", str(path)], check=True, capture_output=True, text=True)
    else:
        path.unlink()


def create_link(src: Path, dst: Path) -> None:
    if IS_WIN:
        subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(dst), str(src)],
            check=True, capture_output=True, text=True,
        )
    else:
        os.symlink(str(src), str(dst), target_is_directory=True)


def render_block(host_name: str, coordinator_flag: str, extra_note: str) -> str:
    cmd_prefix = (
        'python "$HOME\\.agents\\skills\\team\\scripts\\advisor.py"'
        if IS_WIN
        else "python3 ~/.agents/skills/team/scripts/advisor.py"
    )
    text = BLOCK_TEMPLATE.read_text(encoding="utf-8")
    return (
        text.replace("{{HOST_NAME}}", host_name)
        .replace("{{COORDINATOR_FLAG}}", coordinator_flag)
        .replace("{{CMD_PREFIX}}", cmd_prefix)
        .replace("{{EXTRA_NOTE}}", extra_note)
        .strip()
    )


def merge_managed_block(existing: str, block: str) -> str:
    pattern = re.compile(rf"{re.escape(START_MARKER)}.*?{re.escape(END_MARKER)}", re.S)
    if pattern.search(existing):
        return pattern.sub(lambda _: block, existing, count=1).rstrip() + "\n"
    if existing.strip():
        return existing.rstrip() + "\n\n" + block + "\n"
    return block + "\n"


def strip_managed_block(existing: str) -> str:
    pattern = re.compile(rf"\n*{re.escape(START_MARKER)}.*?{re.escape(END_MARKER)}\n*", re.S)
    cleaned = pattern.sub("\n\n", existing).strip()
    return (cleaned + "\n") if cleaned else ""


def skill_roots(home: Path, hosts=HOST_FLAGS) -> list[Path]:
    """The shared root, plus each selected host's own skills folder (OpenCode reads Claude's)."""
    roots = [home / ".agents" / "skills"]
    if "codex" in hosts:
        roots.append(home / ".codex" / "skills")
    if "claude" in hosts or "opencode" in hosts:
        roots.append(home / ".claude" / "skills")
    return roots


def parse_hosts(value: str) -> tuple:
    hosts = tuple(dict.fromkeys(h.strip().lower() for h in value.split(",") if h.strip()))
    if not hosts or any(h not in HOST_FLAGS for h in hosts):
        raise argparse.ArgumentTypeError("takes a comma list of: " + ", ".join(HOST_FLAGS))
    return hosts


def install_skills(home: Path, skills: list[str], copy: bool, replace: bool, no_backup: bool, dry_run: bool,
                   hosts=HOST_FLAGS) -> None:
    roots = skill_roots(home, hosts)
    ts = dt.datetime.now().strftime("%Y%m%d%H%M%S")
    for root in roots:
        if not dry_run:
            root.mkdir(parents=True, exist_ok=True)
        for name in skills:
            src = SKILLS_SRC / name
            dst = root / name
            if dst.exists() or is_link_or_junction(dst):
                if is_link_or_junction(dst):
                    try:
                        if dst.resolve() == src.resolve() and not copy:
                            print(f"OK (linked): {dst}")
                            continue
                    except OSError:
                        pass
                    if not dry_run:
                        remove_link(dst)
                else:
                    if not replace:
                        raise RuntimeError(
                            f"Existing directory at {dst}; rerun with --replace (or --replace --no-backup) to update."
                        )
                    if no_backup:
                        print(f"REMOVE (replace): {dst}")
                        if not dry_run:
                            shutil.rmtree(dst)
                    else:
                        backup = root / f"{name}.bak-{ts}"
                        print(f"BACKUP: {dst} -> {backup}")
                        if not dry_run:
                            dst.rename(backup)
            if copy:
                print(f"COPY: {src} -> {dst}")
                if not dry_run:
                    shutil.copytree(src, dst)
            else:
                print(f"LINK: {dst} -> {src}")
                if not dry_run:
                    create_link(src, dst)


def update_gemini_skills_json(home: Path, uninstall: bool, dry_run: bool) -> None:
    cfg_path = home / ".gemini" / "config" / "skills.json"
    if uninstall:
        if not cfg_path.is_file():
            return
        data = json.loads(cfg_path.read_text(encoding="utf-8"))
        entries = [e for e in data.get("entries", []) if e.get("path") != GLOBAL_SKILLS_ENTRY["path"]]
        if entries:
            data["entries"] = entries
        else:
            data.pop("entries", None)
        if not data:
            print(f"REMOVE: {cfg_path}")
            if not dry_run:
                cfg_path.unlink()
        else:
            print(f"UPDATE: {cfg_path}")
            if not dry_run:
                cfg_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        return

    data = {}
    if cfg_path.is_file():
        data = json.loads(cfg_path.read_text(encoding="utf-8"))
    entries = data.setdefault("entries", [])
    if not any(isinstance(e, dict) and e.get("path") == GLOBAL_SKILLS_ENTRY["path"] for e in entries):
        entries.append(dict(GLOBAL_SKILLS_ENTRY))
    print(f"WRITE: {cfg_path}")
    if not dry_run:
        cfg_path.parent.mkdir(parents=True, exist_ok=True)
        cfg_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def update_host_rules(home: Path, uninstall: bool, dry_run: bool, hosts=HOST_FLAGS) -> None:
    for host_name, (flag,), rel_path, extra_note in HOSTS:
        if not uninstall and flag not in hosts:
            continue
        rule_path = home / rel_path
        if uninstall:
            if not rule_path.is_file():
                continue
            existing = rule_path.read_text(encoding="utf-8")
            if START_MARKER not in existing:
                continue
            updated = strip_managed_block(existing)
            if not updated:
                print(f"REMOVE: {rule_path}")
                if not dry_run:
                    rule_path.unlink()
            else:
                print(f"UPDATE (removed block): {rule_path}")
                if not dry_run:
                    rule_path.write_text(updated, encoding="utf-8")
            continue

        block = render_block(host_name, flag, extra_note)
        existing = rule_path.read_text(encoding="utf-8") if rule_path.is_file() else ""
        updated = merge_managed_block(existing, block)
        print(f"UPDATE: {rule_path}")
        if not dry_run:
            rule_path.parent.mkdir(parents=True, exist_ok=True)
            rule_path.write_text(updated, encoding="utf-8")


def uninstall_skills(home: Path, skills: list[str], dry_run: bool) -> None:
    roots = [
        home / ".agents" / "skills",
        home / ".codex" / "skills",
        home / ".claude" / "skills",
    ]
    for root in roots:
        for name in skills:
            dst = root / name
            if not (dst.exists() or is_link_or_junction(dst)):
                continue
            if is_link_or_junction(dst):
                try:
                    if dst.resolve() != (SKILLS_SRC / name).resolve():
                        print(f"SKIP (points elsewhere): {dst}")
                        continue
                except OSError:
                    pass
                print(f"UNLINK: {dst}")
                if not dry_run:
                    remove_link(dst)
            else:
                print(f"SKIP (not managed link): {dst}")


def run_doctor(home: Path, skills: list[str], hosts=HOST_FLAGS) -> int:
    failures = 0
    print(f"Python: {sys.version.split()[0]} ({sys.platform})")
    print(f"Repo:   {REPO_ROOT}")
    print(f"Home:   {home}")

    print("\n[Skills]")
    for root in skill_roots(home, hosts):
        missing = [s for s in skills if not (root / s / "SKILL.md").is_file()]
        if missing:
            print(f"  FAIL {root} — missing: {', '.join(missing)}")
            failures += 1
        else:
            print(f"  OK   {root} ({len(skills)} skills)")

    cfg_path = home / ".gemini" / "config" / "skills.json"
    if "antigravity" not in hosts:
        pass
    elif cfg_path.is_file():
        data = json.loads(cfg_path.read_text(encoding="utf-8"))
        ok = any(isinstance(e, dict) and e.get("path") == GLOBAL_SKILLS_ENTRY["path"] for e in data.get("entries", []))
        print(f"  {'OK  ' if ok else 'FAIL'} {cfg_path}")
        if not ok:
            failures += 1
    else:
        print(f"  FAIL {cfg_path} (missing)")
        failures += 1

    print("\n[Host rules]")
    for host_name, (flag,), rel_path, _ in HOSTS:
        if flag not in hosts:
            continue
        rule_path = home / rel_path
        has_block = rule_path.is_file() and START_MARKER in rule_path.read_text(encoding="utf-8")
        print(f"  {'OK  ' if has_block else 'FAIL'} {host_name}: {rule_path}")
        if not has_block:
            failures += 1

    print("\n[CLIs (optional per host)]")
    sys.path.insert(0, str(REPO_ROOT / "skills" / "team" / "scripts"))
    import importlib.util
    spec = importlib.util.spec_from_file_location("_doc_advisor", REPO_ROOT / "skills" / "team" / "scripts" / "advisor.py")
    adv = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(adv)
    for label, path_str in [
        ("agy", adv.agy_cli()),
        ("claude", adv.claude_cli()),
        ("codex", adv.codex_cli()),
        ("opencode", adv.opencode_cli()),
    ]:
        found = bool(shutil.which(path_str) or Path(path_str).exists())
        print(f"  {'OK  ' if found else 'MISS'} {label}: {path_str}")

    print("\n[Paid fallback key (optional)]")
    p_spec = importlib.util.spec_from_file_location("_doc_paid", REPO_ROOT / "skills" / "team" / "scripts" / "paid.py")
    paid_mod = importlib.util.module_from_spec(p_spec)
    p_spec.loader.exec_module(paid_mod)
    if sys.platform == "win32":
        candidates = [home / ".config" / "agent-team" / "anthropic.dpapi", home / ".anthropic-api-key"]
    else:
        candidates = [home / ".config" / "agent-team" / "anthropic.key"]
    has_file = any(p.is_file() for p in candidates)
    print(f"  {'OK  ' if has_file else 'INFO'} key file present: {has_file} | ledger: {paid_mod.DB} (exists={Path(paid_mod.DB).is_file()})")

    return 1 if failures else 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--home", default=str(Path.home()), help="Target home directory (default: current user home)")
    parser.add_argument("--copy", action="store_true", help="Copy skills instead of creating junctions/symlinks")
    parser.add_argument("--replace", action="store_true", help="Replace existing non-link skill directories")
    parser.add_argument("--no-backup", action="store_true", help="With --replace, delete replaced dirs instead of backing up")
    parser.add_argument("--uninstall", action="store_true", help="Remove managed links, skills.json entry, and rule blocks")
    parser.add_argument("--doctor", action="store_true", help="Check installation and provider CLI health")
    parser.add_argument("--dry-run", action="store_true", help="Show actions without writing changes")
    parser.add_argument("--hosts", type=parse_hosts, default=HOST_FLAGS,
                        help="Comma list of hosts to set up (default: all): " + ",".join(HOST_FLAGS))
    args = parser.parse_args(argv)

    home = Path(args.home).expanduser().resolve()
    skills = discover_skills()

    if args.doctor:
        return run_doctor(home, skills, args.hosts)

    if args.uninstall:
        uninstall_skills(home, skills, args.dry_run)
        update_gemini_skills_json(home, True, args.dry_run)
        update_host_rules(home, True, args.dry_run)
        return 0

    install_skills(home, skills, args.copy, args.replace, args.no_backup, args.dry_run, args.hosts)
    if "antigravity" in args.hosts:
        update_gemini_skills_json(home, False, args.dry_run)
    update_host_rules(home, False, args.dry_run, args.hosts)
    return 0


if __name__ == "__main__":
    sys.exit(main())
