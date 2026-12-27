// Change impact, advisor health with suggestions, and check-ins, on synthetic sessions and
// dispatch rows in temporary homes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendRow, ledgerPath, readRows } from "./ledger.mjs";
import { computeImpact, impactsFor, refreshSessions, sessionData } from "./impact.mjs";
import { changeViews, checkIns, keepChange, listChanges, markAnnounced } from "./changes.mjs";
import { advisorHealth, applySuggestion, suggest } from "./advisor-health.mjs";
import { scoreRows, modelsPath, modelsHash } from "./team.mjs";
import { applyRoute, restoreRoute } from "./routes.mjs";
import { attention } from "./attention.mjs";
import { pickNew, remoteText, send, startNotifier } from "./notify.mjs";
import { normalize } from "./settings.mjs";

const HOUR = 36e5;
const DAY = 864e5;
const NOW = Date.UTC(2026, 11, 20, 12);
const AT = NOW - 10 * DAY;

const fix = (o = {}) => ({ v: 1, id: "c1", at: AT, kind: "fix", action: "apply", source: "mission", ref: "agent:reviewer", fixKind: "agent-model", group: "subagent", agentType: "reviewer", host: "Claude Code", alias: { from: "opus", to: "sonnet" }, ...o });
const session = (start, o = {}) => ({ host: "Claude Code", start, end: start + HOUR / 2, outcome: "shipped", cost: 4, kind: "code", subagents: [{ type: "reviewer", model: "claude-sonnet-5-6" }], skills: [], errors: 0, interrupts: 0, ...o });
// n sessions one hour apart, the first `ok` of them shipped.
const run = (from, n, { ok = n, ...o } = {}) => Array.from({ length: n }, (_, i) => session(from + i * HOUR, { outcome: i < ok ? "shipped" : "unfinished", ...o }));
const before = (n, o) => run(AT - 100 * HOUR, n, o);
const after = (n, o) => run(AT + HOUR, n, o);
const impact = (sessions, { row = fix(), rows = [row], complete = true, calls = [], now = NOW } = {}) =>
  computeImpact(row, rows, { data: { sessions, complete, pending: complete ? 0 : 3 }, calls, now });
const measure = (i, key) => i.measures.find((m) => m.key === key);

test("verdicts: the plan's examples", () => {
  const cheaper = impact([...before(10), ...after(9, { cost: 3 })]);
  assert.deepEqual([cheaper.verdict, cheaper.before.n, cheaper.after.n, cheaper.unit], ["helping", 10, 9, "sessions"]);
  assert.deepEqual([measure(cheaper, "cost_per_shipped").delta, measure(cheaper, "cost_per_shipped").material, measure(cheaper, "cost_per_shipped").good], [-1, true, true]);
  assert.deepEqual(cheaper.adoption, { onTarget: 9, total: 9 });
  assert.equal(cheaper.scope, "Code sessions that used reviewer");

  const worse = impact([...before(15), ...after(15, { ok: 12 })]);
  assert.equal(worse.verdict, "hurting");

  const few = impact([...before(10), ...after(5)]);
  assert.deepEqual([few.verdict, few.after.n, few.need], ["unclear", 5, 8]);
  assert.deepEqual([measure(few, "ship_rate").delta, measure(few, "ship_rate").afterCount], [null, { k: 5, n: 5 }]);

  const noBase = impact([...before(3), ...after(12)]);
  assert.equal(noBase.verdict, "no-baseline");
  assert.equal(measure(noBase, "ship_rate").before, null);
  assert.match(noBase.note, /3 of 8 sessions/);

  assert.equal(impact([...before(10), ...after(10)], { complete: false }).verdict, "scanning");
  assert.equal(computeImpact(fix(), [fix()], { data: null, calls: [], now: NOW }).verdict, "scanning");

  const mixed = impact([...before(16, { cost: 10 }), ...after(16, { ok: 10, cost: 3 })]);
  assert.deepEqual([mixed.verdict, mixed.flags.mixed], ["unclear", true]);
  assert.match(mixed.note, /^Mixed: cheaper, but fewer sessions shipped\./);

  // 25 points, but only two sessions apart.
  const small = impact([...before(8, { ok: 6 }), ...after(8, { ok: 4 })]);
  assert.equal(small.verdict, "unclear");
  assert.equal(measure(small, "ship_rate").material, false);
});

