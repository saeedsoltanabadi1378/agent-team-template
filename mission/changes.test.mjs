// Change history: one row per action, safe Keep/Undo, backfill, hand edits, privacy and
// the HTTP contract. Every test runs on its own temporary home.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendRow, ledgerPath, readRows } from "./ledger.mjs";
import { buildFixes, applyFix, undoFix } from "./model-fixes.mjs";
import { applyRule, undoRule, ruleTargets } from "./rules.mjs";
import { saveModels, resetModels, modelsHash, modelsPath, recordExternalModels, team } from "./team.mjs";
import { applyRoute, restoreRoute, routeState } from "./routes.mjs";
import { writeRoutes } from "./setup.mjs";
import { createSkill } from "./skill-create.mjs";
import { backfill, changeViews, listChanges, undoChange, keepChange } from "./changes.mjs";
import { createHandler } from "./server.mjs";

// advisor.py stand-in: built-in chains overridden by the temp home's models.json.
const ADVISOR = `const fs = require("node:fs");
const roles = { review: [["codex", null], ["claude", "sonnet"]], qa: [["antigravity", null], ["claude", "sonnet"]] };
let file = {};
try { file = JSON.parse(fs.readFileSync(process.env.FAKE_MODELS, "utf8")); } catch {}
const out = {};
for (const r of Object.keys({ ...roles, ...file.roles })) out[r] = { chain: file.roles?.[r]?.map((s) => [s.provider, s.model]) ?? roles[r] };
console.log(JSON.stringify({ roles: out, coordinators: [], models_file: null }));
`;
const ENV = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "TEAM_MODELS_FILE", "MISSION_SETTINGS_FILE", "MISSION_READONLY", "MISSION_ADVISOR", "MISSION_PYTHON", "FAKE_MODELS"];

function withHome(fn) {
  return async () => {
    const home = fs.mkdtempSync(join(tmpdir(), "mission-changes-"));
    const saved = ENV.map((k) => [k, process.env[k]]);
    for (const k of ENV) delete process.env[k];
    fs.writeFileSync(join(home, "advisor.cjs"), ADVISOR);
    process.env.MISSION_ADVISOR = join(home, "advisor.cjs");
    process.env.MISSION_PYTHON = process.execPath;
    process.env.FAKE_MODELS = join(home, ".config/agent-team/models.json");
    try {
      await fn(home);
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(home, { recursive: true, force: true });
    }
  };
}

const step = (provider, model = null) => ({ provider, model });
const REVIEW = [step("claude", "sonnet"), step("codex")];
const config = (roles) => ({ codex_model: null, opencode_model: null, roles });
const writeModels = (home, data, at) => {
  fs.mkdirSync(join(home, ".config/agent-team"), { recursive: true });
  fs.writeFileSync(modelsPath(home), JSON.stringify(data));
  if (at) fs.utimesSync(modelsPath(home), at, at);
};
const readModels = (home) => (fs.existsSync(modelsPath(home)) ? JSON.parse(fs.readFileSync(modelsPath(home), "utf8")) : null);
const summary = (home) => readRows(home).map((r) => `${r.kind}:${r.action}:${r.source}`);

const rightsize = {
  subagents: [{ agentType: "reviewer", model: "claude-opus-5-5", target: "claude-sonnet-5-6", light: 2, saving: 1, examples: [{ edits: 1 }] }],
  main: [
    { model: "claude-opus-5-5", target: "claude-sonnet-5-6", light: 6, saving: 2, examples: [{ edits: 0 }] },
    { model: "gpt-6.3-astra", target: "gpt-6.2-sol", light: 4, saving: 1.9, examples: [{ edits: 0 }] },
  ],
};
const AGENT = "---\nname: reviewer\nmodel: opus\n---\nReview things.\n";
function fixes(home) {
  fs.mkdirSync(join(home, ".claude/agents"), { recursive: true });
  const file = join(home, ".claude/agents/reviewer.md");
  if (!fs.existsSync(file)) fs.writeFileSync(file, AGENT);
  const list = buildFixes(rightsize, home);
  return { file, agent: list.find((f) => f.id === "agent:reviewer"), rule: list.find((f) => f.kind === "claude-rule"), codex: list.find((f) => f.kind === "codex-profile") };
}
const RULE = "Use pnpm in this repo, not npm.";
const learn = (home, id = "0123456789ab") => applyRule(home, { id, target: "claude", text: RULE }, ruleTargets(home));

