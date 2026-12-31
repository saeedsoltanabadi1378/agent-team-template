import test from "node:test";
import assert from "node:assert/strict";
import { layoutGraph, graphCols, nextNode, pathOf, GRAPH, laneAxis, spanBox, spanKinds, timelineGroups, stepMatches, fmtDuration, fmtOffset, liveRoute, liveHash, liveSessionId, shortSessionTitle, laneWindow, defaultLaneWindow, LANE_WINDOWS } from "./live-layout.mjs";
import { toStep, viewFrom, graph, lanes } from "./events/views.mjs";
import { sessionToEvents } from "./events/observe.mjs";

const T0 = Date.parse("2026-12-30T10:00:00.000Z");
const node = (id, type = "subagent") => ({ id, name: id, type, state: "idle", steps: 1, tools: 0, edits: 0, errors: 0, model: null });
const spawn = (from, to) => ({ from, to, kind: "spawn", count: 1, first: 0, last: 0 });
const overlap = (a, b, o = GRAPH) => a.x < b.x + o.nodeW && b.x < a.x + o.nodeW && a.y < b.y + o.nodeH && b.y < a.y + o.nodeH;
const inside = (x, y, n, o = GRAPH) => x > n.x && x < n.x + o.nodeW && y > n.y && y < n.y + o.nodeH;

test("layoutGraph: depth follows spawn parents; coordinator on top, grandchildren below children", () => {
  const g = { nodes: [node("c", "coordinator"), node("a"), node("b"), node("a1")], edges: [spawn("c", "a"), spawn("c", "b"), spawn("a", "a1")] };
  const l = layoutGraph(g, { cols: 4 });
  const by = Object.fromEntries(l.nodes.map((n) => [n.id, n]));
  assert.deepEqual([by.c.depth, by.a.depth, by.b.depth, by.a1.depth], [0, 1, 1, 2]);
  assert.ok(by.c.y < by.a.y && by.a.y === by.b.y && by.a1.y > by.a.y);
  assert.equal(by.a1.parent, "a");
  assert.equal(l.edges.length, 3);
});

test("layoutGraph: a wide depth wraps into rows of `cols`, and no two nodes overlap (30 agents)", () => {
  const nodes = [node("c", "coordinator"), ...Array.from({ length: 29 }, (_, i) => node("s" + i))];
  const edges = nodes.slice(1).map((n) => spawn("c", n.id));
  for (const cols of [1, 3, 5]) {
    const l = layoutGraph({ nodes, edges }, { cols });
    assert.equal(l.nodes.length, 30);
    assert.equal(l.rows, 1 + Math.ceil(29 / cols));
    for (let i = 0; i < l.nodes.length; i++) for (let j = i + 1; j < l.nodes.length; j++) assert.ok(!overlap(l.nodes[i], l.nodes[j]), `${l.nodes[i].id} vs ${l.nodes[j].id} at ${cols} cols`);
    for (const n of l.nodes) assert.ok(n.x + GRAPH.nodeW <= l.width && n.y + GRAPH.nodeH <= l.height, "inside the canvas");
  }
});

test("layoutGraph: edge routes never pass through a node", () => {
  const nodes = [node("c", "coordinator"), ...Array.from({ length: 12 }, (_, i) => node("s" + i)), node("g1")];
  const edges = [...nodes.slice(1, 13).map((n) => spawn("c", n.id)), spawn("s7", "g1"), { from: "s3", to: "c", kind: "message", count: 1 }];
  const l = layoutGraph({ nodes, edges }, { cols: 4 });
  for (const e of l.edges) {
    const pts = e.points;
    for (let i = 1; i < pts.length; i++) {
      const [x1, y1] = pts[i - 1];
      const [x2, y2] = pts[i];
      for (let k = 1; k < 20; k++) {
        const x = x1 + ((x2 - x1) * k) / 20;
        const y = y1 + ((y2 - y1) * k) / 20;
        for (const n of l.nodes) assert.ok(!inside(x, y, n), `${e.from}->${e.to} crosses ${n.id}`);
      }
    }
  }
  assert.match(pathOf(l.edges[0].points), /^M\d+ \d+( L\d+ \d+)+$/);
});

