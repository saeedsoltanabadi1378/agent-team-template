// Server side of the Report: one pass over Claude Code and Codex session logs (shared
// caches with the skill and model scans) that adds what came of each session (outcome),
// sessions that went sideways, corrections the user keeps repeating, and usage-limit
// forecasts. Read-only, except the local `git log` it runs in repositories that a
// session committed to.
import { basename } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { discoverSessions, scanLogFile, readCodexTitles, skillHints, modelRightsize, agentTypeOf, MAX_SESSIONS } from "./hints-data.mjs";
import { facets } from "./hints.mjs";
import { claudeTitle } from "./sources.mjs";
import { scanFile, logFiles, prices as priceTable } from "./usage-data.mjs";
import { priceFor, cost as priceCost, normalizeModel, tokens } from "./usage.mjs";
import { sessionSignals, outcomeOf, kindOf, outcomeSummary, gitIndex, sessionCommits, parseGitLog } from "./outcomes.mjs";
import { sideways } from "./sideways.mjs";
import { correctionThemes } from "./corrections.mjs";
import { codexForecast, claudeForecast } from "./limits.mjs";
import { projectRoot, ruleTargets, learnedState } from "./rules.mjs";

const DAY = 864e5;
const HOUR = 36e5;
const TTL = 60e3;
const BYTE_CAP = 64 * 1024 * 1024;

// ---- cost of one log file, by model (a session counts whole if it was active in the window) ----
function fileCost(path, host, table) {
  const f = scanFile(path, host);
  if (!f) return { cost: 0, byModel: new Map(), priced: false, top: null };
  const byModel = new Map();
  const byTokens = new Map();
  let total = 0,
    priced = false;
  for (const b of f.buckets.values()) {
    const m = normalizeModel(b.model);
    if (!m) continue;
    byTokens.set(m, (byTokens.get(m) || 0) + tokens(b));
    const c = priceCost(b, priceFor(m, table));
    if (c === null) continue;
    priced = true;
    total += c;
    byModel.set(m, (byModel.get(m) || 0) + c);
  }
  let top = null;
  for (const [m, v] of byModel) if (!top || v > byModel.get(top)) top = m;
  if (!top) for (const [m, v] of byTokens) if (!top || v > byTokens.get(top)) top = m;
  return { cost: total, byModel, priced, top };
}

// ---- git, per repository, cached ----
const git = (cwd, args) => {
  try {
    const r = spawnSync("git", ["-c", "core.fsmonitor=false", "-C", cwd, ...args], { encoding: "utf8", timeout: 8000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : null;
  } catch {
    return null;
  }
};
const repoCache = new Map(); // root -> { at, idx }
function repoIndex(root, days) {
  const hit = repoCache.get(root);
  if (hit && Date.now() - hit.at < 5 * 60e3 && hit.days >= days) return hit.idx;
  const since = `--since=${days + 2}.days`;
  const log = parseGitLog(git(root, ["log", "--all", since, "-n", "4000", "--format=%H%x1f%ct%x1f%s%x1f%b%x1e"]));
  let branch = (git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]) || "").trim();
  if (!branch) for (const b of ["main", "master", "trunk"]) if (git(root, ["rev-parse", "--verify", "--quiet", b])) {
    branch = b;
    break;
  }
  const onDefault = new Set(branch ? (git(root, ["rev-list", since, "-n", "4000", branch]) || "").split(/\s+/).filter(Boolean) : []);
  const idx = gitIndex(log, onDefault);
  repoCache.set(root, { at: Date.now(), days, idx });
  if (repoCache.size > 64) repoCache.delete(repoCache.keys().next().value);
  return idx;
}

