// Pure: did a session go sideways, where did it start, what did it cost, and what
// would have prevented it. Signals:
//   test-loop   3+ failing test or build runs in a row, with edits between them
//   churn       one file edited 8+ times
//   no-ship     spent a lot, edited code, and ended unfinished
//   interrupts  the user stopped the agent 2+ times
//   tool-errors 10+ failed tool calls, a quarter or more of all calls
import { actionCommands, editedPaths, TESTS, PLAN_FILE, MEMORY_FILE, DOCS_PATH } from "./hints.mjs";
import { CHECK_COMMAND } from "./outcomes.mjs";

export const LIMITS = { loop: 3, churn: 8, interrupts: 2, toolErrors: 10, toolErrorShare: 0.25, noShipCost: 5 };

const base = (p) => String(p || "").split("/").pop();

const PREVENT = {
  "test-loop": "Ask for a failing test that reproduces the bug first, then the fix. Or stop after the second failed run and ask for a plan.",
  churn: "Ask for a short plan before editing, or split the change into smaller tasks with one clear goal each.",
  "no-ship": "Give the task a clear finish line (a test that must pass, or 'commit when done') and break big asks into steps.",
  interrupts: "Say the constraints up front, and turn repeated corrections into rules (see Learned rules).",
  "tool-errors": "Check the agent's permissions and setup: many calls failed. A missing tool, path or sign-in is the usual cause.",
};

// s: { actions, cost, outcome, start, end, interrupts: [t] }
export function sideways(s, limits = LIMITS) {
  const actions = (Array.isArray(s?.actions) ? s.actions : []).filter((a) => a && Number.isFinite(a.t)).sort((a, b) => a.t - b.t);
  const signals = [];

  // Failing check streaks: failures in a row (edits in between are expected); a pass ends the streak.
  let streak = [],
    best = null,
    editsInStreak = 0;
  const close = (passed) => {
    if (streak.length >= limits.loop && editsInStreak > 0 && (!best || streak.length > best.runs.length)) best = { runs: streak, passed };
    streak = [];
    editsInStreak = 0;
  };
  for (const a of actions) {
    if (editedPaths(a).length && streak.length) editsInStreak++;
    const check = actionCommands(a).some((c) => TESTS.test(c) || CHECK_COMMAND.test(c));
    if (!check || a.ok === null || a.ok === undefined) continue;
    if (a.ok === false) streak.push(a);
    else close(true);
  }
  close(false);
  if (best)
    signals.push({
      kind: "test-loop",
      at: best.runs[0].t,
      title: `${best.runs.length} failing test runs in a row`,
      detail: best.passed ? "Tests passed in the end, after a long fix-and-retry loop." : "The loop never reached a passing run.",
      n: best.runs.length,
    });

  // Edit churn on one file.
  const perFile = new Map();
  for (const a of actions)
    for (const p of editedPaths(a)) {
      if (PLAN_FILE.test(p) || MEMORY_FILE.test(p) || DOCS_PATH.test(p)) continue;
      const e = perFile.get(p) || perFile.set(p, { n: 0, times: [] }).get(p);
      e.n++;
      e.times.push(a.t);
    }
  let top = null;
  for (const [p, e] of perFile) if (!top || e.n > top.n) top = { path: p, ...e };
  if (top && top.n >= limits.churn)
    signals.push({
      kind: "churn",
      // The churn starts where the file's edits begin to pile up: its 3rd edit.
      at: top.times[Math.min(2, top.times.length - 1)],
      title: `${base(top.path)} edited ${top.n} times`,
      detail: "The same file was changed over and over, a sign of trial and error.",
      n: top.n,
      file: base(top.path),
    });

  const interrupts = (Array.isArray(s?.interrupts) ? s.interrupts : []).filter(Number.isFinite).sort((a, b) => a - b);
  if (interrupts.length >= limits.interrupts)
    signals.push({ kind: "interrupts", at: interrupts[0], title: `Stopped by you ${interrupts.length} times`, detail: "You interrupted the agent mid-task more than once.", n: interrupts.length });

  const failed = actions.filter((a) => a.ok === false).length;
  if (failed >= limits.toolErrors && failed / Math.max(1, actions.length) >= limits.toolErrorShare) {
    const first = actions.find((a) => a.ok === false);
    signals.push({ kind: "tool-errors", at: first.t, title: `${failed} of ${actions.length} tool calls failed`, detail: "A large share of the agent's actions returned errors.", n: failed });
  }

  if (s?.outcome === "unfinished" && Number.isFinite(s.cost) && s.cost >= limits.noShipCost)
    signals.push({
      kind: "no-ship",
      at: Number.isFinite(s.start) ? s.start : actions[0]?.t ?? null,
      title: `$${s.cost.toFixed(2)} spent, nothing shipped`,
      detail: "Code was edited, but nothing was committed and the session did not end on a passing test.",
    });

  if (!signals.length) return null;
  for (const x of signals) x.prevent = PREVENT[x.kind];
  signals.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  // Where it went wrong: the earliest signal that marks a moment (no-ship marks the whole session).
  const turning = signals.find((x) => x.kind !== "no-ship") || signals[0];
  const start = Number.isFinite(s?.start) ? s.start : actions[0]?.t ?? null;
  const end = Number.isFinite(s?.end) ? s.end : actions.at(-1)?.t ?? null;
  const at = Number.isFinite(turning.at) ? turning.at : null;
  const after = at !== null && actions.length ? actions.filter((a) => a.t >= at).length / actions.length : null;
  return {
    signals,
    kinds: signals.map((x) => x.kind),
    wentWrongAt: at,
    minutesIn: at !== null && Number.isFinite(start) ? Math.max(0, Math.round((at - start) / 6e4)) : null,
    minutes: Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, Math.round((end - start) / 6e4)) : null,
    // Spend after the turning point, by share of actions taken after it. An estimate.
    costAfter: after !== null && Number.isFinite(s?.cost) ? Math.round(s.cost * after * 100) / 100 : null,
    prevent: turning.prevent,
  };
}
