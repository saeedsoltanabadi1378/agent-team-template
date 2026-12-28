// The Projects routes through the real HTTP handler on an isolated home.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler } from "./server.mjs";
import { realpath } from "./knowledge.mjs";
import { tree } from "./knowledge.test.mjs";

test("Projects over HTTP", async () => {
  const keys = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "MISSION_SETTINGS_FILE", "MISSION_AI_HINTS"];
  const saved = keys.map((k) => [k, process.env[k]]);
  keys.forEach((k) => delete process.env[k]);
  let server;
  try {
    const home = realpath(fs.mkdtempSync(join(tmpdir(), "mission-projects-")));
    const root = tree(join(home, "work", "app"), { "package.json": '{"scripts":{"test":"x"}}', "AGENTS.md": "# app\n" });
    const other = tree(join(home, "work", "other"), { "a.txt": "a" });
    const logs = join(home, ".claude", "projects", "p");
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(join(logs, "s1.jsonl"), JSON.stringify({ type: "user", cwd: other, timestamp: new Date(Date.now() - 1000).toISOString(), message: { role: "user", content: "hi" } }) + "\n");

    let host = "";
    let aiArgs = null;
    let aiResult = { findings: [] };
    server = http.createServer(createHandler({ host: () => host, home, runKnowledgeAi: async (args) => ((aiArgs = args), aiResult) }));
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    host = "127.0.0.1:" + server.address().port;
    const call = (path, body, headers) =>
      new Promise((ok, fail) => {
        const req = http.request("http://" + host + path, { method: body ? "POST" : "GET", headers: headers || (body ? { "Content-Type": "application/json", Origin: "http://" + host } : {}) }, (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => ok({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString("utf8") || "null") }));
        });
        req.on("error", fail);
        req.end(body ? JSON.stringify(body) : undefined);
      });

    for (const path of ["add", "remove", "preview", "apply", "undo", "ai", "dismiss"]) {
      assert.equal((await call("/projects/" + path, { path: root }, { "Content-Type": "application/json" })).status, 403);
      assert.equal((await call("/projects/" + path, { path: root }, { "Content-Type": "application/json", Origin: "http://evil.test" })).status, 403);
    }
    assert.equal((await call("/projects/add", { path: join(home, "nope") })).json.error, "missing");
    const own = await call("/projects/add", { path: "~" });
    assert.deepEqual([own.status, own.json.error], [400, "home"]);
    assert.equal((await call("/projects/add", { path: join(root, "AGENTS.md") })).json.error, "not-dir");
    const added = await call("/projects/add", { path: "~/work/app" });
    assert.equal(added.status, 200, JSON.stringify(added.json));
    const { id } = added.json.project;
    assert.equal(added.json.project.path, "~/work/app");
    assert.equal((await call("/projects/add", { path: root })).json.error, "duplicate");

    let r = (await call("/projects")).json;
    assert.equal(r.projects[0].name, "app");
    assert.deepEqual([r.projects[0].exists, r.projects[0].isDir, r.projects[0].git, r.projects[0].findings], [true, true, false, 0]);
    assert.deepEqual(r.suggestions.map((s) => [s.path, s.sessions]), [["~/work/other", 1]]);

    const detail = (await call("/projects/detail?id=" + id)).json;
    assert.equal(detail.saved, false);
    assert.equal(detail.hasAgents, true);
    assert.equal(detail.profile.test, "npm run test");
    assert.equal(detail.detected.stack.from, "package.json");
    assert.deepEqual(await call("/projects/detail?id=nope"), { status: 404, json: { error: "not-found", message: "That project is not in the list." } });

    const knowledge = (await call("/projects/knowledge?id=" + id)).json;
    assert.deepEqual(knowledge.files.map((f) => f.rel), ["AGENTS.md"]);
    assert.ok(knowledge.totals.codex > 0 && knowledge.scan.complete);
    assert.equal((await call("/projects/shared?id=" + id)).json.sources[0].rel, "AGENTS.md");

    // A dismissed finding stays listed, marked, and leaves the project list's count.
    fs.writeFileSync(join(root, "AGENTS.md"), "# app\nSee `src/gone.mjs`.\n");
    const stale = (await call("/projects/knowledge?id=" + id)).json.findings.find((f) => f.type === "stale-path");
    assert.equal((await call("/projects")).json.projects[0].findings, 1);
    assert.equal((await call("/projects/dismiss", { id, findings: ["nope"] })).status, 400);
    assert.deepEqual((await call("/projects/dismiss", { id, findings: ["ai-0123456789ab"] })).json, { ok: true, dismissed: 1 });
    assert.deepEqual((await call("/projects/dismiss", { id, findings: ["ai-0123456789ab"], dismissed: false })).json, { ok: true, dismissed: 0 });
    assert.deepEqual((await call("/projects/dismiss", { id, findings: [stale.id] })).json, { ok: true, dismissed: 1 });
    assert.equal((await call("/projects/knowledge?id=" + id)).json.findings.find((f) => f.id === stale.id).dismissed, true);
    assert.equal((await call("/projects")).json.projects[0].findings, 0);
    assert.deepEqual((await call("/projects/dismiss", { id, findings: [stale.id], dismissed: false })).json, { ok: true, dismissed: 0 });
    assert.equal((await call("/projects/knowledge?id=" + id)).json.findings.find((f) => f.id === stale.id).dismissed, undefined);
    fs.writeFileSync(join(root, "AGENTS.md"), "# app\n");

    const req = { id, action: "topic", params: { topic: "db" } };
    const preview = (await call("/projects/preview", req)).json;
    assert.deepEqual(preview.files.map((f) => [f.rel, f.created]), [["AGENTS.md", false], ["docs/agents/db.md", true]]);
    assert.equal(preview.base["docs/agents/db.md"], null);
    const conflict = await call("/projects/apply", { ...req, base: { ...preview.base, "AGENTS.md": "0" } });
    assert.deepEqual([conflict.status, conflict.json.error, conflict.json.rel], [409, "conflict", "AGENTS.md"]);
    const applied = await call("/projects/apply", { ...req, base: preview.base });
    assert.equal(applied.status, 200);
    assert.equal((await call("/changes?scan=0")).json.changes[0].kind, "project");
    fs.appendFileSync(join(root, "docs/agents/db.md"), "x");
    const edited = await call("/projects/undo", { changeId: applied.json.changeId });
    assert.deepEqual([edited.status, edited.json.error, edited.json.rel], [409, "edited", "docs/agents/db.md"]);
    fs.writeFileSync(join(root, "docs/agents/db.md"), "# Db\n");
    assert.deepEqual((await call("/changes/undo", { id: applied.json.changeId })).status, 200);
    assert.ok(!fs.existsSync(join(root, "docs")));

    process.env.MISSION_AI_HINTS = "0";
    assert.equal((await call("/projects/ai", { id, provider: "claude" })).status, 403);
    delete process.env.MISSION_AI_HINTS;
    assert.equal((await call("/projects/ai", { id, provider: "x" })).status, 400);
    assert.deepEqual((await call("/projects/ai", { id, provider: "claude" })).json, { findings: [] });
    // A dismissed AI finding comes back marked from the next run.
    aiResult = { findings: [{ id: "ai-0123456789ab", type: "ai", title: "x" }, { id: "ai-ba9876543210", type: "ai", title: "y" }] };
    await call("/projects/dismiss", { id, findings: ["ai-0123456789ab"] });
    assert.deepEqual((await call("/projects/ai", { id, provider: "claude" })).json.findings.map((f) => f.dismissed), [true, undefined]);
    aiResult = { findings: [] };
    assert.ok(aiArgs.files.length);
    assert.equal((await call("/ai/trace?key=projects")).status, 200);

    assert.deepEqual((await call("/projects/remove", { id })).json, { ok: true });
    assert.ok(fs.existsSync(join(root, "AGENTS.md")));
    assert.equal((await call("/projects/remove", { id })).status, 404);
  } finally {
    server?.close();
    saved.forEach(([k, v]) => v !== undefined && (process.env[k] = v));
  }
});
