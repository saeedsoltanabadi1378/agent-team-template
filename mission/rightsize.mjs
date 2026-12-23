// Model right-sizing: find agent runs (main sessions and subagents) that did
// light work on a top-tier model, and estimate what one tier down would cost.
// Pure functions; hints-data.mjs feeds them from the session logs.
import { PRICES, priceFor, cost, normalizeModel } from "./usage.mjs";
import { actionCommands } from "./hints.mjs";

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const SPAWN_TOOLS = /^(?:Agent|Task|spawn_agent)$|delegate_task$/;

// Thresholds for "light" work. Conservative on purpose: a wrong "use a smaller
// model" costs more (rework) than a missed saving.
export const LIMITS = {
  main: { edits: 3, files: 2, toolCalls: 25, output: 20000 },
  subagentRead: { toolCalls: 40 },
};

export function runMetrics(actions) {
  let toolCalls = 0,
    edits = 0,
    commands = 0,
    spawns = 0;
  const files = new Set();
  for (const a of Array.isArray(actions) ? actions : []) {
    if (!a || typeof a.tool !== "string") continue;
    toolCalls++;
    const input = a.input && typeof a.input === "object" ? a.input : {};
    if (EDIT_TOOLS.has(a.tool)) {
      edits++;
      const f = input.file_path || input.notebook_path;
      if (typeof f === "string") files.add(f.toLowerCase());
    } else if (a.tool === "apply_patch") {
      const text = [input.cmd, input.input, input.patch].find((x) => typeof x === "string") || "";
      const touched = [...text.matchAll(/\*\*\* (?:Update|Add|Delete) File: ([^\r\n]+)/g)];
      edits += Math.max(1, touched.length);
      for (const m of touched) files.add(m[1].trim().toLowerCase());
    } else if (SPAWN_TOOLS.test(a.tool)) {
      spawns++;
    }
    commands += actionCommands(a).length;
  }
  return { toolCalls, edits, files: files.size, commands, spawns };
}

// Price tier from the output price per million tokens.
export function tierOf(model, prices = PRICES) {
  const p = priceFor(model, prices);
  if (!p) return null;
  return p.output >= 20 ? "top" : p.output >= 5 ? "mid" : "small";
}

export const TARGETS = {
  anthropic: { top: "claude-sonnet-5-6", mid: "claude-haiku-5-5" },
  openai: { top: "gpt-6.2-sol" },
};
export const ALIAS = { "claude-sonnet-5-6": "sonnet", "claude-haiku-5-5": "haiku", "gpt-6.2-sol": "gpt-6.2-sol" };

// run: { kind: "main" | "subagent", model, usage, metrics, agentType? }
// Returns null, or { target, reason, current, next, saving }.
export function classify(run, prices = PRICES) {
  const model = normalizeModel(run?.model);
  const price = priceFor(model, prices);
  const m = run?.metrics;
  if (!price || !m || !run.usage) return null;
  const tier = tierOf(model, prices);
  const output = run.usage.output || 0;
  const smallEdit = m.edits <= LIMITS.main.edits && m.files <= LIMITS.main.files && m.toolCalls <= LIMITS.main.toolCalls;
  let step = null; // which tier to step down from
  let reason = "";
  if (run.kind === "main") {
    // A session that hands work to subagents needs its model for coordinating.
    if (m.spawns > 0 || tier !== "top" || !smallEdit || output > LIMITS.main.output) return null;
    step = "top";
    reason = m.edits ? `${m.edits} small edit${m.edits === 1 ? "" : "s"} in ${m.files || 1} file${m.files === 1 ? "" : "s"}` : "questions and reading only";
  } else {
    const readOnly = m.edits === 0 && m.toolCalls <= LIMITS.subagentRead.toolCalls;
    if (tier === "top" && (readOnly || smallEdit)) step = "top";
    else if (tier === "mid" && readOnly) step = "mid";
    else return null;
    reason = readOnly ? "read-only searching" : `${m.edits} small edit${m.edits === 1 ? "" : "s"}`;
  }
  const target = TARGETS[price.vendor]?.[step];
  if (!target || !priceFor(target, prices) || normalizeModel(target) === model) return null;
  const current = cost(run.usage, price);
  const next = cost(run.usage, priceFor(target, prices));
  if (current == null || next == null || current - next <= 0) return null;
  return { target, reason, current, next, saving: current - next };
}

const round = (x) => Math.round(x * 10000) / 10000;

export function aggregate(runs, prices = PRICES) {
  const totals = { runs: 0, priced: 0, spend: 0, light: 0, lightSpend: 0, lightNext: 0, saving: 0 };
  const main = new Map();
  const subs = new Map();
  const byKey = {};
  for (const run of Array.isArray(runs) ? runs : []) {
    totals.runs++;
    const model = normalizeModel(run.model);
    const price = priceFor(model, prices);
    if (!price || !run.usage) continue;
    const spend = cost(run.usage, price) || 0;
    totals.priced++;
    totals.spend += spend;
    const c = classify(run, prices);
    const isMain = run.kind === "main";
    const gk = isMain ? model : (run.agentType || "subagent") + "|" + model;
    const groups = isMain ? main : subs;
    let g = groups.get(gk);
    if (!g) {
      g = { model, agentType: isMain ? undefined : run.agentType || "subagent", runs: 0, spend: 0, light: 0, lightSpend: 0, saving: 0, target: null, examples: [] };
      groups.set(gk, g);
    }
    g.runs++;
    g.spend += spend;
    if (!c) continue;
    totals.light++;
    totals.lightSpend += c.current;
    totals.lightNext += c.next;
    totals.saving += c.saving;
    g.light++;
    g.lightSpend += c.current;
    g.saving += c.saving;
    g.target = c.target;
    const ex = { key: run.parentKey || run.key, title: run.title || null, source: run.source || "", reason: c.reason, cost: round(c.current), saving: round(c.saving), ...run.metrics };
    g.examples.push(ex);
    if (isMain) byKey[run.key] = { model, target: c.target, alias: ALIAS[c.target] || c.target, reason: c.reason, cost: round(c.current), saving: round(c.saving) };
  }
  const shape = (g) => ({
    ...g,
    alias: g.target ? ALIAS[g.target] || g.target : null,
    spend: round(g.spend),
    lightSpend: round(g.lightSpend),
    saving: round(g.saving),
    examples: g.examples.sort((a, b) => b.saving - a.saving).slice(0, 8),
    instruction:
      g.agentType && g.target
        ? `When you spawn ${g.agentType} subagents for ${g.examples.every((e) => !e.edits) ? "read-only searching" : "small, contained tasks"}, pass model: "${ALIAS[g.target] || g.target}".`
        : undefined,
  });
  const list = (m) =>
    [...m.values()]
      .filter((g) => g.light > 0)
      .map(shape)
      .sort((a, b) => b.saving - a.saving);
  for (const k of ["spend", "lightSpend", "lightNext", "saving"]) totals[k] = round(totals[k]);
  return { totals, main: list(main), subagents: list(subs), byKey };
}
