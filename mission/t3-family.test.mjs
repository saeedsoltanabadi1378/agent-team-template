import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { t3Parents, t3Family } from "./t3-family.mjs";
import { t3 } from "./sources.mjs";
import { buildWorkflow } from "./workflow.mjs";

test("T3 family includes nested workers, reuses child identities, and keeps unrelated sessions out", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    create table projection_projects(project_id,workspace_root);
    create table orchestration_v2_projection_threads(thread_id,project_id);
    create table orchestration_v2_projection_provider_threads(provider_thread_id,provider);
    create table orchestration_v2_projection_subagents(subagent_id,thread_id,child_thread_id,provider,status,started_at,completed_at,updated_at,payload_json);
    create table orchestration_v2_projection_runs(run_id,thread_id,provider_thread_id,provider,status,requested_at,completed_at,payload_json);
    create table orchestration_v2_projection_turn_items(thread_id,run_id,type,status,updated_at,payload_json);
  `);
  const started = "2026-12-22T08:00:00Z", finished = "2026-12-22T08:01:00Z";
  const run = db.prepare("insert into orchestration_v2_projection_runs values (?,?,?,?,?,?,?,?)");
  for (const [key, thread] of [["r0","root"],["r1","child%3A1"],["r2","child%3A1"],["r3","other"]])
    run.run(key, thread, "same-provider-thread", "claudeAgent", "completed", started, finished, "{}");
  const dispatch = db.prepare("insert into orchestration_v2_projection_subagents values (?,?,?,?,?,?,?,?,?)");
  for (const [key, parent, child] of [
    ["a", "root", "child%3A1"], ["b", "root", "child%3A1"], ["c", "child%3A1", "nested"], ["d", "other", "unrelated"],
  ]) {
    dispatch.run(key, parent, child, "codex", key === "c" ? "failed" : "completed", started, finished, finished,
      JSON.stringify({ title: key === "c" ? "/root/group/tester" : "private task details", model: "model-a", prompt: "private" }));
  }
  const item = db.prepare("insert into orchestration_v2_projection_turn_items values (?,?,?,?,?,?)");
  item.run("root", "r0", "subagent", "completed", finished, JSON.stringify({subagentId:"a",childThreadId:"child%3A1"}));
  item.run("root", "r0", "dynamic_tool", "completed", finished,
    JSON.stringify({ toolName:"delegate_task",output:{childThreadId:"child%3A1"} }));
  item.run("nested", null, "command_execution", "completed", finished, JSON.stringify({input:"node --test"}));
  const parents = t3Parents(db);
  const helpers = {
    provider: p => p === "codex" ? "Codex" : "Claude Code", safe: v => v || null, validId: Boolean,
  };
  assert.equal(t3Family(db, "nested", parents, helpers), null);
  const {threads, actions} = t3Family(db, "root", parents, helpers);
  assert.deepEqual(threads.map(x => [x.id,x.depth,x.attempts]), [["root",0,1],["child%3A1",1,2],["nested",2,1]]);
  assert.equal(threads[2].name, "tester");
  assert.deepEqual(actions.map(a => [a.owner,a.childId]), [
    ["root","child%3A1"], ["root","child%3A1"], ["child%3A1","nested"], ["nested",undefined],
  ]);
  const steps = buildWorkflow(actions, { threads }).stages.flatMap(s => s.steps);
  assert.deepEqual(steps.filter(s => s.communication === "worker").map(s => [s.sender.id, s.actor.id]), [
    ["root","child%3A1"], ["root","child%3A1"], ["child%3A1","nested"],
  ]);
  assert.equal(steps.find(s => s.stage === "verify").actor.id, "nested");
  const events = t3(db, "root", threads);
  assert.ok(events.every(e => e.sessionId === "root" && e.agentName));
  assert.equal(new Set(events.map(e => e.taskId)).size, 4);
  assert.equal(events.filter(e => e.type === "assignment").length, 4);
  assert.equal(events.find(e => e.agentId === "child%3A1").provider, "Claude Code");
  assert.ok(events.some(e => e.type === "terminal" && e.agentId === "nested" && e.parentAgentId === "child%3A1"));
  assert.ok(events.some(e => e.type === "error" && e.agentId === "nested"));
  assert.doesNotMatch(JSON.stringify({ threads, actions, events }), /private|unrelated/);

  // A follow-up is also projected as a new task, a tool call and an input message.
  db.exec(`
    create table orchestration_v2_projection_messages(thread_id,run_id,role,message_id,payload_json,created_at);
    update orchestration_v2_projection_runs set payload_json='{"delegatedTaskId":"b","userMessageId":"follow"}' where run_id='r2';
    update orchestration_v2_projection_subagents set payload_json='{"completionDelivery":{"state":"acknowledged"},"result":"private"}' where subagent_id='b';
  `);
  const message = db.prepare("insert into orchestration_v2_projection_messages values (?,?,'user',?,?,?)");
  message.run("child%3A1","r2","follow",JSON.stringify({senderThreadId:"root",text:"private"}),started);
  item.run("root","r0","dynamic_tool","completed",started,JSON.stringify({
    toolName:"t3_thread_send",input:{message:"private"},output:{threadId:"child%3A1",taskId:"b",runId:"r2"},
  }));
  dispatch.run("s","root","sibling","codex","completed",started,finished,finished,"{}");
  message.run("sibling","s1","peer",JSON.stringify({senderThreadId:"child%3A1",text:"private"}),started);
  item.run("sibling","s1","user_message","completed",started,JSON.stringify({messageId:"peer",senderThreadId:"child%3A1"}));
  message.run("sibling","s1","foreign",JSON.stringify({senderThreadId:"unrelated"}),started);
  const exchanges = t3Family(db, "root", t3Parents(db), helpers).actions.filter(a => a.exchange);
  assert.equal(exchanges.filter(a => a.exchange === "request").length, 3);
  const followups = exchanges.filter(a => a.exchange === "followup");
  assert.equal(followups.length, 1);
  assert.equal(followups[0].delivery, "acknowledged");
  assert.equal(followups[0].hasResult, true);
  assert.equal(followups[0].senderConfirmed, true);
  assert.deepEqual(exchanges.filter(a => a.exchange === "message").map(a => [a.owner,a.childId]), [["child%3A1","sibling"]]);
  assert.doesNotMatch(JSON.stringify(exchanges), /private|unrelated/);
});

test("T3 leaves ordinary sessions separate without the subagent projection", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const parents = t3Parents(db);
  assert.equal(parents.size, 0);
  assert.equal(t3Family(db, "standalone", parents, {}), null);
});
