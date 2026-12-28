import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { isCorrection, isDirective, draftRule, correctionThemes, cleanRule } from "./corrections.mjs";
import { outcomeOf, sessionSignals, kindOf, outcomeSummary, gitIndex, sessionCommits, parseGitLog } from "./outcomes.mjs";
import { sideways } from "./sideways.mjs";
import { ledgerOf, previousFigures } from "./report-data.mjs";
import { codexForecast, claudeForecast, routeAround, forecastAttention } from "./limits.mjs";
import { pickNew, desktopCommand, send, startNotifier, remoteText } from "./notify.mjs";
import { normalize, saveSettings, loadSettings, publicSettings } from "./settings.mjs";
import { applyRule, undoRule, ruleTargets, LEARNED_BLOCK } from "./rules.mjs";

const H = 36e5;
const tmp = () => fs.mkdtempSync(join(os.tmpdir(), "mc-report-"));

// ---- ledger and the previous window ----
test("ledgerOf keeps one entry per session, oldest first, with numbers for unpriced ones", () => {
  const rows = ledgerOf([
    { key: "b", title: "Second", end: 200, cost: 2.5, outcome: "merged", sideways: { kinds: ["churn"] }, cwd: "/private" },
    { key: "a", title: null, end: 100, cost: null, outcome: "no-code" },
  ]);
  assert.deepEqual(rows, [
    { key: "a", title: "", t: 100, cost: 0, outcome: "no-code", sideways: false },
    { key: "b", title: "Second", t: 200, cost: 2.5, outcome: "merged", sideways: true },
  ]);
});

test("previousFigures counts only the earlier window and is null without enough to compare", () => {
  const s = (end, outcome, cost = 1, sideways) => ({ end, outcome, cost, sideways, skills: [], host: "Claude Code" });
  const window = { start: 1000, end: 2000, oldestLog: { "Claude Code": 500 } };
  const inside = [s(1000, "merged", 2), s(1100, "shipped", 4), s(1200, "unfinished", 6, { kinds: [] }), s(1300, "tested"), s(1999, "reverted"), s(1500, "no-code", 3)];
  // Before the window, and the current window (which starts at `end`), are left out.
  const sessions = [s(999, "merged", 100), ...inside, s(2000, "merged", 100)];
  assert.deepEqual(previousFigures(sessions, window), { shipRate: 0.4, costPerShipped: 7, cost: 17, sideways: 1, codeSessions: 5 });
  assert.equal(previousFigures(sessions.filter((x) => x.outcome !== "tested"), window), null, "4 code sessions");
  assert.equal(previousFigures(sessions, { ...window, oldestLog: { "Claude Code": 1001, Codex: 500 } }), null, "the agent in use starts inside the window");
  assert.equal(previousFigures(inside.map((x) => ({ ...x, outcome: "unfinished" })), window).costPerShipped, null);
});

// ---- corrections ----
test("isCorrection spots corrections and skips injected text", () => {
  assert.ok(isCorrection("no, use pnpm instead of npm"));
  assert.ok(isCorrection("don't touch the lockfile"));
  assert.ok(isCorrection("I told you to run the tests first"));
  assert.ok(isCorrection("please never commit to main"));
  assert.ok(!isCorrection("add a dark mode toggle to settings"));
  assert.ok(!isCorrection("<command-name>/clear</command-name>"));
  assert.ok(!isCorrection("[Request interrupted by user]"));
  assert.ok(!isCorrection("x".repeat(500) + " don't"));
});

test("isDirective keeps standing preferences, drops one-off redirects", () => {
  assert.ok(isDirective("no, don't add technical details"));
  assert.ok(isDirective("always run the linter before committing"));
  assert.ok(!isDirective("no for now create the jira FE handover"));
  assert.ok(!isDirective("wait, check the other branch first"));
});

test("draftRule turns a correction into one rule line", () => {
  assert.equal(draftRule("no, use pnpm instead of npm"), "Use pnpm instead of npm.");
  assert.equal(draftRule("I told you not to touch the lockfile"), "Don't touch the lockfile.");
  assert.equal(draftRule("no need to update the designs"), "Don't update the designs.");
  assert.equal(draftRule("you forgot to run the tests"), "Always run the tests.");
  assert.equal(draftRule("dont add tech details"), "Don't add tech details.");
  assert.equal(draftRule("stop adding comments everywhere. It is noisy."), "Don't keep adding comments everywhere.");
});

