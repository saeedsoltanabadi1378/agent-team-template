// Providers & keys (Settings): the OpenCode provider and model used for small advisor tasks,
// its API key, and whether the paid fallback key is saved. Keys are written, never read back
// or returned: the page only ever learns which providers have one. Also lists the models
// OpenCode knows for a provider, from the catalog it caches on disk.
import fs from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { routing, saveModels, modelsPath } from "./team.mjs";

const PROVIDER_RE = /^[\w.-]{1,60}$/;
const MODEL_RE = /^[\w./:@+-]{1,200}$/;
const tilde = (p, home) => (p.toLowerCase().startsWith(home.toLowerCase()) ? "~" + p.slice(home.length) : p).replaceAll("\\", "/");
const err = (message, code = "invalid") => Object.assign(new Error(message), { code });

// OpenCode keeps provider credentials in $XDG_DATA_HOME/opencode/auth.json (all platforms).
export function opencodeAuthPath(home = homedir()) {
  const data = process.env.XDG_DATA_HOME || join(home, ".local", "share");
  return join(data, "opencode", "auth.json");
}

function readAuth(home) {
  try {
    const v = JSON.parse(fs.readFileSync(opencodeAuthPath(home), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch (e) {
    if (e?.code === "ENOENT") return {};
    throw err("OpenCode's auth.json can't be read, so it was left alone. Fix it in OpenCode first.", "conflict");
  }
}

function writeAuth(home, data) {
  const path = opencodeAuthPath(home);
  fs.mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, path);
  try {
    fs.chmodSync(path, 0o600);
  } catch {}
}

// Where setup_paid_key.py stores the Anthropic key. macOS may use the Keychain instead (not checked).
function paidKeyFile(home) {
  for (const f of ["anthropic.dpapi", "anthropic.key"]) {
    const p = join(home, ".config", "agent-team", f);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function providersState(home = homedir()) {
  let connected = [];
  let authError = null;
  try {
    connected = Object.keys(readAuth(home)).filter((k) => PROVIDER_RE.test(k)).sort();
  } catch (e) {
    authError = e.message;
  }
  const r = routing(home);
  const paid = paidKeyFile(home);
  return {
    opencode: {
      provider: r.opencode_provider || "nvidia",
      model: r.opencode_model || null,
      connected,
      authFile: tilde(opencodeAuthPath(home), home),
      authError,
      routingError: r.error || null,
    },
    paidKey: { saved: !!paid, where: paid ? tilde(paid, home) : null },
    modelsFile: tilde(modelsPath(home), home),
  };
}

// OpenCode caches the models.dev catalog in $XDG_CACHE_HOME/opencode/models.json (all platforms).
export function opencodeCatalogPath(home = homedir()) {
  const cache = process.env.XDG_CACHE_HOME || join(home, ".cache");
  return join(cache, "opencode", "models.json");
}

// The catalog is several MB, so it is parsed again only when the file changes.
let catalogCache = { key: "", data: null };
function readCatalog(path, { mtimeMs, size }) {
  const key = `${path}:${mtimeMs}:${size}`;
  if (catalogCache.key !== key) {
    let data = null;
    try {
      data = JSON.parse(fs.readFileSync(path, "utf8"));
    } catch {}
    catalogCache = { key, data: data && typeof data === "object" ? data : null };
  }
  return catalogCache.data;
}

// The text models OpenCode lists for one provider (default: the configured one). Models that
// can use tools or reason (chat models) come first. Never throws: `error` says what is wrong.
export function opencodeModels(home = homedir(), provider, { route = routing } = {}) {
  const path = opencodeCatalogPath(home);
  const source = tilde(path, home);
  let p = typeof provider === "string" ? provider.trim() : "";
  let updatedAt = null;
  const fail = (error) => ({ provider: PROVIDER_RE.test(p) ? p : "", models: [], source, updatedAt, error });
  try {
    if (!p) p = route(home).opencode_provider || "nvidia";
    if (!PROVIDER_RE.test(p)) return fail("Enter an OpenCode provider id, such as nvidia, openrouter or groq.");
    let stat;
    try {
      stat = fs.statSync(path);
    } catch {
      return fail("OpenCode has no model list yet. Open OpenCode once to download it.");
    }
    updatedAt = Math.round(stat.mtimeMs);
    const catalog = readCatalog(path, stat);
    if (!catalog) return fail("OpenCode's model list can't be read.");
    const known = Object.hasOwn(catalog, p) ? catalog[p]?.models : null;
    if (!known || typeof known !== "object") return fail(`OpenCode's model list has no provider "${p}".`);
    const models = [];
    for (const [id, m] of Object.entries(known)) {
      // Only ids models.json accepts, and only models that take and return text (advisor briefs are text).
      if (!MODEL_RE.test(id) || !m || typeof m !== "object") continue;
      const { input, output } = m.modalities || {};
      if ([input, output].some((x) => Array.isArray(x) && !x.includes("text"))) continue;
      models.push({
        id,
        name: typeof m.name === "string" && m.name ? m.name.slice(0, 120) : id,
        context: m.limit?.context > 0 ? m.limit.context : null,
        free: m.cost?.input === 0 && m.cost?.output === 0,
        toolCall: !!m.tool_call,
        reasoning: !!m.reasoning,
      });
    }
    const chat = (m) => Number(m.toolCall || m.reasoning);
    models.sort((a, b) => chat(b) - chat(a) || a.name.localeCompare(b.name));
    return { provider: p, models, source, updatedAt };
  } catch {
    return fail("OpenCode's model list can't be read.");
  }
}

// Saves the OpenCode provider and model to models.json (other settings kept) and, when given,
// the provider's API key to OpenCode's auth.json.
export function saveOpencode(home = homedir(), { provider, model, key } = {}) {
  const p = typeof provider === "string" ? provider.trim() : "";
  if (!PROVIDER_RE.test(p)) throw err("Enter an OpenCode provider id, such as nvidia, openrouter or groq.");
  const m = typeof model === "string" ? model.trim() : "";
  if (m && !MODEL_RE.test(m)) throw err("The model name has characters a model id can't have.");
  const k = typeof key === "string" ? key.trim() : "";
  if (k && !/^[\x21-\x7e]{8,500}$/.test(k)) throw err("That API key has spaces or characters an API key can't have.");
  const auth = k ? readAuth(home) : null; // an unreadable auth.json refuses before anything is written
  let current = {};
  try {
    current = JSON.parse(fs.readFileSync(modelsPath(home), "utf8")) || {};
  } catch {}
  saveModels(
    { ...current, opencode_provider: p === "nvidia" ? null : p, opencode_model: m || null, roles: current.roles || {} },
    home,
    undefined,
    { source: "mission", ref: "providers" },
  );
  // The key last: models.json is validated and saved first, so a refused save writes nothing.
  if (k) {
    auth[p] = { type: "api", key: k };
    writeAuth(home, auth);
  }
  return providersState(home);
}

export function removeOpencodeKey(home = homedir(), { provider } = {}) {
  const p = typeof provider === "string" ? provider.trim() : "";
  if (!PROVIDER_RE.test(p)) throw err("Unknown provider.");
  const auth = readAuth(home);
  if (!(p in auth)) throw err("No key is saved for that provider.", "missing");
  delete auth[p];
  writeAuth(home, auth);
  return providersState(home);
}
