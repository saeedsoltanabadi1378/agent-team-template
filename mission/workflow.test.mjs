import test from "node:test";
import assert from "node:assert/strict";
import { classify, actionsFromRows, advisorActions, buildWorkflow } from "./workflow.mjs";

const st = (a) => classify(a)?.stage ?? null;

test("classify maps skills, subagents, edits, commands and tracker calls onto stages", () => {
  assert.equal(st({ tool: "Skill", input: { skill: "team-planner" } }), "plan");
  assert.equal(st({ tool: "Skill", input: { skill: "acme-reviewer" } }), "review");
  assert.equal(st({ tool: "Skill", input: { skill: "acme-build" } }), "verify");
  assert.equal(st({ tool: "Agent", input: { subagent_type: "Explore", description: "Find callers" } }), "research");
  assert.equal(st({ tool: "Agent", input: { description: "Review the diff for regressions" } }), "review");
  assert.equal(classify({ tool: "Agent", input: { subagent_type: "Plan", model: "opus" } }).actor.model, "opus");
  assert.equal(st({ tool: "Edit", input: { file_path: "/r/src/a.ts" } }), "implement");
  assert.equal(st({ tool: "Write", input: { file_path: "C:\\r\\.agents\\plans\\X-1\\progress.md" } }), "plan");
  assert.equal(classify({ tool: "Write", input: { file_path: "/h/.claude/projects/p/memory/note.md" } }), null);
  assert.equal(st({ tool: "Bash", input: { command: "cd mission && node --test" } }), "verify");
  assert.equal(st({ tool: "Bash", input: { command: "dotnet build src/Host -clp:ErrorsOnly" } }), "verify");
  assert.equal(st({ tool: "Bash", input: { command: "git commit -m x && git push" } }), "deliver");
  assert.equal(st({ tool: "Bash", input: { command: "echo brief | python advisor.py qa" } }), null);
  assert.equal(classify({ tool: "Bash", input: { command: "grep -n foo src" } }).minor, true);
  assert.equal(st({ tool: "Bash", input: { command: "npm install" } }), null);
  assert.equal(st({ tool: "shell", cmd: "gh pr create --fill" }), "deliver");
  assert.equal(st({ tool: "mcp__atlassian__addOrEditJiraIssueComment", input: {} }), "deliver");
});

test("actionsFromRows reads Claude results and Codex exit codes; skips records without timestamps", () => {
  const rows = [
    { timestamp: "2026-12-20T10:00:00Z", message: { content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "npm test" } }] } },
    { timestamp: "2026-12-20T10:00:05Z", message: { content: [{ type: "tool_result", tool_use_id: "a", is_error: true, content: "Exit code 1" }] } },
    { timestamp: "2026-12-20T10:01:00Z", message: { content: [{ type: "tool_use", id: "b", name: "Bash", input: { command: "npm test" } }] } },
    { timestamp: "2026-12-20T10:01:01Z", message: { content: [{ type: "tool_result", tool_use_id: "b", content: "Command running in background with ID: x1" }] } },
    { message: { content: [{ type: "tool_use", id: "c", name: "Bash", input: { command: "npm test" } }] } },
    { timestamp: "2026-12-20T10:02:00Z", type: "response_item", payload: { type: "function_call", name: "shell", call_id: "k", arguments: JSON.stringify({ command: ["bash", "-lc", "cargo test"] }) } },
    { timestamp: "2026-12-20T10:02:09Z", type: "response_item", payload: { type: "function_call_output", call_id: "k", output: "Process exited with code 0" } },
  ];
  const acts = actionsFromRows(rows);
  assert.deepEqual(acts.map((a) => a.ok), [false, null, true]);
  assert.equal(acts[2].cmd, "bash -lc cargo test");
});

test("buildWorkflow: statuses, actors, flow order, failures and early tracker updates", () => {
  const T = (m) => Date.UTC(2026, 11, 20, 10, m);
  const actions = [
    { t: T(0), tool: "mcp__atlassian__transitionJiraIssue", input: {}, ok: true }, // picking up → plan
    { t: T(1), tool: "Skill", input: { skill: "team-planner" }, ok: true },
    { t: T(2), tool: "Read", input: {}, ok: true },
    { t: T(3), tool: "Edit", input: { file_path: "/r/a.ts" }, ok: true },
    { t: T(4), tool: "Bash", input: { command: "npm test" }, ok: false },
    { t: T(5), tool: "Edit", input: { file_path: "/r/a.ts" }, ok: true },
    { t: T(6), tool: "Bash", input: { command: "npm test" }, ok: true },
    { t: T(7), tool: "mcp__atlassian__addOrEditJiraIssueComment", input: {}, ok: true }, // after implement → deliver
    ...advisorActions([
      { type: "completion", provider: "Codex", model: "m1", timestamp: T(6) + 30000, interval: { from: T(6) + 10000 }, payload: { tool: "advisor.py", role: "review", outcome: "success" } },
      { type: "error", provider: "OpenCode", model: null, timestamp: T(2), payload: { tool: "advisor.py", role: "qa", outcome: "error" } },
      { type: "assignment", provider: "Codex", timestamp: T(6), payload: { tool: "advisor.py", role: "review" } }, // ignored
    ]),
  ];
  const w = buildWorkflow(actions, { coordinator: "Claude Code", model: "opus" });
  const s = Object.fromEntries(w.stages.map((x) => [x.id, x]));
  assert.equal(s.plan.count, 2);
  assert.equal(s.research.status, "light");
  assert.equal(s.implement.count, 2);
  assert.equal(s.verify.status, "done"); // last test run passed
  assert.equal(s.verify.failures, 1);
  assert.equal(s.qa.status, "failed");
  assert.equal(s.review.actors[0].kind, "advisor");
  assert.equal(s.deliver.count, 1);
  assert.equal(s.design.status, "skipped");
  assert.equal(s.plan.actors[0].name, "Claude Code");
  assert.deepEqual(
    w.flow.map((f) => f.stage),
    ["plan", "qa", "implement", "verify", "implement", "verify", "review", "deliver"],
  );
  assert.equal(w.flow[3].ok, false);
  assert.equal(w.total, 9);
  const e = Object.fromEntries(w.edges.map((x) => [x.from + ">" + x.to, x]));
  assert.equal(e["implement>verify"].n, 2);
  assert.equal(e["verify>implement"].back, true);
  assert.equal(e["qa>implement"].back, true);
  assert.equal(e["plan>qa"].back, false);
  assert.equal(w.start, "plan");
  assert.equal(w.end, "deliver");
});
