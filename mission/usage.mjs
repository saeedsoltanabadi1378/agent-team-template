// Token usage and API-equivalent cost. Pure functions shared by the server and UI.
//
// Records use four non-overlapping buckets so each can be priced on its own:
//   input (uncached prompt), cacheWrite (5m) / cacheWrite1h, cacheRead, output.
// Costs are estimates at public pay-as-you-go API rates. Subscription plans are
// not billed per token, so the figure is "what this would cost on the API".

// Per million tokens. cacheRead: price for cache hits. Cache writes are priced as
// multiples of input (1.25x for 5 minutes, 2x for 1 hour) on Anthropic models.
// Sources (checked 2026-12-22):
//   Anthropic — Claude API reference, model table cached 2026-12-10 (platform.claude.com/docs/en/about-claude/pricing)
//   OpenAI — developers.openai.com/api/docs/pricing (standard tier, short context)
// Gemini prices are left out: published figures conflicted at the time of checking.
// Override or add prices in ~/.config/agent-team/prices.json:
//   { "my-model": { "input": 1, "output": 5, "cacheRead": 0.1 } }
export const PRICE_SOURCE = "Public API list prices checked 2026-12-22";
export const PRICES = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, vendor: "anthropic" },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25, vendor: "anthropic" },
  "claude-fable-5": { input: 10, output: 50, cacheRead: 1, vendor: "anthropic" },
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2, vendor: "anthropic" },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, vendor: "anthropic" },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, vendor: "anthropic" },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, vendor: "anthropic" },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5, vendor: "anthropic" },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5, vendor: "anthropic" },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1, vendor: "anthropic" },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, vendor: "anthropic" },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, vendor: "anthropic" },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3, vendor: "anthropic" },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, vendor: "anthropic" },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1, vendor: "anthropic" },
  "gpt-6.3-astra": { input: 8, output: 40, cacheRead: 0.4, vendor: "openai" },
  "gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1, vendor: "openai" },
  "gpt-5.6-sol": { input: 5, output: 30, cacheRead: 0.5, vendor: "openai" },
};

const BUCKETS = ["input", "cacheWrite", "cacheWrite1h", "cacheRead", "output"];
export const emptyUsage = () => ({ input: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, n: 0 });
export const tokens = (u) => BUCKETS.reduce((s, k) => s + (u[k] || 0), 0);

// "claude-haiku-4-5-20251001" → "claude-haiku-4-5"; "claude-opus-5-6[1m]" → "claude-opus-5-6".
export const normalizeModel = (m) =>
  typeof m === "string" && m.trim()
    ? m
        .trim()
        .toLowerCase()
        .replace(/\[[^\]]*\]$/, "")
        .replace(/^(?:anthropic\.|us\.anthropic\.|global\.anthropic\.|openai\/)/, "")
        .replace(/-\d{8}$/, "")
    : null;

export function priceFor(model, prices = PRICES) {
  const m = normalizeModel(model);
  return (m && prices[m]) || null;
}

export function cost(u, price) {
  if (!price) return null;
  const write5 = price.cacheWrite ?? price.input * 1.25;
  const write1h = price.cacheWrite1h ?? price.input * 2;
  const read = price.cacheRead ?? price.input * 0.1;
  return (
    ((u.input || 0) * price.input +
      (u.cacheWrite || 0) * write5 +
      (u.cacheWrite1h || 0) * write1h +
      (u.cacheRead || 0) * read +
      (u.output || 0) * price.output) /
    1e6
  );
}

export function add(into, u) {
  for (const k of BUCKETS) into[k] += u[k] || 0;
  into.n += u.n ?? 1;
  return into;
}

// rows: [{ model, input, cacheWrite, cacheWrite1h, cacheRead, output, n?, ...keys }]
// Groups by `by` (a function returning a key) and prices each model separately.
export function summarize(rows, { prices = PRICES, by = (r) => normalizeModel(r.model) || "unknown" } = {}) {
  const groups = new Map();
  const total = { ...emptyUsage(), cost: 0, unpriced: 0, models: new Set() };
  for (const r of rows) {
    const k = by(r);
    const g = groups.get(k) || { key: k, ...emptyUsage(), cost: 0, unpriced: 0, models: new Set() };
    add(g, r);
    add(total, r);
    const c = cost(r, priceFor(r.model, prices));
    if (c == null) {
      g.unpriced += tokens(r);
      total.unpriced += tokens(r);
    } else {
      g.cost += c;
      total.cost += c;
    }
    if (r.model) {
      g.models.add(normalizeModel(r.model));
      total.models.add(normalizeModel(r.model));
    }
    groups.set(k, g);
  }
  const shape = ({ models, ...g }) => ({ ...g, tokens: tokens(g), models: [...models], cacheShare: share(g) });
  return {
    total: shape(total),
    groups: [...groups.values()].map(shape).sort((a, b) => b.cost - a.cost || b.tokens - a.tokens),
  };
}

