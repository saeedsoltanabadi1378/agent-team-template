import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCliPrompt, runAiHints, isAiProvider, opencodeTarget } from "./ai-hints.mjs";

const TARGET = { providerID: "nvidia", id: "nvidia/test-model" };
const HINT = JSON.stringify({ hints: [{ skill: "team-qa", level: "info", title: "Add tests", detail: "d" }] });

function tmp() {
  const dir = mkdtempSync(join(tmpdir(), "oc-test-"));
  return { dir, file: join(dir, "service.json"), done: () => rmSync(dir, { recursive: true, force: true }) };
}
const writeSvc = (file, url = "http://127.0.0.1:1") => writeFileSync(file, JSON.stringify({ url, password: "pw" }));
const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });

function run({ file, fetchImpl, wake = async () => {}, timeoutMs = 5000, resolveBin = () => "/fake/opencode-cli" }) {
  return runCliPrompt({ provider: "opencode", prompt: () => "p", timeoutMs, resolveBin, opencode: { fetchImpl, wake, serviceFile: file, target: TARGET } });
}
const code = (c) => (e) => e?.code === c;

test("opencode is an accepted AI provider and target falls back to the NVIDIA default", () => {
  assert.ok(isAiProvider("opencode"));
  assert.ok(!isAiProvider("antigravity"));
  const t = tmp();
  try {
    assert.deepEqual(opencodeTarget({ env: {}, home: t.dir }), { providerID: "nvidia", id: "nvidia/nemotron-3-ultra-550b-a55b" });
    assert.deepEqual(opencodeTarget({ env: { TEAM_OPENCODE_PROVIDER: "openrouter", TEAM_OPENCODE_MODEL: "x/y" }, home: t.dir }), { providerID: "openrouter", id: "x/y" });
    assert.equal(opencodeTarget({ env: { TEAM_OPENCODE_PROVIDER: "bad id;" }, home: t.dir }).providerID, "nvidia");
  } finally {
    t.done();
  }
});

test("no CLI -> missing-cli before any wake or fetch", async () => {
  let calls = 0;
  await assert.rejects(run({ file: "nope", resolveBin: () => null, fetchImpl: async () => (calls++, reply(200, {})), wake: async () => calls++ }), code("missing-cli"));
  assert.equal(calls, 0);
});

test("service file still missing after one wake -> bad-output", async () => {
  const t = tmp();
  let wakes = 0;
  try {
    await assert.rejects(run({ file: t.file, wake: async () => wakes++, fetchImpl: async () => reply(200, {}) }), code("bad-output"));
    assert.equal(wakes, 1);
  } finally {
    t.done();
  }
});

test("wake recovers the service, posts with Basic auth and returns the hint payload", async () => {
  const t = tmp();
  let seen;
  try {
    const out = await runAiHints({
      provider: "opencode",
      summary: { stages: [], facets: {}, ruleHints: [], installed: [] },
      installed: [{ name: "team-qa" }],
      resolveBin: () => "/fake/opencode-cli",
      opencode: {
        serviceFile: t.file,
        target: TARGET,
        wake: async () => writeSvc(t.file, "http://127.0.0.1:9/"),
        fetchImpl: async (url, init) => ((seen = { url, init }), reply(200, { data: { text: HINT } })),
      },
    });
    assert.equal(seen.url, "http://127.0.0.1:9/api/experimental/generate/text");
    assert.equal(seen.init.headers.Authorization, "Basic " + Buffer.from("opencode:pw").toString("base64"));
    assert.deepEqual(JSON.parse(seen.init.body).model, TARGET);
    assert.equal(out.model, "nvidia/nvidia/test-model");
    assert.equal(out.items.length, 1);
    assert.equal(out.items[0].skill, "team-qa");
  } finally {
    t.done();
  }
});

