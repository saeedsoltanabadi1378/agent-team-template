// The Changes timeline: the ledger rows as the dashboard shows them (with their impact),
// Keep, per-change Undo, the check-ins it raises and the one-time record of changes made
// before history was kept.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { MAKES, activeRow, appendRow, hashId, readOnly, readRows, readSeen, writeSeen } from "./ledger.mjs";
import { NEEDED, emptyImpact, impactsFor, needsSessions, refreshSessions, sessionData } from "./impact.mjs";
import { loadState, fixFromState, fixInPlace, fixMeta, undoFix, rememberFix, profileExtended } from "./model-fixes.mjs";
import { learnedEntry, ruleInPlace, ruleMeta, undoRule, ruleTargets } from "./rules.mjs";
import { modelsPath, modelsConflicts, undoModelsChange, recordExternalModels, snapshotModels, diffModels } from "./team.mjs";
import { routeState } from "./routes.mjs";
import { canUndoChange, undoAction } from "./knowledge-write.mjs";

const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};
const readText = (p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
};

// ---- backfill: changes that are active in the state files but have no history row ----
export function backfill(home = homedir()) {
  if (readOnly()) return 0;
  let added = 0;
  const rows = readRows(home);
  const ids = new Set(rows.map((r) => r.id));
  const add = (kind, ref, at, fields) => {
    if (!Number.isFinite(at) || activeRow(rows, kind, ref)) return;
    const id = hashId("b", kind, ref, at);
    if (ids.has(id)) return;
    const row = appendRow(home, { id, at, kind, action: "apply", source: "backfill", ref, ...fields }, { passive: true });
    if (row) {
      ids.add(id);
      rows.push(row);
      added++;
    }
  };
  try {
    for (const [ref, v] of Object.entries(loadState(home))) {
      const fix = fixFromState(home, ref);
      if (!fix || !fixInPlace(fix)) continue;
      add("fix", ref, v.at, fixMeta(fix, v.previous ?? null));
      rememberFix(home, ref, fix);
    }
  } catch {}
  try {
    const learned = readJson(join(home, ".config/agent-team/mission-learned.json")) || {};
    const targets = ruleTargets(home);
    for (const [ref, v] of Object.entries(learned)) {
      if (!v || typeof v.file !== "string" || !ruleInPlace(v)) continue;
      const target = v.target || targets.find((t) => t.file === v.file)?.id || (/AGENTS\.md$/i.test(v.file) ? "project-agents" : "project-claude");
      add("rule", ref, v.at, ruleMeta(v.file, target));
    }
  } catch {}
  try {
    const s = readJson(join(home, ".config/agent-team/mission-route.json"));
    if (s?.provider) {
      const roles = (s.changed || []).map((c) => c.role);
      const text = readText(modelsPath(home));
      // The chains are only known while the file is still the one the move wrote.
      const unchanged = text != null && createHash("sha256").update(text).digest("hex") === s.afterHash;
      const diff = unchanged ? diffModels(snapshotModels(s.before), snapshotModels(text)).diff.filter((d) => roles.includes(d.role)) : [];
      add("auto", s.provider, s.at, { provider: s.provider, until: s.until, roles, diff, afterHash: s.afterHash });
    }
  } catch {}
  return added;
}

// ---- view ----
// Can this change be undone right now? { canUndo, why }
function undoability(home, row, rows, route) {
  const no = (why) => ({ canUndo: false, why });
  if (row.kind === "skill") return no("Skills are not deleted from here.");
  if (row.kind === "auto") return no(null);
  if (row.kind === "project") return canUndoChange(home, row.id);
  if (row.kind === "route") {
    if (route) return no("Routes are temporarily moved. Restore them first.");
    if (row.before?.partial || row.after?.partial) return no("Not enough was recorded to undo this safely.");
    const conflicts = modelsConflicts(home, row);
    return conflicts.length ? no(`${conflicts.join(", ")} ${conflicts[0] === "models.json" ? "can't be read" : "changed since"}.`) : { canUndo: true, why: null };
  }
  if (activeRow(rows, row.kind, row.ref)?.id !== row.id) return no("Replaced by a later change.");
  const entry = row.kind === "fix" ? fixFromState(home, row.ref, row.alias?.to) : learnedEntry(home, row.ref);
  const inPlace = !!entry && (row.kind === "fix" ? fixInPlace(entry) : ruleInPlace(entry));
  if (inPlace && row.kind === "fix" && profileExtended(entry)) return no("Settings were added under [profiles.light].");
  return inPlace ? { canUndo: true, why: null } : no("Removed or changed by hand since.");
}

const COPY = ["id", "at", "kind", "action", "source", "ref", "fixKind", "group", "agentType", "host", "target", "skill", "hosts", "provider", "until", "alias", "model", "roles", "diff", "defaults", "undoOf", "of", "projectId", "what"];

