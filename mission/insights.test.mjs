import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionInsights, teamInsights, concurrency, chains } from "./insights.mjs";
import { parseSkillLog } from "./insights-data.mjs";
import { buildWorkflow } from "./workflow.mjs";
import { sampleWorkflow } from "./execution.mjs";

const T = Date.UTC(2026, 11, 1, 10);
const at = (m) => T + m * 60000;
const threads = [
  { id: "lead", depth: 0 },
  { id: "a", depth: 1, name: "Alpha", model: "m1" },
  { id: "b", depth: 1, name: "Beta", model: "m2" },
];
const worker = (m, child, ok, done, extra = {}) => ({
  t: at(m),
  nativeWorker: true,
  childId: child,
  input: { task_name: child === "a" ? "Alpha" : "Beta" },
  ok,
  resultAt: at(done),
  hasResult: true,
  delivery: "acknowledged",
  ...extra,
});

test("concurrency splits parallel and serial time", () => {
  const c = concurrency([
    { start: 0, end: 10 },
    { start: 5, end: 15 },
    { start: 20, end: 25 },
  ]);
  assert.deepEqual(c, { peak: 2, busy: 20, parallel: 5, serial: 15 });
});

test("empty workflow yields no findings", () => {
  assert.deepEqual(sessionInsights(null).findings, []);
  assert.equal(sessionInsights(buildWorkflow([])).metrics, null);
});

test("sample session reports evidence-backed findings", () => {
  const ins = sessionInsights(sampleWorkflow());
  assert.ok(ins.metrics.dispatches >= 5);
  assert.equal(ins.communication.unacknowledged, 1);
  assert.equal(ins.communication.peer, 1);
  // Verify → Review is forward progress in practice, not rework.
  assert.equal(ins.rework.loopCount, 0);
  assert.ok(ins.findings.some((f) => f.id === "advisor-fails" && /quota/.test(f.title)));
  for (const f of ins.findings) if (f.severity !== "good") assert.ok(f.evidence.length > 0, f.id);
});

test("back-to-back assignments, follow-ups, failures and rework loops", () => {
  const wf = buildWorkflow(
    [
      worker(0, "a", true, 10),
      worker(11, "b", false, 20),
      worker(21, "a", true, 25, { exchange: "followup" }),
      { t: at(26), tool: "Edit", input: { file_path: "x.js" }, ok: true },
      { t: at(27), tool: "shell", cmd: "node --test", ok: false },
      { t: at(28), tool: "Edit", input: { file_path: "x.js" }, ok: true },
      { t: at(29), tool: "shell", cmd: "node --test", ok: true },
    ],
    { coordinator: "Lead", threads },
  );
  const ins = sessionInsights(wf);
  const ids = ins.findings.map((f) => f.id);
  assert.ok(ids.includes("serial"), ids.join());
  assert.ok(ids.includes("no-parallel"));
  assert.ok(ids.includes("failed-agents"));
  assert.ok(ids.includes("rework"));
  assert.ok(ids.includes("failed-checks"));
  assert.ok(ids.some((id) => id.startsWith("followups-")));
  assert.equal(ins.rework.lastCheck.ok, true);
  const alpha = ins.agents.find((a) => a.name === "Alpha");
  assert.equal(alpha.dispatches, 2);
  assert.equal(alpha.followups, 1);
  assert.equal(alpha.successRate, 1);
  assert.equal(ins.agents.find((a) => a.name === "Beta").successRate, 0);
  assert.equal(ins.findings[0].severity, "risk");
});

test("overlapping workers count as parallel and are not flagged as serial", () => {
  const ins = sessionInsights(buildWorkflow([worker(0, "a", true, 10), worker(2, "b", true, 12)], { threads }));
  assert.equal(ins.metrics.peak, 2);
  assert.equal(ins.metrics.parallel, 8 * 60000);
  assert.ok(!ins.findings.some((f) => f.id === "serial" || f.id === "no-parallel"));
});

const row = (m, role, outcome, extra = {}) => ({
  t: at(m),
  ms: 30000,
  role,
  provider: "codex",
  model: "x",
  outcome,
  parents: { t3: "s1" },
  ...extra,
});

test("chains group fallbacks after a failure within one session and role", () => {
  const c = chains([
    row(0, "review", "quota", { provider: "opencode" }),
    row(1, "review", "success"),
    row(30, "review", "success"),
    row(31, "qa", "success"),
  ]);
  assert.equal(c.length, 3);
  assert.equal(c[0].attempts, 2);
  assert.equal(c[0].firstOk, false);
  assert.equal(c[0].ok, true);
});

test("team insights attribute fallbacks and judge skill changes", () => {
  const now = at(60 * 24 * 20);
  const change = at(60 * 24 * 10);
  const rows = [];
  for (let i = 0; i < 6; i++)
    rows.push(row(60 * 24 * (2 + i * 0.5), "review", "success", { parents: { t3: "b" + i } }));
  for (let i = 0; i < 6; i++) {
    const m = 60 * 24 * (11 + i);
    rows.push(row(m, "review", "quota", { provider: "opencode", model: "y", parents: { t3: "a" + i } }));
    rows.push(row(m + 1, "review", "success", { parents: { t3: "a" + i } }));
  }
  const ins = teamInsights(rows, {
    changes: { "team-reviewer": [change] },
    skillForRole: (r) => (r === "review" ? "team-reviewer" : null),
    now,
  });
  const y = ins.models.find((m) => m.model === "y");
  assert.equal(y.fallbacks, 6);
  assert.equal(y.rate, 0);
  const skill = ins.skills.find((s) => s.skill === "team-reviewer");
  assert.equal(skill.verdict, "worse");
  assert.equal(skill.before.firstTry, 1);
  assert.equal(skill.after.firstTry, 0);
  assert.ok(ins.findings.some((f) => f.id === "skill-team-reviewer"));
  assert.ok(ins.findings.some((f) => f.id.startsWith("model-opencode")));
  assert.equal(ins.totals.n, 12);
});

test("skill git log parsing keeps only valid skill folders", () => {
  const log =
    "1797925766\n\nskills/team-qa/SKILL.md\nskills/team/SKILL.md\nREADME.md\n1797712883\n\nskills/team-qa/x.md\nskills/../evil/a\n";
  assert.deepEqual(parseSkillLog(log), { "team-qa": [1797712883000, 1797925766000], team: [1797925766000] });
});
