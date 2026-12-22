import test from "node:test";
import assert from "node:assert/strict";
import { actionsFromRows, advisorActions, buildWorkflow } from "./workflow.mjs";
import { agentExchanges, execution, sampleWorkflow } from "./execution.mjs";

test("overlapping worker requests, follow-ups and returns remain visible in both directions", () => {
  const threads = [{ id: "lead", depth: 0 }, ...["a", "b"].map((id) => ({ id, depth: 1, name: "Worker" }))];
  const request = (t, childId, resultAt) => ({
    t,
    owner: "lead",
    childId,
    nativeWorker: true,
    resultAt,
    ok: true,
    hasResult: true,
  });
  const actions = [
    request(1, "a", 12),
    request(2, "b", 5),
    { ...request(6, "b", 9), exchange: "followup", delivery: "acknowledged", ok: false },
    {
      t: 7,
      owner: "a",
      childId: "b",
      tool: "send_message",
      input: { recipient: "Worker", content: "private" },
      ok: true,
    },
    ...Array.from({ length: 70 }, (_, i) => ({
      t: i + 20,
      tool: "SendMessage",
      input: { recipient: "Worker" },
      childId: "a",
      ok: true,
    })),
  ];
  const { agents, exchanges } = agentExchanges(execution(buildWorkflow(actions, { threads })).entries);
  assert.equal(agents.length, 3);
  assert.equal(exchanges.length, 77);
  assert.deepEqual(
    exchanges.slice(0, 7).map((e) => [e.action, e.from.id, e.to.id]),
    [
      ["Delegate", "lead", "a"],
      ["Delegate", "lead", "b"],
      ["Result", "b", "lead"],
      ["Follow-up", "lead", "b"],
      ["Message", "a", "b"],
      ["Error", "b", "lead"],
      ["Result", "a", "lead"],
    ],
  );
  assert.equal(exchanges.filter((e) => e.peer).length, 1);
  assert.equal(exchanges[5].acknowledged, true);
  assert.equal(exchanges[5].elapsed, 3);
  assert.doesNotMatch(JSON.stringify(exchanges), /private/);
});

test("worker completions alone do not imply peer messages or delivery", () => {
  const workflow = buildWorkflow([
    { t: 1, nativeWorker: true, input: { task_name: "A" }, ok: true, hasResult: false, resultAt: 2 },
    { t: 3, nativeWorker: true, input: { task_name: "B" }, ok: true, hasResult: true, resultAt: 4 },
  ]);
  const { exchanges } = agentExchanges(execution(workflow).entries);
  assert.deepEqual(
    exchanges.map((e) => e.action),
    ["Delegate", "Delegate", "Result"],
  );
  assert.ok(exchanges.every((e) => !e.peer && !e.acknowledged));
});

test("an advisor retry starts at the coordinator and retains both results in time order", () => {
  const { nodes, entries } = execution(sampleWorkflow());
  const retry = nodes.find((n) => n.action === "Retry");
  assert.equal(retry.from.kind, "coordinator");
  assert.equal(retry.to.name, "Antigravity");
  const exchanges = entries.filter((e) => e.stage === "implement" && e.to);
  assert.deepEqual(
    exchanges.map((e) => [e.action, e.from.name, e.to.name]),
    [
      ["Request", "Claude Code", "OpenCode"],
      ["Error", "OpenCode", "Claude Code"],
      ["Retry", "Claude Code", "Antigravity"],
      ["Result", "Antigravity", "Claude Code"],
    ],
  );
  assert.equal(exchanges[1].status, "Quota reached");
  assert.equal(exchanges[3].t - exchanges[2].t, 19000);
  assert.equal(nodes.find((n) => n.count === 3).last.label, "Edited workflow.mjs");
});

