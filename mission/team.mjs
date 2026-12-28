// Team-wide views that don't belong to one session: the advisor scoreboard
// (from the metadata-only dispatch log) and the effective routing (asked from
// advisor.py itself so the dashboard never keeps its own copy of the chains).
import fs from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { appendRow, hashId, readRows, readSeen, writeSeen, readOnly } from "./ledger.mjs";

const OUTCOMES = new Set(["success", "quota", "auth", "error"]);
const PROVIDERS = new Set(["antigravity", "claude", "codex", "opencode", "anthropic-api"]);
const word = (x, max = 80) =>
  typeof x === "string" && /^[\w./:@+-]{1,200}$/.test(x) ? x.slice(0, max) : null;
const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

export function dispatchLogPath(home = homedir()) {
  const v = process.env.TEAM_DISPATCH_LOG;
  if (v && /^(off|0|false|none)$/i.test(v)) return null;
  return v || join(home, ".config/agent-team/dispatches.jsonl");
}

// Compact, validated rows, newest last. Unknown values are dropped, never echoed.
export function scoreRows(text, limit = 5000, { links = false } = {}) {
  const rows = [];
  for (const raw of text.split("\n")) {
    const d = parse(raw);
    // "skipped" (provider out of usage) is not an attempt, so it isn't scored.
    if (!d || typeof d !== "object" || d.outcome === "skipped") continue;
    const t = Date.parse(d.start);
    const end = Date.parse(d.end);
    const provider = PROVIDERS.has(d.provider) ? d.provider : null;
    if (!provider || !Number.isFinite(t)) continue;
    rows.push({
      t,
      ms: Number.isFinite(end) && end >= t ? end - t : null,
      role: word(d.role, 40) || "unknown",
      provider,
      model: word(d.model),
      outcome: OUTCOMES.has(d.outcome) ? d.outcome : "error",
      coordinator: word(d.coordinator, 20),
      ...(links
        ? {
            parents: Object.fromEntries(
              Object.entries(d.parents && typeof d.parents === "object" ? d.parents : {})
                .map(([k, v]) => [word(k, 20), word(v, 120)])
                .filter(([k, v]) => k && v),
            ),
            ticket: word(d.ticket, 40),
          }
        : {}),
    });
  }
  rows.sort((a, b) => a.t - b.t);
  return rows.slice(-limit);
}

let linkCache = { key: "", rows: [] };
// Dispatch rows with their parent session ids, for request grouping (insights.mjs chains()).
export function linkedDispatches(home = homedir()) {
  try {
    const path = dispatchLogPath(home);
    const { mtimeMs, size } = fs.statSync(path);
    const key = path + ":" + mtimeMs + ":" + size;
    if (linkCache.key !== key) linkCache = { key, rows: scoreRows(fs.readFileSync(path, "utf8"), 20000, { links: true }) };
    return linkCache.rows;
  } catch {
    return [];
  }
}

let logCache = { key: "", rows: [] };
function scoreboard(home) {
  const path = dispatchLogPath(home);
  if (!path) return { rows: [], status: "disabled (TEAM_DISPATCH_LOG=off)" };
  if (!fs.existsSync(path)) return { rows: [], status: "no dispatches recorded yet" };
  const { mtimeMs, size } = fs.statSync(path);
  const key = path + ":" + mtimeMs + ":" + size;
  if (logCache.key !== key) logCache = { key, rows: scoreRows(fs.readFileSync(path, "utf8")) };
  return { rows: logCache.rows, status: null };
}

export function advisorPath(home = homedir()) {
  if (process.env.MISSION_ADVISOR) return process.env.MISSION_ADVISOR;
  const installed = join(home, ".agents/skills/team/scripts/advisor.py");
  if (fs.existsSync(installed)) return installed;
  return fileURLToPath(new URL("../skills/team/scripts/advisor.py", import.meta.url));
}

export function modelsPath(home = homedir()) {
  const explicit = (process.env.TEAM_MODELS_FILE || "").trim();
  return explicit ? explicit.replace(/^~(?=$|[\\/])/, home) : join(home, ".config/agent-team/models.json");
}

function cleanModel(value, label) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new Error(`${label} must be a string or empty`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^[\w./:@+-]{1,200}$/.test(trimmed)) {
    throw new Error(`${label} contains invalid characters`);
  }
  return trimmed;
}

const ROLE_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const SKILL_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const LIGHT_MODES = new Set(["never", "small", "always"]);
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

