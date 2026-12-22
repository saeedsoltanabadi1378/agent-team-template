// Team-wide views that don't belong to one session: the advisor scoreboard
// (from the metadata-only dispatch log) and the effective routing (asked from
// advisor.py itself so the dashboard never keeps its own copy of the chains).
import fs from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const OUTCOMES = new Set(["success", "quota", "auth", "error"]);
const PROVIDERS = new Set(["antigravity", "claude", "codex", "opencode", "anthropic-api"]);
const SUBSCRIPTION_PROVIDERS = new Set(["antigravity", "claude", "codex"]);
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
    if (!d || typeof d !== "object") continue;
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

export function validateModelsConfig(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Expected a JSON object");
  }
  const out = {
    codex_model: cleanModel(payload.codex_model, "codex_model"),
    opencode_model: cleanModel(payload.opencode_model, "opencode_model"),
    roles: {},
  };
  if (payload.roles !== undefined) {
    if (!payload.roles || typeof payload.roles !== "object" || Array.isArray(payload.roles)) {
      throw new Error("roles must be an object");
    }
    for (const [role, chain] of Object.entries(payload.roles)) {
      if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(role)) {
        throw new Error(`Invalid role name: ${role}`);
      }
      if (!Array.isArray(chain) || chain.length === 0 || chain.length > 12) {
        throw new Error(`Role "${role}" must have between 1 and 12 fallback entries`);
      }
      out.roles[role] = chain.map((entry, idx) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          throw new Error(`Role "${role}" step ${idx + 1} must be an object`);
        }
        const provider = typeof entry.provider === "string" ? entry.provider.trim().toLowerCase() : "";
        if (!SUBSCRIPTION_PROVIDERS.has(provider)) {
          throw new Error(`Role "${role}" step ${idx + 1} has unsupported provider "${provider}"`);
        }
        const model = cleanModel(entry.model, `Role "${role}" step ${idx + 1} model`);
        return { provider, model };
      });
    }
  }
  return out;
}

export function saveModels(payload, home = homedir(), run = spawnSync) {
  const config = validateModelsConfig(payload);
  const target = modelsPath(home);
  fs.mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, target);
  routeCache = { key: "", at: 0, value: null };
  return { ok: true, models_file: target.replace(home, "~"), routing: routing(home, run) };
}

export function resetModels(home = homedir(), run = spawnSync) {
  const target = modelsPath(home);
  if (fs.existsSync(target)) fs.rmSync(target, { force: true });
  routeCache = { key: "", at: 0, value: null };
  return { ok: true, models_file: null, routing: routing(home, run) };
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
  return { scoreboard: board, routing: routing(home) };
}
