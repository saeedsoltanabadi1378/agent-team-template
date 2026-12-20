// Pure aggregation for the advisor scoreboard (shared by the UI and tests).
export const providerNames = {
  antigravity: "Antigravity",
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode (NVIDIA)",
  "anthropic-api": "Anthropic API",
};
export const outcomes = ["success", "quota", "auth", "error"];

// advisor.py logs OpenCode models as "nvidia/<model>"; routing reports "<model>".
export const logModel = (provider, model) =>
  provider === "opencode" && model ? "nvidia/" + model : model || null;

const median = (xs) => {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function aggregate(rows, { since = 0, by = "model" } = {}) {
  const groups = new Map();
  for (const r of rows) {
    if (r.t < since) continue;
    const parts =
      by === "role"
        ? [r.role]
        : by === "role-model"
          ? [r.role, r.provider, r.model]
          : [r.provider, r.model];
    const key = parts.join("\u0000");
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        role: by === "model" ? null : r.role,
        provider: by === "role" ? null : r.provider,
        model: by === "role" ? null : r.model,
        n: 0,
        success: 0,
        quota: 0,
        auth: 0,
        error: 0,
        times: [],
        last: 0,
      };
      groups.set(key, g);
    }
    g.n++;
    g[r.outcome in g ? r.outcome : "error"]++;
    if (r.outcome === "success" && r.ms != null) g.times.push(r.ms);
    g.last = Math.max(g.last, r.t);
  }
  return [...groups.values()]
    .map(({ times, ...g }) => ({ ...g, rate: g.n ? g.success / g.n : 0, medianMs: median(times) }))
    .sort((a, b) => b.n - a.n || b.last - a.last);
}

export function totals(rows, since = 0) {
  const t = { n: 0, success: 0, quota: 0, auth: 0, error: 0 };
  for (const r of rows) {
    if (r.t < since) continue;
    t.n++;
    t[r.outcome in t ? r.outcome : "error"]++;
  }
  return t;
}

// Success stats for one routing step (role + provider + model).
export function stepStats(rows, role, provider, model, since = 0) {
  const want = logModel(provider, model);
  let n = 0,
    ok = 0;
  for (const r of rows)
    if (r.t >= since && r.role === role && r.provider === provider && (want == null || r.model === want)) {
      n++;
      if (r.outcome === "success") ok++;
    }
  return { n, rate: n ? ok / n : null };
}
