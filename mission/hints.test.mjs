import test from "node:test";
import assert from "node:assert/strict";
import { facets, sessionHints, commandVerb, commandVerbs, candidates, aggregateHints, instructionFor, skillDraft } from "./hints.mjs";
import { actionsFromRows, buildWorkflow } from "./workflow.mjs";

const INSTALLED = [
  { id: "1", name: "team-db-administrator", description: "DB work" },
  { id: "2", name: "team-reviewer", description: "Code review" },
  { id: "3", name: "team-qa", description: "QA tests" },
  { id: "4", name: "team-verifier", description: "Verify" },
  { id: "5", name: "team-planner", description: "Plan" },
  { id: "6", name: "team-frontend-developer", description: "Frontend" },
  { id: "7", name: "team-designer", description: "Design" },
];

const claudeRow = (iso, tool, input, id = "t1", isError = false) => [
  { timestamp: iso, type: "assistant", message: { content: [{ type: "tool_use", id, name: tool, input }] } },
  { timestamp: iso, type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: isError ? "failed" : "ok", is_error: isError }] } },
];

test("Claude migration edit without DBA triggers warn hint with DB edits evidence", () => {
  const rows = claudeRow("2026-12-20T10:00:00Z", "Edit", { file_path: "/secret-repo/migrations/001.sql" });
  const actions = actionsFromRows(rows);
  const f = facets(actions, { source: "Claude Code" });
  assert.equal(f.db, 1);
  assert.equal(f.edits, 1);
  assert.equal(f.coverage, "full");

  const hints = sessionHints({ facets: f, workflow: buildWorkflow(actions), source: "Claude Code", installed: INSTALLED, sessionKey: "abc123" });
  const dbHint = hints.find((h) => h.rule === "missed-skill" && h.skill === "team-db-administrator");
  assert.ok(dbHint);
  assert.equal(dbHint.level, "warn");
  assert.equal(dbHint.id, "missed-skill:team-db-administrator:abc123");
  assert.deepEqual(dbHint.evidence, [{ label: "DB edits", n: 1 }]);
  assert.doesNotMatch(JSON.stringify(hints), /secret-repo|001\.sql/);
});

test("commit + push without review triggers reviewer hint; review after last edit clears it", () => {
  const rowsNoReview = [
    ...claudeRow("2026-12-20T10:00:00Z", "Edit", { file_path: "src/app.mjs" }, "t1"),
    ...claudeRow("2026-12-20T10:01:00Z", "Bash", { command: "git commit -m 'secret msg'" }, "t2"),
    ...claudeRow("2026-12-20T10:02:00Z", "Bash", { command: "git push origin main" }, "t3"),
  ];
  const a1 = actionsFromRows(rowsNoReview);
  const f1 = facets(a1, { source: "Claude Code" });
  const h1 = sessionHints({ facets: f1, workflow: buildWorkflow(a1), source: "Claude Code", installed: INSTALLED });
  const unrev = h1.find((h) => h.rule === "unreviewed");
  assert.ok(unrev);
  assert.equal(unrev.level, "warn");
  assert.equal(unrev.skill, "team-reviewer");

  // Review AFTER last edit -> no unreviewed hint
  const rowsReviewed = [
    ...claudeRow("2026-12-20T10:00:00Z", "Edit", { file_path: "src/app.mjs" }, "t1"),
    ...claudeRow("2026-12-20T10:00:30Z", "Skill", { skill: "team-reviewer" }, "t2"),
    ...claudeRow("2026-12-20T10:01:00Z", "Bash", { command: "git commit -m 'ok'" }, "t3"),
    ...claudeRow("2026-12-20T10:02:00Z", "Bash", { command: "git push" }, "t4"),
  ];
  const a2 = actionsFromRows(rowsReviewed);
  const f2 = facets(a2, { source: "Claude Code" });
  const h2 = sessionHints({ facets: f2, workflow: buildWorkflow(a2), source: "Claude Code", installed: INSTALLED });
  assert.equal(h2.find((h) => h.rule === "unreviewed"), undefined);

  // Review BEFORE last edit -> unreviewed hint still fires (R3)
  const rowsStaleReview = [
    ...claudeRow("2026-12-20T10:00:00Z", "Skill", { skill: "team-reviewer" }, "t1"),
    ...claudeRow("2026-12-20T10:01:00Z", "Edit", { file_path: "src/app.mjs" }, "t2"),
    ...claudeRow("2026-12-20T10:02:00Z", "Bash", { command: "git commit -m 'late edit'" }, "t3"),
  ];
  const a3 = actionsFromRows(rowsStaleReview);
  const f3 = facets(a3, { source: "Claude Code" });
  const h3 = sessionHints({ facets: f3, workflow: buildWorkflow(a3), source: "Claude Code", installed: INSTALLED });
  assert.ok(h3.find((h) => h.rule === "unreviewed"));
});

