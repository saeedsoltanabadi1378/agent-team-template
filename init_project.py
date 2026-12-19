"""Bootstrap generic AGENTS.md, CLAUDE.md, and .agents/skills.json in any repository."""
import argparse
import json
from pathlib import Path
import sys

TEMPLATE_DIR = Path(__file__).resolve().parent / "templates" / "project"
SKIP_DIRS = {".git", "node_modules", "bin", "obj", ".venv", "venv", "target", "dist", "build"}


def _find_files(root: Path, suffixes: tuple[str, ...], names: tuple[str, ...] = (), max_depth: int = 2) -> list[Path]:
    found = []
    root_depth = len(root.parts)
    for cur in root.rglob("*"):
        rel = cur.relative_to(root)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        if len(cur.parts) - root_depth > max_depth:
            continue
        if cur.is_file() and (cur.name in names or cur.suffix in suffixes):
            found.append(cur)
    return found


def detect_stack_commands(repo: Path) -> str:
    sections = []

    pkg = repo / "package.json"
    if pkg.is_file():
        pm = "npm"
        if (repo / "pnpm-lock.yaml").is_file():
            pm = "pnpm"
        elif (repo / "yarn.lock").is_file():
            pm = "yarn"
        elif (repo / "bun.lockb").is_file() or (repo / "bun.lock").is_file():
            pm = "bun"
        try:
            scripts = json.loads(pkg.read_text(encoding="utf-8")).get("scripts", {})
        except (OSError, ValueError):
            scripts = {}
        cmds = []
        for key in ("dev", "build", "lint", "test"):
            if key in scripts:
                cmds.append(f"- `{pm} run {key}`" if pm == "npm" else f"- `{pm} {key}`")
        if not cmds:
            cmds.append(f"- `{pm} install` / `{pm} test`")
        sections.append("### Node.js / JavaScript\n" + "\n".join(cmds))

    dotnet = _find_files(repo, (".sln", ".slnx", ".csproj"), max_depth=2)
    if dotnet:
        sections.append(
            "### .NET\n"
            "- `dotnet build <Project.csproj> -clp:ErrorsOnly -v q`\n"
            "- `dotnet test <Tests.csproj> --no-restore --filter \"FullyQualifiedName~...\"`"
        )

    if (repo / "pyproject.toml").is_file() or (repo / "requirements.txt").is_file():
        sections.append(
            "### Python\n"
            "- `pytest -q`\n"
            "- `ruff check .` *(if configured)*"
        )

    if (repo / "go.mod").is_file():
        sections.append("### Go\n- `go test ./...`\n- `go build ./...`")

    if (repo / "Cargo.toml").is_file():
        sections.append("### Rust\n- `cargo test`\n- `cargo build`")

    if (repo / "pubspec.yaml").is_file():
        sections.append("### Dart / Flutter\n- `flutter analyze`\n- `flutter test`")

    if (repo / "pom.xml").is_file():
        sections.append("### Java (Maven)\n- `mvn test -q`")
    elif (repo / "build.gradle").is_file() or (repo / "build.gradle.kts").is_file():
        sections.append("### Java / Kotlin (Gradle)\n- `./gradlew test`")

    if not sections:
        return "<!-- Add your build, test, and lint commands here. -->"
    return "\n\n".join(sections)


def ensure_gitignore(repo: Path, dry_run: bool) -> None:
    entry = ".agents/plans/"
    gi = repo / ".gitignore"
    existing = gi.read_text(encoding="utf-8") if gi.is_file() else ""
    lines = {line.strip() for line in existing.splitlines()}
    if entry in lines or ".agents/plans" in lines:
        print(f"OK (.gitignore already ignores {entry})")
        return
    print(f"UPDATE: {gi} (+ {entry})")
    if not dry_run:
        sep = "\n" if existing and not existing.endswith("\n") else ""
        extra = ("\n" if existing else "") + "# Local agent-team plans\n.agents/plans/\n"
        gi.write_text(existing + sep + extra, encoding="utf-8")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("path", help="Target repository directory")
    parser.add_argument("--name", help="Project display name (default: folder name)")
    parser.add_argument("--force", action="store_true", help="Overwrite existing AGENTS.md, CLAUDE.md, or .agents/skills.json")
    parser.add_argument("--dry-run", action="store_true", help="Show actions without writing files")
    args = parser.parse_args(argv)

    repo = Path(args.path).expanduser().resolve()
    if not repo.is_dir():
        print(f"Error: directory not found: {repo}", file=sys.stderr)
        return 1

    name = args.name or repo.name
    stack_cmds = detect_stack_commands(repo)
    files = {
        repo / "AGENTS.md": (TEMPLATE_DIR / "AGENTS.md")
        .read_text(encoding="utf-8")
        .replace("{{PROJECT_NAME}}", name)
        .replace("{{STACK_COMMANDS}}", stack_cmds),
        repo / "CLAUDE.md": (TEMPLATE_DIR / "CLAUDE.md").read_text(encoding="utf-8"),
        repo / ".agents" / "skills.json": (TEMPLATE_DIR / "skills.json").read_text(encoding="utf-8"),
    }

    for target, content in files.items():
        if target.exists() and not args.force:
            print(f"SKIP (exists): {target}")
            continue
        print(f"WRITE: {target}")
        if not args.dry_run:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

    ensure_gitignore(repo, args.dry_run)
    return 0


if __name__ == "__main__":
    sys.exit(main())
