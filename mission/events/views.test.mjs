import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { toStep, createView, addSteps, viewFrom, viewAt, lanes, graph, summary, agentState, agentList, IDLE_MS } from "./views.mjs";
import { sessionToEvents } from "./observe.mjs";
import { claudeSubagentEvents } from "./claude-subagents.mjs";

const T0 = Date.parse("2026-12-30T10:00:00.000Z");
let seq = 0;
const ev = (type, at, agent, data = {}) => ({
  id: "evt_" + String(++seq).padStart(4, "0"),
  seq,
  ts: new Date(T0 + at).toISOString(),
  type,
  agent,
  data,
});
const C = { type: "coordinator", instance: "obs-main" };
const R = { type: "team-reviewer", instance: "obs-agent-r1" };

function sample() {
  seq = 0;
  return [
    ev("session.started", 0, null, { title: "t" }),
    ev("message", 1000, C, { role: "user" }),
    ev("tool.call", 2000, C, { tool: "Read", argsSummary: "read src/a.ts" }),
    ev("agent.spawned", 3000, R, { parentInstance: "obs-main", label: "Review diff" }),
    ev("tool.call", 4000, R, { tool: "Grep" }),
    ev("file.changed", 5000, C, { path: "C:/x/src/a.ts" }),
    ev("error", 6000, R, { code: "engine.error" }),
    ev("agent.ended", 200000, R, { outcome: "finished" }),
    ev("turn.completed", 210000, C, { tokens: 120 }),
  ];
}

test("toStep maps envelopes to compact steps with labels and kinds", () => {
  const [, , read, spawn, , edit] = sample().map(toStep);
  assert.equal(read.label, "Read · read src/a.ts");
  assert.equal(read.kind, "tool");
  assert.equal(spawn.label, "Started Review diff");
  assert.equal(spawn.parent, "obs-main");
  assert.equal(edit.label, "Edited a.ts");
  assert.equal(edit.kind, "edit");
  assert.equal(toStep({ ts: "nope", type: "x" }), null);
  assert.equal(toStep(null), null);
});

test("fold: agents, parents, counts, order and states", () => {
  const v = viewFrom(sample().map(toStep));
  const list = agentList(v);
  assert.deepEqual(list.map((a) => a.inst), ["obs-main", "obs-agent-r1"]);
  const r = v.agents["obs-agent-r1"];
  assert.equal(r.parent, "obs-main");
  assert.equal(r.label, "Review diff");
  assert.equal(r.tools, 1);
  assert.equal(r.errors, 1);
  assert.equal(v.agents["obs-main"].edits, 1);
  assert.equal(v.agents["obs-main"].tokens, 120);
  assert.equal(agentState(r, T0 + 300000), "done");
  assert.equal(agentState(v.agents["obs-main"], T0 + 210000 + IDLE_MS), "working");
  assert.equal(agentState(v.agents["obs-main"], T0 + 210001 + IDLE_MS), "idle");
});

test("fold is order-independent and drops duplicate ids", () => {
  const steps = sample().map(toStep);
  const a = viewFrom(steps);
  const b = createView();
  addSteps(b, [...steps].reverse());
  assert.equal(addSteps(b, steps), 0, "re-adding the same steps adds nothing");
  assert.deepEqual(b.steps.map((s) => s.id), a.steps.map((s) => s.id));
  assert.deepEqual(summary(b, { now: T0 }), summary(a, { now: T0 }));
});

test("live tail and replay give the same view as a full fold", () => {
  const steps = sample().map(toStep);
  const live = createView();
  for (const st of steps) addSteps(live, [st]);
  assert.deepEqual(summary(live, { now: T0 }), summary(viewFrom(steps), { now: T0 }));
  const at = viewAt(steps, T0 + 4000);
  assert.equal(at.steps.length, 5);
  assert.equal(agentState(at.agents["obs-agent-r1"], T0 + 4000), "working", "not yet ended at that time");
});

test("an event after agent.ended makes the agent active again", () => {
  const steps = sample().map(toStep);
  const v = viewFrom(steps);
  addSteps(v, [toStep({ id: "evt_late", seq: 99, ts: new Date(T0 + 220000).toISOString(), type: "tool.call", agent: R, data: { tool: "Read" } })]);
  assert.equal(agentState(v.agents["obs-agent-r1"], T0 + 221000), "working");
});

