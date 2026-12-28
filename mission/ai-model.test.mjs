// AI pages pick their own model: the runners use it, and settings remember it per page.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliPrompt, withAiModel } from "./ai-hints.mjs";
import { aiPick, loadSettings, saveSettings } from "./settings.mjs";

// The CLI's arguments, from a spawn that fails at once.
async function argsFor(provider, choice) {
  let seen = null;
  const spawnImpl = (bin, args) => {
    seen = args;
    throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
  };
  await withAiModel(choice, () => runCliPrompt({ provider, prompt: () => "p", resolveBin: () => "/fake/bin", spawnImpl })).catch(() => {});
  return seen;
}

test("claude and codex get the picked model; none means the CLI default", async () => {
  const claude = await argsFor("claude", { model: "opus" });
  assert.deepEqual(claude.slice(0, 2), ["--model", "opus"]);
  const codex = await argsFor("codex", { model: "gpt-6.2-sol" });
  assert.deepEqual(codex.slice(-3), ["-m", "gpt-6.2-sol", "-"]);
  assert.ok(!(await argsFor("claude", null)).includes("--model"));
  assert.ok(!(await argsFor("codex", { model: "" })).includes("-m"));
});

test("opencode calls the picked model through its picked provider", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ai-model-"));
  const file = join(dir, "service.json");
  writeFileSync(file, JSON.stringify({ url: "http://127.0.0.1:1", password: "pw" }));
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push(JSON.parse(init.body).model);
    return { status: 200, ok: true, text: async () => JSON.stringify({ data: { text: "answer" } }) };
  };
  try {
    const opencode = { serviceFile: file, fetchImpl, wake: async () => {} };
    await withAiModel({ model: "big-pickle", via: "opencode" }, () => runCliPrompt({ provider: "opencode", prompt: () => "p", resolveBin: () => "/fake/opencode-cli", opencode }));
    assert.deepEqual(sent[0], { providerID: "opencode", id: "big-pickle" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("each AI page remembers a valid pick only", () => {
  assert.deepEqual(aiPick({ provider: "opencode", model: " big-pickle ", opencode_provider: "opencode" }), { provider: "opencode", model: "big-pickle", opencode_provider: "opencode" });
  assert.deepEqual(aiPick({ provider: "claude", model: "opus", opencode_provider: "nvidia" }), { provider: "claude", model: "opus" });
  for (const bad of [null, { provider: "antigravity", model: "x" }, { provider: "claude", model: "" }, { provider: "codex", model: "bad model!" }]) assert.equal(aiPick(bad), null);

  const dir = mkdtempSync(join(tmpdir(), "ai-settings-"));
  const saved = process.env.MISSION_SETTINGS_FILE;
  process.env.MISSION_SETTINGS_FILE = join(dir, "s.json");
  try {
    saveSettings(dir, { ai: { sessions: { provider: "claude", model: "opus" } } });
    saveSettings(dir, { ai: { projects: { provider: "opencode", model: "big-pickle", opencode_provider: "opencode" }, nope: { provider: "claude", model: "x" } } });
    assert.deepEqual(loadSettings(dir).ai, {
      sessions: { provider: "claude", model: "opus" },
      projects: { provider: "opencode", model: "big-pickle", opencode_provider: "opencode" },
    });
    assert.equal(JSON.parse(readFileSync(join(dir, "s.json"), "utf8")).readMessages, false);
  } finally {
    if (saved === undefined) delete process.env.MISSION_SETTINGS_FILE;
    else process.env.MISSION_SETTINGS_FILE = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});
