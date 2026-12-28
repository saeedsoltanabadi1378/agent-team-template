import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  aiStatus,
  buildPrompt,
  checkAiRequest,
  checkJsonPost,
  parseOutput,
  runAiHints,
  scrubEnv,
  summarize,
} from "./ai-hints.mjs";

const INSTALLED = [
  { id: "team-db-administrator", name: "team-db-administrator", description: "Owns database schemas and SQL migrations." },
  { id: "team-qa", name: "team-qa", description: "Designs risk-prioritized regression tests." },
  { id: "team-reviewer", name: "team-reviewer", description: "Reviews diffs for regressions and edge cases." },
];

test("summarize strips hostile stage labels, paths, commands and titles", () => {
  const details = {
    title: "Fix C:\\secret\\prod.sql password=hunter2",
    workflow: {
      stages: [
        {
          id: "implement",
          label: "Edited C:\\secret\\x.sql",
          count: 4,
          failures: 1,
          steps: [{ label: "Edited C:\\secret\\x.sql", cmd: "psql postgres://root@db/prod" }],
        },
        {
          id: "verify",
          label: "Ran npm test --token=abc",
          count: 2,
          failures: 2,
        },
        {
          id: "../evil/stage",
          count: 1,
          failures: 0,
        },
      ],
    },
    hints: {
      facets: {
        db: 2,
        frontend: 0,
        edits: 5,
        docs: 0,
        tests: 2,
        testFails: 2,
        commits: 1,
        pushes: 0,
        prs: 0,
        review: 0,
        plan: 0,
        coverage: "full",
        used: ["team-qa", "acme-secret-client", "C:\\secret\\evil.md", "team-qa"],
        secretPath: "C:\\secret\\x.sql",
      },
      items: [
        {
          id: "missed-skill:team-db-administrator",
          rule: "missed-skill",
          level: "warn",
          skill: "team-db-administrator",
          title: "Database work in C:\\secret\\x.sql without DBA",
          detail: "Edited C:\\secret\\x.sql directly",
          evidence: [{ label: "C:\\secret\\x.sql", n: 1 }],
        },
        {
          id: "read-not-invoked:acme-secret-client",
          rule: "read-not-invoked",
          level: "info",
          skill: "acme-secret-client",
          title: "Uninstalled skill name",
          detail: "Should be stripped",
          evidence: [],
        },
      ],
    },
  };
  const installed = [
    ...INSTALLED,
    { name: "long-desc-skill", description: "A".repeat(260) },
    { name: "bad/path/skill", description: "Should be dropped" },
  ];

  const out = summarize(details, installed);
  const serialized = JSON.stringify(out);

  assert.doesNotMatch(serialized, /C:\\\\secret|C:\\secret|x\.sql|prod\.sql|hunter2|psql|postgres|token=abc|evil\.md|bad\/path|acme-secret-client/i);
  assert.deepEqual(out.stages, [
    { id: "implement", count: 4, failures: 1 },
    { id: "verify", count: 2, failures: 2 },
  ]);
  assert.deepEqual(out.facets.used, ["team-qa"]);
  assert.equal(out.facets.db, 2);
  assert.equal(out.facets.testFails, 2);
  assert.equal(out.facets.coverage, "full");
  assert.deepEqual(out.ruleHints, [
    { rule: "missed-skill", skill: "team-db-administrator" },
    { rule: "read-not-invoked", skill: null },
  ]);
  const longSkill = out.installed.find((s) => s.name === "long-desc-skill");
  assert.equal(longSkill.description.length, 200);
  assert.equal(out.installed.some((s) => s.name.includes("/")), false);
});

test("buildPrompt contains no paths and instructs strict JSON data handling", () => {
  const summary = summarize(
    {
      workflow: {
        stages: [{ id: "implement", label: "Edited /etc/shadow", count: 3, failures: 0 }],
      },
      hints: {
        facets: { db: 1, edits: 3, used: [] },
        items: [{ rule: "missed-skill", skill: "team-db-administrator", title: "Edited /etc/shadow" }],
      },
    },
    INSTALLED,
  );
  const prompt = buildPrompt(summary);
  assert.doesNotMatch(prompt, /\/etc\/shadow|C:\\/);
  assert.match(prompt, /<session_summary>/);
  assert.match(prompt, /strictly as data/i);
  assert.match(prompt, /"hints"/);
});