// Share of prompt tokens served from cache.
const share = (u) => {
  const prompt = u.input + u.cacheWrite + u.cacheWrite1h + u.cacheRead;
  return prompt ? u.cacheRead / prompt : null;
};

export const money = (x) =>
  x == null
    ? "—"
    : x === 0
      ? "$0"
      : x < 0.01
        ? "<$0.01"
        : x < 100
          ? "$" + x.toFixed(2)
          : "$" + Math.round(x).toLocaleString();
export const compact = (n) =>
  n == null
    ? "—"
    : n < 1000
      ? String(n)
      : n < 1e6
        ? (n / 1e3).toFixed(n < 1e4 ? 1 : 0) + "k"
        : n < 1e9
          ? (n / 1e6).toFixed(n < 1e7 ? 2 : 1) + "M"
          : (n / 1e9).toFixed(2) + "B";

// ---- log line parsers (Claude Code and Codex JSONL) ----
// state: per-file parser state; seen: a Set shared across files so resumed
// sessions that copy earlier messages are not counted twice.
export function usageFromRow(r, state, seen) {
  if (!r || typeof r !== "object") return null;
  const t = Date.parse(r.timestamp);
  // Claude Code: one line per content block, all carrying the same message usage.
  if (r.type === "assistant" && r.message?.usage) {
    const m = r.message;
    if (!m.model || m.model === "<synthetic>") return null;
    const id = m.id ? m.id + "|" + (r.requestId || "") : null;
    if (id) {
      if (seen?.has(id)) return null;
      seen?.add(id);
    }
    const u = m.usage;
    const c = u.cache_creation;
    const w1h = c && Number.isFinite(c.ephemeral_1h_input_tokens) ? c.ephemeral_1h_input_tokens : 0;
    const w5 =
      c && Number.isFinite(c.ephemeral_5m_input_tokens)
        ? c.ephemeral_5m_input_tokens
        : Math.max(0, (u.cache_creation_input_tokens || 0) - w1h);
    return {
      t,
      model: m.model,
      sidechain: !!r.isSidechain,
      input: u.input_tokens || 0,
      cacheWrite: w5,
      cacheWrite1h: w1h,
      cacheRead: u.cache_read_input_tokens || 0,
      output: u.output_tokens || 0,
    };
  }
  // Codex: turn_context carries the model; token_count carries running totals.
  const p = r.payload;
  if (r.type === "session_meta" && p) {
    const start = Date.parse(p.timestamp || r.timestamp);
    if (Number.isFinite(start) && !state.start) state.start = start;
    return null;
  }
  if (r.type === "turn_context" && p?.model) {
    state.model = p.model;
    return null;
  }
  if (r.type === "event_msg" && p?.type === "token_count" && p.info?.total_token_usage) {
    const tot = p.info.total_token_usage;
    const last = state.total || {
      input_tokens: 0,
      cached_input_tokens: 0,
      cache_write_input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
    };
    if (!(tot.total_tokens > last.total_tokens)) return null;
    state.total = tot;
    // Forked sessions replay the parent's history with its original timestamps.
    if (state.start && Number.isFinite(t) && t < state.start - 1000) return null;
    const d = (k) => Math.max(0, (tot[k] || 0) - (last[k] || 0));
    const cached = d("cached_input_tokens");
    const write = d("cache_write_input_tokens");
    return {
      t,
      model: state.model || null,
      sidechain: false,
      input: Math.max(0, d("input_tokens") - cached - write),
      cacheWrite: write,
      cacheWrite1h: 0,
      cacheRead: cached,
      output: d("output_tokens"),
    };
  }
  return null;
}

// T3 turn rows (from t3-usage.mjs) → usage records.
export const fromT3 = (rows) =>
  rows.map((r) => ({
    t: r.t,
    model: r.model,
    thread: r.threadId,
    provider: r.provider,
    input: r.input || 0,
    cacheWrite: r.cacheWrite || 0,
    cacheWrite1h: 0,
    cacheRead: r.cacheRead || 0,
    output: r.output || 0,
  }));
