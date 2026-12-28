import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inventory, totalsOf, publicFile, realpath, tilde } from "./knowledge.mjs";
import { buildKnowledgePrompt } from "./knowledge-ai.mjs";

export function tree(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(dirname(join(root, rel)), { recursive: true });
    fs.writeFileSync(join(root, rel), text);
  }
  return root;
}

test("inventory: kinds, agents, imports, tokens and totals", () => {
  const saved = { c: process.env.CLAUDE_CONFIG_DIR, x: process.env.CODEX_HOME };
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  try {
    const home = realpath(fs.mkdtempSync(join(tmpdir(), "mission-inv-")));
    const root = tree(join(home, "work", "app"), {
      "AGENTS.md": "# app\n",
      "pkg/api/AGENTS.md": "api\n",
      "node_modules/x/AGENTS.md": "no\n",
      "CLAUDE.md": "@AGENTS.md\n",
      ".claude/CLAUDE.md": "see @../notes/extra.md and `@not/imported.md` and @~/shared.md and @~/secret.json\n",
      "notes/extra.md": "extra @deeper.md\n",
      "notes/deeper.md": "deeper\n",
      "not/imported.md": "x",
      ".claude/rules/a/style.md": "style\n",
      ".claude/skills/deploy/SKILL.md": "---\nname: deploy\ndescription: Ship it\n---\n" + "long body ".repeat(200),
      ".mcp.json": "{}",
      "GEMINI.md": "gem\n",
      "opencode.json": JSON.stringify({ instructions: ["guides/*.md"] }),
      "guides/one.md": "one\n",
      ".cursor/rules/x/y.mdc": "c\n",
      ".cursorrules": "c\n",
      ".github/copilot-instructions.md": "cp\n",
      "docs/agents/db.md": "# Db\n",
      "CLAUDE.local.md": "my secret sandbox @notes/mine.md\n",
      "notes/mine.md": "mine\n",
    });
    const slug = root.replace(/[^A-Za-z0-9]/g, "-");
    tree(home, {
      "shared.md": "shared\n",
      "secret.json": "{}",
      ".claude/CLAUDE.md": "user\n",
      ".codex/AGENTS.md": "user\n",
      ".gemini/GEMINI.md": "user\n",
      ".config/opencode/AGENTS.md": "user\n",
      [`.claude/projects/${slug}/memory/MEMORY.md`]: "- fact\n",
    });
    const files = inventory(home, root);
    const by = Object.fromEntries(files.map((f) => [f.rel, f]));
    assert.deepEqual(by["AGENTS.md"].agents, ["codex", "opencode", "cursor", "copilot", "claude"]);
    assert.ok(by["pkg/api/AGENTS.md"]);
    assert.ok(!by["node_modules/x/AGENTS.md"] && !by["not/imported.md"] && !by["~/secret.json"]);
    assert.equal(by["notes/extra.md"].kind, "import");
    assert.deepEqual(by["notes/deeper.md"].agents, ["claude"]);
    assert.equal(by["~/shared.md"].scope, "user");
    assert.equal(by[".claude/rules/a/style.md"].kind, "rules");
    assert.equal(by[".claude/skills/deploy/SKILL.md"].tokens, 2);
    assert.equal(by[".mcp.json"].tokens, 0);
    assert.equal(by[".mcp.json"].kind, "mcp");
    assert.deepEqual(by["GEMINI.md"].agents, ["gemini"]);
    assert.deepEqual(by["guides/one.md"].agents, ["opencode"]);
    assert.deepEqual(by[".cursor/rules/x/y.mdc"].agents, ["cursor"]);
    assert.deepEqual(by[".cursorrules"].agents, ["cursor"]);
    assert.deepEqual(by[".github/copilot-instructions.md"].agents, ["copilot"]);
    assert.deepEqual(by["docs/agents/db.md"].agents, []);
    assert.equal(by["docs/agents/db.md"].kind, "topic");
    assert.equal(by["CLAUDE.md"].pointer, true);
    assert.deepEqual(files.filter((f) => f.personal).map((f) => f.rel).sort(), ["CLAUDE.local.md", "notes/mine.md"]);
    const prompt = buildKnowledgePrompt(files);
    assert.ok(!prompt.includes("secret sandbox") && !prompt.includes("notes/mine.md") && prompt.includes("notes/extra.md"));
    assert.equal(by[`~/.claude/projects/${slug}/memory/MEMORY.md`].kind, "memory");
    for (const u of ["~/.claude/CLAUDE.md", "~/.codex/AGENTS.md", "~/.gemini/GEMINI.md", "~/.config/opencode/AGENTS.md"]) assert.equal(by[u]?.scope, "user", u);
    const totals = totalsOf(files);
    assert.equal(totals.copilot, files.filter((f) => f.agents.includes("copilot")).reduce((s, f) => s + f.tokens, 0));
    assert.ok(!JSON.stringify(files.map(publicFile)).includes(home.replaceAll("\\", "\\\\")));
    assert.equal(tilde(join(home, "a", "b"), home), "~/a/b");
  } finally {
    if (saved.c !== undefined) process.env.CLAUDE_CONFIG_DIR = saved.c;
    if (saved.x !== undefined) process.env.CODEX_HOME = saved.x;
  }
});
