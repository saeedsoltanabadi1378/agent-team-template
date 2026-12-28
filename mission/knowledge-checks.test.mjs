import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventory, realpath } from "./knowledge.mjs";
import { staticFindings, gapFindings } from "./knowledge-checks.mjs";
import { buildKnowledgePrompt, parseKnowledgeFindings } from "./knowledge-ai.mjs";
import { tree } from "./knowledge.test.mjs";

const env = () => {
  const saved = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "MISSION_SETTINGS_FILE"].map((k) => [k, process.env[k]]);
  for (const [k] of saved) delete process.env[k];
  return () => saved.forEach(([k, v]) => v !== undefined && (process.env[k] = v));
};

test("static checks", () => {
  const restore = env();
  try {
    const home = realpath(fs.mkdtempSync(join(tmpdir(), "mission-checks-")));
    const line = "Every change needs a focused regression test before review.";
    const root = tree(join(home, "app"), {
      "package.json": JSON.stringify({ scripts: { build: "x", test: "x" } }),
      "src/server.mjs": "",
      "AGENTS.md": `# app\n\n- ${line}\n- Use pnpm for installs.\n- Always commit generated files.\n\nRun \`pnpm build\`, \`pnpm lint\` and \`pnpm install\`.\nSee \`src/server.mjs\`, \`server.mjs\`, \`src/gone.mjs\` and [docs](docs/missing.md).\nIgnore \`and/or\`, \`src/*.mjs\`, \`~/x.md\`, \`https://a.b/c.md\`, \`Node.js style\`, \`e.g.\`.\n`,
      "CLAUDE.md": `${line}\nUse yarn here.\nNever commit generated files.\nDon't use npm.\n`,
    });
    const found = staticFindings(root, inventory(home, root));
    const of = (t) => found.filter((f) => f.type === t);
    assert.equal(of("duplicate").length, 1);
    assert.equal(of("contradiction").length, 2);
    assert.ok(of("contradiction").every((f) => f.severity === "high" && !f.fix));
    assert.deepEqual(of("stale-path").map((f) => f.title).sort(), ["Missing path: docs/missing.md", "Missing path: src/gone.mjs"]);
    assert.deepEqual(of("stale-command").map((f) => f.title), ["Missing script: pnpm lint"]);
    assert.deepEqual(of("pointer")[0].fix, { action: "pointer", params: { agent: "claude", move: true } });
    assert.equal(found[0].severity, "high");
  } finally {
    restore();
  }
});

test("a duplicate loaded by one agent is medium, by separate agents low", () => {
  const restore = env();
  try {
    const home = realpath(fs.mkdtempSync(join(tmpdir(), "mission-dup-")));
    const line = "Every change needs a focused regression test before review.\n";
    const apart = tree(join(home, "a"), { "AGENTS.md": line, "GEMINI.md": line });
    assert.equal(staticFindings(apart, inventory(home, apart)).find((f) => f.type === "duplicate").severity, "low");
    const both = tree(join(home, "b"), { "CLAUDE.md": line, ".claude/rules/x.md": line });
    assert.equal(staticFindings(both, inventory(home, both)).find((f) => f.type === "duplicate").severity, "medium");
  } finally {
    restore();
  }
});

test("user-only repeats and nested AGENTS.md are not noise; user-vs-repo managers are low", () => {
  const restore = env();
  try {
    const home = realpath(fs.mkdtempSync(join(tmpdir(), "mission-noise-")));
    const line = "Every change needs a focused regression test before review.\n";
    tree(home, { ".claude/CLAUDE.md": line + "Use pnpm.\n", ".codex/AGENTS.md": line });
    const root = tree(join(home, "app"), { "AGENTS.md": "Use npm.\n", "templates/x/AGENTS.md": "Use yarn.\n" });
    const found = staticFindings(root, inventory(home, root));
    assert.deepEqual(found.map((f) => [f.type, f.severity]), [["contradiction", "low"]]);
    tree(root, { "templates/x/AGENTS.md": line, "GEMINI.md": line });
    assert.equal(staticFindings(root, inventory(home, root)).find((f) => f.type === "duplicate").severity, "low");
  } finally {
    restore();
  }
});

test("a half-written last line does not keep the scan incomplete", async () => {
  const restore = env();
  try {
    const home = realpath(fs.mkdtempSync(join(tmpdir(), "mission-tail-")));
    const root = tree(join(home, "app"), { "AGENTS.md": "# app\n" });
    const row = JSON.stringify({ type: "user", cwd: root, timestamp: new Date().toISOString(), message: { role: "user", content: "go" } });
    const big = (cwd) => JSON.stringify({ type: "session_meta", payload: { cwd } }) + "\n" + "x".repeat(5000) + "\n";
    tree(home, { ".claude/projects/p/s.jsonl": row + "\n" + '{"type":"assi', ".codex/sessions/o.jsonl": big(join(home, "elsewhere")) });
    const out = await gapFindings(home, root, inventory(home, root), { maxBytes: 2000 });
    assert.deepEqual(out.scan, { complete: true, sessions: 1 });
  } finally {
    restore();
  }
});