test("lanes split on quiet gaps; graph links spawn edges (and falls back to the coordinator)", () => {
  const steps = sample().map(toStep);
  const ls = lanes(viewFrom(steps), { now: T0 });
  const main = ls.find((l) => l.inst === "obs-main");
  assert.equal(main.name, "Coordinator");
  assert.equal(main.spans.length, 2, "1s..5s, then 210s after a long gap");
  const g = graph(viewFrom(steps), { now: T0 });
  assert.deepEqual(g.edges.map((e) => [e.kind, e.from, e.to]), [["spawn", "obs-main", "obs-agent-r1"]]);
  // A subagent with no spawn event still hangs off the coordinator.
  const orphan = viewFrom([...steps, toStep(ev("tool.call", 7000, { type: "subagent", instance: "obs-x" }, { tool: "Bash" }))]);
  assert.ok(graph(orphan).edges.some((e) => e.from === "obs-main" && e.to === "obs-x"));
});

test("sessionToEvents: one agent.spawned per new subagent, parent and label kept, parent refs unchanged", () => {
  const entry = { key: "K1", name: "Claude Code", title: "x", t: T0 };
  const main = [
    { type: "assignment", agentId: "main", sessionId: "main", timestamp: T0 },
    { type: "tool", agentId: "main", sessionId: "main", timestamp: T0 + 1000, payload: { tool: "Agent" } },
  ];
  const sub = [
    { type: "tool", agentId: "agent-r1", sessionId: "main", agentType: "team-reviewer", agentName: "Review diff", parentAgentId: "main", subLog: "agent-r1", timestamp: T0 + 1000, payload: { tool: "Grep" } },
    { type: "tool", agentId: "agent-r1", sessionId: "main", agentType: "team-reviewer", parentAgentId: "main", subLog: "agent-r1", timestamp: T0 + 2000, payload: { tool: "Read" } },
    { type: "agent_end", agentId: "agent-r1", agentType: "team-reviewer", parentAgentId: "main", subLog: "agent-r1", timestamp: T0 + 2000 },
  ];
  const before = sessionToEvents(entry, main);
  const after = sessionToEvents(entry, [...main, ...sub]);
  const refs = (list) => list.filter((e) => e.agent?.instance === "obs-main" || !e.agent).map((e) => e.source.ref);
  assert.deepEqual(refs(after), refs(before), "adding a subagent transcript never shifts the parent's dedupe refs");
  const spawns = after.filter((e) => e.type === "agent.spawned");
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].agent.instance, "obs-agent-r1");
  assert.equal(spawns[0].agent.type, "team-reviewer");
  assert.equal(spawns[0].data.parentInstance, "obs-main");
  assert.equal(spawns[0].data.label, "Review diff");
  assert.equal(after.filter((e) => e.type === "agent.ended").length, 1);
  const subRefs = after.filter((e) => e.agent?.instance === "obs-agent-r1").map((e) => e.source.ref);
  assert.equal(new Set(subRefs).size, subRefs.length, "subagent refs are unique");
  assert.deepEqual(sessionToEvents(entry, [...main, ...sub]).map((e) => e.source.ref), after.map((e) => e.source.ref), "stable across re-reads");
});

test("sessionToEvents: no synthetic spawn when a delegation already names the subagent", () => {
  const entry = { key: "K2", name: "T3", title: "x", t: T0 };
  const list = [
    { type: "assignment", agentId: "main", sessionId: "main", timestamp: T0 },
    { type: "delegation", agentId: "main", sessionId: "main", recipient: "adv1", timestamp: T0 + 10 },
    { type: "tool", agentId: "adv1", sessionId: "main", timestamp: T0 + 20, payload: { tool: "Read" } },
  ];
  const out = sessionToEvents(entry, list);
  assert.equal(out.filter((e) => e.type === "agent.spawned").length, 1, "only the delegation's own event");
});

