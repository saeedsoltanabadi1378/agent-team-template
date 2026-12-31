import { test } from "node:test";
import assert from "node:assert/strict";
import { makeEvent, validateEvent, ulid } from "./envelope.mjs";
import { sessionToEvents, projectFor, startedIn } from "./observe.mjs";
import { ingestObserved } from "./ingest.mjs";
import { startPlatform, platformEnabled } from "./platform.mjs";
import { debounce, watchSources, createIngestWorker } from "./watch.mjs";
import { selectDue, applyBatches, collectBatches } from "./ingest.mjs";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { openDb, closeDb } from "../db/open.mjs";
import { listEvents, listSessions, appendEvents } from "../db/events-store.mjs";
import { catalogKey } from "../sources.mjs";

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
  assert.deepEqual(out.map((e) => e.type), ["session.started", "message", "tool.call", "tool.call", "agent.spawned", "agent.spawned", "tool.call", "x-mc.odd_kind", "tool.call", "file.changed", "turn.completed"]);
  // The delegation names no recipient, so the subagent also gets its own start (child + parent).
  assert.equal(out[5].agent.instance, "obs-sub1");
  assert.equal(out[5].data.parentInstance, "obs-abc");
  assert.equal(out[8].data.kind, "terminal");
  assert.equal(out[8].data.durationMs, 250);
  assert.equal(out[9].data.path, "ui.tsx");
  assert.ok(out.every((e) => validateEvent(e).length === 0));
  assert.ok(out.every((e) => e.project === "p1" && e.session === "obs-claude:abc"));
  assert.equal(out[0].data.startedIn, "claude-code");
  assert.equal(out[2].data.argsSummary, "npm test");
  // Two tool calls in the same millisecond get different refs.
  assert.notEqual(out[2].source.ref, out[3].source.ref);
  assert.equal(out[6].agent.type, "Explore");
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
    assert.equal(first.inserted, 11);
    const later = now + 3 * 36e5; // past the 2-hour active window
    const settle = ingestObserved(db, { home: "/h", now: later, snap, projects: [] });
    assert.equal(settle.sessions, 1, "a session read while active is read once more as backlog");
    assert.equal(settle.inserted, 0);
    const second = ingestObserved(db, { home: "/h", now: later, snap, projects: [] });
    assert.equal(second.sessions, 0, "then the watermark skips it while it is unchanged");
    const active = ingestObserved(db, { home: "/h", now, snap, projects: [] });
    assert.equal(active.sessions, 1, "recently active sessions are read again");
    assert.equal(active.inserted, 0);
    // A session that changed again is re-read, and its old events are duplicates.
    const touched = fakeSnap([{ ...entry, t: entry.t + 1 }], { [entry.key]: raw });
    const third = ingestObserved(db, { home: "/h", now, snap: touched, projects: [] });
    assert.equal(third.inserted, 0);
    assert.equal(third.duplicates, 11);
    assert.equal(listSessions(db, {}).length, 1);
    assert.equal(listEvents(db, { session: "obs-claude:abc" }).length, 11);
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
  const p = startPlatform({ file: ":memory:", home: "/nonexistent-mc-home", log: () => {}, ingest: (db) => ingestObserved(db, { home: "/h", now: 1700000100000, snap: fakeSnap([entry], { [entry.key]: raw }), projects: [] }), ingestEveryMs: 1e9, pushEveryMs: 1e9, watch: false });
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
    const pr = JSON.parse(call(p, "/api/v1/projects").res.body).projects;
    assert.equal(pr.length, 1);
    assert.equal(pr[0].session_count, 1);
    assert.equal(pr[0].registered, false);
    assert.ok(!/[A-Za-z]:\\|\/Users\//.test(JSON.stringify(pr)), "no absolute paths");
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
  const p = startPlatform({ file: ":memory:", home: "/nonexistent-mc-home", log: () => {}, ingest: (db) => ingestObserved(db, { home: "/h", now: 1700000100000, snap: fakeSnap([entry], { [entry.key]: many }), projects: [] }), ingestEveryMs: 1e9, pushEveryMs: 1e9, watch: false });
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

test("selectDue keeps recently active sessions and drops old history", () => {
  const now = 1700000000000;
  const cat = [{ key: "a", t: now - 1e3 }, { key: "b", t: now - 10 * 864e5 }, { key: "c", t: now - 5 * 36e5 }];
  assert.deepEqual(selectDue(cat, { watermark: now, now }).map((e) => e.key), ["a"]);
  // Active sessions come first, then the backlog oldest first.
  assert.deepEqual(selectDue(cat, { watermark: 0, now }).map((e) => [e.key, e.active]), [["a", true], ["c", false]]);
  const big = Array.from({ length: 30 }, (_, i) => ({ key: "old" + i, t: now - 5 * 36e5 - i }));
  assert.equal(selectDue([...big, { key: "live", t: now - 10 }], { watermark: 0, now, limit: 5 })[0].key, "live", "a live session is never stuck behind history");
});

test("debounce runs once after the last call", async () => {
  let n = 0;
  const d = debounce(() => n++, 20);
  d();
  d();
  d();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(n, 1);
});

test("watchSources reports changes from a watched folder and a filtered database file", () => {
  const calls = [];
  const handlers = [];
  const fakeWatch = (dir, opts, cb) => (handlers.push({ dir, opts, cb }), { close() {}, on() {} });
  const tmp = fs.mkdtempSync(join(os.tmpdir(), "mc-watch-"));
  try {
    const w = watchSources("/h", (name) => calls.push(name), { dirs: [["claude", tmp, null], ["t3", tmp, /^statev2\.sqlite/], ["gone", join(tmp, "missing"), null]], watch: fakeWatch });
    assert.equal(w.count, 2, "missing folders are skipped");
    assert.equal(handlers[0].opts.recursive, true);
    handlers[0].cb("change", "a/b.jsonl");
    handlers[1].cb("change", "other.db");
    handlers[1].cb("change", "statev2.sqlite-wal");
    assert.deepEqual(calls, ["claude", "t3"]);
    w.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the ingest worker reads an empty home without touching a database", async () => {
  const tmp = fs.mkdtempSync(join(os.tmpdir(), "mc-home-"));
  const w = createIngestWorker();
  try {
    assert.deepEqual(await w.collect({ home: tmp, watermark: 0, projects: [] }), []);
  } finally {
    await w.terminate();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("history keeps some slots while many sessions are active", () => {
  const now = 1700000000000;
  const live = Array.from({ length: 25 }, (_, i) => ({ key: "live" + i, t: now - i }));
  const old = Array.from({ length: 8 }, (_, i) => ({ key: "old" + i, t: now - 5 * 36e5 - i }));
  const due = selectDue([...live, ...old], { watermark: 0, now, limit: 20 });
  assert.equal(due.length, 20);
  assert.equal(due.filter((d) => !d.active).length, 5);
});

test("a cut through equal times keeps the watermark below them", () => {
  const db = openDb({ file: ":memory:" });
  try {
    const now = 1700000000000;
    const t = now - 5 * 36e5;
    const cat = [{ key: "a", t }, { key: "b", t }, { key: "c", t }];
    const due = selectDue(cat, { now, limit: 2 });
    assert.equal(due[1].tieCut, true);
    applyBatches(db, due.map((d) => ({ ...d, events: [] })), { now });
    assert.deepEqual(selectDue(cat, { now, watermark: t - 1, limit: 5 }).map((d) => d.key).sort(), ["a", "b", "c"], "the unread one is still due");
  } finally {
    closeDb(db);
  }
});

test("failures: active ones don't block, backlog ones retry for minutes before giving up", () => {
  const db = openDb({ file: ":memory:" });
  try {
    const now = 1700000000000;
    const r1 = applyBatches(db, [{ key: "act", t: now, active: true, error: "x" }, { key: "bk", t: now - 1e7, error: "x" }, { key: "ok", t: now - 9e6, events: [] }], { now });
    assert.deepEqual(r1.failedKeys, ["act", "bk"]);
    // Still within the retry window after 3 quick failures: the watermark stays put.
    applyBatches(db, [{ key: "bk", t: now - 1e7, error: "x" }], { now: now + 1000 });
    applyBatches(db, [{ key: "bk", t: now - 1e7, error: "x" }], { now: now + 2000 });
    const due = selectDue([{ key: "bk", t: now - 1e7 }], { watermark: 0, now: now + 3000, days: 30 });
    assert.equal(due.length, 1, "still retried");
    // After the retry window it gives up and later sessions can move the watermark.
    const r4 = applyBatches(db, [{ key: "bk", t: now - 1e7, error: "x" }, { key: "ok2", t: now - 8e6, events: [] }], { now: now + 4 * 60e3 });
    assert.equal(r4.failed, 1);
  } finally {
    closeDb(db);
  }
});

test("collectBatches skips unchanged sessions when given a memo", () => {
  const memo = new Map();
  const snap = () => ({ events: raw });
  const [first] = collectBatches("/h", [{ key: entry.key, t: 1 }], { snap, memo });
  const [second] = collectBatches("/h", [{ key: entry.key, t: 1 }], { snap, memo });
  assert.ok(first.events.length > 0);
  assert.equal(second.unchanged, true);
  assert.equal(second.events.length, 0);
});

test("debounce still fires during a constant stream of changes", async () => {
  let n = 0;
  const d = debounce(() => n++, 50, { maxWait: 80 });
  const start = Date.now();
  while (Date.now() - start < 200) {
    d();
    await new Promise((r) => setTimeout(r, 10));
  }
  d.cancel();
  assert.ok(n >= 1, "fired at least once without a quiet period");
});

class FakeWorker extends EventEmitter {
  constructor() {
    super();
    FakeWorker.last = this;
    this.terminated = false;
  }
  postMessage(m) {
    this.lastMessage = m;
  }
  terminate() {
    this.terminated = true;
    this.emit("exit", 1);
    return Promise.resolve();
  }
}

test("the worker wrapper settles pending calls on stop, timeout and crash", async () => {
  const w = createIngestWorker({ WorkerImpl: FakeWorker, timeoutMs: 30 });
  const stopped = w.collect({});
  await w.terminate();
  await assert.rejects(stopped, /stopped/);
  const slow = w.collect({});
  await assert.rejects(slow, /timed out/);
  assert.equal(FakeWorker.last.terminated, true);
  const crash = w.collect({});
  FakeWorker.last.emit("error", new Error("boom"));
  await assert.rejects(crash, /boom/);
  const ok = w.collect({ x: 1 });
  FakeWorker.last.emit("message", { id: FakeWorker.last.lastMessage.id, batches: [{ key: "k" }] });
  assert.deepEqual(await ok, [{ key: "k" }], "a new worker replaces the crashed one");
  await w.terminate();
});

test("/api/v1/projects merges the registry: names, display paths, no zero rows past the limit", () => {
  const home = fs.mkdtempSync(join(os.tmpdir(), "mc-reg-"));
  try {
    fs.mkdirSync(join(home, ".config", "agent-team"), { recursive: true });
    const regPath = join(home, "code", "shop");
    const seenId = sessionToEvents(entry, raw, { projects: [] })[0].project;
    fs.writeFileSync(join(home, ".config", "agent-team", "mission-projects.json"), JSON.stringify({ v: 1, projects: [
      { id: seenId, name: "My Repo", path: join(home, "repos", "agent-team-template"), addedAt: 1 },
      { id: "fresh0000001", name: "shop", path: regPath, addedAt: 2 },
      { id: "outside00001", name: "elsewhere", path: "/srv/elsewhere", addedAt: 3 },
    ] }));
    const p = startPlatform({ file: ":memory:", home, log: () => {}, ingest: (db) => ingestObserved(db, { home: "/h", now: 1700000100000, snap: fakeSnap([entry], { [entry.key]: raw }), projects: [] }), ingestEveryMs: 1e9, pushEveryMs: 1e9, watch: false });
    try {
      p.runIngest();
      const all = JSON.parse(call(p, "/api/v1/projects").res.body).projects;
      const byId = Object.fromEntries(all.map((x) => [x.id, x]));
      assert.equal(byId[seenId].name, "My Repo", "the registry name wins");
      assert.equal(byId[seenId].registered, true);
      assert.equal(byId[seenId].session_count, 1);
      assert.equal(byId["fresh0000001"].path, "~/code/shop");
      assert.equal(byId["fresh0000001"].session_count, 0);
      assert.equal(byId["outside00001"].path, "elsewhere", "paths outside home show only the folder name");
      assert.equal(all[0].id, seenId, "most recent activity first, projects without sessions last");
      const one = JSON.parse(call(p, "/api/v1/projects?limit=1").res.body).projects;
      assert.equal(one.length, 1);
      assert.equal(one[0].session_count, 1, "a registered project keeps its real counts when the list is cut");
    } finally {
      p.stop();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("a folder seen before it was registered folds into the registered project", () => {
  const home = fs.mkdtempSync(join(os.tmpdir(), "mc-fold-"));
  try {
    fs.mkdirSync(join(home, ".config", "agent-team"), { recursive: true });
    fs.writeFileSync(join(home, ".config", "agent-team", "mission-projects.json"), JSON.stringify({ v: 1, projects: [
      { id: "reg000000001", name: "agent-team-template", path: join(home, "code", "agent-team-template"), addedAt: 1 },
    ] }));
    const other = { key: "claude:zzz", name: "claude", ref: "zzz", title: "Other repo", t: 1700000006000 };
    const otherRaw = raw.map((e) => ({ ...e, agentId: "zzz", sessionId: "zzz", project: "shop" }));
    const snap = fakeSnap([entry, other], { [entry.key]: raw, [other.key]: otherRaw });
    // Ingested with no registry: both sessions get "seen-" project ids.
    const p = startPlatform({ file: ":memory:", home, log: () => {}, ingest: (db) => ingestObserved(db, { home: "/h", now: 1700000100000, snap, projects: [] }), ingestEveryMs: 1e9, pushEveryMs: 1e9, watch: false });
    try {
      p.runIngest();
      const projects = JSON.parse(call(p, "/api/v1/projects").res.body).projects;
      const reg = projects.find((x) => x.id === "reg000000001");
      assert.equal(reg.session_count, 1, "the earlier session counts for the registered project");
      assert.equal(projects.filter((x) => x.name === "agent-team-template").length, 1, "no separate seen-only row");
      assert.ok(projects.some((x) => x.name === "shop" && !x.registered), "a different folder is not folded");
      const sessions = JSON.parse(call(p, "/api/v1/sessions?project=reg000000001").res.body).sessions;
      assert.deepEqual(sessions.map((s) => s.title), ["Fix the build"]);
      assert.equal(reg.aliases.length, 1, "the folded id is listed for Home");
    } finally {
      p.stop();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("folding never merges different repos", () => {
  const home = fs.mkdtempSync(join(os.tmpdir(), "mc-fold2-"));
  try {
    fs.mkdirSync(join(home, ".config", "agent-team"), { recursive: true });
    fs.writeFileSync(join(home, ".config", "agent-team", "mission-projects.json"), JSON.stringify({ v: 1, projects: [
      { id: "reg00000000a", name: "app", path: join(home, "work", "app"), addedAt: 1 },
      { id: "reg00000000b", name: "app", path: join(home, "oss", "app"), addedAt: 2 },
      { id: "reg00000000c", name: "Website", path: join(home, "work", "site"), addedAt: 3 },
    ] }));
    const mk = (key, project, cwd) => ({ entry: { key, name: cwd ? "T3" : "claude", ref: key, title: key, t: 1700000006000, ...(cwd ? { cwd } : {}) }, events: raw.map((e) => ({ ...e, agentId: key, sessionId: key, project })) });
    const s = [mk("claude:a1", "app"), mk("claude:w1", "website"), mk("T3:w2", "Website", join(home, "other", "Website"))];
    const snap = fakeSnap(s.map((x) => x.entry), Object.fromEntries(s.map((x) => [x.entry.key, x.events])));
    const p = startPlatform({ file: ":memory:", home, log: () => {}, ingest: (db) => ingestObserved(db, { home, now: 1700000100000, snap, projects: [] }), ingestEveryMs: 1e9, pushEveryMs: 1e9, watch: false });
    try {
      p.runIngest();
      const rows = JSON.parse(call(p, "/api/v1/projects").res.body).projects;
      const get = (id) => rows.find((r) => r.id === id);
      assert.equal(get("reg00000000a").session_count, 0, "an ambiguous name folds into neither project");
      assert.equal(get("reg00000000b").session_count, 0);
      assert.equal(get("reg00000000c").session_count, 0, "a different case or a different ~ path is not folded");
      assert.ok(rows.filter((r) => !r.registered).length >= 2);
      const huge = call(p, "/api/v1/sessions?project=" + "x".repeat(140)).res.body;
      assert.deepEqual(JSON.parse(huge).sessions, [], "an oversized filter matches nothing");
    } finally {
      p.stop();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("observer upgrade: an old watermark without a version is reset once to re-read history", async () => {
  const { upgradeObserver, OBSERVER_VERSION, OBSERVER_VERSION_KEY, WATERMARK } = await import("./ingest.mjs");
  const { getMeta, setMeta } = await import("../db/events-store.mjs");
  assert.equal(OBSERVER_VERSION, 2);
  const db = openDb({ file: ":memory:" });
  try {
    setMeta(db, WATERMARK, 1700000000000);
    assert.deepEqual(upgradeObserver(db), { from: 0, to: 2, reset: true, removed: 0, deleted: 0, pending: 0, cleanupError: null });
    assert.equal(getMeta(db, WATERMARK), "0");
    assert.equal(getMeta(db, OBSERVER_VERSION_KEY), "2");
    // Idempotent: the next start leaves a moved watermark alone.
    setMeta(db, WATERMARK, 1700000500000);
    assert.deepEqual(upgradeObserver(db), { from: 2, to: 2, reset: false, removed: 0, deleted: 0, pending: 0, cleanupError: null });
    assert.equal(getMeta(db, WATERMARK), "1700000500000");
    // An older stored version is upgraded the same way; a newer one is left alone.
    setMeta(db, OBSERVER_VERSION_KEY, 1);
    assert.equal(upgradeObserver(db).reset, true);
    setMeta(db, WATERMARK, 5);
    setMeta(db, OBSERVER_VERSION_KEY, 3);
    assert.deepEqual(upgradeObserver(db), { from: 3, to: 3, reset: false, removed: 0, deleted: 0, pending: 0, cleanupError: null });
    assert.equal(getMeta(db, WATERMARK), "5");
    assert.equal(getMeta(db, OBSERVER_VERSION_KEY), "3");
  } finally {
    closeDb(db);
  }
});

test("observer upgrade: a database already at the current version is untouched", async () => {
  const { upgradeObserver, OBSERVER_VERSION_KEY, WATERMARK } = await import("./ingest.mjs");
  const { getMeta, setMeta } = await import("../db/events-store.mjs");
  const db = openDb({ file: ":memory:" });
  try {
    setMeta(db, WATERMARK, 1700000000000);
    setMeta(db, OBSERVER_VERSION_KEY, 2);
    assert.deepEqual(upgradeObserver(db), { from: 2, to: 2, reset: false, removed: 0, deleted: 0, pending: 0, cleanupError: null });
    assert.equal(getMeta(db, WATERMARK), "1700000000000");
  } finally {
    closeDb(db);
  }
});

test("observer upgrade: a fresh database just records the version, and startPlatform runs it", async () => {
  const { upgradeObserver, OBSERVER_VERSION_KEY, WATERMARK } = await import("./ingest.mjs");
  const { getMeta } = await import("../db/events-store.mjs");
  const db = openDb({ file: ":memory:" });
  try {
    assert.deepEqual(upgradeObserver(db), { from: 0, to: 2, reset: false, removed: 0, deleted: 0, pending: 0, cleanupError: null });
    assert.equal(getMeta(db, OBSERVER_VERSION_KEY), "2");
    assert.equal(getMeta(db, WATERMARK), null);
  } finally {
    closeDb(db);
  }
  const p = startPlatform({ file: ":memory:", home: "/nonexistent-mc-home", log: () => {}, ingest: () => ({}), ingestEveryMs: 1e9, pushEveryMs: 1e9, watch: false });
  try {
    assert.deepEqual(p.observer, { from: 0, to: 2, reset: false, removed: 0, deleted: 0, pending: 0, cleanupError: null });
    assert.equal(getMeta(p.db, OBSERVER_VERSION_KEY), "2");
  } finally {
    p.stop();
  }
});

// A temp home with one Claude Code session log and one subagent transcript next to it. Keys come
// from the shared sources.mjs helpers, so a drift between catalog, reader and cleanup fails here.
function claudeHome() {
  const home = fs.mkdtempSync(join(os.tmpdir(), "mc-phantom-"));
  const root = join(home, ".claude", "projects");
  const uuid = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
  fs.mkdirSync(join(root, "proj-x", uuid, "subagents"), { recursive: true });
  const parentLog = join(root, "proj-x", uuid + ".jsonl");
  const subLog = join(root, "proj-x", uuid, "subagents", "agent-x1.jsonl");
  fs.writeFileSync(parentLog, "");
  fs.writeFileSync(subLog, "");
  return { home, uuid, subLog, parentKey: catalogKey(parentLog), parent: "obs-" + catalogKey(parentLog), phantom: "obs-" + catalogKey(subLog) };
}
const withoutClaudeDir = async (fn) => {
  const prev = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR;
  try {
    return await fn();
  } finally {
    if (prev !== undefined) process.env.CLAUDE_CONFIG_DIR = prev;
  }
};
const TOOL = "claude code";
const evAt = (h, session, project, type, ts, ref, data = {}, agent) =>
  makeEvent({ type, ts, project, session, agent: type === "session.started" ? null : agent || { type: "coordinator", instance: "obs-" + h.uuid }, source: { kind: "observer", tool: TOOL, ref }, data });
function storeParentAndPhantom(db, h) {
  return appendEvents(db, [
    evAt(h, h.parent, "prj_a", "session.started", 1700000000000, `${h.parentKey}|session`, { title: "Parent", startedIn: "claude-code", projectName: "alpha" }),
    evAt(h, h.parent, "prj_a", "message", 1700000001000, `${h.parentKey}|1700000001000|message|0`),
    // The phantom: the old observer stored the transcript as its own session, in a folder of its own.
    evAt(h, h.phantom, "seen-phantom", "session.started", 1700000002000, `${h.phantom.slice(4)}|session`, { title: null, startedIn: "claude-code", projectName: "subagents" }),
    evAt(h, h.phantom, "seen-phantom", "message", 1700000003000, "x1"),
    evAt(h, h.phantom, "seen-phantom", "tool.call", 1700000004000, "x2", { tool: "Read" }),
  ]);
}
// What the new observer stores when it re-reads the parent: the subagent's events, namespaced.
const storeReplacement = (db, h) =>
  appendEvents(db, evAt(h, h.parent, "prj_a", "message", 1700000003000, `${h.parentKey}|agent-x1|1700000003000|message|0`, {}, { type: "Explore", instance: "obs-agent-x1" }));

test("the shared subagent rule: catalog skips, reader reads and cleanup matches the same names", async () => {
  const { SUBAGENT_FILE_RE, SUBAGENT_PATH_RE } = await import("../sources.mjs");
  const { subagentPhantoms } = await import("./ingest.mjs");
  await withoutClaudeDir(async () => {
    const h = claudeHome();
    try {
      const odd = join(h.home, ".claude", "projects", "proj-x", h.uuid, "subagents", "agent-a.b.jsonl"); // outside the rule
      fs.writeFileSync(odd, "");
      assert.ok(SUBAGENT_PATH_RE.test(h.subLog));
      assert.equal(SUBAGENT_PATH_RE.test(odd), false);
      assert.equal(SUBAGENT_FILE_RE.test("agent-x1.jsonl"), true);
      assert.deepEqual(subagentPhantoms(h.home), [{ id: h.phantom, parentKey: h.parentKey, agentId: "agent-x1" }]);
    } finally {
      fs.rmSync(h.home, { recursive: true, force: true });
    }
  });
});

test("observer upgrade keeps a phantom until its parent is re-read, then removes it and rebuilds", async () => {
  await withoutClaudeDir(async () => {
    const { upgradeObserver, cleanupPhantoms } = await import("./ingest.mjs");
    const { getMeta, listProjects, ensureProjections } = await import("../db/events-store.mjs");
    const h = claudeHome();
    const db = openDb({ file: ":memory:" });
    try {
      assert.equal(storeParentAndPhantom(db, h).inserted, 5);
      // Parent not re-read yet (e.g. its log is older than the re-read window): nothing is lost.
      let r = upgradeObserver(db, { home: h.home, now: 1700000009000 });
      assert.deepEqual([r.removed, r.deleted, r.pending, r.cleanupError], [0, 0, 1, null]);
      assert.equal(listEvents(db, { session: h.phantom }).length, 3);
      assert.equal(getMeta(db, "projection_dirty"), null);
      // The new observer re-reads the parent (its subagent's events now live in the parent).
      storeReplacement(db, h);
      r = cleanupPhantoms(db, { home: h.home, now: 1700000009000 });
      assert.deepEqual(r, { removed: 1, deleted: 3, pending: 0 });
      assert.equal(listEvents(db, { session: h.phantom }).length, 0);
      assert.equal(listEvents(db, { session: h.parent }).length, 3, "the parent stays");
      const [note] = listEvents(db, { session: "mc-system" });
      assert.equal(note.type, "retention.applied");
      assert.deepEqual(note.data, { kind: "sessions", reason: "observer.subagent_phantoms", sessions: 1, deleted: 3 });
      assert.equal(JSON.stringify(note).includes(h.home), false, "no paths in the record");
      assert.equal(getMeta(db, "projection_dirty"), "1");
      assert.equal(ensureProjections(db).rebuilt, true);
      assert.deepEqual(listSessions(db).map((s) => [s.id, s.event_count]), [[h.parent, 3]]);
      assert.deepEqual(listProjects(db).map((p) => [p.id, p.session_count]), [["prj_a", 1]], "no phantom folder, no system project");
      // Second run: nothing left to remove, no second record.
      assert.deepEqual(upgradeObserver(db, { home: h.home }), { from: 2, to: 2, reset: false, removed: 0, deleted: 0, pending: 0, cleanupError: null });
      assert.equal(listEvents(db, { session: "mc-system" }).length, 1);
      assert.deepEqual(ensureProjections(db), { rebuilt: false, caughtUp: 0, reason: null, readOnly: false, error: null });
    } finally {
      closeDb(db);
      fs.rmSync(h.home, { recursive: true, force: true });
    }
  });
});

test("observer upgrade leaves sessions alone when no transcript file matches", async () => {
  await withoutClaudeDir(async () => {
    const { upgradeObserver } = await import("./ingest.mjs");
    const h = claudeHome();
    const db = openDb({ file: ":memory:" });
    try {
      storeParentAndPhantom(db, h);
      storeReplacement(db, h);
      fs.rmSync(h.subLog); // the transcript is gone: nothing identifies the phantom any more
      assert.deepEqual(upgradeObserver(db, { home: h.home }), { from: 0, to: 2, reset: false, removed: 0, deleted: 0, pending: 0, cleanupError: null });
      assert.equal(listEvents(db, { session: h.phantom }).length, 3);
      assert.equal(listEvents(db, { session: "mc-system" }).length, 0);
      // And a home with no Claude folder at all is fine too.
      assert.equal(upgradeObserver(db, { home: join(h.home, "none") }).removed, 0);
    } finally {
      closeDb(db);
      fs.rmSync(h.home, { recursive: true, force: true });
    }
  });
});

test("a failing cleanup keeps the version step, rolls itself back and is retried", async () => {
  await withoutClaudeDir(async () => {
    const { upgradeObserver, OBSERVER_VERSION_KEY, WATERMARK } = await import("./ingest.mjs");
    const { getMeta, setMeta } = await import("../db/events-store.mjs");
    const h = claudeHome();
    const db = openDb({ file: ":memory:" });
    try {
      storeParentAndPhantom(db, h);
      storeReplacement(db, h);
      setMeta(db, WATERMARK, 1700000000000);
      db.exec("CREATE TRIGGER no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'delete refused'); END");
      const r = upgradeObserver(db, { home: h.home });
      assert.deepEqual([r.from, r.to, r.reset, r.removed], [0, 2, true, 0]);
      assert.match(r.cleanupError, /delete refused/);
      assert.equal(getMeta(db, OBSERVER_VERSION_KEY), "2", "the version step is committed on its own");
      assert.equal(getMeta(db, WATERMARK), "0");
      assert.equal(listEvents(db, { session: h.phantom }).length, 3, "the cleanup rolled back as a whole");
      assert.equal(listEvents(db, { session: "mc-system" }).length, 0);
      assert.equal(getMeta(db, "projection_dirty"), null);
      // The version step itself still rolls back on its own failure: a non-numeric version is
      // treated as missing, and a failing setMeta leaves the old values.
      setMeta(db, OBSERVER_VERSION_KEY, "two");
      setMeta(db, WATERMARK, 1700000500000);
      db.exec("CREATE TRIGGER no_version BEFORE UPDATE ON meta WHEN NEW.key = 'observer.version' BEGIN SELECT RAISE(ABORT, 'version refused'); END");
      assert.throws(() => upgradeObserver(db), /version refused/);
      assert.deepEqual([getMeta(db, OBSERVER_VERSION_KEY), getMeta(db, WATERMARK)], ["two", "1700000500000"], "watermark reset rolled back with the version");
      db.exec("DROP TRIGGER no_version; DROP TRIGGER no_delete");
      // Next start: the version is treated as missing, and the cleanup succeeds.
      const again = upgradeObserver(db, { home: h.home });
      assert.deepEqual([again.from, again.reset, again.removed, again.cleanupError], [0, true, 1, null]);
      assert.equal(getMeta(db, OBSERVER_VERSION_KEY), "2");
    } finally {
      closeDb(db);
      fs.rmSync(h.home, { recursive: true, force: true });
    }
  });
});

test("startPlatform sweeps phantoms after the ingest run that re-reads their parent", async () => {
  await withoutClaudeDir(async () => {
    const h = claudeHome();
    const file = join(h.home, "mission.db");
    try {
      const w = openDb({ file });
      storeParentAndPhantom(w, h);
      closeDb(w);
      const ingest = (db) => {
        const r = storeReplacement(db, h);
        return { inserted: r.inserted, sessions: 1, failedKeys: [] };
      };
      const p = startPlatform({ file, home: h.home, log: () => {}, ingest, ingestEveryMs: 1e9, pushEveryMs: 1e9, watch: false, phantomEveryMs: 0 });
      try {
        assert.deepEqual([p.observer.removed, p.observer.pending], [0, 1], "parent not re-read yet at start");
        await p.runIngest();
        assert.equal(p.phantoms.pending, 0);
        assert.deepEqual(listSessions(p.db).map((s) => s.id), [h.parent], "removed and the views rebuilt");
      } finally {
        p.stop();
      }
    } finally {
      fs.rmSync(h.home, { recursive: true, force: true });
    }
  });
});
