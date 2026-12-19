"""Create missing local planning records without resetting existing work."""
import argparse
from pathlib import Path
import re

RECORDS = {
    "plan.md": """Status: Draft

## Goal and requirements
## Current vs expected behavior
## Scope and exclusions
## Affected modules, API contracts and UI impact
## Open questions and assumptions
## Acceptance criteria and examples
## Implementation checklist, owners and dependencies
## Test strategy and rollout
""",
    "decisions.md": """## Pending decisions
## Decision history
<!-- Date | question | options | decision and rationale | source -->
""",
    "progress.md": """## Current stage and next action
Planning
## Assignments and checkpoints
<!-- Role/stage | agent (host) | model | outcome | contribution -->
## Repositories, branches and commits
## Checks and results
## Blockers and remaining work
## PRs, issue handoff and delivery status
""",
}


def prepare(key, root=None):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", key) or ".." in key:
        raise ValueError("Expected safe ticket/task key like PROJ-42 or local-task-name")
    if re.fullmatch(r"[A-Za-z][A-Za-z0-9]*-[1-9][0-9]*", key, re.ASCII):
        key = key.upper()
    base = Path(root) if root is not None else (Path.cwd() / ".agents" / "plans")
    base.mkdir(parents=True, exist_ok=True)
    folder = base / key
    if folder.resolve().parent != base.resolve():
        raise ValueError("Invalid plan path")
    folder.mkdir(parents=True, exist_ok=True)
    for name, body in RECORDS.items():
        path = folder / name
        if path.is_symlink() or (path.exists() and not path.is_file()):
            raise ValueError("Invalid record path")
        try:
            with path.open("x", encoding="utf-8") as stream:
                stream.write(f"# {key} - {path.stem.title()}\n\n{body}")
        except FileExistsError:
            pass
    return folder


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("key")
    parser.add_argument("--root", help="Plan directory root (default: <cwd>/.agents/plans)")
    args = parser.parse_args()
    print(prepare(args.key, args.root))