test("a second call while one runs -> busy; the lock resets afterwards", async () => {
  const t = tmp();
  writeSvc(t.file);
  let release;
  try {
    const first = run({ file: t.file, fetchImpl: () => new Promise((r) => (release = () => r(reply(200, { text: "ok" })))) });
    await new Promise((r) => setImmediate(r));
    await assert.rejects(run({ file: t.file, fetchImpl: async () => reply(200, { text: "x" }) }), code("busy"));
    release();
    assert.equal(JSON.parse(await first).result, "ok");
    assert.equal(JSON.parse(await run({ file: t.file, fetchImpl: async () => reply(200, { text: "again" }) })).result, "again");
  } finally {
    t.done();
  }
});

test("connection refused: wake and retry once; refused twice -> bad-output and lock reset", async () => {
  const t = tmp();
  writeSvc(t.file);
  try {
    let n = 0;
    const ok = await run({ file: t.file, fetchImpl: async () => { if (n++ === 0) throw new Error("ECONNREFUSED"); return reply(200, { data: { text: "hi" } }); } });
    assert.equal(JSON.parse(ok).result, "hi");
    await assert.rejects(run({ file: t.file, fetchImpl: async () => { throw new Error("ECONNREFUSED"); } }), code("bad-output"));
    assert.equal(JSON.parse(await run({ file: t.file, fetchImpl: async () => reply(200, { text: "free" }) })).result, "free");
  } finally {
    t.done();
  }
});

test("deadline -> timeout", async () => {
  const t = tmp();
  writeSvc(t.file);
  try {
    const hang = (_u, init) => new Promise((_r, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted"))));
    await assert.rejects(run({ file: t.file, timeoutMs: 50, fetchImpl: hang }), code("timeout"));
  } finally {
    t.done();
  }
});

test("401, 403 or a key error body -> auth, without retrying", async () => {
  const t = tmp();
  writeSvc(t.file);
  try {
    for (const [status, body] of [[401, ""], [403, ""], [500, "No API key for provider nvidia"]]) {
      let n = 0;
      await assert.rejects(run({ file: t.file, fetchImpl: async () => (n++, reply(status, body)) }), code("auth"));
      assert.equal(n, 1);
    }
    await assert.rejects(run({ file: t.file, fetchImpl: async () => reply(500, "boom") }), code("bad-output"));
  } finally {
    t.done();
  }
});

test("404 once is retried", async () => {
  const t = tmp();
  writeSvc(t.file);
  try {
    let n = 0;
    const out = await run({ file: t.file, fetchImpl: async () => (n++ === 0 ? reply(404, "") : reply(200, { text: "late" })) });
    assert.equal(JSON.parse(out).result, "late");
    assert.equal(n, 2);
  } finally {
    t.done();
  }
});

test("empty or unreadable 200 body -> bad-output", async () => {
  const t = tmp();
  writeSvc(t.file);
  try {
    await assert.rejects(run({ file: t.file, fetchImpl: async () => reply(200, { data: { text: "  " } }) }), code("bad-output"));
    await assert.rejects(run({ file: t.file, fetchImpl: async () => reply(200, "<html>") }), code("bad-output"));
  } finally {
    t.done();
  }
});

test("a wake that never returns ends at the deadline and frees the lock", async () => {
  const t = tmp();
  try {
    await assert.rejects(run({ file: t.file, timeoutMs: 60, wake: () => new Promise(() => {}), fetchImpl: async () => reply(200, { text: "x" }) }), code("timeout"));
    writeSvc(t.file);
    assert.equal(JSON.parse(await run({ file: t.file, fetchImpl: async () => reply(200, { text: "next" }) })).result, "next");
  } finally {
    t.done();
  }
});

test("the process view gets the model and answer, and no exit code", async () => {
  const t = tmp();
  writeSvc(t.file);
  const trace = { steps: [] };
  try {
    await runCliPrompt({ provider: "opencode", prompt: () => "p", resolveBin: () => "/fake/opencode-cli", trace, opencode: { serviceFile: t.file, target: TARGET, fetchImpl: async () => reply(200, { data: { text: "answer" } }) } });
    assert.equal(trace.model, "nvidia/nvidia/test-model");
    assert.equal(trace.answer, "answer");
    assert.equal(trace.exit, undefined);
    assert.equal(trace.prompt, "p");
  } finally {
    t.done();
  }
});
