// End to end: Report, settings and learned rules through the real HTTP handler,
// on an isolated home with fixture Claude Code logs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler } from "./server.mjs";
import { formatReport } from "./report-text.mjs";

const iso = (t) => new Date(t).toISOString();
function session(dir, id, t0, { correction, commit = true, edits = 1 }) {
  const rows = [];
  let t = t0;
  const at = () => iso((t += 1000));
  rows.push({ type: "user", cwd: dir, sessionId: id, timestamp: at(), message: { role: "user", content: "add a search box" } });
  for (let i = 0; i < edits; i++) {
    rows.push({ type: "assistant", timestamp: at(), message: { id: id + "e" + i, model: "claude-sonnet-5-6", role: "assistant", content: [{ type: "tool_use", id: id + "t" + i, name: "Edit", input: { file_path: join(dir, "src", "a.ts") } }], usage: { input_tokens: 1000, output_tokens: 500 } } });
    rows.push({ type: "user", timestamp: at(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id + "t" + i, content: "ok" }] } });
  }
  if (correction) rows.push({ type: "user", timestamp: at(), message: { role: "user", content: correction } });
  if (commit) {
    rows.push({ type: "assistant", timestamp: at(), message: { id: id + "c", model: "claude-sonnet-5-6", role: "assistant", content: [{ type: "tool_use", id: id + "tc", name: "Bash", input: { command: "git commit -m 'Add search'" } }], usage: { input_tokens: 10, output_tokens: 5 } } });
    rows.push({ type: "user", timestamp: at(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id + "tc", content: "[main 1234567] Add search" }] } });
  }
  return rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
}

test("Report, settings and learned rules over HTTP", async () => {
  const home = fs.mkdtempSync(join(tmpdir(), "mission-report-"));
  const saved = { c: process.env.CLAUDE_CONFIG_DIR, x: process.env.CODEX_HOME, s: process.env.MISSION_SETTINGS_FILE };
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  delete process.env.MISSION_SETTINGS_FILE;
  let server;
  try {
    const proj = join(home, ".claude", "projects", "C--work-app");
    fs.mkdirSync(proj, { recursive: true });
    const now = Date.now() - 3600e3;
    const repo = join(home, "work", "app");
    fs.writeFileSync(join(proj, "s1.jsonl"), session(repo, "s1", now, { correction: "no, use pnpm instead of npm" }));
    fs.writeFileSync(join(proj, "s2.jsonl"), session(repo, "s2", now + 60e3, { correction: "don't use npm here, use pnpm" }));
    fs.writeFileSync(join(proj, "s3.jsonl"), session(repo, "s3", now + 120e3, { commit: false, edits: 2 }));
    fs.writeFileSync(join(proj, "s4.jsonl"), session(repo, "s4", now + 180e3, { commit: false, edits: 0 }));

    let host = "";
    server = http.createServer(createHandler({ host: () => host, home }));
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    host = "127.0.0.1:" + server.address().port;
    const call = (path, body) =>
      new Promise((ok, fail) => {
        const req = http.request("http://" + host + path, { method: body ? "POST" : "GET", headers: body ? { "Content-Type": "application/json", Origin: "http://" + host } : {} }, (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => ok({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString("utf8") || "null") }));
        });
        req.on("error", fail);
        req.end(body ? JSON.stringify(body) : undefined);
      });

    let r = (await call("/report?days=7")).json;
    for (let i = 0; i < 10 && !r.scan.complete; i++) r = (await call("/report?days=7")).json;
    assert.equal(r.summary.sessions, 4);
    assert.equal(r.summary.codeSessions, 3);
    assert.equal(r.summary.counts.shipped, 2);
    assert.equal(r.summary.counts.unfinished, 1);
    assert.equal(r.summary.counts["no-code"], 1);
    assert.ok(r.summary.cost > 0);
    // Message text is not served until the user turns it on.
    assert.equal(r.corrections.enabled, false);
    assert.equal(r.corrections.found, 1);
    assert.ok(!JSON.stringify(r).includes("pnpm"));
    assert.equal((await call("/rules/apply", { id: "0123456789ab", target: "claude", text: "x" })).status, 403);

    // Any analysis can apply an instruction (and undo it) without "Learn from my corrections".
    const added = await call("/instructions/apply", { text: "Run the tests before committing.", target: "claude" });
    assert.equal(added.status, 200);
    assert.match(fs.readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8"), /Suggested by analysis[\s\S]*- Run the tests before committing\./);
    assert.equal((await call("/instructions")).json.applied[added.json.id].target, "claude");
    assert.equal((await call("/instructions/apply", { text: "Run the tests before committing.", target: "claude" })).status, 409);
    assert.equal((await call("/instructions/apply", { text: "x", target: "claude" })).status, 400);
    assert.equal((await call("/instructions/undo", { id: added.json.id })).status, 200);
    assert.doesNotMatch(fs.readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8"), /Run the tests/);
    // New writes are refused without the page's Origin; tickets are gone.
    const bare = await new Promise((ok) => {
      const req = http.request("http://" + host + "/instructions/apply", { method: "POST", headers: { "Content-Type": "application/json" } }, (res) => ok(res.statusCode));
      req.end(JSON.stringify({ text: "Run the tests before committing.", target: "claude" }));
    });
    assert.equal(bare, 403);
    assert.equal((await call("/analysis")).json.analysis, null);
    assert.equal((await call("/analysis/apply", { id: "aaaaaaaaaaaa" })).status, 404);
    assert.equal((await call("/tickets")).status, 404);

    assert.equal((await call("/settings", { notify: { webhookUrl: "ftp://x" } })).status, 400);
    assert.equal((await call("/settings", { readMessages: true })).json.readMessages, true);
    r = (await call("/report?days=7")).json;
    assert.equal(r.corrections.enabled, true);
    const theme = r.corrections.themes[0];
    assert.equal(theme.sessions, 2);
    assert.equal(theme.project, "app");
    assert.ok(!JSON.stringify(theme).includes(home.replaceAll("\\", "\\\\")), "no full paths served");

    const applied = await call("/rules/apply", { id: theme.id, target: "claude", text: "Use pnpm, not npm.", days: 7 });
    assert.equal(applied.status, 200, JSON.stringify(applied.json));
    const file = join(home, ".claude", "CLAUDE.md");
    assert.match(fs.readFileSync(file, "utf8"), /- Use pnpm, not npm\./);
    assert.equal((await call("/rules/apply", { id: theme.id, target: "claude", text: "again", days: 7 })).status, 409);
    assert.equal((await call("/rules/undo", { id: theme.id })).status, 200);
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /pnpm/);

    const text = formatReport(r);
    assert.match(text, /Shipped\s+2 of 3/);
    assert.match(text, /Corrections you keep repeating/);
  } finally {
    server?.close();
    for (const [k, v] of [["CLAUDE_CONFIG_DIR", saved.c], ["CODEX_HOME", saved.x], ["MISSION_SETTINGS_FILE", saved.s]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
});
