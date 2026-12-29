// Home page and command palette logic (platform mode).
import test from "node:test";
import assert from "node:assert/strict";
import {
  isRunning,
  catalogKey,
  recentSessions,
  splitProjects,
  projectNames,
  rankCommands,
  refetchDelay,
  projectsNeedRefetch,
  resolveScope,
  optionDomId,
  groupCommands,
  RUNNING_WINDOW_MS,
  SESSIONS_GAP_MS,
  PROJECTS_MAX_AGE_MS,
} from "./home-data.mjs";

const NOW = 1_800_000_000_000;
const MIN = 60e3;
const s = (id, project_id, ago, extra = {}) => ({ id, project_id, title: id, last_event_at: NOW - ago * MIN, ended_at: null, ...extra });

test("isRunning: open sessions with an event inside the window (10 minutes by default)", () => {
  assert.equal(RUNNING_WINDOW_MS, 10 * MIN);
  assert.equal(isRunning(s("a", "p", 0), NOW), true);
  assert.equal(isRunning(s("a", "p", 10), NOW), true, "the window edge counts");
  assert.equal(isRunning(s("a", "p", 11), NOW), false);
  assert.equal(isRunning(s("a", "p", 1, { ended_at: NOW - MIN }), NOW), false, "ended sessions never run");
  assert.equal(isRunning(s("a", "p", 20), NOW, 30 * MIN), true, "custom window");
  assert.equal(isRunning({ id: "a", last_event_at: null, ended_at: null }, NOW), false);
  assert.equal(isRunning(null, NOW), false);
});

test("catalogKey: source ref first, else the id without its obs- prefix", () => {
  assert.equal(catalogKey({ id: "obs-T3:abc", source_ref: "T3:abc|session" }), "T3:abc");
  assert.equal(catalogKey({ id: "obs-claude_x_y", source_ref: "claude x/y|session" }), "claude x/y", "ref keeps characters the id replaced");
  assert.equal(catalogKey({ id: "obs-codex:123", source_ref: null }), "codex:123");
  assert.equal(catalogKey({ id: "native-1" }), "native-1");
  assert.equal(catalogKey({ id: "obs-a", source_ref: "|session" }), "a", "an empty ref is ignored");
});

test("recentSessions: newest first, stable ties, project filter and limit", () => {
  const rows = [s("old", "p1", 30), s("tie1", "p2", 5), s("new", "p1", 1), s("tie2", "p1", 5)];
  assert.deepEqual(recentSessions(rows).map((x) => x.id), ["new", "tie1", "tie2", "old"]);
  assert.deepEqual(recentSessions(rows, { project: "p1" }).map((x) => x.id), ["new", "tie2", "old"]);
  assert.deepEqual(recentSessions(rows, { limit: 2 }).map((x) => x.id), ["new", "tie1"]);
  assert.deepEqual(recentSessions(rows, { project: "nope" }), []);
  assert.deepEqual(recentSessions([]), []);
  assert.equal(rows[0].id, "old", "input is not reordered");
});

// /api/v1/projects rows.
const proj = (id, registered, ago, extra = {}) => ({ id, name: id.toUpperCase(), registered, last_activity_at: ago == null ? null : NOW - ago * MIN, session_count: 1, running_count: 0, ...extra });

test("splitProjects: registered in full, seen-only folders capped at 5 by recent activity", () => {
  const rows = [proj("r-idle", true, null), proj("s1", false, 1), proj("r-old", true, 90), proj("s2", false, 2), proj("s3", false, 3), proj("s4", false, 4), proj("r-new", true, 0), proj("s5", false, 5), proj("s6", false, 6), proj("s7", false, 7)];
  const { registered, seen, more } = splitProjects(rows);
  assert.deepEqual(registered.map((p) => p.id), ["r-new", "r-old", "r-idle"], "never-active registered projects last");
  assert.deepEqual(seen.map((p) => p.id), ["s1", "s2", "s3", "s4", "s5"]);
  assert.equal(more, 2);
  const all = splitProjects(rows, { showAll: true });
  assert.deepEqual(all.seen.map((p) => p.id), ["s1", "s2", "s3", "s4", "s5", "s6", "s7"]);
  assert.equal(all.more, 0);
  assert.equal(splitProjects(rows, { limit: 0 }).more, 7);
  assert.equal(rows[0].id, "r-idle", "input is not reordered");
});

test("splitProjects: stable for equal activity; empty and missing input", () => {
  const rows = [proj("b", false, 3), proj("a", false, 3), proj("c", true, null), proj("d", true, null), { name: "no id" }];
  const out = splitProjects(rows);
  assert.deepEqual(out.seen.map((p) => p.id), ["b", "a"]);
  assert.deepEqual(out.registered.map((p) => p.id), ["c", "d"]);
  assert.equal(out.more, 0);
  assert.deepEqual(splitProjects([]), { registered: [], seen: [], more: 0 });
  assert.deepEqual(splitProjects(undefined), { registered: [], seen: [], more: 0 });
});

test("projectNames: id to name for every project with a name", () => {
  const names = projectNames([proj("a", true, 1), proj("b", false, 2), { id: "c", name: "" }, null]);
  assert.deepEqual([...names], [["a", "A"], ["b", "B"]]);
  assert.equal(projectNames(undefined).size, 0);
});

