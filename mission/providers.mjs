// Providers & keys (Settings): the OpenCode provider and model used for small advisor tasks,
// its API key, and whether the paid fallback key is saved. Keys are written (OpenCode 1 only),
// never read back or returned: the page only ever learns which providers have one. Also lists
// the models OpenCode knows for a provider, from the catalog it caches on disk.
import fs from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { routing, saveModels, modelsPath } from "./team.mjs";
import { cliById, resolveCli, run, which } from "./setup.mjs";

const PROVIDER_RE = /^[\w.-]{1,60}$/;
const MODEL_RE = /^[\w./:@+-]{1,200}$/;
const tilde = (p, home) => (p.toLowerCase().startsWith(home.toLowerCase()) ? "~" + p.slice(home.length) : p).replaceAll("\\", "/");
const err = (message, code = "invalid") => Object.assign(new Error(message), { code });

// OpenCode 1 keeps provider credentials in $XDG_DATA_HOME/opencode/auth.json (all platforms).
// OpenCode 2 keeps them in its database: it imports auth.json once, when it creates that
// database, and ignores it afterwards. So for v2 only the CLI's `auth list` is current.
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

// The provider ids in `auth list --format json` output, or null when it isn't that list.
// Credential ids and labels are dropped here and go no further.
function connectedIds(out) {
  const text = String(out || "");
  const from = text.search(/^\[/m);
  if (from < 0) return null;
  try {
    const list = JSON.parse(text.slice(from, text.lastIndexOf("]") + 1));
    if (!Array.isArray(list)) return null;
    const ids = list.filter((x) => x && (!Array.isArray(x.connections) || x.connections.length)).map((x) => x.id);
    return [...new Set(ids.filter((id) => typeof id === "string" && PROVIDER_RE.test(id)))].sort();
  } catch {
    return null;
  }
}

async function askOpencode(bin, exec, timeout) {
  // The extra timer covers a child that keeps the pipes open after the CLI is stopped.
  const call = async (args) => {
    let timer;
    const late = new Promise((done) => (timer = setTimeout(done, timeout + 1000, { code: null, out: "" })));
    try {
      return await Promise.race([exec(bin, args, { timeout }), late]);
    } catch {
      return { code: null, out: "" };
    } finally {
      clearTimeout(timer);
    }
  };
  const list = await call(["auth", "list", "--format", "json"]);
  const connected = list.code === 0 ? connectedIds(list.out) : null;
  if (connected) return { v2: true, connected };
  // v1 has no such flag; anything else that fails is "unknown", never "no key".
  const version = await call(["--version"]);
  if (version.code !== 0) return { v2: true, connected: null, silent: true }; // keys stay read-only until it answers
  return /(^|\s|v)1\.\d+\.\d+/.test(version.out) ? { v2: false } : { v2: true, connected: null };
}

const DETECT_MS = 60_000;
let detection = { key: "", at: 0, result: null };

// What the installed OpenCode says about its providers: `{ v2: false }` means auth.json is the
// answer (v1, or no CLI), `{ v2: true, connected }` is v2 (`connected: null`: it didn't say).
// The CLI answers for the real user, so another `home` is only asked with an injected `exec`.
export function detectOpencode(home = homedir(), { fresh = false, exec = run, find = which, timeout = 6000, now = Date.now() } = {}) {
  if (exec === run && home !== homedir()) return Promise.resolve({ v2: false });
  const bin = resolveCli(cliById("opencode"), home, find);
  if (!bin) return Promise.resolve({ v2: false });
  const key = `${home}\n${bin}`;
  if (fresh || detection.key !== key || now - detection.at >= DETECT_MS) detection = { key, at: now, result: askOpencode(bin, exec, timeout) };
  return detection.result;
}

const SILENT = "OpenCode didn't answer, so Mission Control can't tell where it keeps keys. Try again in a minute.";

// `opencode` is what detectOpencode() answered.
export function providersState(home = homedir(), opencode = null) {
  const v2 = !!opencode?.v2;
  let connected = opencode?.connected || [];
  let authError = null;
  if (!v2) {
    try {
      connected = Object.keys(readAuth(home)).filter((k) => PROVIDER_RE.test(k)).sort();
    } catch (e) {
      authError = e.message;
    }
  }
  const r = routing(home);
  const paid = paidKeyFile(home);
  return {
    opencode: {
      provider: r.opencode_provider || "nvidia",
      model: r.opencode_model || null,
      connected,
      unknown: v2 && !opencode.connected,
      keyStore: v2 ? "opencode" : "auth.json",
      silent: !!opencode?.silent,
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

// The text models OpenCode lists for one provider (default: the configured one). Free models
// come first, then models that can use tools or reason (chat models). Never throws: `error` says what is wrong.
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
    models.sort((a, b) => Number(b.free) - Number(a.free) || chat(b) - chat(a) || a.name.localeCompare(b.name));
    return { provider: p, models, source, updatedAt };
  } catch {
    return fail("OpenCode's model list can't be read.");
  }
}

// Saves the OpenCode provider and model to models.json (other settings kept) and, when given,
// the provider's API key to OpenCode 1's auth.json. OpenCode 2 would ignore that file.
export function saveOpencode(home = homedir(), { provider, model, key } = {}, opencode = null) {
  const p = typeof provider === "string" ? provider.trim() : "";
  if (!PROVIDER_RE.test(p)) throw err("Enter an OpenCode provider id, such as nvidia, openrouter or groq.");
  const m = typeof model === "string" ? model.trim() : "";
  if (m && !MODEL_RE.test(m)) throw err("The model name has characters a model id can't have.");
  const k = typeof key === "string" ? key.trim() : "";
  if (k && !/^[\x21-\x7e]{8,500}$/.test(k)) throw err("That API key has spaces or characters an API key can't have.");
  if (k && opencode?.silent) throw err(SILENT + " Nothing was saved.", "unavailable");
  if (k && opencode?.v2) throw err("OpenCode 2 keeps keys in its own store, so Mission Control can't save one. Add the key in OpenCode's provider settings, then save without it. Nothing was saved.", "conflict");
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
  return providersState(home, opencode);
}

export function removeOpencodeKey(home = homedir(), { provider } = {}, opencode = null) {
  const p = typeof provider === "string" ? provider.trim() : "";
  if (!PROVIDER_RE.test(p)) throw err("Unknown provider.");
  if (opencode?.silent) throw err(SILENT, "unavailable");
  if (opencode?.v2) throw err("OpenCode 2 keeps keys in its own store. Remove this one in OpenCode's provider settings.", "conflict");
  const auth = readAuth(home);
  if (!(p in auth)) throw err("No key is saved for that provider.", "missing");
  delete auth[p];
  writeAuth(home, auth);
  return providersState(home, opencode);
}
