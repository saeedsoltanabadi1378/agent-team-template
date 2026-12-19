import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { jsonEvents, openEvents } from "./sources.mjs";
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
