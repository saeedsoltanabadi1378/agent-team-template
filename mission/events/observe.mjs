// Observer: turns the sessions Mission Control already reads (sources.mjs snapshot) into
// ADR-001 v0 events. Pure mapping; the I/O lives in ingest.mjs.
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { makeEvent } from "./envelope.mjs";

// Same formula as projects.mjs projectId(), kept local so this module stays light.
const hash12 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12);
const num = (x) => (Number.isFinite(x) ? x : null);
const ID_SAFE = (x) => String(x || "").replace(/[^\w.:@/+-]/g, "_").slice(0, 120) || "unknown";
// Vendor type for internal kinds ADR-001 doesn't name: lowercase letters and underscores, starting with a letter.
const vendorType = (x) => `x-mc.${String(x || "").toLowerCase().replace(/[^a-z_]/g, "_").replace(/^_+/, "").slice(0, 48) || "unknown"}`;
// Display form of a folder: the home part becomes ~ (paths never leave as absolute user paths).
export const displayPath = (p, home) => {
  const s = String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
  const h = home ? String(home).replace(/\\/g, "/").replace(/\/+$/, "") : "";
  const low = s.toLowerCase(), hl = h.toLowerCase();
  return h && (low === hl || low.startsWith(hl + "/")) ? "~" + s.slice(h.length) : basename(s);
};

export function startedIn(entry) {
  if (entry?.name === "T3") return "t3";
  if (/claude/i.test(entry?.name || "")) return "claude-code";
  return "other";
}

// Registered project when the session's folder matches one, else a stable "seen only" id.
export function projectFor(entry, sample, projects = []) {
  const cwdName = entry?.cwd ? basename(String(entry.cwd).replace(/[\\/]+$/, "")) : null;
  const name = cwdName || sample?.project || null;
  const norm = (p) => String(p || "").replace(/[\\/]+$/, "").toLowerCase();
  const hit =
    (entry?.cwd && projects.find((p) => norm(p.path) === norm(entry.cwd))) ||
    (name && projects.find((p) => p.name === name));
  if (hit) return { id: hit.id, name: hit.name, registered: true };
  return { id: "seen-" + hash12("name:" + (name || "unknown")), name: name || "unknown", registered: false };
}

// timing() in sources.mjs gives { from, to } (to is null while running).
const span = (iv) => (iv && Number.isFinite(iv.from) && Number.isFinite(iv.to) ? iv.to - iv.from : null);
const toolCall = (e, kind = null) => [
  "tool.call",
  {
    tool: e.payload?.tool || kind || "unknown",
    ...(kind ? { kind } : {}),
    argsSummary: [e.operation, e.payload?.file].filter((x) => typeof x === "string" && x).join(" ").slice(0, 500) || null,
    ok: null,
    durationMs: span(e.toolInterval),
  },
];

const TYPE_MAP = {
  assignment: (e) => ["message", { role: "user", text: null, tokens: num(e.tokens) }],
  message: (e) => ["message", { role: "agent", text: null, tokens: num(e.tokens), ...(e.recipient ? { recipient: String(e.recipient) } : {}) }],
  completion: (e) => ["turn.completed", { tokens: num(e.tokens), durationMs: span(e.interval) }],
  tool: (e) => toolCall(e),
  terminal: (e) => toolCall(e, "terminal"),
  file: (e) => ["file.changed", { path: typeof e.payload?.file === "string" ? e.payload.file : null, added: null, removed: null, tool: e.payload?.tool || null, durationMs: span(e.toolInterval) }],
  error: () => ["error", { code: "engine.error", message: "" }],
  warning: () => ["warning", { code: "turn.aborted", message: "" }],
  delegation: (e) => ["agent.spawned", { engine: e.provider || null, model: e.model || null, size: null, auth: null, parentInstance: null, ...(e.recipient ? { childRef: String(e.recipient) } : {}) }],
  usage: (e) => ["usage", { inTokens: null, outTokens: null, tokens: num(e.tokens), costUsd: null, auth: null }],
  agent_end: () => ["agent.ended", { outcome: "finished", summaryRef: null }],
  handoff: (e) => ["handoff", { from: e.from ? String(e.from) : null, to: e.provider ? String(e.provider) : null, summary: null, artifacts: [] }],
};
const SKIP = new Set(["thinking"]);

