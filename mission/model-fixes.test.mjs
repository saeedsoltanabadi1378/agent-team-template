import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildFixes, applyFix, undoFix, appliedAt } from "./model-fixes.mjs";

function withHome(fn) {
  return () => {
    const home = fs.mkdtempSync(join(tmpdir(), "mission-fixes-"));
    const saved = { c: process.env.CLAUDE_CONFIG_DIR, x: process.env.CODEX_HOME };
    delete process.env.CLAUDE_CONFIG_DIR;
    delete process.env.CODEX_HOME;
    try {
      return fn(home);
    } finally {
      if (saved.c !== undefined) process.env.CLAUDE_CONFIG_DIR = saved.c;
      if (saved.x !== undefined) process.env.CODEX_HOME = saved.x;
      fs.rmSync(home, { recursive: true, force: true });
    }
  };
}

const ex = (edits = 0) => ({ key: "s", edits, files: edits ? 1 : 0, toolCalls: 5 });
const result = {
  subagents: [
    { agentType: "general-purpose", model: "claude-sonnet-5-6", target: "claude-haiku-5-5", light: 19, saving: 9, examples: [ex(), ex()] },
    { agentType: "general-purpose", model: "claude-opus-5-5", target: "claude-sonnet-5-6", light: 5, saving: 2.5, examples: [ex(), ex(1)] }, // has edits, but the haiku rule stays read-only
    { agentType: "reviewer", model: "claude-opus-5-5", target: "claude-sonnet-5-6", light: 2, saving: 1, examples: [ex(1)] },
  ],
  main: [
    { model: "claude-opus-5-5", target: "claude-sonnet-5-6", light: 6, saving: 2, examples: [ex(), ex(1)] },
    { model: "gpt-6.3-astra", target: "gpt-6.2-sol", light: 4, saving: 1.9, examples: [ex()] },
  ],
};

test(
  "buildFixes: one rule per subagent type and target model, an agent-file fix when the agent exists, a main-session rule and a Codex profile",
  withHome((home) => {
    fs.mkdirSync(join(home, ".claude/agents"), { recursive: true });
    fs.writeFileSync(join(home, ".claude/agents/reviewer.md"), "---\nname: reviewer\nmodel: opus\n---\nReview things.\n");
    const fixes = buildFixes(result, home);
    const gp = fixes.filter((f) => f.agentType === "general-purpose" && f.group === "subagent");
    assert.equal(gp.length, 2, "one rule per target model, so each card applies its own");
    const haiku = gp.find((f) => f.alias === "haiku");
    assert.equal(haiku.kind, "claude-rule");
    assert.equal(haiku.change.add, '- When you spawn general-purpose subagents for read-only searching, pass model: "haiku".');
    assert.deepEqual(haiku.targets, ["claude-haiku-5-5"]);
    assert.equal(haiku.path, "~/.claude/CLAUDE.md");
    const sonnet = gp.find((f) => f.alias === "sonnet");
    assert.equal(sonnet.change.add, '- When you spawn general-purpose subagents for small, contained edits, pass model: "sonnet".');
    assert.deepEqual(sonnet.targets, ["claude-sonnet-5-6"]);
    const rev = fixes.find((f) => f.id === "agent:reviewer");
    assert.equal(rev.kind, "agent-model");
    assert.deepEqual(rev.change, { set: "model: sonnet", from: "model: opus" });
    assert.ok(fixes.some((f) => f.group === "main" && f.kind === "claude-rule" && /Explore subagent/.test(f.change.add)));
    const codex = fixes.find((f) => f.kind === "codex-profile");
    assert.match(codex.change.add, /\[profiles\.light\]\nmodel = "gpt-6\.2-sol"/);
    assert.ok(fixes.every((f) => !f.applied));
  }),
);

