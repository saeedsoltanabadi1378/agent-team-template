// T3 child threads can have many runs, or (for provider-native workers) none.
// The dispatch relation, not a shared project or provider, defines membership.
import { actionsFromT3 } from "./workflow.mjs";

const ms = (value) => {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(n) ? n : null;
};

export function t3Parents(db) {
  const parents = new Map();
  const hasTable = db.prepare("select 1 from sqlite_master where type='table' and name='orchestration_v2_projection_subagents'").get();
  if (!hasTable) return parents;
  for (const { parent, child } of db.prepare(
    `select distinct thread_id parent, child_thread_id child from orchestration_v2_projection_subagents
      where child_thread_id is not null and child_thread_id != thread_id`,
  ).all()) {
    // Ambiguous ownership should never hide a session or pull in a different family.
    parents.set(child, parents.has(child) && parents.get(child) !== parent ? null : parent);
  }
  for (const child of parents.keys()) {
    const seen = new Set([child]);
    let ancestor = parents.get(child);
    while (ancestor) {
      if (seen.has(ancestor)) {
        parents.delete(child);
        break;
      }
      seen.add(ancestor);
      ancestor = parents.get(ancestor);
    }
  }
  return parents;
}

// Read routing metadata only. A single send may appear as a tool call, a new
// subagent attempt and an incoming message. Match IDs, never text or timing.
function exchanges(db, members, dispatches) {
  const ids = JSON.stringify([...members.keys()]);
  const byTask = new Map(dispatches.map(d => [d.worker, d]));
  const actions = [];
  const messages = new Map();
  const hasMessages = db.prepare("select 1 from sqlite_master where type='table' and name='orchestration_v2_projection_messages'").get();
  const records = db.prepare(`
    select thread_id child, run_id run, payload_json ->> '$.messageId' mid,
           payload_json ->> '$.senderThreadId' sender, coalesce(payload_json ->> '$.startedAt', updated_at) sent
      from orchestration_v2_projection_turn_items
      where thread_id in (select value from json_each(?1)) and type='user_message'
        and payload_json ->> '$.senderThreadId' is not null
    ${hasMessages ? `union all
      select thread_id, run_id, message_id, payload_json ->> '$.senderThreadId', created_at
        from orchestration_v2_projection_messages
        where thread_id in (select value from json_each(?1)) and role='user'
          and payload_json ->> '$.senderThreadId' is not null` : ""}`);
  for (const row of records.all({ 1: ids })) {
    if (!members.has(row.sender) || row.sender === row.child || !row.mid) continue;
    messages.set(row.mid, row);
  }
  const inputByRun = new Map();
  for (const row of db.prepare(`
    select run_id run, payload_json ->> '$.userMessageId' mid, payload_json ->> '$.delegatedTaskId' task
      from orchestration_v2_projection_runs where thread_id in (select value from json_each(?))
  `).all(ids)) {
    const message = messages.get(row.mid);
    if (!message || message.run !== row.run) continue;
    inputByRun.set(row.run, message);
    const attempt = byTask.get(row.task);
    if (attempt && attempt.child === message.child && attempt.parentId === message.sender) {
      attempt.senderConfirmed = true;
      messages.delete(row.mid);
    }
  }
  for (const call of db.prepare(`
    select thread_id sender, status, payload_json ->> '$.toolName' tool,
           payload_json ->> '$.output.taskId' task,
           coalesce(payload_json ->> '$.output.childRunId', payload_json ->> '$.output.runId') run,
           coalesce(payload_json ->> '$.output.childThreadId', payload_json ->> '$.output.threadId',
                    payload_json ->> '$.input.threadId') child,
           coalesce(payload_json ->> '$.startedAt', updated_at) sent
      from orchestration_v2_projection_turn_items
      where thread_id in (select value from json_each(?)) and type='dynamic_tool'
        and (payload_json ->> '$.toolName' glob '*delegate_task' or payload_json ->> '$.toolName' glob '*t3_thread_send')
  `).all(ids)) {
    if (!members.has(call.child) || call.sender === call.child) continue;
    const attempt = byTask.get(call.task);
    const followup = call.tool.endsWith("t3_thread_send");
    const input = inputByRun.get(call.run);
    const matched = input && input.child === call.child && input.sender === call.sender;
    if (attempt && attempt.child === call.child && attempt.parentId === call.sender) {
      if (followup) attempt.exchange = "followup";
      if (matched) {
        attempt.senderConfirmed = true;
        messages.delete(input.mid);
      }
    } else if (followup && !matched) {
      addMessage(call, call.status === "completed" ? true : call.status === "failed" ? false : null, false);
    }
  }
  for (const row of messages.values()) addMessage(row, true, true);
  function addMessage({ sent, child, sender }, ok, senderConfirmed) {
    const t = ms(sent);
    if (t == null) return;
    actions.push({ t, owner: sender, childId: child, tool: "send_message", input: { recipient: members.get(child).name },
      exchange: "message", ok, senderConfirmed });
  }
  return actions;
}

export function t3Family(db, root, parents, { provider, safe, validId }) {
  if (![...parents.values()].includes(root)) return null;
  const children = db.prepare(
    `select subagent_id worker, child_thread_id child, provider, status,
      started_at started, completed_at finished, updated_at,
      payload_json ->> '$.title' title,
      payload_json ->> '$.completionDelivery.state' delivery,
      (payload_json ->> '$.result') is not null hasResult,
      coalesce(payload_json ->> '$.modelSelection.model', payload_json ->> '$.model') model
      from orchestration_v2_projection_subagents where thread_id=? order by started_at, rowid`,
  );
  const latest = db.prepare(
    `select provider, status, requested_at, completed_at,
       payload_json ->> '$.modelSelection.model' model
       from orchestration_v2_projection_runs where thread_id=? order by requested_at desc limit 1`,
  ).get(root);
  if (!latest) return null;
  const threads = [{
    id: root, parentId: null, depth: 0, provider: provider(latest.provider), name: "Coordinator",
    model: safe(latest.model), status: safe(latest.status), attempts: 1,
    startedAt: ms(latest.requested_at), completedAt: ms(latest.completed_at),
  }];
  const byId = new Map([[root, threads[0]]]);
  const outgoing = new Map();
  // Iterating the growing queue expands descendants once, even when a child is resumed.
  for (const parent of threads) {
    const dispatches = [];
    outgoing.set(parent.id, dispatches);
    for (const row of children.all(parent.id)) {
      const id = row.child;
      if (!validId(id) || parents.get(id) !== parent.id || id === root) continue;
      let child = byId.get(id);
      if (!child) {
        const task = safe(/^\/root\/(?:[\w.-]+\/)*([\w.-]{1,60})$/.exec(row.title)?.[1]);
        const host = provider(row.provider);
        child = {
          id, parentId: parent.id, depth: parent.depth + 1, provider: host,
          name: task || host + " worker " + threads.length, attempts: 0, startedAt: ms(row.started) ?? ms(row.updated_at),
        };
        byId.set(id, child);
        threads.push(child);
      }
      child.attempts++;
      child.status = safe(row.status);
      child.completedAt = ms(row.finished);
      child.model = safe(row.model);
      dispatches.push({ ...row, parentId: parent.id, type: "subagent", name: child.name, model: child.model });
    }
  }
  if (threads.length === 1) return null;
  const actions = exchanges(db, byId, [...outgoing.values()].flat());
  for (const [owner, dispatches] of outgoing) {
    for (const action of actionsFromT3(db, owner, dispatches)) {
      if (!action.tool.endsWith("t3_thread_send")) actions.push({ ...action, owner });
    }
  }
  return { threads, actions };
}
