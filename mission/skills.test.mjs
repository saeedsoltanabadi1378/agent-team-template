import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frontmatter, inventory, usesInLine, skillForRole, usage, skills } from "./skills.mjs";

test("frontmatter reads plain, quoted and folded values", () => {
  assert.deepEqual(frontmatter("---\nname: a-skill\ndescription: Does a thing.\n---\nbody"), { name: "a-skill", description: "Does a thing." });
  assert.equal(frontmatter('---\r\nname: x\r\ndescription: "Say ""hi"" here"\r\n---\r\n').description, 'Say "hi" here');
  assert.equal(frontmatter("---\nname: x\ndescription: >\n  Line one\n  line two.\nother: 1\n---\n").description, "Line one line two.");
  assert.deepEqual(frontmatter("no frontmatter"), {});
});

test("inventory groups installs per skill and tells links from copies", () => {
  const dir = mkdtempSync(join(tmpdir(), "skills-"));
  try {
    const template = join(dir, "template");
    const src = join(template, "team-qa");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "SKILL.md"), "---\nname: team-qa\ndescription: Tests.\n---\n# QA\n");
    mkdirSync(join(src, "scripts"));
    const claude = join(dir, "claude");
    const codex = join(dir, "codex");
    mkdirSync(claude);
    mkdirSync(join(codex, "team-qa"), { recursive: true });
    symlinkSync(src, join(claude, "team-qa"), "junction");
    writeFileSync(join(codex, "team-qa", "SKILL.md"), "---\nname: team-qa\ndescription: Tests.\n---\n");
    mkdirSync(join(codex, "not-a-skill"));
    const proj = join(dir, "proj", ".claude", "skills", "local");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, "SKILL.md"), "---\nname: other-name\ndescription: Local.\n---\n");
    const list = inventory(
      [
        { id: "claude", host: "Claude Code", dir: claude },
        { id: "codex", host: "Codex", dir: codex },
        { id: "claude", host: "Claude Code", dir: join(dir, "proj", ".claude", "skills"), project: join(dir, "proj") },
      ],
      template,
    );
    assert.equal(list.length, 2);
    const qa = list.find((s) => s.name === "team-qa");
    assert.equal(qa.template, true);
    assert.deepEqual(qa.installs.map((i) => [i.root, i.linked]), [["claude", true], ["codex", false]]);
    assert.deepEqual(qa.files, ["scripts/"]);
    const local = list.find((s) => s.name === "local");
    assert.equal(local.scope, "project");
    assert.equal(local.declared, "other-name");
    assert.equal(local.template, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("usesInLine counts live calls, reads and typed commands only", () => {
  const ts = "2026-12-20T10:00:00.000Z";
  const asst = (content) => JSON.stringify({ type: "assistant", timestamp: ts, message: { content } });
  assert.deepEqual(usesInLine(asst([{ type: "tool_use", name: "Skill", input: { skill: "userSettings:team-qa" } }])), [
    { skill: "team-qa", t: Date.parse(ts), how: "invoked" },
  ]);
  assert.deepEqual(
    usesInLine(asst([{ type: "tool_use", name: "Read", input: { file_path: "C:\\x\\.claude\\skills\\team-scout\\SKILL.md" } }])).map((u) => [u.skill, u.how]),
    [["team-scout", "read"]],
  );
  // Request copies repeat old tool calls and must not count again.
  assert.deepEqual(
    usesInLine(JSON.stringify({ type: "api-request-blob", message: { content: [{ type: "tool_use", name: "Skill", input: { skill: "team-qa" } }] } })),
    [],
  );
  const codex = JSON.stringify({
    type: "response_item",
    timestamp: ts,
    payload: { type: "function_call", name: "shell_command", arguments: JSON.stringify({ command: "Get-Content ~/.agents/skills/team-reviewer/SKILL.md" }) },
  });
  assert.deepEqual(usesInLine(codex).map((u) => [u.skill, u.how]), [["team-reviewer", "read"]]);
  const typed = JSON.stringify({ type: "user", timestamp: ts, message: { content: "<command-name>/team-designer</command-name>\n<command-args>x</command-args>" } });
  assert.deepEqual(usesInLine(typed).map((u) => [u.skill, u.how]), [["team-designer", "typed"]]);
  // Advisor dispatches are counted from the dispatch log, not from the command line.
  assert.deepEqual(usesInLine(asst([{ type: "tool_use", name: "Bash", input: { command: "python advisor.py review --coordinator claude" } }])), []);
  assert.deepEqual(usesInLine("not json"), []);
});

test("advisor roles map to template skills", () => {
  assert.equal(skillForRole("review"), "team-reviewer");
  assert.equal(skillForRole("unknown"), null);
});

test("weekly counts invocations in 13 seven-day buckets, oldest first", async () => {
  const home = mkdtempSync(join(tmpdir(), "skills-weekly-"));
  const saved = { c: process.env.CLAUDE_CONFIG_DIR, x: process.env.CODEX_HOME };
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  try {
    const proj = join(home, ".claude", "projects", "p");
    mkdirSync(proj, { recursive: true });
    const row = (daysAgo, content) => JSON.stringify({ type: "assistant", timestamp: new Date(Date.now() - daysAgo * 864e5).toISOString(), message: { content } });
    const call = { type: "tool_use", name: "Skill", input: { skill: "weekly-probe" } };
    const read = { type: "tool_use", name: "Read", input: { file_path: "/x/.claude/skills/weekly-probe/SKILL.md" } };
    writeFileSync(join(proj, "a.jsonl"), [row(85, [call]), row(10, [call]), row(1, [call]), row(0, [call]), row(0, [read])].join("\n") + "\n");
    const expected = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2];
    assert.deepEqual((await usage(home, 90)).per.get("weekly-probe").weekly, expected);
    const skill = (await skills(home)).skills.find((s) => s.name === "weekly-probe");
    assert.deepEqual(skill.weekly, expected);
    assert.deepEqual(skill.usage.weekly, expected);
  } finally {
    for (const [k, v] of [["CLAUDE_CONFIG_DIR", saved.c], ["CODEX_HOME", saved.x]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(home, { recursive: true, force: true });
  }
});