test(
  "each fix, rule and skill action appends exactly one row; re-applying changes nothing",
  withHome(async (home) => {
    const { agent, rule, codex } = fixes(home);
    for (const f of [agent, rule, codex]) assert.ok(applyFix(home, f).changeId);
    const before = fs.readFileSync(join(home, ".config/agent-team/mission-applied.json"), "utf8");
    assert.equal(applyFix(home, agent).changed, false);
    assert.equal(applyFix(home, rule).changed, false);
    assert.throws(() => applyFix(home, codex), { code: "exists" });
    assert.equal(fs.readFileSync(join(home, ".config/agent-team/mission-applied.json"), "utf8"), before, "the stored previous value is kept");
    learn(home);
    const skill = await createSkill(home, { name: "release-notes", description: "Write the release notes.", body: "Do it." });
    assert.ok(skill.changeId);
    for (const f of [agent, rule, codex]) undoFix(home, f);
    undoRule(home, "0123456789ab");
    assert.deepEqual(summary(home), [
      "fix:apply:mission",
      "fix:apply:mission",
      "fix:apply:mission",
      "rule:apply:mission",
      "skill:create:mission",
      "fix:undo:mission",
      "fix:undo:mission",
      "fix:undo:mission",
      "rule:undo:mission",
    ]);
    const rows = readRows(home);
    for (const undo of rows.filter((r) => r.action === "undo")) assert.equal(rows.find((r) => r.id === undo.undoOf)?.ref, undo.ref);
    assert.deepEqual([rows[0].agentType, rows[0].alias, rows[2].model], ["reviewer", { from: "opus", to: "sonnet" }, { from: null, to: "gpt-6.2-sol" }]);

    // Privacy: names and ids only.
    const text = fs.readFileSync(ledgerPath(home), "utf8");
    for (const secret of [home, home.replaceAll("\\", "/"), JSON.stringify(home).slice(1, -1), "~/", "pnpm", "When you spawn", "hand the searching", "Do it."])
      assert.ok(!text.includes(secret), "history holds " + secret);
  }),
);

test(
  "a history that can't be written never fails the change",
  withHome(async (home) => {
    fs.mkdirSync(ledgerPath(home), { recursive: true });
    const { file, agent } = fixes(home);
    assert.deepEqual(applyFix(home, agent), { changed: true, changeId: null });
    assert.match(fs.readFileSync(file, "utf8"), /model: sonnet/);
    learn(home);
    assert.equal(saveModels(config({ review: REVIEW }), home).ok, true);
    applyRoute(home, { provider: "claude" });
    assert.equal(restoreRoute(home).restored, true);
    undoFix(home, agent);
    assert.equal(fs.readFileSync(file, "utf8"), AGENT);
  }),
);

test(
  "broken and half-written history lines are skipped",
  withHome(async (home) => {
    appendRow(home, { kind: "skill", action: "create", source: "mission", ref: "a" });
    fs.appendFileSync(ledgerPath(home), 'not json\n{"v":1,"id":"x"}\n{"v":1,"id":"half');
    appendRow(home, { kind: "skill", action: "create", source: "mission", ref: "b" });
    assert.deepEqual(
      readRows(home).map((r) => r.ref),
      ["a", "b"],
    );
  }),
);

