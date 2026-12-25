// Pure: what came of each session's work, and outcome rates grouped by model, host,
// kind of task and skill. A session's outcome is one of:
//   merged     a commit it made is on the default branch, or it merged a PR
//   shipped    it committed, pushed or opened a PR (not known to be merged)
//   reverted   a commit it made was later reverted
//   tested     it edited code and its last test run passed, but nothing was committed
//   unfinished it edited code and neither committed nor ended on a passing test
//   no-code    it made no code edits (questions, research, reviews)
import { actionCommands, editedPaths, TESTS, DOCS_PATH, PLAN_FILE, MEMORY_FILE } from "./hints.mjs";

export const OUTCOMES = ["merged", "shipped", "reverted", "tested", "unfinished", "no-code"];
const GH_MERGE = /\bgh\s+pr\s+merge\b/;
const CHECK = /\b(eslint|ruff|tsc|mypy|npm(?:\.cmd)? run (?:build|lint|typecheck)|dotnet build|cargo (?:build|check|clippy)|go (?:build|vet))\b/i;

// Last test run's result and whether the session merged a PR itself.
export function sessionSignals(actions) {
  let lastTest = null;
  let mergedPr = false;
  let codeEdits = 0;
  for (const a of Array.isArray(actions) ? actions : []) {
    for (const cmd of actionCommands(a)) {
      if (TESTS.test(cmd) && a.ok !== null && a.ok !== undefined) lastTest = a.ok;
      if (GH_MERGE.test(cmd) && a.ok !== false) mergedPr = true;
    }
    if (/pull_request_merge/i.test(a?.tool || "") && a.ok !== false) mergedPr = true;
    for (const p of editedPaths(a)) if (!PLAN_FILE.test(p) && !MEMORY_FILE.test(p) && !DOCS_PATH.test(p)) codeEdits++;
  }
  return { lastTest, mergedPr, codeEdits };
}

// f: facets(); s: sessionSignals(); commits: [{ hash, onDefault, reverted }] made in the session.
export function outcomeOf(f, s, commits = []) {
  const edits = s?.codeEdits ?? Math.max(0, (f?.edits || 0) - (f?.docs || 0));
  const shippedCmd = (f?.commits || 0) + (f?.pushes || 0) + (f?.prs || 0) > 0;
  if (!edits && !shippedCmd && !commits.length) return "no-code";
  if (commits.some((c) => c.reverted)) return "reverted";
  if (s?.mergedPr || commits.some((c) => c.onDefault)) return "merged";
  if (shippedCmd || commits.length) return "shipped";
  if (s?.lastTest === true) return "tested";
  return "unfinished";
}

export function kindOf(f) {
  const edits = f?.edits || 0;
  if (!edits) return "other";
  if ((f.db || 0) > 0) return "database";
  if ((f.frontend || 0) * 2 >= edits) return "frontend";
  if ((f.docs || 0) * 2 >= edits) return "docs";
  return "code";
}

const shippedish = (o) => o === "merged" || o === "shipped";

// sessions: [{ outcome, cost, model, host, kind, skills: [] }]
function group(sessions, keyOf, { min = 2 } = {}) {
  const m = new Map();
  for (const s of sessions) {
    if (s.outcome === "no-code") continue;
    for (const k of [].concat(keyOf(s) || [])) {
      if (!k) continue;
      const g = m.get(k) || m.set(k, { key: k, sessions: 0, shipped: 0, merged: 0, reverted: 0, unfinished: 0, cost: 0, priced: 0 }).get(k);
      g.sessions++;
      if (shippedish(s.outcome)) g.shipped++;
      if (s.outcome === "merged") g.merged++;
      if (s.outcome === "reverted") g.reverted++;
      if (s.outcome === "unfinished") g.unfinished++;
      if (Number.isFinite(s.cost)) {
        g.cost += s.cost;
        g.priced++;
      }
    }
  }
  return [...m.values()]
    .filter((g) => g.sessions >= min)
    .map((g) => ({
      ...g,
      cost: Math.round(g.cost * 100) / 100,
      shipRate: g.sessions ? g.shipped / g.sessions : 0,
      costPerShipped: g.shipped && g.priced ? Math.round((g.cost / g.shipped) * 100) / 100 : null,
    }))
    .sort((a, b) => b.sessions - a.sessions);
}

export function outcomeSummary(sessions) {
  const list = Array.isArray(sessions) ? sessions : [];
  const counts = Object.fromEntries(OUTCOMES.map((o) => [o, 0]));
  let cost = 0,
    codeCost = 0;
  for (const s of list) {
    counts[s.outcome] = (counts[s.outcome] || 0) + 1;
    if (Number.isFinite(s.cost)) {
      cost += s.cost;
      if (s.outcome !== "no-code") codeCost += s.cost;
    }
  }
  const code = list.length - counts["no-code"];
  const shipped = counts.merged + counts.shipped;
  return {
    sessions: list.length,
    codeSessions: code,
    counts,
    shipped,
    shipRate: code ? shipped / code : 0,
    revertRate: shipped + counts.reverted ? counts.reverted / (shipped + counts.reverted) : 0,
    cost: Math.round(cost * 100) / 100,
    costPerShipped: shipped ? Math.round((codeCost / shipped) * 100) / 100 : null,
    byModel: group(list, (s) => s.model),
    byHost: group(list, (s) => s.host),
    byKind: group(list, (s) => s.kind),
    bySkill: group(list, (s) => s.skills, { min: 2 }),
  };
}

// ---- git: which commits fall inside a session, are they on the default branch, were they reverted ----
// log: [{ hash, t (ms), subject, body }] for --all; onDefault: Set of hashes on the default branch.
export function gitIndex(log, onDefault = new Set()) {
  const revertedHashes = new Set();
  const revertedSubjects = new Set();
  const defaultSubjects = [];
  for (const c of log) {
    for (const m of (c.body || "").matchAll(/This reverts commit ([0-9a-f]{7,40})/g)) revertedHashes.add(m[1]);
    const r = /^Revert "(.+)"$/.exec(c.subject || "");
    if (r) revertedSubjects.add(r[1]);
    if (onDefault.has(c.hash)) defaultSubjects.push(c.subject || "");
  }
  return { log, onDefault, revertedHashes, revertedSubjects, defaultSubjects };
}

export function sessionCommits(idx, start, end) {
  if (!idx || !Number.isFinite(start) || !Number.isFinite(end)) return [];
  const out = [];
  for (const c of idx.log) {
    if (c.t < start - 60e3 || c.t > end + 120e3) continue;
    if (/^Revert "/.test(c.subject || "")) continue;
    const reverted = [...idx.revertedHashes].some((h) => c.hash.startsWith(h)) || idx.revertedSubjects.has(c.subject);
    // Squash merges keep the PR title, which is usually the first commit's subject.
    const subject = (c.subject || "").trim();
    const squashed = subject.length >= 12 && idx.defaultSubjects.some((d) => d !== subject && d.startsWith(subject));
    out.push({ hash: c.hash, t: c.t, subject, onDefault: idx.onDefault.has(c.hash) || squashed, reverted });
  }
  return out;
}

export function parseGitLog(text) {
  const out = [];
  for (const rec of String(text || "").split("\x1e")) {
    const [hash, ct, subject, body] = rec.replace(/^\s+/, "").split("\x1f");
    if (!/^[0-9a-f]{40}$/.test(hash || "")) continue;
    out.push({ hash, t: Number(ct) * 1000, subject: subject || "", body: body || "" });
  }
  return out;
}

export const CHECK_COMMAND = CHECK;
