// What a project folder says about itself: stack, build / test / lint commands and key
// folders. A port of detect_stack_commands in init_project.py, read-only.
import fs from "node:fs";
import { join } from "node:path";

const read = (p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
};
const has = (root, name) => fs.existsSync(join(root, name));

export function packageInfo(dir) {
  const text = read(join(dir, "package.json"));
  if (text == null) return null;
  let pkg = {};
  try {
    pkg = JSON.parse(text.replace(/^\uFEFF/, "")) || {};
  } catch {}
  const pm = has(dir, "pnpm-lock.yaml") ? "pnpm" : has(dir, "yarn.lock") ? "yarn" : has(dir, "bun.lockb") || has(dir, "bun.lock") ? "bun" : "npm";
  return { pm, scripts: pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {}, description: typeof pkg.description === "string" ? pkg.description : "" };
}

// .sln / .slnx / .csproj files at the root or up to two folders down.
function dotnetFile(dir, depth = 0) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const hit = entries.find((e) => e.isFile() && /\.(slnx?|csproj)$/i.test(e.name));
  if (hit) return hit.name;
  if (depth >= 2) return null;
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".") || e.name === "node_modules") continue;
    const found = dotnetFile(join(dir, e.name), depth + 1);
    if (found) return `${e.name}/${found}`;
  }
  return null;
}

export function detectProject(root) {
  const out = {};
  const put = (field, value, from) => {
    if (!out[field] && (Array.isArray(value) ? value.length : value)) out[field] = { value, from };
  };
  const stacks = [];
  const stack = (name, from) => stacks.push({ name, from });

  const pkg = packageInfo(root);
  if (pkg) {
    stack(`Node (${pkg.pm})`, "package.json");
    for (const k of ["build", "test", "lint"]) if (pkg.scripts[k]) put(k, pkg.pm === "npm" || pkg.pm === "bun" ? `${pkg.pm} run ${k}` : `${pkg.pm} ${k}`, "package.json");
    put("what", pkg.description.replace(/\s+/g, " ").trim().slice(0, 300), "package.json");
  }
  const dotnet = dotnetFile(root);
  if (dotnet) {
    stack(".NET", dotnet);
    put("build", "dotnet build", dotnet);
    put("test", "dotnet test", dotnet);
  }
  const py = has(root, "pyproject.toml") ? "pyproject.toml" : has(root, "requirements.txt") ? "requirements.txt" : null;
  if (py) {
    stack("Python", py);
    put("test", "pytest -q", py);
    if (has(root, "ruff.toml") || has(root, ".ruff.toml") || /\bruff\b/.test(read(join(root, py)) || "")) put("lint", "ruff check .", py);
  }
  if (has(root, "go.mod")) {
    stack("Go", "go.mod");
    put("build", "go build ./...", "go.mod");
    put("test", "go test ./...", "go.mod");
  }
  if (has(root, "Cargo.toml")) {
    stack("Rust", "Cargo.toml");
    put("build", "cargo build", "Cargo.toml");
    put("test", "cargo test", "Cargo.toml");
  }
  if (has(root, "pubspec.yaml")) {
    stack("Dart / Flutter", "pubspec.yaml");
    put("test", "flutter test", "pubspec.yaml");
    put("lint", "flutter analyze", "pubspec.yaml");
  }
  if (has(root, "pom.xml")) {
    stack("Java (Maven)", "pom.xml");
    put("test", "mvn test -q", "pom.xml");
  } else {
    const gradle = ["build.gradle", "build.gradle.kts"].find((f) => has(root, f));
    if (gradle) {
      stack("Java / Kotlin (Gradle)", gradle);
      put("test", "./gradlew test", gradle);
    }
  }
  if (stacks.length) put("stack", stacks.map((s) => s.name).join(", "), stacks[0].from);
  put("keyPaths", ["src", "app", "lib", "tests", "test", "docs"].filter((d) => fs.existsSync(join(root, d))), "folders");
  return out;
}