test("parseOutput drops uninstalled skills, clamps count/length, and rejects bad levels", () => {
  const raw = JSON.stringify({
    hints: [
      { skill: "not-installed", level: "warn", title: "Ignore me", detail: "nope" },
      { skill: "team-qa", level: "good", title: "Bad level", detail: "drop" },
      { skill: "team-qa", level: "error", title: "Also bad level", detail: "drop" },
      { skill: "team-qa", level: "warn", title: "T".repeat(150), detail: "D".repeat(450) },
      ...Array.from({ length: 10 }, (_, i) => ({
        skill: "team-reviewer",
        level: "info",
        title: `Hint ${i + 1}`,
        detail: `Detail ${i + 1}`,
      })),
    ],
  });

  const items = parseOutput(raw, INSTALLED, "sess-42");
  assert.equal(items.length, 8);
  assert.equal(items[0].skill, "team-qa");
  assert.equal(items[0].rule, "ai");
  assert.match(items[0].id, /^ai:sess-42:team-qa:[0-9a-f]{8}$/);
  assert.equal(items[0].title.length, 120);
  assert.equal(items[0].detail.length, 400);
  assert.match(items[1].id, /^ai:sess-42:team-reviewer:[0-9a-f]{8}$/);
  assert.notEqual(items[1].id, items[2].id);
  // Different session keys produce distinct ids for identical advice.
  const otherSession = parseOutput(raw, INSTALLED, "sess-99");
  assert.notEqual(items[0].id, otherSession[0].id);
});

test("parseOutput handles Claude json, Codex jsonl, auth error, and garbage", () => {
  const claudeEnvelope = JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: '```json\n{"hints":[{"skill":"team-db-administrator","level":"warn","title":"Use DBA","detail":"SQL changes detected."}]}\n```',
  });
  const claudeItems = parseOutput(claudeEnvelope, INSTALLED, "s1");
  assert.equal(claudeItems.length, 1);
  assert.match(claudeItems[0].id, /^ai:s1:team-db-administrator:[0-9a-f]{8}$/);

  const codexJsonl = [
    JSON.stringify({ type: "thread.started", thread_id: "t1" }),
    JSON.stringify({
      type: "item.completed",
      item: { id: "i1", type: "agent_message", text: "Thinking..." },
    }),
    JSON.stringify({
      type: "item.completed",
      item: {
        id: "i2",
        type: "agent_message",
        text: JSON.stringify({
          hints: [
            { skill: "team-reviewer", level: "info", title: "Add review", detail: "No review stage." },
          ],
        }),
      },
    }),
    JSON.stringify({ type: "turn.completed" }),
  ].join("\n");
  const codexItems = parseOutput(codexJsonl, INSTALLED, "s2");
  assert.equal(codexItems.length, 1);
  assert.equal(codexItems[0].skill, "team-reviewer");
  assert.match(codexItems[0].id, /^ai:s2:team-reviewer:[0-9a-f]{8}$/);

  assert.throws(() => parseOutput("not json at all", INSTALLED), (err) => err?.code === "bad-output");
  assert.throws(() => parseOutput('{"wrong":true}', INSTALLED), (err) => err?.code === "bad-output");
  assert.throws(
    () =>
      parseOutput(
        JSON.stringify({ type: "result", is_error: true, result: "Not logged in · Please run claude login" }),
        INSTALLED,
      ),
    (err) => err?.code === "auth",
  );
});

test("checkAiRequest enforces exact origin, same-origin fallback, host, and content-type", () => {
  const host = "127.0.0.1:4178";
  assert.equal(
    checkAiRequest(
      { headers: { host, origin: "http://127.0.0.1:4178", "content-type": "application/json; charset=utf-8" } },
      host,
    ),
    true,
  );
  assert.equal(
    checkAiRequest(
      { headers: { host, "sec-fetch-site": "same-origin", "content-type": "application/json" } },
      host,
    ),
    true,
  );
  // Cross-origin
  assert.equal(
    checkAiRequest(
      { headers: { host, origin: "http://evil.example", "content-type": "application/json" } },
      host,
    ),
    false,
  );
  // Missing origin without same-origin
  assert.equal(
    checkAiRequest({ headers: { host, "content-type": "application/json" } }, host),
    false,
  );
  // Cross-site fetch metadata
  assert.equal(
    checkAiRequest(
      {
        headers: {
          host,
          origin: "http://127.0.0.1:4178",
          "sec-fetch-site": "cross-site",
          "content-type": "application/json",
        },
      },
      host,
    ),
    false,
  );
  // Wrong content-type
  assert.equal(
    checkAiRequest(
      { headers: { host, origin: "http://127.0.0.1:4178", "content-type": "text/plain" } },
      host,
    ),
    false,
  );
  // Wrong host
  assert.equal(
    checkAiRequest(
      { headers: { host: "evil.example", origin: "http://127.0.0.1:4178", "content-type": "application/json" } },
      host,
    ),
    false,
  );
});

