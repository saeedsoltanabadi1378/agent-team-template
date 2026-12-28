// The providers advisor.py marked as out of usage (exhausted.json), and clearing a mark.
import fs from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const PROVIDERS = ["antigravity", "claude", "codex", "opencode"];
const MAX_AHEAD = 7 * 864e5; // advisor.py never marks further ahead than this
const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function exhaustedPath(home = homedir()) {
  const explicit = (process.env.TEAM_EXHAUSTED_FILE || "").trim();
  return explicit ? explicit.replace(/^~(?=$|[\\/])/, home) : join(home, ".config/agent-team/exhausted.json");
}

// Active marks by provider. A missing or damaged file means none. `reason` is kept short.
export function readExhausted(home = homedir(), now = Date.now()) {
  let providers;
  try {
    providers = JSON.parse(fs.readFileSync(exhaustedPath(home), "utf8"))?.providers;
  } catch {
    return {};
  }
  if (!isObj(providers)) return {};
  const active = (entry) => isObj(entry) && Date.parse(entry.until) > now && Date.parse(entry.until) <= now + MAX_AHEAD;
  // OpenCode limits are kept per OpenCode provider too ("opencode/<provider>"), as advisor.py writes them.
  const known = (name) => PROVIDERS.includes(name) || /^opencode\/[\w.-]{1,60}$/.test(name);
  return Object.fromEntries(
    Object.keys(providers).filter((name) => known(name) && active(providers[name])).map((name) => {
      const entry = providers[name];
      return [name, { ...entry, reason: typeof entry.reason === "string" ? entry.reason.slice(0, 80) : null }];
    }),
  );
}

export function clearExhausted(home = homedir(), provider, now = Date.now()) {
  if (provider !== "all" && !PROVIDERS.includes(provider))
    throw Object.assign(new Error("Unknown provider."), { code: "invalid" });
  const left = readExhausted(home, now);
  if (provider === "all") for (const name of Object.keys(left)) delete left[name];
  else for (const name of Object.keys(left)) if (name === provider || (provider === "opencode" && name.startsWith("opencode/"))) delete left[name];
  const path = exhaustedPath(home);
  if (!fs.existsSync(path)) return left;
  const temp = `${path}.${process.pid}.tmp`;
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.writeFileSync(temp, JSON.stringify({ providers: left }, null, 2));
  // Windows refuses the rename while another process has the file open: try a few times.
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(temp, path);
      return left;
    } catch (e) {
      if (attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
        fs.rmSync(temp, { force: true });
        throw e;
      }
      pause(50);
    }
  }
}
