import { test } from "node:test";
import assert from "node:assert/strict";
import { makeEvent } from "./envelope.mjs";
import { startPlatform } from "./platform.mjs";
import { appendEvents, latestSeq, listEvents } from "../db/events-store.mjs";

function call(platform, url, method = "GET") {
  const res = { status: 0, headers: {}, body: "", writeHead(s, h) { this.status = s; this.headers = h || {}; }, end(b) { this.body += b || ""; }, write(b) { this.body += b; }, on() {} };
  const handled = platform.handle({ method, url, headers: {} }, res, url.split("?")[0]);
  return { handled, res, json: () => JSON.parse(res.body) };
}
const quiet = { file: ":memory:", home: "/nonexistent-mc-home", log: () => {}, ingest: () => ({}), ingestEveryMs: 1e9, pushEveryMs: 1e9, watch: false };

test("/api/v1/steps pages a long session across equal times without skips or repeats", () => {
  const p = startPlatform(quiet);
  try {
    const T0 = 1700000000000;
    const N = 4500; // more than two 2000-row pages
    // Every 7 events share a ts, so the page boundaries (2000, 4000) fall inside a tie group.
    // Inserted out of time order (a backfill), so seq order differs from (ts, seq) order.
    const mine = Array.from({ length: N }, (_, i) => ({ i, ts: T0 + Math.floor(i / 7) * 1000 }));
    const order = mine.map((_, i) => (i * 7919) % N); // a fixed permutation (7919 is prime, N is not a multiple)
    assert.equal(new Set(order).size, N);
    const events = [];
    for (const k of order) {
      const m = mine[k];
      events.push(makeEvent({ type: k % 2 ? "tool.call" : "message", ts: m.ts, project: "prj_a", session: "ses_long", agent: { type: "coordinator", instance: "ins_1" }, source: { kind: "observer", tool: "claude", ref: `long|${k}` }, data: k % 2 ? { tool: "Bash", ok: true } : { role: "agent", text: null } }));
      if (k % 500 === 0) events.push(makeEvent({ type: "message", ts: m.ts, project: "prj_a", session: "ses_other", source: { kind: "observer", tool: "claude", ref: `other|${k}` }, data: { role: "agent", text: null } }));
    }
    const r = appendEvents(p.db, events);
    assert.equal(r.inserted, events.length);
    // The 2000th and 2001st rows (in ts order) share a ts: the boundary really is inside a tie.
    const all = listEvents(p.db, { session: "ses_long", order: "seq", limit: 5000 });
    assert.equal(all.length, N);
    const expected = all.map((e) => ({ seq: e.seq, ts: Date.parse(e.ts), id: e.id })).sort((a, b) => a.ts - b.ts || a.seq - b.seq);
    assert.equal(expected[1999].ts, expected[2000].ts);
    assert.equal(expected[3999].ts, expected[4000].ts);

    const { res, json } = call(p, "/api/v1/steps?session=ses_long");
    assert.equal(res.status, 200);
    const body = json();
    assert.equal(body.session, "ses_long");
    assert.equal(body.truncated, false);
    assert.equal(body.tailFrom, latestSeq(p.db));
    assert.equal(body.steps.length, N);
    assert.equal(new Set(body.steps.map((s) => s.id)).size, N, "no event twice");
    assert.deepEqual(body.steps.map((s) => s.seq), expected.map((e) => e.seq), "every event once, in (ts, seq) order");
    const otherIds = new Set(listEvents(p.db, { session: "ses_other", limit: 100 }).map((e) => e.id));
    assert.equal(otherIds.size, Math.ceil(N / 500));
    assert.ok(body.steps.every((s) => !otherIds.has(s.id)), "no events from another session");
  } finally {
    p.stop();
  }
});

test("/api/v1/steps needs a well-formed session and is GET-only", () => {
  const p = startPlatform(quiet);
  try {
    for (const url of ["/api/v1/steps", "/api/v1/steps?session=", "/api/v1/steps?session=bad%20id", `/api/v1/steps?session=${"s".repeat(129)}`, "/api/v1/steps?session=a%27b"]) {
      const { handled, res } = call(p, url);
      assert.equal(handled, true);
      assert.equal(res.status, 400, url);
    }
    const empty = call(p, "/api/v1/steps?session=ses_none");
    assert.equal(empty.res.status, 200);
    assert.deepEqual(empty.json(), { session: "ses_none", steps: [], tailFrom: 0, truncated: false });
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) assert.equal(call(p, "/api/v1/steps?session=ses_a", method).res.status, 405, method);
  } finally {
    p.stop();
  }
});

test("/api/v1/steps returns the newest maxSteps, oldest first, with an exact cap", () => {
  const p = startPlatform({ ...quiet, stepPage: 7, maxSteps: 20 });
  try {
    const T0 = 1700000000000;
    const add = (session, n) => {
      // Every 4 events share a ts; inserted out of time order.
      const order = Array.from({ length: n }, (_, i) => (i * 13) % n);
      appendEvents(p.db, order.map((k) => makeEvent({ type: "message", ts: T0 + Math.floor(k / 4) * 1000, project: "prj_a", session, source: { kind: "observer", tool: "claude", ref: `${session}|${k}` }, data: { role: "agent", text: null } })));
      return listEvents(p.db, { session, order: "seq", limit: 1000 }).map((e) => ({ seq: e.seq, ts: Date.parse(e.ts) })).sort((a, b) => a.ts - b.ts || a.seq - b.seq);
    };
    const long = add("ses_long", 53);
    assert.equal(long[32].ts, long[33].ts, "the window starts inside a group of equal ts");
    let body = JSON.parse(call(p, "/api/v1/steps?session=ses_long").res.body);
    assert.equal(body.truncated, true);
    assert.deepEqual(body.steps.map((s) => s.seq), long.slice(-20).map((e) => e.seq), "the newest 20, oldest first");

    const exact = add("ses_exact", 20);
    body = JSON.parse(call(p, "/api/v1/steps?session=ses_exact").res.body);
    assert.deepEqual([body.truncated, body.steps.length], [false, 20]);
    assert.deepEqual(body.steps.map((s) => s.seq), exact.map((e) => e.seq));

    const one = add("ses_21", 21);
    body = JSON.parse(call(p, "/api/v1/steps?session=ses_21").res.body);
    assert.deepEqual([body.truncated, body.steps.length], [true, 20]);
    assert.deepEqual(body.steps.map((s) => s.seq), one.slice(1).map((e) => e.seq), "only the oldest one is dropped");

    const short = add("ses_short", 14); // two full pages of 7, then an empty one
    body = JSON.parse(call(p, "/api/v1/steps?session=ses_short").res.body);
    assert.deepEqual([body.truncated, body.steps.map((s) => s.seq)], [false, short.map((e) => e.seq)]);
  } finally {
    p.stop();
  }
});
