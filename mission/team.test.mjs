import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scoreRows, routing, validateModelsConfig, saveModels, resetModels } from "./team.mjs";
import { aggregate, totals, stepStats } from "./team-stats.mjs";

const line = (o) => JSON.stringify(o);
const at = (s) => new Date(Date.UTC(2026, 11, 20, 10, 0, s)).toISOString();

test("scoreRows validates, drops unknown values and never keeps extra fields", () => {
  const rows = scoreRows(
    [
      line({ role: "qa", provider: "opencode", model: "nvidia/x", outcome: "error", start: at(0), end: at(2), brief: "secret" }),
      line({ role: "qa", provider: "claude", model: "sonnet", outcome: "success", start: at(3), end: at(13) }),
      line({ role: "qa", provider: "evil; rm", model: "m", outcome: "success", start: at(4), end: at(5) }),
      line({ role: "review", provider: "codex", model: "bad model name!", outcome: "weird", start: at(6) }),
      "not json",
      line({ role: "qa", provider: "claude", outcome: "success", start: "never" }),
    ].join("\n"),
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(Object.keys(rows[0]).sort(), ["coordinator", "model", "ms", "outcome", "provider", "role", "t"]);
  assert.equal(rows[0].ms, 2000);
  assert.equal(rows[2].model, null);
  assert.equal(rows[2].outcome, "error");
  assert.equal(rows[2].ms, null);
});

test("aggregate groups by model, role and role × model with rates and median success time", () => {
  const rows = [
    { t: 1, ms: 1000, role: "qa", provider: "claude", model: "sonnet", outcome: "success" },
    { t: 2, ms: 3000, role: "review", provider: "claude", model: "sonnet", outcome: "success" },
    { t: 3, ms: 9000, role: "review", provider: "claude", model: "sonnet", outcome: "quota" },
    { t: 4, ms: 500, role: "qa", provider: "opencode", model: "nvidia/x", outcome: "error" },
  ];
  const byModel = aggregate(rows, { by: "model" });
  assert.equal(byModel[0].provider, "claude");
  assert.deepEqual([byModel[0].n, byModel[0].success, byModel[0].quota, byModel[0].medianMs], [3, 2, 1, 2000]);
  assert.equal(aggregate(rows, { by: "role" }).find((g) => g.role === "qa").n, 2);
  assert.equal(aggregate(rows, { by: "role-model" }).length, 3);
  assert.equal(aggregate(rows, { since: 3 }).length, 2);
  assert.deepEqual(totals(rows, 2), { n: 3, success: 1, quota: 1, auth: 0, error: 1 });
  assert.deepEqual(stepStats(rows, "qa", "opencode", "x"), { n: 1, rate: 0 });
  assert.deepEqual(stepStats(rows, "review", "claude", "sonnet", 3), { n: 1, rate: 0 });
  assert.deepEqual(stepStats(rows, "design", "claude", "sonnet"), { n: 0, rate: null });
});

test("routing asks advisor.py once, caches it and reports a missing python clearly", () => {
  const home = mkdtempSync(join(tmpdir(), "mission-team-"));
  try {
    const advisor = join(home, "advisor.py");
    writeFileSync(advisor, "# fake");
    process.env.MISSION_ADVISOR = advisor;
    let calls = 0;
    const ok = () => {
      calls++;
      return {
        status: 0,
        stdout: JSON.stringify({ models_file: join(home, "m.json"), coordinators: ["claude"], roles: { qa: { chain: [] } } }),
        stderr: "warning: models.json role 'x' has an invalid entry\nqa: noise",
      };
    };
    const first = routing(home, ok);
    assert.equal(first.error, null);
    assert.equal(first.models_file, "~" + join(home, "m.json").slice(home.length));
    assert.deepEqual(first.warnings, ["warning: models.json role 'x' has an invalid entry"]);
    routing(home, ok);
    assert.equal(calls, 1);

    writeFileSync(advisor, "# changed");
    process.env.MISSION_ADVISOR = advisor + ".missing";
    const failed = routing(home, () => ({ status: null, error: { code: "ENOENT" } }));
    assert.match(failed.error, /could not run .*ENOENT.*MISSION_PYTHON/);
  } finally {
    delete process.env.MISSION_ADVISOR;
    rmSync(home, { recursive: true, force: true });
  }
});

test("validateModelsConfig normalizes valid config and rejects bad providers, roles or models", () => {
  const clean = validateModelsConfig({
    codex_model: "  ",
    opencode_model: "nvidia/nemotron-3-ultra-550b-a55b",
    roles: {
      review: [
        { provider: "Antigravity", model: "gemini-4-neon-high" },
        { provider: "claude", model: "sonnet" },
        { provider: "codex", model: "" },
      ],
    },
  });
  assert.deepEqual(clean, {
    codex_model: null,
    opencode_model: "nvidia/nemotron-3-ultra-550b-a55b",
    roles: {
      review: [
        { provider: "antigravity", model: "gemini-4-neon-high" },
        { provider: "claude", model: "sonnet" },
        { provider: "codex", model: null },
      ],
    },
  });

  assert.throws(() => validateModelsConfig({ roles: { review: [] } }), /between 1 and 12/);
  assert.deepEqual(validateModelsConfig({ roles: { review: [{ provider: "opencode", model: "" }, { provider: "claude" }] } }).roles.review, [
    { provider: "opencode", model: null },
    { provider: "claude", model: null },
  ]);
  assert.throws(
    () => validateModelsConfig({ roles: { review: [{ provider: "anthropic-api", model: "x" }] } }),
    /unsupported provider/,
  );
  assert.throws(
    () => validateModelsConfig({ roles: { review: [{ provider: "claude", model: "bad model!" }] } }),
    /invalid characters/,
  );
  // An OpenCode step may name its own OpenCode provider; other steps may not.
  assert.deepEqual(
    validateModelsConfig({ roles: { qa: [{ provider: "opencode", model: "big-pickle", opencode_provider: " opencode " }, { provider: "opencode", model: "m", opencode_provider: "" }] } }).roles.qa,
    [{ provider: "opencode", model: "big-pickle", opencode_provider: "opencode" }, { provider: "opencode", model: "m" }],
  );
  assert.throws(() => validateModelsConfig({ roles: { qa: [{ provider: "claude", model: "x", opencode_provider: "nvidia" }] } }), /only OpenCode steps/);
  assert.throws(() => validateModelsConfig({ roles: { qa: [{ provider: "opencode", model: "x", opencode_provider: "a/b" }] } }), /OpenCode provider id/);
});

test("saveModels writes models.json atomically and resetModels removes it", () => {
  const home = mkdtempSync(join(tmpdir(), "mission-models-"));
  const target = join(home, ".config", "agent-team", "models.json");
  const prevFile = process.env.TEAM_MODELS_FILE;
  const prevAdvisor = process.env.MISSION_ADVISOR;
  try {
    process.env.TEAM_MODELS_FILE = target;
    process.env.MISSION_ADVISOR = join(home, "advisor.py");
    writeFileSync(process.env.MISSION_ADVISOR, "# fake");
    const fakeRun = () => ({
      status: 0,
      stdout: JSON.stringify({
        models_file: existsSync(target) ? target : null,
        coordinators: ["antigravity", "claude", "codex", "opencode"],
        roles: {
          architecture: {
            chain: existsSync(target)
              ? [["antigravity", "gemini-4-neon-high"], ["claude", "opus"]]
              : [["antigravity", "claude-opus-5-5-high"], ["claude", "opus"]],
          },
        },
      }),
      stderr: "",
    });

    const saved = saveModels(
      {
        codex_model: null,
        opencode_model: "nvidia/nemotron-3-ultra-550b-a55b",
        roles: {
          architecture: [
            { provider: "antigravity", model: "gemini-4-neon-high" },
            { provider: "claude", model: "opus" },
          ],
        },
      },
      home,
      fakeRun,
    );
    assert.equal(saved.ok, true);
    assert.equal(existsSync(target), true);
    const written = JSON.parse(readFileSync(target, "utf8"));
    assert.equal(written.roles.architecture[0].model, "gemini-4-neon-high");
    assert.equal(saved.routing.roles.architecture.chain[0][1], "gemini-4-neon-high");

    const reset = resetModels(home, fakeRun);
    assert.equal(reset.ok, true);
    assert.equal(existsSync(target), false);
    assert.equal(reset.routing.models_file, null);
    assert.equal(reset.routing.roles.architecture.chain[0][1], "claude-opus-5-5-high");
  } finally {
    if (prevFile === undefined) delete process.env.TEAM_MODELS_FILE;
    else process.env.TEAM_MODELS_FILE = prevFile;
    if (prevAdvisor === undefined) delete process.env.MISSION_ADVISOR;
    else process.env.MISSION_ADVISOR = prevAdvisor;
    rmSync(home, { recursive: true, force: true });
  }
});
