// What happened after a change: a before/after comparison of the sessions (fix, rule,
// skill) or advisor requests (route) it could affect. Associations only, never causes.
//
// Sessions come from one cached 90-day session pass, refreshed in the background at most
// every 10 minutes and only when there is a change to measure. Computing from the cached
// records is cheap, so /attention and the Report strip never start a scan.
import { createHash } from "node:crypto";
import { MAKES, appendRow } from "./ledger.mjs";
import { sessionPass } from "./report-data.mjs";
import { chains } from "./insights.mjs";
import { projectRoot } from "./rules.mjs";
import { linkedDispatches } from "./team.mjs";
import { normalizeModel } from "./usage.mjs";

export const NEEDED = 8;
const HOUR = 36e5;
const DAY = 864e5;
const SETTLED = DAY; // a session's outcome needs a day to arrive (merge, revert)
const CALL_SETTLED = HOUR;
const REFRESH = 10 * 60e3;
const EPS = 1e-9;

// ---- the cached session pass ----
const passes = new Map(); // home -> { value, at, running }
export const sessionData = (home) => passes.get(home)?.value ?? null;
export const needsSessions = (rows) => rows.some((r) => MAKES.has(r.action) && (r.kind === "fix" || r.kind === "rule" || r.kind === "skill"));

export function refreshSessions(home, { pass = sessionPass, now = Date.now() } = {}) {
  let e = passes.get(home);
  if (!e) passes.set(home, (e = { value: null, at: 0, running: null }));
  if (e.running) return e.running;
  // While logs are only partly read, each call may carry the scan on.
  if (e.value && now - e.at < (e.value.complete ? REFRESH : 4000)) return Promise.resolve(e.value);
  e.running = Promise.resolve()
    .then(() => pass(home, 90))
    .then(async (r) => {
      e.value = { sessions: await withProjects(r.sessions), complete: !!r.scan.complete, pending: r.scan.pending || 0 };
      e.at = Date.now();
      return e.value;
    })
    .catch(() => e.value)
    .finally(() => (e.running = null));
  return e.running;
}

// Which project each session ran in, for rules that apply to one project. Resolved here, in
// the background, so reading a result (/attention) never runs git.
async function withProjects(sessions) {
  const ids = new Map();
  for (const { cwd } of sessions) {
    if (!cwd || ids.has(cwd)) continue;
    const root = projectRoot(cwd);
    ids.set(cwd, root ? createHash("sha256").update(root).digest("hex").slice(0, 12) : null);
    await new Promise((r) => setImmediate(r));
  }
  return sessions.map((s) => (ids.get(s.cwd) ? { ...s, projectId: ids.get(s.cwd) } : s));
}

// ---- which changes share a subject, and when a change's effect window closes ----
function subjects(r) {
  if (r.kind === "route" || r.kind === "auto") return (r.roles || []).map((role) => "role:" + role);
  if (r.kind === "rule") return ["rule:" + r.ref];
  if (r.kind === "skill") return ["skill:" + r.ref];
  if (r.fixKind === "codex-profile") return ["codex-profile"];
  return [r.group === "main" ? "main" : "agent:" + (r.agentType || r.ref)];
}
const isChange = (r) => MAKES.has(r.action) || r.action === "undo";
const family = (r) => (r.kind === "route" ? "route" : r.kind === "auto" ? "auto" : "session");

export function windowOf(row, rows) {
  const mine = new Set(subjects(row));
  const undo = rows.find((r) => r.action === "undo" && r.undoOf === row.id) || null;
  let prevAt = null,
    nextAt = null;
  for (const r of rows) {
    if (r === row || r.id === row.id || r.undoOf === row.id || !isChange(r) || family(r) !== family(row)) continue;
    if (!subjects(r).some((s) => mine.has(s))) continue;
    if (r.at < row.at) prevAt = Math.max(prevAt ?? 0, r.at);
    else if (r.at > row.at) nextAt = Math.min(nextAt ?? Infinity, r.at);
  }
  const closeAt = Math.min(undo?.at ?? Infinity, nextAt ?? Infinity);
  return { prevAt, closeAt: Number.isFinite(closeAt) ? closeAt : null, undone: !!undo && undo.at <= (nextAt ?? Infinity) };
}