test("rankCommands: prefix beats word start beats substring, case-insensitive and stable", () => {
  const cmds = ["Sessions", "Find session…", "Go to Projects", "Obsessions", "Settings", "Recent: session cleanup", "Models"].map((label) => ({ label }));
  assert.deepEqual(rankCommands(cmds, "SESS").map((c) => c.label), ["Sessions", "Find session…", "Recent: session cleanup", "Obsessions"]);
  assert.deepEqual(rankCommands(cmds, "  proj ").map((c) => c.label), ["Go to Projects"], "query is trimmed");
  assert.deepEqual(rankCommands(cmds, "zzz"), []);
});

test("rankCommands: empty query keeps the given order; limit applies; keywords rank last", () => {
  const cmds = [{ label: "Home" }, { label: "Report" }, { label: "Settings", keywords: "preferences notifications" }, { label: "Preferred models" }];
  assert.deepEqual(rankCommands(cmds, ""), cmds);
  assert.deepEqual(rankCommands(cmds, "   ", 2), cmds.slice(0, 2));
  assert.deepEqual(rankCommands(cmds, "pref").map((c) => c.label), ["Preferred models", "Settings"]);
  assert.deepEqual(rankCommands(cmds, "o", 1).map((c) => c.label), ["Home"], "substring matches, then the limit");
  assert.deepEqual(rankCommands(cmds, "x", 0), []);
});

test("refetchDelay: refetches stay at least the gap apart", () => {
  assert.equal(SESSIONS_GAP_MS, 4000);
  assert.equal(refetchDelay(null, NOW, 4000), 0, "never fetched: now");
  assert.equal(refetchDelay(NOW - 1000, NOW, 4000), 3000);
  assert.equal(refetchDelay(NOW - 4000, NOW, 4000), 0);
  assert.equal(refetchDelay(NOW - 60000, NOW, 4000), 0);
});

test("projectsNeedRefetch: session start/end, an unknown project, or a list older than 30 s", () => {
  const known = new Set(["p1"]);
  const fresh = NOW - 1000;
  assert.equal(PROJECTS_MAX_AGE_MS, 30000);
  assert.equal(projectsNeedRefetch({ type: "session.started", project: "p1" }, known, fresh, NOW), true);
  assert.equal(projectsNeedRefetch({ type: "session.ended", project: "p1" }, known, fresh, NOW), true);
  assert.equal(projectsNeedRefetch({ type: "tool.call", project: "p2" }, known, fresh, NOW), true, "a project not in the list");
  assert.equal(projectsNeedRefetch({ type: "tool.call", project: "p1" }, known, fresh, NOW), false);
  assert.equal(projectsNeedRefetch({ type: "tool.call", project: "p1" }, known, NOW - 30000, NOW), true, "stale list");
  assert.equal(projectsNeedRefetch({ type: "tool.call", project: "p1" }, known, null, NOW), true, "never loaded");
  assert.equal(projectsNeedRefetch({ type: "tool.call" }, known, fresh, NOW), false, "no project");
  assert.equal(projectsNeedRefetch({ type: "tool.call", project: "p2" }, null, fresh, NOW), false, "list still loading: no unknown-project rule");
  assert.equal(projectsNeedRefetch({ type: "session.started", project: "p2" }, null, fresh, NOW), true);
  assert.equal(projectsNeedRefetch(null, known, fresh, NOW), false);
  assert.equal(projectsNeedRefetch("x", known, fresh, NOW), false);
});

test("resolveScope: an unconfirmed stored id means all projects; forget it only when really missing", () => {
  const list = [{ id: "a", registered: true }, { id: "seen", registered: false }];
  assert.deepEqual(resolveScope("", list), { scope: "", missing: false });
  assert.deepEqual(resolveScope("a", null), { scope: "", missing: false }, "list not loaded (or failed)");
  assert.deepEqual(resolveScope("a", list), { scope: "a", missing: false });
  assert.deepEqual(resolveScope("gone", list), { scope: "", missing: true });
  assert.deepEqual(resolveScope("seen", list), { scope: "", missing: true }, "seen-only folders can't be a scope");
  assert.deepEqual(resolveScope("a", []), { scope: "", missing: true });
});

test("optionDomId: stable, valid and distinct for distinct command ids", () => {
  assert.equal(optionDomId("view:home"), "palette-view_3a_home");
  assert.equal(optionDomId("view:home"), optionDomId("view:home"));
  assert.match(optionDomId("session:T3 x/y|z"), /^palette-[A-Za-z0-9_-]+$/);
  assert.notEqual(optionDomId("a:b"), optionDomId("a_b"));
  assert.notEqual(optionDomId("a_3a_b"), optionDomId("a:b"));
});

test("groupCommands: sections in order of their best match, rank kept inside each", () => {
  const ranked = [
    { id: "1", group: "Go to" },
    { id: "2", group: "Projects" },
    { id: "3", group: "Go to" },
    { id: "4", group: "Recent sessions" },
    { id: "5", group: "Projects" },
  ];
  const out = groupCommands(ranked);
  assert.deepEqual(out.map((g) => [g.group, g.items.map((c) => c.id)]), [
    ["Go to", ["1", "3"]],
    ["Projects", ["2", "5"]],
    ["Recent sessions", ["4"]],
  ]);
  assert.deepEqual(groupCommands([]), []);
});