test("correctionThemes groups repeats across sessions and ignores one-offs", () => {
  const t = Date.now();
  const msgs = [
    { session: "a", host: "Claude Code", cwd: "/r", t, text: "no, use pnpm instead of npm" },
    { session: "b", host: "Codex", cwd: "/r", t: t + 1, text: "don't use npm, use pnpm" },
    { session: "c", host: "Claude Code", cwd: "/r", t: t + 2, text: "never use npm here, it's pnpm" },
    { session: "d", host: "Claude Code", cwd: "/s", t: t + 3, text: "don't add comments to the code" },
    { session: "d", host: "Claude Code", cwd: "/s", t: t + 4, text: "add a login page" },
  ];
  const themes = correctionThemes(msgs);
  assert.equal(themes.length, 1);
  assert.equal(themes[0].sessions, 3);
  assert.equal(themes[0].cwd, "/r");
  assert.deepEqual(themes[0].hosts.sort(), ["Claude Code", "Codex"]);
  assert.match(themes[0].id, /^[0-9a-f]{12}$/);
  assert.match(themes[0].rule, /pnpm/);
});

test("cleanRule makes one safe bullet", () => {
  assert.equal(cleanRule("Use pnpm.\n"), "- Use pnpm.");
  assert.equal(cleanRule("- Use pnpm."), "- Use pnpm.");
  assert.equal(cleanRule("x"), null);
  assert.equal(cleanRule("a <!-- b --> c"), null);
});

// ---- outcomes ----
const commit = (ok = true) => ({ t: 1, tool: "Bash", input: { command: "git commit -m x" }, ok });
const edit = (p, t = 1) => ({ t, tool: "Edit", input: { file_path: p }, ok: true });
const testRun = (ok, t = 1) => ({ t, tool: "Bash", input: { command: "npm test" }, ok });

test("outcomeOf ranks reverted > merged > shipped > tested > unfinished", () => {
  const f = { edits: 2, docs: 0, commits: 1 };
  const sig = sessionSignals([edit("src/a.ts"), edit("src/b.ts"), commit()]);
  assert.equal(sig.codeEdits, 2);
  assert.equal(outcomeOf(f, sig, []), "shipped");
  assert.equal(outcomeOf(f, sig, [{ onDefault: true }]), "merged");
  assert.equal(outcomeOf(f, sig, [{ onDefault: true, reverted: true }]), "reverted");
  const tested = sessionSignals([edit("src/a.ts"), testRun(false), testRun(true)]);
  assert.equal(outcomeOf({ edits: 1 }, tested, []), "tested");
  const failed = sessionSignals([edit("src/a.ts"), testRun(true), testRun(false)]);
  assert.equal(outcomeOf({ edits: 1 }, failed, []), "unfinished");
  assert.equal(outcomeOf({ edits: 0 }, sessionSignals([edit("README.md")]), []), "no-code");
  assert.equal(outcomeOf({ edits: 1 }, sessionSignals([edit("a.py"), { t: 2, tool: "Bash", input: { command: "gh pr merge 4" }, ok: true }]), []), "merged");
});

test("kindOf and outcomeSummary group by model and kind", () => {
  assert.equal(kindOf({ edits: 3, db: 1 }), "database");
  assert.equal(kindOf({ edits: 4, frontend: 2 }), "frontend");
  assert.equal(kindOf({ edits: 4, frontend: 1 }), "code");
  const s = outcomeSummary([
    { outcome: "merged", cost: 2, model: "m1", host: "Claude Code", kind: "code", skills: ["x"] },
    { outcome: "shipped", cost: 4, model: "m1", host: "Claude Code", kind: "code", skills: ["x"] },
    { outcome: "unfinished", cost: 6, model: "m2", host: "Codex", kind: "code", skills: [] },
    { outcome: "no-code", cost: 1, model: "m2", host: "Codex", kind: "other", skills: [] },
  ]);
  assert.equal(s.sessions, 4);
  assert.equal(s.codeSessions, 3);
  assert.equal(s.shipped, 2);
  assert.equal(s.costPerShipped, 6); // (2 + 4 + 6) / 2
  assert.equal(s.cost, 13);
  assert.deepEqual(
    s.byModel.map((g) => [g.key, g.sessions, g.shipped]),
    [["m1", 2, 2]],
  );
  assert.equal(s.bySkill[0].key, "x");
});