test("failure -> edit -> failure x2 triggers rework hint suggesting team-qa", () => {
  const rows = [
    ...claudeRow("2026-12-20T10:00:00Z", "Bash", { command: "npm test" }, "t1", true),
    ...claudeRow("2026-12-20T10:01:00Z", "Edit", { file_path: "src/a.mjs" }, "t2", false),
    ...claudeRow("2026-12-20T10:02:00Z", "Bash", { command: "npm test" }, "t3", true),
    ...claudeRow("2026-12-20T10:03:00Z", "Edit", { file_path: "src/a.mjs" }, "t4", false),
    ...claudeRow("2026-12-20T10:04:00Z", "Bash", { command: "npm test" }, "t5", true),
  ];
  const actions = actionsFromRows(rows);
  const f = facets(actions, { source: "Claude Code" });
  assert.equal(f.reworkCycles, 2);
  assert.equal(f.testFails, 3);

  const hints = sessionHints({ facets: f, workflow: buildWorkflow(actions), source: "Claude Code", installed: INSTALLED });
  const rework = hints.find((h) => h.rule === "rework" && h.skill === "team-qa");
  assert.ok(rework);
  assert.equal(rework.level, "warn");
  assert.ok(hints.every((h) => h.level === "warn" || h.level === "info"));
});

test("Codex exec JS-wrapped fixture extracts patch headers only and ignores patch bodies", () => {
  const jsExec = `
    await tools.apply_patch(\`*** Begin Patch
*** Update File: src/server.mjs
@@ -1,2 +1,4 @@
+// migrations/999.sql should NOT count as a DB edit
+// git push origin main should NOT count as a push
+export const ok = true;
*** Add File: migrations/002_init.sql
+CREATE TABLE t(id int);
*** End Patch\`);
    await tools.exec_command({ cmd: "npm test" });
  `;
  const rows = [
    {
      timestamp: "2026-12-20T11:00:00Z",
      type: "response_item",
      payload: { type: "custom_tool_call", call_id: "c1", name: "exec", input: jsExec },
    },
    {
      timestamp: "2026-12-20T11:00:05Z",
      type: "response_item",
      payload: { type: "custom_tool_call_output", call_id: "c1", output: "exit_code: 0" },
    },
  ];
  const actions = actionsFromRows(rows);
  const f = facets(actions, { source: "Codex" });
  assert.equal(f.coverage, "full");
  assert.equal(f.edits, 2);
  assert.equal(f.db, 1); // only migrations/002_init.sql, NOT the comment in patch body
  assert.equal(f.pushes, 0); // NOT git push from patch body
  assert.equal(f.tests, 1);

  // Opaque exec call -> coverage "partial" -> absence rules suppressed
  const opaqueRows = [
    ...rows,
    {
      timestamp: "2026-12-20T11:01:00Z",
      type: "response_item",
      payload: { type: "custom_tool_call", call_id: "c2", name: "exec", input: "await tools.exec_command(dynamicCmd);" },
    },
  ];
  const fPartial = facets(actionsFromRows(opaqueRows), { source: "Codex" });
  assert.equal(fPartial.coverage, "partial");
  const hintsPartial = sessionHints({ facets: fPartial, source: "Codex", installed: INSTALLED });
  assert.equal(hintsPartial.find((h) => h.rule === "missed-skill"), undefined);
});

test("Codex SKILL.md read counts as activation; Claude read without invoke triggers read-not-invoked", () => {
  const rows = claudeRow("2026-12-20T12:00:00Z", "Read", { file_path: "/home/u/.agents/skills/team-qa/SKILL.md" });
  const actions = actionsFromRows(rows);

  const fCodex = facets(actions, { source: "Codex" });
  assert.ok(fCodex.used.includes("team-qa"));
  const hCodex = sessionHints({ facets: fCodex, source: "Codex", installed: INSTALLED });
  assert.equal(hCodex.find((h) => h.rule === "read-not-invoked"), undefined);

  const fClaude = facets(actions, { source: "Claude Code" });
  assert.ok(!fClaude.used.includes("team-qa"));
  const hClaude = sessionHints({ facets: fClaude, source: "Claude Code", installed: INSTALLED });
  const rni = hClaude.find((h) => h.rule === "read-not-invoked" && h.skill === "team-qa");
  assert.ok(rni);
  assert.equal(rni.level, "info");
});

