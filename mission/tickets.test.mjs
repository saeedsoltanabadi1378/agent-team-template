import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ticketKeys, validKey, ticket, ticketList } from "./tickets.mjs";

test("ticketKeys finds keys and ignores look-alikes", () => {
  assert.deepEqual(ticketKeys("PROJ-42 and EB-7, not UTF-8, SHA-256 or GPT-5; PROJ-42 again"), ["PROJ-42", "EB-7"]);
  assert.equal(validKey("PROJ-42"), true);
  assert.equal(validKey("proj-42"), false);
  assert.equal(validKey("../PROJ-42"), false);
});

test("ticket() joins sessions, advisor calls, plan folder, T3 PRs and branches for one key", () => {
  const home = mkdtempSync(join(tmpdir(), "tk-home-"));
  const env = { ...process.env };
  try {
    const repo = join(home, "work", "repo");
    const plans = join(repo, ".agents", "plans", "PROJ-42");
    mkdirSync(plans, { recursive: true });
    writeFileSync(join(plans, "progress.md"), "# PROJ-42\nOpened https://github.com/acme/api/pull/7\n");
    const proj = join(home, ".claude", "projects", "p");
    mkdirSync(proj, { recursive: true });
    const ref = "11111111-2222-3333-4444-555555555555";
    writeFileSync(
      join(proj, ref + ".jsonl"),
      [
        { type: "user", cwd: repo, timestamp: "2026-12-20T09:00:00Z", message: { content: "go" } },
        { type: "custom-title", customTitle: "PROJ-42 add export" },
        { type: "assistant", timestamp: "2026-12-20T09:05:00Z", message: { content: [{ type: "text", text: "see https://github.com/acme/web/pull/3 and https://github.com/acme/other/pull/9" }] } },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n") + "\n",
    );
    // A session about something else must not match.
    writeFileSync(join(proj, "99999999-2222-3333-4444-555555555555.jsonl"), JSON.stringify({ type: "custom-title", customTitle: "PROJ-420 unrelated" }) + "\n");
    mkdirSync(join(home, ".t3", "userdata"), { recursive: true });
    const db = new DatabaseSync(join(home, ".t3", "userdata", "statev2.sqlite"));
    db.exec(`create table orchestration_v2_projection_runs(run_id text, thread_id text, ordinal int, provider text, status text, requested_at text, completed_at text, payload_json text);
      create table orchestration_v2_projection_threads(thread_id text, title text, project_id text, payload_json text, deleted_at text);
      create table projection_projects(project_id text, workspace_root text);`);
    db.prepare("insert into projection_projects values ('pr1', ?)").run(repo);
    db.prepare("insert into orchestration_v2_projection_threads values ('t1','Export follow-up','pr1',?,null)").run(
      JSON.stringify({
        branch: "dev-proj-42-export",
        pullRequests: [
          { url: "https://github.com/acme/web/pull/3", repository: "acme/web", number: 3, linkedAt: "2026-12-20T10:00:00Z", snapshot: { state: "open", title: "Export button", headBranch: "dev-proj-42-export", baseBranch: "dev" } },
        ],
      }),
    );
    db.prepare("insert into orchestration_v2_projection_runs values ('r1','t1',1,'codex','completed','2026-12-20T10:00:00Z','2026-12-20T10:01:00Z','{}')").run();
    db.close();
    process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
    process.env.CODEX_HOME = join(home, ".codex");
    process.env.TEAM_DISPATCH_LOG = join(home, "dispatches.jsonl");
    writeFileSync(
      process.env.TEAM_DISPATCH_LOG,
      JSON.stringify({ role: "review", provider: "codex", model: "m1", outcome: "success", start: "2026-12-20T09:10:00Z", end: "2026-12-20T09:10:20Z", ticket: "PROJ-42", parents: { claude: ref } }) + "\n",
    );

    const d = ticket("PROJ-42", home);
    assert.deepEqual(d.sessions.map((s) => s.source).sort(), ["Claude Code", "T3"]);
    const claude = d.sessions.find((s) => s.source === "Claude Code");
    assert.deepEqual(claude.why.sort(), ["advisor calls filed under the ticket", "title names the ticket"]);
    assert.equal(claude.cwd, repo);
    assert.match(d.sessions.find((s) => s.source === "T3").why.join(), /branch names the ticket/);
    assert.equal(d.advisor.length, 1);
    assert.equal(d.plans.length, 1);
    const prs = Object.fromEntries(d.prs.map((p) => [p.repository + "#" + p.number, p]));
    assert.equal(prs["acme/web#3"].state, "open");
    assert.equal(prs["acme/web#3"].primary, true);
    assert.equal(prs["acme/api#7"].primary, true); // named in the plan
    assert.equal(prs["acme/other#9"].primary, false); // only mentioned in a session
    assert.deepEqual(d.branches, ["dev-proj-42-export"]);
    assert.ok(d.timeline.some((e) => e.kind === "advisor") && d.timeline.some((e) => e.kind === "plan"));
    assert.ok(d.timeline.every((e, i, a) => i === 0 || a[i - 1].t >= e.t));

    const list = ticketList(home);
    const row = list.find((t) => t.key === "PROJ-42");
    assert.deepEqual([row.sessions, row.advisor, row.prs, row.plan], [1, 1, 1, true]);
    assert.ok(list.some((t) => t.key === "PROJ-420"));
    assert.deepEqual(ticket("../x", home), { error: "invalid ticket key" });
  } finally {
    process.env = env;
    rmSync(home, { recursive: true, force: true });
  }
});
