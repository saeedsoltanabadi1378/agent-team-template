import test from "node:test";
import assert from "node:assert/strict";
import { groupSessions, sessionWindow } from "./session-group.mjs";
import { buildWorkflow } from "./workflow.mjs";
import { execution, actorKey } from "./execution.mjs";

test("group explicit T3 descendants once, retain unrelated and broken links", () => {
  const catalog = [
    { key: "root", t: 1 }, { key: "unrelated", t: 3 },
    { key: "a", parentKey: "root", t: 2 }, { key: "sub", parentKey: "a", t: 4 },
    { key: "orphan", parentKey: "missing", t: 1 },
    { key: "x", parentKey: "y", t: 1 }, { key: "y", parentKey: "x", t: 1 },
  ];
  const { sessions, roots } = groupSessions(catalog);
  assert.deepEqual(sessions.map(s => s.key), ["root", "unrelated", "orphan", "x", "y"]);
  assert.equal(sessions[0].t, 4);
  assert.equal(sessions[0].members.length, 2);
  assert.equal(roots.get("sub"), "root");
});

test("one busy worker cannot push siblings out of the session window", () => {
  const events = ["a", "a", "a", "root", "b"].map(agentId => ({ agentId }));
  const result = sessionWindow(events, [{ id: "root" }, { id: "a" }, { id: "b" }], 4);
  assert.deepEqual(result.map(e => e.agentId), ["a", "a", "root", "b"]);
});

test("nested and repeated dispatches preserve identity, sender, timing and per-worker stages", () => {
  const threads = [{ id: "root", depth: 0 }, { id: "a", name: "Worker", depth: 1 }, { id: "b", name: "Worker", depth: 2 }];
  const dispatch = (t, owner, childId) => ({ t, owner, childId, nativeWorker: true, ok: true, resultAt: t + 10 });
  const wf = buildWorkflow([
    dispatch(1, "root", "a"),
    { owner: "a", t: 2, tool: "Edit", ok: true },
    { owner: "root", t: 3, tool: "shell", cmd: "npm test", ok: false },
    dispatch(4, "a", "b"), dispatch(5, "root", "a"),
    ...Array.from({ length: 70 }, (_, i) => ({ t: 20 + i, owner: "b", tool: "Edit", ok: true })),
  ], { threads });
  const { entries } = execution(wf);
  const requests = entries.filter(e => e.action === "Delegate");
  assert.deepEqual(requests.map(e => [actorKey(e.from), actorKey(e.to), e.stage]), [
    ["root", "a", "communication"], ["a", "b", "implement"], ["root", "a", "verify"],
  ]);
  assert.equal(entries.find(e => e.t === 14).to.id, "a");
  assert.equal(entries.at(-1).from.id, "b");
});