function cleanProvider(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !/^[\w.-]{1,60}$/.test(value.trim())) throw new Error("opencode_provider must be an OpenCode provider id such as nvidia or openrouter");
  return value.trim();
}

// Both the normal and the small-task chains may use any of these.
const CHAIN_PROVIDERS = new Set(["antigravity", "claude", "codex", "opencode"]);
function cleanChain(chain, label) {
  if (!Array.isArray(chain) || chain.length === 0 || chain.length > 12) {
    throw new Error(`${label} must have between 1 and 12 fallback entries`);
  }
  return chain.map((entry, idx) => {
    if (!isObj(entry)) throw new Error(`${label} step ${idx + 1} must be an object`);
    const provider = typeof entry.provider === "string" ? entry.provider.trim().toLowerCase() : "";
    if (!CHAIN_PROVIDERS.has(provider)) throw new Error(`${label} step ${idx + 1} has unsupported provider "${provider}"`);
    const step = { provider, model: cleanModel(entry.model, `${label} step ${idx + 1} model`) };
    // An OpenCode step may name its own OpenCode provider; without one it uses opencode_provider.
    const via = entry.opencode_provider;
    if (via != null && via !== "") {
      if (provider !== "opencode") throw new Error(`${label} step ${idx + 1}: only OpenCode steps take an OpenCode provider`);
      step.opencode_provider = cleanProvider(via);
    }
    return step;
  });
}

// Advisor roles added by the user: { role: { skill, task } }. The skill is an installed skill's folder name.
function cleanCustomRoles(value) {
  if (value === undefined || value === null) return undefined;
  if (!isObj(value)) throw new Error("custom_roles must be an object");
  const out = {};
  for (const [role, info] of Object.entries(value)) {
    if (!ROLE_RE.test(role)) throw new Error(`Invalid role name: ${role}`);
    if (!isObj(info)) throw new Error(`Custom role "${role}" must be an object`);
    const skill = typeof info.skill === "string" ? info.skill.trim() : "";
    if (!SKILL_RE.test(skill) || skill.length > 64) throw new Error(`Custom role "${role}" needs the folder name of an installed skill`);
    const task = typeof info.task === "string" ? info.task.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 400) : "";
    out[role] = task ? { skill, task } : { skill };
  }
  return out;
}

// Per-role small-task settings: { role: { small: never|small|always, small_chain: [...] } }.
function cleanRoleOptions(value) {
  if (value === undefined || value === null) return undefined;
  if (!isObj(value)) throw new Error("role_options must be an object");
  const out = {};
  for (const [role, opts] of Object.entries(value)) {
    if (!ROLE_RE.test(role)) throw new Error(`Invalid role name: ${role}`);
    if (!isObj(opts)) throw new Error(`role_options.${role} must be an object`);
    const o = {};
    if (opts.small != null && opts.small !== "") {
      if (!LIGHT_MODES.has(opts.small)) throw new Error(`role_options.${role}.small must be never, small or always`);
      o.small = opts.small;
    }
    if (opts.small_chain != null) o.small_chain = cleanChain(opts.small_chain, `Small-task chain of "${role}"`);
    if (Object.keys(o).length) out[role] = o;
  }
  return out;
}
const EXTRA_KEYS = { opencode_provider: cleanProvider, custom_roles: cleanCustomRoles, role_options: cleanRoleOptions };

export function validateModelsConfig(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Expected a JSON object");
  }
  const out = {
    codex_model: cleanModel(payload.codex_model, "codex_model"),
    opencode_model: cleanModel(payload.opencode_model, "opencode_model"),
    roles: {},
  };
  for (const [key, clean] of Object.entries(EXTRA_KEYS)) {
    const v = clean(payload[key]);
    if (v != null && !(isObj(v) && !Object.keys(v).length)) out[key] = v;
  }
  if (payload.roles !== undefined) {
    if (!payload.roles || typeof payload.roles !== "object" || Array.isArray(payload.roles)) {
      throw new Error("roles must be an object");
    }
    for (const [role, chain] of Object.entries(payload.roles)) {
      if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(role)) {
        throw new Error(`Invalid role name: ${role}`);
      }
      out.roles[role] = cleanChain(chain, `Role "${role}"`);
    }
  }
  return out;
}