test("claudeSubagentEvents reads transcripts with meta, tags them and marks finished ones", () => {
  const root = fs.mkdtempSync(join(os.tmpdir(), "mc-sub-"));
  try {
    const log = join(root, "sess1.jsonl");
    fs.writeFileSync(log, "");
    const dir = join(root, "sess1", "subagents");
    fs.mkdirSync(dir, { recursive: true });
    const line = (o) => JSON.stringify(o) + "\n";
    fs.writeFileSync(
      join(dir, "agent-abc123.jsonl"),
      line({ type: "user", isSidechain: true, agentId: "abc123", sessionId: "sess1", timestamp: "2026-12-30T10:00:01.000Z", message: { role: "user", content: "Review it" } }) +
        line({ type: "assistant", isSidechain: true, agentId: "abc123", sessionId: "sess1", timestamp: "2026-12-30T10:00:02.000Z", message: { role: "assistant", model: "claude-x", content: [{ type: "tool_use", id: "t1", name: "Grep", input: { pattern: "x" } }] } }) +
        "not json\n",
    );
    fs.writeFileSync(join(dir, "agent-abc123.meta.json"), JSON.stringify({ agentType: "team-reviewer", description: "Review it", finished: true }));
    fs.writeFileSync(join(dir, "notes.txt"), "ignored");
    const out = claudeSubagentEvents(log, "sess1");
    assert.ok(out.length >= 2, "user prompt and tool call (plus the end marker)");
    assert.ok(out.every((e) => e.agentId === "agent-abc123" && e.agentType === "team-reviewer" && e.parentAgentId === "sess1" && e.subLog === "agent-abc123"));
    assert.equal(out.filter((e) => e.type === "agent_end").length, 1);
    assert.equal(out.find((e) => e.agentName)?.agentName, "Review it");
    assert.deepEqual(claudeSubagentEvents(join(root, "missing.jsonl")), []);
    assert.deepEqual(claudeSubagentEvents(null), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("review B1: a subagent working in another folder never moves the parent session's project", () => {
  const entry = { key: "K3", name: "Claude Code", title: "x", t: T0 };
  const main = [{ type: "assignment", agentId: "main", sessionId: "main", project: "agent-team-template", timestamp: T0 + 5000 }];
  const sub = [{ type: "tool", agentId: "agent-w", sessionId: "main", project: "agent-wt1", parentAgentId: "main", subLog: "agent-w", timestamp: T0, payload: { tool: "Edit" } }];
  const alone = sessionToEvents(entry, main);
  const both = sessionToEvents(entry, [...main, ...sub]);
  assert.equal(both[0].data.projectName, "agent-team-template");
  assert.ok(both.every((e) => e.project === alone[0].project), "every event keeps the parent's project");
});

test("review I3: the coordinator id comes from the parent's events even when a subagent sorts first", () => {
  const entry = { key: "K4", name: "Claude Code", ref: "main", title: "x", t: T0 };
  const list = [
    { type: "tool", agentId: "agent-x", sessionId: "agent-x", subLog: "agent-x", parentAgentId: "main", timestamp: T0, payload: { tool: "Read" } },
    { type: "assignment", agentId: "main", sessionId: "main", timestamp: T0 + 10 },
  ];
  const out = sessionToEvents(entry, list);
  assert.equal(out.find((e) => e.type === "message").agent.type, "coordinator");
  assert.equal(out.find((e) => e.agent?.instance === "obs-agent-x" && e.type === "tool.call").agent.type, "subagent");
  assert.equal(out.filter((e) => e.type === "agent.spawned").length, 1);
});

test("review I2: a nested subagent hangs off its parent subagent, not the coordinator", () => {
  const root = fs.mkdtempSync(join(os.tmpdir(), "mc-sub-"));
  try {
    const log = join(root, "s.jsonl");
    fs.writeFileSync(log, "");
    const dir = join(root, "s", "subagents");
    fs.mkdirSync(dir, { recursive: true });
    const row = JSON.stringify({ type: "user", isSidechain: true, sessionId: "s", timestamp: "2026-12-30T10:00:01.000Z", message: { role: "user", content: "go" } }) + "\n";
    fs.writeFileSync(join(dir, "agent-p1.jsonl"), row);
    fs.writeFileSync(join(dir, "agent-p1.meta.json"), JSON.stringify({ agentType: "general-purpose", spawnDepth: 1 }));
    fs.writeFileSync(join(dir, "agent-c1.jsonl"), row);
    fs.writeFileSync(join(dir, "agent-c1.meta.json"), JSON.stringify({ agentType: "Explore", spawnDepth: 2, parentAgentId: "p1", description: "token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 here" }));
    const out = claudeSubagentEvents(log, "s");
    assert.equal(out.find((e) => e.agentId === "agent-p1").parentAgentId, "s");
    const child = out.find((e) => e.agentId === "agent-c1");
    assert.equal(child.parentAgentId, "agent-p1");
    assert.ok(!/sk-ant-api03/.test(child.agentName || ""), "labels pass the secret filter");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("review I1: Claude Code subagent transcripts are not listed as sessions of their own", async () => {
  const { snapshot } = await import("../sources.mjs");
  const home = fs.mkdtempSync(join(os.tmpdir(), "mc-home-"));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  try {
    const proj = join(home, ".claude", "projects", "C--x-repo");
    fs.mkdirSync(join(proj, "11111111-2222-3333-4444-555555555555", "subagents"), { recursive: true });
    const line = JSON.stringify({ type: "user", sessionId: "11111111-2222-3333-4444-555555555555", cwd: "/x/repo", timestamp: "2026-12-30T10:00:00.000Z", message: { role: "user", content: "hi" } }) + "\n";
    fs.writeFileSync(join(proj, "11111111-2222-3333-4444-555555555555.jsonl"), line);
    fs.writeFileSync(join(proj, "11111111-2222-3333-4444-555555555555", "subagents", "agent-abc.jsonl"), line);
    delete process.env.CLAUDE_CONFIG_DIR;
    const claude = snapshot(home).catalog.filter((c) => c.name === "Claude Code");
    assert.equal(claude.length, 1, "only the parent session");
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("review I4: lanes never reach past an event; a finished turn reaches back by its duration", () => {
  seq = 0;
  const steps = [ev("message", 0, C, { role: "user" }), ev("turn.completed", 600000, C, { durationMs: 600000 })].map(toStep);
  const [main] = lanes(viewFrom(steps), { now: T0 });
  assert.equal(main.spans.length, 1);
  assert.equal(main.spans[0].start, T0);
  assert.equal(main.spans[0].end, T0 + 600000);
});

test("review I5: a big late batch is ordered once and stays fast", () => {
  const mk = (i, at) => ({ id: "e" + i, seq: i, ts: T0 + at, type: "tool.call", inst: "obs-main", atype: "coordinator", kind: "tool", label: "t" });
  const v = createView();
  addSteps(v, Array.from({ length: 50000 }, (_, i) => mk(i, 100000 + i)));
  const late = Array.from({ length: 5000 }, (_, i) => mk(60000 + i, i));
  const t = performance.now();
  assert.equal(addSteps(v, late), 5000);
  assert.ok(performance.now() - t < 300, "bulk add stays well under the old ~600 ms");
  for (let i = 1; i < v.steps.length; i++) assert.ok(v.steps[i - 1].ts <= v.steps[i].ts);
});

test("review N8: in Replay a spawn before the parent's first step keeps its edge", () => {
  seq = 0;
  const steps = [ev("agent.spawned", 1000, R, { parentInstance: "obs-main", label: "Review" }), ev("tool.call", 2000, R, { tool: "Grep" }), ev("message", 5000, C, { role: "user" })].map(toStep);
  const g = graph(viewAt(steps, T0 + 2000), { now: T0 + 2000 });
  assert.ok(g.nodes.some((n) => n.id === "obs-main" && n.placeholder));
  assert.ok(g.edges.some((e) => e.kind === "spawn" && e.from === "obs-main" && e.to === "obs-agent-r1"));
});

test("review R2: a very large subagent transcript is read from its tail, not skipped", () => {
  const root = fs.mkdtempSync(join(os.tmpdir(), "mc-sub-"));
  try {
    const log = join(root, "s.jsonl");
    fs.writeFileSync(log, "");
    const dir = join(root, "s", "subagents");
    fs.mkdirSync(dir, { recursive: true });
    const filler = JSON.stringify({ type: "progress", pad: "x".repeat(1000) }) + "\n";
    const last = JSON.stringify({ type: "user", isSidechain: true, sessionId: "s", timestamp: "2026-12-30T10:00:09.000Z", message: { role: "user", content: "late" } }) + "\n";
    fs.writeFileSync(join(dir, "agent-big.jsonl"), filler.repeat(5000) + last); // ~5 MB
    const out = claudeSubagentEvents(log, "s");
    assert.ok(out.some((e) => e.agentId === "agent-big" && e.timestamp === Date.parse("2026-12-30T10:00:09.000Z")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
