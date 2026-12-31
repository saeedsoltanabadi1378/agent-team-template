// Live page layout (platform mode): pure helpers for the Graph, Lanes and Timeline views and the
// #live routes. No React and no DOM, so node --test covers them. The data comes from the view fold
// in events/views.mjs (graph(), lanes(), view.steps); nothing here reads the server.

// ---- Routes ----

// "#live" is the session picker, "#live/<id>" a session, "#live/<id>?view=lanes" a tab.
// `key` is the hash without "#". Returns null for anything that is not a Live route.
export const LIVE_TABS = ["graph", "timeline", "lanes"];
export function liveRoute(key) {
  const k = String(key ?? "");
  if (k !== "live" && !k.startsWith("live/") && !k.startsWith("live?")) return null;
  const [path, query = ""] = k.split("?");
  let session = "";
  try {
    session = decodeURIComponent(path.slice(5));
  } catch {
    session = path.slice(5);
  }
  const tab = new URLSearchParams(query).get("view");
  return { session, tab: LIVE_TABS.includes(tab) ? tab : "graph" };
}
export function liveHash(session, tab = "graph") {
  if (!session) return "#live";
  return "#live/" + encodeURIComponent(session) + (tab && tab !== "graph" && LIVE_TABS.includes(tab) ? "?view=" + tab : "");
}
// The event-log session id of a session-view (catalog) key: observed sessions are stored as
// "obs-" + the key with unsafe characters replaced (events/observe.mjs ID_SAFE).
export function liveSessionId(catalogKey) {
  const k = String(catalogKey || "");
  if (!k) return "";
  return "obs-" + (k.replace(/[^\w.:@/+-]/g, "_").slice(0, 120) || "unknown");
}
// Sidebar MONITOR items. Home and Live are platform-only.
export function monitorItems(platform) {
  return platform ? ["home", "live", "report", "sessions"] : ["report", "sessions"];
}
// What a #live route shows: the Live page in platform mode; with platform off, Home's fallback
// (the Report); `null` while /settings has not answered yet.
export function liveView(platform) {
  return platform === true ? "live" : platform === false ? "report" : null;
}
// The view for any hash key: null when it is not a Live route, else liveView(platform).
// "wait" while /settings has not answered.
export function liveViewFor(key, platform) {
  if (!liveRoute(key)) return null;
  return liveView(platform) || "wait";
}
// Header title for a session missing from the session list: "Session · <last 8 of the key>".
export function shortSessionTitle(id) {
  const k = String(id || "").replace(/^obs-/, "");
  return k ? "Session · " + k.slice(-8) : "Session";
}

// ---- Formatting ----

export function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return Math.round(ms) + "ms";
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  if (m < 60) return m + "m " + String(s % 60).padStart(2, "0") + "s";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h " + String(m % 60).padStart(2, "0") + "m";
  return Math.floor(h / 24) + "d " + (h % 24) + "h";
}
// Offset on the lane axis: "0", "45s", "2m", "1h 30m".
export function fmtOffset(ms) {
  if (ms <= 0) return "0";
  const s = Math.round(ms / 1000);
  if (s < 60) return s + "s";
  const m = Math.round(s / 60);
  if (m < 60) return m + "m";
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h < 48) return rest ? `${h}h ${rest}m` : `${h}h`;
  return Math.round(h / 24) + "d";
}

// ---- Graph ----

// Top-down tree: the coordinator (and any other root) in the first row, each depth below the
// one before it, `cols` nodes per row (a depth with more nodes wraps onto more rows). Nodes keep
// the order of graph().nodes, grouped under their parent's position. Spawn edges are routed
// orthogonally through the free gaps between rows and the gutters between columns, so a line
// never crosses a node. Message and handoff edges use the same routing.
export const GRAPH = { nodeW: 208, nodeH: 76, colGap: 24, rowGap: 36, pad: 20 };

export function graphCols(width, o = GRAPH) {
  if (!Number.isFinite(width) || width <= 0) return 1;
  return Math.max(1, Math.floor((width - 2 * o.pad + o.colGap) / (o.nodeW + o.colGap)));
}