test(
  "undo refuses when what was applied has changed, leaving file, state and history alone",
  withHome(async (home) => {
    const { file, agent, rule, codex } = fixes(home);
    for (const f of [agent, rule, codex]) applyFix(home, f);
    learn(home);
    const [agentRow, ruleRow, codexRow, learnedRow] = readRows(home);
    fs.writeFileSync(file, AGENT.replace("opus", "haiku"));
    // Both rule lines (the fix's and the learned one) are still there, but edited.
    const md = join(home, ".claude/CLAUDE.md");
    fs.writeFileSync(md, fs.readFileSync(md, "utf8").replace(/^- [^\r\n]*/gm, "$& Always."));
    const cfg = join(home, ".codex/config.toml");
    fs.writeFileSync(cfg, fs.readFileSync(cfg, "utf8").replace("gpt-6.2-sol", "other"));

    const state = () => [join(home, ".config/agent-team/mission-applied.json"), join(home, ".config/agent-team/mission-learned.json")].map((p) => fs.readFileSync(p, "utf8"));
    const before = state();
    assert.throws(() => undoFix(home, agent), { code: "conflict" });
    assert.throws(() => undoFix(home, rule), { code: "conflict" });
    assert.throws(() => undoRule(home, "0123456789ab"), { code: "conflict" });
    for (const row of [agentRow, ruleRow, codexRow, learnedRow]) assert.throws(() => undoChange(home, { id: row.id }), { code: "conflict" });
    assert.deepEqual(state(), before);
    assert.equal(readRows(home).length, 4);
    assert.match(fs.readFileSync(file, "utf8"), /model: haiku/);
    for (const view of changeViews(home)) assert.deepEqual([view.canUndo, typeof view.why], [false, "string"]);
  }),
);

const learnedFile = (home) => join(home, ".config/agent-team/mission-learned.json");

test(
  "a learned rule removed by hand: Undo only forgets it, Apply adds it again",
  withHome(async (home) => {
    learn(home);
    const md = join(home, ".claude/CLAUDE.md");
    fs.writeFileSync(md, "# mine\n");
    learn(home);
    assert.ok(fs.readFileSync(md, "utf8").includes(RULE));

    fs.writeFileSync(md, "# mine\n");
    fs.utimesSync(md, new Date(0), new Date(0));
    undoRule(home, "0123456789ab");
    assert.deepEqual([fs.readFileSync(md, "utf8"), fs.statSync(md).mtimeMs], ["# mine\n", 0], "the file is not written");
    assert.deepEqual(JSON.parse(fs.readFileSync(learnedFile(home), "utf8")), {});
    assert.equal(readRows(home).at(-1).action, "undo");

    learn(home);
    fs.writeFileSync(md, fs.readFileSync(md, "utf8").replace(RULE, RULE + " Always."));
    await serve(home, async (call) => {
      const refused = await call("/rules/undo", { method: "POST", body: { id: "0123456789ab" } });
      assert.deepEqual([refused.status, refused.json.error], [409, "The rule was edited by hand, so nothing was changed."]);
    });
  }),
);

// A state file written before `alias` / `add` were stored.
function asLegacy(home) {
  const state = join(home, ".config/agent-team/mission-applied.json");
  const old = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(state, "utf8"))).map(([k, v]) => [k, { at: v.at, file: v.file, kind: v.kind, previous: v.previous }]));
  fs.writeFileSync(state, JSON.stringify(old));
  fs.rmSync(ledgerPath(home));
}

test(
  "old state without the written value: not undoable once the file has changed since",
  withHome(async (home) => {
    const { file, agent, codex } = fixes(home);
    for (const f of [agent, codex]) applyFix(home, f);
    asLegacy(home);
    // Someone picked other models by hand, well after the fix.
    const later = new Date(Date.now() + 60000);
    const cfg = join(home, ".codex/config.toml");
    fs.writeFileSync(file, AGENT.replace("opus", "haiku"));
    fs.writeFileSync(cfg, fs.readFileSync(cfg, "utf8").replace("gpt-6.2-sol", "other"));
    for (const f of [file, cfg]) fs.utimesSync(f, later, later);
    const before = [fs.readFileSync(file, "utf8"), fs.readFileSync(cfg, "utf8")];

    assert.equal(backfill(home), 0);
    for (const f of [agent, codex]) assert.throws(() => undoFix(home, f), { code: "conflict" });
    assert.deepEqual([fs.readFileSync(file, "utf8"), fs.readFileSync(cfg, "utf8")], before);
  }),
);

test(
  "old state with an untouched file is completed by the backfill, so later edits elsewhere don't block Undo",
  withHome(async (home) => {
    const { file, agent } = fixes(home);
    applyFix(home, agent);
    asLegacy(home);
    assert.equal(backfill(home), 1);
    const later = new Date(Date.now() + 60000);
    fs.appendFileSync(file, "More.\n");
    fs.utimesSync(file, later, later);
    assert.equal(undoChange(home, { id: readRows(home)[0].id }).ok, true);
    assert.equal(fs.readFileSync(file, "utf8"), AGENT + "More.\n");
  }),
);

