// OpenCode connected providers: the CLI lookup, v1 auth.json against v2 `auth list`, and what
// Settings may write. The runner is injected, so no real CLI is started.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { detectOpencode, providersState, saveOpencode, removeOpencodeKey, opencodeAuthPath } from "./providers.mjs";
import { cliById, resolveCli, opencodeDesktopClis } from "./setup.mjs";
import { providerStatus, unavailableProviders } from "./routing-state.mjs";

const LIST = JSON.stringify([
  { id: "nvidia", name: "NVIDIA", connections: [{ type: "credential", id: "cred_abc123", label: "NVIDIA NIM", method: "key" }] },
  { id: "groq", name: "Groq", connections: [] },
], null, 2);
const ok = (out) => ({ code: 0, out, error: null });
const failed = { code: 1, out: "Unexpected error", error: null };
const find = (name) => (name === "opencode" ? "/fake/opencode" : null);

function withHome(fn) {
  return async () => {
    const home = fs.mkdtempSync(join(tmpdir(), "mc-opencode-"));
    const saved = { XDG_DATA_HOME: process.env.XDG_DATA_HOME, TEAM_OPENCODE_BIN: process.env.TEAM_OPENCODE_BIN, TEAM_MODELS_FILE: process.env.TEAM_MODELS_FILE };
    delete process.env.XDG_DATA_HOME;
    delete process.env.TEAM_OPENCODE_BIN;
    // advisor.py would otherwise read the real models.json, whose opencode_provider changes which provider needs a key.
    process.env.TEAM_MODELS_FILE = join(home, ".config/agent-team/models.json");
    try {
      await fn(home);
    } finally {
      for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
      fs.rmSync(home, { recursive: true, force: true });
    }
  };
}
const writeAuth = (home, data) => {
  fs.mkdirSync(dirname(opencodeAuthPath(home)), { recursive: true });
  fs.writeFileSync(opencodeAuthPath(home), JSON.stringify(data));
};
// A runner that answers `auth list` and `--version`, and records the arguments it was given.
const fake = (list, version = ok("opencode v2.6.7"), calls = []) =>
  Object.assign(async (bin, args) => (calls.push(args.join(" ")), args[0] === "--version" ? version : list), { calls });

test("the desktop CLI is found before one on PATH, without the resources folder first", withHome((home) => {
  const clis = opencodeDesktopClis(home, { win: true, env: { LOCALAPPDATA: "/not/this/home" } });
  assert.deepEqual(clis, [
    join(home, "AppData/Local/Programs/ai.opencode.desktop/opencode-cli.exe"),
    join(home, "AppData/Local/Programs/ai.opencode.desktop/resources/opencode-cli.exe"),
  ]);
  assert.equal(resolveCli(cliById("opencode"), home, find), "/fake/opencode");
  const own = opencodeDesktopClis(home).at(process.platform === "win32" ? 0 : -1);
  fs.mkdirSync(dirname(own), { recursive: true });
  fs.writeFileSync(own, "");
  // A real /Applications install on macOS still wins over the one under the temp home.
  assert.notEqual(resolveCli(cliById("opencode"), home, find), "/fake/opencode");
  if (process.platform !== "darwin") assert.equal(resolveCli(cliById("opencode"), home, find), own);
}));

test("v2: connected providers come from auth list, not a stale auth.json", withHome(async (home) => {
  writeAuth(home, { openrouter: { type: "api", key: "sk-or-stale-0000" } });
  const exec = fake(ok(LIST));
  const found = await detectOpencode(home, { exec, find, fresh: true });
  assert.deepEqual(found, { v2: true, connected: ["nvidia"] });
  assert.deepEqual(exec.calls, ["auth list --format json"]);
  const state = providersState(home, found).opencode;
  assert.deepEqual([state.connected, state.unknown, state.keyStore, state.authError], [["nvidia"], false, "opencode", null]);
  assert.doesNotMatch(JSON.stringify(state), /cred_|NVIDIA NIM|sk-or-/);
  assert.equal(unavailableProviders([], [], { opencode: state }).has("opencode"), false);
}));