test("uninstalled skills are never suggested; plugin-prefixed installed skills match", () => {
  const rows = claudeRow("2026-12-20T10:00:00Z", "Edit", { file_path: "migrations/001.sql" });
  const f = facets(actionsFromRows(rows), { source: "Claude Code" });

  // Not installed -> empty
  assert.deepEqual(sessionHints({ facets: f, source: "Claude Code", installed: [{ id: "x", name: "other-skill" }] }), []);

  // Plugin-prefixed -> matched and suggested
  const hints = sessionHints({
    facets: f,
    source: "Claude Code",
    installed: [{ id: "p1", name: "acme:team-db-administrator" }],
  });
  assert.equal(hints.length, 1);
  assert.equal(hints[0].skill, "acme:team-db-administrator");
});

test("docs-only edits do not trigger plan or test hints", () => {
  const rows = Array.from({ length: 10 }, (_, i) =>
    claudeRow(`2026-12-20T10:0${i}:00Z`, "Edit", { file_path: `docs/guide-${i}.md` }, `t${i}`),
  ).flat();
  const actions = actionsFromRows(rows);
  const f = facets(actions, { source: "Claude Code" });
  assert.equal(f.edits, 10);
  assert.equal(f.docs, 10);
  const hints = sessionHints({ facets: f, workflow: buildWorkflow(actions), source: "Claude Code", installed: INSTALLED });
  assert.equal(hints.find((h) => h.skill === "team-planner"), undefined);
  assert.equal(hints.find((h) => h.skill === "team-verifier" || h.skill === "team-qa"), undefined);
});

test("commandVerb allowlists programs/subcommands, strips env/heredocs, unwraps shells, drops secrets", () => {
  assert.equal(commandVerb("cat secret.txt"), null);
  assert.equal(commandVerb("cd C:\\Users\\x"), null);
  assert.equal(commandVerb("TOKEN=abc npm test"), "npm test");
  assert.equal(commandVerb("API_KEY=xyz FOO=1 git -C /repo commit -m 'hello'"), "git commit");
  assert.equal(commandVerb('bash -lc "git push origin feature/secret-branch"'), "git push");
  assert.equal(commandVerb('powershell -Command "git status"'), "git status");
  assert.equal(
    commandVerb("git commit -m \"$(cat <<'EOF'\nsecret body\npassword=123\nEOF\n)\""),
    "git commit",
  );
  assert.equal(commandVerb("cd mission && node --test hints.test.mjs"), "node --test");
  assert.equal(commandVerb("npm run build -- --secret-flag"), "npm build");
  assert.equal(commandVerb("npm run my-private-script"), "npm run");
});

test("candidates requires min 3 steps and >=3 sessions, with no leaked arguments", () => {
  const mk = (key, verbs) => ({ key, title: `Session ${key}`, source: "Claude Code", verbs });
  // Only 2 sessions -> below threshold
  assert.deepEqual(
    candidates([mk("s1", ["git add", "git commit", "git push"]), mk("s2", ["git add", "git commit", "git push"])]),
    [],
  );

  // 3 sessions -> qualifies
  const res = candidates([
    mk("s1", ["git add", "git add", "git commit", "git push"]),
    mk("s2", ["npm test", "git add", "git commit", "git push"]),
    mk("s3", ["git add", "git commit", "git push"]),
  ]);
  assert.equal(res.length, 1);
  assert.deepEqual(res[0].steps, ["git add", "git commit", "git push"]);
  assert.equal(res[0].sessions, 3);
  assert.equal(res[0].occurrences, 3);
  assert.equal(res[0].name, "git-add-commit-push");
  assert.equal(res[0].examples.length, 3);
});

