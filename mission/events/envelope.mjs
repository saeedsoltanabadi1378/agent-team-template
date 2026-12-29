// ADR-001 event envelope v0: ids, builder and validation. Pure: no I/O.
// docs/platform/adr-001-event-schema.md is the contract; keep the two in step.
import { randomBytes } from "node:crypto";

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32, as ULID uses

// A ULID: 48-bit millisecond time + 80 random bits, 26 chars, sorts by time.
export function ulid(time = Date.now()) {
  let t = Math.max(0, Math.floor(time));
  let head = "";
  for (let i = 0; i < 10; i++) {
    head = B32[t % 32] + head;
    t = Math.floor(t / 32);
  }
  const r = randomBytes(16);
  let tail = "";
  for (let i = 0; i < 16; i++) tail += B32[r[i] % 32];
  return head + tail;
}
export const newId = (prefix, time) => `${prefix}_${ulid(time)}`;

export const SOURCE_KINDS = Object.freeze(["engine", "observer", "mc", "user"]);
// Types named in ADR-001 v0. Others are allowed when additive (lowercase dotted) or vendor ("x-name.thing").
export const KNOWN_TYPES = Object.freeze([
  "session.started", "session.ended", "task.created", "task.status",
  "team_plan.proposed", "team_plan.resolved",
  "agent.spawned", "agent.reused", "agent.queued", "agent.rotated", "agent.ended",
  "message", "turn.completed", "tool.call", "tool.result", "file.changed",
  "approval.requested", "approval.resolved", "handoff", "usage", "context.usage",
  "route.changed", "lesson.loaded", "lesson.proposed", "lesson.resolved", "retention.applied",
  "warning", "error",
]);
const TYPE_RE = /^(x-[a-z0-9-]{1,32}\.)?[a-z][a-z_]*(\.[a-z][a-z_]*)*$/;
const ID_RE = /^[\w.:@/+-]{1,128}$/;
export const MAX_DATA_BYTES = 65536;

const toMs = (ts) => (typeof ts === "number" ? ts : Date.parse(ts));
const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const idOk = (x) => typeof x === "string" && ID_RE.test(x);

// Returns a list of problems (empty when the event is valid).
export function validateEvent(e) {
  const errs = [];
  if (!isObj(e)) return ["event must be an object"];
  if (!Number.isInteger(e.v) || e.v < 0) errs.push("v must be a non-negative integer");
  if (typeof e.id !== "string" || e.id.length < 4 || e.id.length > 64) errs.push("id must be 4-64 chars");
  if (!Number.isFinite(toMs(e.ts))) errs.push("ts must be an ISO time or epoch ms");
  if (!idOk(e.project)) errs.push("project is required");
  if (!idOk(e.session)) errs.push("session is required");
  for (const k of ["task", "run"]) if (e[k] != null && !idOk(e[k])) errs.push(`${k} must be an id or null`);
  if (e.agent != null) {
    if (!isObj(e.agent) || typeof e.agent.type !== "string" || !e.agent.type || e.agent.type.length > 64) errs.push("agent.type is required when agent is set");
    else if (e.agent.instance != null && !idOk(e.agent.instance)) errs.push("agent.instance must be an id or null");
  }
  const s = e.source;
  if (!isObj(s)) errs.push("source is required");
  else {
    if (!SOURCE_KINDS.includes(s.kind)) errs.push("source.kind is not one of " + SOURCE_KINDS.join(", "));
    if (typeof s.tool !== "string" || !s.tool || s.tool.length > 64) errs.push("source.tool must be 1-64 chars");
    if (s.ref != null && (typeof s.ref !== "string" || !s.ref || s.ref.length > 256)) errs.push("source.ref must be 1-256 chars or null");
  }
  if (typeof e.type !== "string" || e.type.length > 64 || !TYPE_RE.test(e.type)) errs.push("type must be a lowercase dotted name");
  if (!isObj(e.data)) errs.push("data must be an object");
  else if (Buffer.byteLength(JSON.stringify(e.data)) > MAX_DATA_BYTES) errs.push("data is larger than 64 KiB");
  return errs;
}

// Builds a valid v0 envelope or throws { code: "invalid-event", errors }.
export function makeEvent({ type, ts = Date.now(), project, session, task = null, run = null, agent = null, source, data = {} }) {
  const ms = toMs(ts);
  const e = {
    v: 0,
    id: newId("evt", Number.isFinite(ms) ? ms : Date.now()),
    ts: Number.isFinite(ms) ? new Date(ms).toISOString() : ts,
    project,
    task,
    session,
    run,
    agent: agent ? { type: agent.type, instance: agent.instance ?? null } : null,
    source: source ? { kind: source.kind, tool: source.tool, ref: source.ref ?? null } : source,
    type,
    data,
  };
  const errors = validateEvent(e);
  if (errors.length) throw Object.assign(new Error("invalid event: " + errors.join("; ")), { code: "invalid-event", errors });
  return e;
}