test("layoutGraph: stable order (same input, same layout) and children keep their parents' order", () => {
  const g = { nodes: [node("c", "coordinator"), node("p1"), node("p2"), node("k2"), node("k1")], edges: [spawn("c", "p1"), spawn("c", "p2"), spawn("p2", "k2"), spawn("p1", "k1")] };
  const a = layoutGraph(g, { cols: 4 });
  const b = layoutGraph(JSON.parse(JSON.stringify(g)), { cols: 4 });
  assert.deepEqual(a, b);
  const row2 = a.nodes.filter((n) => n.depth === 2).map((n) => n.id);
  assert.deepEqual(row2, ["k1", "k2"], "p1's child first, as p1 comes first");
});

test("layoutGraph: a cycle is broken at a node on it; a valid parent outside the cycle wins", () => {
  // r -> c -> a, plus a <-> b. a's first-listed parent is b (on the cycle), but c reaches it from the root.
  const l = layoutGraph({ nodes: [node("r"), node("c"), node("a"), node("b")], edges: [spawn("r", "c"), spawn("a", "b"), spawn("b", "a"), spawn("c", "a")] }, { cols: 4 });
  const at = Object.fromEntries(l.nodes.map((n) => [n.id, [n.depth, n.parent]]));
  assert.deepEqual(at, { r: [0, null], c: [1, "r"], a: [2, "c"], b: [3, "a"] });
  // A pure cycle with a child hanging off it: the root is a node on the cycle, never the child.
  const p = layoutGraph({ nodes: [node("d"), node("x"), node("y")], edges: [spawn("x", "y"), spawn("y", "x"), spawn("x", "d")] }, { cols: 4 });
  const pt = Object.fromEntries(p.nodes.map((n) => [n.id, [n.depth, n.parent]]));
  assert.equal(pt.d[0] > 0, true, "d hangs below the cycle");
  assert.deepEqual([pt.x, pt.y].map(([d]) => d).sort(), [0, 1], "x and y: one is the root, the other its child");
  assert.equal(pt.d[1], "x");
  // Unknown parents are ignored.
  const u = layoutGraph({ nodes: [node("a")], edges: [spawn("zz", "a")] }, { cols: 2 });
  assert.deepEqual(u.nodes.map((n) => n.depth), [0]);
});

test("layoutGraph: empty graph is empty", () => {
  const e = layoutGraph({ nodes: [], edges: [] });
  assert.equal(e.height, 0);
  assert.equal(e.nodes.length, 0);
});

test("layoutGraph on a real fold: coordinator first, subagents one level down", () => {
  let seq = 0;
  const ev = (type, at, agent, data = {}) => ({ id: "e" + ++seq, seq, ts: new Date(T0 + at).toISOString(), type, agent, data });
  const C = { type: "coordinator", instance: "obs-main" };
  const steps = [ev("message", 0, C, { role: "user" }), ev("agent.spawned", 1000, { type: "team-qa", instance: "obs-q" }, { parentInstance: "obs-main", label: "Tests" }), ev("tool.call", 2000, { type: "Explore", instance: "obs-x" }, { tool: "Grep" })].map(toStep);
  const l = layoutGraph(graph(viewFrom(steps), { now: T0 }), { cols: 3 });
  assert.equal(l.nodes[0].id, "obs-main");
  assert.deepEqual(l.nodes.slice(1).map((n) => n.depth), [1, 1]);
});

test("graphCols fits the container; nextNode walks rows and columns", () => {
  assert.equal(graphCols(0), 1);
  assert.equal(graphCols(350), 1, "a phone shows one column");
  assert.equal(graphCols(2 * GRAPH.pad + 3 * GRAPH.nodeW + 2 * GRAPH.colGap), 3);
  const nodes = [node("c", "coordinator"), node("a"), node("b"), node("d")];
  const l = layoutGraph({ nodes, edges: nodes.slice(1).map((n) => spawn("c", n.id)) }, { cols: 2 });
  assert.equal(nextNode(l, "c", "ArrowDown"), "a");
  assert.equal(nextNode(l, "a", "ArrowRight"), "b");
  assert.equal(nextNode(l, "b", "ArrowRight"), null, "end of the row");
  assert.equal(nextNode(l, "a", "ArrowDown"), "d");
  assert.equal(nextNode(l, "d", "ArrowUp"), "a");
  assert.equal(nextNode(l, "missing", "ArrowDown"), "c", "no focus yet: the first node");
  assert.equal(nextNode(l, "a", "End"), "d");
});

