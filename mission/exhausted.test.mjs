import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import { join } from "node:path";
import { exhaustedPath, readExhausted, clearExhausted } from "./exhausted.mjs";
import { providerStatus } from "./routing-state.mjs";
import { scoreRows } from "./team.mjs";
import { createHandler } from "./server.mjs";

const HOUR = 36e5;
const mark = (ms) => ({ until: new Date(Date.now() + ms).toISOString(), since: new Date().toISOString(), source: "advisor", role: "review", reason: "usage limit" });

function temp(run) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "mc-exhausted-"));
  const saved = process.env.TEAM_EXHAUSTED_FILE;
  delete process.env.TEAM_EXHAUSTED_FILE;
  fs.mkdirSync(join(home, ".config/agent-team"), { recursive: true });
  const done = () => {
    if (saved === undefined) delete process.env.TEAM_EXHAUSTED_FILE;
    else process.env.TEAM_EXHAUSTED_FILE = saved;
    fs.rmSync(home, { recursive: true, force: true });
  };
  return Promise.resolve().then(() => run(home)).finally(done);
}
const write = (home, providers) => fs.writeFileSync(exhaustedPath(home), JSON.stringify({ providers }));

test("path honours TEAM_EXHAUSTED_FILE and ~", () =>
  temp((home) => {
    assert.equal(exhaustedPath(home), join(home, ".config/agent-team/exhausted.json"));
    process.env.TEAM_EXHAUSTED_FILE = "~/out.json";
    assert.equal(exhaustedPath(home), home + "/out.json");
  }));

test("reads active marks only and tolerates a missing or damaged file", () =>
  temp((home) => {
    assert.deepEqual(readExhausted(home), {});
    for (const text of ["{nope", "null", '{"providers":[]}', '{"providers":{"claude":{"until":"soon"}}}']) {
      fs.writeFileSync(exhaustedPath(home), text);
      assert.deepEqual(readExhausted(home), {}, text);
    }
    write(home, { claude: mark(HOUR), codex: mark(-HOUR), other: mark(HOUR) });
    assert.deepEqual(Object.keys(readExhausted(home)), ["claude"]);
  }));

test("clear removes one or all marks and rejects unknown providers", () =>
  temp((home) => {
    assert.deepEqual(clearExhausted(home, "all"), {});
    write(home, { claude: mark(HOUR), codex: mark(HOUR) });
    assert.throws(() => clearExhausted(home, "nope"), { code: "invalid" });
    assert.throws(() => clearExhausted(home, undefined), { code: "invalid" });
    assert.deepEqual(Object.keys(clearExhausted(home, "claude")), ["codex"]);
    assert.deepEqual(Object.keys(readExhausted(home)), ["codex"]);
    assert.deepEqual(clearExhausted(home, "all"), {});
    assert.deepEqual(readExhausted(home), {});
  }));

test("far-off times are dropped and only a short reason is exposed", () =>
  temp((home) => {
    write(home, {
      claude: { ...mark(HOUR), reason: "x".repeat(500) },
      codex: { ...mark(HOUR), reason: { secret: 1 } },
      antigravity: mark(8 * 24 * HOUR),
      opencode: { until: "9999-12-31T23:59:59+00:00" },
    });
    const state = readExhausted(home);
    assert.deepEqual(Object.keys(state), ["claude", "codex"]);
    assert.deepEqual([state.claude.reason.length, state.codex.reason], [80, null]);
  }));

test("clear retries a rename that Windows refuses, then gives up cleanly", (t) =>
  temp((home) => {
    write(home, { claude: mark(HOUR) });
    const rename = fs.renameSync;
    let failures = 2;
    t.mock.method(fs, "renameSync", (from, to) => {
      if (failures-- > 0) throw Object.assign(new Error("busy"), { code: "EPERM" });
      rename(from, to);
    });
    assert.deepEqual(clearExhausted(home, "claude"), {});
    assert.deepEqual(readExhausted(home), {});
    write(home, { claude: mark(HOUR) });
    failures = 99;
    assert.throws(() => clearExhausted(home, "claude"), { code: "EPERM" });
    assert.deepEqual(fs.readdirSync(join(home, ".config/agent-team")), ["exhausted.json"]);
  }));

test("an active mark shows on the provider cell; skipped dispatches are not scored", () => {
  const stamp = () => "later";
  const cell = providerStatus("claude", { stamp, exhausted: { claude: mark(HOUR) } });
  assert.deepEqual([cell.state, cell.detail], ["Out of usage", "Out of usage until later"]);
  assert.notEqual(providerStatus("claude", { stamp, exhausted: { claude: mark(-HOUR) } }).state, "Out of usage");
  const line = (outcome) => JSON.stringify({ provider: "claude", role: "review", outcome, start: new Date().toISOString() });
  assert.deepEqual(scoreRows([line("skipped"), line("quota")].join("\n")).map((r) => r.outcome), ["quota"]);
});

test("POST /advisors/exhausted/clear clears a mark", () =>
  temp(async (home) => {
    write(home, { claude: mark(HOUR), codex: mark(HOUR) });
    let host = "";
    const server = http.createServer(createHandler({ host: () => host, home }));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    host = `127.0.0.1:${server.address().port}`;
    const post = (provider, headers = { Origin: "http://" + host, "Content-Type": "application/json" }) =>
      fetch(`http://${host}/advisors/exhausted/clear`, { method: "POST", headers, body: JSON.stringify({ provider }) });
    try {
      assert.equal((await post("claude", { "Content-Type": "text/plain" })).status, 403);
      assert.equal((await post("nope")).status, 400);
      const res = await post("claude");
      assert.equal(res.status, 200);
      assert.deepEqual(Object.keys((await res.json()).exhausted), ["codex"]);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }));

test("OpenCode limits per OpenCode provider are read and kept, and clearing OpenCode clears them", () =>
  temp((home) => {
    write(home, { "opencode/opencode": mark(HOUR), "opencode/bad id": mark(HOUR), claude: mark(HOUR) });
    assert.deepEqual(Object.keys(readExhausted(home)).sort(), ["claude", "opencode/opencode"]);
    assert.deepEqual(Object.keys(clearExhausted(home, "claude")), ["opencode/opencode"]);
    assert.deepEqual(clearExhausted(home, "opencode"), {});
  }));
