// Live views of one session, folded from its events. Pure and browser-safe (no imports), so the
// server, the Live page and Replay all compute the same thing: Replay is the fold of a prefix.
//
//   const v = createView(); addSteps(v, steps.map(toStep)); lanes(v); graph(v); agentState(a, now)
//
// A step is a compact event: { id, seq, ts (ms), type, inst, atype, label, kind, ok, dur, parent, file, tokens }.
// Views are plain JSON-safe objects.

export const IDLE_MS = 90_000; // no event for this long: the agent shows as idle
export const LANE_GAP_MS = 60_000; // a quiet gap this long splits a lane span
const COORD = "coordinator";

const s = (x, n = 120) => (typeof x === "string" && x ? x.slice(0, n) : null);
const n = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const tail = (p) => (typeof p === "string" && p ? p.split(/[\\/]/).filter(Boolean).pop() || p : null);

// What kind of work a step is, for colour and filtering.
export function kindOf(type, data = {}) {
  if (type === "tool.call" || type === "tool.result") return data.kind === "terminal" || data.tool === "terminal" ? "terminal" : "tool";
  if (type === "file.changed") return "edit";
  if (type === "message") return data.role === "user" ? "user" : "message";
  if (type === "turn.completed") return "turn";
  if (type === "agent.spawned" || type === "agent.ended" || type === "handoff") return "agent";
  if (type === "approval.requested" || type === "approval.resolved") return "approval";
  if (type === "error") return "error";
  if (type === "warning") return "warning";
  if (type === "usage") return "usage";
  return "other";
}

function labelOf(type, d, agentLabel) {
  switch (type) {
    case "tool.call":
    case "tool.result": {
      const t = s(d.tool, 60) || "tool";
      const a = s(d.argsSummary, 80);
      return a ? `${t} · ${a}` : t;
    }
    case "file.changed":
      return "Edited " + (tail(d.path) || "a file");
    case "message":
      return d.role === "user" ? "User message" : d.role === "system" ? "System message" : "Agent message";
    case "turn.completed":
      return "Turn finished";
    case "agent.spawned":
      return "Started " + (s(d.label, 80) || agentLabel || "an agent");
    case "agent.ended":
      return "Finished";
    case "handoff":
      return "Handed off" + (s(d.to, 60) ? " to " + s(d.to, 60) : "");
    case "error":
      return "Error";
    case "warning":
      return "Warning";
    case "usage":
      return "Usage";
    case "session.started":
      return "Session started";
    case "session.ended":
      return "Session ended";
    default:
      return type.startsWith("x-mc.") ? type.slice(5) : type;
  }
}

// Envelope (ADR-001) -> step.
export function toStep(e) {
  if (!e || typeof e !== "object") return null;
  const ts = typeof e.ts === "number" ? e.ts : Date.parse(e.ts);
  if (!Number.isFinite(ts) || typeof e.type !== "string") return null;
  const d = e.data && typeof e.data === "object" ? e.data : {};
  const atype = s(e.agent?.type, 64);
  const inst = s(e.agent?.instance, 128);
  return {
    id: s(e.id, 64),
    seq: n(e.seq),
    ts,
    type: e.type,
    inst,
    atype,
    label: labelOf(e.type, d, null),
    kind: kindOf(e.type, d),
    ok: typeof d.ok === "boolean" ? d.ok : null,
    dur: n(d.durationMs),
    tokens: n(d.tokens),
    file: e.type === "file.changed" ? s(d.path, 300) : null,
    parent: e.type === "agent.spawned" ? s(d.parentInstance, 128) : null,
    child: e.type === "agent.spawned" && !d.parentInstance && d.childRef ? "obs-" + String(d.childRef).replace(/[^\w.:@/+-]/g, "_").slice(0, 120) : null,
    to: e.type === "handoff" ? s(d.to, 60) : e.type === "message" ? s(d.recipient, 128) : null,
    alabel: e.type === "agent.spawned" ? s(d.label, 120) : null,
    model: s(d.model, 80),
  };
}