test("git index: commits in the session window, default branch, reverts, squash merges", () => {
  const h = (c) => c.repeat(40);
  const text =
    [
      [h("a"), 1000, "Add login", ""],
      [h("b"), 1100, "Fix footer spacing", ""],
      [h("c"), 5000, 'Revert "Fix footer spacing"', "This reverts commit " + h("b") + "."],
      [h("d"), 1200, "Add search box", ""],
      [h("e"), 6000, "Add search box (#12)", ""],
    ]
      .map((r) => r.join("\x1f"))
      .join("\x1e\n") + "\x1e";
  const log = parseGitLog(text);
  assert.equal(log.length, 5);
  const idx = gitIndex(log, new Set([h("a"), h("c"), h("e")]));
  const got = sessionCommits(idx, 900 * 1000, 1300 * 1000);
  assert.deepEqual(
    got.map((c) => [c.subject, c.onDefault, c.reverted]),
    [
      ["Add login", true, false],
      ["Fix footer spacing", false, true],
      ["Add search box", true, false],
    ],
  );
});

// ---- sideways ----
test("sideways finds a failing test loop and where it started", () => {
  const acts = [edit("src/a.ts", 0)];
  for (let i = 0; i < 4; i++) acts.push(testRun(false, (i + 1) * 60e3), edit("src/a.ts", (i + 1) * 60e3 + 1));
  acts.push(testRun(true, 10 * 60e3));
  const r = sideways({ actions: acts, cost: 10, outcome: "tested", start: 0, end: 10 * 60e3, interrupts: [] });
  assert.ok(r);
  assert.deepEqual(r.kinds, ["test-loop"]);
  assert.equal(r.minutesIn, 1);
  assert.equal(r.signals[0].n, 4);
  assert.ok(r.costAfter > 0 && r.costAfter < 10);
  assert.match(r.prevent, /failing test/);
});

test("sideways flags churn, interrupts and expensive unfinished work; quiet sessions pass", () => {
  const acts = [];
  for (let i = 0; i < 9; i++) acts.push(edit("src/big.ts", i * 1000));
  const r = sideways({ actions: acts, cost: 8, outcome: "unfinished", start: 0, end: 9000, interrupts: [100, 200] });
  assert.deepEqual(r.kinds.sort(), ["churn", "interrupts", "no-ship"]);
  assert.equal(r.signals.find((s) => s.kind === "churn").file, "big.ts");
  assert.equal(sideways({ actions: [edit("a.ts"), testRun(true, 2)], cost: 1, outcome: "tested", interrupts: [] }), null);
  // Docs edited many times are not churn.
  const docs = Array.from({ length: 10 }, (_, i) => edit("README.md", i));
  assert.equal(sideways({ actions: docs, cost: 1, outcome: "no-code", interrupts: [] }), null);
});

// ---- limits ----
test("codexForecast projects the reported percentage to the reset", () => {
  const now = Date.UTC(2026, 0, 5, 12);
  const weekReset = now + 3 * 24 * H;
  const samples = [
    { t: now - 2 * H, secondary: { used: 60, minutes: 10080, resetsAt: weekReset } },
    { t: now - H, secondary: { used: 62, minutes: 10080, resetsAt: weekReset } },
  ];
  const [w] = codexForecast(samples, now);
  assert.equal(w.window, "weekly");
  assert.equal(w.used, 62);
  // 62% in the 4 days since the window opened -> ~0.65%/h -> 38% more in ~59h, before the reset in 72h.
  assert.equal(w.hitsBeforeReset, true);
  assert.ok(w.eta > now && w.eta < weekReset);
  // Early in a short window a burst does not warn.
  const five = codexForecast([{ t: now - 30 * 60e3, primary: { used: 1, minutes: 300, resetsAt: now + 4 * H } }, { t: now, primary: { used: 8, minutes: 300, resetsAt: now + 4 * H } }], now);
  assert.equal(five[0].hitsBeforeReset, false);
  // A window that already reset is not projected.
  assert.deepEqual(codexForecast([{ t: now - 9 * H, primary: { used: 90, minutes: 300, resetsAt: now - H } }], now), []);
});

