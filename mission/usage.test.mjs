import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { usageFromRow, cost, priceFor, normalizeModel, summarize, PRICES } from "./usage.mjs";
import { scanFile, t3SessionUsage } from "./usage-data.mjs";
import { usageFindings } from "./insights.mjs";

const claudeRow = (id, usage, extra = {}) => ({
  type: "assistant",
  timestamp: "2026-12-20T10:00:00Z",
  requestId: "req_" + id,
  message: { id: "msg_" + id, model: "claude-opus-5-5", usage },
  ...extra,
});

test("model ids are normalized before pricing", () => {
  assert.equal(normalizeModel("claude-haiku-4-5-20251001"), "claude-haiku-4-5");
  assert.equal(normalizeModel("claude-opus-5-6[1m]"), "claude-opus-5-6");
  assert.equal(normalizeModel("us.anthropic.claude-sonnet-5-6"), "claude-sonnet-5-6");
  assert.equal(priceFor("Claude-Opus-5-5").input, 4);
  assert.equal(priceFor("gemini-4-carbon"), null);
});

test("cost prices each bucket separately, cache writes as input multiples", () => {
  const p = PRICES["claude-opus-5-5"];
  const c = cost({ input: 1e6, cacheWrite: 1e6, cacheWrite1h: 1e6, cacheRead: 1e6, output: 1e6 }, p);
  assert.equal(c, 4 + 5 + 8 + 0.2 + 20);
  assert.equal(cost({ input: 1 }, null), null);
});

test("Claude usage: split cache writes by TTL, skip synthetic and repeated message lines", () => {
  const seen = new Set();
  const u = {
    input_tokens: 2,
    cache_read_input_tokens: 100,
    cache_creation_input_tokens: 50,
    output_tokens: 7,
    cache_creation: { ephemeral_1h_input_tokens: 30, ephemeral_5m_input_tokens: 20 },
  };
  const a = usageFromRow(claudeRow("a", u), {}, seen);
  assert.deepEqual([a.input, a.cacheWrite, a.cacheWrite1h, a.cacheRead, a.output], [2, 20, 30, 100, 7]);
  assert.equal(usageFromRow(claudeRow("a", u), {}, seen), null, "same message id counted once");
  const legacy = usageFromRow(
    claudeRow("b", { input_tokens: 1, cache_creation_input_tokens: 40, output_tokens: 1 }),
    {},
    seen,
  );
  assert.equal(legacy.cacheWrite, 40);
  const synthetic = claudeRow("c", u);
  synthetic.message.model = "<synthetic>";
  assert.equal(usageFromRow(synthetic, {}, seen), null);
  assert.equal(usageFromRow(claudeRow("d", u, { isSidechain: true }), {}, seen).sidechain, true);
});

test("Codex usage: deltas of running totals, model from turn_context, forked history skipped", () => {
  const st = {};
  const tc = (t, total) => ({
    type: "event_msg",
    timestamp: t,
    payload: { type: "token_count", info: { total_token_usage: total } },
  });
  usageFromRow(
    { type: "session_meta", timestamp: "2026-12-20T10:00:00Z", payload: { timestamp: "2026-12-20T10:00:00Z" } },
    st,
  );
  // Replayed parent history carries an earlier timestamp: baseline only.
  assert.equal(
    usageFromRow(
      tc("2026-12-19T09:00:00Z", { input_tokens: 500, cached_input_tokens: 400, output_tokens: 50, total_tokens: 550 }),
      st,
    ),
    null,
  );
  usageFromRow({ type: "turn_context", payload: { model: "gpt-6.3-astra" } }, st);
  const u = usageFromRow(
    tc("2026-12-20T10:01:00Z", {
      input_tokens: 1500,
      cached_input_tokens: 1300,
      output_tokens: 80,
      total_tokens: 1580,
    }),
    st,
  );
  assert.deepEqual([u.model, u.input, u.cacheRead, u.output], ["gpt-6.3-astra", 100, 900, 30]);
  assert.equal(
    usageFromRow(
      tc("2026-12-20T10:02:00Z", {
        input_tokens: 1500,
        cached_input_tokens: 1300,
        output_tokens: 80,
        total_tokens: 1580,
      }),
      st,
    ),
    null,
    "repeated totals",
  );
});

test("summarize groups by normalized model and tracks unpriced tokens", () => {
  const s = summarize([
    { model: "claude-haiku-4-5-20251001", input: 1e6, output: 0 },
    { model: "claude-haiku-4-5", input: 1e6, output: 0 },
    { model: "mystery", input: 10, output: 5 },
  ]);
  assert.equal(s.groups.find((g) => g.key === "claude-haiku-4-5").cost, 2);
  assert.equal(s.total.unpriced, 15);
  assert.equal(s.total.tokens, 2e6 + 15);
});

test("scanFile reads Claude logs incrementally without double counting", () => {
  const dir = fs.mkdtempSync(join(os.tmpdir(), "usage-"));
  const file = join(dir, "s.jsonl");
  const u = { input_tokens: 1, cache_read_input_tokens: 10, output_tokens: 2 };
  fs.writeFileSync(file, JSON.stringify(claudeRow("x1", u)) + "\n" + JSON.stringify(claudeRow("x1", u)) + "\n");
  const total = (f) => [...f.buckets.values()].reduce((s, b) => s + b.output, 0);
  assert.equal(total(scanFile(file, "claude")), 2);
  fs.appendFileSync(file, JSON.stringify(claudeRow("x2", u)) + "\n" + '{"partial');
  assert.equal(total(scanFile(file, "claude")), 4);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("T3 session usage labels agents by thread and keeps unattributed subagent tokens unpriced", () => {
  const turns = [
    {
      threadId: "root",
      provider: "claude",
      t: 1,
      model: "claude-opus-5-6",
      status: "complete",
      input: 0,
      output: 1e6,
      cacheRead: 0,
      cacheWrite: 0,
      otherInput: 100,
      otherOutput: 50,
    },
    {
      threadId: "kid",
      provider: "codex",
      t: 2,
      model: "gpt-6.3-astra",
      status: "partial",
      input: 1e6,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
  ];
  const u = t3SessionUsage(
    turns,
    [
      { id: "root", depth: 0 },
      { id: "kid", depth: 1, name: "Worker" },
    ],
    os.tmpdir(),
  );
  assert.equal(u.partial, 1);
  assert.equal(u.total.cost, 20 + 8);
  assert.equal(u.total.unpriced, 150);
  assert.deepEqual(u.agents.map((a) => a.key).sort(), ["Coordinator", "Coordinator · in-session subagents", "Worker"]);
  const findings = usageFindings(u);
  assert.ok(findings.some((f) => f.id === "cost-concentration"));
  assert.ok(findings.some((f) => f.id === "unpriced"));
});
