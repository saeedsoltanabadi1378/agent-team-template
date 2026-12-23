import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { installedSkills, skillHints, scanLogFile } from "./hints-data.mjs";
import { snapshot } from "./sources.mjs";

const hash = (x) => createHash("sha256").update(x).digest("hex").slice(0, 20);

function writeSkill(home, name, desc) {
  const dir = join(home, ".agents", "skills", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + "/SKILL.md", `---\nname: ${name}\ndescription: ${desc}\n---\nBody\n`);
}

function writeJsonl(path, rows) {
  fs.mkdirSync(join(path, ".."), { recursive: true });
  fs.writeFileSync(path, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

function claudeTool(iso, tool, input, id, isError = false) {
  return [
    { timestamp: iso, type: "assistant", message: { content: [{ type: "tool_use", id, name: tool, input }] } },
    { timestamp: iso, type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: isError ? "error" : "ok", is_error: isError }] } },
  ];
}

test("skillHints aggregates sessions, merges Claude subagents, respects advisor usage, and preserves privacy", async () => {
  const home = fs.mkdtempSync(join(tmpdir(), "mission-hints-"));
  const prevClaude = process.env.CLAUDE_CONFIG_DIR;
  const prevCodex = process.env.CODEX_HOME;
  const prevDispatch = process.env.TEAM_DISPATCH_LOG;
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  delete process.env.TEAM_DISPATCH_LOG;

  try {
    writeSkill(home, "team-db-administrator", "Owns database changes");
    writeSkill(home, "team-reviewer", "Reviews code");
    writeSkill(home, "team-qa", "Designs regression tests");
    writeSkill(home, "team-unused-demo", "Never used");

    const installed = installedSkills(home);
    assert.ok(installed.some((s) => s.name === "team-db-administrator"));
    // Cached call returns same reference
    assert.strictEqual(installedSkills(home), installed);

    const proj = join(home, ".claude", "projects", "demo-proj");
    const now = new Date().toISOString();

    // Session 1: parent does git add/commit/push, subagent edits migrations/secret_001.sql
    const s1Path = join(proj, "11111111-1111-1111-1111-111111111111.jsonl");
    writeJsonl(s1Path, [
      { type: "custom-title", customTitle: "Migrate billing schema" },
      ...claudeTool(now, "Bash", { command: "git add /private/super-secret-path/file.js" }, "a1"),
      ...claudeTool(now, "Bash", { command: "git commit -m 'TOP_SECRET_TOKEN_999'" }, "a2"),
      ...claudeTool(now, "Bash", { command: "git push origin private-branch-xyz" }, "a3"),
    ]);
    // Subagent log under <sessionId>/subagents/*.jsonl (R2)
    const subPath = join(proj, "11111111-1111-1111-1111-111111111111", "subagents", "agent-1.jsonl");
    writeJsonl(subPath, [
      ...claudeTool(now, "Edit", { file_path: "/private/super-secret-path/migrations/secret_001.sql" }, "sa1"),
    ]);

    // Session 2 & 3: repeat git add -> git commit -> git push so candidate hits >=3 sessions
    const s2Path = join(proj, "22222222-2222-2222-2222-222222222222.jsonl");
    writeJsonl(s2Path, [
      ...claudeTool(now, "Bash", { command: "git add a.js" }, "b1"),
      ...claudeTool(now, "Bash", { command: "git commit -m 'msg2'" }, "b2"),
      ...claudeTool(now, "Bash", { command: "git push" }, "b3"),
    ]);
    const s3Path = join(proj, "33333333-3333-3333-3333-333333333333.jsonl");
    writeJsonl(s3Path, [
      ...claudeTool(now, "Bash", { command: "git add b.js" }, "c1"),
      ...claudeTool(now, "Bash", { command: "git commit -m 'msg3'" }, "c2"),
      ...claudeTool(now, "Bash", { command: "git push" }, "c3"),
    ]);

    // Advisor dispatch log marks team-qa as used in window (R10)
    const dispatchDir = join(home, ".config", "agent-team");
    fs.mkdirSync(dispatchDir, { recursive: true });
    writeJsonl(join(dispatchDir, "dispatches.jsonl"), [
      { start: now, end: now, role: "qa", provider: "codex", outcome: "success" },
    ]);

    const res = await skillHints(home, 30);
    // R2: 3 parent sessions only (subagent is merged into s1, NOT counted as 4th session)
    assert.equal(res.sessions, 3);
    assert.equal(res.days, 30);

    // Merged subagent DB edit produces missed-skill for team-db-administrator on s1
    const dbHint = res.items.find((h) => h.rule === "missed-skill" && h.skill === "team-db-administrator");
    assert.ok(dbHint);
    assert.equal(dbHint.level, "warn");
    assert.equal(dbHint.sessions.length, 1);
    assert.equal(dbHint.sessions[0].key, hash(s1Path));
    assert.equal(dbHint.sessions[0].title, "Migrate billing schema");

    // R10: team-qa used via advisor -> NOT unused; team-unused-demo -> unused
    assert.equal(res.items.find((h) => h.rule === "unused" && h.skill === "team-qa"), undefined);
    const unused = res.items.find((h) => h.rule === "unused" && h.skill === "team-unused-demo");
    assert.ok(unused);
    assert.equal(unused.detail, "No recorded use in Claude Code / Codex logs (30 days).");

    // git add -> git commit -> git push across 3 sessions is found, but filtered as git-only
    assert.equal(res.candidates.length, 0);
    assert.equal(res.filtered.versionControl, 1);
    assert.deepEqual(res.patterns[0].steps, ["git add", "git commit", "git push"]);
    assert.equal(res.patterns[0].sessions, 3);

    // Privacy: no fixture paths or command arguments in output
    const serialized = JSON.stringify(res);
    assert.doesNotMatch(serialized, /super-secret-path|secret_001\.sql|TOP_SECRET_TOKEN_999|private-branch-xyz/);

    // snapshot() integration: details.hints populated for selected session with merged subagent
    const snap = snapshot(home, hash(s1Path));
    assert.ok(snap.details?.hints);
    assert.equal(snap.details.hints.facets.db, 1);
    assert.ok(snap.details.hints.items.some((h) => h.rule === "missed-skill" && h.skill === "team-db-administrator"));
    assert.doesNotMatch(JSON.stringify(snap.details.hints), /super-secret-path|secret_001\.sql|TOP_SECRET_TOKEN_999/);
  } finally {
    if (prevClaude !== undefined) process.env.CLAUDE_CONFIG_DIR = prevClaude;
    if (prevCodex !== undefined) process.env.CODEX_HOME = prevCodex;
    if (prevDispatch !== undefined) process.env.TEAM_DISPATCH_LOG = prevDispatch;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("scanLogFile does not consume incomplete lines without newline and resolves cross-chunk tool_result", async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "mission-scan-chunk-"));
  try {
    const file = join(dir, "session.jsonl");
    const now = new Date().toISOString();
    const line1 = JSON.stringify({
      timestamp: now,
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "u1", name: "Bash", input: { command: "npm test" } }] },
    });
    const line2 = JSON.stringify({
      timestamp: now,
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "u1", content: "failed", is_error: true }] },
    });
    fs.writeFileSync(file, line1 + "\n" + line2 + "\n");
    const totalSize = fs.statSync(file).size;

    // 1) Budget smaller than line1 -> no newline in chunk -> offset must stay 0, truncated = true
    const partial = await scanLogFile(file, totalSize, { remaining: 20 });
    assert.equal(partial.offset, 0);
    assert.equal(partial.truncated, true);
    assert.equal(partial.actions.length, 0);

    // 2) Budget covers line1 + newline + partial line2 -> parses line1 only, ok still null
    const mid = await scanLogFile(file, totalSize, { remaining: Buffer.byteLength(line1) + 10 });
    assert.equal(mid.offset, Buffer.byteLength(line1) + 1);
    assert.equal(mid.truncated, true);
    assert.equal(mid.actions.length, 1);
    assert.equal(mid.actions[0].ok, null);

    // 3) Remaining chunk has line2 (tool_result) -> updates ok=false on earlier action
    const done = await scanLogFile(file, totalSize, { remaining: totalSize });
    assert.equal(done.truncated, false);
    assert.equal(done.actions.length, 1);
    assert.equal(done.actions[0].ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