export function layoutGraph(g, { cols = 4, ...opts } = {}) {
  const o = { ...GRAPH, ...opts };
  const per = Math.max(1, Math.floor(cols) || 1);
  const nodes = g?.nodes || [];
  const edges = g?.edges || [];
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  // Spawn edges: who may have started whom (graph() makes at most one per node).
  const cands = new Map();
  const kids = new Map();
  for (const e of edges) {
    if (e.kind !== "spawn" || !index.has(e.from) || !index.has(e.to) || e.from === e.to) continue;
    (cands.get(e.to) || cands.set(e.to, []).get(e.to)).push(e.from);
    (kids.get(e.from) || kids.set(e.from, []).get(e.from)).push(e.to);
  }
  // Depth: breadth-first from the roots, so a node's parent is the first one reachable from a
  // root (a valid parent wins over one on a cycle). Nodes only reachable through a cycle (should
  // not happen) get a root at a node that is on the cycle, and the walk goes on from there.
  const depth = new Map();
  const parent = new Map();
  const walk = (roots) => {
    const queue = [...roots];
    for (const r of roots) depth.set(r, 0);
    for (let i = 0; i < queue.length; i++) {
      const u = queue[i];
      for (const v of kids.get(u) || []) {
        if (depth.has(v)) continue;
        depth.set(v, depth.get(u) + 1);
        parent.set(v, u);
        queue.push(v);
      }
    }
  };
  walk(nodes.filter((n) => !cands.has(n.id)).map((n) => n.id));
  for (const n of nodes) {
    if (depth.has(n.id)) continue;
    // Climb unplaced parents until one repeats: that node is on the cycle.
    const seen = new Set();
    let cur = n.id;
    while (!seen.has(cur)) {
      seen.add(cur);
      cur = (cands.get(cur) || []).find((p) => !depth.has(p)) ?? cur;
    }
    walk([cur]);
  }
  const levels = [];
  for (const n of nodes) (levels[depth.get(n.id)] ||= []).push(n);
  // Within a depth: by the parent's position in the depth above, then the original order.
  const pos = new Map();
  const placed = [];
  let row = 0;
  for (let d = 0; d < levels.length; d++) {
    const level = (levels[d] || []).slice().sort((a, b) => {
      const pa = parent.has(a.id) ? pos.get(parent.get(a.id)) ?? 0 : -1;
      const pb = parent.has(b.id) ? pos.get(parent.get(b.id)) ?? 0 : -1;
      return pa - pb || index.get(a.id) - index.get(b.id);
    });
    level.forEach((n, i) => {
      pos.set(n.id, i);
      const r = row + Math.floor(i / per);
      const c = i % per;
      placed.push({ ...n, depth: d, row: r, col: c, parent: parent.get(n.id) || null, x: o.pad + c * (o.nodeW + o.colGap), y: o.pad + r * (o.nodeH + o.rowGap) });
    });
    if (level.length) row += Math.ceil(level.length / per);
  }
  const at = new Map(placed.map((n) => [n.id, n]));
  const rows = row;
  const usedCols = Math.min(per, Math.max(1, ...levels.map((l) => l?.length || 0)));
  const width = 2 * o.pad + usedCols * o.nodeW + (usedCols - 1) * o.colGap;
  const height = rows ? 2 * o.pad + rows * o.nodeH + (rows - 1) * o.rowGap : 0;
  const routed = [];
  for (const e of edges) {
    const a = at.get(e.from);
    const b = at.get(e.to);
    if (!a || !b || a === b) continue;
    routed.push({ ...e, points: route(a, b, o) });
  }
  return { nodes: placed, edges: routed, width, height, rows, cols: usedCols };
}

// Orthogonal path from the bottom of `a` to the top of `b`. When b is in a later row: down into
// the gap under a, along it to the gutter left of a's column, down the gutter to the gap over b,
// along it to b. Directly below: down, across, down. Same or earlier row: out of a's side, through
// the gutter and the gap above b.
function route(a, b, o) {
  const ax = a.x + o.nodeW / 2;
  const bx = b.x + o.nodeW / 2;
  const below = (n) => n.y + o.nodeH + o.rowGap / 2;
  const above = (n) => n.y - o.rowGap / 2;
  const gutter = a.x - o.colGap / 2;
  if (b.row === a.row + 1) return [[ax, a.y + o.nodeH], [ax, below(a)], [bx, below(a)], [bx, b.y]];
  if (b.row > a.row) return [[ax, a.y + o.nodeH], [ax, below(a)], [gutter, below(a)], [gutter, above(b)], [bx, above(b)], [bx, b.y]];
  return [[a.x, a.y + o.nodeH / 2], [gutter, a.y + o.nodeH / 2], [gutter, above(b)], [bx, above(b)], [bx, b.y]];
}