test("aggregateHints includes unused installed skills and respects advisor usage (R10)", () => {
  const items = aggregateHints(
    [],
    [
      { id: "1", name: "team-qa" },
      { id: "2", name: "team-reviewer" },
    ],
    { days: 30, advisorUsed: new Set(["team-reviewer"]) },
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].rule, "unused");
  assert.equal(items[0].skill, "team-qa");
  assert.equal(items[0].detail, "No recorded use in Claude Code / Codex logs (30 days).");
});

test("shell advisor.py review after last edit clears unreviewed hint", () => {
  const rows = [
    ...claudeRow("2026-12-20T10:00:00Z", "Edit", { file_path: "src/app.mjs" }, "t1"),
    ...claudeRow("2026-12-20T10:01:00Z", "Bash", { command: "python3 scripts/advisor.py review --prompt check" }, "t2"),
    ...claudeRow("2026-12-20T10:02:00Z", "Bash", { command: "git commit -m 'done' && git push" }, "t3"),
  ];
  const actions = actionsFromRows(rows);
  const f = facets(actions, { source: "Claude Code" });
  assert.equal(f.review, 1);
  assert.equal(f.reviewAfterEdit, true);
  const hints = sessionHints({ facets: f, workflow: buildWorkflow(actions), source: "Claude Code", installed: INSTALLED });
  assert.equal(hints.find((h) => h.rule === "unreviewed"), undefined);
});

test("aggregateHints sets true sessionCount above 10 and uses count-free aggregate detail", () => {
  const perSession = Array.from({ length: 12 }, (_, i) => {
    const f = {
      db: 0, frontend: 0, edits: 12, docs: 0, tests: 1, testFails: 0,
      commits: 0, pushes: 0, prs: 0, review: 0, plan: 0, used: [], coverage: "full",
    };
    return {
      key: `s${i}`,
      title: `Session ${i}`,
      source: "Claude Code",
      facets: f,
      hints: sessionHints({ facets: f, source: "Claude Code", installed: INSTALLED }),
    };
  });
  const items = aggregateHints(perSession, INSTALLED, { days: 30 });
  const planHint = items.find((h) => h.rule === "missed-skill" && h.skill === "team-planner");
  assert.ok(planHint);
  assert.equal(planHint.sessionCount, 12);
  assert.equal(planHint.sessions.length, 10);
  assert.doesNotMatch(planHint.detail, /\b12\b/);
});

test("commandVerbs splits chained commands and unwraps unquoted bash -lc", () => {
  assert.deepEqual(
    commandVerbs("git add . && git commit -m 'x' && git push"),
    ["git add", "git commit", "git push"],
  );
  assert.deepEqual(
    commandVerbs("npm test; git status || git diff"),
    ["npm test", "git status", "git diff"],
  );
  assert.equal(commandVerb("bash -lc git status"), "git status");
  assert.deepEqual(commandVerbs("bash -lc git add . && git commit -m ok"), ["git add", "git commit"]);
});

test("rework backEdges >= 3 requires testFails >= 1", () => {
  const wf = { edges: [{ from: "verify", to: "implement", n: 3, back: true }], stages: [], flow: [] };
  const baseFacets = {
    db: 0, frontend: 0, edits: 2, docs: 0, tests: 3, testFails: 0,
    commits: 0, pushes: 0, prs: 0, review: 1, plan: 1, used: [], coverage: "full", reworkCycles: 0,
  };
  const hNoFail = sessionHints({ facets: baseFacets, workflow: wf, source: "Claude Code", installed: INSTALLED });
  assert.equal(hNoFail.find((h) => h.rule === "rework"), undefined);

  const hWithFail = sessionHints({
    facets: { ...baseFacets, testFails: 1 },
    workflow: wf,
    source: "Claude Code",
    installed: INSTALLED,
  });
  assert.ok(hWithFail.find((h) => h.rule === "rework" && h.skill === "team-qa"));
});

