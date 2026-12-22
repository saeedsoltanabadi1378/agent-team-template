// Insights: findings computed only from data Mission Control already collects —
// one session's workflow (session insights) and the metadata-only advisor
// dispatch log (team insights). Findings are prompts to investigate, never
// verdicts, and each one cites the steps or numbers it is based on.
import { execution, actorKey, agentExchanges } from "./execution.mjs";

const MIN = 60000;
const DAY = 864e5;
const median = (xs) => {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const rate = (ok, n) => (n ? ok / n : null);
export const minutes = (ms) => {
  if (!Number.isFinite(ms)) return "—";
  if (ms < MIN) return Math.max(1, Math.round(ms / 1000)) + "s";
  const m = Math.round(ms / MIN);
  return m < 60 ? m + "m" : Math.floor(m / 60) + "h " + (m % 60) + "m";
};
const plural = (n, word, many = word + "s") => n + " " + (n === 1 ? word : many);
const CHECKS = new Set(["qa", "review", "verify"]);
// Going back to one of these after a later stage means work had to be redone.
const BUILD_STAGES = new Set(["plan", "research", "architecture", "design", "implement"]);
const WORK = new Set(["advisor", "worker", "delegation"]);

// Time covered by intervals, and how much of it ran one vs several at once.
export function concurrency(intervals) {
  const points = [];
  for (const { start, end } of intervals) if (end > start) points.push([start, 1], [end, -1]);
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let live = 0,
    peak = 0,
    prev = null,
    busy = 0,
    parallel = 0;
  for (const [t, d] of points) {
    if (prev !== null && live > 0) {
      busy += t - prev;
      if (live > 1) parallel += t - prev;
    }
    live += d;
    peak = Math.max(peak, live);
    prev = t;
  }
  return { peak, busy, parallel, serial: busy - parallel };
}

const name = (a) => (a?.name === "Unrecorded provider" ? "Provider not recorded" : a?.name || "Unknown");
const evidence = (node) => ({ id: node.id, t: node.step.t, label: node.step.label, stage: node.step.stage });

// ---------------------------------------------------------------- session ----
export function sessionInsights(workflow, usage = null) {
  const empty = { findings: [], agents: [], metrics: null, rework: null, communication: null };
  if (!workflow || !workflow.total) return empty;
  const { nodes, entries } = execution(workflow);
  const labels = Object.fromEntries(workflow.stages.map((s) => [s.id, s.label]));
  const lead = workflow.coordinator || { kind: "coordinator", name: "Coordinator" };
  const leadKey = actorKey(lead);

  const allTimes = nodes.flatMap((n) => [n.step.t, n.last.t, n.step.resultAt]).filter(Number.isFinite);
  const start = Math.min(...allTimes),
    end = Math.max(...allTimes),
    elapsed = Math.max(0, end - start);

  // Work handed to another agent: one item per dispatch.
  const work = nodes
    .filter((n) => n.to && WORK.has(n.step.communication))
    .map((n) => {
      const s = n.step;
      const done = n.returned ? s.resultAt : null;
      return {
        node: n,
        key: actorKey(n.to),
        agent: n.to,
        start: s.t,
        end: done,
        ms: done != null ? done - s.t : null,
        ok: s.ok,
        returned: n.returned,
        running: s.nativeStatus === "running",
        followup: !!s.followup,
        retry: n.action === "Retry",
        communication: s.communication,
        unacknowledged: s.communication === "worker" && n.returned && s.acknowledged === false,
        missing:
          ["advisor", "worker"].includes(s.communication) && !n.returned && !s.inferred && s.nativeStatus !== "running",
      };
    });

  // ---- per-agent performance ----
  const byAgent = new Map();
  for (const w of work) {
    const a = byAgent.get(w.key) || {
      key: w.key,
      kind: w.agent.kind,
      name: name(w.agent),
      model: w.agent.model || null,
      provider: w.agent.provider || null,
      dispatches: 0,
      followups: 0,
      results: 0,
      failed: 0,
      unacknowledged: 0,
      missing: 0,
      times: [],
      intervals: [],
      nodes: [],
    };
    a.dispatches++;
    if (w.followup) a.followups++;
    if (w.returned) a.results++;
    if (w.ok === false) a.failed++;
    if (w.unacknowledged) a.unacknowledged++;
    if (w.missing) a.missing++;
    if (w.ms != null) {
      a.times.push(w.ms);
      a.intervals.push({ start: w.start, end: w.end });
    }
    a.nodes.push(w.node);
    byAgent.set(w.key, a);
  }
  const agents = [...byAgent.values()]
    .map(({ times, intervals, nodes, ...a }) => {
      const busy = concurrency(intervals).busy;
      const decided = nodes.filter((n) => n.returned || n.step.ok === false);
      return {
        ...a,
        successRate: rate(decided.filter((n) => n.step.ok === true).length, decided.length),
        medianMs: median(times),
        longestMs: times.length ? Math.max(...times) : null,
        busyMs: busy,
        share: elapsed ? busy / elapsed : null,
        evidence: nodes.slice(-6).map(evidence),
      };
    })
    .sort((a, b) => b.busyMs - a.busyMs || b.dispatches - a.dispatches);

  // ---- bottlenecks ----
  const timed = work.filter((w) => w.ms != null).sort((a, b) => a.start - b.start);
  const flow = concurrency(timed.map((w) => ({ start: w.start, end: w.end })));
  const serialPairs = [];
  for (let i = 1; i < timed.length; i++) {
    const a = timed[i - 1],
      b = timed[i];
    const gap = b.start - a.end;
    // Started right after the previous result, for a different agent, and not a follow-up or retry.
    if (
      gap >= 0 &&
      gap <= 3 * MIN &&
      a.key !== b.key &&
      !b.followup &&
      !b.retry &&
      !timed.slice(0, i - 1).some((x) => x.end > b.start)
    )
      serialPairs.push([a, b]);
  }
  const longest = timed.slice().sort((a, b) => b.ms - a.ms)[0] || null;

  // ---- rework ----
  const passes = (workflow.flow || []).map((p) => ({ ...p, label: labels[p.stage] || p.stage }));
  const loops = (workflow.edges || [])
    .filter((e) => e.back && e.from !== "communication" && BUILD_STAGES.has(e.to))
    .map((e) => ({
      from: e.from,
      to: e.to,
      n: e.n,
      label: (labels[e.from] || e.from) + " → " + (labels[e.to] || e.to),
    }))
    .sort((a, b) => b.n - a.n);
  const failedChecks = nodes.filter((n) => CHECKS.has(n.step.stage) && (n.step.ok === false || n.last.ok === false));
  const checkPasses = passes.filter((p) => CHECKS.has(p.stage) && p.ok !== null);
  const lastCheck = checkPasses.at(-1) || null;
  const implementPasses = passes.filter((p) => p.stage === "implement").length;
  const rework = {
    loops,
    loopCount: loops.reduce((n, l) => n + l.n, 0),
    failedChecks: failedChecks.length,
    implementPasses,
    lastCheck: lastCheck ? { stage: lastCheck.stage, label: lastCheck.label, ok: lastCheck.ok } : null,
    sequence: passes.filter((p) => p.stage !== "communication").slice(-24),
  };

  // ---- communication ----
  const { exchanges } = agentExchanges(entries);
  const peer = exchanges.filter((e) => e.peer);
  const viaLead = exchanges.filter((e) => actorKey(e.from) === leadKey || actorKey(e.to) === leadKey);
  const kinds = {};
  for (const e of exchanges) kinds[e.action] = (kinds[e.action] || 0) + 1;
  const subagents = agents.filter((a) => a.kind === "subagent");
  const duplicates = [];
  const byBrief = new Map();
  for (const w of work) {
    const label = w.node.step.label || "";
    if (!/^Subagent: /.test(label)) continue;
    const k = label.toLowerCase().replace(/\s+/g, " ").trim();
    const list = byBrief.get(k) || [];
    list.push(w);
    byBrief.set(k, list);
  }
  for (const [, list] of byBrief) {
    const who = new Set(list.map((w) => w.key));
    if (list.length > 1)
      duplicates.push({
        label: list[0].node.step.label,
        n: list.length,
        agents: who.size,
        nodes: list.map((w) => w.node),
      });
  }
  const handoffs = nodes.filter((n) => n.step.communication === "handoff").length;
  const communication = {
    exchanges: exchanges.length,
    viaCoordinator: viaLead.length,
    hubShare: rate(viaLead.length, exchanges.length),
    peer: peer.length,
    handoffs,
    kinds,
    followups: work.filter((w) => w.followup).length,
    unacknowledged: work.filter((w) => w.unacknowledged).length,
    missing: work.filter((w) => w.missing).length,
    duplicates: duplicates.map(({ nodes, ...d }) => d),
  };

  // ---- findings ----
  const findings = [];
  const add = (f) => findings.push({ ...f, evidence: (f.evidence || []).slice(0, 6) });
  if (longest && elapsed > 0 && longest.ms >= 2 * MIN && longest.ms / elapsed >= 0.25)
    add({
      id: "longest-wait",
      category: "bottleneck",
      severity: "warn",
      title: `${name(longest.agent)} took ${minutes(longest.ms)} (${Math.round((longest.ms / elapsed) * 100)}% of the session)`,
      detail:
        "One assignment spanned a large part of the session. Check whether it could be split, given a narrower brief, or run alongside other work.",
      evidence: [evidence(longest.node)],
    });
  if (serialPairs.length)
    add({
      id: "serial",
      category: "bottleneck",
      severity: serialPairs.length >= 3 ? "warn" : "info",
      title: `${plural(serialPairs.length, "assignment")} started only after the previous agent returned`,
      detail:
        "These assignments went to different agents back to back. If the second didn't need the first one's result, they could have run in parallel.",
      evidence: serialPairs.flatMap(([a, b]) => [evidence(a.node), evidence(b.node)]),
    });
  if (timed.length >= 3 && flow.peak <= 1)
    add({
      id: "no-parallel",
      category: "bottleneck",
      severity: "info",
      title: `${timed.length} timed assignments ran strictly one at a time`,
      detail: `No two recorded assignments overlapped. Agents were busy for ${minutes(flow.busy)} of ${minutes(elapsed)}.`,
      evidence: timed.slice(0, 6).map((w) => evidence(w.node)),
    });
  if (subagents.length >= 2 && exchanges.length >= 4 && !peer.length)
    add({
      id: "hub",
      category: "communication",
      severity: "info",
      title: `All ${exchanges.length} exchanges went through the coordinator`,
      detail: `${plural(subagents.length, "subagent")} never messaged each other directly. Check whether related tasks could pass results directly instead of waiting on the coordinator.`,
      evidence: viaLead
        .slice(-6)
        .map((e) => ({ id: e.id, t: e.t, label: e.action + " · " + name(e.to), stage: e.stage })),
    });
  for (const a of agents.filter((x) => x.followups >= 1 && x.dispatches >= 2))
    add({
      id: "followups-" + a.key,
      category: "communication",
      severity: a.followups >= 2 ? "warn" : "info",
      title: `${a.name} needed ${plural(a.followups, "follow-up")} after the first assignment`,
      detail:
        "Repeated assignments to one agent can mean the first brief was incomplete. Compare the initial task with the follow-ups.",
      evidence: a.evidence,
    });
  if (communication.unacknowledged)
    add({
      id: "unacknowledged",
      category: "communication",
      severity: "warn",
      title: `${plural(communication.unacknowledged, "returned result")} never acknowledged`,
      detail:
        "These workers returned, but the coordinator didn't record reading the result. Check whether their output was used.",
      evidence: work.filter((w) => w.unacknowledged).map((w) => evidence(w.node)),
    });
  if (communication.missing)
    add({
      id: "missing",
      category: "communication",
      severity: "info",
      title: `${plural(communication.missing, "assignment")} with no recorded result`,
      detail:
        "The request was sent but no reply was recorded. It may have been abandoned or its result logged elsewhere.",
      evidence: work.filter((w) => w.missing).map((w) => evidence(w.node)),
    });
  for (const d of duplicates)
    add({
      id: "duplicate-" + d.label,
      category: "communication",
      severity: d.agents > 1 ? "warn" : "info",
      title: `“${d.label.replace(/^Subagent: /, "")}” was assigned ${d.n} times${d.agents > 1 ? " to different agents" : ""}`,
      detail: "Identical briefs may mean duplicated work. Check whether the earlier result could have been reused.",
      evidence: d.nodes.map(evidence),
    });
  const failedWork = work.filter((w) => w.ok === false && !w.retry && w.communication !== "advisor");
  if (failedWork.length)
    add({
      id: "failed-agents",
      category: "performance",
      severity: "risk",
      title: `${plural(failedWork.length, "delegated task")} failed`,
      detail:
        "Inspect the failing agent's activity before changing model routing. The cause may be the brief rather than the model.",
      evidence: failedWork.map((w) => evidence(w.node)),
    });
  const advisorFails = work.filter((w) => w.communication === "advisor" && w.ok === false);
  if (advisorFails.length) {
    const reasons = {};
    for (const w of advisorFails) {
      const r = (w.node.step.note || "error").toLowerCase();
      const k = /quota|limit/.test(r) ? "quota" : /auth/.test(r) ? "auth" : "error";
      reasons[k] = (reasons[k] || 0) + 1;
    }
    const retried = work.filter((w) => w.retry).length;
    add({
      id: "advisor-fails",
      category: "performance",
      severity: reasons.error ? "warn" : "info",
      title: `${plural(advisorFails.length, "advisor call")} failed (${Object.entries(reasons)
        .map(([k, n]) => k + " ×" + n)
        .join(", ")})`,
      detail: retried
        ? `${plural(retried, "retry", "retries")} followed. Quota failures waste wall-clock time — consider reordering the fallback chain.`
        : "No retry was recorded after the failure.",
      evidence: advisorFails.map((w) => evidence(w.node)),
    });
  }
  if (rework.loopCount)
    add({
      id: "rework",
      category: "rework",
      severity: rework.loopCount >= 2 ? "warn" : "info",
      title: `${plural(rework.loopCount, "rework loop")}: ${loops
        .slice(0, 3)
        .map((l) => l.label + (l.n > 1 ? " ×" + l.n : ""))
        .join(", ")}`,
      detail:
        "The session went back to an earlier stage. Frequent loops can point to gaps in developer instructions, task descriptions, or what QA checks first.",
      evidence: failedChecks.slice(-6).map(evidence),
    });
  if (failedChecks.length)
    add({
      id: "failed-checks",
      category: "rework",
      severity: lastCheck?.ok === false ? "risk" : failedChecks.length >= 2 ? "warn" : "info",
      title:
        lastCheck?.ok === false
          ? `Latest ${lastCheck.label.toLowerCase()} pass failed (${plural(failedChecks.length, "failed check")} total)`
          : `${plural(failedChecks.length, "check")} failed before the work passed`,
      detail:
        lastCheck?.ok === false
          ? "The session's most recent check did not pass. Confirm this was resolved before delivery."
          : "Tests, QA, or review caught problems that needed another implementation pass.",
      evidence: failedChecks.map(evidence),
    });
  for (const f of usageFindings(usage)) add(f);
  if (!findings.some((f) => f.severity !== "info") && work.length + nodes.length > 0)
    add({
      id: "healthy",
      category: "summary",
      severity: "good",
      title: "No failures, rework loops, or unacknowledged results",
      detail: "Nothing in this session's recorded workflow needs attention.",
    });
  const order = { risk: 0, warn: 1, info: 2, good: 3 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);

  return {
    findings,
    agents,
    rework,
    communication,
    metrics: {
      start,
      end,
      elapsed,
      steps: workflow.total,
      dispatches: work.length,
      agents: agents.length,
      busy: flow.busy,
      parallel: flow.parallel,
      serial: flow.serial,
      peak: flow.peak,
      timed: timed.length,
      coordinatorOnly: Math.max(0, elapsed - flow.busy),
    },
  };
}

// Cost findings from a session's token usage (usage-data.mjs shape).
export function usageFindings(usage) {
  const out = [];
  if (!usage?.total?.tokens) return out;
  const t = usage.total;
  const fmt = (x) => "$" + (x < 1 ? x.toFixed(2) : x.toFixed(1));
  const agents = (usage.agents || []).filter((a) => a.cost > 0);
  const top = agents[0];
  if (top && agents.length >= 2 && t.cost > 0 && top.cost / t.cost >= 0.5)
    out.push({
      id: "cost-concentration",
      category: "cost",
      severity: "info",
      title: `${top.key} accounts for ${Math.round((top.cost / t.cost) * 100)}% of this session's cost (${fmt(top.cost)} of ${fmt(t.cost)})`,
      detail:
        "Check whether its work could use a cheaper model or a narrower brief. Long contexts are re-read on every turn.",
    });
  const prompt = t.input + t.cacheWrite + t.cacheWrite1h + t.cacheRead;
  if (prompt >= 200000 && t.cacheShare != null && t.cacheShare < 0.5)
    out.push({
      id: "cache-miss",
      category: "cost",
      severity: "warn",
      title: `Only ${Math.round(t.cacheShare * 100)}% of prompt tokens were served from cache`,
      detail:
        "Cache reads cost a small fraction of fresh input. Restarts, model switches or long idle gaps break the cache.",
    });
  if (t.unpriced > 0)
    out.push({
      id: "unpriced",
      category: "cost",
      severity: "info",
      title: `${t.unpriced.toLocaleString()} tokens have no known price`,
      detail: "Add the model's rates to ~/.config/agent-team/prices.json to include them in the cost.",
    });
  return out;
}

// ------------------------------------------------------------------- team ----
// Rows come from team.mjs scoreRows(…, { links: true }).
const sessionOf = (r) =>
  Object.entries(r.parents || {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => k + ":" + v)
    .join("|") || "unlinked";

// A chain is one logical request: a dispatch plus the fallbacks that followed
// a failure for the same role in the same session within 15 minutes.
export function chains(rows) {
  const open = new Map();
  const out = [];
  for (const r of rows.slice().sort((a, b) => a.t - b.t)) {
    const k = sessionOf(r) + "\u0000" + r.role;
    const prev = open.get(k);
    const prevEnd = prev ? prev.end : 0;
    if (prev && prev.last.outcome !== "success" && r.t - prevEnd <= 15 * MIN) {
      prev.attempts.push(r);
      prev.last = r;
      prev.end = r.t + (r.ms || 0);
      continue;
    }
    const c = { session: sessionOf(r), role: r.role, start: r.t, attempts: [r], last: r, end: r.t + (r.ms || 0) };
    open.set(k, c);
    out.push(c);
  }
  return out.map((c) => ({
    session: c.session,
    role: c.role,
    start: c.start,
    attempts: c.attempts.length,
    firstOk: c.attempts[0].outcome === "success",
    ok: c.last.outcome === "success",
    ms: c.end - c.start,
    first: c.attempts[0],
    final: c.last,
  }));
}

function chainStats(list) {
  const n = list.length;
  return {
    n,
    firstTry: rate(list.filter((c) => c.firstOk).length, n),
    eventual: rate(list.filter((c) => c.ok).length, n),
    attempts: n ? list.reduce((s, c) => s + c.attempts, 0) / n : null,
    medianMs: median(list.filter((c) => c.ok).map((c) => c.ms)),
  };
}

function modelStats(rows) {
  const groups = new Map();
  for (const r of rows) {
    const k = r.provider + "\u0000" + (r.model || "");
    const g = groups.get(k) || {
      provider: r.provider,
      model: r.model,
      n: 0,
      success: 0,
      quota: 0,
      auth: 0,
      error: 0,
      times: [],
      last: 0,
      roles: new Set(),
    };
    g.n++;
    g[r.outcome in g ? r.outcome : "error"]++;
    if (r.outcome === "success" && r.ms != null) g.times.push(r.ms);
    g.last = Math.max(g.last, r.t);
    g.roles.add(r.role);
    groups.set(k, g);
  }
  return [...groups.values()]
    .map(({ times, roles, ...g }) => ({
      ...g,
      roles: [...roles].sort(),
      rate: rate(g.success, g.n),
      failRate: rate(g.n - g.success, g.n),
      medianMs: median(times),
      fallbacks: 0,
    }))
    .sort((a, b) => b.n - a.n);
}

// change points: { [skill]: number[] } — times the skill's instructions changed.
export function teamInsights(rows, { changes = {}, skillForRole = () => null, now = Date.now(), days = 90 } = {}) {
  const since = now - days * DAY;
  const recent = rows.filter((r) => r.t >= since);
  const all = chains(recent);

  // Per-model retry pressure: failed attempts that were followed by another attempt.
  const models = modelStats(recent);
  const retried = new Map();
  {
    const open = new Map();
    for (const r of recent.slice().sort((a, b) => a.t - b.t)) {
      const k = sessionOf(r) + "\u0000" + r.role;
      const prev = open.get(k);
      if (prev && prev.outcome !== "success" && r.t - (prev.t + (prev.ms || 0)) <= 15 * MIN) {
        const key = prev.provider + "\u0000" + (prev.model || "");
        retried.set(key, (retried.get(key) || 0) + 1);
      }
      open.set(k, r);
    }
    for (const m of models) m.fallbacks = retried.get(m.provider + "\u0000" + (m.model || "")) || 0;
  }

  // Roles: first-try vs eventual success, and how often a session repeats a role (rework proxy).
  const roleNames = [...new Set(all.map((c) => c.role))];
  const roles = roleNames
    .map((role) => {
      const list = all.filter((c) => c.role === role);
      const perSession = new Map();
      for (const c of list) perSession.set(c.session, (perSession.get(c.session) || 0) + 1);
      const sessions = [...perSession.values()];
      return {
        role,
        skill: skillForRole(role),
        ...chainStats(list),
        sessions: sessions.length,
        repeated: sessions.filter((n) => n > 1).length,
        roundsMedian: median(sessions),
      };
    })
    .sort((a, b) => b.n - a.n);

  // Weekly trend over the window.
  const weeks = [];
  for (let w = Math.ceil(days / 7) - 1; w >= 0; w--) {
    const from = now - (w + 1) * 7 * DAY,
      to = now - w * 7 * DAY;
    const list = all.filter((c) => c.start >= from && c.start < to);
    weeks.push({ from, to, ...chainStats(list) });
  }
  // Start the trend at the first week with data, keeping at least four weeks.
  const firstWeek = weeks.findIndex((w) => w.n > 0);
  weeks.splice(0, Math.min(firstWeek < 0 ? weeks.length - 4 : firstWeek, weeks.length - 4));

  // Skill effectiveness: compare requests before and after each change to a role's skill.
  const skills = [];
  for (const role of roles) {
    const skill = role.skill;
    if (!skill) continue;
    const times = (changes[skill] || []).filter(Number.isFinite).sort((a, b) => a - b);
    const list = all.filter((c) => c.role === role.role);
    const latest = times.filter((t) => t <= now).at(-1) || null;
    const periods = [];
    const bounds = times.filter((t) => t > since && t <= now);
    let from = since;
    for (const t of [...bounds, now + 1]) {
      const inside = list.filter((c) => c.start >= from && c.start < t);
      if (inside.length || from !== since) periods.push({ from, to: Math.min(t, now), ...chainStats(inside) });
      from = t;
    }
    let verdict = "no-change";
    let before = null,
      after = null;
    if (latest) {
      before = chainStats(list.filter((c) => c.start < latest && c.start >= latest - days * DAY));
      after = chainStats(list.filter((c) => c.start >= latest));
      if (before.n < 5 || after.n < 5) verdict = "insufficient";
      else {
        const delta = after.firstTry - before.firstTry;
        verdict = delta >= 0.1 ? "improved" : delta <= -0.1 ? "worse" : "similar";
      }
    } else verdict = "unchanged";
    skills.push({
      skill,
      role: role.role,
      latest,
      changes: times.length,
      before,
      after,
      verdict,
      periods: periods.slice(-6),
    });
  }

  const totals = chainStats(all);
  const findings = [];
  const add = (f) => findings.push(f);
  for (const m of models.filter((m) => m.n >= 5 && m.failRate >= 0.3))
    add({
      id: "model-" + m.provider + m.model,
      category: "performance",
      severity: m.failRate >= 0.5 ? "risk" : "warn",
      title: `${m.model || m.provider} failed ${Math.round(m.failRate * 100)}% of ${m.n} calls`,
      detail: `${m.quota} quota, ${m.auth} auth, ${m.error} errors. ${m.fallbacks ? plural(m.fallbacks, "failure") + " needed a fallback. " : ""}Consider moving it later in the fallback chain.`,
    });
  for (const r of roles.filter((r) => r.n >= 5 && r.firstTry != null && r.eventual - r.firstTry >= 0.2))
    add({
      id: "role-retry-" + r.role,
      category: "performance",
      severity: "warn",
      title: `${r.role}: ${Math.round(r.firstTry * 100)}% succeed on the first try, ${Math.round(r.eventual * 100)}% eventually`,
      detail: `Requests average ${r.attempts.toFixed(1)} attempts. The first provider in this role's chain is often unavailable.`,
    });
  for (const r of roles.filter((r) => r.sessions >= 3 && r.repeated / r.sessions >= 0.5 && CHECKS.has(r.role)))
    add({
      id: "role-repeat-" + r.role,
      category: "rework",
      severity: "info",
      title: `${r.role} ran more than once in ${r.repeated} of ${r.sessions} sessions`,
      detail:
        "Repeated review or QA rounds usually mean the first implementation missed something these checks look for.",
    });
  for (const s of skills.filter((s) => s.verdict === "improved" || s.verdict === "worse"))
    add({
      id: "skill-" + s.skill,
      category: "skills",
      severity: s.verdict === "worse" ? "warn" : "good",
      title: `${s.skill} first-try success ${s.verdict === "improved" ? "rose" : "fell"} from ${Math.round(s.before.firstTry * 100)}% to ${Math.round(s.after.firstTry * 100)}% after its last change`,
      detail: `Compared ${s.before.n} requests before with ${s.after.n} after. Provider availability also affects this, so check model failures for the same period.`,
    });
  const order = { risk: 0, warn: 1, info: 2, good: 3 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return { days, checked: now, calls: recent.length, totals, models, roles, weeks, skills, findings };
}