test(
  "keys added under [profiles.light] stop the undo of that profile",
  withHome(async (home) => {
    const { codex } = fixes(home);
    applyFix(home, codex);
    const cfg = join(home, ".codex/config.toml");
    fs.appendFileSync(cfg, 'model_reasoning_effort = "low"\n');
    const text = fs.readFileSync(cfg, "utf8");
    assert.throws(() => undoFix(home, codex), { code: "conflict" });
    assert.equal(fs.readFileSync(cfg, "utf8"), text);
    assert.deepEqual([changeViews(home)[0].canUndo, changeViews(home)[0].why], [false, "Settings were added under [profiles.light]."]);
  }),
);

test(
  "route undo leaves a half-edited models.json alone",
  withHome(async (home) => {
    const { changeId } = saveModels(config({ review: REVIEW }), home);
    const half = '{"roles": {"review": [';
    fs.writeFileSync(modelsPath(home), half);
    assert.throws(() => undoChange(home, { id: changeId }), { code: "conflict" });
    assert.equal(fs.readFileSync(modelsPath(home), "utf8"), half);
    assert.equal(readRows(home).filter((r) => r.action === "undo").length, 0);
    assert.deepEqual([changeViews(home)[0].canUndo, changeViews(home)[0].why], [false, "models.json can't be read."]);
  }),
);

test(
  "a move made before history was kept is closed when it is restored",
  withHome(async (home) => {
    saveModels(config({ review: REVIEW }), home);
    applyRoute(home, { provider: "claude" });
    const state = join(home, ".config/agent-team/mission-route.json");
    const { changeId, ...old } = JSON.parse(fs.readFileSync(state, "utf8"));
    assert.ok(changeId);
    fs.writeFileSync(state, JSON.stringify(old));
    fs.rmSync(ledgerPath(home));
    backfill(home);
    const move = readRows(home).find((r) => r.kind === "auto");
    assert.equal(restoreRoute(home).restored, true);
    assert.equal(readRows(home).at(-1).of, move.id);
    assert.equal(changeViews(home).find((v) => v.id === move.id).active, false);
  }),
);

test(
  "HTTP: a saved change to one role's chain is undone, other roles kept",
  withHome(async (home) => {
    const roles = { review: REVIEW, implement: [step("codex"), step("claude", "sonnet")] };
    saveModels(config(roles), home);
    await serve(home, async (call) => {
      const put = await call("/team/models", { method: "PUT", body: { ...config({ ...roles, implement: [step("antigravity", "gemini-4-neon-high")] }), base: modelsHash(home) } });
      assert.equal(put.status, 200);
      // A later edit to another role must survive the undo.
      saveModels(config({ review: [step("codex")], implement: [step("antigravity", "gemini-4-neon-high")] }), home);
      const undone = await call("/changes/undo", { method: "POST", body: { id: put.json.changeId, base: modelsHash(home) } });
      assert.equal(undone.status, 200, JSON.stringify(undone.json));
      assert.deepEqual(readModels(home).roles, { review: [step("codex")], implement: roles.implement });
    });
  }),
);

test(
  "Changes view: Keep and Undo through the timeline, also for fixes no longer suggested",
  withHome(async (home) => {
    const { file, agent, rule } = fixes(home);
    applyFix(home, agent);
    applyFix(home, rule);
    learn(home);
    const [agentRow, ruleRow, learnedRow] = readRows(home);
    const kept = keepChange(home, { id: ruleRow.id });
    assert.equal(keepChange(home, { id: ruleRow.id }).keptAt, kept.keptAt);
    for (const row of [agentRow, ruleRow, learnedRow]) assert.equal(undoChange(home, { id: row.id }).ok, true);
    assert.equal(fs.readFileSync(file, "utf8"), AGENT);
    assert.throws(() => undoChange(home, { id: agentRow.id }), { code: "undone" });
    assert.throws(() => keepChange(home, { id: agentRow.id }), { code: "undone" });
    assert.throws(() => undoChange(home, { id: "nope" }), { code: "missing" });
    const { changes } = listChanges(home);
    assert.equal(changes.length, 6);
    assert.deepEqual(
      changes.map((c) => c.impact.verdict),
      ["none", "none", "none", "scanning", "scanning", "scanning"],
    );
    const view = changes.find((c) => c.id === ruleRow.id);
    assert.ok(view.keptAt && view.undoneAt && !view.canUndo);
  }),
);