export const pathOf = (points) => points.map(([x, y], i) => (i ? "L" : "M") + Math.round(x) + " " + Math.round(y)).join(" ");

// Keyboard path through the graph: Arrow keys move to the nearest node in that direction
// (same row first for left/right, then the closest by distance). Returns the id or null.
export function nextNode(layout, fromId, key) {
  const list = layout?.nodes || [];
  if (!list.length) return null;
  const a = list.find((n) => n.id === fromId);
  if (!a) return list[0].id;
  if (key === "Home") return list[0].id;
  if (key === "End") return list[list.length - 1].id;
  const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
  if (!dir) return null;
  let best = null;
  let score = Infinity;
  for (const n of list) {
    if (n === a) continue;
    const dx = n.x - a.x;
    const dy = n.y - a.y;
    if (dir[0] && (Math.sign(dx) !== dir[0] || n.row !== a.row)) continue;
    if (dir[1] && Math.sign(dy) !== dir[1]) continue;
    const s = dir[0] ? Math.abs(dx) : Math.abs(dy) * 4 + Math.abs(dx);
    if (s < score) (score = s), (best = n);
  }
  return best ? best.id : null;
}

// ---- Lanes ----

// Steps of tick spacing, smallest first.
const TICK_STEPS = [1, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400].map((s) => s * 1000);

// The shared time axis: [start, end] mapped to 0..100 %. While running the axis reaches `now`
// and shows a "now" line. Ticks are about `target` round steps: from the start ("0", "2m", "4m"),
// or with anchor "end" back from the end ("-30m", "-15m", "now"), for a time window.
// No start (no spans yet): the axis ends at `now` (or starts at 0) and is `minMs` long.
export function laneAxis({ start, end, now = null, running = false, target = 7, minMs = 60_000, anchor = "start" } = {}) {
  const hasNow = Number.isFinite(now);
  let e = Number.isFinite(end) ? end : hasNow ? now : Number.isFinite(start) ? start : minMs;
  if (running && hasNow && now > e) e = now;
  let s = Number.isFinite(start) ? Math.min(start, e) : e - minMs;
  if (e - s < minMs) {
    if (anchor === "end") s = e - minMs;
    else e = s + minMs;
  }
  const span = e - s;
  const pct = (t) => (Number.isFinite(t) ? Math.min(100, Math.max(0, ((t - s) / span) * 100)) : 0);
  const big = TICK_STEPS[TICK_STEPS.length - 1];
  const step = TICK_STEPS.find((x) => span / x <= target) || big * Math.ceil(span / (big * target));
  const ticks = [];
  if (anchor === "end") {
    for (let off = 0; off <= span + 1e-6; off += step) ticks.unshift({ t: e - off, pct: ((span - off) / span) * 100, label: off ? "-" + fmtOffset(off) : running ? "now" : "end" });
  } else {
    for (let off = 0; off <= span + 1e-6; off += step) ticks.push({ t: s + off, pct: (off / span) * 100, label: fmtOffset(off) });
  }
  return { start: s, end: e, span, step, pct, ticks, anchor, nowPct: running && hasNow ? pct(now) : null };
}

// Lanes time window: on sessions that run for days the spans are slivers, so the view can show
// only the last 15 min, 1 h or 6 h (ending now while running, else at the last activity).
export const LANE_WINDOWS = [
  ["15m", 15 * 60e3, "Last 15 min"],
  ["1h", 60 * 60e3, "1 h"],
  ["6h", 6 * 60 * 60e3, "6 h"],
  ["all", null, "All"],
];
const WINDOW_MS = Object.fromEntries(LANE_WINDOWS.map(([k, ms]) => [k, ms]));
export const defaultLaneWindow = (running) => (running ? "1h" : "all");