test("laneAxis: maps time to %, clamps, and adds a now line only while running", () => {
  const ax = laneAxis({ start: T0, end: T0 + 10 * 60e3 });
  assert.equal(ax.pct(T0), 0);
  assert.equal(ax.pct(T0 + 5 * 60e3), 50);
  assert.equal(ax.pct(T0 - 1e6), 0, "clamped below");
  assert.equal(ax.pct(T0 + 1e9), 100, "clamped above");
  assert.equal(ax.nowPct, null);
  const live = laneAxis({ start: T0, end: T0 + 6 * 60e3, now: T0 + 12 * 60e3, running: true });
  assert.equal(live.end, T0 + 12 * 60e3, "the axis reaches now while running");
  assert.equal(live.nowPct, 100);
  assert.equal(laneAxis({ start: T0, end: T0 }).span, 60e3, "a single instant still gets a minute");
});

test("laneAxis ticks: about `target` ticks at round offsets, labelled from the start", () => {
  const ax = laneAxis({ start: T0, end: T0 + 13 * 60e3 });
  assert.equal(ax.step, 120e3, "13 minutes: a tick every 2m, as in the design");
  assert.ok(ax.ticks.length >= 3 && ax.ticks.length <= 8, "ticks: " + ax.ticks.length);
  assert.equal(ax.ticks[0].label, "0");
  assert.equal(ax.ticks[1].label, fmtOffset(ax.step));
  for (const t of ax.ticks) assert.ok(t.pct >= 0 && t.pct <= 100);
  const day = laneAxis({ start: T0, end: T0 + 30 * 3600e3 });
  assert.ok(day.ticks.length <= 8);
  assert.equal(day.ticks[1].label, "6h");
});

test("laneAxis with no spans: a finite axis ending now, the now line at the end", () => {
  const ax = laneAxis({ start: Math.min(), end: Math.max(), now: T0, running: true });
  assert.equal(ax.end, T0);
  assert.equal(ax.start, T0 - 60e3);
  assert.equal(ax.nowPct, 100);
  assert.ok(ax.ticks.length > 0 && ax.ticks.every((t) => Number.isFinite(t.pct)));
  const idle = laneAxis({});
  assert.ok(Number.isFinite(idle.start) && Number.isFinite(idle.end) && idle.nowPct === null);
});

test("laneWindow: clips spans to the window, keeps true times, and sets quiet agents apart", () => {
  const H = 3600e3;
  const now = T0 + 10 * H;
  const list = [
    { inst: "c", spans: [{ start: T0, end: T0 + 60e3, n: 3, kinds: {} }, { start: now - 30 * 60e3, end: now - 50e3, n: 9, kinds: {} }] },
    { inst: "a", spans: [{ start: now - 2 * H, end: now - 30 * 60e3 - 1, n: 4, kinds: {} }] },
    { inst: "b", spans: [{ start: now - 65 * 60e3, end: now - 55 * 60e3, n: 2, kinds: {} }] },
  ];
  const w = laneWindow(list, { win: "1h", now, running: true });
  assert.equal(w.to, now);
  assert.equal(w.from, now - H);
  assert.deepEqual(w.active.map((l) => l.inst), ["c", "a", "b"]);
  const b = w.active.find((l) => l.inst === "b").spans[0];
  assert.equal(b.start, now - H, "clipped to the window start");
  assert.equal(b.realStart, now - 65 * 60e3, "the true start is kept for the tooltip");
  const q = laneWindow(list, { win: "15m", now, running: true });
  assert.deepEqual(q.active.map((l) => l.inst), ["c"]);
  assert.deepEqual(q.quiet.map((l) => l.inst), ["a", "b"]);
  assert.equal(q.axis.ticks.at(-1).label, "now");
  assert.ok(q.axis.ticks.at(-2).label.startsWith("-"));
  const all = laneWindow(list, { win: "all", now, running: false });
  assert.equal(all.from, T0);
  assert.equal(all.to, now - 50e3, "finished: ends at the last activity");
  assert.equal(all.quiet.length, 0);
  assert.equal(defaultLaneWindow(true), "1h");
  assert.equal(defaultLaneWindow(false), "all");
  assert.deepEqual(LANE_WINDOWS.map(([k]) => k), ["15m", "1h", "6h", "all"]);
  assert.deepEqual(laneWindow([], { win: "1h", now, running: true }).active, []);
});