test("a failed auth list is unknown, never no key", withHome(async (home) => {
  for (const list of [failed, ok("not a list"), { code: null, out: "", error: "ENOENT" }]) {
    const found = await detectOpencode(home, { exec: fake(list), find, fresh: true });
    assert.deepEqual(found, { v2: true, connected: null });
    const providers = { opencode: providersState(home, found).opencode };
    assert.equal(providers.opencode.unknown, true);
    assert.equal(unavailableProviders([], [], providers).has("opencode"), false);
    assert.equal(providerStatus("opencode", { loaded: true, attention: { items: [] }, forecast: { forecasts: [] }, providers, stamp: String }).state, "Unknown");
  }
}));

test("a CLI that never answers is unknown", withHome(async (home) => {
  const found = await detectOpencode(home, { exec: () => new Promise(() => {}), find, fresh: true, timeout: 1 });
  assert.deepEqual(found, { v2: true, connected: null, silent: true });
}));

test("a CLI that answers neither call refuses key changes as 'didn't answer', not as v2", withHome(async (home) => {
  const found = await detectOpencode(home, { exec: fake(failed, failed), find, fresh: true });
  assert.deepEqual(found, { v2: true, connected: null, silent: true });
  assert.equal(providersState(home, found).opencode.silent, true);
  assert.throws(() => saveOpencode(home, { provider: "nvidia", key: "nvapi-abcdefgh" }, found), /didn't answer/);
  assert.throws(() => removeOpencodeKey(home, { provider: "nvidia" }, found), /didn't answer/);
  assert.equal(fs.existsSync(opencodeAuthPath(home)), false);
}));

test("v1 and no CLI keep reading auth.json", withHome(async (home) => {
  writeAuth(home, { nvidia: { type: "api", key: "nv-test-0000" } });
  const v1 = await detectOpencode(home, { exec: fake(failed, ok("1.19.6")), find, fresh: true });
  assert.deepEqual(v1, { v2: false });
  if (!opencodeDesktopClis(home).some((p) => fs.existsSync(p))) assert.deepEqual(await detectOpencode(home, { exec: fake(failed), find: () => null }), { v2: false });
  const state = providersState(home, v1).opencode;
  assert.deepEqual([state.connected, state.unknown, state.keyStore], [["nvidia"], false, "auth.json"]);
  // Without an injected runner, another home is never asked of the real CLI.
  assert.deepEqual(await detectOpencode(home), { v2: false });
}));

test("the answer is cached for a minute, and saving asks again", withHome(async (home) => {
  const exec = fake(ok(LIST));
  const ask = (opts) => detectOpencode(home, { exec, find, ...opts });
  await ask({ fresh: true, now: 1000 });
  await ask({ now: 60_000 });
  assert.equal(exec.calls.length, 1);
  await ask({ now: 61_000 });
  assert.equal(exec.calls.length, 2);
  await ask({ now: 61_001, fresh: true });
  assert.equal(exec.calls.length, 3);
}));

test("v2: a key is never written to auth.json", withHome((home) => {
  const v2 = { v2: true, connected: ["nvidia"] };
  assert.throws(() => saveOpencode(home, { provider: "groq", key: "gsk-test-1234" }, v2), { code: "conflict", message: /Nothing was saved/ });
  assert.equal(fs.existsSync(opencodeAuthPath(home)), false);
  assert.equal(fs.existsSync(join(home, ".config/agent-team/models.json")), false);
  assert.throws(() => removeOpencodeKey(home, { provider: "nvidia" }, v2), { code: "conflict" });
  assert.equal(saveOpencode(home, { provider: "groq", model: "llama" }, v2).opencode.keyStore, "opencode");
  assert.equal(JSON.parse(fs.readFileSync(join(home, ".config/agent-team/models.json"), "utf8")).opencode_provider, "groq");
}));
