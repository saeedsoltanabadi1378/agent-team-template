import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  facets,
  sessionHints,
  commandVerb,
  candidates,
  parseCodexExec,
  actionCommands,
} from "./hints.mjs";
import { actionsFromRows, buildWorkflow } from "./workflow.mjs";
import { skillHints } from "./hints-data.mjs";
import {
  summarize,
  parseOutput,
  checkAiRequest,
  runAiHints,
} from "./ai-hints.mjs";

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
  {
    timestamp: iso,
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name: tool, input }] },
  },
  {
    timestamp: iso,
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          content: isError ? "failed" : "ok",
          is_error: isError,
        },
      ],
    },
  },
];

function makeFakeSpawn({ stdoutChunks = [], stderrChunks = [], code = 0, delayMs = 0, onKill = null } = {}) {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.write = () => {};
    child.stdin.end = () => {};
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      if (onKill) onKill();
      queueMicrotask(() => child.emit("close", null, "SIGTERM"));
    };
    const timer = setTimeout(() => {
      if (child.killed) return;
      for (const c of stdoutChunks) child.stdout.emit("data", Buffer.from(c));
      for (const c of stderrChunks) child.stderr.emit("data", Buffer.from(c));
      child.emit("close", code, null);
    }, delayMs);
    child.on("close", () => clearTimeout(timer));
    return child;
  };
}

// ---- 1. commandVerb hostile & edge inputs ----

test("commandVerb handles shells, env prefixes, pipes, chains, Windows/quoted paths, and empty/non-string", () => {
  assert.equal(commandVerb(""), null);
  assert.equal(commandVerb("   \t\n "), null);
  assert.equal(commandVerb(null), null);
  assert.equal(commandVerb(undefined), null);
  assert.equal(commandVerb(42), null);

  assert.equal(commandVerb('powershell -Command "git push origin main"'), "git push");
  assert.equal(commandVerb("cmd /c git status"), "git status");
  assert.equal(commandVerb("git log --oneline | head -n 5"), "git log");
  assert.equal(commandVerb('git add . && git commit -m "secret"'), "git add");
  assert.equal(commandVerb('"/usr/local/bin/python3" -m pytest tests/'), "pytest");
  assert.equal(commandVerb("C:\\x\\python.exe -m pytest"), "pytest");
});

test("commandVerb strips sudo prefix before allowlisted command", () => {
  assert.equal(commandVerb("sudo npm test"), "npm test");
});

// ---- 2. candidates boundary conditions ----

test("candidates enforces 3-session threshold, collapses consecutive duplicates, caps examples <= 5, and leaks no args", () => {
  const twoSessions = [
    { key: "s1", verbs: ["git add", "git commit", "git push"] },
    { key: "s2", verbs: ["git add", "git commit", "git push"] },
  ];
  assert.deepEqual(candidates(twoSessions), []);

  const threeSessions = [
    ...twoSessions,
    { key: "s3", verbs: ["git add", "git add", "git commit", "git push"] },
  ];
  const res = candidates(threeSessions);
  assert.equal(res.length, 1);
  assert.deepEqual(res[0].steps, ["git add", "git commit", "git push"]);
  assert.equal(res[0].sessions, 3);

  // 7 sessions -> examples capped at <= 5
  const sevenSessions = Array.from({ length: 7 }, (_, i) => ({
    key: `s${i}`,
    verbs: ["npm install", "npm test", "git commit"],
  }));
  const res7 = candidates(sevenSessions);
  assert.equal(res7.length, 1);
  assert.ok(res7[0].examples.length <= 5);
  assert.doesNotMatch(JSON.stringify(res7), /secret|token|password/i);
});

// ---- 3. facets, parseCodexExec, DB path matching, review ordering, Hint.id stability ----

test("facets handles empty/malformed actions and Codex exec with no recognizable content yields partial coverage", () => {
  const fEmpty = facets([], { source: "Claude Code" });
  assert.equal(fEmpty.edits, 0);
  assert.equal(fEmpty.coverage, "full");

  const fMalformed = facets([null, undefined, {}, { tool: "Bash", input: null }], { source: "Claude Code" });
  assert.equal(fMalformed.edits, 0);

  const parsed = parseCodexExec("unknownHelper(123)");
  assert.equal(parsed.opaque, true);

  const opaqueRows = [
    {
      timestamp: "2026-12-20T10:00:00Z",
      type: "response_item",
      payload: { type: "custom_tool_call", call_id: "c1", name: "exec", input: "unknownHelper(123)" },
    },
  ];
  const fPartial = facets(actionsFromRows(opaqueRows), { source: "Codex" });
  assert.equal(fPartial.coverage, "partial");
  const hintsPartial = sessionHints({ facets: fPartial, source: "Codex", installed: INSTALLED });
  assert.equal(hintsPartial.find((h) => h.rule === "missed-skill"), undefined);
});