// Keys a caller left out (setup, suggestions, auto-routing build only roles and defaults)
// keep their value from the current file, so custom roles and small-task settings survive.
function withExtras(payload, home) {
  if (!isObj(payload)) return payload;
  const current = parse(readText(modelsPath(home)) || "null");
  if (!isObj(current)) return payload;
  const out = { ...payload };
  for (const [key, clean] of Object.entries(EXTRA_KEYS))
    if (!Object.hasOwn(payload, key) && Object.hasOwn(current, key))
      try {
        clean(current[key]);
        out[key] = current[key];
      } catch {}
  return out;
}

// ---- history of models.json: snapshots, diffs, hand edits and per-change undo ----
const readText = (p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
};
const digest = (text) => (text == null ? "none" : createHash("sha256").update(text).digest("hex"));
// The state of models.json that a write is based on: "none" when there is no file.
export const modelsHash = (home = homedir()) => digest(readText(modelsPath(home)));

// Provider and model names only. A value that could be a path or free text marks the
// snapshot partial: it is left out, and that change can't be undone from history.
const NAME = /^[\w./:@+-]{1,200}$/;
const safeName = (v) => typeof v === "string" && NAME.test(v) && !/^([\\/~]|[A-Za-z]:[\\/])/.test(v);
const DEFAULT_KEYS = ["codex_model", "opencode_model", "opencode_provider"];
export function snapshotModels(text) {
  if (text == null) return null;
  const data = parse(text);
  if (!data || typeof data !== "object" || Array.isArray(data)) return { partial: true };
  const out = {};
  let partial = false;
  const model = (v) => (v == null || v === "" ? null : safeName(v) ? v : ((partial = true), null));
  for (const k of DEFAULT_KEYS) if (Object.hasOwn(data, k)) out[k] = model(data[k]);
  if (data.roles && typeof data.roles === "object" && !Array.isArray(data.roles)) {
    out.roles = {};
    for (const [role, chain] of Object.entries(data.roles)) {
      if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(role) || !Array.isArray(chain)) {
        partial = true;
        continue;
      }
      out.roles[role] = chain.map((s) => {
        const step = { provider: safeName(s?.provider) ? s.provider : ((partial = true), "unknown"), model: model(s?.model) };
        if (s?.opencode_provider != null) step.opencode_provider = model(s.opencode_provider);
        return step;
      });
    }
  }
  // Custom roles and small-task settings: names, chains and the role's one-line task only.
  for (const key of ["custom_roles", "role_options"])
    if (Object.hasOwn(data, key))
      try {
        const v = EXTRA_KEYS[key](data[key]);
        if (v && Object.keys(v).length) out[key] = v;
      } catch {
        partial = true;
      }
  if (partial) out.partial = true;
  return out;
}

const roleMeta = (snap, role) => {
  const custom = snap?.custom_roles?.[role] ?? null;
  const options = snap?.role_options?.[role] ?? null;
  return custom || options ? { custom, options } : null;
};

