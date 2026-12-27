import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { claudeFileAttention, dispatchAttention, t3Attention, attention, claudeKey, limits } from "./attention.mjs";

// Built from pieces so this file never contains a key-shaped string.
const FAKE_KEY = ["sk", "ant", "api03", "abcdefghijklmnop"].join("-");
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const iso = (minAgo) => new Date(NOW - minAgo * 60000).toISOString();
const use = (id, name, input, minAgo) => ({
  timestamp: iso(minAgo),
  message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
});
const result = (id, minAgo, content = "ok") => ({
  timestamp: iso(minAgo),
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
});

test("Claude: unanswered questions and plans need you; answered ones and T3 duplicates don't", () => {
  const rows = [
    use("toolu_a", "AskUserQuestion", { questions: [{ question: "Use token " + FAKE_KEY + " or OAuth?" }] }, 5),
    use("toolu_b", "AskUserQuestion", { questions: [{ question: "Answered?" }] }, 9),
    result("toolu_b", 8),
    use("toolu_c", "ExitPlanMode", { plan: "x" }, 3),
    use("toolu_d", "AskUserQuestion", { questions: [{ question: "Shown in T3" }] }, 2),
    { message: { content: [{ type: "tool_use", id: "toolu_e", name: "AskUserQuestion", input: {} }] } }, // no timestamp
  ];
  const items = claudeFileAttention(rows, { key: "k1", label: "My session", now: NOW, skip: new Set(["toolu_d"]) });
  assert.deepEqual(items.map((i) => [i.kind, i.severity, i.session]), [
    ["question", "action", "k1"],
    ["approval", "action", "k1"],
  ]);
  assert.match(items[0].detail, /\[redacted\]/);
  assert.doesNotMatch(items[0].detail, /sk-ant/);
  assert.match(items[0].detail, /My session$/);
});

test("Claude: background commands without a result are flagged only after the threshold", () => {
  const rows = [
    use("toolu_1", "Bash", {}, 50),
    result("toolu_1", 50, "Command running in background with ID: aaa111"),
    use("toolu_2", "Bash", {}, 45),
    result("toolu_2", 45, "Command running in background with ID: bbb222"),
    { timestamp: iso(40), message: { role: "user", content: "<task-notification><task-id>bbb222</task-id><status>completed</status>" } },
    use("toolu_3", "Bash", {}, 5),
    result("toolu_3", 5, "Command running in background with ID: ccc333"),
  ];
  const items = claudeFileAttention(rows, { key: "k", label: null, now: NOW });
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "background");
  assert.match(items[0].id, /aaa111$/);
});

test("Advisor log: sign-in and quota stay until that provider succeeds; failed calls are grouped", () => {
  const t = (minAgo) => NOW - minAgo * 60000;
  const p = { claude: "sess-1" };
  const rows = [
    { t: t(300), ms: 1000, role: "qa", provider: "codex", outcome: "auth", parents: p },
    { t: t(200), ms: 1000, role: "qa", provider: "codex", outcome: "success", parents: p }, // codex fixed since
    { t: t(100), ms: 1000, role: "review", provider: "antigravity", outcome: "quota", parents: p },
    { t: t(60), ms: 2000, role: "qa", provider: "claude", outcome: "auth", parents: p },
    { t: t(30), ms: 1000, role: "research", provider: "opencode", outcome: "error", parents: p },
    { t: t(30) + 2000, ms: 1000, role: "research", provider: "antigravity", outcome: "error", parents: p },
    { t: t(20), ms: 1000, role: "design", provider: "claude", outcome: "error", parents: p },
    { t: t(20) + 1500, ms: 1000, role: "design", provider: "codex", outcome: "success", parents: p },
    { t: t(26 * 60), ms: 1000, role: "qa", provider: "claude", outcome: "error", parents: p }, // too old
  ];
  const items = dispatchAttention(rows, { now: NOW, sessionFor: (r) => "S:" + r.parents.claude });
  const kinds = items.map((i) => i.kind + ":" + (i.title.match(/^(\w+)/) || [])[1]);
  assert.deepEqual(kinds.sort(), ["advisor-failed:research", "quota:Antigravity", "sign-in:Claude"].sort());
  for (const [kind, id, provider] of [["quota", "advisor-quota:antigravity:", "antigravity"], ["sign-in", "advisor-auth:claude:", "claude"]]) {
    const item = items.find((i) => i.kind === kind);
    assert.ok(item.id.startsWith(id), item.id);
    assert.equal(item.provider, provider);
  }
  const signIn = items.find((i) => i.kind === "sign-in");
  assert.equal(signIn.severity, "action");
  assert.match(signIn.detail, /claude auth login/);
  assert.equal(signIn.session, "S:sess-1");
  assert.match(items.find((i) => i.kind === "advisor-failed").detail, /OpenCode \(NVIDIA\) \(error\) → Antigravity \(error\)/);
});