// ---- the session pass ----
const passCache = new Map(); // home, days, cap -> { at, promise }
export function sessionPass(home = homedir(), days = 30, { maxSessions = MAX_SESSIONS, fresh = false } = {}) {
  const key = home + "\0" + days + "\0" + maxSessions;
  const hit = passCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.promise;
  const promise = (async () => {
    const since = Date.now() - days * DAY;
    const found = discoverSessions(home, since, maxSessions);
    const codexNames = readCodexTitles(home);
    const { prices: table } = priceTable(home);
    const budget = { remaining: BYTE_CAP };
    const sessions = [];
    const messages = [];
    let pending = 0;
    for (const s of found) {
      const host = s.source === "Claude Code" ? "claude" : "codex";
      let main;
      try {
        main = await scanLogFile(s.path, s.size, budget);
      } catch {
        continue;
      }
      if (main.truncated) {
        pending++;
        continue;
      }
      const actions = main.actions.slice();
      let truncated = false;
      for (const sub of s.subagents) {
        try {
          const r = await scanLogFile(sub.path, sub.size, budget);
          if (r.truncated) truncated = true;
          for (const a of r.actions) actions.push({ ...a, sidechain: true });
        } catch {}
      }
      if (truncated) pending++;
      actions.sort((a, b) => (a?.t || 0) - (b?.t || 0));
      let label = null;
      try {
        if (s.source === "Claude Code") label = claudeTitle(s.path, s.size, s.mtimeMs);
        else {
          const ref = basename(s.path).match(/[a-f0-9-]{32,36}(?=\.jsonl$)/i)?.[0];
          label = (ref && codexNames.get(ref)) || null;
        }
      } catch {}

      const f = facets(actions, { source: s.source, typedSkills: main.typedSkills });
      const sig = sessionSignals(actions);
      const start = main.start ?? actions[0]?.t ?? s.mtimeMs;
      const end = Math.max(main.end ?? 0, actions.at(-1)?.t ?? 0) || s.mtimeMs;
      // Files are touched after the fact (titles, resumes); judge by the last real activity.
      if (end < since) continue;

      let commits = [];
      if ((f.commits || f.pushes) && main.cwd) {
        const root = projectRoot(main.cwd);
        if (root) commits = sessionCommits(repoIndex(root, days), start, end);
      }
      const outcome = outcomeOf(f, sig, commits);

      // Cost: the main log plus its subagents, priced per model.
      const c = fileCost(s.path, host, table);
      let total = c.cost;
      const byModel = new Map(c.byModel);
      const subagents = [];
      for (const sub of s.subagents) {
        const sc = fileCost(sub.path, "claude", table);
        total += sc.cost;
        subagents.push({ type: agentTypeOf(sub.path), model: sc.top });
        for (const [m, v] of sc.byModel) byModel.set(m, (byModel.get(m) || 0) + v);
      }
      const model = c.top;

      const rec = {
        key: s.key,
        title: label,
        host: s.source,
        project: main.cwd ? basename(main.cwd) : null,
        start,
        end,
        model,
        cost: c.priced || total > 0 ? Math.round(total * 100) / 100 : null,
        outcome,
        kind: kindOf(f),
        skills: [...new Set((f.used || []).map((x) => String(x).replace(/^.*:/, "")))],
        edits: sig.codeEdits,
        commits: commits.length || f.commits || 0,
        tests: f.tests || 0,
        lastTest: sig.lastTest,
        interrupts: main.interrupts.length,
        turns: main.userMsgs,
        // For change impact (impact.mjs). cwd stays in memory: no response includes it.
        errors: actions.filter((a) => a?.ok === false).length,
        subagents,
        cwd: main.cwd || null,
      };
      const sw = sideways({ actions, cost: rec.cost, outcome, start, end, interrupts: main.interrupts });
      if (sw) rec.sideways = sw;
      sessions.push(rec);
      for (const m of main.corrections) messages.push({ session: s.key, title: label, cwd: main.cwd, host: s.source, t: m.t, text: m.text });
      await new Promise((r) => setImmediate(r));
    }
    // capped: the read budget ran out (another pass reads on). clipped: older sessions were left out.
    return { days, found: found.length, sessions, messages, scan: { complete: pending === 0, pending }, capped: budget.remaining <= 0, clipped: found.length >= maxSessions };
  })();
  passCache.set(key, { at: Date.now(), promise });
  promise.then(
    (r) => {
      if (!r.scan.complete) passCache.set(key, { at: Date.now() - TTL + 4000, promise });
    },
    () => passCache.delete(key),
  );
  return promise;
}