test(
  "saving and resetting routes: one row each, base check, and undo of only what changed",
  withHome(async (home) => {
    const first = saveModels(config({ review: REVIEW }), home);
    assert.ok(first.changeId);
    assert.equal(first.routing.models_hash, modelsHash(home));
    assert.equal(team(home).routing.models_hash, modelsHash(home));
    assert.equal(saveModels(config({ review: REVIEW }), home).changeId, null, "an identical save is not a change");
    assert.throws(() => saveModels(config({}), home, undefined, { base: "none" }), { code: "stale" });
    assert.throws(() => resetModels(home, undefined, { base: "none" }), { code: "stale" });

    const [row] = readRows(home);
    assert.deepEqual(row.roles, ["review"]);
    assert.deepEqual(row.diff[0].before, [step("codex"), step("claude", "sonnet")]);
    assert.equal(row.before, null);

    // Nothing else changed: undo restores "no file".
    assert.equal(undoChange(home, { id: row.id, base: modelsHash(home) }).ok, true);
    assert.equal(readModels(home), null);

    // A later change to another role stays when an earlier one is undone.
    writeModels(home, { roles: { qa: [step("claude", "opus")] } });
    recordExternalModels(home);
    const a = saveModels({ codex_model: "gpt-6.2-sol", roles: { qa: [step("claude", "opus")], review: REVIEW } }, home);
    const b = saveModels({ codex_model: "gpt-6.2-sol", roles: { qa: [step("codex")], review: REVIEW } }, home);
    assert.equal(undoChange(home, { id: a.changeId }).ok, true);
    assert.deepEqual(readModels(home), { opencode_model: null, roles: { qa: [step("codex")] } });
    assert.equal(changeViews(home).find((c) => c.id === b.changeId).canUndo, true);

    // The same role changed again: 409 with the conflicting role.
    const c = saveModels(config({ qa: [step("antigravity")] }), home);
    assert.throws(
      () => undoChange(home, { id: b.changeId }),
      (e) => e.code === "conflict" && e.conflicts.includes("qa"),
    );
    assert.match(changeViews(home).find((v) => v.id === b.changeId).why, /qa/);

    const before = readModels(home);
    const reset = resetModels(home);
    assert.ok(reset.changeId && c.changeId);
    assert.equal(undoChange(home, { id: reset.changeId }).ok, true);
    assert.deepEqual(readModels(home), before);
    assert.equal(recordExternalModels(home), null, "own writes are not recorded again");
    assert.ok(summary(home).every((s) => s.startsWith("route:")));
    assert.equal(summary(home).filter((s) => s.endsWith(":external")).length, 1, "only the hand edit above");
  }),
);

test(
  "setup routes are recorded with their own source",
  withHome(async (home) => {
    writeRoutes(home, ["claude"]);
    assert.deepEqual(summary(home), ["route:set:setup"]);
  }),
);

test(
  "hand edits to models.json are recorded once, and not at all when read-only",
  withHome(async (home) => {
    assert.equal(recordExternalModels(home), null, "first look only remembers");
    writeModels(home, config({ review: REVIEW }), new Date("2026-12-01T10:00:00Z"));
    process.env.MISSION_READONLY = "1";
    assert.deepEqual(listChanges(home).changes, []);
    assert.equal(fs.existsSync(ledgerPath(home)), false);
    delete process.env.MISSION_READONLY;

    assert.equal(recordExternalModels(home).source, "external");
    assert.equal(recordExternalModels(home), null);
    fs.writeFileSync(modelsPath(home), "{ half");
    assert.equal(recordExternalModels(home), null);
    fs.rmSync(modelsPath(home));
    assert.equal(recordExternalModels(home).action, "reset");
    assert.deepEqual(summary(home), ["route:set:external", "route:reset:external"]);
    assert.equal(readRows(home)[0].at, Date.parse("2026-12-01T10:00:00Z"));
  }),
);

