// Mission Control settings: ~/.config/agent-team/mission-settings.json.
// Everything that reads more than metadata or sends anything off this machine is off
// by default, except desktop notifications, which never leave the machine.
import fs from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";

export const DEFAULTS = Object.freeze({
  readMessages: false, // read your own messages locally to learn rules from repeated corrections
  notify: { desktop: true, needsYou: true, problems: false, forecasts: true, checkIns: true, ntfyUrl: "", webhookUrl: "" },
  autoRoute: false, // move advisor roles off a provider that is about to hit its limit, restore after reset
  setup: { completedAt: null, coordinator: null, mode: null }, // first-run setup (the Setup page)
  ai: {}, // per AI page: the provider and model last picked there ({ provider, model, opencode_provider })
});
// The pages that run AI, each remembering its own pick.
export const AI_PAGES = ["sessions", "skill-review", "skill-ideas", "skill-draft", "projects", "hints"];
const AI_PROVIDER_IDS = new Set(["claude", "codex", "opencode"]);
const MODEL_ID = /^[\w.:/@+-]{1,160}$/;
const VIA_ID = /^[\w.-]{1,60}$/;

// One page's pick, or null when it isn't a usable one.
export function aiPick(v) {
  if (!v || typeof v !== "object" || !AI_PROVIDER_IDS.has(v.provider)) return null;
  const model = typeof v.model === "string" ? v.model.trim() : "";
  const via = typeof v.opencode_provider === "string" ? v.opencode_provider.trim() : "";
  if (!MODEL_ID.test(model)) return null;
  const out = { provider: v.provider, model };
  if (v.provider === "opencode" && VIA_ID.test(via)) out.opencode_provider = via;
  return out;
}
const COORDINATORS = new Set(["claude", "codex", "antigravity", "opencode"]);
const SETUP_MODES = new Set(["full", "dashboard"]);

export const settingsPath = (home = homedir()) => process.env.MISSION_SETTINGS_FILE || join(home, ".config/agent-team/mission-settings.json");

const bool = (v, d) => (typeof v === "boolean" ? v : d);
function url(v, label) {
  if (v === undefined || v === null || v === "") return "";
  if (typeof v !== "string" || v.length > 500) throw Object.assign(new Error(`${label} must be a URL`), { code: "invalid" });
  let u;
  try {
    u = new URL(v.trim());
  } catch {
    throw Object.assign(new Error(`${label} must be a URL`), { code: "invalid" });
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname)))
    throw Object.assign(new Error(`${label} must start with https://`), { code: "invalid" });
  return u.toString();
}

export function normalize(raw, { strict = false } = {}) {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const n = r.notify && typeof r.notify === "object" ? r.notify : {};
  const d = DEFAULTS.notify;
  const su = r.setup && typeof r.setup === "object" ? r.setup : {};
  const safeUrl = (v, label) => {
    try {
      return url(v, label);
    } catch (e) {
      if (strict) throw e;
      return "";
    }
  };
  return {
    readMessages: bool(r.readMessages, DEFAULTS.readMessages),
    notify: {
      desktop: bool(n.desktop, d.desktop),
      needsYou: bool(n.needsYou, d.needsYou),
      problems: bool(n.problems, d.problems),
      forecasts: bool(n.forecasts, d.forecasts),
      checkIns: bool(n.checkIns, d.checkIns),
      ntfyUrl: safeUrl(n.ntfyUrl, "ntfy URL"),
      webhookUrl: safeUrl(n.webhookUrl, "Webhook URL"),
    },
    autoRoute: bool(r.autoRoute, DEFAULTS.autoRoute),
    setup: {
      completedAt: typeof su.completedAt === "string" && Number.isFinite(Date.parse(su.completedAt)) ? new Date(su.completedAt).toISOString() : null,
      coordinator: COORDINATORS.has(su.coordinator) ? su.coordinator : null,
      mode: SETUP_MODES.has(su.mode) ? su.mode : null,
    },
    ai: Object.fromEntries(AI_PAGES.map((page) => [page, aiPick(r.ai?.[page])]).filter(([, v]) => v)),
  };
}

let cache = { key: "", value: null };
export function loadSettings(home = homedir()) {
  const p = settingsPath(home);
  let key = "none";
  try {
    const st = fs.statSync(p);
    key = st.mtimeMs + ":" + st.size;
  } catch {}
  if (cache.key === p + key && cache.value) return cache.value;
  let raw = {};
  if (key !== "none")
    try {
      raw = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {}
  cache = { key: p + key, value: normalize(raw) };
  return cache.value;
}

// Merge a partial update into the saved settings. Throws { code: "invalid" } on bad input.
export function saveSettings(home = homedir(), patch = {}) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw Object.assign(new Error("Expected a JSON object"), { code: "invalid" });
  const cur = loadSettings(home);
  const next = normalize({ ...cur, ...patch, notify: { ...cur.notify, ...(patch.notify || {}) }, setup: { ...cur.setup, ...(patch.setup || {}) }, ai: { ...cur.ai, ...(patch.ai || {}) } }, { strict: true });
  const p = settingsPath(home);
  fs.mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, p);
  cache = { key: "", value: null };
  return loadSettings(home);
}

// What the browser sees: webhook URLs can carry secrets, so only whether one is set.
export function publicSettings(s) {
  return { ...s, notify: { ...s.notify, ntfyUrl: s.notify.ntfyUrl ? maskUrl(s.notify.ntfyUrl) : "", webhookUrl: s.notify.webhookUrl ? maskUrl(s.notify.webhookUrl) : "" } };
}
export function maskUrl(v) {
  try {
    const u = new URL(v);
    const path = u.pathname.length > 6 ? u.pathname.slice(0, 4) + "…" : u.pathname;
    return u.origin + path;
  } catch {
    return "set";
  }
}