// ---- measures ----
const round = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);
const mean = (list, of) => (list.length ? list.reduce((n, x) => n + of(x), 0) / list.length : null);
const median = (xs) => {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const isCode = (s) => s.outcome !== "no-code";
const shipped = (s) => s.outcome === "merged" || s.outcome === "shipped";

// A rate differs materially by 15 points that also amount to at least 3 sessions/calls.
const rateGap = (b, a, B, A) => Math.abs(a - b) >= 0.15 - EPS && Math.abs(a - b) * Math.min(B.length, A.length) >= 3 - EPS;
const relativeGap = (b, a) => b > 0 && Math.abs(a - b) / b >= 0.2 - EPS;

// Unpriced sessions are left out of both sides of the division.
const priced = (l) => l.filter((s) => Number.isFinite(s.cost));
const rate = (test) => ({ unit: "ratio", value: (l) => (l.length ? l.filter(test).length / l.length : null), counts: (l) => ({ k: l.filter(test).length, n: l.length }), gap: rateGap });
const MEASURES = {
  cost_per_shipped: {
    unit: "usd",
    down: true,
    priced: (l) => priced(l).length,
    value: (l) => {
      const k = priced(l).filter(shipped).length;
      return k ? priced(l).reduce((n, s) => n + s.cost, 0) / k : null;
    },
    // Needs four priced, shipped sessions on each side. A difference that only repeats a ship rate
    // gap too small to count (sessions themselves cost the same) doesn't count either.
    gap: (b, a, B, A) => {
      if (priced(B).filter(shipped).length < 4 || priced(A).filter(shipped).length < 4 || !relativeGap(b, a)) return false;
      const share = (l) => l.filter(shipped).length / l.length;
      const perSession = MEASURES.cost_per_run.value;
      return rateGap(share(B), share(A), B, A) || (relativeGap(perSession(B), perSession(A)) && perSession(A) < perSession(B) === a < b);
    },
  },
  cost_per_run: { unit: "usd", down: true, priced: (l) => priced(l).length, value: (l) => mean(priced(l), (s) => s.cost), gap: relativeGap },
  ship_rate: rate(shipped),
  sideways_rate: { ...rate((s) => !!s.sideways), down: true },
  errors_per_session: { unit: "count", down: true, value: (l) => mean(l, (s) => s.errors || 0), gap: (b, a) => Math.abs(a - b) >= 1 && relativeGap(b, a) },
  interrupts_per_session: { unit: "count", down: true, value: (l) => mean(l, (s) => s.interrupts || 0), gap: (b, a) => Math.abs(a - b) >= 1 && relativeGap(b, a) },
  compliance: rate((s) => s.onTarget),
  first_try_rate: rate((c) => c.firstOk),
  failed_attempts_per_call: {
    unit: "count",
    down: true,
    value: (l) => mean(l, (c) => c.attempts - (c.ok ? 1 : 0)),
    // One request with many retries isn't a trend: the number of requests with any failed
    // attempt has to differ by 3 as well.
    gap: (b, a, B, A) => {
      const share = (l) => l.filter((c) => c.attempts > (c.ok ? 1 : 0)).length / l.length;
      return rateGap(b, a, B, A) && Math.abs(share(A) - share(B)) * Math.min(B.length, A.length) >= 3 - EPS;
    },
  },
  median_ms: { unit: "ms", down: true, value: (l) => median(l.filter((c) => c.ok && c.final.ms != null).map((c) => c.final.ms)), gap: relativeGap },
};

function measures(keys, before, after) {
  const small = before.length < NEEDED || after.length < NEEDED;
  return keys.map((key) => {
    const d = MEASURES[key];
    // With too little history only the figures after the change are shown.
    const b = before.length < NEEDED ? null : d.value(before);
    const a = d.value(after);
    const both = !small && b != null && a != null;
    const material = both && d.gap(b, a, before, after);
    return {
      key,
      unit: d.unit,
      before: round(b),
      after: round(a),
      delta: both ? round(a - b) : null,
      material,
      good: both && Math.abs(a - b) > EPS ? (d.down ? a < b : a > b) : null,
      ...(small && d.counts ? { beforeCount: d.counts(before), afterCount: d.counts(after) } : {}),
      ...(d.priced ? { beforePriced: d.priced(before), afterPriced: d.priced(after) } : {}),
    };
  });
}

const GOOD = { cost_per_shipped: "cheaper", ship_rate: "more sessions shipped", sideways_rate: "fewer sessions went sideways", first_try_rate: "more first tries worked", failed_attempts_per_call: "fewer failed attempts" };
const BAD = { cost_per_shipped: "more expensive", ship_rate: "fewer sessions shipped", sideways_rate: "more sessions went sideways", first_try_rate: "fewer first tries worked", failed_attempts_per_call: "more failed attempts" };

// Headline measures that agree give the verdict; disagreeing ones are "Mixed".
function judge(list, headline) {
  const heads = list.filter((m) => headline.includes(m.key) && m.material);
  const good = heads.filter((m) => m.good);
  const bad = heads.filter((m) => !m.good);
  if (good.length && bad.length) return { verdict: "unclear", mixed: true, note: `Mixed: ${GOOD[good[0].key]}, but ${BAD[bad[0].key]}.` };
  return { verdict: bad.length ? "hurting" : good.length ? "helping" : "unclear", mixed: false, note: null };
}

export function emptyImpact(row, verdict, { active = true } = {}) {
  return {
    verdict,
    unit: verdict === "none" ? null : row.kind === "route" ? "calls" : "sessions",
    scope: null,
    note: null,
    need: NEEDED,
    before: null,
    after: null,
    coverageFrom: null,
    measures: [],
    flags: { mixed: false, pooled: false, active, otherChanges: 0 },
    adoption: null,
    duringMove: null,
  };
}

const notes = (...parts) => parts.filter(Boolean).join(" ") || null;
const closedNote = (w) => (w.closeAt == null ? null : w.undone ? "Measured while it was active." : "Measured up to the next change to the same thing.");
const tooFew = (n, unit) => `Not enough history before this change (${n} of ${NEEDED} ${unit}).`;

// Other changes that fall inside either window, and whether one came the same day.
function overlaps(row, rows, from, to, sameFamily) {
  const others = rows.filter((r) => r.id !== row.id && r.undoOf !== row.id && isChange(r) && sameFamily(r));
  return {
    otherChanges: others.filter((r) => r.at > from && r.at < to).length,
    sameDay: others.some((r) => Math.abs(r.at - row.at) < DAY),
  };
}

// ---- session-based changes ----
const KIND_NAMES = { database: "Database", frontend: "Frontend", docs: "Docs", code: "Code", other: "Other" };
const listed = (xs) => (xs.length < 2 ? xs.join("") : xs.slice(0, -1).join(", ") + " and " + xs.at(-1));
const onModel = (model, alias) => !!alias && String(normalizeModel(model) || "").includes(alias);

function sessionImpact(row, rows, { data, now }) {
  const w = windowOf(row, rows);
  const active = w.closeAt == null;
  if (!data?.complete) return emptyImpact(row, "scanning", { active });
  const impact = emptyImpact(row, "unclear", { active });
  const settled = now - SETTLED;
  const closeAt = w.closeAt ?? Infinity;
  const coverage = data.sessions.length ? Math.min(...data.sessions.map((s) => s.start)) : null;
  const from = Math.min(row.at, Math.max(w.prevAt ?? 0, coverage ?? row.at));
  const to = Math.max(row.at, Math.min(closeAt, settled));
  const before = (pick) => data.sessions.filter((s) => pick(s) && s.start >= from && s.start < row.at && s.end < row.at && s.end <= settled);
  const after = (pick) => data.sessions.filter((s) => pick(s) && s.start >= row.at && s.start < closeAt && s.end <= settled);
  const window = (b, a) => ({ before: { n: b.length, from, to: row.at }, after: { n: a.length, from: row.at, to } });
  impact.coverageFrom = coverage;
  const over = overlaps(row, rows, from, to, (r) => family(r) === "session");
  impact.flags = { ...impact.flags, otherChanges: over.otherChanges, mixed: over.sameDay };

  const claude = (s) => s.host === "Claude Code";
  const codex = (s) => s.host === "Codex";
  const usedAgent = (s) => claude(s) && (s.subagents || []).some((x) => x.type === row.agentType);

  if (row.kind === "skill") {
    const used = after((s) => (s.skills || []).includes(row.ref) && isCode(s));
    const kinds = new Set(used.map((s) => s.kind));
    const base = before((s) => isCode(s) && kinds.has(s.kind) && !(s.skills || []).includes(row.ref));
    return {
      ...impact,
      verdict: "none",
      unit: null,
      scope: `Sessions that used ${row.ref}, against sessions of the same kind`,
      note: closedNote(w),
      ...window(base, used),
      measures: [
        { key: "uses", unit: "count", before: null, after: after((s) => (s.skills || []).includes(row.ref)).length, delta: null, material: false, good: null },
        ...measures(["ship_rate", "sideways_rate"], base, used),
      ],
    };
  }

  // The hand-off rule targets question sessions: they change no code, so only whether the
  // rule is followed can be measured.
  if (row.kind === "fix" && row.group === "main" && row.fixKind !== "codex-profile") {
    const target = (s) => claude(s) && /opus/.test(s.model || "") && !isCode(s);
    const mark = (list) => list.map((s) => ({ ...s, onTarget: (s.subagents || []).some((x) => x.type === "Explore" && onModel(x.model, row.alias?.to)) }));
    const b = mark(before(target));
    const a = mark(after(target));
    return {
      ...impact,
      verdict: b.length < NEEDED ? "no-baseline" : "unclear",
      scope: "Question sessions on Opus",
      note: notes(b.length < NEEDED ? tooFew(b.length, "sessions") : "These sessions change no code, so there is no ship rate to judge.", closedNote(w)),
      ...window(b, a),
      measures: measures(["compliance", "cost_per_run"], b, a),
      adoption: { onTarget: a.filter((s) => s.onTarget).length, total: a.length },
    };
  }

  let pickBefore, pickAfter, subject;
  if (row.kind === "rule") {
    const host = row.host === "Codex" ? codex : claude;
    pickBefore = pickAfter = (s) => host(s) && (!row.project || s.projectId === row.project);
    subject = `${row.host || "Claude Code"} sessions${row.project ? " in the same project" : ""}`;
  } else if (row.fixKind === "codex-profile") {
    pickBefore = codex;
    const target = normalizeModel(row.model?.to);
    pickAfter = (s) => codex(s) && normalizeModel(s.model) === target;
    subject = `Codex sessions on ${row.model?.to}, against Codex sessions before`;
    const all = after(codex);
    impact.adoption = { onTarget: all.filter((s) => normalizeModel(s.model) === target).length, total: all.length };
  } else {
    pickBefore = pickAfter = usedAgent;
    subject = `sessions that used ${row.agentType}`;
    const runs = after(usedAgent).flatMap((s) => s.subagents.filter((x) => x.type === row.agentType));
    impact.adoption = { onTarget: runs.filter((x) => onModel(x.model, row.alias?.to)).length, total: runs.length };
  }

  // Compare within the same kind of task; pool the kinds only when none has enough.
  const allBefore = before((s) => pickBefore(s) && isCode(s));
  const allAfter = after((s) => pickAfter(s) && isCode(s));
  const count = (list, kind) => list.filter((s) => s.kind === kind).length;
  const kinds = [...new Set(allAfter.map((s) => s.kind))].filter((k) => count(allBefore, k) >= NEEDED && count(allAfter, k) >= NEEDED).sort();
  const b = kinds.length ? allBefore.filter((s) => kinds.includes(s.kind)) : allBefore;
  const a = kinds.length ? allAfter.filter((s) => kinds.includes(s.kind)) : allAfter;
  impact.flags.pooled = !kinds.length && b.length >= NEEDED && a.length >= NEEDED;
  if (row.fixKind === "codex-profile" || row.kind === "rule") impact.scope = subject;
  else impact.scope = kinds.length ? `${listed(kinds.map((k, i) => (i ? KIND_NAMES[k].toLowerCase() : KIND_NAMES[k])))} ${subject}` : "Sessions" + subject.slice("sessions".length);

  const rule = row.kind === "rule";
  Object.assign(impact, window(b, a));
  impact.measures = measures(rule ? ["sideways_rate", "interrupts_per_session", "cost_per_shipped", "ship_rate"] : ["cost_per_shipped", "ship_rate", "sideways_rate", "errors_per_session"], b, a);

  const unused = row.fixKind === "codex-profile" && impact.adoption.onTarget === 0;
  if (unused) return { ...impact, note: notes("Not used yet. Start Codex with `-p light`.", closedNote(w)) };
  if (b.length < NEEDED) return { ...impact, verdict: "no-baseline", note: notes(tooFew(b.length, "sessions"), closedNote(w)) };
  if (a.length < NEEDED) return { ...impact, note: closedNote(w) };
  const result = judge(impact.measures, rule ? ["sideways_rate", "cost_per_shipped", "ship_rate"] : ["cost_per_shipped", "ship_rate"]);
  // A change no run actually used can't be what helped.
  if (result.verdict === "helping" && impact.adoption?.total > 0 && impact.adoption.onTarget === 0)
    Object.assign(result, { verdict: "unclear", note: "No run used the target model yet." });
  impact.verdict = result.verdict;
  impact.flags.mixed ||= result.mixed;
  impact.note = notes(result.note, impact.flags.pooled ? "All kinds pooled; no single kind has 8 yet." : null, closedNote(w));
  return impact;
}

// ---- route changes: advisor requests (not attempts) of the changed roles ----
const movesFor = (rows, roles, now) =>
  rows
    .filter((r) => r.kind === "auto" && MAKES.has(r.action) && (r.roles || []).some((x) => roles.has(x)))
    .map((r) => [r.at, rows.find((x) => (x.action === "restore" || x.action === "restore-skipped") && x.of === r.id)?.at ?? Math.min(r.until ?? now, now), new Set(r.roles)]);

const requestsOf = (calls, roles) => chains(calls.filter((c) => roles.has(c.role)));

function routeImpact(row, rows, { calls, now }) {
  const w = windowOf(row, rows);
  const active = w.closeAt == null;
  const roles = new Set(row.roles || []);
  if (!roles.size) return { ...emptyImpact(row, "none", { active }), note: "Default models apply to every role, so this is not measured." };
  const impact = emptyImpact(row, "unclear", { active });
  const settled = now - CALL_SETTLED;
  const closeAt = w.closeAt ?? Infinity;
  const coverage = calls.length ? calls[0].t : null;
  const from = Math.min(row.at, Math.max(w.prevAt ?? 0, coverage ?? row.at));
  const to = Math.max(row.at, Math.min(closeAt, settled));
  // Calls made while routes were temporarily moved say nothing about either chain.
  const moves = movesFor(rows, roles, now);
  const list = requestsOf(calls, roles).filter((c) => c.start <= settled && !moves.some(([a, b, r]) => r.has(c.role) && c.start >= a && c.start < b));
  const before = list.filter((c) => c.start >= from && c.start < row.at);
  const after = list.filter((c) => c.start >= row.at && c.start < closeAt);
  const over = overlaps(row, rows, from, to, (r) => (family(r) === "route" || family(r) === "auto") && (r.roles || []).some((x) => roles.has(x)));
  Object.assign(impact, {
    scope: `Advisor calls for ${listed([...roles])}`,
    coverageFrom: coverage,
    before: { n: before.length, from, to: row.at },
    after: { n: after.length, from: row.at, to },
    measures: measures(["first_try_rate", "failed_attempts_per_call", "median_ms"], before, after),
    flags: { ...impact.flags, otherChanges: over.otherChanges, mixed: over.sameDay },
  });
  const quota = calls.filter((c) => roles.has(c.role) && c.outcome === "quota" && c.t >= from && c.t < row.at).length >= 4;
  const caveat = notes("Session cost and ship rate are not measured for route changes.", quota ? "Quota resets also change these numbers." : null);
  if (before.length < NEEDED) return { ...impact, verdict: "no-baseline", note: notes(tooFew(before.length, "calls"), caveat, closedNote(w)) };
  if (after.length < NEEDED) return { ...impact, note: notes(caveat, closedNote(w)) };
  const result = judge(impact.measures, ["first_try_rate", "failed_attempts_per_call"]);
  impact.verdict = result.verdict;
  impact.flags.mixed ||= result.mixed;
  impact.note = notes(result.note, caveat, closedNote(w));
  return impact;
}

// Temporary moves get counts only.
function moveImpact(row, rows, { calls, now }) {
  const end = rows.find((r) => (r.action === "restore" || r.action === "restore-skipped") && r.of === row.id)?.at ?? null;
  const roles = new Set(row.roles || []);
  const during = requestsOf(calls, roles).filter((c) => c.start >= row.at && c.start < (end ?? Math.min(row.until ?? now, now)));
  const attempts = calls.filter((c) => roles.has(c.role) && c.t >= row.at && c.t < (end ?? Math.min(row.until ?? now, now)));
  return {
    ...emptyImpact(row, "none", { active: end == null }),
    duringMove: {
      requests: during.length,
      worked: during.filter((c) => c.ok).length,
      quota: attempts.filter((c) => c.outcome === "quota").length,
      errors: attempts.filter((c) => c.outcome === "error" || c.outcome === "auth").length,
    },
  };
}

export function computeImpact(row, rows, { data = null, calls = [], now = Date.now() } = {}) {
  if (!MAKES.has(row.action)) return emptyImpact(row, "none", { active: false });
  const ctx = { data, calls, now };
  if (row.kind === "auto") return moveImpact(row, rows, ctx);
  if (row.kind === "route") return routeImpact(row, rows, ctx);
  return sessionImpact(row, rows, ctx);
}

// The impact of every change, kept in `snapshot` rows so it doesn't fade into "not enough
// history" once the logs behind it are gone. A `final` snapshot (the window has closed and
// settled) is what the change shows from then on; an interim one (a kept change) only
// stands in while today's figures are thinner than it.
export function impactsFor(home, rows, { now = Date.now() } = {}) {
  const ctx = { data: sessionData(home), calls: linkedDispatches(home), now };
  const finals = new Map();
  const interims = new Map();
  const kept = new Set();
  for (const r of rows) {
    if (r.action === "snapshot" && r.of && r.impact) (r.final ? finals : interims).set(r.of, r.impact);
    if (r.action === "keep" && r.of) kept.add(r.of);
  }
  const out = new Map();
  for (const row of rows) {
    if (row.action === "keep" || row.action === "announce" || row.action === "snapshot") continue;
    const w = MAKES.has(row.action) && row.kind !== "auto" ? windowOf(row, rows) : null;
    const final = !!w && w.closeAt != null && w.closeAt <= now - SETTLED;
    if (final && finals.has(row.id)) {
      out.set(row.id, finals.get(row.id));
      continue;
    }
    let impact = computeImpact(row, rows, ctx);
    const interim = interims.get(row.id);
    if (interim && impact.verdict !== "scanning" && (impact.verdict === "no-baseline" || (impact.after?.n ?? 0) < (interim.after?.n ?? 0)))
      impact = w?.closeAt == null ? interim : { ...interim, flags: { ...interim.flags, active: false } };
    const full = (impact.before?.n ?? 0) >= NEEDED && (impact.after?.n ?? 0) >= NEEDED;
    if (w && impact.verdict !== "scanning" && (final || (!interim && kept.has(row.id) && full)))
      appendRow(home, { kind: row.kind, action: "snapshot", source: "mission", ref: row.ref, of: row.id, final, impact }, { passive: true });
    out.set(row.id, impact);
  }
  return out;
}