test("read-not-invoked ignores edited SKILL.md, caps per-session at 2+combined, and combines in aggregate", () => {
  const rows = [
    ...claudeRow("2026-12-20T10:00:00Z", "Read", { file_path: "/skills/team-qa/SKILL.md" }, "r1"),
    ...claudeRow("2026-12-20T10:01:00Z", "Edit", { file_path: "/skills/team-qa/SKILL.md" }, "e1"),
    ...claudeRow("2026-12-20T10:02:00Z", "Read", { file_path: "/skills/team-reviewer/SKILL.md" }, "r2"),
    ...claudeRow("2026-12-20T10:03:00Z", "Read", { file_path: "/skills/team-planner/SKILL.md" }, "r3"),
    ...claudeRow("2026-12-20T10:04:00Z", "Read", { file_path: "/skills/team-designer/SKILL.md" }, "r4"),
  ];
  const f = facets(actionsFromRows(rows), { source: "Claude Code" });
  // team-qa was edited -> excluded from readOnly
  assert.ok(!f.readOnly.includes("team-qa"));
  assert.equal(f.readOnly.length, 3);

  const hints = sessionHints({ facets: f, source: "Claude Code", installed: INSTALLED, sessionKey: "s1" });
  const rni = hints.filter((h) => h.rule === "read-not-invoked");
  assert.equal(rni.length, 3); // 2 individual + 1 combined overflow
  assert.equal(rni[2].skill, null);

  // Aggregate emits ONE combined read-not-invoked:all item and counts reads as use (not unused)
  const agg = aggregateHints(
    [{ key: "s1", title: "S1", source: "Claude Code", facets: f, hints }],
    INSTALLED,
    { days: 30, scanComplete: true },
  );
  const aggRni = agg.filter((h) => h.rule === "read-not-invoked");
  assert.equal(aggRni.length, 1);
  assert.equal(aggRni[0].id, "read-not-invoked:all");
  assert.equal(aggRni[0].skill, null);
  assert.equal(aggRni[0].sessionCount, 1);
  assert.equal(aggRni[0].evidence.length, 3);

  // Read skills are NOT marked unused
  assert.equal(agg.find((h) => h.rule === "unused" && h.skill === "team-reviewer"), undefined);

  // When scan is incomplete, NO unused items are emitted
  const aggIncomplete = aggregateHints(
    [{ key: "s1", title: "S1", source: "Claude Code", facets: f, hints }],
    INSTALLED,
    { days: 30, scanComplete: false },
  );
  assert.equal(aggIncomplete.filter((h) => h.rule === "unused").length, 0);
});

test("candidates drops read-only git verbs, requires >=3 distinct verbs, and merges same verb sets", () => {
  const mk = (key, verbs) => ({ key, title: `S ${key}`, source: "Claude Code", verbs });

  // Read-only git verbs dropped -> fewer than 3 verbs left
  assert.deepEqual(
    candidates([
      mk("s1", ["git status", "git diff", "git log", "git add"]),
      mk("s2", ["git status", "git diff", "git log", "git add"]),
      mk("s3", ["git status", "git diff", "git log", "git add"]),
    ]),
    [],
  );

  // Only 2 distinct verbs (a -> b -> a) -> rejected
  assert.deepEqual(
    candidates([
      mk("s1", ["npm test", "git commit", "npm test"]),
      mk("s2", ["npm test", "git commit", "npm test"]),
      mk("s3", ["npm test", "git commit", "npm test"]),
    ]),
    [],
  );

  // Same verb set in different orderings -> merged with most frequent ordering kept & unique session count
  const merged = candidates([
    mk("s1", ["git status", "npm test", "git add", "git commit"]),
    mk("s2", ["npm test", "git add", "git commit"]),
    mk("s3", ["git add", "npm test", "git commit"]),
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].sessions, 3);
  assert.deepEqual(merged[0].steps, ["npm test", "git add", "git commit"]);
});

