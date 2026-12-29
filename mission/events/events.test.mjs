import { test } from "node:test";
import assert from "node:assert/strict";
import { makeEvent, validateEvent, ulid } from "./envelope.mjs";
import { sessionToEvents, projectFor, startedIn } from "./observe.mjs";
import { ingestObserved } from "./ingest.mjs";
import { startPlatform, platformEnabled } from "./platform.mjs";
import { openDb, closeDb } from "../db/open.mjs";
import { listEvents, listSessions } from "../db/events-store.mjs";

const base = { project: "prj_a", session: "ses_a", source: { kind: "observer", tool: "claude", ref: "r1" } };

test("ulid is 26 chars and sorts by time", () => {
  const a = ulid(1000), b = ulid(2000);
  assert.equal(a.length, 26);
  assert.ok(a.slice(0, 10) < b.slice(0, 10));
});

test("makeEvent builds a valid v0 envelope", () => {
  const e = makeEvent({ ...base, type: "tool.call", ts: 1700000000000, agent: { type: "qa-tester", instance: "ins_1" }, data: { tool: "Bash" } });
  assert.equal(e.v, 0);
  assert.match(e.id, /^evt_[0-9A-Z]{26}$/);
  assert.equal(e.ts, new Date(1700000000000).toISOString());
  assert.deepEqual(validateEvent(e), []);
});

test("makeEvent rejects bad input with every problem listed", () => {
  assert.throws(() => makeEvent({ ...base, type: "Tool Call", session: "" }), (err) => err.code === "invalid-event" && err.errors.length >= 2);
  assert.throws(() => makeEvent({ ...base, type: "message", source: { kind: "robot", tool: "x" } }), /source.kind/);
  assert.throws(() => makeEvent({ ...base, type: "message", data: { blob: "x".repeat(70000) } }), /64 KiB/);
});

test("vendor and additive types pass, uppercase does not", () => {
  assert.deepEqual(validateEvent(makeEvent({ ...base, type: "x-mc.waiting" })), []);
  assert.deepEqual(validateEvent(makeEvent({ ...base, type: "turn.completed" })), []);
  assert.ok(validateEvent({ ...makeEvent({ ...base, type: "message" }), type: "X.Y" }).length);
});

const entry = { key: "claude:abc", name: "claude", ref: "abc", title: "Fix the build", t: 1700000005000 };
const raw = [
  { type: "assignment", timestamp: 1700000000000, agentId: "abc", sessionId: "abc", project: "agent-team-template", tokens: 12 },
  { type: "tool", timestamp: 1700000001000, agentId: "abc", sessionId: "abc", operation: "npm test", payload: { tool: "Bash", file: null } },
  { type: "tool", timestamp: 1700000001000, agentId: "abc", sessionId: "abc", payload: { tool: "Read", file: "ui.tsx" } },
  { type: "thinking", timestamp: 1700000002000, agentId: "abc", sessionId: "abc" },
  { type: "delegation", timestamp: 1700000003000, agentId: "abc", sessionId: "abc", provider: "claude", payload: { tool: "Agent" } },
  { type: "tool", timestamp: 1700000003500, agentId: "sub1", sessionId: "abc", agentType: "Explore", payload: { tool: "Grep" } },
  { type: "_odd-kind", timestamp: 1700000004000, agentId: "abc", sessionId: "abc" },
  { type: "terminal", timestamp: 1700000004100, agentId: "abc", sessionId: "abc", operation: "git status", payload: { tool: "Bash" }, toolInterval: { from: 1700000004100, to: 1700000004350 } },
  { type: "file", timestamp: 1700000004200, agentId: "abc", sessionId: "abc", payload: { tool: "Edit", file: "ui.tsx" } },
  { type: "completion", timestamp: 1700000005000, agentId: "abc", sessionId: "abc", tokens: 40 },
];

test("sessionToEvents maps internal events to ADR-001 types with stable refs", () => {
  const out = sessionToEvents(entry, raw, { projects: [{ id: "p1", name: "agent-team-template", path: "/x/agent-team-template" }] });
  assert.deepEqual(out.map((e) => e.type), ["session.started", "message", "tool.call", "tool.call", "agent.spawned", "tool.call", "x-mc.odd_kind", "tool.call", "file.changed", "turn.completed"]);
  assert.equal(out[7].data.kind, "terminal");
  assert.equal(out[7].data.durationMs, 250);
  assert.equal(out[8].data.path, "ui.tsx");
  assert.ok(out.every((e) => validateEvent(e).length === 0));
  assert.ok(out.every((e) => e.project === "p1" && e.session === "obs-claude:abc"));
  assert.equal(out[0].data.startedIn, "claude-code");
  assert.equal(out[2].data.argsSummary, "npm test");
  // Two tool calls in the same millisecond get different refs.
  assert.notEqual(out[2].source.ref, out[3].source.ref);
  assert.equal(out[5].agent.type, "Explore");
  assert.equal(out[1].agent.type, "coordinator");
  // Message text is never kept by the observer.
  assert.equal(out[1].data.text, null);
  // Same input, same refs (re-reading a log must dedupe).
  const again = sessionToEvents(entry, raw, { projects: [] });
  assert.deepEqual(again.map((e) => e.source.ref), out.map((e) => e.source.ref));
});

test("projectFor falls back to a stable seen-only id", () => {
  const a = projectFor({ key: "k" }, { project: "repo-x" }, []);
  const b = projectFor({ key: "k2" }, { project: "repo-x" }, []);
  assert.equal(a.id, b.id);
  assert.equal(a.registered, false);
  assert.equal(startedIn({ name: "T3" }), "t3");
});