test(
  "auto-route: one row to move, one to restore; no route undo while it is active",
  withHome(async (home) => {
    const saved = saveModels(config({ review: REVIEW }), home);
    applyRoute(home, { provider: "claude", auto: true });
    const move = readRows(home).at(-1);
    assert.deepEqual([move.kind, move.action, move.source, move.roles], ["auto", "apply", "auto", ["review"]]);
    assert.equal(routeState(home).changeId, move.id);
    assert.equal(changeViews(home).find((v) => v.id === move.id).active, true);
    assert.throws(() => undoChange(home, { id: saved.changeId }), { code: "auto-route" });
    assert.throws(() => undoChange(home, { id: move.id }), { code: "not-undoable" });
    assert.equal(changeViews(home).find((v) => v.id === saved.changeId).canUndo, false);
    assert.equal(restoreRoute(home).restored, true);
    assert.deepEqual(summary(home), ["route:set:mission", "auto:apply:auto", "auto:restore:mission"]);
    const view = changeViews(home).find((v) => v.id === move.id);
    assert.deepEqual([view.active, view.restore, view.restoredAt > 0], [false, "restored", true]);

    applyRoute(home, { provider: "claude" });
    writeModels(home, config({ review: [step("antigravity")] }));
    assert.equal(restoreRoute(home, { source: "auto" }).restored, false);
    assert.deepEqual(summary(home).slice(3), ["auto:apply:mission", "route:set:external", "auto:restore-skipped:auto"]);
  }),
);

test(
  "backfill records active changes once, after the fact",
  withHome(async (home) => {
    const { agent, rule, codex } = fixes(home);
    for (const f of [agent, rule, codex]) applyFix(home, f);
    learn(home);
    saveModels(config({ review: REVIEW }), home);
    applyRoute(home, { provider: "claude" });
    // As left by a version without history: no ledger and no details in the state file.
    fs.rmSync(ledgerPath(home));
    const state = join(home, ".config/agent-team/mission-applied.json");
    const old = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(state, "utf8"))).map(([k, v]) => [k, { at: v.at, file: v.file, kind: v.kind, previous: v.previous }]));
    fs.writeFileSync(state, JSON.stringify(old));

    process.env.MISSION_READONLY = "1";
    assert.equal(backfill(home), 0);
    delete process.env.MISSION_READONLY;
    assert.equal(backfill(home), 5);
    assert.equal(backfill(home), 0);
    const rows = readRows(home);
    assert.deepEqual(rows.map((r) => r.kind).sort(), ["auto", "fix", "fix", "fix", "rule"]);
    assert.ok(rows.every((r) => r.source === "backfill"));
    assert.equal(rows.find((r) => r.ref === "agent:reviewer").alias.to, "sonnet");
    for (const r of rows.filter((r) => r.kind !== "auto")) assert.equal(undoChange(home, { id: r.id }).ok, true, r.ref);
  }),
);