test("spanBox: minimum width for instants, never past the end; spanKinds lists kinds", () => {
  const ax = laneAxis({ start: T0, end: T0 + 100e3 });
  assert.deepEqual(spanBox({ start: T0 + 10e3, end: T0 + 30e3 }, ax), { left: 10, width: 20 });
  assert.equal(spanBox({ start: T0 + 50e3, end: T0 + 50e3 }, ax).width, 0.6);
  const end = spanBox({ start: T0 + 100e3, end: T0 + 100e3 }, ax);
  assert.ok(end.left + end.width <= 100);
  assert.equal(spanKinds({ kinds: { edit: 2, tool: 4, message: 2 } }, { tool: "Tools" }), "Tools 4, edit 2, message 2");
});

test("lanes() spans on a laneAxis line up with the fold", () => {
  let seq = 0;
  const C = { type: "coordinator", instance: "obs-main" };
  const ev = (at) => ({ id: "l" + ++seq, seq, ts: new Date(T0 + at).toISOString(), type: "tool.call", agent: C, data: { tool: "Read" } });
  const v = viewFrom([ev(0), ev(30e3), ev(300e3)].map(toStep));
  const [lane] = lanes(v, { now: T0 });
  const ax = laneAxis({ start: v.first, end: v.last });
  const boxes = lane.spans.map((s) => spanBox(s, ax));
  assert.equal(boxes.length, 2);
  assert.equal(boxes[0].left, 0);
  assert.equal(Math.round(boxes[1].left), 100);
});

test("timelineGroups: newest first, consecutive steps of one agent grouped, stable keys", () => {
  const st = (id, inst, kind = "tool", extra = {}) => ({ id, inst, kind, ts: T0 + Number(id.slice(1)) * 1000, seq: Number(id.slice(1)), label: id, ...extra });
  const steps = [st("s1", "c"), st("s2", "c"), st("s3", "a"), st("s4", "a", "edit"), st("s5", "c", "message")];
  const t = timelineGroups(steps);
  assert.deepEqual(t.groups.map((g) => [g.inst, g.steps.map((s) => s.id)]), [["c", ["s5"]], ["a", ["s4", "s3"]], ["c", ["s2", "s1"]]]);
  const more = timelineGroups([...steps, st("s6", "c")]);
  assert.equal(more.groups[0].key, t.groups[0].key, "a new step joining the newest group keeps its key");
  assert.equal(more.groups[0].steps.length, 2);
});

test("timelineGroups past the 500-row cap: keys stay the same as steps arrive", () => {
  const mk = (i, inst = "a") => ({ id: "s" + i, inst, kind: "tool", ts: T0 + i, seq: i });
  // 600 steps in runs of 50 by two agents, then 2 more for the newest agent.
  const base = Array.from({ length: 600 }, (_, i) => mk(i, Math.floor(i / 50) % 2 ? "b" : "a"));
  const before = timelineGroups(base);
  const after = timelineGroups([...base, mk(600, "b"), mk(601, "b")]);
  assert.equal(before.shown, 500);
  assert.deepEqual(after.groups.map((g) => g.key), before.groups.map((g) => g.key), "same groups, same keys");
  assert.equal(after.groups.at(-1).key, "a:s100", "the oldest shown group is keyed by its run's real first step");
  assert.equal(after.groups.at(-1).steps.length, 48, "the cap trims it to the newest rows");
  // One long run across the cap: the key is its real first step, not the first one shown.
  const one = Array.from({ length: 600 }, (_, i) => mk(i));
  assert.equal(timelineGroups(one).groups[0].key, "a:s0");
  assert.equal(timelineGroups([...one, mk(600)]).groups[0].key, "a:s0");
});

test("timelineGroups while scrolled away: the rows being read stay; fresh counts matching steps only", () => {
  const mk = (i, kind = "tool") => ({ id: "s" + i, inst: "a", kind, ts: T0 + i, seq: i });
  const base = Array.from({ length: 600 }, (_, i) => mk(i));
  const pinned = timelineGroups(base, { kind: "tools" });
  const oldest = pinned.groups.at(-1).steps.at(-1).id;
  const more = [...base, mk(600), mk(601, "edit"), mk(602)];
  const after = timelineGroups(more, { kind: "tools", pinTotal: pinned.total });
  assert.equal(after.groups.at(-1).steps.at(-1).id, oldest, "the oldest row read is still there");
  assert.equal(after.fresh, 2, "the edit does not match Tools, so it is not counted");
  assert.equal(after.hidden, pinned.hidden);
  const following = timelineGroups(more, { kind: "tools" });
  assert.equal(following.fresh, 0);
  assert.notEqual(following.groups.at(-1).steps.at(-1).id, oldest, "following, the window slides");
});

