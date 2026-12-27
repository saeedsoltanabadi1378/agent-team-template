// Route advisor roles around a provider that is about to hit its usage limit, and put
// the routes back after the limit resets. The previous models.json is kept so the
// restore is exact; if models.json was changed by hand in between, it is left alone.
import fs from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { modelsPath, routing, saveModels, chainsOf, diffModels, snapshotModels, rememberModels, recordExternalModels } from "./team.mjs";
import { routeAround } from "./limits.mjs";
import { activeRow, appendRow, readRows } from "./ledger.mjs";

const statePath = (home) => join(home, ".config/agent-team/mission-route.json");
const digest = (text) => (text == null ? null : createHash("sha256").update(text).digest("hex"));
const read = (p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
};
function write(p, text) {
  fs.mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, p);
}

export function routeState(home = homedir()) {
  try {
    const s = JSON.parse(fs.readFileSync(statePath(home), "utf8"));
    return s && s.provider ? { provider: s.provider, until: s.until, at: s.at, changed: s.changed || [], auto: !!s.auto, changeId: s.changeId ?? null } : null;
  } catch {
    return null;
  }
}

// What routing around `provider` would change, without writing anything.
export function previewRoute(home, provider, run) {
  const r = routing(home, run);
  if (r.error) return { error: r.error, changed: [] };
  let current = null;
  const raw = read(modelsPath(home));
  if (raw)
    try {
      current = JSON.parse(raw);
    } catch {}
  return { ...routeAround(r, provider, current), error: null };
}

export function applyRoute(home, { provider, until, auto = false }, run) {
  if (!["claude", "codex", "antigravity", "opencode"].includes(provider)) throw Object.assign(new Error("Unknown provider"), { code: "invalid" });
  if (routeState(home)) throw Object.assign(new Error("Routes are already moved. Restore them first."), { code: "exists" });
  const p = previewRoute(home, provider, run);
  if (p.error) throw Object.assign(new Error(p.error), { code: "unavailable" });
  if (!p.changed.length) throw Object.assign(new Error(`No advisor role uses ${provider} first.`), { code: "invalid" });
  const path = modelsPath(home);
  // Outside edits are recorded before routing around them, not as part of this move.
  recordExternalModels(home, run);
  const chainsBefore = chainsOf(routing(home, run));
  const before = read(path);
  const saved = saveModels(p.config, home, run, { log: false });
  const after = read(path);
  const until_ = Number.isFinite(until) && until > Date.now() ? until : Date.now() + 5 * 36e5;
  const { diff } = diffModels(snapshotModels(before), snapshotModels(after), chainsBefore, chainsOf(saved.routing));
  const row = appendRow(home, {
    kind: "auto",
    action: "apply",
    source: auto ? "auto" : "mission",
    ref: provider,
    provider,
    until: until_,
    roles: p.changed.map((c) => c.role),
    diff,
    afterHash: digest(after),
  });
  write(statePath(home), JSON.stringify({ provider, until: until_, at: row?.at ?? Date.now(), changed: p.changed, before, afterHash: digest(after), auto, changeId: row?.id }, null, 2) + "\n");
  return routeState(home);
}

export function restoreRoute(home = homedir(), { source = "mission", run } = {}) {
  let s;
  try {
    s = JSON.parse(fs.readFileSync(statePath(home), "utf8"));
  } catch {
    return { restored: false, reason: "nothing to restore" };
  }
  const path = modelsPath(home);
  recordExternalModels(home, run);
  const now = read(path);
  let restored = false,
    reason = "";
  if (digest(now) !== s.afterHash) reason = "models.json was changed since, so it was left as it is";
  else {
    if (s.before == null) fs.rmSync(path, { force: true });
    else write(path, s.before);
    restored = true;
  }
  fs.rmSync(statePath(home), { force: true });
  if (restored) rememberModels(home, routing(home, run));
  appendRow(home, {
    kind: "auto",
    action: restored ? "restore" : "restore-skipped",
    source,
    ref: s.provider,
    provider: s.provider,
    // A move made before history was kept has no id in its state file.
    of: s.changeId || activeRow(readRows(home), "auto", s.provider)?.id,
    roles: (s.changed || []).map((c) => c.role),
  });
  return { restored, reason };
}

// Called from the server loop: restore once the limit window has reset.
export function restoreIfDue(home = homedir(), now = Date.now(), run) {
  const s = routeState(home);
  if (s && s.until && now >= s.until) return restoreRoute(home, { source: "auto", run });
  return null;
}