test("windows: started after, settled, previous and next change to the same thing, overlaps", () => {
  const base = [...before(10), ...after(10)];
  // Running across the change, ended under a day ago, or not code: counted nowhere.
  const excluded = [session(AT - HOUR, { end: AT + HOUR }), session(NOW - 2 * HOUR), session(AT + 50 * HOUR, { outcome: "no-code" })];
  const plain = impact([...base, ...excluded]);
  assert.deepEqual([plain.before.n, plain.after.n, plain.after.to], [10, 10, NOW - DAY]);

  const earlier = fix({ id: "c0", at: AT - 95 * HOUR, alias: { from: "haiku", to: "opus" } });
  const next = fix({ id: "c2", at: AT + 6 * HOUR });
  const other = { v: 1, id: "r1", at: AT + 2 * HOUR, kind: "rule", action: "apply", source: "mission", ref: "abc" };
  const cut = impact(base, { rows: [earlier, fix(), other, next] });
  assert.deepEqual([cut.before.from, cut.before.n], [earlier.at, 5], "the before-window starts at the previous change");
  assert.deepEqual([cut.after.to, cut.after.n, cut.flags.active], [next.at, 5, false]);
  assert.deepEqual([cut.flags.otherChanges, cut.flags.mixed], [1, true]);
  assert.match(cut.note, /next change/);

  const undo = fix({ id: "u1", at: AT + 4 * HOUR, action: "undo", undoOf: "c1" });
  const undone = impact(base, { rows: [fix(), undo] });
  assert.deepEqual([undone.after.n, undone.flags.otherChanges], [3, 0]);
  assert.match(undone.note, /while it was active/);
});

test("kinds: compared within the same kind, pooled only when none has enough", () => {
  const same = impact([...before(8), ...after(8), ...run(AT - 40 * HOUR, 5, { kind: "docs" }), ...run(AT + 20 * HOUR, 5, { kind: "docs" })]);
  assert.deepEqual([same.before.n, same.after.n, same.flags.pooled], [8, 8, false]);
  const pooled = impact([...before(5), ...run(AT - 40 * HOUR, 5, { kind: "docs" }), ...after(5), ...run(AT + 20 * HOUR, 5, { kind: "docs" })]);
  assert.deepEqual([pooled.before.n, pooled.after.n, pooled.flags.pooled], [10, 10, true]);
  assert.match(pooled.note, /pooled/);
});

test("codex profile not used, main-session rule, skill: never helping without evidence", () => {
  const codex = fix({ ref: "codex:light", fixKind: "codex-profile", group: "main", host: "Codex", alias: undefined, agentType: undefined, model: { from: null, to: "gpt-6.2-sol" } });
  const cx = (list) => list.map((s) => ({ ...s, host: "Codex", model: "gpt-6.3-astra" }));
  const unused = impact([...cx(before(10)), ...cx(after(9, { cost: 1 }))], { row: codex });
  assert.deepEqual([unused.verdict, unused.adoption], ["unclear", { onTarget: 0, total: 9 }]);
  assert.match(unused.note, /Not used yet/);

  const rule = fix({ ref: "rule:x", fixKind: "claude-rule", group: "main", agentType: "Explore", alias: { from: null, to: "sonnet" } });
  const asks = (list, subagents) => list.map((s) => ({ ...s, outcome: "no-code", model: "claude-opus-5-6", subagents }));
  const followed = impact([...asks(before(10), []), ...asks(after(10, { cost: 1 }), [{ type: "Explore", model: "claude-sonnet-5-6" }])], { row: rule });
  assert.equal(followed.verdict, "unclear");
  assert.deepEqual([measure(followed, "compliance").before, measure(followed, "compliance").after], [0, 1]);
  assert.equal(measure(followed, "ship_rate"), undefined);

  const skill = { v: 1, id: "s1", at: AT, kind: "skill", action: "create", source: "mission", ref: "notes" };
  const used = impact([...before(10), ...after(9, { skills: ["notes"] })], { row: skill });
  assert.deepEqual([used.verdict, measure(used, "uses").after, used.before.n, used.after.n], ["none", 9, 10, 9]);
});