test("facets DB path matching distinguishes negatives from positives", () => {
  const negRows = [
    ...claudeRow("2026-12-20T10:00:00Z", "Edit", { file_path: "src/dashboard.tsx" }, "n1"),
    ...claudeRow("2026-12-20T10:01:00Z", "Edit", { file_path: "docs/db.md" }, "n2"),
    ...claudeRow("2026-12-20T10:02:00Z", "Edit", { file_path: "adobe/x.js" }, "n3"),
  ];
  const fNeg = facets(actionsFromRows(negRows), { source: "Claude Code" });
  assert.equal(fNeg.db, 0);
  assert.equal(fNeg.frontend, 1);
  assert.equal(fNeg.docs, 1);

  const posRows = [
    ...claudeRow("2026-12-20T10:00:00Z", "Edit", { file_path: "migrations/001_init.sql" }, "p1"),
    ...claudeRow("2026-12-20T10:01:00Z", "Edit", { file_path: "prisma/schema.prisma" }, "p2"),
    ...claudeRow("2026-12-20T10:02:00Z", "Edit", { file_path: "alembic/versions/1.py" }, "p3"),
  ];
  const fPos = facets(actionsFromRows(posRows), { source: "Claude Code" });
  assert.equal(fPos.db, 3);
});

test("Hint.id is stable across repeated sessionHints calls and plugin-prefixed skills match", () => {
  const rows = [
    ...claudeRow("2026-12-20T10:00:00Z", "Edit", { file_path: "migrations/001.sql" }, "t1"),
  ];
  const actions = actionsFromRows(rows);
  const f = facets(actions, { source: "Claude Code" });
  const wf = buildWorkflow(actions);
  const pluginInstalled = [
    { id: "p1", name: "my-plugin:team-db-administrator", description: "DB" },
  ];
  const h1 = sessionHints({ facets: f, workflow: wf, source: "Claude Code", installed: pluginInstalled, sessionKey: "sess-1" });
  const h2 = sessionHints({ facets: f, workflow: wf, source: "Claude Code", installed: pluginInstalled, sessionKey: "sess-1" });
  assert.equal(h1.length, h2.length);
  assert.ok(h1.length >= 1);
  assert.deepEqual(h1.map((h) => h.id), h2.map((h) => h.id));
});

// ---- 4. parseOutput hostile / boundary inputs ----

test("parseOutput handles prompt-injection extras, 50 items, uninstalled skills, nested Claude result, and Codex JSONL", () => {
  const many = Array.from({ length: 50 }, (_, i) => ({
    skill: i === 0 ? "not-installed" : "team-qa",
    level: "warn",
    title: `<b>Title ${i}</b>`,
    detail: `Detail ${i}`,
    extraField: "should-not-matter",
  }));
  const items = parseOutput(JSON.stringify({ hints: many }), INSTALLED);
  assert.equal(items.length, 8);
  assert.ok(items.every((it) => it.skill === "team-qa"));
  assert.equal(items[0].extraField, undefined);

  const nestedClaude = JSON.stringify({
    type: "result",
    result: JSON.stringify({
      hints: [{ skill: "team-reviewer", level: "info", title: "Review", detail: "Check diff" }],
    }),
  });
  const claudeItems = parseOutput(nestedClaude, INSTALLED);
  assert.equal(claudeItems.length, 1);
  assert.equal(claudeItems[0].skill, "team-reviewer");

  const codexJsonl = [
    JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "thinking..." } }),
    JSON.stringify({
      type: "item.completed",
      item: {
        type: "agent_message",
        text: JSON.stringify({
          hints: [{ skill: "team-qa", level: "warn", title: "Add tests", detail: "Cover edge cases" }],
        }),
      },
    }),
  ].join("\n");
  const codexItems = parseOutput(codexJsonl, INSTALLED);
  assert.equal(codexItems.length, 1);
  assert.equal(codexItems[0].skill, "team-qa");
});

// ---- 5. summarize privacy ----

test("summarize never includes titles, stage labels, or paths", () => {
  const details = {
    title: "Secret Session Title",
    workflow: {
      stages: [{ id: "implement", label: "Edited /secret/path/app.js", count: 2, failures: 0 }],
    },
    hints: {
      facets: { db: 1, edits: 2, used: [], title: "Secret Facet Title", path: "/secret/path" },
      items: [{ rule: "missed-skill", skill: "team-db-administrator", title: "Secret Hint Title", detail: "/secret/path" }],
    },
  };
  const out = summarize(details, INSTALLED);
  const s = JSON.stringify(out);
  assert.doesNotMatch(s, /Secret Session Title|Secret Facet Title|Secret Hint Title|\/secret\/path/);
});

