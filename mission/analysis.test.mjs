import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { sessionsSummary, buildSessionsPrompt, cleanAction, parseItems, rewriteSkill, applyItem, undoItem, publicAnalysis, applySkillReview, undoSkillReview } from "./analysis.mjs";
import { validateModelsConfig } from "./team.mjs";
import { saveOpencode, removeOpencodeKey, opencodeAuthPath } from "./providers.mjs";

// Rule targets must land in the temp home, never in a real CLAUDE_CONFIG_DIR / CODEX_HOME.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;
delete process.env.XDG_DATA_HOME;
process.env.MISSION_ADVISOR = join(tmpdir(), "no-such-advisor.py"); // routing() fails fast instead of calling python
const home = () => mkdtempSync(join(tmpdir(), "mission-analysis-"));
const claudeOut = (payload) => JSON.stringify({ result: JSON.stringify(payload), model: "claude-test" });

test("sessionsSummary sends numbers and names only: no titles, projects, session keys or paths", () => {
  const report = {
    days: 30,
    summary: { sessions: 10, codeSessions: 8, shipRate: 0.5, cost: 12.345, byModel: [{ key: "opus", sessions: 4, shipped: 2, shipRate: 0.5, cost: 5 }], counts: { merged: 2 } },
    sideways: [{ key: "secret-key", title: "Fix the ACME billing bug", project: "acme-private", host: "Claude Code", model: "opus", outcome: "unfinished", cost: 6, signals: [{ kind: "churn", detail: "billing.ts edited 9 times" }], prevent: "Plan the change before editing." }],
    tips: [{ title: "Code edits without test runs", skill: "team-qa", sessions: 3 }],
    corrections: { enabled: false },
  };
  const s = sessionsSummary(report, { installed: [{ name: "team-qa", description: "QA" }] });
  const text = JSON.stringify(s);
  for (const leak of ["secret-key", "ACME billing", "acme-private", "billing.ts"]) assert(!text.includes(leak), leak);
  assert.equal(s.sessions_that_went_sideways[0].signals[0], "churn");
  assert.equal(s.by_model[0].name, "opus");
  assert.equal(s.repeated_corrections, undefined);
  assert.match(buildSessionsPrompt(s), /<usage_summary>/);
  assert.doesNotMatch(buildSessionsPrompt(s), /"type":"route"/); // no advisor roles, no route actions offered
});

test("ledger titles and session keys never reach the analysis prompt", () => {
  const report = {
    days: 30,
    summary: { sessions: 1, codeSessions: 1 },
    ledger: [{ key: "ledger-key-123", title: "Rotate the ACME signing key", t: 1, cost: 2, outcome: "merged", sideways: false }],
  };
  const prompt = buildSessionsPrompt(sessionsSummary(report));
  for (const leak of ["ledger-key-123", "Rotate the ACME", "ledger"]) assert(!prompt.includes(leak), leak);
});

test("cleanAction keeps only applicable actions", () => {
  const ctx = { installed: [{ name: "team-qa" }], roles: { qa: {} } };
  assert.deepEqual(cleanAction({ type: "rule", host: "codex", text: "- Run the tests before every commit." }, ctx), { type: "rule", host: "codex", text: "Run the tests before every commit." });
  assert.equal(cleanAction({ type: "rule", text: "short" }, ctx), null);
  assert.equal(cleanAction({ type: "rule", text: "has <!-- a marker --> inside it" }, ctx), null);
  assert.equal(cleanAction({ type: "skill", name: "team-qa", description: "duplicate of an installed one", body: "x" }, ctx), null);
  assert.equal(cleanAction({ type: "skill", name: "Bad Name", description: "a valid description", body: "x" }, ctx), null);
  assert.equal(cleanAction({ type: "skill", name: "ok-skill", description: "A valid description here", body: "## Steps\n!`rm -rf /`" }, ctx), null);
  assert.equal(cleanAction({ type: "skill", name: "ok-skill", description: "A valid description here", body: "## Steps\n1. Do it" }, ctx).name, "ok-skill");
  assert.equal(cleanAction({ type: "route", role: "nope", small: "never" }, ctx), null);
  assert.equal(cleanAction({ type: "route", role: "qa", chain: [{ provider: "opencode" }] }, ctx), null);
  const optedIn = { roles: { qa: { chain: [["opencode", null]] } } };
  assert.equal(cleanAction({ type: "route", role: "qa", chain: [{ provider: "claude" }, { provider: "opencode" }] }, optedIn).chain.length, 2);
  assert.deepEqual(cleanAction({ type: "route", role: "qa", chain: [{ provider: "claude", model: "haiku" }], small: "always" }, ctx), {
    type: "route",
    role: "qa",
    chain: [{ provider: "claude", model: "haiku" }],
    small: "always",
  });
  assert.equal(cleanAction({ type: "shell", command: "rm -rf ~" }, ctx), null);
});

