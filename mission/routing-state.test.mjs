import test from "node:test";
import assert from "node:assert/strict";
import { changedRoles, chipStates, exhaustedFor, modelLabel, providerStatus, triedChain, unavailableProviders } from "./routing-state.mjs";

const stamp = (t) => "T" + t;
const loaded = { loaded: true, attention: { items: [] }, forecast: { forecasts: [] }, providers: { opencode: { provider: "nvidia", connected: ["nvidia"] } }, stamp, now: 1000 };
const status = (provider, extra) => providerStatus(provider, { ...loaded, ...extra });
const forecasts = (...list) => ({ forecasts: list });
const step = (provider, model = "") => ({ provider, model });

test("changing one route counts one role; built-in roles don't count as changed", () => {
  const saved = {
    roles: { review: [step("codex")], qa: [step("claude")], mine: [step("claude")] },
    small: { review: { mode: "never", chain: null }, qa: { mode: "never", chain: null }, mine: { mode: "never", chain: null } },
    custom: { mine: { skill: "s", task: "" } },
  };
  const names = ["review", "qa", "mine"];
  assert.deepEqual(changedRoles(names, structuredClone(saved), saved), []);
  const draft = structuredClone(saved);
  draft.roles.review[0].model = "x";
  assert.deepEqual(changedRoles(names, draft, saved), ["review"]);
  delete draft.roles.mine;
  delete draft.small.mine;
  delete draft.custom.mine;
  draft.roles.added = [step("claude")];
  draft.small.added = { mode: "never", chain: null };
  draft.custom.added = { skill: "t", task: "" };
  assert.deepEqual(changedRoles([...names, "added"], draft, saved), ["review", "mine", "added"]);
});

test("Claude out of quota shows a time only when there is one", () => {
  const hit = { provider: "claude", limitedNow: true, lastHit: 500 };
  assert.equal(status("claude", { forecast: forecasts({ ...hit, resets: "3pm (Europe/London)" }) }).detail, "resets 3pm (Europe/London)");
  assert.equal(status("claude", { forecast: forecasts({ ...hit, resetsAt: 9000 }) }).detail, "until T9000");
  assert.equal(status("claude", { forecast: forecasts({ ...hit, resets: null }) }).detail, "since T500");
});

test("Codex at 100% is out of quota until it resets, and its chips are skipped", () => {
  const list = [
    { provider: "codex", used: 100, resetsAt: 5000, eta: 10, hitsBeforeReset: true },
    { provider: "codex", used: 100, resetsAt: 9000, eta: 10, hitsBeforeReset: true },
  ];
  const cell = status("codex", { forecast: forecasts(...list) });
  assert.deepEqual([cell.state, cell.detail], ["Out of quota", "until T9000"]);
  assert(unavailableProviders([], list).has("codex"));
  // Claude's percentage is an estimate: 100% of it is not a reported limit.
  assert(!unavailableProviders([], [{ provider: "claude", used: 100 }]).has("claude"));
});

test("a limit ahead is near, with no time left once the estimate has passed", () => {
  const near = { provider: "codex", used: 80, hitsBeforeReset: true };
  assert.equal(status("codex", { forecast: forecasts({ ...near, eta: 1000 + 100 * 60000 }) }).detail, "about 1 h 40 m left at this pace");
  assert.equal(status("codex", { forecast: forecasts({ ...near, eta: 10 }) }).detail, "expected to hit limit before reset");
});

test("provider status: priority, and nothing reads as OK before it is known", () => {
  const attention = { items: [{ id: "advisor-auth:claude:1", detail: "Run claude login" }, { id: "advisor-quota:claude:2", kind: "quota", provider: "claude", t: 2 }] };
  assert.equal(status("claude", { attention }).state, "Signed out");
  const moved = status("claude", { attention, move: { provider: "claude", until: 7 }, rolesMoved: 4 });
  assert.deepEqual([moved.state, moved.detail], ["Routed off", "until T7 · 4 roles moved"]);
  assert.equal(status("claude").state, "OK");
  assert.equal(status("claude", { loaded: false, attention: null, forecast: null, providers: null }).state, "Checking…");
  assert.equal(status("claude", { forecast: null }).state, "Unknown");
  assert.equal(status("opencode", { providers: null }).state, "Unknown");
  assert.equal(status("opencode", { providers: { opencode: { provider: "nvidia", connected: [] } } }).state, "No key");
});

test("a routed-off provider that is next in line still answers next", () => {
  const chain = [step("codex"), step("claude")];
  assert.deepEqual(chipStates(chain, new Set(), "codex"), [["routed off", "answers next"], ["fallback"]]);
  assert.deepEqual(chipStates(chain, new Set(["codex"]), "codex"), [["routed off"], ["answers next"]]);
  assert.deepEqual(chipStates(chain, new Set(["codex"]), null), [["skipped"], ["answers next"]]);
});