// ---- usage-limit forecast ----
let forecastCache = { at: 0, home: "", promise: null };
export function forecast(home = homedir()) {
  if (forecastCache.promise && forecastCache.home === home && Date.now() - forecastCache.at < 30e3) return forecastCache.promise;
  const promise = (async () => {
    const now = Date.now();
    const { prices: table } = priceTable(home);
    const samples = [],
      hits = [],
      hourly = new Map();
    let n = 0;
    for (const file of logFiles(home, now - 30 * DAY)) {
      if (file.size > 1024 * 1024 * 1024) continue;
      let f;
      try {
        f = scanFile(file.path, file.host);
      } catch {
        continue;
      }
      if (!f) continue;
      if (file.host === "codex") for (const x of f.rateLimits) if (now - x.t < 8 * DAY) samples.push(x);
      if (file.host === "claude") {
        hits.push(...f.limitHits);
        for (const b of f.hours.values()) {
          if (b.hour * HOUR < now - 31 * DAY) continue;
          const c = priceCost(b, priceFor(b.model, table));
          if (c) hourly.set(b.hour, (hourly.get(b.hour) || 0) + c);
        }
      }
      if (++n % 20 === 0) await new Promise((r) => setImmediate(r));
    }
    return { at: now, forecasts: [...claudeForecast(hits, hourly, now), ...codexForecast(samples, now)] };
  })();
  forecastCache = { at: Date.now(), home, promise };
  promise.catch(() => (forecastCache = { at: 0, home: "", promise: null }));
  return promise;
}

// ---- the window before the current one, for the KPI deltas ----
// The oldest log each agent still has, by the name its sessions carry as `host`.
const AGENT_NAME = { claude: "Claude Code", codex: "Codex" };
function oldestLogs(home) {
  const out = {};
  for (const f of logFiles(home, 0)) {
    const agent = AGENT_NAME[f.host] || f.host;
    out[agent] = Math.min(out[agent] ?? Infinity, f.mtime);
  }
  return out;
}

// Figures for the sessions that ended in [start, end), defined as in the report's summary.
// null when there is too little to compare with, or when an agent in use since `end` has no
// log as old as `start`: its share of the earlier window is gone, so the delta would mislead.
export function previousFigures(sessions, { start, end, oldestLog }) {
  if (sessions.some((s) => s.end >= end && !(oldestLog[s.host] <= start))) return null;
  const list = sessions.filter((s) => s.end >= start && s.end < end);
  const { shipRate, costPerShipped, cost, codeSessions } = outcomeSummary(list);
  if (codeSessions < 5) return null;
  return { shipRate, costPerShipped, cost, sideways: list.filter((s) => s.sideways).length, codeSessions };
}

// Computed only when GET /report/previous asks: it needs a pass over twice the window.
const PREVIOUS_ROUNDS = 16; // of BYTE_CAP each
const previousCache = new Map(); // home, days -> { at, promise }
export function previousReport(home = homedir(), days = 30) {
  if (days !== 7 && days !== 30) return Promise.resolve({ days, previous: null });
  const key = home + "\0" + days;
  const hit = previousCache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.promise;
  const promise = (async () => {
    const end = Date.now() - days * DAY;
    const start = end - days * DAY;
    const oldestLog = oldestLogs(home);
    if (!Object.values(oldestLog).some((t) => t <= start)) return { days, previous: null }; // nothing that old: read nothing
    // Let the page's own pass finish first: both read the same logs.
    const current = await sessionPass(home, days);
    const opts = { maxSessions: 2 * MAX_SESSIONS };
    let pass = await sessionPass(home, days * 2, opts);
    for (let i = 1; i < PREVIOUS_ROUNDS && pass.capped; i++) pass = await sessionPass(home, days * 2, { ...opts, fresh: true });
    // A partly read window, on either side, would give a wrong delta: none is better.
    const partial = current.clipped || pass.capped || pass.clipped;
    return { days, previous: partial ? null : previousFigures(pass.sessions, { start, end, oldestLog }) };
  })();
  previousCache.set(key, { at: Date.now(), promise });
  promise.catch(() => previousCache.delete(key));
  return promise;
}

