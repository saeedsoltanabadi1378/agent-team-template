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