// lanes() rows -> { from, to, axis, active, quiet }: spans clipped to [from, to] (realStart /
// realEnd keep the true times for the tooltip); lanes with no span in the window are `quiet`.
export function laneWindow(list = [], { win = "all", now = null, running = false } = {}) {
  const ms = WINDOW_MS[win] ?? null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const l of list) for (const sp of l.spans || []) (lo = Math.min(lo, sp.start)), (hi = Math.max(hi, sp.end));
  const live = running && Number.isFinite(now);
  const to = live ? Math.max(now, Number.isFinite(hi) ? hi : now) : hi;
  const from = ms == null ? lo : to - ms;
  const active = [];
  const quiet = [];
  for (const l of list) {
    const spans = [];
    if (Number.isFinite(from) && Number.isFinite(to))
      for (const sp of l.spans || []) if (sp.end >= from && sp.start <= to) spans.push({ ...sp, start: Math.max(sp.start, from), end: Math.min(sp.end, to), realStart: sp.start, realEnd: sp.end });
    (spans.length ? active : quiet).push({ ...l, spans });
  }
  const axis = laneAxis({ start: from, end: to, now, running, anchor: ms == null ? "start" : "end", minMs: ms ?? 60_000 });
  return { win, from: axis.start, to: axis.end, axis, active, quiet };
}

// A span's box on the axis, in %: at least `minPct` wide (an instant still shows) and never past 100.
export function spanBox(span, axis, minPct = 0.6) {
  const left = axis.pct(span.start);
  let width = Math.max(minPct, axis.pct(span.end) - left);
  if (left + width > 100) width = Math.max(0, 100 - left);
  return { left, width };
}

// Tooltip line for a span: "Read 4, Edit 2" from its kinds, most first.
export function spanKinds(span, names = {}) {
  return Object.entries(span?.kinds || {})
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, n]) => `${names[k] || k} ${n}`)
    .join(", ");
}

// ---- Timeline ----

// Filter chips by kind. "errors" also catches failed tool calls (ok === false).
export const KIND_FILTERS = {
  all: null,
  tools: ["tool", "terminal"],
  edits: ["edit"],
  messages: ["message", "user", "turn"],
  errors: ["error"],
};
export function stepMatches(st, kind = "all", agent = "") {
  if (!st) return false;
  if (agent && st.inst !== agent) return false;
  const kinds = KIND_FILTERS[kind];
  if (!kinds) return true;
  if (kind === "errors") return st.kind === "error" || st.ok === false;
  return kinds.includes(st.kind);
}
export function isFailed(st) {
  return st?.kind === "error" || st?.ok === false;
}

// Steps (oldest first, as the view keeps them) -> groups for the Timeline, newest first.
// Runs of consecutive steps by one agent are found on the whole filtered list FIRST, then the
// newest `limit` steps are kept; a group is keyed by its run's real first step, so the key never
// changes as the cap slides. `pinTotal` (the matching count when the user scrolled away) raises
// the limit by every matching step since, so the rows being read stay; `fresh` is that count.
// `hidden` is how many matching steps are older than what is shown ("Show earlier").
export function timelineGroups(steps = [], { kind = "all", agent = "", limit = 500, pinTotal = null } = {}) {
  const match = [];
  for (const st of steps) if (stepMatches(st, kind, agent)) match.push(st);
  const total = match.length;
  const fresh = pinTotal != null ? Math.max(0, total - pinTotal) : 0;
  const cut = limit > 0 ? Math.max(0, total - (limit + fresh)) : 0;
  const groups = [];
  let a = 0;
  for (let i = 1; i <= total; i++) {
    if (i < total && (match[i].inst || null) === (match[a].inst || null)) continue;
    if (i > cut) {
      const head = match[a];
      const from = Math.max(a, cut);
      groups.push({
        inst: head.inst || null,
        key: (head.inst || "-") + ":" + (head.id || head.ts + "-" + (head.seq ?? "")),
        steps: match.slice(from, i).reverse(),
        first: match[from].ts,
        last: match[i - 1].ts,
        run: i - a,
      });
    }
    a = i;
  }
  groups.reverse();
  return { groups, total, shown: total - cut, hidden: cut, fresh };
}