// ---- the Report ----
// One entry per session, oldest first: the spend ledger and the KPI sparklines.
export function ledgerOf(sessions) {
  return sessions
    .map((s) => ({ key: s.key, title: s.title || "", t: s.end, cost: s.cost ?? 0, outcome: s.outcome, sideways: !!s.sideways }))
    .sort((a, b) => a.t - b.t);
}

const SIDEWAYS_SHOWN = 20;
export async function report(home = homedir(), days = 30, { readMessages = false } = {}) {
  const [pass, fc, hints, rs] = await Promise.all([
    sessionPass(home, days),
    forecast(home).catch(() => ({ forecasts: [] })),
    skillHints(home, Math.max(days, 30)).catch(() => null),
    modelRightsize(home, days).catch(() => null),
  ]);
  const summary = outcomeSummary(pass.sessions);
  const wentSideways = pass.sessions.filter((s) => s.sideways).sort((a, b) => (b.sideways.costAfter ?? b.cost ?? 0) - (a.sideways.costAfter ?? a.cost ?? 0));
  const themes = correctionThemes(pass.messages);
  const tips = (hints?.items || []).filter((h) => h.rule !== "unused").slice(0, 3);
  const wasted = wentSideways.reduce((s, x) => s + (x.sideways.costAfter || 0), 0);
  return {
    days,
    generated: Date.now(),
    scan: { ...pass.scan, sessionsFound: pass.found },
    summary: {
      ...summary,
      sideways: wentSideways.length,
      sidewaysCost: Math.round(wasted * 100) / 100,
      interrupts: pass.sessions.reduce((s, x) => s + (x.interrupts || 0), 0),
      savings: rs?.totals?.saving != null ? Math.round(rs.totals.saving * 100) / 100 : null,
    },
    sideways: wentSideways.slice(0, SIDEWAYS_SHOWN).map((s) => ({
      key: s.key,
      title: s.title,
      host: s.host,
      project: s.project,
      model: s.model,
      cost: s.cost,
      outcome: s.outcome,
      start: s.start,
      ...s.sideways,
    })),
    tips: tips.map((h) => ({ id: h.id, title: h.title, detail: h.detail, skill: h.skill, instruction: h.instruction, sessions: h.sessionCount ?? h.sessions?.length ?? null })),
    forecasts: fc.forecasts,
    ledger: ledgerOf(pass.sessions),
    corrections: readMessages
      ? { enabled: true, themes: servedThemes(home, themes) }
      : { enabled: false, found: themes.length, repeated: themes.reduce((s, t) => s + t.times, 0) },
    recent: pass.sessions
      .filter((s) => s.outcome !== "no-code")
      .sort((a, b) => b.end - a.end)
      .slice(0, 12)
      .map(({ key, title, host, project, model, cost, outcome, end, edits, commits }) => ({ key, title, host, project, model, cost, outcome, end, edits, commits })),
  };
}

// Themes as the browser sees them: project name instead of a path, plus where each rule can go.
function servedThemes(home, themes) {
  const applied = learnedState(home);
  return themes.map(({ cwd, ...t }) => ({
    ...t,
    project: cwd ? basename(cwd) : null,
    targets: ruleTargets(home, cwd).map(({ file, ...x }) => x),
    applied: applied[t.id] || null,
  }));
}

// A theme (with its cwd) by id, for applying a rule; never served without readMessages.
export async function correctionTheme(home, days, id) {
  const pass = await sessionPass(home, days);
  return correctionThemes(pass.messages).find((t) => t.id === id) || null;
}

export function isWindow(v) {
  return [7, 30, 90].includes(Number(v)) ? Number(v) : 30;
}
export const __test = { fileCost, repoIndex };
