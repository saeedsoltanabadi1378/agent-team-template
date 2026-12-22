import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { normalizeProvider, t3NativeSessions, t3TokenUsage } from "./t3-usage.mjs";

const CLAUDE = "13f9e257-b413-4ee3-b502-cdd986ab39b6";
const CODEX = "01a29db7-739c-72c2-baac-68e634287e4e";
const AGY = "926b1468-4504-4174-ac21-00a4044014c8";

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  // Only the real columns the adapter reads.
  db.exec(`
    create table orchestration_v2_projection_provider_threads(provider_thread_id,thread_id,provider,driver,payload_json);
    create table orchestration_v2_projection_run_attempts(attempt_id,thread_id,provider,provider_thread_id,payload_json);
    create table orchestration_v2_projection_provider_turns(provider_turn_id,thread_id,provider_thread_id,started_at,completed_at,payload_json);
  `);
  const thread = db.prepare("insert into orchestration_v2_projection_provider_threads values (?,?,?,?,?)");
  const ref = (driver, nativeId) => JSON.stringify({ nativeThreadRef: nativeId && { driver, nativeId, strength: "strong" },
    nativeMetadata: { title: "private title" } });
  thread.run("pt-claude", "root", "claudeAgent", "claudeAgent", ref("claudeAgent", CLAUDE.toUpperCase()));
  thread.run(`provider-thread:provider:codex:native-thread:${CODEX}`, "thread:subagent:1", "codex", "codex", ref("codex", null));
  thread.run("pt-agy", "child", "antigravity", "antigravity", ref("antigravity", AGY));
  thread.run("pt-bad", "child", "antigravity", "antigravity", ref("antigravity", "1bdc115d:turn:1"));
  thread.run("pt-other", "unrelated", "codex", "codex", ref("codex", "01a29d9e-d511-7590-9bd2-f1c4790577b2"));
  const attempt = db.prepare("insert into orchestration_v2_projection_run_attempts values (?,?,?,?,?)");
  attempt.run("a1", "root", "claudeAgent", "pt-claude", JSON.stringify({ nativeThreadId: CLAUDE }));
  attempt.run("a2", "root", "opencode", "pt-oc", JSON.stringify({ nativeThreadId: "11111111-2222-3333-4444-555555555555" }));
  const turn = db.prepare("insert into orchestration_v2_projection_provider_turns values (?,?,?,?,?,?)");
  turn.run("turn-1", "root", "pt-claude", "2026-12-22T12:59:31.894Z", "2026-12-22T13:00:10.677Z", JSON.stringify({
    model: "claude-opus-5-5", text: "never read",
    turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", inputTokens: 307534, cachedInputTokens: 271656,
      cacheCreationTokens: 35868, outputTokens: 2635, reasoningTokens: 837, models: ["claude-opus-5-5"],
      otherUsage: { inputTokens: 40, outputTokens: 5 } },
    tokenUsage: { usedTokens: 67165, maxTokens: 1000000 },
  }));
  turn.run("turn-2", "thread:subagent:1", `provider-thread:provider:codex:native-thread:${CODEX}`, "2026-12-22T12:43:13Z", null,
    JSON.stringify({ turnTokenUsage: { usageStatus: "partial", inputTokens: 648696, cachedInputTokens: 644304,
      cacheCreationTokens: 0, outputTokens: 1188, reasoningTokens: 51, models: ["gpt-6.3-astra"] } }));
  turn.run("turn-3", "child", "pt-agy", null, "2026-12-22T12:40:47Z",
    JSON.stringify({ model: "bad model; drop", turnTokenUsage: { usageStatus: "unavailable", inputTokens: 9 } }));
  turn.run("turn-4", "child", "pt-agy", null, "2026-12-22T12:41:00Z", JSON.stringify({ tokenUsage: { usedTokens: 5 } }));
  turn.run("turn-5", "child", "pt-agy", null, "2026-12-22T12:42:00Z",
    JSON.stringify({ model: "x y", turnTokenUsage: { usageStatus: "complete", inputTokens: 100, cachedInputTokens: 150, outputTokens: 7 } }));
  return db;
}

test("normalizes provider names", () => {
  assert.equal(normalizeProvider("claudeAgent"), "claude");
  assert.equal(normalizeProvider("codex"), "codex");
  assert.equal(normalizeProvider("OpenCode"), "opencode");
  assert.equal(normalizeProvider("cursor-agent"), "cursoragent");
  assert.equal(normalizeProvider(null), null);
});

test("resolves native sessions per thread, deduped and UUID-only", (t) => {
  const db = fixture(t);
  const sessions = t3NativeSessions(db, ["root", "thread:subagent:1", "child", "root"]);
  assert.deepEqual(sessions.sort((a, b) => a.sessionId.localeCompare(b.sessionId)), [
    { threadId: "thread:subagent:1", provider: "codex", sessionId: CODEX },
    { threadId: "root", provider: "opencode", sessionId: "11111111-2222-3333-4444-555555555555" },
    { threadId: "root", provider: "claude", sessionId: CLAUDE },
    { threadId: "child", provider: "antigravity", sessionId: AGY },
  ]);
  assert.ok(!JSON.stringify(sessions).includes("private"));
  assert.deepEqual(t3NativeSessions(db, []), []);
  assert.deepEqual(t3NativeSessions(db, "root"), []);
});

test("reads per-turn usage with disjoint buckets and skips unavailable turns", (t) => {
  const db = fixture(t);
  const usage = t3TokenUsage(db, ["root", "thread:subagent:1", "child"]);
  assert.deepEqual(usage, [
    { threadId: "child", provider: "antigravity", t: Date.parse("2026-12-22T12:42:00Z"), model: null,
      status: "complete", input: 0, output: 7, cacheRead: 150, cacheWrite: 0, reasoning: 0, otherInput: 0, otherOutput: 0 },
    { threadId: "thread:subagent:1", provider: "codex", t: Date.parse("2026-12-22T12:43:13Z"), model: "gpt-6.3-astra",
      status: "partial", input: 4392, output: 1188, cacheRead: 644304, cacheWrite: 0, reasoning: 51, otherInput: 0, otherOutput: 0 },
    { threadId: "root", provider: "claude", t: Date.parse("2026-12-22T13:00:10.677Z"), model: "claude-opus-5-5",
      status: "complete", input: 10, output: 2635, cacheRead: 271656, cacheWrite: 35868, reasoning: 837, otherInput: 40, otherOutput: 5 },
  ]);
  assert.ok(!JSON.stringify(usage).includes("never read"));
  assert.deepEqual(t3TokenUsage(db, ["unrelated"]), []);
});

test("tolerates missing tables and columns", (t) => {
  const empty = new DatabaseSync(":memory:");
  t.after(() => empty.close());
  assert.deepEqual(t3NativeSessions(empty, ["root"]), []);
  assert.deepEqual(t3TokenUsage(empty, ["root"]), []);
  empty.exec("create table orchestration_v2_projection_provider_threads(thread_id); create table orchestration_v2_projection_provider_turns(thread_id)");
  assert.deepEqual(t3NativeSessions(empty, ["root"]), []);
  assert.deepEqual(t3TokenUsage(empty, ["root"]), []);
});