// advisor.py's effective chains, as { role: [{ provider, model }] }.
export function chainsOf(route) {
  const out = {};
  for (const [role, info] of Object.entries(route?.roles || {}))
    if (Array.isArray(info?.chain))
      out[role] = info.chain.filter((s) => safeName(s?.[0])).map(([provider, model, via]) => ({ provider, model: safeName(model) ? model : null, ...(safeName(via) ? { opencode_provider: via } : {}) }));
  return out;
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// Which roles and default models effectively differ between two snapshots. A role that
// is not in the file runs on advisor.py's built-in chain, taken from `chains`.
export function diffModels(before, after, chainsBefore = {}, chainsAfter = {}) {
  const roles = new Set();
  for (const s of [before, after]) for (const k of ["roles", "custom_roles", "role_options"]) Object.keys(s?.[k] || {}).forEach((r) => roles.add(r));
  const diff = [];
  for (const role of [...roles].sort()) {
    const b = before?.roles?.[role] ?? chainsBefore?.[role] ?? null;
    const a = after?.roles?.[role] ?? chainsAfter?.[role] ?? null;
    const mb = roleMeta(before, role), ma = roleMeta(after, role);
    if (!same(a, b) || !same(mb, ma)) diff.push({ role, before: b, after: a, ...(same(mb, ma) ? {} : { meta: { before: mb, after: ma } }) });
  }
  const defaults = DEFAULT_KEYS.filter((k) => !same(before?.[k], after?.[k])).map((key) => ({ key, from: before?.[key] ?? null, to: after?.[key] ?? null }));
  return { diff, defaults };
}

// The ledger row for a change to models.json, or null when nothing effectively changed.
function recordModels(home, { action, source, ref = "models.json", before, beforeHash, chainsBefore, chainsAfter, ...extra }, { id, at, passive = false } = {}) {
  const text = readText(modelsPath(home));
  const after = snapshotModels(text);
  const { diff, defaults } = diffModels(before, after, chainsBefore, chainsAfter);
  if (!diff.length && !defaults.length) return null;
  return appendRow(home, { id, at, kind: "route", action, source, ref, roles: diff.map((d) => d.role), diff, defaults, before, after, beforeHash, afterHash: digest(text), ...extra }, { passive });
}

// Remember what models.json looks like now, so a later hand edit can be told apart.
export function rememberModels(home, route) {
  const text = readText(modelsPath(home));
  writeSeen(home, { models: { hash: digest(text), snapshot: snapshotModels(text), chains: chainsOf(route) } });
}

// models.json changed without Mission Control (hand edit, another tool): record it once.
export function recordExternalModels(home = homedir(), run = spawnSync) {
  if (readOnly()) return null;
  try {
    const path = modelsPath(home);
    const text = readText(path);
    const hash = digest(text);
    const seen = readSeen(home).models;
    if (seen?.hash === hash) return null;
    // Half-saved or broken JSON: look again later.
    if (text != null && !parse(text)) return null;
    const route = routing(home, run);
    let row = null;
    if (seen) {
      const at = text == null ? Date.now() : Math.round(fs.statSync(path).mtimeMs);
      const id = hashId("x", "route", "models.json", seen.hash, hash, text == null ? "" : at);
      if (!readRows(home).some((r) => r.id === id))
        row = recordModels(
          home,
          { action: text == null ? "reset" : "set", source: "external", before: seen.snapshot, beforeHash: seen.hash, chainsBefore: seen.chains, chainsAfter: chainsOf(route) },
          { id, at, passive: true },
        );
    }
    rememberModels(home, route);
    return row;
  } catch {
    return null;
  }
}

function checkBase(home, base) {
  if (base && base !== modelsHash(home))
    throw Object.assign(new Error("models.json changed since this page loaded. Reload and try again."), { code: "stale", conflicts: ["models.json"] });
}

function writeAtomic(target, text) {
  fs.mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, target);
}

// Every write to models.json goes through here: check the base, note outside edits first,
// write, then record one row (unless the caller records its own).
function changeModels(home, run, { action, source = "mission", ref, log = true, base }, write) {
  checkBase(home, base);
  recordExternalModels(home, run);
  const text = readText(modelsPath(home));
  const chainsBefore = log ? chainsOf(routing(home, run)) : null;
  write(modelsPath(home));
  routeCache = { key: "", at: 0, value: null };
  const route = routing(home, run);
  const row = log ? recordModels(home, { action, source, ref, before: snapshotModels(text), beforeHash: digest(text), chainsBefore, chainsAfter: chainsOf(route) }) : null;
  rememberModels(home, route);
  return { route: { ...route, models_hash: modelsHash(home) }, changeId: row?.id ?? null };
}

export function saveModels(payload, home = homedir(), run = spawnSync, { source = "mission", ref, log = true, base } = {}) {
  const config = validateModelsConfig(withExtras(payload, home));
  const target = modelsPath(home);
  const r = changeModels(home, run, { action: "set", source, ref, log, base }, () => writeAtomic(target, JSON.stringify(config, null, 2) + "\n"));
  return { ok: true, models_file: target.replace(home, "~"), routing: r.route, changeId: r.changeId };
}

export function resetModels(home = homedir(), run = spawnSync, { source = "mission", ref, log = true, base } = {}) {
  const r = changeModels(home, run, { action: "reset", source, ref, log, base }, (target) => fs.rmSync(target, { force: true }));
  return { ok: true, models_file: null, routing: r.route, changeId: r.changeId };
}

// Roles and default models that no longer match what `row` left behind.
export function modelsConflicts(home, row) {
  // A half-edited file must never be written over.
  const text = readText(modelsPath(home));
  const data = text == null ? null : parse(text);
  if (text != null && (!data || typeof data !== "object" || Array.isArray(data))) return ["models.json"];
  const current = snapshotModels(text);
  return [
    ...(row.roles || []).filter((role) => !same(current?.roles?.[role], row.after?.roles?.[role]) || !same(roleMeta(current, role), roleMeta(row.after, role))),
    ...(row.defaults || []).map((d) => d.key).filter((k) => !same(current?.[k], row.after?.[k])),
  ];
}