test("instruction is present and path-free for every rule including combined read-not-invoked and unused", () => {
  // 1. missed-skill: DB (exact AC1 text)
  const dbRows = claudeRow("2026-12-20T10:00:00Z", "Edit", { file_path: "C:\\secret\\migrations\\001.sql" });
  const dbHints = sessionHints({
    facets: facets(actionsFromRows(dbRows), { source: "Claude Code" }),
    source: "Claude Code",
    installed: INSTALLED,
  });
  const dbHint = dbHints.find((h) => h.rule === "missed-skill" && h.skill === "team-db-administrator");
  assert.equal(
    dbHint.instruction,
    "Use the team-db-administrator skill for all database work in this task (SQL, migrations, schema, queries).",
  );

  // 2. missed-skill: frontend, planner, verifier/qa
  const feRows = [1, 2, 3].flatMap((i) =>
    claudeRow(`2026-12-20T10:0${i}:00Z`, "Edit", { file_path: `/repo/src/comp${i}.tsx` }, `f${i}`),
  );
  const feHints = sessionHints({
    facets: facets(actionsFromRows(feRows), { source: "Claude Code" }),
    source: "Claude Code",
    installed: INSTALLED,
  });
  for (const h of feHints) {
    assert.ok(h.instruction && h.instruction.length > 10);
    assert.doesNotMatch(h.instruction, /\/repo|comp\d|\.tsx|C:\\/);
  }
  assert.ok(feHints.find((h) => h.skill === "team-frontend-developer")?.instruction);
  assert.ok(feHints.find((h) => h.skill === "team-verifier")?.instruction);

  const bigFacets = {
    db: 0, frontend: 0, edits: 9, docs: 0, tests: 0, testFails: 0,
    commits: 1, pushes: 0, prs: 0, review: 0, plan: 0, used: [], coverage: "full", reworkCycles: 2,
    reviewAfterEdit: false, readOnly: ["team-reviewer", "team-planner", "team-designer"],
  };
  const allSessHints = sessionHints({
    facets: bigFacets,
    source: "Claude Code",
    installed: INSTALLED,
    sessionKey: "s-all",
  });
  for (const h of allSessHints) {
    assert.equal(typeof h.instruction, "string");
    assert.ok(h.instruction.length > 10, `empty instruction for ${h.id}`);
    assert.doesNotMatch(h.instruction, /[\\/]|C:|\.sql|\.tsx/);
  }
  const unrev = allSessHints.find((h) => h.rule === "unreviewed");
  assert.equal(
    unrev.instruction,
    "Before committing or pushing, run the team-reviewer skill on the current diff and address its findings.",
  );
  const overflowRni = allSessHints.find((h) => h.rule === "read-not-invoked" && h.skill === null);
  assert.ok(overflowRni);
  assert.match(overflowRni.instruction, /team-designer/);

  // 3. Aggregate hints: combined read-not-invoked + unused
  const agg = aggregateHints(
    [{ key: "s-all", title: "All", source: "Claude Code", facets: bigFacets, hints: allSessHints }],
    INSTALLED,
    { days: 30, scanComplete: true },
  );
  const aggRni = agg.find((h) => h.id === "read-not-invoked:all");
  assert.ok(aggRni?.instruction);
  assert.match(aggRni.instruction, /team-reviewer/);
  const unused = agg.find((h) => h.rule === "unused");
  assert.ok(unused?.instruction);
  assert.match(unused.instruction, /^When relevant, use /);
  for (const h of agg) {
    assert.ok(h.instruction && h.instruction.length > 10);
    assert.doesNotMatch(h.instruction, /[\\/]|C:/);
  }
  assert.match(instructionFor({ rule: "missed-skill", skill: "team-designer" }), /team-designer/);
  assert.match(instructionFor({ rule: "missed-skill", skill: "team-qa" }), /team-qa/);
});

test("skillDraft builds name, safe description, numbered steps body, and trims trailing hyphen after slice", () => {
  const mk = (key, verbs) => ({ key, title: `S ${key}`, source: "Claude Code", verbs });
  const cands = candidates([
    mk("s1", ["git add", "git commit", "git push"]),
    mk("s2", ["git add", "git commit", "git push"]),
    mk("s3", ["git add", "git commit", "git push"]),
  ]);
  assert.equal(cands.length, 1);
  const { draft } = cands[0];
  assert.equal(draft.name, "git-add-commit-push");
  assert.match(draft.description, /git add/);
  assert.match(draft.description, /git commit/);
  assert.match(draft.description, /git push/);
  assert.match(draft.description, /Use only when the user asks/i);
  assert.match(draft.body, /## When to use/);
  assert.match(draft.body, /## Steps/);
  assert.match(draft.body, /1\. Run `git add <fill in arguments>`/);
  assert.match(draft.body, /2\. Run `git commit <fill in arguments>`/);
  assert.match(draft.body, /3\. Run `git push <fill in arguments>`/);
  assert.match(draft.body, /## Checks/);
  assert.doesNotMatch(draft.body, /!`|\n```!/);

  // Trailing-hyphen trim when joined name hits a hyphen right at 48-char boundary:
  // "a".repeat(47) + "-extra" -> slice(0, 48) ends with "-" -> trimmed to 47 chars without trailing "-"
  const longDraft = skillDraft({
    name: "a".repeat(47) + "-extra-segment",
    steps: ["npm test", "git commit", "git push"],
  });
  assert.equal(longDraft.name, "a".repeat(47));
  assert.equal(longDraft.name.endsWith("-"), false);
});
