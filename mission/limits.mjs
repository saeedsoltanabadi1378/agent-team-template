// Pure: usage-limit forecasts.
//   Codex reports its own windows (used_percent and reset time), so the forecast is a
//   straight projection of the reported percentage.
//   Claude Code reports nothing until a limit is hit, so the forecast learns how much
//   (API-equivalent) spend each past limit hit took, and compares the current window to it.
const HOUR = 36e5;
const MIN = 6e4;

const median = (xs) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const windowName = (minutes) => (minutes && minutes >= 24 * 60 ? "weekly" : minutes ? (minutes % 60 ? minutes + "-minute" : minutes / 60 + "-hour") : "usage");

// samples: [{ t, primary: { used, minutes, resetsAt }, secondary: {...} }]
export function codexForecast(samples, now = Date.now()) {
  const list = (Array.isArray(samples) ? samples : []).filter((s) => s && Number.isFinite(s.t)).sort((a, b) => a.t - b.t);
  const out = [];
  for (const side of ["primary", "secondary"]) {
    const rows = list.filter((s) => s[side] && Number.isFinite(s[side].used));
    const last = rows[rows.length - 1];
    if (!last) continue;
    const w = last[side];
    const minutes = w.minutes || (side === "primary" ? 300 : 10080);
    const resetsAt = w.resetsAt;
    if (!resetsAt || resetsAt <= now) continue; // that window has reset; nothing to project
    const start = resetsAt - minutes * MIN;
    const same = rows.filter((s) => Math.abs((s[side].resetsAt || 0) - resetsAt) < 5 * MIN && s.t >= start);
    let rate = null; // percent per ms
    if (minutes < 24 * 60) {
      // Short window: the pace over the last hour of activity.
      const recent = same.filter((s) => s.t >= last.t - HOUR);
      const first = recent[0];
      if (first && last.t - first.t >= 10 * MIN && w.used > first[side].used) rate = (w.used - first[side].used) / (last.t - first.t);
    }
    if (rate === null && last.t > start) rate = w.used / (last.t - start); // average pace since the window opened, idle time included
    const eta = rate > 0 ? last.t + (100 - w.used) / rate : null;
    // Early in a window a short burst projects far; warn only once a fair share is used.
    const floor = minutes >= 24 * 60 ? 25 : 40;
    const hits = w.used >= 100 || (w.used >= floor && eta !== null && eta < resetsAt);
    out.push({
      provider: "codex",
      window: windowName(minutes),
      used: Math.round(w.used),
      resetsAt,
      eta: w.used >= 100 ? last.t : eta,
      hitsBeforeReset: hits,
      ratePerHour: rate ? Math.round(rate * HOUR * 10) / 10 : 0,
      seenAt: last.t,
      basis: "reported",
    });
  }
  return out;
}

const KIND_HOURS = (kind) => (/week/.test(kind) ? 168 : 5);