export function changeViews(home, rows = readRows(home), { now = Date.now() } = {}) {
  const undone = new Map(); // id of the change -> time it was undone or restored
  const kept = new Map();
  const restores = new Map();
  for (const r of rows) {
    if (r.action === "undo" && r.undoOf) undone.set(r.undoOf, r.at);
    if ((r.action === "restore" || r.action === "restore-skipped") && r.of) {
      undone.set(r.of, r.at);
      restores.set(r.of, r.action === "restore" ? "restored" : "skipped");
    }
    if (r.action === "keep" && r.of && !kept.has(r.of)) kept.set(r.of, r.at);
  }
  const route = routeState(home);
  // Project knowledge changes have no session figures to measure.
  const impacts = impactsFor(home, rows.filter((r) => r.kind !== "project"), { now });
  return rows
    .filter((r) => r.action !== "keep" && r.action !== "announce" && r.action !== "snapshot")
    .map((r, i) => ({ r, i }))
    .sort((a, b) => b.r.at - a.r.at || b.i - a.i)
    .map(({ r }) => {
      const view = Object.fromEntries(COPY.filter((k) => r[k] != null).map((k) => [k, r[k]]));
      const makes = MAKES.has(r.action);
      const closedAt = undone.get(r.id);
      const { canUndo, why } = !makes || closedAt ? { canUndo: false, why: null } : undoability(home, r, rows, route);
      if (r.kind === "auto" && makes) {
        view.active = !closedAt && !!route && (route.changeId ? route.changeId === r.id : route.provider === r.provider);
        if (restores.has(r.id)) view.restore = restores.get(r.id);
      }
      // A move is restored, never "undone" from the timeline.
      if (closedAt) view[r.kind === "auto" ? "restoredAt" : "undoneAt"] = closedAt;
      if (kept.has(r.id)) view.keptAt = kept.get(r.id);
      view.canUndo = canUndo;
      if (why) view.why = why;
      view.impact = r.kind === "project" ? emptyImpact(r, "none", { active: makes && !closedAt }) : impacts.get(r.id);
      return view;
    });
}

// GET /changes. Reading also records what happened outside Mission Control (unless
// read-only). `scan: false` answers from what is cached without reading session logs.
export function listChanges(home = homedir(), { run, scan = true, now } = {}) {
  backfill(home);
  recordExternalModels(home, run);
  const rows = readRows(home);
  const needed = needsSessions(rows);
  if (scan && needed) refreshSessions(home);
  const data = sessionData(home);
  const status = !needed ? { complete: true, left: 0 } : { complete: !!data?.complete, left: data?.pending || 0 };
  return { scan: status, changes: changeViews(home, rows, { now }) };
}

// ---- check-ins: Needs-attention items once a result is in ----
const TITLES = { helping: "A recent change looks helpful", hurting: "A recent change may be hurting", unclear: "A recent change shows no clear difference" };
const MEASURE_NAMES = {
  cost_per_shipped: "cost per shipped session",
  cost_per_run: "cost per session",
  ship_rate: "ship rate",
  sideways_rate: "sessions that went sideways",
  errors_per_session: "errors per session",
  interrupts_per_session: "interruptions per session",
  compliance: "runs on the target model",
  first_try_rate: "first-try success",
  failed_attempts_per_call: "failed attempts per call",
  median_ms: "median time",
};
const shown = (v, unit) => (unit === "ratio" ? `${Math.round(v * 100)}%` : unit === "usd" ? `$${v.toFixed(2)}` : unit === "ms" ? `${Math.round(v / 1000)} s` : String(Math.round(v * 10) / 10));

// Built from ids and model names only.
function changeLabel(v) {
  if (v.kind === "project") return `Project knowledge: ${v.what}`;
  if (v.kind === "route") return `Route change for ${(v.roles || []).join(", ") || "default models"}`;
  if (v.kind === "rule") return `${v.source === "analysis" ? "Rule from analysis" : "Learned rule"} (${v.host}${v.target?.startsWith("project-") ? ", project" : ""})`;
  if (v.fixKind === "codex-profile") return `Light Codex profile on ${v.model?.to}`;
  if (v.group === "main") return `Code reading handed to ${v.alias?.to || "a smaller model"}`;
  return `${v.alias?.to || "Smaller model"} for ${v.agentType} subagents`;
}

function detail(v) {
  const list = v.impact.measures.filter((m) => m.before != null && m.after != null);
  // The ship rate says the most; otherwise whatever differs.
  const m = list.find((x) => x.material && x.key === "ship_rate") || list.find((x) => x.material) || list[0];
  const what = m ? `${MEASURE_NAMES[m.key]} ${shown(m.before, m.unit)} → ${shown(m.after, m.unit)} over ${v.impact.after.n} ${v.impact.unit}` : `${v.impact.after?.n ?? 0} ${v.impact.unit} since`;
  return `${changeLabel(v)}: ${what}.`;
}