test("parseItems reads the CLI's JSON, drops invalid and duplicate items, caps the list", () => {
  const items = [
    { title: "Run tests first", why: "8 unfinished sessions", action: { type: "rule", host: "both", text: "Run the test suite before you commit." } },
    { title: "Same again", action: { type: "rule", host: "both", text: "Run the test suite before you commit." } },
    { title: "", action: { type: "rule", text: "No title so it is dropped." } },
    { title: "Bad", action: { type: "exec" } },
    ...Array.from({ length: 10 }, (_, i) => ({ title: "Rule " + i, action: { type: "rule", text: "Always do thing number " + i + " first." } })),
  ];
  const r = parseItems(claudeOut({ items }), { installed: [], roles: {} });
  assert.equal(r.model, "claude-test");
  assert.equal(r.items.length, 6);
  assert.equal(r.items[0].title, "Run tests first");
  assert.equal(r.items[1].title, "Rule 0");
  assert.match(r.items[0].id, /^[0-9a-f]{12}$/);
});

test("rewriteSkill replaces description and body but keeps other frontmatter", () => {
  const before = "---\nname: my-skill\ndescription: >\n  old folded\n  description\nallowed-tools: Bash\n---\n\nOld body\n";
  const after = rewriteSkill(before, { name: "my-skill", description: "New one's description", body: "## Steps\n1. New" });
  assert.equal(after, "---\nname: my-skill\ndescription: 'New one''s description'\nallowed-tools: Bash\n---\n\n## Steps\n1. New\n");
});

test("applyItem / undoItem write a rule to both hosts and take it back", async () => {
  const h = home();
  mkdirSync(join(h, ".config/agent-team"), { recursive: true });
  const id = "aaaaaaaaaaaa";
  writeFileSync(
    join(h, ".config/agent-team/mission-analysis.json"),
    JSON.stringify({ sessions: { at: 1, provider: "claude", days: 30, items: [{ id, title: "t", why: "", action: { type: "rule", host: "both", text: "Run the tests before committing." }, applied: null }] }, skills: {} }),
  );
  const applied = await applyItem(h, { id });
  assert.equal(applied.analysis.items[0].applied.refs.length, 2);
  assert.match(readFileSync(join(h, ".claude/CLAUDE.md"), "utf8"), /Suggested by analysis[\s\S]*- Run the tests before committing\./);
  assert.match(readFileSync(join(h, ".codex/AGENTS.md"), "utf8"), /- Run the tests before committing\./);
  const undone = undoItem(h, { id });
  assert.equal(undone.analysis.items[0].applied, null);
  assert.doesNotMatch(readFileSync(join(h, ".claude/CLAUDE.md"), "utf8"), /Run the tests/);
  await assert.rejects(applyItem(h, { id: "bbbbbbbbbbbb" }), { code: "missing" });
  assert.equal(publicAnalysis(home()).analysis, null);
});