// hits: [{ t, kind, resets }]; hourly: Map<hourIndex, cost> (Claude spend, all models)
export function claudeForecast(hits, hourly, now = Date.now()) {
  const byHour = hourly instanceof Map ? hourly : new Map(Object.entries(hourly || {}).map(([k, v]) => [Number(k), v]));
  const spend = (from, to) => {
    let s = 0;
    for (let h = Math.floor(from / HOUR); h <= Math.floor((to - 1) / HOUR); h++) s += byHour.get(h) || 0;
    return s;
  };
  const groups = new Map();
  const sorted = (Array.isArray(hits) ? hits : []).filter((h) => h && Number.isFinite(h.t)).sort((a, b) => a.t - b.t);
  for (const h of sorted) {
    const hours = KIND_HOURS(h.kind || "");
    const g = groups.get(hours) || groups.set(hours, []).get(hours);
    // Repeated messages for one hit (retries) count once.
    if (!g.length || h.t - g[g.length - 1].t > 30 * MIN) g.push(h);
  }
  const out = [];
  for (const [hours, list] of groups) {
    const span = hours * HOUR;
    const thresholds = list.slice(-10).map((h) => spend(h.t - span, h.t + 1));
    const threshold = median(thresholds.filter((x) => x > 0));
    const lastHit = list[list.length - 1];
    const limitedNow = now - lastHit.t < Math.min(span, 5 * HOUR) && (!lastHit.resetsAt || lastHit.resetsAt > now);
    const current = spend(now - span, now + 1);
    const pace = hours > 24 ? spend(now - 24 * HOUR, now + 1) / 24 : spend(now - HOUR, now + 1); // $ per hour
    let eta = null;
    if (threshold && pace > 0 && current < threshold) eta = now + ((threshold - current) / pace) * HOUR;
    const used = threshold ? Math.min(100, Math.round((current / threshold) * 100)) : null;
    out.push({
      provider: "claude",
      window: hours > 24 ? "weekly" : "5-hour",
      used,
      eta: limitedNow ? lastHit.t : eta,
      // A rolling window: if the projection lands inside the window that is open now, it is a hit.
      hitsBeforeReset: limitedNow || (eta !== null && eta - now < span && (used ?? 0) >= 40),
      limitedNow,
      resets: limitedNow ? lastHit.resets || null : null,
      ratePerHour: Math.round(pace * 100) / 100,
      threshold: threshold ? Math.round(threshold * 100) / 100 : null,
      samples: thresholds.length,
      confidence: thresholds.length >= 3 ? "medium" : "low",
      basis: "learned",
      lastHit: lastHit.t,
    });
  }
  return out.sort((a, b) => (a.window === "weekly") - (b.window === "weekly"));
}

// Advisor roles whose first choice is `provider`: move that provider to the end of each
// chain. `routing` is advisor.py --routing-json; `current` is models.json (or null).
export function routeAround(routing, provider, current = null) {
  const roles = routing?.roles && typeof routing.roles === "object" ? routing.roles : {};
  const base = current && typeof current === "object" ? current : {};
  const next = { codex_model: base.codex_model ?? routing?.codex_model ?? null, opencode_model: base.opencode_model ?? routing?.opencode_model ?? null, opencode_provider: base.opencode_provider ?? routing?.opencode_provider ?? null, roles: { ...(base.roles || {}) } };
  const changed = [];
  for (const [role, info] of Object.entries(roles)) {
    const chain = (Array.isArray(base.roles?.[role]) ? base.roles[role].map((s) => [s.provider, s.model ?? null, s.opencode_provider]) : info?.chain) || [];
    if (!chain.length || chain[0]?.[0] !== provider || chain.every((s) => s[0] === provider)) continue;
    const rest = chain.filter((s) => s[0] !== provider);
    // An OpenCode fallback stays behind the first healthy subscription in the chain.
    const sub = rest.findIndex((s) => s[0] !== "opencode");
    if (sub > 0) rest.unshift(...rest.splice(sub, 1));
    const reordered = [...rest, ...chain.filter((s) => s[0] === provider)];
    // An OpenCode step keeps its own OpenCode provider.
    next.roles[role] = reordered.map(([p, m, via]) => ({ provider: p, model: m ?? null, ...(via ? { opencode_provider: via } : {}) }));
    changed.push({ role, from: chain[0][0], to: reordered[0][0] });
  }
  return { config: next, changed };
}

// Forecasts that deserve a "Check" item: will hit, or already limited.
export function forecastAttention(forecasts, now = Date.now()) {
  const items = [];
  for (const f of forecasts || []) {
    if (!f.hitsBeforeReset) continue;
    const name = f.provider === "codex" ? "Codex" : "Claude";
    const when = f.limitedNow ? "now" : f.eta ? "around " + new Date(f.eta).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "soon";
    items.push({
      id: "limit:" + f.provider + ":" + f.window + ":" + Math.floor((f.resetsAt || f.lastHit || now) / HOUR),
      severity: f.limitedNow ? "warn" : "info",
      kind: "limit-forecast",
      t: now,
      title: f.limitedNow ? `${name} ${f.window} limit reached` : `${name} ${f.window} limit expected ${when}`,
      detail: f.limitedNow
        ? `${name} is at its ${f.window} limit${f.resets ? " (resets " + f.resets + ")" : ""}.`
        : `At the current pace ${name} reaches its ${f.window} limit ${when}${f.resetsAt ? ", before it resets " + new Date(f.resetsAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : ""}.`,
      source: "Usage forecast",
      session: null,
    });
  }
  return items;
}