function t3db(path) {
  const db = new DatabaseSync(path);
  db.exec(`create table orchestration_v2_projection_threads(thread_id text, title text, deleted_at text);
    create table orchestration_v2_projection_runtime_requests(runtime_request_id text, thread_id text, kind text, status text, created_at text, payload_json text);
    create table orchestration_v2_projection_runs(run_id text, thread_id text, status text, requested_at text, completed_at text, provider text, payload_json text);`);
  const th = db.prepare("insert into orchestration_v2_projection_threads values (?,?,?)");
  th.run("t1", "Fix login", null);
  th.run("t2", "Deleted", "2026-01-01");
  th.run("t3", "Long task", null);
  th.run("t4", "Recovered", null);
  const rq = db.prepare("insert into orchestration_v2_projection_runtime_requests values (?,?,?,?,?,?)");
  rq.run("r1", "t1", "user_input", "pending", iso(3), JSON.stringify({ nativeRequestRef: { nativeId: "toolu_dup" } }));
  rq.run("r2", "t1", "command", "resolved", iso(4), "{}");
  rq.run("r3", "t2", "command", "pending", iso(4), "{}");
  const rn = db.prepare("insert into orchestration_v2_projection_runs values (?,?,?,?,?,?,?)");
  rn.run("u1", "t1", "failed", iso(30), iso(29), "codex", JSON.stringify({ modelSelection: { model: "gpt-x" } }));
  rn.run("u2", "t3", "running", iso(90), null, "claudeAgent", "{}");
  rn.run("u3", "t4", "failed", iso(60), iso(59), "codex", "{}");
  rn.run("u4", "t4", "completed", iso(20), iso(10), "codex", "{}");
  return db;
}

test("T3: pending requests, last-run failures and long runs; resolved, deleted and recovered are ignored", () => {
  const dir = mkdtempSync(join(tmpdir(), "att-t3-"));
  try {
    const db = t3db(join(dir, "s.sqlite"));
    const { items, nativeIds } = t3Attention(db, NOW);
    db.close();
    assert.deepEqual(items.map((i) => [i.kind, i.session]).sort(), [
      ["failed-run", "T3:t1"],
      ["long-run", "T3:t3"],
      ["question", "T3:t1"],
    ]);
    assert.ok(nativeIds.has("toolu_dup"));
    assert.match(items.find((i) => i.kind === "failed-run").title, /Codex · gpt-x/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("attention() combines sources, drops Claude questions T3 already shows, and sorts by severity", () => {
  const home = mkdtempSync(join(tmpdir(), "att-home-"));
  const env = { ...process.env };
  try {
    mkdirSync(join(home, ".t3/userdata"), { recursive: true });
    t3db(join(home, ".t3/userdata/statev2.sqlite")).close();
    const proj = join(home, ".claude/projects/p");
    mkdirSync(proj, { recursive: true });
    const now = Date.now();
    const at = (m) => new Date(now - m * 60000).toISOString();
    const file = join(proj, "11111111-2222-3333-4444-555555555555.jsonl");
    writeFileSync(
      file,
      [
        { timestamp: at(2), message: { content: [{ type: "tool_use", id: "toolu_dup", name: "AskUserQuestion", input: {} }] } },
        { timestamp: at(1), message: { content: [{ type: "tool_use", id: "toolu_own", name: "AskUserQuestion", input: { questions: [{ question: "Q?" }] } }] } },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n") + "\n",
    );
    process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
    process.env.TEAM_DISPATCH_LOG = join(home, "dispatches.jsonl");
    writeFileSync(
      process.env.TEAM_DISPATCH_LOG,
      JSON.stringify({ role: "qa", provider: "codex", model: "m", outcome: "auth", start: at(5), end: at(5), parents: { claude: "11111111-2222-3333-4444-555555555555" } }) + "\n",
    );
    const r = attention(home);
    assert.deepEqual(r.warnings, []);
    const ids = r.items.map((i) => i.id);
    assert.ok(ids.includes("claude-ask:toolu_own"));
    assert.ok(!ids.includes("claude-ask:toolu_dup"));
    const signIn = r.items.find((i) => i.kind === "sign-in");
    assert.equal(signIn.session, claudeKey(file));
    const rank = { action: 0, warn: 1, info: 2 };
    const order = r.items.map((i) => rank[i.severity]);
    assert.deepEqual(order, order.slice().sort((a, b) => a - b));
    assert.equal(r.items[0].severity, "action");
  } finally {
    process.env = env;
    rmSync(home, { recursive: true, force: true });
  }
});