test("T3 cwd is stored in display form, never as an absolute home path", () => {
  const out = sessionToEvents({ key: "T3:t1", name: "T3", ref: "t1", cwd: "C:\\Users\\me\\code\\shop", t: 1 }, [], { home: "C:\\Users\\me" });
  assert.equal(out[0].data.cwd, "~/code/shop");
  assert.equal(out[0].data.startedIn, "t3");
});

const fakeSnap = (catalog, perKey) => (home, key) => (key ? { events: perKey[key] || [] } : { catalog });

test("ingestObserved stores sessions once and moves its watermark", () => {
  const db = openDb({ file: ":memory:" });
  try {
    const now = 1700000100000;
    const snap = fakeSnap([entry, { key: "old", name: "claude", t: now - 30 * 864e5 }], { [entry.key]: raw });
    const first = ingestObserved(db, { home: "/h", now, snap, projects: [] });
    assert.equal(first.sessions, 1);
    assert.equal(first.inserted, 10);
    const later = now + 3 * 36e5; // past the 2-hour active window
    const second = ingestObserved(db, { home: "/h", now: later, snap, projects: [] });
    assert.equal(second.sessions, 0, "watermark skips unchanged, inactive sessions");
    const active = ingestObserved(db, { home: "/h", now, snap, projects: [] });
    assert.equal(active.sessions, 1, "recently active sessions are read again");
    assert.equal(active.inserted, 0);
    // A session that changed again is re-read, and its old events are duplicates.
    const touched = fakeSnap([{ ...entry, t: entry.t + 1 }], { [entry.key]: raw });
    const third = ingestObserved(db, { home: "/h", now, snap: touched, projects: [] });
    assert.equal(third.inserted, 0);
    assert.equal(third.duplicates, 10);
    assert.equal(listSessions(db, {}).length, 1);
    assert.equal(listEvents(db, { session: "obs-claude:abc" }).length, 10);
  } finally {
    closeDb(db);
  }
});

function call(platform, url, method = "GET") {
  const res = { status: 0, headers: {}, body: "", writeHead(s, h) { this.status = s; this.headers = h || {}; }, end(b) { this.body += b || ""; }, write(b) { this.body += b; }, on() {} };
  const handled = platform.handle({ method, url, headers: {} }, res, url.split("?")[0]);
  return { handled, res };
}

test("platform routes are read-only and serve sessions and events", () => {
  const p = startPlatform({ file: ":memory:", log: () => {}, ingest: (db) => ingestObserved(db, { home: "/h", now: 1700000100000, snap: fakeSnap([entry], { [entry.key]: raw }), projects: [] }), ingestEveryMs: 1e9, pushEveryMs: 1e9 });
  try {
    assert.equal(p.projections.error ?? null, null);
    p.runIngest();
    const s = call(p, "/api/v1/sessions");
    assert.equal(s.res.status, 200);
    assert.equal(JSON.parse(s.res.body).sessions.length, 1);
    const ev = call(p, "/api/v1/events?session=obs-claude:abc&limit=3");
    const body = JSON.parse(ev.res.body);
    assert.equal(body.events.length, 3);
    assert.ok(body.latestSeq >= 10);
    assert.equal(call(p, "/api/v1/events", "POST").res.status, 405);
    assert.equal(call(p, "/api/v1/nope").res.status, 404);
    assert.equal(call(p, "/report").handled, false);
    const stream = call(p, "/api/v1/events/stream?after=0");
    assert.equal(stream.res.headers["Content-Type"], "text/event-stream");
  } finally {
    p.stop();
  }
});

test("platform is off unless MISSION_PLATFORM=1", () => {
  assert.equal(platformEnabled({}), false);
  assert.equal(platformEnabled({ MISSION_PLATFORM: "1" }), true);
});

test("a session that fails holds the watermark until it is stored", () => {
  const db = openDb({ file: ":memory:" });
  try {
    const now = 1700000100000;
    const a = { ...entry, key: "claude:a", t: now - 5 * 36e5 };
    const b = { ...entry, key: "claude:b", t: now - 4 * 36e5 };
    let failA = true;
    const snap = (home, key) => {
      if (!key) return { catalog: [a, b] };
      if (key === a.key && failA) throw new Error("unreadable");
      return { events: raw };
    };
    const r1 = ingestObserved(db, { home: "/h", now, snap, projects: [] });
    assert.equal(r1.failed, 1);
    assert.equal(r1.sessions, 1, "the later session is still stored");
    failA = false;
    const r2 = ingestObserved(db, { home: "/h", now, snap, projects: [] });
    assert.equal(r2.failed, 0);
    assert.ok(r2.inserted > 0, "the failed session is retried and stored");
  } finally {
    closeDb(db);
  }
});

test("a stream that is behind catches up across pushes", () => {
  const many = Array.from({ length: 600 }, (_, i) => ({ type: "tool", timestamp: 1700000000000 + i, agentId: "abc", sessionId: "abc", payload: { tool: "Read" } }));
  const p = startPlatform({ file: ":memory:", log: () => {}, ingest: (db) => ingestObserved(db, { home: "/h", now: 1700000100000, snap: fakeSnap([entry], { [entry.key]: many }), projects: [] }), ingestEveryMs: 1e9, pushEveryMs: 1e9 });
  try {
    p.runIngest();
    const { res } = call(p, "/api/v1/events/stream?after=0");
    p.push();
    p.push();
    const ids = [...res.body.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    assert.equal(ids.length, 601, "session.started plus 600 events");
    assert.equal(new Set(ids).size, ids.length, "no event is sent twice");
  } finally {
    p.stop();
  }
});