test("claudeForecast learns the spend that past hits took", () => {
  const now = Date.UTC(2026, 0, 5, 12);
  const hourly = new Map();
  const hour = (t) => Math.floor(t / H);
  const hits = [];
  for (const d of [1, 2, 3]) {
    const hitAt = now - d * 24 * H;
    for (let i = 0; i < 5; i++) hourly.set(hour(hitAt) - i, 10); // $50 in the 5 hours before each hit
    hits.push({ t: hitAt, kind: "session" });
  }
  hourly.set(hour(now) - 2, 10);
  hourly.set(hour(now) - 1, 10);
  hourly.set(hour(now), 15);
  const [f] = claudeForecast(hits, hourly, now);
  assert.equal(f.window, "5-hour");
  assert.equal(f.threshold, 50);
  assert.equal(f.used, 70);
  assert.equal(f.samples, 3);
  assert.equal(f.hitsBeforeReset, true);
  assert.ok(f.eta > now && f.eta < now + 2 * H);
  const items = forecastAttention([f], now);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "limit-forecast");
});

test("routeAround moves a provider to the end of roles that try it first", () => {
  const routing = {
    roles: {
      review: { chain: [["claude", "sonnet"], ["codex", null]] },
      qa: { chain: [["codex", null], ["claude", "sonnet"]] },
      solo: { chain: [["claude", null]] },
    },
  };
  const { config, changed } = routeAround(routing, "claude");
  assert.deepEqual(changed, [{ role: "review", from: "claude", to: "codex" }]);
  assert.deepEqual(config.roles.review, [
    { provider: "codex", model: null },
    { provider: "claude", model: "sonnet" },
  ]);
  assert.equal(config.roles.qa, undefined);
});

test("routeAround keeps an OpenCode fallback behind the next healthy subscription", () => {
  const routing = { roles: { review: { chain: [["claude", null], ["opencode", "m"], ["codex", null]] } } };
  const { config, changed } = routeAround(routing, "claude");
  assert.deepEqual(changed, [{ role: "review", from: "claude", to: "codex" }]);
  assert.deepEqual(config.roles.review.map((s) => s.provider), ["codex", "opencode", "claude"]);
});

// ---- notifications ----
test("pickNew sends only new items of switched-on kinds", () => {
  const s = normalize({});
  const items = [
    { id: "1", severity: "action", title: "Waiting for your answer" },
    { id: "2", severity: "warn", title: "Last run failed" },
    { id: "3", severity: "info", kind: "limit-forecast", title: "Codex weekly limit expected" },
  ];
  assert.deepEqual(pickNew(items, new Set(), s).map((x) => x.id), ["1", "3"]);
  assert.deepEqual(pickNew(items, new Set(["1"]), s).map((x) => x.id), ["3"]);
  assert.deepEqual(pickNew(items, new Set(), normalize({ notify: { problems: true, forecasts: false } })).map((x) => x.id), ["1", "2"]);
});

test("desktopCommand passes text as data on every platform", () => {
  const evil = "'; rm -rf / #\"$(x)";
  const w = desktopCommand(evil, "b", "win32");
  assert.equal(w.env.MC_TITLE, evil);
  assert.ok(!w.args.join(" ").includes("rm -rf"));
  const m = desktopCommand(evil, "b", "darwin");
  assert.equal(m.args.at(-2), evil);
  assert.ok(!m.args.slice(0, -2).join(" ").includes("rm -rf"));
  const l = desktopCommand(evil, "b", "linux");
  assert.equal(l.cmd, "notify-send");
  assert.equal(l.args[1], evil);
});

test("send posts only the title off the machine", async () => {
  const posts = [];
  const settings = normalize({ notify: { desktop: false, ntfyUrl: "https://ntfy.sh/topic", webhookUrl: "https://hooks.example.com/x" } });
  const item = { id: "1", severity: "action", title: "Waiting for your answer", detail: "secret question · my-repo" };
  const r = await send(item, settings, { poster: async (url, body) => (posts.push([url, body]), true) });
  assert.deepEqual(r, { ntfy: true, webhook: true });
  assert.equal(posts.length, 2);
  for (const [, body] of posts) assert.ok(!body.includes("secret"));
  assert.equal(remoteText(item), "Needs you: Waiting for your answer");
});

test("startNotifier skips what was open at start, then sends new items once", async () => {
  let items = [{ id: "old", severity: "action", title: "a" }];
  const sent = [];
  const n = startNotifier({ getItems: async () => items, getSettings: () => normalize({}), intervalMs: 1e9, sender: async (x) => (sent.push(x.id), {}) });
  await n.tick();
  items = [...items, { id: "new", severity: "action", title: "b" }];
  await n.tick();
  await n.tick();
  n.stop();
  assert.deepEqual(sent, ["new"]);
});

