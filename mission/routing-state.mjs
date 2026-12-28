// Pure logic of the Routing page (advisors.tsx): provider status, chip states and the
// count of unsaved routes.

const providerOf = (item) => item.provider || item.id?.split(":")[1];
const signIn = (item) => item.kind === "sign-in" || /^advisor-auth:/.test(item.id || "");
const quotaHit = (item) => item.kind === "quota" || /^advisor-quota:/.test(item.id || "");
// Claude says when a limit is hit. Codex only reports percentages, so 100% is the limit.
// (Claude's percentage is an estimate, so it doesn't count.)
const limited = (f) => !!f.limitedNow || (f.provider === "codex" && f.used >= 100);
// Whether OpenCode can call an OpenCode provider (`opencode` from GET /providers). OpenCode's own
// service needs no key for its free models; OpenCode Go uses the same OpenCode key, saved under
// either name. `unknown`: OpenCode didn't say which providers it has, which is not the same as none.
export function opencodeHasKey(opencode, provider) {
  if (!opencode || opencode.unknown || provider === "opencode") return true;
  const connected = opencode.connected || [];
  return connected.includes(provider) || (provider === "opencode-go" && connected.includes("opencode"));
}
// No key for the default OpenCode provider.
const noKey = (opencode) => !!opencode && !opencodeHasKey(opencode, opencode.provider);

// Providers advisor calls can't use right now: signed out or out of quota. Whether an OpenCode step
// has a key depends on its own OpenCode provider: see chipStates.
export function unavailableProviders(attention = [], forecasts = [], providers = null) {
  return new Set([...attention.filter((x) => signIn(x) || quotaHit(x)).map(providerOf), ...forecasts.filter(limited).map((f) => f.provider)].filter(Boolean));
}

const duration = (ms) => {
  const minutes = Math.max(1, Math.round(ms / 60000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} m`;
};

// The out-of-usage marks (`exhausted` from GET /advisors/health) that haven't expired yet.
export const activeExhausted = (exhausted, now = Date.now()) =>
  Object.fromEntries(Object.entries(exhausted || {}).filter(([, entry]) => Date.parse(entry?.until) > now));

// A provider's out-of-usage mark. OpenCode is marked per OpenCode provider (`opencode/<id>`):
// its cell shows the one that lasts longest.
export function exhaustedFor(exhausted, provider) {
  if (exhausted?.[provider]) return exhausted[provider];
  if (provider !== "opencode") return undefined;
  return Object.entries(exhausted || {})
    .filter(([k]) => k.startsWith("opencode/"))
    .map(([, v]) => v)
    .sort((a, b) => Date.parse(b?.until) - Date.parse(a?.until))[0];
}

// The state of one cell of the provider strip; the first match wins.
// `attention`, `forecast` and `providers` are the response bodies, null when not (yet) read.
export function providerStatus(provider, { move, rolesMoved, loaded, attention, forecast, providers, stats, stamp, exhausted, now = Date.now() }) {
  const state = (state, tone, detail) => ({ provider, state, tone, detail });
  // advisor.py's own mark (exhausted.json) is what it acts on, so it wins.
  const out = exhaustedFor(activeExhausted(exhausted, now), provider);
  if (out) return state("Out of usage", "warn", `Out of usage until ${stamp(Date.parse(out.until))}`);
  if (move?.provider === provider) return state("Routed off", "warn", move.until ? `until ${stamp(move.until)} · ${rolesMoved || "some"} ${rolesMoved === 1 ? "role" : "roles"} moved` : "temporary route active");
  const items = (attention?.items || []).filter((x) => providerOf(x) === provider);
  const forecasts = (forecast?.forecasts || []).filter((f) => f.provider === provider);
  const auth = items.find(signIn);
  if (auth) return state("Signed out", "danger", auth.detail || "Sign in to this CLI");
  const quota = items.find(quotaHit);
  // With two windows used up, the one that resets last decides.
  const hit = forecasts.filter(limited).sort((a, b) => (b.resetsAt || 0) - (a.resetsAt || 0))[0];
  if (hit || quota) {
    const detail = hit?.resetsAt ? `until ${stamp(hit.resetsAt)}` : hit?.resets ? `resets ${hit.resets}` : `since ${stamp(quota?.t || hit?.lastHit || now)}`;
    return state("Out of quota", "warn", detail);
  }
  const near = forecasts.find((f) => f.hitsBeforeReset);
  if (near) return state("Near limit", "warn", near.eta > now ? `about ${duration(near.eta - now)} left at this pace` : "expected to hit limit before reset");
  const opencode = providers?.opencode;
  if (provider === "opencode" && noKey(opencode)) return state("No key", "neutral", opencode.keyStore === "opencode" ? "Add it in OpenCode" : "Add it in Settings");
  if (!loaded) return state("Checking…", "neutral", "Reading provider status");
  if (!attention || !forecast || (provider === "opencode" && (!opencode || opencode.unknown))) return state("Unknown", "neutral", "Status unavailable");
  return state("OK", "ok", stats?.tried ? `${stats.worked} worked / ${stats.tried} tried` : "No recent advisor calls");
}

// The chain a role's calls actually try, as advisor.py's small_candidates() builds it: with
// small mode "always" a custom small chain replaces the role chain; without one, OpenCode
// goes first and the role chain follows, unless that chain already starts with OpenCode.
export function triedChain(chain, small, opencodeModel) {
  if (small.mode !== "always") return chain;
  if (small.chain?.length) return small.chain;
  if (chain[0]?.provider === "opencode") return chain;
  // advisor.py doesn't try the same OpenCode model twice.
  return [{ provider: "opencode", model: opencodeModel }, ...chain.filter((s) => s.provider !== "opencode" || (s.model || opencodeModel) !== opencodeModel)];
}

// The text beside a model id in the OpenCode suggestions (GET /providers/opencode/models).
export function modelLabel(m) {
  const size = m.context >= 1e6 ? `${Math.round(m.context / 1e5) / 10}M` : m.context ? `${Math.round(m.context / 1000)}K` : "";
  return [m.name || m.id, size && `${size} ctx`, m.free && "free"].filter(Boolean).join(" · ");
}

// The labels of each step. "answers next" is the first step that is not skipped; a
// routed-off provider is still tried, so it can answer next too. The coordinator's own
// provider, which advisor.py also skips, is not known here.
// `opencode`: GET /providers' opencode part. An OpenCode step is skipped when OpenCode has no key
// for its OpenCode provider, or that provider is out of usage ("opencode/<provider>" in `unavailable`).
export function chipStates(chain, unavailable, routed, opencode = null) {
  const skip = (s) => {
    if (unavailable.has(s.provider)) return true;
    if (s.provider !== "opencode") return false;
    const via = s.opencode_provider || opencode?.provider || "nvidia";
    return unavailable.has("opencode/" + via) || !opencodeHasKey(opencode, via);
  };
  const next = chain.findIndex((s) => !skip(s));
  return chain.map((s, i) => {
    const off = s.provider === routed;
    const labels = [off && "routed off", !off && skip(s) && "skipped", i === next && "answers next"].filter(Boolean);
    return labels.length ? labels : ["fallback"];
  });
}

// Roles whose draft differs from what is saved. Both arguments are drafts of the page.
export function changedRoles(roles, draft, saved) {
  return roles.filter((role) => ["roles", "small", "custom"].some((key) => JSON.stringify(draft[key][role]) !== JSON.stringify(saved[key][role])));
}