test("timelineGroups: kind and agent filters, the 500-row limit and the hidden count", () => {
  const steps = Array.from({ length: 1200 }, (_, i) => ({ id: "x" + i, inst: i % 2 ? "a" : "b", kind: i % 3 ? "tool" : "edit", ok: i === 7 ? false : null, ts: T0 + i, seq: i }));
  const all = timelineGroups(steps);
  assert.equal(all.shown, 500);
  assert.equal(all.hidden, 700);
  assert.equal(all.groups[0].steps[0].id, "x1199", "the newest row is first");
  assert.equal(timelineGroups(steps, { limit: 1000 }).hidden, 200, "Show earlier raises the limit");
  const edits = timelineGroups(steps, { kind: "edits", limit: 0 });
  assert.equal(edits.total, 400);
  const errs = timelineGroups(steps, { kind: "errors" });
  assert.deepEqual(errs.groups.flatMap((g) => g.steps.map((s) => s.id)), ["x7"], "a failed tool call counts as an error");
  const onlyA = timelineGroups(steps, { agent: "a", limit: 0 });
  assert.equal(onlyA.groups.length, 1, "one agent: one group");
  assert.ok(stepMatches({ kind: "user" }, "messages"));
  assert.ok(!stepMatches(null));
});

test("formatting: durations and axis offsets", () => {
  assert.equal(fmtDuration(850), "850ms");
  assert.equal(fmtDuration(12_400), "12s");
  assert.equal(fmtDuration(185_000), "3m 05s");
  assert.equal(fmtDuration(3_720_000), "1h 02m");
  assert.equal(fmtDuration(NaN), "—");
  assert.equal(fmtOffset(0), "0");
  assert.equal(fmtOffset(120_000), "2m");
  assert.equal(fmtOffset(5_400_000), "1h 30m");
});

test("routes: #live, #live/<id> and ?view= round-trip; session keys map to event-log ids", () => {
  assert.equal(liveRoute("home"), null);
  assert.equal(liveRoute("lively"), null);
  assert.deepEqual(liveRoute("live"), { session: "", tab: "graph" });
  const id = "obs-T3:5d73|x/y";
  assert.deepEqual(liveRoute(liveHash(id, "lanes").slice(1)), { session: id, tab: "lanes" });
  assert.equal(liveHash(id), "#live/" + encodeURIComponent(id));
  assert.equal(liveRoute("live/abc?view=nope").tab, "graph");
  assert.equal(liveRoute("live/%E0%A4%A").session, "%E0%A4%A", "a malformed escape is kept as typed");
  assert.equal(liveSessionId("ca6de351d18bf44b5408"), "obs-ca6de351d18bf44b5408");
  assert.equal(liveSessionId("T3:5d73 x"), "obs-T3:5d73_x");
  assert.equal(liveSessionId(""), "");
  assert.equal(shortSessionTitle("obs-ca6de351d18bf44b5408"), "Session · f44b5408");
  assert.equal(shortSessionTitle(""), "Session");
});

test("liveSessionId matches the id observe.mjs stores (120-character cut, T3 keys with colons)", () => {
  const keys = ["ca6de351d18bf44b5408", "T3:5d73-abc:def", "T3:a b|c", "OpenCode:ses_x", "x".repeat(130), "T3:" + "é".repeat(130), "a%20b", "ü"];
  for (const key of keys) {
    const [first] = sessionToEvents({ key, name: "T3", t: 1, ref: "r" }, [{ type: "user", timestamp: 1700000000000, agentId: "m", sessionId: "m" }]);
    assert.equal(liveSessionId(key), first.session, key.slice(0, 20));
    assert.equal(liveRoute(liveHash(first.session).slice(1)).session, first.session, "the hash round-trips");
  }
  assert.equal(liveSessionId("x".repeat(130)).length, 124, "obs- plus 120 characters");
});