const qualifies = (v) =>
  MAKES.has(v.action) &&
  !v.keptAt &&
  !v.undoneAt &&
  Object.hasOwn(TITLES, v.impact.verdict) &&
  (v.impact.verdict !== "unclear" || (v.impact.before?.n >= NEEDED && v.impact.after?.n >= NEEDED));

// Read from cached results only: never starts a session scan.
export function checkIns(home = homedir(), now = Date.now()) {
  const rows = readRows(home);
  if (!rows.length) return [];
  const announced = new Set(rows.filter((r) => r.action === "announce").map((r) => `change:${r.of}:${r.verdict}`));
  const times = readSeen(home).verdicts || {};
  const first = {};
  const items = changeViews(home, rows, { now })
    .filter(qualifies)
    .map((v) => {
      const id = `change:${v.id}:${v.impact.verdict}`;
      if (!times[id]) first[id] = now;
      return {
        id,
        kind: "check-in",
        changeKind: v.kind,
        severity: v.impact.verdict === "hurting" ? "warn" : "info",
        change: v.id,
        canUndo: v.canUndo,
        source: "Mission Control",
        t: times[id] || now,
        title: TITLES[v.impact.verdict],
        detail: detail(v),
        session: null,
        announced: announced.has(id),
      };
    });
  // When each result was first reached.
  if (Object.keys(first).length && !readOnly()) writeSeen(home, { verdicts: { ...times, ...first } });
  return items;
}

// Remember that a check-in was sent, so a restart does not send it again.
export function markAnnounced(home, item) {
  const rows = readRows(home);
  const row = rows.find((r) => r.id === item?.change);
  const verdict = String(item?.id || "").split(":").at(-1);
  if (!row || rows.some((r) => r.action === "announce" && r.of === row.id && r.verdict === verdict)) return;
  appendRow(home, { kind: row.kind, action: "announce", source: "mission", ref: row.ref, of: row.id, verdict }, { passive: true });
}

function findChange(home, id) {
  const rows = readRows(home);
  const row = rows.find((r) => r.id === id && r.action !== "keep" && r.action !== "announce" && r.action !== "snapshot");
  if (!row) throw fail("missing", "That change is no longer in the history. Reload the page.");
  const closed = rows.some((r) => (r.action === "undo" && r.undoOf === id) || ((r.action === "restore" || r.action === "restore-skipped") && r.of === id));
  return { rows, row, closed };
}

// POST /changes/undo. Nothing is changed or recorded when the current state differs.
export function undoChange(home = homedir(), { id, base } = {}, { run } = {}) {
  recordExternalModels(home, run);
  const { rows, row, closed } = findChange(home, id);
  if (!MAKES.has(row.action) || row.kind === "skill" || row.kind === "auto") throw fail("not-undoable", "This entry can't be undone here.");
  if (closed) throw fail("undone", "That change was already undone.");
  if (row.kind === "route") {
    if (routeState(home)) throw fail("auto-route", "Temporary routing is active; restore first.");
    const r = undoModelsChange(home, row, { base, run });
    return { ok: true, changeId: id, undoId: r.undoId, routing: r.routing };
  }
  if (row.kind === "project") {
    try {
      undoAction(home, id);
    } catch (e) {
      throw e.code === "edited" ? fail("conflict", e.message, { conflicts: [e.rel] }) : e;
    }
    return { ok: true, changeId: id, undoId: readRows(home).find((r) => r.undoOf === id)?.id ?? null };
  }
  const stale = () => fail("conflict", "This was changed since, so nothing was undone.", { conflicts: ["file"] });
  if (activeRow(rows, row.kind, row.ref)?.id !== row.id) throw stale();
  if (row.kind === "fix") {
    const fix = fixFromState(home, row.ref, row.alias?.to);
    if (!fix) throw stale();
    const r = undoFix(home, fix);
    return { ok: true, changeId: id, undoId: r.changeId };
  }
  if (!learnedEntry(home, row.ref)) throw stale();
  undoRule(home, row.ref);
  return { ok: true, changeId: id, undoId: readRows(home).find((r) => r.undoOf === id)?.id ?? null };
}

// POST /changes/keep: the user has seen the change and wants it to stay.
export function keepChange(home = homedir(), { id } = {}) {
  const { rows, row, closed } = findChange(home, id);
  if (!MAKES.has(row.action) || row.kind === "auto") throw fail("not-keepable", "This entry can't be kept.");
  if (closed) throw fail("undone", "That change was already undone.");
  const existing = rows.find((r) => r.action === "keep" && r.of === id);
  if (existing) return { ok: true, changeId: id, keptAt: existing.at };
  const kept = appendRow(home, { kind: row.kind, action: "keep", source: "mission", ref: row.ref, of: id });
  if (!kept) throw fail("unavailable", "Could not write the change history.");
  return { ok: true, changeId: id, keptAt: kept.at };
}