// ---- 6. checkAiRequest header edge cases ----

test("checkAiRequest accepts uppercase Content-Type with charset", () => {
  const upperCt = checkAiRequest(
    { headers: { origin: "http://127.0.0.1:3000", host: "127.0.0.1:3000", "content-type": "APPLICATION/JSON; CHARSET=UTF-8" } },
    "127.0.0.1:3000",
  );
  assert.equal(upperCt, true);
});

test("checkAiRequest rejects host mismatch", () => {
  const badHost = checkAiRequest(
    { headers: { origin: "http://127.0.0.1:3000", host: "evil.example", "content-type": "application/json" } },
    "127.0.0.1:3000",
  );
  assert.equal(badHost, false);
});

test("checkAiRequest rejects Origin 'null'", () => {
  const badOrigin = checkAiRequest(
    { headers: { origin: "null", host: "127.0.0.1:3000", "content-type": "application/json" } },
    "127.0.0.1:3000",
  );
  assert.equal(badOrigin, false);
});

// ---- 7. runAiHints edge cases ----

test("runAiHints enforces busy concurrency, auth error on 'not logged in', stdout cap, and timeout kills child", async () => {
  const baseArgs = {
    provider: "claude",
    details: { workflow: { stages: [] }, hints: { facets: { edits: 1, used: [] }, items: [] } },
    installed: INSTALLED,
    resolveBin: () => "/fake/claude",
  };

  // Busy concurrency
  const slowSpawn = makeFakeSpawn({
    stdoutChunks: [JSON.stringify({ hints: [] })],
    delayMs: 80,
  });
  const p1 = runAiHints({ ...baseArgs, spawnImpl: slowSpawn });
  await assert.rejects(runAiHints({ ...baseArgs, spawnImpl: slowSpawn }), { code: "busy" });
  await p1;

  // Non-zero exit with "not logged in" -> auth
  await assert.rejects(
    runAiHints({
      ...baseArgs,
      spawnImpl: makeFakeSpawn({ stderrChunks: ["Error: not logged in"], code: 1 }),
    }),
    { code: "auth" },
  );

  // Timeout rejects with code "timeout"
  await assert.rejects(
    runAiHints({
      ...baseArgs,
      timeoutMs: 25,
      spawnImpl: makeFakeSpawn({ delayMs: 500 }),
    }),
    { code: "timeout" },
  );

  // Oversized stdout cap (> 256 KiB) rejects with bad-output
  const bigChunk = "x".repeat(300 * 1024);
  await assert.rejects(
    runAiHints({
      ...baseArgs,
      spawnImpl: makeFakeSpawn({ stdoutChunks: [bigChunk], code: 0 }),
    }),
    { code: "bad-output" },
  );
});

// ---- 8. skillHints scan.complete & privacy ----

test("skillHints returns scan.complete and leaks no fixture paths or command args", async () => {
  const home = fs.mkdtempSync(join(tmpdir(), "mission-qa-hints-"));
  const prevClaude = process.env.CLAUDE_CONFIG_DIR;
  const prevCodex = process.env.CODEX_HOME;
  const prevDispatch = process.env.TEAM_DISPATCH_LOG;
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  delete process.env.TEAM_DISPATCH_LOG;

  try {
    const proj = join(home, ".claude", "projects", "qa-proj");
    fs.mkdirSync(proj, { recursive: true });
    const now = new Date().toISOString();
    const logPath = join(proj, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jsonl");
    const rows = [
      ...claudeRow(now, "Edit", { file_path: "/top/secret/fixture/migrations/001.sql" }, "q1"),
      ...claudeRow(now, "Bash", { command: "git commit -m 'SUPER_SECRET_COMMIT_ARG'" }, "q2"),
    ];
    fs.writeFileSync(logPath, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");

    const res = await skillHints(home, 30);
    assert.equal(res.scan?.complete, true);
    const serialized = JSON.stringify(res);
    assert.doesNotMatch(serialized, /top\/secret\/fixture|SUPER_SECRET_COMMIT_ARG/);
  } finally {
    if (prevClaude !== undefined) process.env.CLAUDE_CONFIG_DIR = prevClaude;
    if (prevCodex !== undefined) process.env.CODEX_HOME = prevCodex;
    if (prevDispatch !== undefined) process.env.TEAM_DISPATCH_LOG = prevDispatch;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