// ---- dispatch rows ----
let pid = 0;
const call = (t, role, provider, outcome = "success", { ms = 20000, coordinator = "claude", session: s = "p" + ++pid } = {}) => ({
  v: 1,
  parents: { claude: s },
  pid: 1,
  role,
  provider,
  model: null,
  coordinator,
  outcome,
  start: new Date(t).toISOString(),
  end: new Date(t + ms).toISOString(),
});
const linked = (rows) => scoreRows(rows.map((r) => JSON.stringify(r)).join("\n"), 20000, { links: true });
const route = { v: 1, id: "rt", at: AT, kind: "route", action: "set", source: "mission", ref: "models.json", roles: ["review"] };

test("route changes are judged on requests, not attempts; young calls and temporary moves are left out", () => {
  const rows = [];
  // Before: 10 requests, 4 of them needing a second attempt.
  for (let i = 0; i < 10; i++) {
    const t = AT - (30 - i) * HOUR;
    if (i < 4) rows.push(call(t, "review", "codex", "quota", { session: "b" + i }), call(t + 60000, "review", "claude", "success", { session: "b" + i }));
    else rows.push(call(t, "review", "codex", "success", { session: "b" + i }));
  }
  for (let i = 0; i < 9; i++) rows.push(call(AT + (i + 1) * HOUR, "review", "claude"));
  rows.push(call(NOW - 60000, "review", "claude", "error"), call(AT + HOUR, "qa", "claude", "error"));
  const r = impact([], { row: route, calls: linked(rows) });
  assert.deepEqual([r.verdict, r.unit, r.before.n, r.after.n], ["helping", "calls", 10, 9]);
  assert.deepEqual([measure(r, "first_try_rate").before, measure(r, "first_try_rate").after, measure(r, "failed_attempts_per_call").delta], [0.6, 1, -0.4]);
  assert.match(r.note, /not measured for route changes\. Quota resets/);

  // A temporary move in the after-window: its calls don't count, and it gets counts only.
  const move = { v: 1, id: "m1", at: AT + 2 * HOUR - 1, kind: "auto", action: "apply", source: "auto", ref: "claude", roles: ["review"], until: AT + 5 * HOUR };
  const restore = { v: 1, id: "m2", at: AT + 4 * HOUR - 1, kind: "auto", action: "restore", source: "auto", ref: "claude", of: "m1", roles: ["review"] };
  const moved = impact([], { row: route, rows: [route, move, restore], calls: linked(rows) });
  assert.deepEqual([moved.after.n, moved.flags.otherChanges, moved.flags.active], [7, 1, true]);
  const counts = impact([], { row: move, rows: [route, move, restore], calls: linked(rows) });
  assert.deepEqual([counts.verdict, counts.duringMove], ["none", { requests: 2, worked: 2, quota: 0, errors: 0 }]);
});

test("one request with many failed attempts is not a trend", () => {
  const rows = [];
  for (let i = 0; i < 8; i++) rows.push(call(AT - (30 - i) * HOUR, "review", "codex", "success", { session: "b" + i }));
  for (let i = 0; i < 8; i++) rows.push(call(AT + (i + 1) * HOUR, "review", "codex", "success", { session: "a" + i }));
  for (let i = 0; i < 4; i++) rows.push(call(AT + 9 * HOUR + i * 1000, "review", "codex", "error", { session: "bad" }));
  rows.push(call(AT + 9 * HOUR + 5000, "review", "claude", "success", { session: "bad" }));
  const r = impact([], { row: route, calls: linked(rows) });
  assert.deepEqual([r.after.n, measure(r, "failed_attempts_per_call").material, r.verdict], [9, false, "unclear"]);
});

test("unpriced sessions are left out of the cost per shipped session", () => {
  const unpriced = (list) => list.map((s, i) => (i % 2 ? { ...s, cost: null } : s));
  const r = impact([...before(16), ...unpriced(after(16))]);
  const m = measure(r, "cost_per_shipped");
  assert.deepEqual([m.before, m.after, m.beforePriced, m.afterPriced, m.material], [4, 4, 16, 8, false]);
});

