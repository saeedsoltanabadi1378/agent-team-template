import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { detectProject } from "./project-detect.mjs";

function repo(files) {
  const root = fs.mkdtempSync(join(tmpdir(), "mission-detect-"));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(dirname(join(root, rel)), { recursive: true });
    fs.writeFileSync(join(root, rel), text);
  }
  return root;
}
const pkg = JSON.stringify({ description: "A thing", scripts: { build: "b", test: "t", lint: "l" } });

test("Node commands follow the lockfile", () => {
  for (const [lock, pm, cmd] of [["pnpm-lock.yaml", "pnpm", "pnpm test"], ["yarn.lock", "yarn", "yarn test"], ["bun.lock", "bun", "bun run test"], [null, "npm", "npm run test"]]) {
    const root = repo({ "package.json": pkg, ...(lock ? { [lock]: "" } : {}), "src/a.js": "" });
    const d = detectProject(root);
    assert.deepEqual(d.stack, { value: `Node (${pm})`, from: "package.json" });
    assert.deepEqual(d.test, { value: cmd, from: "package.json" });
    assert.equal(d.what.value, "A thing");
    assert.deepEqual(d.keyPaths.value, ["src"]);
  }
});

test("other stacks", () => {
  assert.equal(detectProject(repo({ "go.mod": "" })).test.value, "go test ./...");
  assert.equal(detectProject(repo({ "Cargo.toml": "" })).build.value, "cargo build");
  assert.equal(detectProject(repo({ "pyproject.toml": "[tool.ruff]" })).lint.value, "ruff check .");
  assert.equal(detectProject(repo({ "requirements.txt": "flask" })).lint, undefined);
  assert.equal(detectProject(repo({ "src/App/App.csproj": "" })).build.from, "src/App/App.csproj");
  assert.equal(detectProject(repo({ "pubspec.yaml": "" })).lint.value, "flutter analyze");
  assert.equal(detectProject(repo({ "pom.xml": "" })).test.value, "mvn test -q");
  assert.equal(detectProject(repo({ "build.gradle.kts": "" })).test.value, "./gradlew test");
  assert.deepEqual(detectProject(repo({})), {});
});