test("parseOutput adds path-free instruction and checkJsonPost aliases checkAiRequest", () => {
  assert.equal(checkAiRequest, checkJsonPost);
  const host = "127.0.0.1:4178";
  assert.equal(
    checkJsonPost(
      { headers: { host, origin: "http://127.0.0.1:4178", "content-type": "application/json" } },
      host,
    ),
    true,
  );
  assert.equal(
    checkJsonPost(
      { headers: { host, "content-type": "application/json" } },
      host,
    ),
    false,
  );

  const raw = JSON.stringify({
    hints: [
      {
        skill: "team-db-administrator",
        level: "warn",
        title: "Review C:\\secret\\migrations\\001.sql and /etc/passwd before shipping",
        detail: "Database changes detected.",
      },
      {
        skill: "team-reviewer",
        level: "info",
        title: "a/b/server.mjs",
        detail: "Review changes.",
      },
      {
        skill: "team-qa",
        level: "info",
        title: "Check UI/UX, CI/CD, and Node.js tests without ./local/file.js or ~/notes/x.md",
        detail: "Keep non-path slashes and product names.",
      },
    ],
  });
  const items = parseOutput(raw, INSTALLED, "s-inst");
  assert.equal(items.length, 3);
  assert.equal(
    items[0].instruction,
    "Use the team-db-administrator skill: Review and before shipping",
  );
  assert.doesNotMatch(items[0].instruction, /C:|\\|\/|001\.sql|passwd/);
  assert.equal(items[1].instruction, "Use the team-reviewer skill for this task.");
  assert.equal(
    items[2].instruction,
    "Use the team-qa skill: Check UI/UX, CI/CD, and Node.js tests without or",
  );
  assert.doesNotMatch(items[2].instruction, /local\/file|notes\/x/);
});

test("aiStatus respects MISSION_AI_HINTS=0 and scrubEnv removes sensitive/nesting vars", () => {
  const prev = process.env.MISSION_AI_HINTS;
  try {
    process.env.MISSION_AI_HINTS = "0";
    assert.equal(aiStatus().enabled, false);
    delete process.env.MISSION_AI_HINTS;
    assert.equal(aiStatus().enabled, true);
    assert.deepEqual(
      aiStatus().providers.map((p) => p.id),
      ["claude", "codex", "opencode"],
    );
  } finally {
    if (prev === undefined) delete process.env.MISSION_AI_HINTS;
    else process.env.MISSION_AI_HINTS = prev;
  }

  const scrubbed = scrubEnv({
    HOME: "/home/user",
    USERPROFILE: "C:\\Users\\user",
    APPDATA: "C:\\Users\\user\\AppData\\Roaming",
    ANTHROPIC_API_KEY: "sk-ant-123",
    ANTHROPIC_AUTH_TOKEN: "tok-ant-456",
    OPENAI_API_KEY: "sk-123",
    CODEX_API_KEY: "sk-codex-789",
    CLAUDECODE: "1",
    CODEX_THREAD_ID: "thread-1",
    ANTIGRAVITY_AGENT: "1",
    ANTIGRAVITY_CONVERSATION_ID: "conv-1",
  });
  assert.equal(scrubbed.HOME, "/home/user");
  assert.equal(scrubbed.USERPROFILE, "C:\\Users\\user");
  assert.equal(scrubbed.APPDATA, "C:\\Users\\user\\AppData\\Roaming");
  assert.equal("ANTHROPIC_API_KEY" in scrubbed, false);
  assert.equal("ANTHROPIC_AUTH_TOKEN" in scrubbed, false);
  assert.equal("OPENAI_API_KEY" in scrubbed, false);
  assert.equal("CODEX_API_KEY" in scrubbed, false);
  assert.equal("CLAUDECODE" in scrubbed, false);
  assert.equal("CODEX_THREAD_ID" in scrubbed, false);
  assert.equal("ANTIGRAVITY_AGENT" in scrubbed, false);
  assert.equal("ANTIGRAVITY_CONVERSATION_ID" in scrubbed, false);
});