// ---- homes ----
const ADVISOR = `const fs = require("node:fs");
const roles = { review: [["codex", null], ["claude", "sonnet"], ["antigravity", null]], qa: [["codex", null], ["claude", "sonnet"]] };
let file = {};
try { file = JSON.parse(fs.readFileSync(process.env.FAKE_MODELS, "utf8")); } catch {}
const out = {};
for (const r of Object.keys(roles)) out[r] = { chain: file.roles?.[r]?.map((s) => [s.provider, s.model]) ?? roles[r], light: r === "qa" ? "always" : null };
console.log(JSON.stringify({ roles: out, coordinators: [], models_file: null }));
`;
const ENV = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "TEAM_MODELS_FILE", "TEAM_DISPATCH_LOG", "MISSION_SETTINGS_FILE", "MISSION_READONLY", "MISSION_ADVISOR", "MISSION_PYTHON", "FAKE_MODELS"];
function withHome(fn) {
  return async () => {
    const home = fs.mkdtempSync(join(tmpdir(), "mission-impact-"));
    const saved = ENV.map((k) => [k, process.env[k]]);
    for (const k of ENV) delete process.env[k];
    fs.writeFileSync(join(home, "advisor.cjs"), ADVISOR);
    fs.mkdirSync(join(home, ".config/agent-team"), { recursive: true });
    Object.assign(process.env, { MISSION_ADVISOR: join(home, "advisor.cjs"), MISSION_PYTHON: process.execPath, FAKE_MODELS: join(home, ".config/agent-team/models.json") });
    try {
      await fn(home);
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(home, { recursive: true, force: true });
    }
  };
}
const dispatches = (home, rows) => fs.writeFileSync(join(home, ".config/agent-team/dispatches.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
const load = (home, sessions, complete = true, now) => refreshSessions(home, { pass: async () => ({ sessions, scan: { complete, pending: complete ? 0 : 2 } }), now });
const files = (home) => fs.readdirSync(join(home, ".config/agent-team")).sort().map((f) => f + ":" + fs.readFileSync(join(home, ".config/agent-team", f), "utf8"));

test(
  "advisor health totals all roles, with the median over every call",
  withHome(async (home) => {
    assert.equal(advisorHealth(home).total, null);
    const t = Date.now() - 5 * HOUR;
    const at = (min, role, provider, outcome, ms, session) => call(t + min * 60000, role, provider, outcome, { session, coordinator: "claude", ms });
    dispatches(home, [
      at(0, "review", "codex", "quota", 500, "a"),
      at(1, "review", "antigravity", "success", 1000, "a"),
      at(2, "review", "codex", "success", 2000, "b"),
      at(3, "review", "codex", "success", 3000, "c"),
      at(4, "qa", "codex", "error", 500, "d"),
      at(5, "qa", "antigravity", "success", 100000, "d"),
      at(-40 * 24 * 60, "qa", "codex", "success", 1, "old"), // outside the window
    ]);
    const h = advisorHealth(home, { days: 30 });
    assert.deepEqual([h.roles.review.medianMs, h.roles.qa.medianMs], [2000, 100000]);
    assert.deepEqual(h.total, { requests: 4, firstTry: 2, fallbackUsed: 2, quota: 1, errors: 1, medianMs: 2500 });
  }),
);

// Codex ran out of quota four times on review; Claude took over each time.
const trouble = (coordinator = "claude", role = "review", now = Date.now()) =>
  Array.from({ length: 5 }, (_, i) => {
    const t = now - (i + 2) * HOUR;
    const o = { session: role + i, coordinator };
    return i < 4
      ? [call(t, role, "codex", "quota", { ...o, ms: 1000 }), call(t + 2000, role, "antigravity", "success", { ...o, ms: 40000 })]
      : [call(t, role, "codex", "success", { ...o, ms: 10000 })];
  }).flat();

test(
  "advisor health counts requests and attempts; a suggestion is offered and applied through saveModels",
  withHome(async (home) => {
    assert.equal(advisorHealth(home).status, "No advisor dispatches recorded yet.");
    dispatches(home, trouble());
    const h = advisorHealth(home, { days: 30 });
    const { providers, ...review } = h.roles.review;
    assert.deepEqual(review, { requests: 5, firstTry: 1, quota: 4, errors: 0, medianMs: 40000, fallbackUsed: 4 });
    assert.deepEqual(providers.map((p) => [p.provider, p.tried, p.worked, p.quota, p.medianMs]), [
      ["codex", 5, 1, 4, 10000],
      ["antigravity", 4, 4, 0, 40000],
    ]);
    const [s] = h.suggestions;
    // Claude is the coordinator, so it is skipped either way: moving it first still unseats Codex.
    assert.deepEqual([s.role, s.reason, s.calls, s.after.map((x) => x.provider)], ["review", "Codex hit its quota 4 times on review", 5, ["claude", "codex", "antigravity"]].map((x, i) => (i === 3 ? ["antigravity", "codex", "claude"] : x)));
    const sample = JSON.parse(fs.readFileSync(new URL("./fixtures/advisors-health.json", import.meta.url), "utf8"));
    assert.deepEqual(Object.keys(h), Object.keys(sample));
    assert.deepEqual(Object.keys(s), Object.keys(sample.suggestions[0]));

    assert.throws(() => applySuggestion(home, { id: s.id, base: "stale" }), { code: "stale" });
    assert.throws(() => applySuggestion(home, { id: "sug_nope" }), { code: "missing" });
    applyRoute(home, { provider: "codex" });
    assert.throws(() => applySuggestion(home, { id: s.id }), { code: "auto-route" });
    restoreRoute(home);
    const done = applySuggestion(home, { id: s.id, base: modelsHash(home) });
    assert.ok(done.ok && done.changeId);
    assert.deepEqual(JSON.parse(fs.readFileSync(modelsPath(home), "utf8")).roles.review, s.after);
    const row = readRows(home).at(-1);
    assert.deepEqual([row.source, row.ref, row.roles], ["suggestion", s.id, ["review"]]);
    assert.deepEqual(advisorHealth(home).suggestions, [], "codex is no longer tried first");
  }),
);

test("no suggestion when reordering would not change what is tried first", () => {
  const chain = { chain: [["codex", null], ["claude", "sonnet"]] };
  const routes = { roles: { review: chain, qa: { ...chain, light: "always" } } };
  const now = Date.now();
  // The coordinator is codex: its own provider is skipped, so codex is never tried.
  assert.deepEqual(suggest(linked(trouble("codex", "review", now)), routes, now), []);
  // Light roles try OpenCode first.
  assert.deepEqual(suggest(linked(trouble("claude", "qa", now)), routes, now), []);
  assert.equal(suggest(linked(trouble("antigravity", "review", now)), routes, now).length, 1);
});

const SENT = { notify: { desktop: false, ntfyUrl: "https://ntfy.sh/t" } };
async function notifier(home, sent) {
  const n = startNotifier({
    getItems: async () => checkIns(home, NOW),
    getSettings: () => normalize(SENT),
    intervalMs: 1e9,
    sender: async (x) => (sent.push(x.id), { ntfy: true }),
    onSent: (x) => markAnnounced(home, x),
  });
  await new Promise((r) => setImmediate(r));
  await n.tick();
  n.stop();
}

test(
  "check-ins: raised from cached figures, sent once across restarts, gone after Keep",
  withHome(async (home) => {
    appendRow(home, fix());
    assert.deepEqual(checkIns(home, NOW), [], "nothing without session figures, and no scan is started");
    assert.equal(sessionData(home), null);
    await load(home, [...before(15), ...after(15, { ok: 9 })]);

    const [item] = checkIns(home, NOW);
    assert.equal(item.changeKind, "fix");
    assert.deepEqual([item.id, item.kind, item.severity, item.change, item.t, item.announced], ["change:c1:hurting", "check-in", "warn", "c1", NOW, false]);
    assert.equal(item.title, "A recent change may be hurting");
    assert.equal(item.detail, "sonnet for reviewer subagents: ship rate 100% → 60% over 15 sessions.");
    assert.equal(checkIns(home, NOW + HOUR)[0].t, NOW, "the time the result was first reached");
    assert.ok(attention(home, NOW).items.some((x) => x.id === item.id));

    // Remote messages carry the generic title only; the switch is its own.
    assert.equal(remoteText(item), "Check-in: A recent change may be hurting");
    assert.deepEqual(pickNew([item], new Set(), normalize({})).length, 1, "problems are off by default, check-ins are not");
    assert.deepEqual(pickNew([item], new Set(), normalize({ notify: { checkIns: false } })), []);
    let title;
    await send(item, normalize({}), { runner: async (c) => ((title = c.env?.MC_TITLE ?? c.args.join(" ")), true) });
    assert.ok(!title.includes("Problem:"));

    const sent = [];
    await notifier(home, sent); // a result already waiting at start-up is still sent
    await notifier(home, sent); // and a restart does not send it again
    assert.deepEqual(sent, [item.id]);
    assert.equal(readRows(home).filter((r) => r.action === "announce").length, 1);
    assert.equal(checkIns(home, NOW)[0].announced, true, "the drawer item stays");

    keepChange(home, { id: "c1" });
    assert.deepEqual(checkIns(home, NOW), []);
    const rows = readRows(home);
    impactsFor(home, rows, { now: NOW });
    assert.equal(readRows(home).filter((r) => r.action === "snapshot").length, 1, "a kept change is snapshotted once");
    assert.equal(changeViews(home, readRows(home), { now: NOW })[0].impact.verdict, "hurting");
  }),
);

test(
  "a closed change keeps its figures after the logs are gone",
  withHome(async (home) => {
    appendRow(home, fix());
    appendRow(home, fix({ id: "u1", at: AT + 30 * HOUR, action: "undo", undoOf: "c1" }));
    await load(home, [...before(15), ...after(15, { ok: 9 })]);
    const first = impactsFor(home, readRows(home), { now: NOW }).get("c1");
    assert.equal(first.verdict, "hurting");
    const later = impactsFor(home, readRows(home), { now: NOW + 100 * DAY }).get("c1");
    assert.deepEqual(later, first);
    assert.equal(readRows(home).filter((r) => r.action === "snapshot").length, 1);
  }),
);

test(
  "a figure saved at Keep time doesn't replace the final one",
  withHome(async (home) => {
    appendRow(home, fix());
    const early = [...before(15), ...after(8)];
    await load(home, early);
    keepChange(home, { id: "c1" });
    impactsFor(home, readRows(home), { now: NOW });
    const snapshots = () => readRows(home).filter((r) => r.action === "snapshot");
    assert.deepEqual(snapshots().map((r) => [r.final, r.impact.after.n]), [[false, 8]]);

    appendRow(home, fix({ id: "u1", at: AT + 30 * HOUR, action: "undo", undoOf: "c1" }));
    // Past the cache's refresh interval.
    await load(home, [...before(15), ...after(15, { ok: 9 })], true, Date.now() + HOUR);
    const closed = impactsFor(home, readRows(home), { now: NOW }).get("c1");
    assert.deepEqual([closed.verdict, closed.after.n], ["hurting", 15]);
    assert.deepEqual(snapshots().map((r) => [r.final, r.impact.after.n]), [[false, 8], [true, 15]]);
    await load(home, [], true, Date.now() + 2 * HOUR);
    assert.deepEqual(impactsFor(home, readRows(home), { now: NOW + 100 * DAY }).get("c1"), closed);
  }),
);

test(
  "MISSION_READONLY: reading changes, health and attention writes nothing",
  withHome(async (home) => {
    appendRow(home, fix());
    appendRow(home, fix({ id: "u1", at: AT + 30 * HOUR, action: "undo", undoOf: "c1" }));
    appendRow(home, fix({ id: "c2", ref: "agent:docs", agentType: "docs", at: AT + HOUR }));
    fs.writeFileSync(modelsPath(home), '{"roles":{}}');
    fs.writeFileSync(join(home, ".config/agent-team/mission-learned.json"), "{}");
    dispatches(home, trouble());
    await load(home, [...before(15), ...after(15, { ok: 9 }), ...before(10, { subagents: [{ type: "docs", model: "x" }] }), ...run(AT + 2 * HOUR, 10, { ok: 0, subagents: [{ type: "docs", model: "claude-sonnet-5-6" }] })]);
    process.env.MISSION_READONLY = "1";
    const then = files(home);
    listChanges(home, { scan: false, now: NOW });
    advisorHealth(home);
    assert.ok(attention(home, NOW).items.some((x) => x.kind === "check-in"));
    markAnnounced(home, checkIns(home, NOW)[0]);
    assert.deepEqual(files(home), then);
    assert.ok(fs.existsSync(ledgerPath(home)));
  }),
);

test(
  "GET /changes reports the scan and measures only when there is something to measure",
  withHome(async (home) => {
    assert.deepEqual(listChanges(home).scan, { complete: true, left: 0 });
    assert.equal(sessionData(home), null, "no changes, no scan");
    appendRow(home, fix());
    const cached = listChanges(home, { scan: false });
    assert.deepEqual([cached.scan.complete, cached.changes[0].impact.verdict, sessionData(home)], [false, "scanning", null]);
    await load(home, [], false);
    assert.deepEqual(listChanges(home, { scan: false }).scan, { complete: false, left: 2 });
  }),
);
