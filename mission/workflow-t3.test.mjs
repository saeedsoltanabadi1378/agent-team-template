import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { actionsFromT3 } from "./workflow.mjs";

function read(items) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("create table orchestration_v2_projection_turn_items (thread_id, type, status, updated_at, payload_json)");
    const insert = db.prepare("insert into orchestration_v2_projection_turn_items values (?, ?, ?, ?, ?)");
    for (const { thread = "parent", type, status = "completed", updated = 9000, ...data } of items)
      insert.run(thread, type, status, updated, JSON.stringify(data));
    return actionsFromT3(db, "parent");
  } finally {
    db.close();
  }
}

test("T3 uses actual starts, preserves completion times and keeps native worker metadata minimal", () => {
  const actions = read([
    { type: "subagent", title: "/root/team/design", startedAt: "2026-12-22T08:12:00Z",
      completedAt: "2026-12-22T08:12:30Z", model: "model-a", prompt: "private", progress: "private", result: "private" },
    { type: "subagent", status: "running", title: "private task description", input: { message: "private" }, startedAt: "1797926400" },
    { type: "subagent", status: "failed", title: "/root/fix", startedAt: 1000, updated: 2000 },
    { type: "subagent", status: "cancelled", title: "private", startedAt: "invalid", updated: 3000 },
    { type: "subagent", thread: "other", title: "/root/unrelated" },
  ]);
  assert.equal(actions.length, 4);
  assert.deepEqual(actions[0], {
    t: Date.parse("2026-12-22T08:12:00Z"), resultAt: Date.parse("2026-12-22T08:12:30Z"),
    nativeWorker: true, nativeStatus: "completed", tool: "spawn_agent", input: { task_name: "design", model: "model-a" }, ok: true,
  });
  assert.deepEqual(actions.slice(1).map(a => [a.t, a.ok, a.resultAt]), [
    [1797926400000, null, null], [1000, false, 2000], [3000, null, null],
  ]);
  assert.doesNotMatch(JSON.stringify(actions), /private/);
});

test("T3 collapses only explicitly linked dispatches, including overlapping workers", () => {
  const actions = read([
    { type: "dynamic_tool", id: "spawn", toolName: "spawn_agent", input: { task_name: "research" } },
    { type: "dynamic_tool", toolName: "mcp__t3_code_direct__delegate_task", output: { childThreadId: "child" } },
    { type: "dynamic_tool", toolName: "spawn_agent", output: { agent_id: "worker" } },
    { type: "dynamic_tool", toolName: "spawn_agent", input: { task_name: "research" } },
    { type: "subagent", title: "/root/research", parentItemId: "spawn" },
    { type: "subagent", title: "/root/research", childThreadId: "child" },
    { type: "subagent", title: "/root/research", subagentId: "worker" },
  ]);
  assert.equal(actions.length, 4);
  assert.equal(actions.filter(a => a.nativeWorker).length, 3);
});

test("T3 accepts structured and serialized tool inputs and missing or malformed time fields", () => {
  const actions = read([
    { type: "dynamic_tool", toolName: "send_message", input: {target: "a"}, startedAt: 100, completedAt: 200 },
    { type: "dynamic_tool", toolName: "SendMessage", input: '{"recipient":"b"}', startedAt: 200 },
    { type: "dynamic_tool", toolName: "missing", startedAt: 500, completedAt: 200, updated: 300 },
    { type: "command_execution", input: "node --test", startedAt: 600 },
    { type: "file_change", fileName: "workflow.mjs", startedAt: 700 },
    { type: "subagent", updated: "bad timestamp" },
  ]);
  assert.deepEqual(actions.map(a => a.t), [100, 200, 500, 600, 700]);
  assert.deepEqual(actions.slice(0, 3).map(a => a.input), [{target: "a"}, {recipient: "b"}, {}]);
  assert.equal(actions[0].resultAt, 200);
  assert.equal(actions[2].resultAt, null);
  assert.equal(actions[3].cmd, "node --test");
  assert.equal(actions[4].file, "workflow.mjs");
});