// ---- settings ----
test("settings validate URLs, merge updates and mask secrets", () => {
  const home = tmp();
  process.env.MISSION_SETTINGS_FILE = join(home, "s.json");
  try {
    assert.equal(loadSettings(home).readMessages, false);
    assert.throws(() => saveSettings(home, { notify: { webhookUrl: "http://evil.example.com" } }), /https/);
    const s = saveSettings(home, { readMessages: true, notify: { webhookUrl: "https://hooks.slack.com/services/T000/B000/SECRET" } });
    assert.equal(s.readMessages, true);
    assert.equal(s.notify.desktop, true);
    assert.ok(!JSON.stringify(publicSettings(s)).includes("SECRET"));
    assert.equal(saveSettings(home, { autoRoute: true }).readMessages, true);
  } finally {
    delete process.env.MISSION_SETTINGS_FILE;
  }
});

// ---- rules ----
test("applyRule writes one line in a marked block and undo removes it", () => {
  const home = tmp();
  process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
  try {
    const file = join(home, ".claude", "CLAUDE.md");
    fs.mkdirSync(join(home, ".claude"), { recursive: true });
    fs.writeFileSync(file, "# Mine\n\nKeep this.\n");
    const targets = ruleTargets(home, null);
    assert.deepEqual(targets.map((t) => t.id), ["claude", "codex"]);
    applyRule(home, { id: "0123456789ab", target: "claude", text: "Use pnpm, not npm." }, targets);
    const text = fs.readFileSync(file, "utf8");
    assert.ok(text.startsWith("# Mine\n\nKeep this.\n"));
    assert.ok(text.includes(LEARNED_BLOCK.start) && text.includes("- Use pnpm, not npm."));
    assert.throws(() => applyRule(home, { id: "0123456789ab", target: "claude", text: "again" }, targets), /already/);
    assert.throws(() => applyRule(home, { id: "zz", target: "claude", text: "Use pnpm." }, targets), /Unknown/);
    assert.throws(() => applyRule(home, { id: "0123456789ac", target: "../x", text: "Use pnpm." }, targets), /Pick/);
    undoRule(home, "0123456789ab");
    assert.equal(fs.readFileSync(file, "utf8"), "# Mine\n\nKeep this.\n");
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

// ---- generic skill tips ----
import { sessionHints, skillForCategory, facets } from "./hints.mjs";
test("skill tips fall back to any installed skill that does the job", () => {
  const installed = [
    { name: "code-review", description: "Review the current diff for bugs" },
    { name: "sql-helper", description: "Write and check database migrations and SQL queries" },
    { name: "pdf", description: "Work with PDF files" },
  ];
  assert.equal(skillForCategory("review", installed), "code-review");
  assert.equal(skillForCategory("db", installed), "sql-helper");
  assert.equal(skillForCategory("plan", installed), null);
  const f = { edits: 4, docs: 0, db: 2, commits: 1, pushes: 0, prs: 0, tests: 1, review: 0, plan: 0, used: [], coverage: "full", reviewAfterEdit: false };
  const hints = sessionHints({ facets: f, installed, sessionKey: "k" });
  assert.deepEqual(hints.map((h) => h.skill).sort(), ["code-review", "sql-helper"]);
  // Using the skill silences its tip.
  const used = sessionHints({ facets: { ...f, used: ["sql-helper"] }, installed, sessionKey: "k" });
  assert.ok(!used.some((h) => h.skill === "sql-helper"));
  // A review skill call counts as a review after the last edit.
  const fx = facets([
    { t: 1, tool: "Edit", input: { file_path: "a.ts" }, ok: true },
    { t: 2, tool: "Skill", input: { skill: "code-review" }, ok: true },
  ]);
  assert.equal(fx.reviewAfterEdit, true);
});

test("routeAround keeps an OpenCode step's own provider", () => {
  const routing = { codex_model: null, opencode_model: "m", roles: { qa: { chain: [["claude", "sonnet"], ["opencode", "big-pickle", "opencode"]] } } };
  const fromRouting = routeAround(routing, "claude").config.roles.qa;
  assert.deepEqual(fromRouting, [{ provider: "opencode", model: "big-pickle", opencode_provider: "opencode" }, { provider: "claude", model: "sonnet" }]);
  const saved = { roles: { qa: [{ provider: "claude", model: "sonnet" }, { provider: "opencode", model: "big-pickle", opencode_provider: "opencode" }] } };
  assert.deepEqual(routeAround(routing, "claude", saved).config.roles.qa, fromRouting);
});