export function createView() {
  return { agents: {}, order: [], steps: [], ids: {}, maxSeq: 0, first: null, last: null, title: null };
}

function agent(v, inst, atype, ts) {
  let a = v.agents[inst];
  if (!a) {
    a = v.agents[inst] = {
      inst, type: atype || "agent", label: null, parent: null, model: null,
      first: ts, last: ts, ended: null, steps: 0, tools: 0, edits: 0, errors: 0, messages: 0, tokens: 0, files: [],
    };
    v.order.push(inst);
  }
  if (atype && a.type === "agent") a.type = atype;
  if (ts < a.first) a.first = ts;
  if (ts > a.last) a.last = ts;
  return a;
}

// Insert keeping steps sorted by (ts, seq). New live steps are almost always last.
function insert(list, st) {
  let i = list.length;
  while (i > 0) {
    const p = list[i - 1];
    if (p.ts < st.ts || (p.ts === st.ts && (p.seq ?? 0) <= (st.seq ?? 0))) break;
    i--;
  }
  if (i === list.length) list.push(st);
  else list.splice(i, 0, st);
}

// Adds steps (any order; duplicates by id are ignored). Returns the number added.
const byTime = (a, b) => a.ts - b.ts || (a.seq ?? 0) - (b.seq ?? 0);

export function addSteps(v, steps) {
  let added = 0;
  // A big batch of late steps (history arriving after newer ones) is appended and sorted once;
  // a few are inserted in place. Both keep (ts, seq) order.
  const bulk = steps.length > 64;
  for (const st of steps) {
    if (!st) continue;
    if (st.id) {
      if (v.ids[st.id]) continue;
      v.ids[st.id] = 1;
    }
    if (bulk) v.steps.push(st);
    else insert(v.steps, st);
    added++;
    if (st.seq != null && st.seq > v.maxSeq) v.maxSeq = st.seq;
    if (v.first == null || st.ts < v.first) v.first = st.ts;
    if (v.last == null || st.ts > v.last) v.last = st.ts;
    if (!st.inst) continue;
    const a = agent(v, st.inst, st.atype, st.ts);
    a.steps++;
    if (st.model && !a.model) a.model = st.model;
    if (st.kind === "tool" || st.kind === "terminal") a.tools++;
    if (st.kind === "edit") {
      a.edits++;
      if (st.file && a.files.length < 50 && !a.files.includes(st.file)) a.files.push(st.file);
    }
    if (st.kind === "error") a.errors++;
    if (st.kind === "message" || st.kind === "user") a.messages++;
    if (st.type === "turn.completed" && st.tokens) a.tokens += st.tokens;
    if (st.type === "agent.spawned") {
      if (st.parent) a.parent = st.parent;
      if (st.alabel) a.label = st.alabel;
      if (st.child) {
        const c = agent(v, st.child, null, st.ts);
        if (!c.parent) c.parent = st.inst;
      }
    }
    if (st.type === "agent.ended") a.ended = Math.max(a.ended || 0, st.ts);
  }
  if (bulk && added) v.steps.sort(byTime);
  // A step that arrives after an end means the agent is active again.
  for (const inst of v.order) {
    const a = v.agents[inst];
    if (a.ended != null && a.last > a.ended) a.ended = null;
  }
  return added;
}

export function viewFrom(steps) {
  const v = createView();
  addSteps(v, steps);
  return v;
}

// Replay: the view as it was at time t (inclusive).
export function viewAt(steps, t) {
  return viewFrom(steps.filter((st) => st && st.ts <= t));
}

// working | idle | done, at time `now` (pass the replay time when replaying).
export function agentState(a, now = Date.now()) {
  if (!a) return "idle";
  if (a.ended != null) return "done";
  return now - a.last <= IDLE_MS ? "working" : "idle";
}