test(
  "claude-rule apply keeps existing CLAUDE.md content, groups rules in one block, and undo restores the file",
  withHome((home) => {
    const md = join(home, ".claude/CLAUDE.md");
    fs.mkdirSync(join(home, ".claude"), { recursive: true });
    const original = "# Personal instructions\r\n\r\n- Be brief.\r\n";
    fs.writeFileSync(md, original);
    const rules = buildFixes(result, home).filter((f) => f.kind === "claude-rule");
    for (const f of rules) applyFix(home, f);
    const text = fs.readFileSync(md, "utf8");
    assert.ok(text.startsWith(original.trimEnd()));
    assert.equal(text.match(/mission-control:model-rules start/g).length, 1);
    for (const f of rules) assert.ok(text.includes(f.change.add));
    assert.ok(text.includes("\r\n"), "keeps CRLF line endings");
    assert.ok(buildFixes(result, home).filter((f) => f.kind === "claude-rule").every((f) => f.applied));
    assert.ok(appliedAt(home)[rules[0].id] > 0);
    for (const f of rules) undoFix(home, f);
    assert.equal(fs.readFileSync(md, "utf8"), original);
    assert.equal(appliedAt(home)[rules[0].id], undefined);
  }),
);

test(
  "a rule left in the block that findings no longer produce is listed so it can be undone",
  withHome((home) => {
    const rule = buildFixes(result, home).find((f) => f.kind === "claude-rule");
    applyFix(home, rule);
    const later = buildFixes({ subagents: [], main: [] }, home);
    assert.equal(later.length, 1);
    assert.equal(later[0].group, "earlier");
    assert.equal(later[0].applied, true);
    undoFix(home, later[0]);
    assert.equal(fs.readFileSync(join(home, ".claude/CLAUDE.md"), "utf8"), "");
  }),
);

test(
  "codex-profile apply appends a valid table, refuses an existing [profiles.light], and undo removes only what it added",
  withHome((home) => {
    const cfg = join(home, ".codex/config.toml");
    fs.mkdirSync(join(home, ".codex"), { recursive: true });
    const original = 'model = "gpt-6.3-astra"\n\n[projects."C:\\\\x"]\ntrust_level = "trusted"\n';
    fs.writeFileSync(cfg, original);
    const fix = buildFixes(result, home).find((f) => f.kind === "codex-profile");
    applyFix(home, fix);
    const text = fs.readFileSync(cfg, "utf8");
    assert.ok(text.startsWith(original.trimEnd()));
    assert.match(text, /\[profiles\.light\]\nmodel = "gpt-6\.2-sol"\n$/);
    assert.equal(buildFixes(result, home).find((f) => f.kind === "codex-profile").applied, true);
    assert.throws(() => applyFix(home, fix), { code: "exists" });
    undoFix(home, fix);
    assert.equal(fs.readFileSync(cfg, "utf8"), original);

    fs.writeFileSync(cfg, original + '\n[profiles.light]\nmodel = "mine"\n');
    const blocked = buildFixes(result, home).find((f) => f.kind === "codex-profile");
    assert.ok(blocked.blocked);
    assert.throws(() => applyFix(home, blocked), { code: "exists" });
  }),
);

test(
  "agent-model apply sets the frontmatter model and undo restores the previous value",
  withHome((home) => {
    const file = join(home, ".claude/agents/reviewer.md");
    fs.mkdirSync(join(home, ".claude/agents"), { recursive: true });
    const original = "---\nname: reviewer\nmodel: opus\n---\nReview things.\n";
    fs.writeFileSync(file, original);
    const fix = buildFixes(result, home).find((f) => f.id === "agent:reviewer");
    applyFix(home, fix);
    assert.equal(fs.readFileSync(file, "utf8"), "---\nname: reviewer\nmodel: sonnet\n---\nReview things.\n");
    assert.equal(buildFixes(result, home).find((f) => f.id === "agent:reviewer").applied, true);
    undoFix(home, fix);
    assert.equal(fs.readFileSync(file, "utf8"), original);
  }),
);
