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
import { previousReport } from "./report-data.mjs";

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
    assert.equal(r.ledger.length, 4);
    assert.deepEqual(Object.keys(r.ledger[0]), ["key", "title", "t", "cost", "outcome", "sideways"]);
    assert.deepEqual(r.ledger.map((x) => x.t), r.ledger.map((x) => x.t).sort((a, b) => a - b));
    assert.ok(Math.abs(r.ledger.reduce((s, x) => s + x.cost, 0) - r.summary.cost) < 0.005);
    // Logs that only go back an hour give nothing to compare with.
    assert.deepEqual((await call("/report/previous?days=7")).json, { days: 7, previous: null });
    assert.deepEqual((await call("/report/previous?days=90")).json, { days: 90, previous: null });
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

test("GET /report/previous compares the window before and leaves the report's figures alone", async () => {
  const home = fs.mkdtempSync(join(tmpdir(), "mission-previous-"));
  const saved = { c: process.env.CLAUDE_CONFIG_DIR, x: process.env.CODEX_HOME };
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  let server;
  try {
    const proj = join(home, ".claude", "projects", "C--work-app");
    fs.mkdirSync(proj, { recursive: true });
    const DAY = 864e5;
    const add = (id, daysAgo, opts) => {
      const t = Date.now() - daysAgo * DAY;
      const file = join(proj, id + ".jsonl");
      fs.writeFileSync(file, session(join(home, "work", "app"), id, t, opts));
      fs.utimesSync(file, new Date(t + 60e3), new Date(t + 60e3));
    };
    add("old", 20, {}); // older than both windows: the history reaches back far enough
    for (let i = 0; i < 4; i++) add("p" + i, 10, {});
    add("p4", 9, { commit: false });
    add("now", 1, {});

    let host = "";
    server = http.createServer(createHandler({ host: () => host, home }));
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    host = "127.0.0.1:" + server.address().port;
    const get = async (path) => (await fetch("http://" + host + path)).json();

    const { days, previous } = await get("/report/previous?days=7");
    assert.equal(days, 7);
    assert.equal(previous.codeSessions, 5);
    assert.equal(previous.shipRate, 0.8);
    assert.equal(previous.sideways, 0);
    assert.ok(previous.cost > 0 && previous.costPerShipped > 0);
    assert.equal((await get("/report?days=7")).summary.sessions, 1);
    // 30 days: the logs don't reach back 60.
    assert.deepEqual(await get("/report/previous?days=30"), { days: 30, previous: null });
  } finally {
    server?.close();
    for (const [k, v] of [["CLAUDE_CONFIG_DIR", saved.c], ["CODEX_HOME", saved.x]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---- history is judged per agent ----
function codexSession(dir, id, t0) {
  const at = (s) => iso(t0 + s * 1000);
  const patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-a\n+b\n*** End Patch";
  const rows = [
    { timestamp: at(0), type: "session_meta", payload: { id, cwd: dir } },
    { timestamp: at(1), type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", call_id: id + "p", input: patch } },
    { timestamp: at(2), type: "response_item", payload: { type: "custom_tool_call_output", call_id: id + "p", output: "Done" } },
  ];
  return rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
}

// /report/previous?days=7 on a home with these logs, each { agent, daysAgo }.
async function previousOf(logs) {
  const home = fs.mkdtempSync(join(tmpdir(), "mission-agents-"));
  const saved = { c: process.env.CLAUDE_CONFIG_DIR, x: process.env.CODEX_HOME };
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  try {
    const dirs = { claude: join(home, ".claude", "projects", "C--work-app"), codex: join(home, ".codex", "sessions") };
    logs.forEach(({ agent, daysAgo }, i) => {
      const t = Date.now() - daysAgo * 864e5;
      const id = home.slice(-6) + i; // unique across tests: usage counts a message id once
      const file = join(dirs[agent], id + ".jsonl");
      const repo = join(home, "work", "app");
      fs.mkdirSync(dirs[agent], { recursive: true });
      fs.writeFileSync(file, agent === "claude" ? session(repo, id, t, {}) : codexSession(repo, id, t));
      fs.utimesSync(file, new Date(t + 60e3), new Date(t + 60e3));
    });
    return (await previousReport(home, 7)).previous;
  } finally {
    for (const [k, v] of [["CLAUDE_CONFIG_DIR", saved.c], ["CODEX_HOME", saved.x]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
}
const claude = (daysAgo) => ({ agent: "claude", daysAgo });
const codex = (daysAgo) => ({ agent: "codex", daysAgo });
// Five shipped Claude Code sessions in the previous window.
const before = [10, 10, 10, 10, 10].map(claude);

test("previous is null when an agent in use has a shorter history than the window", async () => {
  // Codex logs reach far back, Claude Code's don't, and Claude Code is in use now.
  assert.equal(await previousOf([codex(20), ...before, claude(1)]), null);
});

test("previous compares both agents when both have the history", async () => {
  const p = await previousOf([claude(20), codex(20), ...before, codex(9), claude(1), codex(1)]);
  assert.equal(p.codeSessions, 6);
  assert.equal(p.shipRate, 5 / 6); // the Codex patch was never committed
  assert.equal(p.sideways, 0);
  assert.ok(p.cost > 0 && p.costPerShipped > 0);
});

test("an agent not used in the current window doesn't block the delta", async () => {
  // Codex starts inside the previous window and has nothing newer.
  const p = await previousOf([claude(20), ...before, codex(9), claude(1)]);
  assert.equal(p.codeSessions, 6);
  assert.equal(p.shipRate, 5 / 6);
});