test("an unfinished advisor appears once, then an overlapping result sorts after intervening work", () => {
  const assignment = {
    agentId: "a",
    type: "assignment",
    provider: "A",
    timestamp: 1,
    interval: { from: 1, to: null },
    payload: { tool: "advisor.py", role: "review" },
  };
  const ended = { ...assignment, type: "completion", interval: { from: 1, to: 9 }, timestamp: 9 };
  const pending = execution(buildWorkflow(advisorActions([assignment])));
  assert.equal(pending.entries.length, 1);
  assert.equal(pending.entries[0].status, "No result recorded");
  const wf = buildWorkflow([...advisorActions([assignment, ended]), { t: 5, tool: "Edit", ok: true }]);
  assert.equal(wf.total, 2);
  assert.deepEqual(
    execution(wf).entries.map((e) => e.t),
    [1, 5, 9],
  );
});

test("a worker dispatch and direct message preserve endpoints without exposing prompts or inventing replies", () => {
  const row = (i, payload) => ({ timestamp: new Date(1000 * i).toISOString(), payload });
  const actions = actionsFromRows([
    row(1, {
      type: "function_call",
      name: "spawn_agent",
      arguments: JSON.stringify({ task_name: "scout", message: "secret task" }),
      call_id: "a",
    }),
    row(2, { type: "function_call_output", call_id: "a", output: "secret response" }),
    row(3, {
      type: "function_call",
      name: "send_message",
      arguments: JSON.stringify({ target: "scout", message: "secret message" }),
    }),
  ]);
  const wf = buildWorkflow(actions);
  assert.doesNotMatch(JSON.stringify(wf), /secret/);
  const { entries } = execution(wf);
  assert.equal(entries[0].to, entries[1].to);
  assert.deepEqual(
    entries.map((e) => [e.action, e.to.name, e.status]),
    [
      ["Delegate", "scout", "Dispatch accepted"],
      ["Message", "scout", "No result recorded"],
    ],
  );
});

test("a shell exit for an inferred advisor is not a confirmed reply", () => {
  const actions = advisorActions([
    {
      agentId: "inferred",
      provider: "OpenCode",
      inferred: true,
      type: "completion",
      timestamp: 9,
      interval: { from: 3 },
      payload: { tool: "advisor.py", role: "frontend" },
    },
  ]);
  const { entries } = execution(buildWorkflow(actions));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, "No result recorded");
});

test("a transfer with unknown origin and a standalone direct message survive without local stages", () => {
  const wf = buildWorkflow([
    { t: 1, handoff: { to: "Codex" }, ok: null },
    { t: 2, tool: "SendMessage", input: { recipient: "reviewer", content: "secret" }, ok: true },
  ]);
  const { entries } = execution(wf);
  assert.equal(entries[0].from.name, "Unknown sender");
  assert.equal(entries[0].to.name, "Codex");
  assert.equal(entries[1].to.name, "reviewer");
  assert.equal(wf.total, 2);
  assert.doesNotMatch(JSON.stringify(wf), /secret/);
});

test("native workers expose lifecycle results without treating a pending worker as finished", () => {
  const worker = { t: 2, nativeWorker: true, input: { task_name: "scout" }, nativeStatus: "running", ok: null };
  const work = [{ t: 1, tool: "Edit" }];
  const pending = execution(buildWorkflow([...work, worker]));
  assert.equal(pending.entries.at(-1).status, "Running");
  assert.equal(pending.nodes.at(-1).step.stage, "implement");
  const completed = execution(
    buildWorkflow([...work, { ...worker, ok: true, resultAt: 8, nativeStatus: "completed" }]),
  );
  assert.equal(completed.entries.at(-1).t, 8);
  assert.equal(completed.entries.at(-1).from.name, "scout");
  assert.equal(completed.entries.at(-1).to.kind, "coordinator");
});

test("group only adjacent local steps with matching stage, actor and result", () => {
  const actions = [true, true, false, true].map((ok) => ({ t: 1, tool: "Edit", ok }));
  const { nodes, entries } = execution(buildWorkflow([...actions, { ...actions[0], sidechain: true }]));
  assert.deepEqual(
    nodes.map((n) => n.count),
    [2, 1, 1, 1],
  );
  assert.equal(new Set(entries.map((e) => e.id)).size, 4);
  assert.ok(entries.every((e) => !e.to));
});