// entry: a snapshot() catalog row; events: that session's internal events; projects: the registry list.
export function sessionToEvents(entry, events = [], { projects = [], home = null } = {}) {
  if (!entry?.key) return [];
  const list = [...events].filter((e) => e && Number.isFinite(e.timestamp)).sort((a, b) => a.timestamp - b.timestamp);
  // The parent's own events decide the project: a subagent may work in another folder (a worktree).
  const project = projectFor(entry, list.find((e) => e.project && !e.subLog) || list.find((e) => e.project), projects);
  const session = "obs-" + ID_SAFE(entry.key);
  const tool = startedIn(entry) === "t3" ? "t3" : String(entry.name || "unknown").toLowerCase().slice(0, 64);
  const mainId = list.find((e) => e.agentId && !e.subLog)?.sessionId || entry.ref || list.find((e) => e.agentId)?.sessionId || null;
  const seen = new Map();
  // Refs must stay stable across re-reads (they are the dedupe key). Events from a separate
  // subagent transcript get their own namespace so adding them never shifts the parent's refs.
  const ref = (ts, type, ns = "") => {
    const k = `${ns}|${ts}|${type}`;
    const n = seen.get(k) || 0;
    seen.set(k, n + 1);
    return (ns ? `${entry.key}|${ns}|${ts}|${type}|${n}` : `${entry.key}|${ts}|${type}|${n}`).slice(0, 256);
  };
  // A subagent seen for the first time gets one agent.spawned (child = event agent, parent in
  // data.parentInstance) unless a delegation event already names it.
  const delegated = new Set(list.filter((e) => e.type === "delegation" && e.recipient).map((e) => String(e.recipient)));
  const spawned = new Set();
  const out = [
    makeEvent({
      type: "session.started",
      ts: list[0]?.timestamp ?? entry.t ?? Date.now(),
      project: project.id,
      session,
      source: { kind: "observer", tool, ref: `${entry.key}|session`.slice(0, 256) },
      data: { title: entry.title || null, startedIn: startedIn(entry), connected: false, projectName: project.name, ...(entry.cwd ? { cwd: displayPath(entry.cwd, home) } : {}) },
    }),
  ];
  for (const e of list) {
    if (SKIP.has(e.type)) continue;
    const mapped = TYPE_MAP[e.type];
    const [type, data] = mapped ? mapped(e) : [vendorType(e.type), {}];
    const sub = e.agentId && mainId && e.agentId !== mainId;
    if (sub && !spawned.has(e.agentId)) {
      spawned.add(e.agentId);
      if (!delegated.has(String(e.agentId)))
        out.push(
          makeEvent({
            type: "agent.spawned",
            ts: e.timestamp,
            project: project.id,
            session,
            agent: { type: e.agentType || "subagent", instance: "obs-" + ID_SAFE(e.agentId) },
            source: { kind: "observer", tool, ref: `${entry.key}|spawn|${e.agentId}`.slice(0, 256) },
            data: {
              parentInstance: "obs-" + ID_SAFE(e.parentAgentId || mainId),
              size: null, engine: null, model: e.model ? String(e.model) : null, auth: null, briefRef: null,
              ...(e.agentName ? { label: String(e.agentName).slice(0, 120) } : {}),
            },
          }),
        );
    }
    out.push(
      makeEvent({
        type,
        ts: e.timestamp,
        project: project.id,
        session,
        agent: { type: sub ? e.agentType || "subagent" : "coordinator", instance: "obs-" + ID_SAFE(e.agentId || mainId || entry.key) },
        source: { kind: "observer", tool, ref: ref(e.timestamp, type, e.subLog ? String(e.subLog) : "") },
        data: { ...data, ...(e.model ? { model: String(e.model) } : {}), ...(e.inferred ? { inferred: true } : {}) },
      }),
    );
  }
  return out;
}
