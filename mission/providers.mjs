// Providers & keys (Settings): the OpenCode provider and model used for small advisor tasks,
// its API key, and whether the paid fallback key is saved. Keys are written, never read back
// or returned: the page only ever learns which providers have one.
import fs from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { routing, saveModels, modelsPath } from "./team.mjs";

const PROVIDER_RE = /^[\w.-]{1,60}$/;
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

// Saves the OpenCode provider and model to models.json (other settings kept) and, when given,
// the provider's API key to OpenCode's auth.json.
export function saveOpencode(home = homedir(), { provider, model, key } = {}) {
  const p = typeof provider === "string" ? provider.trim() : "";
  if (!PROVIDER_RE.test(p)) throw err("Enter an OpenCode provider id, such as nvidia, openrouter or groq.");
  const m = typeof model === "string" ? model.trim() : "";
  if (m && !/^[\w./:@+-]{1,200}$/.test(m)) throw err("The model name has characters a model id can't have.");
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
