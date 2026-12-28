import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addProject, projectDetail } from "./projects.mjs";
import { previewAction, applyAction, undoAction, shared, parseProfile } from "./knowledge-write.mjs";
import { listChanges, undoChange } from "./changes.mjs";
import { ledgerPath } from "./ledger.mjs";
import { realpath } from "./knowledge.mjs";
import { tree } from "./knowledge.test.mjs";

function setup(files) {
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  delete process.env.MISSION_SETTINGS_FILE;
  const home = realpath(fs.mkdtempSync(join(tmpdir(), "mission-write-")));
  const root = tree(join(home, "app"), { "keep.txt": "", ...files });
  return { home, root, id: addProject(home, root).id };
}
const bytes = (root) => {
  const out = {};
  for (const e of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    const p = join(e.parentPath, e.name);
    out[p.slice(root.length)] = e.isFile() ? fs.readFileSync(p).toString("base64") : "dir";
  }
  return out;
};
// preview, apply, check, undo: the folder must come back byte for byte.
function roundTrip(ctx, action, params, check) {
  const before = bytes(ctx.root);
  const preview = previewAction(ctx.home, { id: ctx.id, action, params });
  assert.equal(preview.noop, false);
  assert.deepEqual(bytes(ctx.root), before, "preview writes nothing");
  const done = applyAction(ctx.home, { id: ctx.id, action, params, base: preview.base });
  assert.deepEqual(done.files, preview.files.map((f) => f.rel));
  for (const f of preview.files) assert.equal(fs.readFileSync(join(ctx.root, f.rel), "utf8"), f.after);
  check?.(preview);
  assert.equal(previewAction(ctx.home, { id: ctx.id, action: action === "topic" ? "note" : action, params: action === "topic" ? { text: "z", dest: `docs/agents/${params.topic}.md` } : params }).noop, action === "topic" ? false : true);
  // A later edit blocks undo.
  const last = join(ctx.root, done.files[0]);
  const after = fs.readFileSync(last);
  fs.appendFileSync(last, "hand edit");
  assert.throws(() => undoAction(ctx.home, done.changeId), { code: "edited" });
  fs.writeFileSync(last, after);
  assert.deepEqual(undoAction(ctx.home, done.changeId), { ok: true });
  assert.deepEqual(bytes(ctx.root), before);
  assert.throws(() => undoAction(ctx.home, done.changeId), { code: "not-found" });
  // A change between preview and apply is a conflict.
  const stale = previewAction(ctx.home, { id: ctx.id, action, params });
  const target = join(ctx.root, stale.files[0].rel);
  const original = fs.existsSync(target) ? fs.readFileSync(target) : null;
  fs.mkdirSync(join(target, ".."), { recursive: true });
  fs.writeFileSync(target, "someone else\n");
  assert.throws(() => applyAction(ctx.home, { id: ctx.id, action, params, base: stale.base }), { code: "conflict" });
  assert.equal(fs.readFileSync(target, "utf8"), "someone else\n");
  if (original) fs.writeFileSync(target, original);
  else fs.rmSync(target);
}

const fields = { what: "An app", stack: "Node", build: "npm run build", test: "npm test", lint: "", keyPaths: ["src"], doNotTouch: ["dist"] };

test("profile: insert after the heading, keep CRLF and BOM, parse back, undo exactly", () => {
  const ctx = setup({ "AGENTS.md": "\uFEFF# App\r\n\r\nIntro text\r\n" });
  roundTrip(ctx, "profile", { fields }, () => {
    const text = fs.readFileSync(join(ctx.root, "AGENTS.md"), "utf8");
    assert.ok(text.startsWith("\uFEFF# App\r\n\r\n<!-- mission:profile:start -->\r\n## Project profile\r\n"));
    assert.ok(text.includes("- **Build:** `npm run build`") && !text.includes("**Lint:**") && !/[^\r]\n/.test(text));
    assert.deepEqual(parseProfile(text), fields);
    const d = projectDetail(ctx.home, ctx.id);
    assert.equal(d.saved, true);
    assert.deepEqual(d.profile, fields);
  });
});

test("profile creates AGENTS.md and undo deletes it", () => {
  const ctx = setup({});
  roundTrip(ctx, "profile", { fields }, () => assert.ok(fs.readFileSync(join(ctx.root, "AGENTS.md"), "utf8").startsWith("# app\n")));
  assert.ok(!fs.existsSync(join(ctx.root, "AGENTS.md")));
  assert.throws(() => previewAction(ctx.home, { id: ctx.id, action: "profile", params: { fields: { what: "x".repeat(5000) } } }), { code: "invalid" });
});