// Put back only what one recorded change altered. Refuses when any of it changed since.
export function undoModelsChange(home, row, { base, run = spawnSync } = {}) {
  if (row.before?.partial || row.after?.partial)
    throw Object.assign(new Error("This change holds values that were not recorded, so it can't be undone here."), { code: "not-undoable" });
  checkBase(home, base);
  const conflicts = modelsConflicts(home, row);
  if (conflicts.length)
    throw Object.assign(new Error(`${conflicts.join(", ")} ${conflicts[0] === "models.json" ? "can't be read" : "changed since"}, so nothing was undone.`), { code: "conflict", conflicts });
  const target = modelsPath(home);
  const text = readText(target);
  let next = row.before; // nothing else changed: the earlier file as a whole (null = no file)
  if (digest(text) !== row.afterHash) {
    next = { ...(parse(text) || {}) };
    const roles = { ...(next.roles || {}) };
    for (const role of row.roles || []) {
      if (row.before?.roles?.[role]) roles[role] = row.before.roles[role];
      else delete roles[role];
      for (const key of ["custom_roles", "role_options"]) {
        const map = { ...(next[key] || {}) };
        if (row.before?.[key]?.[role]) map[role] = row.before[key][role];
        else delete map[role];
        if (Object.keys(map).length) next[key] = map;
        else delete next[key];
      }
    }
    next.roles = roles;
    for (const { key } of row.defaults || []) {
      if (row.before && Object.hasOwn(row.before, key)) next[key] = row.before[key];
      else delete next[key];
    }
    if (!row.before && !Object.keys(roles).length && DEFAULT_KEYS.every((k) => !next[k])) next = null;
  }
  const chainsBefore = chainsOf(routing(home, run));
  if (next == null) fs.rmSync(target, { force: true });
  else writeAtomic(target, JSON.stringify(next, null, 2) + "\n");
  routeCache = { key: "", at: 0, value: null };
  const route = routing(home, run);
  const undo = recordModels(home, { action: "undo", source: "mission", before: snapshotModels(text), beforeHash: digest(text), chainsBefore, chainsAfter: chainsOf(route), undoOf: row.id });
  rememberModels(home, route);
  return { undoId: undo?.id ?? null, routing: { ...route, models_hash: modelsHash(home) } };
}

const mtime = (p) => {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
};
let routeCache = { key: "", at: 0, value: null };
export function routing(home = homedir(), run = spawnSync) {
  const advisor = advisorPath(home);
  const models = modelsPath(home);
  const codexCfg = join(process.env.CODEX_HOME || join(home, ".codex"), "config.toml");
  const key = [advisor, mtime(advisor), models, mtime(models), mtime(codexCfg)].join("|");
  // Re-ask when a file changes, and at most once a minute otherwise (env changes).
  if (routeCache.key === key && Date.now() - routeCache.at < 60000) return routeCache.value;
  const python = process.env.MISSION_PYTHON || (process.platform === "win32" ? "python" : "python3");
  let value;
  const r = run(python, [advisor, "--routing-json"], {
    encoding: "utf8",
    timeout: 15000,
    windowsHide: true,
    env: { ...process.env, TEAM_DISPATCH_LOG: "off" },
  });
  const warnings = String(r.stderr || "")
    .split(/\r?\n/)
    .filter((l) => /^warning:/.test(l))
    .map((l) => l.replace(home, "~").slice(0, 300));
  const data = r.status === 0 ? parse(String(r.stdout || "").trim()) : null;
  if (data && typeof data.roles === "object") {
    value = { ...data, warnings, error: null };
    if (value.models_file) value.models_file = value.models_file.replace(home, "~");
  } else {
    value = {
      roles: {},
      coordinators: [],
      warnings,
      error: r.error
        ? `could not run ${python} (${r.error.code || r.error.message}); set MISSION_PYTHON`
        : `advisor.py --routing-json failed (exit ${r.status}); update the template and re-run install.py`,
    };
  }
  value.models_target = models.replace(home, "~");
  value.advisor = advisor.replace(home, "~");
  routeCache = { key, at: Date.now(), value };
  return value;
}

export function team(home = homedir()) {
  let board;
  try {
    board = scoreboard(home);
  } catch {
    board = { rows: [], status: "dispatch log unreadable" };
  }
  return { scoreboard: board, routing: { ...routing(home), models_hash: modelsHash(home) } };
}