test("small mode Always tries the small chain alone, or OpenCode before the role chain", () => {
  const chain = [step("codex")];
  const custom = [step("claude", "haiku")];
  assert.deepEqual(triedChain(chain, { mode: "always", chain: custom }, "m"), custom);
  assert.deepEqual(triedChain(chain, { mode: "always", chain: null }, "m"), [step("opencode", "m"), ...chain]);
  assert.deepEqual(triedChain(chain, { mode: "small", chain: custom }, "m"), chain);
});

test("an OpenCode step in a normal chain is skipped without a key, out of quota or signed out", () => {
  const chain = [step("opencode", "nvidia/x"), step("claude")];
  const keyed = { opencode: { provider: "nvidia", connected: ["nvidia"] } };
  const bare = { opencode: { provider: "openrouter", connected: ["nvidia"] } };
  const chips = (...args) => chipStates(chain, unavailableProviders(...args), null, args[2]?.opencode);
  assert.deepEqual(chips([], [], keyed), [["answers next"], ["fallback"]]);
  assert.deepEqual(chips([], [], bare), [["skipped"], ["answers next"]]);
  assert.deepEqual(chips([{ id: "advisor-quota:opencode:1" }], [], keyed), [["skipped"], ["answers next"]]);
  assert.deepEqual(chips([{ id: "advisor-auth:opencode:1" }], [], keyed), [["skipped"], ["answers next"]]);
  // Keys not read yet: nothing is called skipped.
  assert.deepEqual(chips([], [], null), [["answers next"], ["fallback"]]);
  assert.deepEqual(chipStates(chain, new Set(), "opencode"), [["routed off", "answers next"], ["fallback"]]);
});

test("each OpenCode step is checked against its own OpenCode provider", () => {
  const nvidiaOnly = { provider: "opencode", connected: ["nvidia"] };
  const states = (s, opencode, unavailable = new Set()) => chipStates([s, step("claude")], unavailable, null, opencode)[0];
  // OpenCode's own service needs no key for its free models.
  assert.deepEqual(states({ provider: "opencode", model: "big-pickle", opencode_provider: "opencode" }, nvidiaOnly), ["answers next"]);
  // A step without its own provider uses the default one.
  assert.deepEqual(states(step("opencode", "big-pickle"), nvidiaOnly), ["answers next"]);
  assert.deepEqual(states({ provider: "opencode", model: "x", opencode_provider: "nvidia" }, { provider: "openrouter", connected: ["nvidia"] }), ["answers next"]);
  assert.deepEqual(states({ provider: "opencode", model: "x", opencode_provider: "groq" }, nvidiaOnly), ["skipped"]);
  // OpenCode Go takes the OpenCode key, saved under either name.
  const go = { provider: "opencode", model: "kimi", opencode_provider: "opencode-go" };
  assert.deepEqual(states(go, nvidiaOnly), ["skipped"]);
  assert.deepEqual(states(go, { provider: "nvidia", connected: ["opencode"] }), ["answers next"]);
  assert.deepEqual(states(go, { provider: "nvidia", connected: ["opencode-go"] }), ["answers next"]);
  // One OpenCode provider out of usage leaves the others usable.
  const out = new Set(["opencode/opencode"]);
  assert.deepEqual(states({ provider: "opencode", model: "big-pickle", opencode_provider: "opencode" }, nvidiaOnly, out), ["skipped"]);
  assert.deepEqual(states({ provider: "opencode", model: "x", opencode_provider: "nvidia" }, nvidiaOnly, out), ["answers next"]);
});

test("small mode Always lists an OpenCode model once", () => {
  const later = [step("claude"), step("opencode"), step("opencode", "other")];
  assert.deepEqual(triedChain(later, { mode: "always", chain: null }, "m"), [step("opencode", "m"), step("claude"), step("opencode", "other")]);
  const first = [step("opencode", "other"), step("claude")];
  assert.deepEqual(triedChain(first, { mode: "always", chain: null }, "m"), first);
});

test("a model suggestion names the model, its context and whether it is free", () => {
  assert.equal(modelLabel({ id: "a", name: "Ultra 550B", context: 1048576, free: true }), "Ultra 550B · 1M ctx · free");
  assert.equal(modelLabel({ id: "a", name: "Big", context: 2097152, free: false }), "Big · 2.1M ctx");
  assert.equal(modelLabel({ id: "a/b", context: 262144 }), "a/b · 262K ctx");
  assert.equal(modelLabel({ id: "a/b", context: null }), "a/b");
});

test("an OpenCode provider's usage mark shows on the OpenCode cell", () => {
  const until = new Date(Date.now() + 3600e3).toISOString();
  const later = new Date(Date.now() + 7200e3).toISOString();
  const exhausted = { "opencode/opencode": { until }, "opencode/nvidia": { until: later } };
  assert.equal(status("opencode", { exhausted }).state, "Out of usage");
  assert.equal(exhaustedFor(exhausted, "opencode").until, later);
  assert.equal(exhaustedFor(exhausted, "codex"), undefined);
  assert.notEqual(status("codex", { exhausted }).state, "Out of usage");
});