// ---- HTTP ----
async function serve(home, fn) {
  let host = "";
  const server = http.createServer(createHandler({ host: () => host, home }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  host = "127.0.0.1:" + server.address().port;
  const call = (path, { method = "GET", body, headers } = {}) =>
    new Promise((ok, fail) => {
      const h = headers ?? (method === "GET" ? {} : { "Content-Type": "application/json", Origin: "http://" + host });
      const req = http.request("http://" + host + path, { method, headers: h }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => ok({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString("utf8") || "null") }));
      });
      req.on("error", fail);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  try {
    await fn(call, host);
  } finally {
    server.close();
  }
}
const fixture = (name) => JSON.parse(fs.readFileSync(new URL("./fixtures/" + name, import.meta.url), "utf8"));

test(
  "HTTP: change endpoints are guarded, answer like the fixtures and refuse stale writes",
  withHome(async (home) => {
    // One question-only Opus session, so right-sizing offers the Explore rule.
    const proj = join(home, ".claude/projects/C--work-app");
    fs.mkdirSync(proj, { recursive: true });
    const at = (s) => new Date(Date.now() - 3600e3 + s * 1000).toISOString();
    const rows = [
      { type: "user", cwd: join(home, "work"), sessionId: "s", timestamp: at(1), message: { role: "user", content: "where is it?" } },
      { type: "assistant", timestamp: at(2), message: { id: "m", model: "claude-opus-5-5", role: "assistant", content: [{ type: "tool_use", id: "t", name: "Read", input: { file_path: "a.ts" } }], usage: { input_tokens: 90000, output_tokens: 900 } } },
    ];
    fs.writeFileSync(join(proj, "s.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");

    await serve(home, async (call, host) => {
      for (const path of ["/changes/undo", "/changes/keep", "/advisors/suggestions/apply"]) {
        assert.equal((await call(path, { method: "POST", body: { id: "x" }, headers: { "Content-Type": "application/json" } })).status, 403);
        assert.equal((await call(path, { method: "POST", body: { id: "x" }, headers: { "Content-Type": "text/plain", Origin: "http://" + host } })).status, 403);
        assert.equal((await call(path, { method: "POST", body: { id: "x" }, headers: { "Content-Type": "application/json", Origin: "http://evil.example" } })).status, 403);
        const missing = await call(path, { method: "POST", body: { id: "x" } });
        assert.deepEqual([missing.status, missing.json.code], [404, "missing"]);
      }

      const health = await call("/advisors/health?days=30");
      assert.deepEqual([health.status, Object.keys(health.json)], [200, Object.keys(fixture("advisors-health.json"))]);
      const attention = await call("/attention");
      assert.deepEqual(Object.keys(attention.json), ["items", "warnings", "checked"]);
      assert.equal((await call("/changes?scan=0")).status, 200);

      const listed = await call("/models/fixes?days=7");
      const fix = listed.json.fixes.find((f) => f.group === "main");
      assert.equal(fix.changeId, null);
      const applied = await call("/models/fixes/apply", { method: "POST", body: { id: fix.id, days: 7 } });
      assert.equal(applied.status, 200, JSON.stringify(applied.json));
      assert.ok(applied.json.changeId);
      assert.equal(applied.json.fixes.find((f) => f.id === fix.id).changeId, applied.json.changeId);
      assert.deepEqual(Object.keys(applied.json), Object.keys(fixture("models-fixes-apply.json").success.body));

      const teamBody = (await call("/team")).json;
      assert.equal(teamBody.routing.models_hash, "none");
      const put = await call("/team/models", { method: "PUT", body: { ...config({ review: REVIEW }), base: "none" } });
      assert.equal(put.status, 200);
      assert.deepEqual(Object.keys(put.json).sort(), Object.keys(fixture("team-models-put.json").success.body).sort());
      const stale = await call("/team/models", { method: "PUT", body: { ...config({}), base: "none" } });
      assert.deepEqual([stale.status, stale.json.code, stale.json.base], [409, "stale", modelsHash(home)]);
      assert.equal((await call("/team/models?base=none", { method: "DELETE" })).status, 409);

      const list = (await call("/changes")).json;
      const sample = fixture("changes.json");
      assert.deepEqual(Object.keys(list), Object.keys(sample));
      assert.equal(list.changes.length, 2);
      // Everything served is a field the fixtures document.
      const known = new Set(sample.changes.flatMap(Object.keys));
      for (const change of list.changes) {
        assert.deepEqual(
          Object.keys(change).filter((k) => !known.has(k)),
          [],
        );
        assert.deepEqual(Object.keys(change.impact).sort(), Object.keys(sample.changes[0].impact).sort());
      }

      const route = list.changes.find((c) => c.kind === "route");
      const keep = await call("/changes/keep", { method: "POST", body: { id: route.id } });
      assert.deepEqual(Object.keys(keep.json), Object.keys(fixture("changes-keep.json").success.body));
      const staleUndo = await call("/changes/undo", { method: "POST", body: { id: route.id, base: "none" } });
      assert.deepEqual([staleUndo.status, staleUndo.json.code], [409, "stale"]);
      const undone = await call("/changes/undo", { method: "POST", body: { id: route.id, base: modelsHash(home) } });
      assert.equal(undone.status, 200);
      assert.deepEqual(Object.keys(undone.json), Object.keys(fixture("changes-undo.json").success.body));
      const again = await call("/changes/undo", { method: "POST", body: { id: route.id } });
      assert.deepEqual([again.status, again.json.code], [409, "undone"]);
    });
  }),
);
