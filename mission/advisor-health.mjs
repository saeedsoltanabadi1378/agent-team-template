// How each advisor role is doing, from the dispatch log (advisor.py calls only), and
// routing suggestions when a role's first choice keeps hitting its quota or failing.
import { homedir } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import { hashId } from "./ledger.mjs";
import { chains } from "./insights.mjs";
import { providerNames } from "./team-stats.mjs";
import { routing, saveModels, modelsPath, modelsHash, dispatchLogPath, linkedDispatches } from "./team.mjs";
import { routeState } from "./routes.mjs";
import { readExhausted } from "./exhausted.mjs";

const DAY = 864e5;
const WEEK = 7 * DAY;
const SUBSCRIPTIONS = new Set(["antigravity", "claude", "codex"]);
export const RULES = { quota: 4, failures: 4, failureShare: 0.5 };

const median = (xs) => {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const failed = (r) => r.outcome === "error" || r.outcome === "auth";
const count = (rows, test) => rows.reduce((n, r) => n + (test(r) ? 1 : 0), 0);
const stats = (rows) => ({
  quota: count(rows, (r) => r.outcome === "quota"),
  errors: count(rows, failed),
  medianMs: median(rows.filter((r) => r.outcome === "success" && r.ms != null).map((r) => r.ms)),
});
const byRole = (rows) => {
  const out = new Map();
  for (const r of rows) (out.get(r.role) || out.set(r.role, []).get(r.role)).push(r);
  return out;
};

export function roleHealth(rows) {
  const out = {};
  for (const [role, list] of byRole(rows)) {
    const requests = chains(list);
    const providers = new Map();
    for (const r of list) {
      const k = r.provider + "\u0000" + (r.model || "");
      (providers.get(k) || providers.set(k, []).get(k)).push(r);
    }
    out[role] = {
      requests: requests.length,
      firstTry: count(requests, (c) => c.firstOk),
      ...stats(list),
      fallbackUsed: count(requests, (c) => c.attempts > 1),
      providers: [...providers.values()]
        .map((l) => ({ provider: l[0].provider, model: l[0].model, tried: l.length, worked: count(l, (r) => r.outcome === "success"), ...stats(l) }))
        .sort((a, b) => b.tried - a.tried),
    };
  }
  return out;
}

// All roles together. The median is over every successful attempt, not over the roles' medians.
export function totalHealth(rows) {
  if (!rows.length) return null;
  const requests = chains(rows);
  return {
    requests: requests.length,
    firstTry: count(requests, (c) => c.firstOk),
    fallbackUsed: count(requests, (c) => c.attempts > 1),
    ...stats(rows),
  };
}

// The attempts advisor.py makes for a coordinator: its own provider is skipped, and
// light roles try OpenCode first. Mirrors plan_candidates() for chains not yet saved.
const attempts = (chain, coordinator, light) => [...(light === "always" && coordinator !== "opencode" ? ["opencode"] : []), ...chain].filter((p) => p !== coordinator);

const isoWeek = (t) => {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const jan4 = Date.UTC(d.getUTCFullYear(), 0, 4);
  return `${d.getUTCFullYear()}-W${1 + Math.round((d.getTime() - jan4) / WEEK - 3 / 7 + (((new Date(jan4).getUTCDay() + 6) % 7) / 7))}`;
};

// One suggestion per role at most: move the next healthy provider ahead of one that keeps
// failing, only if that changes what is tried first for a coordinator seen in the log.
export function suggest(rows, route, now = Date.now()) {
  const out = [];
  if (!route || route.error) return out;
  for (const [role, list] of byRole(rows.filter((r) => r.t >= now - WEEK && r.t <= now))) {
    const info = route.roles?.[role];
    const chain = (info?.chain || []).map(([provider, model, via]) => ({ provider, model: model ?? null, ...(via ? { opencode_provider: via } : {}) }));
    if (chain.length < 2) continue;
    const coordinators = [...new Set(list.map((r) => r.coordinator).filter(Boolean))].sort();
    const seen = coordinators.length ? coordinators : [null];
    const trouble = (provider) => {
      const tried = list.filter((r) => r.provider === provider);
      const quota = count(tried, (r) => r.outcome === "quota");
      if (quota >= RULES.quota) return { kind: "quota", count: quota };
      const errors = count(tried, failed);
      return errors >= RULES.failures && errors / tried.length >= RULES.failureShare ? { kind: "failures", count: errors } : null;
    };
    // What is tried first today, as advisor.py itself reports it where it can.
    const firstNow = (c) => info.plans?.[c]?.normal?.[0]?.[0] ?? attempts(chain.map((s) => s.provider), c, info.light)[0];
    const bad = [...new Set(chain.map((s) => s.provider))]
      .map((provider) => ({ provider, ...trouble(provider) }))
      .filter((x) => x.kind && SUBSCRIPTIONS.has(x.provider) && seen.some((c) => firstNow(c) === x.provider))
      .sort((a, b) => b.count - a.count);
    for (const x of bad) {
      let after = null;
      for (const next of chain) {
        if (next.provider === x.provider || !SUBSCRIPTIONS.has(next.provider) || trouble(next.provider)) continue;
        const candidate = [next, ...chain.filter((s) => s !== next)];
        const firstThen = (c) => attempts(candidate.map((s) => s.provider), c, info.light)[0];
        if (seen.some((c) => firstNow(c) === x.provider && firstThen(c) !== x.provider)) {
          after = candidate;
          break;
        }
      }
      if (!after) continue;
      const requests = chains(list).length;
      const name = providerNames[x.provider] || x.provider;
      out.push({
        id: hashId("sug", role, x.provider, isoWeek(now), after.map((s) => s.provider + ":" + s.model).join(",")),
        role,
        reason: x.kind === "quota" ? `${name} hit its quota ${x.count} times on ${role}` : `${name} failed ${x.count} times on ${role}`,
        days: 7,
        calls: requests,
        before: chain,
        after,
        evidence: { kind: x.kind, provider: x.provider, count: x.count, requests, coordinators },
      });
      break;
    }
  }
  return out.sort((a, b) => b.evidence.count - a.evidence.count);
}

// GET /advisors/health
export function advisorHealth(home = homedir(), { days = 30, now = Date.now(), run } = {}) {
  const from = now - days * DAY;
  const path = dispatchLogPath(home);
  const rows = linkedDispatches(home);
  const status = !path ? "Dispatch logging is turned off (TEAM_DISPATCH_LOG=off)." : !existsSync(path) ? "No advisor dispatches recorded yet." : null;
  const route = routeState(home);
  const recent = rows.filter((r) => r.t >= from && r.t <= now);
  return {
    days,
    from,
    status,
    base: modelsHash(home),
    route: route ? { provider: route.provider, until: route.until, auto: route.auto } : null,
    total: totalHealth(recent),
    roles: roleHealth(recent),
    suggestions: suggest(rows, routing(home, run), now),
    exhausted: readExhausted(home, now),
  };
}

// POST /advisors/suggestions/apply: write the suggested chain through saveModels.
export function applySuggestion(home = homedir(), { id, base } = {}, { now = Date.now(), run } = {}) {
  if (routeState(home)) throw Object.assign(new Error("Temporary routing is active; restore first."), { code: "auto-route" });
  const stale = (message) => Object.assign(new Error(message), { code: "stale", conflicts: ["models.json"] });
  if (base && base !== modelsHash(home)) throw stale("models.json changed since this page loaded. Reload and try again.");
  const found = suggest(linkedDispatches(home), routing(home, run), now).find((s) => s.id === id);
  if (!found) throw Object.assign(new Error("That suggestion no longer applies. Reload the page."), { code: "missing" });
  let current = {};
  if (existsSync(modelsPath(home)))
    try {
      current = JSON.parse(readFileSync(modelsPath(home), "utf8")) || {};
    } catch {
      throw stale("models.json can't be read. Fix it by hand first.");
    }
  const config = { codex_model: current.codex_model ?? null, opencode_model: current.opencode_model ?? null, roles: { ...(current.roles || {}), [found.role]: found.after } };
  const saved = saveModels(config, home, run, { source: "suggestion", ref: found.id, base });
  return { ok: true, changeId: saved.changeId, routing: saved.routing };
}