test("gaps from session logs", async () => {
  const restore = env();
  try {
    const home = realpath(fs.mkdtempSync(join(tmpdir(), "mission-gaps-")));
    const root = tree(join(home, "app"), { "AGENTS.md": "# app\n", "src/core.js": "x" });
    const logs = join(home, ".claude", "projects", "p");
    fs.mkdirSync(logs, { recursive: true });
    for (let n = 1; n <= 3; n++) {
      let t = Date.now() - 3600e3 + n * 60e3;
      const at = () => new Date((t += 1000)).toISOString();
      const call = (id, name, input, error) => [
        { type: "assistant", timestamp: at(), message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } },
        { type: "user", timestamp: at(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "out", is_error: !!error }] } },
      ];
      const rows = [
        { type: "user", cwd: root, timestamp: at(), message: { role: "user", content: "go" } },
        ...call("r" + n, "Read", { file_path: join(root, "src", "core.js") }),
        ...call("b" + n, "Bash", { command: `cd ${root.replaceAll("\\", "/")} && make token=abc123 all` }, true),
        { type: "user", timestamp: at(), message: { role: "user", content: "no, use vitest instead of jest" } },
      ];
      fs.writeFileSync(join(logs, `s${n}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    }
    let out = await gapFindings(home, root, inventory(home, root));
    assert.deepEqual(out.scan, { complete: true, sessions: 3 });
    assert.equal(out.findings.length, 2, "no corrections while reading messages is off");
    assert.ok(out.findings.some((f) => f.title.startsWith("src/core.js") && f.fix.params.text.includes("`src/core.js`")));
    const failing = out.findings.find((f) => f.severity === "medium");
    assert.equal(failing.sessions, 3);
    assert.ok(!JSON.stringify(out).includes("abc123"));
    fs.mkdirSync(join(home, ".config/agent-team"), { recursive: true });
    fs.writeFileSync(join(home, ".config/agent-team/mission-settings.json"), JSON.stringify({ readMessages: true }));
    out = await gapFindings(home, root, inventory(home, root));
    assert.ok(out.findings.some((f) => f.title.startsWith("Repeated correction") && f.fix.action === "note"));
  } finally {
    restore();
  }
});

test("AI prompt holds only repository files; answers are filtered", () => {
  const files = [
    { rel: "AGENTS.md", scope: "repo", kind: "instructions", agents: [], text: "password=hunter2 rule" },
    { rel: "~/.claude/CLAUDE.md", scope: "user", kind: "instructions", agents: [], text: "PRIVATE" },
  ];
  const prompt = buildKnowledgePrompt(files);
  assert.ok(prompt.includes("AGENTS.md") && !prompt.includes("PRIVATE") && !prompt.includes("hunter2"));
  const { findings } = parseKnowledgeFindings(JSON.stringify({ findings: [{ severity: "x", title: "T", detail: "d", refs: [{ rel: "AGENTS.md", line: 2 }, { rel: "no.md" }] }] }), files);
  assert.equal(findings[0].type, "ai");
  assert.equal(findings[0].severity, "low");
  assert.deepEqual(findings[0].refs, [{ rel: "AGENTS.md", line: 2 }]);
  assert.equal(findings[0].fix, undefined);
  const noted = parseKnowledgeFindings(
    JSON.stringify({ findings: [{ title: "A", note: "Run dotnet test.", file: "AGENTS.md" }, { title: "B", note: "Use x.", file: "../etc/passwd" }, { title: "C", note: "  " }] }),
    files,
  ).findings;
  assert.deepEqual(noted.map((f) => f.fix), [{ action: "note", params: { text: "Run dotnet test.", dest: "AGENTS.md" } }, { action: "note", params: { text: "Use x.", dest: "AGENTS.md" } }, undefined]);
});

test("placeholders, bare extensions, code and paths inside a sub-repository are not stale paths", () => {
  const restore = env();
  try {
    const home = realpath(fs.mkdtempSync(join(tmpdir(), "mission-stale-")));
    const root = tree(join(home, "work"), {
      "svc-a/src/Host/Host.csproj": "",
      "svc-a/src/Migrations/x.cs": "",
      "AGENTS.md":
        "See `.cs`, `.csproj`, `.git/HEAD`, `migrationBuilder.Sql`, `.agents/plans/EB-xxxx/`, `yyyyMMddHHmm_Name.cs`.\nBuild `src/Host/Host.csproj` and `Migrations/`, not `src/Gone/Gone.csproj`.\nOld: `Old/Host.csproj`.\n",
    });
    const stale = staticFindings(root, inventory(home, root)).filter((f) => f.type === "stale-path");
    assert.deepEqual(stale.map((f) => f.title), ["Missing path: src/Gone/Gone.csproj", "Missing path: Old/Host.csproj"]);
    // Each names its line exactly, and where a file of the same name now is.
    assert.equal(stale[1].refs[0].raw, "Old: `Old/Host.csproj`.");
    assert.deepEqual([stale[0].suggest, stale[1].suggest, stale[1].path], [undefined, ["svc-a/src/Host/Host.csproj"], "Old/Host.csproj"]);
  } finally {
    restore();
  }
});
