import test from "node:test";
import assert from "node:assert/strict";
import { runMetrics, tierOf, classify, aggregate } from "./rightsize.mjs";

const usage = (output = 2000, input = 1000, cacheRead = 50000) => ({ input, cacheWrite: 0, cacheWrite1h: 0, cacheRead, output, n: 5 });
const edit = (f) => ({ tool: "Edit", input: { file_path: f } });
const read = (f) => ({ tool: "Read", input: { file_path: f } });

test("runMetrics counts edits, distinct files, commands and subagent spawns", () => {
  const m = runMetrics([
    edit("/a.ts"),
    edit("/A.ts"),
    { tool: "Write", input: { file_path: "/b.ts" } },
    { tool: "Bash", input: { command: "npm test && git add ." } },
    { tool: "Agent", input: { subagent_type: "Explore" } },
    { tool: "apply_patch", input: { cmd: "*** Begin Patch\n*** Update File: src/x.rs\n*** Add File: src/y.rs\n*** End Patch" } },
    read("/c.ts"),
  ]);
  assert.deepEqual(m, { toolCalls: 7, edits: 5, files: 4, commands: 2, spawns: 1 });
});

test("tierOf uses the output price", () => {
  assert.equal(tierOf("claude-opus-5-5"), "top");
  assert.equal(tierOf("claude-sonnet-5-6"), "mid");
  assert.equal(tierOf("claude-haiku-5-5"), "small");
  assert.equal(tierOf("gpt-6.3-astra"), "top");
  assert.equal(tierOf("gemini-4-carbon"), null);
});

test("classify: light main session on a top model steps down one tier", () => {
  const c = classify({ kind: "main", model: "claude-opus-5-5", usage: usage(), metrics: runMetrics([edit("/a"), read("/b")]) });
  assert.equal(c.target, "claude-sonnet-5-6");
  assert.equal(c.reason, "1 small edit in 1 file");
  assert.ok(c.saving > 0 && c.next < c.current);
});

test("classify: no suggestion for big work, coordinators, mid-tier main sessions or unknown prices", () => {
  const many = Array.from({ length: 5 }, (_, i) => edit("/f" + i));
  assert.equal(classify({ kind: "main", model: "claude-opus-5-5", usage: usage(), metrics: runMetrics(many) }), null);
  assert.equal(classify({ kind: "main", model: "claude-opus-5-5", usage: usage(), metrics: runMetrics([{ tool: "Agent", input: {} }]) }), null);
  assert.equal(classify({ kind: "main", model: "claude-opus-5-5", usage: usage(30000), metrics: runMetrics([]) }), null);
  assert.equal(classify({ kind: "main", model: "claude-sonnet-5-6", usage: usage(), metrics: runMetrics([read("/a")]) }), null);
  assert.equal(classify({ kind: "main", model: "mystery-model", usage: usage(), metrics: runMetrics([]) }), null);
});

test("classify: read-only subagents step down, including Sonnet to Haiku; editing mid-tier subagents do not", () => {
  const reads = runMetrics(Array.from({ length: 10 }, (_, i) => read("/r" + i)));
  assert.equal(classify({ kind: "subagent", model: "claude-opus-5-6", usage: usage(), metrics: reads }).target, "claude-sonnet-5-6");
  assert.equal(classify({ kind: "subagent", model: "claude-sonnet-5-6", usage: usage(), metrics: reads }).target, "claude-haiku-5-5");
  assert.equal(classify({ kind: "subagent", model: "claude-sonnet-5-6", usage: usage(), metrics: runMetrics([edit("/a")]) }), null);
  assert.equal(classify({ kind: "subagent", model: "claude-haiku-5-5", usage: usage(), metrics: reads }), null);
});

test("aggregate groups by model and subagent type, with totals, examples, instructions and per-session lookup", () => {
  const runs = [
    { kind: "main", key: "s1", title: "Quick fix", source: "Claude Code", model: "claude-opus-5-5", usage: usage(), metrics: runMetrics([edit("/a")]) },
    { kind: "main", key: "s2", title: "Big feature", source: "Claude Code", model: "claude-opus-5-5", usage: usage(50000, 9000, 900000), metrics: runMetrics(Array.from({ length: 9 }, (_, i) => edit("/x" + i))) },
    { kind: "subagent", key: "a1", parentKey: "s2", title: "Big feature", agentType: "Explore", model: "claude-opus-5-5", usage: usage(), metrics: runMetrics([read("/a")]) },
  ];
  const r = aggregate(runs);
  assert.equal(r.totals.runs, 3);
  assert.equal(r.totals.light, 2);
  assert.ok(r.totals.saving > 0 && r.totals.saving < r.totals.lightSpend && r.totals.lightSpend < r.totals.spend);
  assert.equal(r.main.length, 1);
  assert.equal(r.main[0].runs, 2);
  assert.equal(r.main[0].light, 1);
  assert.equal(r.main[0].alias, "sonnet");
  assert.equal(r.main[0].examples[0].key, "s1");
  assert.equal(r.subagents[0].agentType, "Explore");
  assert.equal(r.subagents[0].examples[0].key, "s2", "subagent examples open the parent session");
  assert.match(r.subagents[0].instruction, /Explore subagents for read-only searching, pass model: "sonnet"/);
  assert.deepEqual(Object.keys(r.byKey), ["s1"]);
});