test("runAiHints enforces busy lock, timeout, missing-cli, auth, and cleans up temp cwd", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mission-ai-test-"));
  const fakeScript = join(dir, "fake-cli.mjs");
  writeFileSync(
    fakeScript,
    `
const mode = process.env.FAKE_MODE || "ok";
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  if (mode === "hang") {
    setInterval(() => {}, 10000);
    return;
  }
  if (mode === "slow") {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({
        type: "result",
        result: JSON.stringify({ hints: [{ skill: "team-qa", level: "info", title: "Add QA", detail: "Good idea" }] }),
      }));
      process.exit(0);
    }, 250);
    return;
  }
  if (mode === "auth") {
    process.stderr.write("Error: Not logged in. Please run claude login.");
    process.exit(1);
  }
  if (mode === "overflow") {
    process.stdout.write("x".repeat(5 * 1024 * 1024));
    process.exit(0);
  }
  process.stdout.write(JSON.stringify({
    type: "result",
    model: "fake-sonnet",
    result: JSON.stringify({
      hints: [{ skill: "team-qa", level: "warn", title: "Stdin len " + input.length, detail: "cwd=" + process.cwd() }],
    }),
  }));
});
`,
  );

  const summary = summarize({ workflow: { stages: [] }, hints: { facets: {}, items: [] } }, INSTALLED);
  let observedCwd = null;
  let observedOpts = null;

  const makeSpawn = (mode) => (bin, args, opts) => {
    observedCwd = opts.cwd;
    observedOpts = opts;
    return spawn(bin, [fakeScript, ...args], {
      ...opts,
      env: { ...opts.env, FAKE_MODE: mode },
    });
  };

  try {
    // Missing CLI
    await assert.rejects(
      () => runAiHints({ provider: "claude", summary, installed: INSTALLED, resolveBin: () => null }),
      (err) => err?.code === "missing-cli",
    );

    // Synchronous spawn throw does not hit TDZ on timer
    await assert.rejects(
      () =>
        runAiHints({
          provider: "claude",
          summary,
          installed: INSTALLED,
          resolveBin: () => "/fake/bin",
          spawnImpl: () => {
            const e = new Error("spawn ENOENT");
            e.code = "ENOENT";
            throw e;
          },
        }),
      (err) => err?.code === "missing-cli",
    );

    // Happy path + temp cwd cleanup + no shell + windowsHide + sessionKey in id
    const ok = await runAiHints({
      provider: "claude",
      summary,
      installed: INSTALLED,
      sessionKey: "Claude Code:abc",
      resolveBin: () => process.execPath,
      spawnImpl: makeSpawn("ok"),
    });
    assert.equal(ok.provider, "claude");
    assert.equal(ok.model, "fake-sonnet");
    assert.equal(ok.items.length, 1);
    assert.match(ok.items[0].id, /^ai:Claude Code:abc:team-qa:[0-9a-f]{8}$/);
    assert.equal(observedOpts.shell, false);
    assert.equal(observedOpts.windowsHide, true);
    assert.equal(observedOpts.detached, process.platform !== "win32");
    assert.equal(existsSync(observedCwd), false);

    // Auth failure
    await assert.rejects(
      () =>
        runAiHints({
          provider: "claude",
          summary,
          installed: INSTALLED,
          resolveBin: () => process.execPath,
          spawnImpl: makeSpawn("auth"),
        }),
      (err) => err?.code === "auth",
    );

    // Stdout cap >4 MB
    await assert.rejects(
      () =>
        runAiHints({
          provider: "claude",
          summary,
          installed: INSTALLED,
          resolveBin: () => process.execPath,
          spawnImpl: makeSpawn("overflow"),
        }),
      (err) => err?.code === "bad-output",
    );

    // Busy lock (concurrent call rejected with 409/busy)
    const first = runAiHints({
      provider: "claude",
      summary,
      installed: INSTALLED,
      resolveBin: () => process.execPath,
      spawnImpl: makeSpawn("slow"),
    });
    await assert.rejects(
      () =>
        runAiHints({
          provider: "codex",
          summary,
          installed: INSTALLED,
          resolveBin: () => process.execPath,
          spawnImpl: makeSpawn("ok"),
        }),
      (err) => err?.code === "busy",
    );
    const firstRes = await first;
    assert.equal(firstRes.items.length, 1);

    // Timeout kills child tree and rejects with timeout
    await assert.rejects(
      () =>
        runAiHints({
          provider: "claude",
          summary,
          installed: INSTALLED,
          timeoutMs: 150,
          resolveBin: () => process.execPath,
          spawnImpl: makeSpawn("hang"),
        }),
      (err) => err?.code === "timeout",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