test("pointer moves own content and keeps Mission Control blocks", () => {
  const block = "<!-- mission-control:advice start -->\n## Advice\n- x\n<!-- mission-control:advice end -->";
  const ctx = setup({ "AGENTS.md": "# app\n", "CLAUDE.md": `@AGENTS.md\n\nAlways be brief.\n\n${block}\n` });
  roundTrip(ctx, "pointer", { agent: "claude", move: true }, () => {
    const agents = fs.readFileSync(join(ctx.root, "AGENTS.md"), "utf8");
    assert.match(agents, /## Moved from CLAUDE\.md\n\n<!-- mission:moved:CLAUDE\.md:start -->\nAlways be brief\.\n<!-- mission:moved:CLAUDE\.md:end -->/);
    assert.ok(!agents.includes("Advice"));
    assert.equal(fs.readFileSync(join(ctx.root, "CLAUDE.md"), "utf8"), `@AGENTS.md\n\n${block}\n`);
  });
  roundTrip(ctx, "pointer", { agent: "gemini", move: false }, () => assert.equal(fs.readFileSync(join(ctx.root, "GEMINI.md"), "utf8"), "@AGENTS.md\n"));
});

test("topic creates the file and index, undo removes the folders it made", () => {
  const ctx = setup({ "AGENTS.md": "# app\n" });
  roundTrip(ctx, "topic", { topic: "db-rules", text: "Use migrations." }, () => {
    assert.equal(fs.readFileSync(join(ctx.root, "docs/agents/db-rules.md"), "utf8"), "# Db rules\n\nUse migrations.\n");
    assert.match(fs.readFileSync(join(ctx.root, "AGENTS.md"), "utf8"), /## Shared knowledge\n\nRead the topic file that matches your task\.\n\n<!-- mission:topics:start -->\n- \[db-rules\]\(docs\/agents\/db-rules\.md\)\n<!-- mission:topics:end -->/);
  });
  assert.ok(!fs.existsSync(join(ctx.root, "docs")));
  assert.throws(() => previewAction(ctx.home, { id: ctx.id, action: "topic", params: { topic: "../x" } }), { code: "invalid" });
  tree(ctx.root, { "docs/agents/db.md": "# Db\n" });
  assert.throws(() => previewAction(ctx.home, { id: ctx.id, action: "topic", params: { topic: "db" } }), { code: "exists" });
});

test("link lists an existing topic file in AGENTS.md and nothing else", () => {
  const ctx = setup({ "AGENTS.md": "# app\n" });
  assert.throws(() => previewAction(ctx.home, { id: ctx.id, action: "link", params: { topic: "db" } }), { code: "invalid" });
  tree(ctx.root, { "docs/agents/db.md": "# Db\n" });
  const preview = previewAction(ctx.home, { id: ctx.id, action: "link", params: { topic: "db" } });
  assert.deepEqual(preview.files.map((f) => f.rel), ["AGENTS.md"]);
  assert.match(preview.files[0].after, /- \[db\]\(docs\/agents\/db\.md\)/);
  applyAction(ctx.home, { id: ctx.id, action: "link", params: { topic: "db" }, base: preview.base });
  assert.equal(previewAction(ctx.home, { id: ctx.id, action: "link", params: { topic: "db" } }).noop, true);
});

test("promote needs confirm for personal memory and never edits memory", () => {
  const ctx = setup({ "AGENTS.md": "# app\n" });
  const memory = join(ctx.home, ".claude/projects", ctx.root.replace(/[^A-Za-z0-9]/g, "-"), "memory");
  tree(memory, { "MEMORY.md": "- index\n", "style.md": "---\nname: style\nmetadata:\n  type: feedback\n---\n\nKeep answers short.\n", "db.md": "---\nmetadata:\n  type: project\n---\n\nThe database is Postgres.\n" });
  const list = shared(ctx.home, ctx.id);
  assert.deepEqual(list.promotable.map((p) => [p.text, p.personal]), [["The database is Postgres.", false], ["Keep answers short.", true]]);
  assert.deepEqual(list.pointers, { claude: "missing", gemini: "missing" });
  assert.deepEqual(list.destinations, ["AGENTS.md"]);
  const item = list.promotable[1];
  const params = { itemId: item.id, text: item.text, dest: "AGENTS.md" };
  const preview = previewAction(ctx.home, { id: ctx.id, action: "promote", params });
  assert.throws(() => applyAction(ctx.home, { id: ctx.id, action: "promote", params, base: preview.base }), { code: "confirm-required" });
  const before = bytes(memory);
  roundTrip(ctx, "promote", { ...params, confirm: true }, () => assert.match(fs.readFileSync(join(ctx.root, "AGENTS.md"), "utf8"), /## Notes\n\n<!-- mission:notes:start -->\n- Keep answers short\.\n<!-- mission:notes:end -->/));
  assert.deepEqual(bytes(memory), before);
  roundTrip(ctx, "note", { text: "Key file: `keep.txt`." });
});

test("links are refused and a failing write changes nothing", (t) => {
  const ctx = setup({ "AGENTS.md": "# app\n", docs: "a file, not a folder" });
  const before = bytes(ctx.root);
  const params = { topic: "db" };
  const preview = previewAction(ctx.home, { id: ctx.id, action: "topic", params });
  assert.throws(() => applyAction(ctx.home, { id: ctx.id, action: "topic", params, base: preview.base }), { code: "write-failed", rel: "docs/agents/db.md" });
  assert.deepEqual(bytes(ctx.root), before);
  const outside = tree(join(ctx.home, "outside"), { "x.md": "x" });
  try {
    fs.symlinkSync(join(outside, "x.md"), join(ctx.root, "CLAUDE.md"), "file");
  } catch {
    // Windows without symlink rights: a junction still counts as a link.
    fs.symlinkSync(outside, join(ctx.root, "CLAUDE.md"), "junction");
  }
  assert.throws(() => previewAction(ctx.home, { id: ctx.id, action: "pointer", params: { agent: "claude" } }), { code: "symlink" });
});

test("the history holds ids only and the Changes view can undo", () => {
  const ctx = setup({ "AGENTS.md": "# app\n" });
  const params = { text: "Secret sauce note." };
  const preview = previewAction(ctx.home, { id: ctx.id, action: "note", params });
  const { changeId } = applyAction(ctx.home, { id: ctx.id, action: "note", params, base: preview.base });
  let view = listChanges(ctx.home, { scan: false }).changes.find((c) => c.id === changeId);
  assert.deepEqual([view.kind, view.what, view.projectId, view.canUndo, view.impact.verdict], ["project", "note", ctx.id, true, "none"]);
  fs.appendFileSync(join(ctx.root, "AGENTS.md"), "edit");
  view = listChanges(ctx.home, { scan: false }).changes.find((c) => c.id === changeId);
  assert.equal(view.canUndo, false);
  assert.throws(() => undoChange(ctx.home, { id: changeId }), { code: "conflict" });
  fs.writeFileSync(join(ctx.root, "AGENTS.md"), preview.files[0].after);
  assert.equal(undoChange(ctx.home, { id: changeId }).ok, true);
  assert.equal(fs.readFileSync(join(ctx.root, "AGENTS.md"), "utf8"), "# app\n");
  assert.throws(() => undoChange(ctx.home, { id: changeId }), { code: "undone" });
  const ledger = fs.readFileSync(ledgerPath(ctx.home), "utf8");
  assert.ok(!ledger.includes("Secret") && !ledger.includes("AGENTS") && !ledger.includes("mission-write"));
});

const run = (ctx, action, params) => applyAction(ctx.home, { id: ctx.id, action, params, base: previewAction(ctx.home, { id: ctx.id, action, params }).base });
const read = (ctx, rel) => fs.readFileSync(join(ctx.root, rel), "utf8");

test("a failed second write restores the first byte for byte and records nothing", () => {
  const ctx = setup({ "AGENTS.md": "\uFEFF# app\r\nmixed\nno newline", docs: "a file" });
  const before = bytes(ctx.root);
  assert.throws(() => run(ctx, "topic", { topic: "db" }), { code: "write-failed" });
  assert.deepEqual(bytes(ctx.root), before);
  assert.ok(!fs.existsSync(join(ctx.home, ".config/agent-team/mission-project-changes.json")));
  assert.ok(!fs.existsSync(ledgerPath(ctx.home)));
});

test("undo of a two-file change restores neither while one was edited", () => {
  const ctx = setup({ "AGENTS.md": "# app\n", "CLAUDE.md": "Be brief.\n" });
  const before = bytes(ctx.root);
  const { changeId, files } = run(ctx, "pointer", { agent: "claude", move: true });
  assert.deepEqual(files, ["AGENTS.md", "CLAUDE.md"]);
  const applied = bytes(ctx.root);
  const pointer = read(ctx, "CLAUDE.md");
  fs.writeFileSync(join(ctx.root, "CLAUDE.md"), pointer + "mine\n");
  const edited = bytes(ctx.root);
  assert.throws(() => undoAction(ctx.home, changeId), { code: "edited", rel: "CLAUDE.md" });
  assert.deepEqual(bytes(ctx.root), edited);
  assert.ok(read(ctx, "AGENTS.md").includes("Be brief."));
  fs.writeFileSync(join(ctx.root, "CLAUDE.md"), pointer);
  assert.deepEqual(bytes(ctx.root), applied);
  undoAction(ctx.home, changeId);
  assert.deepEqual(bytes(ctx.root), before);
});

test("orphan or crossed markers are refused", () => {
  for (const text of ["# a\n<!-- mission:notes:start -->\n- x\n", "# a\n<!-- mission:profile:end -->\n", "<!-- mission:notes:start -->\n<!-- mission:notes:start -->\n<!-- mission:notes:end -->\n"]) {
    const ctx = setup({ "AGENTS.md": text });
    for (const [action, params] of [["note", { text: "n" }], ["profile", { fields: { what: "w" } }]]) {
      assert.throws(() => previewAction(ctx.home, { id: ctx.id, action, params }), { code: "broken-block", rel: "AGENTS.md" });
      assert.throws(() => applyAction(ctx.home, { id: ctx.id, action, params, base: {} }), { code: "broken-block" });
    }
    assert.equal(read(ctx, "AGENTS.md"), text);
  }
});

test("line endings, BOM and a missing final newline survive edits and undo", () => {
  const cases = [
    ["# app\n\nlast line without newline", "note", { text: "n" }],
    ["# app\r\n\r\ntext\r\n", "topic", { topic: "db" }],
    ["\uFEFF# app\n", "note", { text: "n" }],
    ["# app\r\none\ntwo\r\nthree\n", "note", { text: "n" }],
    ["# app\r\none\ntwo\r\n<!-- mission:notes:start -->\n- a\r\n<!-- mission:notes:end -->\ntail", "note", { text: "n" }],
    ["# app\none\r\n<!-- mission:profile:start -->\r\nold\n<!-- mission:profile:end -->\ntail\r\n", "profile", { fields: { what: "w" } }],
  ];
  for (const [text, action, params] of cases) {
    const ctx = setup({ "AGENTS.md": text });
    const { changeId } = run(ctx, action, params);
    const after = read(ctx, "AGENTS.md");
    // Every original line outside the replaced profile body is still there with its own ending.
    for (const line of text.split(/(?<=\n)/).filter((l) => l !== "old\n" && l.endsWith("\n"))) if (!line.includes("mission:profile")) assert.ok(after.includes(line), JSON.stringify([line, after]));
    assert.equal(after.startsWith("\uFEFF"), text.startsWith("\uFEFF"));
    if (action === "topic") assert.ok(!/[^\r]\n/.test(after), "CRLF file stays CRLF");
    if (text.includes("- a\r\n")) assert.ok(after.includes("- a\r\n- n\n<!--") || after.includes("- a\r\n- n\r\n<!--"));
    undoAction(ctx.home, changeId);
    assert.equal(read(ctx, "AGENTS.md"), text);
  }
});

test("topic names and text sizes are validated", () => {
  const ctx = setup({ "AGENTS.md": "# app\n" });
  for (const topic of ["Db-Rules", "db rules", "-db", "db-", "", "a".repeat(61)])
    assert.throws(() => previewAction(ctx.home, { id: ctx.id, action: "topic", params: { topic } }), { code: "invalid" }, topic);
  const big = "x".repeat(4097);
  for (const [action, params] of [["note", { text: big }], ["topic", { topic: "db", text: big }]])
    assert.throws(() => previewAction(ctx.home, { id: ctx.id, action, params }), { code: "invalid" });
});

test("applying the same note or profile again does nothing", () => {
  const ctx = setup({ "AGENTS.md": "# app\n" });
  for (const [action, params] of [["note", { text: "n" }], ["profile", { fields: { what: "w" } }]]) {
    assert.ok(run(ctx, action, params).changeId);
    assert.equal(previewAction(ctx.home, { id: ctx.id, action, params }).noop, true);
    assert.deepEqual(run(ctx, action, params), { changeId: null, files: [] });
  }
});

test("the home folder and its parents are refused", () => {
  const ctx = setup({});
  for (const path of ["~", ctx.home, join(ctx.home, "..")]) assert.throws(() => addProject(ctx.home, path), { code: "home" });
});

test("a learned rule from all projects needs confirm", () => {
  const ctx = setup({ "AGENTS.md": "# app\n" });
  tree(ctx.home, { ".config/agent-team/mission-learned.json": JSON.stringify({ aaaaaaaaaaaa: { at: 1, path: "~/.claude/CLAUDE.md", line: "- Keep it short.", target: "claude" } }) });
  const item = shared(ctx.home, ctx.id).promotable[0];
  assert.equal(item.personal, true);
  const params = { itemId: item.id, text: item.text, dest: "AGENTS.md" };
  assert.throws(() => run(ctx, "promote", params), { code: "confirm-required" });
  assert.ok(run(ctx, "promote", { ...params, confirm: true }).changeId);
});

test("lines changes or removes the lines a finding names, keeps line endings, and undoes", () => {
  const ctx = setup({ "AGENTS.md": "# app\r\nSee `src/old.mjs`.\r\nRepeated line here.\r\nEnd\r\n", ".claude/skills/x/SKILL.md": "---\nname: x\n---\nRun `bin/gone.sh`.\n", "CLAUDE.local.md": "mine\n" });
  const before = bytes(ctx.root);
  const params = {
    lines: [
      { rel: "AGENTS.md", line: 2, from: "See `src/old.mjs`.", to: "See `src/new.mjs`." },
      { rel: "AGENTS.md", line: 3, from: "Repeated line here.", to: null },
      { rel: ".claude/skills/x/SKILL.md", line: 4, from: "Run `bin/gone.sh`.", to: "Run `bin/run.sh`." },
    ],
  };
  const preview = previewAction(ctx.home, { id: ctx.id, action: "lines", params });
  assert.deepEqual(bytes(ctx.root), before, "preview writes nothing");
  const done = applyAction(ctx.home, { id: ctx.id, action: "lines", params, base: preview.base });
  assert.equal(fs.readFileSync(join(ctx.root, "AGENTS.md"), "utf8"), "# app\r\nSee `src/new.mjs`.\r\nEnd\r\n");
  assert.equal(fs.readFileSync(join(ctx.root, ".claude/skills/x/SKILL.md"), "utf8"), "---\nname: x\n---\nRun `bin/run.sh`.\n");
  // The file moved on: the old text no longer matches.
  assert.throws(() => previewAction(ctx.home, { id: ctx.id, action: "lines", params }), { code: "conflict" });
  undoAction(ctx.home, done.changeId);
  assert.deepEqual(bytes(ctx.root), before);

  const one = (it) => () => previewAction(ctx.home, { id: ctx.id, action: "lines", params: { lines: [it] } });
  assert.throws(one({ rel: "CLAUDE.local.md", line: 1, from: "mine", to: "x" }), { code: "invalid" });
  assert.throws(one({ rel: "keep.txt", line: 1, from: "", to: "x" }), { code: "invalid" });
  assert.throws(one({ rel: "AGENTS.md", line: 2, from: "See `src/old.mjs`.", to: "a\nb" }), { code: "invalid" });
  assert.throws(one({ rel: "AGENTS.md", line: 2, from: "See `src/old.mjs`.", to: "<!-- mission:notes:end -->" }), { code: "invalid" });
  assert.throws(one({ rel: "AGENTS.md", line: 99, from: "x", to: null }), { code: "conflict" });
});

test("removing a list item removes its wrapped lines and nested items too", () => {
  const ctx = setup({ "AGENTS.md": "## DI\n\n- First `x.cs` item\n  wraps here\n  - nested\n- Second item\n" });
  const params = { lines: [{ rel: "AGENTS.md", line: 3, from: "- First `x.cs` item", to: null }] };
  const preview = previewAction(ctx.home, { id: ctx.id, action: "lines", params });
  assert.equal(preview.files[0].after, "## DI\n\n- Second item\n");
  // A line removed along with an item can't be edited in the same change.
  const both = { lines: [...params.lines, { rel: "AGENTS.md", line: 4, from: "  wraps here", to: "  x" }] };
  assert.throws(() => previewAction(ctx.home, { id: ctx.id, action: "lines", params: both }), { code: "invalid" });
});

test("lines never removes or edits Mission Control markers, even under a list item", () => {
  const ctx = setup({ "AGENTS.md": "- Item\n  <!-- mission:notes:start -->\n  - n\n  <!-- mission:notes:end -->\n", "CLAUDE.md": "@AGENTS.md\n<!-- mission-control:x start -->\nkeep\n<!-- mission-control:x end -->\n" });
  const one = (it) => () => previewAction(ctx.home, { id: ctx.id, action: "lines", params: { lines: [it] } });
  assert.throws(one({ rel: "AGENTS.md", line: 1, from: "- Item", to: null }), { code: "invalid" });
  assert.throws(one({ rel: "CLAUDE.md", line: 2, from: "<!-- mission-control:x start -->", to: null }), { code: "invalid" });
});