export function agentName(a) {
  if (!a) return "";
  if (a.type === COORD) return "Coordinator";
  return a.label ? `${a.type} · ${a.label}` : a.type;
}

// Agents in display order: coordinator first, then by first activity.
export function agentList(v) {
  return v.order
    .map((i) => v.agents[i])
    .sort((a, b) => (b.type === COORD) - (a.type === COORD) || a.first - b.first);
}

// One lane per agent: spans of activity split by quiet gaps.
export function lanes(v, { gapMs = LANE_GAP_MS, now = null } = {}) {
  const by = {};
  // Observed events are stamped when they finish, so a step never reaches past its ts. A finished
  // turn says how long it took, so its span starts that much earlier.
  for (const st of v.steps) {
    if (!st.inst) continue;
    const start = st.type === "turn.completed" && st.dur ? st.ts - st.dur : st.ts;
    const list = (by[st.inst] ||= []);
    const cur = list[list.length - 1];
    if (cur && start - cur.end <= gapMs) {
      cur.start = Math.min(cur.start, start);
      cur.end = Math.max(cur.end, st.ts);
      cur.n++;
      cur.kinds[st.kind] = (cur.kinds[st.kind] || 0) + 1;
      if (st.kind === "error") cur.errors++;
    } else {
      list.push({ start, end: st.ts, n: 1, errors: st.kind === "error" ? 1 : 0, kinds: { [st.kind]: 1 } });
    }
  }
  return agentList(v).map((a) => ({
    inst: a.inst,
    name: agentName(a),
    type: a.type,
    state: agentState(a, now ?? Date.now()),
    spans: by[a.inst] || [],
  }));
}

// Who started whom and who handed work to whom.
export function graph(v, { now = null } = {}) {
  const list = agentList(v);
  const coord = list.find((a) => a.type === COORD);
  const nodes = list.map((a) => ({
    id: a.inst, name: agentName(a), type: a.type, state: agentState(a, now ?? Date.now()),
    steps: a.steps, tools: a.tools, edits: a.edits, errors: a.errors, model: a.model,
  }));
  // A parent named by a spawn but not seen yet (Replay before its first step) gets a placeholder.
  for (const a of list)
    if (a.parent && !v.agents[a.parent] && !nodes.some((x) => x.id === a.parent))
      nodes.unshift({ id: a.parent, name: "Coordinator", type: COORD, state: "idle", steps: 0, tools: 0, edits: 0, errors: 0, model: null, placeholder: true });
  const known = new Set(nodes.map((x) => x.id));
  const edges = {};
  const edge = (from, to, kind, ts) => {
    if (!from || !to || from === to) return;
    const k = `${kind}|${from}|${to}`;
    const e = (edges[k] ||= { from, to, kind, count: 0, first: ts, last: ts });
    e.count++;
    if (ts < e.first) e.first = ts;
    if (ts > e.last) e.last = ts;
  };
  for (const a of list) {
    const parent = a.parent && known.has(a.parent) ? a.parent : a.type !== COORD && coord ? coord.inst : null;
    if (parent) edge(parent, a.inst, "spawn", a.first);
  }
  for (const st of v.steps) {
    if (st.type === "message" && st.to && v.agents[st.to]) edge(st.inst, st.to, "message", st.ts);
    if (st.type === "handoff" && st.to && v.agents[st.to]) edge(st.inst, st.to, "handoff", st.ts);
  }
  return { nodes, edges: Object.values(edges) };
}

// Totals for the header.
export function summary(v, { now = null } = {}) {
  const list = agentList(v);
  const t = now ?? Date.now();
  let tools = 0, edits = 0, errors = 0;
  for (const a of list) (tools += a.tools), (edits += a.edits), (errors += a.errors);
  return {
    agents: list.length,
    working: list.filter((a) => agentState(a, t) === "working").length,
    steps: v.steps.length,
    tools, edits, errors,
    first: v.first, last: v.last,
    durationMs: v.first != null && v.last != null ? v.last - v.first : 0,
  };
}
