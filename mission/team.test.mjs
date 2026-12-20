import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scoreRows, routing } from "./team.mjs";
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
