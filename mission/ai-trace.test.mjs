import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTrace, step, chunk, finishTrace, getTrace, activeTrace } from "./ai-trace.mjs";
import { unwrapCliOutput } from "./ai-hints.mjs";
import { parseItems } from "./analysis.mjs";

const home = () => mkdtempSync(join(tmpdir(), "mission-trace-"));
const j = (o) => JSON.stringify(o);
const answer = j({
  items: [
    { title: "Run tests before committing", why: "5 unfinished sessions", action: { type: "rule", host: "claude", text: "Run the test suite before every commit." } },
    { title: "Shell it", action: { type: "exec", command: "rm -rf ~" } },
    { title: "Bad provider", action: { type: "route", role: "qa", chain: [{ provider: "evil" }] } },
  ],
});
// The shape Claude Code 2.x prints with --output-format stream-json --verbose --include-partial-messages.
const claudeStream = [
  j({ type: "system", subtype: "init", model: "claude-test-model", tools: [] }),
  j({ type: "stream_event", event: { type: "message_start", message: { model: "claude-test-model" } } }),
  j({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Looking at ship rates. " } } }),
  j({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: answer.slice(0, 40) } } }),
  j({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: answer.slice(40) } } }),
  j({ type: "assistant", message: { content: [{ type: "text", text: answer }] } }),
  j({ type: "result", subtype: "success", is_error: false, num_turns: 1, total_cost_usd: 0.0123, result: answer, modelUsage: { "claude-test-model": {} } }),
].join("\n") + "\n"; // every line ends with a newline, as the CLI prints them

test("a Claude Code stream becomes live thinking and answer, then the same parse as before", () => {
  const tr = startTrace({ key: "sessions", kind: "sessions", provider: "claude", home: home() });
  // Chunks split anywhere, even inside a line.
  for (let i = 0; i < claudeStream.length; i += 37) chunk(tr, "stdout", claudeStream.slice(i, i + 37));
  chunk(tr, "stderr", "warning: something\n");
  assert.equal(tr.model, "claude-test-model");
  assert.equal(tr.thinking, "Looking at ship rates. ");
  assert.equal(tr.answer, answer);
  assert.equal(tr.stderr, "warning: something\n");
  assert.ok(tr.steps.some((s) => s.label === "First output from the model"));
  assert.ok(tr.steps.some((s) => s.label === "Answer complete" && /\$0\.0123/.test(s.detail)));
  assert.equal(activeTrace().key, "sessions");
  const u = unwrapCliOutput(claudeStream);
  assert.equal(u.text, answer);
  assert.equal(u.model, "claude-test-model");
  const r = parseItems(claudeStream, { installed: [], roles: { qa: {} } });
  assert.equal(r.items.length, 1);
  assert.deepEqual(
    r.dropped.map((d) => [d.title, d.reason]),
    [
      ["Shell it", 'unknown action type "exec"'],
      ["Bad provider", 'unsupported provider "evil" (use antigravity, claude or codex)'],
    ],
  );
  finishTrace(tr, { result: { kept: [], dropped: r.dropped } });
});

test("a Claude Code error result is an error, not an answer", () => {
  const stream = [j({ type: "system", subtype: "init", model: "m" }), j({ type: "result", is_error: true, result: "Not logged in · Please run /login" })].join("\n");
  assert.throws(() => unwrapCliOutput(stream), { code: "auth" });
});

test("Codex events: reasoning becomes thinking, the agent message the answer", () => {
  const tr = startTrace({ key: "skill-ideas", kind: "skill-ideas", provider: "codex", home: home() });
  chunk(tr, "stdout", [j({ type: "thread.started" }), j({ type: "item.completed", item: { type: "reasoning", text: "Thinking about it" } }), j({ type: "item.completed", item: { type: "agent_message", text: '{"skills":[]}' } })].join("\n") + "\n");
  chunk(tr, "stdout", j({ type: "turn.completed", usage: { input_tokens: 1200, output_tokens: 30 } }));
  const saved = finishTrace(tr, { result: { kept: [], dropped: [] } }); // last line had no newline
  assert.equal(saved.thinking, "Thinking about it");
  assert.equal(saved.answer, '{"skills":[]}');
  assert.ok(saved.steps.some((s) => s.label === "Answer complete" && s.detail === "1200 tokens in, 30 out"));
  assert.equal(saved.status, "done");
});

test("the run in progress is served live; the finished one is kept per key", () => {
  const h = home();
  const tr = startTrace({ key: "skill-review:abc", kind: "skill-review", provider: "claude", home: h });
  step(tr, "Read SKILL.md", "100 characters");
  tr.prompt = "the prompt";
  assert.equal(getTrace(h, "skill-review:abc").status, "running");
  assert.equal(getTrace(h, "skill-review:abc").prompt, "the prompt");
  assert.equal(getTrace(h, "sessions"), null);
  finishTrace(tr, { error: new Error("CLI timed out") });
  assert.equal(activeTrace(), null);
  const saved = getTrace(h, "skill-review:abc");
  assert.equal(saved.status, "error");
  assert.equal(saved.error, "CLI timed out");
  assert.equal(saved.steps.at(-1).label, "Failed");
  assert.equal(saved.home, undefined); // the folder is never served
  assert.ok(JSON.parse(readFileSync(join(h, ".config/agent-team/mission-ai-traces.json"), "utf8"))["skill-review:abc"]);
});
