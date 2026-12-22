import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { jsonEvents, openEvents, title } from "./sources.mjs";
const timestamp = "2026-12-20T12:00:00Z";
test("Claude keeps edit basename and drops body", () => {
  const rows = jsonEvents(
    "Claude Code",
    [
      {
        timestamp,
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              name: "Edit",
              input: { file_path: "src/index.js", new_string: "PRIVATE" },
            },
          ],
        },
      },
    ],
    "s",
  );
  assert.equal(rows.at(-1).payload.file, "index.js");
  assert(!JSON.stringify(rows).includes("PRIVATE"));
});
test("Codex ignores command arguments and malformed timestamps", () => {
  const rows = jsonEvents(
    "Codex",
    [
      {
        type: "response_item",
        timestamp,
        payload: {
          type: "function_call",
          name: "exec_command",
          arguments: "PRIVATE",
        },
      },
      { type: "event_msg", payload: { type: "task_complete" } },
    ],
    "s",
  );
  assert.deepEqual(
    rows.map((e) => e.type),
    ["terminal"],
  );
  assert(!JSON.stringify(rows).includes("PRIVATE"));
});
test("Gemini tool and tokens", () => {
  const rows = jsonEvents(
    "Gemini CLI",
    [
      {
        type: "gemini",
        timestamp,
        tokens: { total: 22 },
        toolCalls: [{ name: "run_shell_command" }],
      },
    ],
    "s",
  );
  assert.equal(rows[0].tokens, 22);
  assert.equal(rows[1].type, "terminal");
});
test("OpenCode v2 read-only projection", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`create table session_message(type,time_created,session_id,data);create table session_v2(id,parent_id,directory,cost,tokens_input,tokens_output,model);
 insert into session_message values('idle',1234567890000,'s','{"outcome":"success"}');
 insert into session_v2 values('s','parent','proj',0.01,10,4,'m');pragma query_only=on`);
  const [e] = openEvents(db);
  assert.equal(e.tokens, 14);
  assert.equal(e.parentAgentId, "parent");
  assert.equal(e.status, "completed");
  db.close();
});
import { evidence, snapshot } from "./sources.mjs";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("sessions isolate same provider and stale keys never fall back", () => {
  const dir = mkdtempSync(join(tmpdir(), "mission-"));
  try {
    const chats = join(dir, ".gemini/tmp/a/chats");
    mkdirSync(chats, { recursive: true });
    for (const id of ["first", "second"])
      writeFileSync(
        join(chats, "session-" + id + ".json"),
        JSON.stringify({
          sessionId: id,
          messages: [{ type: "gemini", model: id, timestamp }],
        }),
      );
    const list = snapshot(dir).catalog.filter((c) => c.name === "Gemini CLI");
    assert.equal(list.length, 2);
    const rows = list.map((c) => snapshot(dir, c.key).events);
    assert.deepEqual(
      rows.map((a) => a.length),
      [1, 1],
    );
    assert.notEqual(rows[0][0].model, rows[1][0].model);
    assert.deepEqual(snapshot(dir, "missing").events, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("invocation, read and request have distinct evidence without raw arguments", () => {
  assert.deepEqual(evidence("Skill", { skill: "team-qa", args: "PRIVATE" }), {
    skill: "team-qa",
    evidence: "invoked",
  });
  assert.equal(
    evidence("Read", { file_path: "/skills/team-reviewer/SKILL.md" }).evidence,
    "instructions read",
  );
  assert.equal(
    evidence("exec_command", {
      cmd: "python skills/team/scripts/advisor.py backend --coordinator codex",
    }).skill,
    "team-backend-developer",
  );
  assert.equal(
    evidence("exec_command", {
      cmd: "python skills/team/scripts/advisor.py db-administrator --coordinator codex",
    }).skill,
    "team-db-administrator",
  );
  assert.deepEqual(evidence("Skill", { skill: "sk-private" }), {});
  assert.deepEqual(evidence("Bash", { command: "echo team-qa" }), {});
});
test("sessions carry source titles, redacted", () => {
  const home = mkdtempSync(join(tmpdir(), "amc-"));
  try {
    const id = "11111111-2222-3333-4444-555555555555";
    const cdir = join(home, ".claude/projects/p");
    mkdirSync(cdir, { recursive: true });
    writeFileSync(
      join(cdir, id + ".jsonl"),
      [
        { type: "ai-title", aiTitle: "Auto title", sessionId: id },
        { type: "custom-title", customTitle: "Fix login", sessionId: id },
      ]
        .map((r) => JSON.stringify(r))
        .join("\n"),
    );
    const xdir = join(home, ".codex/sessions/2026");
    mkdirSync(xdir, { recursive: true });
    writeFileSync(join(xdir, "rollout-" + id + ".jsonl"), "");
    writeFileSync(
      join(home, ".codex/session_index.jsonl"),
      JSON.stringify({ id, thread_name: "Deploy password=hunter2" }),
    );
    const prev = process.env.CODEX_HOME;
    delete process.env.CODEX_HOME;
    const { catalog } = snapshot(home);
    if (prev !== undefined) process.env.CODEX_HOME = prev;
    const by = Object.fromEntries(catalog.map((c) => [c.name, c.title]));
    assert.equal(by["Claude Code"], "Fix login");
    assert.equal(by.Codex, "Deploy [redacted]");
    assert.equal(title("  "), null);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
import { inferredDispatches, loggedDispatches } from "./sources.mjs";
test("advisor.py background call becomes an inferred child agent", () => {
  const rows = [
    {
      timestamp: "2026-12-19T21:35:38.000Z",
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "tu1",
            name: "Bash",
            input: {
              command:
                'python "$HOME/advisor.py" review --coordinator claude --provider codex --ticket EB-1 < b.md',
              run_in_background: true,
            },
          },
        ],
      },
    },
    {
      timestamp: "2026-12-19T21:35:38.100Z",
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "tu1",
            content: "Command running in background with ID: bx1. Output ...",
          },
        ],
      },
    },
    { type: "api-request-blob", text: "<task-id>bx1</task-id><status>failed</status>" },
    {
      timestamp: "2026-12-19T21:36:00.000Z",
      type: "queue-operation",
      content:
        "<task-notification><task-id>bx1</task-id><status>completed</status> exit code 0",
    },
  ];
  const ev = inferredDispatches("Claude Code", rows, "s1");
  const child = ev.filter((e) => e.agentId !== "s1");
  assert.equal(child[0].provider, "Codex");
  assert.equal(child[0].parentAgentId, "s1");
  assert.equal(child[0].skill, "team-reviewer");
  assert.ok(child.every((e) => e.inferred));
  const done = child.find((e) => e.type === "completion");
  assert.equal(done.interval.to - done.interval.from, 22000);
  const lead = ev.find((e) => e.agentId === "s1");
  assert.equal(lead.type, "delegation");
  assert.equal(lead.payload.role, undefined);
});
test("dispatch log links attempts to the parent session", () => {
  const home = mkdtempSync(join(tmpdir(), "amc-"));
  try {
    mkdirSync(join(home, ".config/agent-team"), { recursive: true });
    const line = (provider, outcome, model) =>
      JSON.stringify({
        v: 1,
        parents: { claude: "sess-1", t3: "thr-1" },
        role: "qa",
        provider,
        model,
        coordinator: "claude",
        outcome,
        start: "2026-12-19T21:48:54.000Z",
        end: "2026-12-19T21:49:08.000Z",
      });
    writeFileSync(
      join(home, ".config/agent-team/dispatches.jsonl"),
      [
        line("opencode", "error", "nvidia/x"),
        line("antigravity", "success", "gemini-y"),
        JSON.stringify({ parents: { claude: "other" }, role: "qa" }),
      ].join("\n"),
    );
    const prev = process.env.TEAM_DISPATCH_LOG;
    delete process.env.TEAM_DISPATCH_LOG;
    const ev = loggedDispatches(home, { name: "Claude Code", ref: "sess-1" });
    if (prev !== undefined) process.env.TEAM_DISPATCH_LOG = prev;
    const ends = ev.filter((e) => ["completion", "error"].includes(e.type));
    assert.deepEqual(
      ends.map((e) => [e.provider, e.type, e.model]),
      [
        ["OpenCode", "error", "nvidia/x"],
        ["Antigravity", "completion", "gemini-y"],
      ],
    );
    assert.ok(ev.every((e) => !e.inferred));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
import { sessionNotes, planFolders } from "./sources.mjs";
test("session notes: answered questions, plan mode, checklist and plan folders", () => {
  const home = mkdtempSync(join(tmpdir(), "amc-"));
  try {
    const dir = join(home, ".agents/plans/PROJ-7");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "plan.md"), "# Plan\n- [ ] step token=abc123");
    writeFileSync(join(dir, "decisions.md"), "| Date | Decision |\n|---|---|\n| d | x |");
    const ts = "2026-12-20T10:00:00Z";
    const rows = [
      { timestamp: ts, cwd: home, type: "assistant", message: { content: [
        { type: "tool_use", id: "q1", name: "AskUserQuestion", input: { questions: [
          { header: "Timer", question: "Which timer?", options: [{ label: "A" }, { label: "B" }] },
          { header: "Who", question: "Who can remind?", options: [] },
        ] } },
        { type: "tool_use", id: "w1", name: "Write", input: { file_path: join(home, ".agents", "plans", "PROJ-7", "plan.md") } },
        { type: "tool_use", id: "p1", name: "ExitPlanMode", input: { plan: "# Fix\nDo it" } },
        { type: "tool_use", id: "t1", name: "TodoWrite", input: { todos: [{ content: "Build", status: "completed" }, { content: "Test", status: "in_progress" }] } },
        { type: "tool_use", id: "q2", name: "AskUserQuestion", input: { questions: [{ header: "Open", question: "Still open?" }] } },
      ] } },
      { timestamp: ts, type: "user", toolUseResult: { answers: { "Which timer?": "B", "Who can remind?": "anyone" } },
        message: { content: [{ type: "tool_result", tool_use_id: "q1", content: "answered" }] } },
      { timestamp: ts, type: "user", message: { content: [{ type: "tool_result", tool_use_id: "p1", content: "ok" }] } },
    ];
    const n = sessionNotes("Claude Code", rows);
    assert.deepEqual(n.decisions.map((d) => [d.header, d.answer]), [["Timer", "B"], ["Who", "anyone"], ["Open", null]]);
    assert.equal(n.plans[0].status, "approved");
    assert.deepEqual(n.checklist.items.map((x) => x.status), ["completed", "in_progress"]);
    assert.equal(n.folders[0].evidence, "edited in session");
    const f = planFolders(n, {});
    assert.equal(f.length, 1);
    assert.equal(f[0].id, "PROJ-7");
    assert.match(f[0].files.plan.text, /\[redacted\]/);
    assert.ok(f[0].files.decisions && !f[0].files.progress);
    const byTitle = planFolders({ folders: [] }, { cwd: home, title: "PROJ-7 work" });
    assert.match(byTitle[0].evidence, /inferred/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