test("a skill review applies only to the reviewed text and undoes only its own edit", () => {
  const h = home();
  const file = join(h, "SKILL.md");
  writeFileSync(file, "---\nname: s\ndescription: old\n---\nold body\n");
  mkdirSync(join(h, ".config/agent-team"), { recursive: true });
  const review = { at: 1, name: "s", description: "A better description", body: "new body", before: { description: "old", hash: createHash("sha256").update(readFileSync(file, "utf8")).digest("hex").slice(0, 12) }, applied: null };
  writeFileSync(join(h, ".config/agent-team/mission-analysis.json"), JSON.stringify({ sessions: null, skills: { x: review } }));
  const skill = { id: "x", name: "s", file };
  assert.ok(applySkillReview(h, "x", skill).review.applied);
  assert.match(readFileSync(file, "utf8"), /description: 'A better description'[\s\S]*new body/);
  assert.equal(undoSkillReview(h, "x", skill).review.applied, null);
  assert.equal(readFileSync(file, "utf8"), "---\nname: s\ndescription: old\n---\nold body\n");
  // Edited since the review: refused, nothing written.
  writeFileSync(file, "changed");
  assert.throws(() => applySkillReview(h, "x", skill), { code: "conflict" });
  assert.equal(readFileSync(file, "utf8"), "changed");
});

test("models.json validation keeps custom roles and small-task settings, refuses bad ones", () => {
  const ok = validateModelsConfig({
    roles: { security: [{ provider: "claude", model: "sonnet" }] },
    custom_roles: { security: { skill: "my-security", task: "Find\nsecurity issues" } },
    role_options: { security: { small: "small", small_chain: [{ provider: "opencode" }, { provider: "claude", model: "haiku" }] }, qa: { small: "never" } },
    opencode_provider: "openrouter",
  });
  assert.deepEqual(ok.custom_roles, { security: { skill: "my-security", task: "Find security issues" } });
  assert.equal(ok.role_options.security.small_chain[0].provider, "opencode");
  assert.equal(ok.opencode_provider, "openrouter");
  assert.throws(() => validateModelsConfig({ custom_roles: { x: { skill: "../etc" } } }), /installed skill/);
  assert.throws(() => validateModelsConfig({ role_options: { qa: { small: "sometimes" } } }), /never, small or always/);
  assert.throws(() => validateModelsConfig({ roles: { qa: [{ provider: "anthropic-api" }] } }), /unsupported provider/);
  assert.throws(() => validateModelsConfig({ opencode_provider: "bad provider" }), /OpenCode provider/);
});

test("saveOpencode writes the key to OpenCode's auth.json only, keeping other providers", () => {
  const h = home();
  const auth = opencodeAuthPath(h);
  mkdirSync(join(auth, ".."), { recursive: true });
  writeFileSync(auth, JSON.stringify({ nvidia: { type: "api", key: "nv-existing-key" } }));
  const state = saveOpencode(h, { provider: "openrouter", model: "qwen/qwen3-coder", key: "sk-or-test-1234" });
  assert.deepEqual(state.opencode.connected, ["nvidia", "openrouter"]);
  assert(!JSON.stringify(state).includes("sk-or-test-1234"), "keys are never returned");
  assert.equal(JSON.parse(readFileSync(auth, "utf8")).openrouter.key, "sk-or-test-1234");
  const models = JSON.parse(readFileSync(join(h, ".config/agent-team/models.json"), "utf8"));
  assert.deepEqual([models.opencode_provider, models.opencode_model], ["openrouter", "qwen/qwen3-coder"]);
  assert.throws(() => saveOpencode(h, { provider: "x y" }), /provider id/);
  assert.throws(() => saveOpencode(h, { provider: "groq", key: "has spaces in it" }), /API key/);
  assert.deepEqual(removeOpencodeKey(h, { provider: "nvidia" }).opencode.connected, ["openrouter"]);
  assert.throws(() => removeOpencodeKey(h, { provider: "nvidia" }), { code: "missing" });
  assert(existsSync(auth));
});
