// Home page and command palette logic (platform mode). Pure functions, no React, so node --test covers them.
// Sessions are /api/v1/sessions rows: { id, project_id, title, last_event_at, ended_at, ... } with ms epoch times.

export const RUNNING_WINDOW_MS = 10 * 60e3;

// Still going: not ended, and something happened within the window.
export function isRunning(session, now = Date.now(), windowMs = RUNNING_WINDOW_MS) {
  if (!session || session.ended_at != null) return false;
  const t = Number(session.last_event_at);
  return Number.isFinite(t) && now - t <= windowMs;
}

// The existing session view's key for an event-log session. Observed sessions are
// "obs-" + catalog key; the start event's source ref ("<key>|session") keeps the key unmangled.
export function catalogKey(session) {
  const ref = typeof session?.source_ref === "string" ? session.source_ref : "";
  if (ref.endsWith("|session") && ref.length > 8) return ref.slice(0, -8);
  return String(session?.id || "").replace(/^obs-/, "");
}

const newest = (a, b) => (Number(b.last_event_at) || 0) - (Number(a.last_event_at) || 0);

// Newest first (stable for ties), optionally one project only.
export function recentSessions(sessions = [], { project = "", limit = 8 } = {}) {
  return sessions
    .filter((s) => s && (!project || s.project_id === project))
    .map((s, i) => [s, i])
    .sort(([a, i], [b, j]) => newest(a, b) || i - j)
    .slice(0, Math.max(0, limit))
    .map(([s]) => s);
}

// Home's Projects section from /api/v1/projects rows ({ id, name, registered, last_activity_at, ... }):
// registered projects in full, then folders only seen in sessions, the first `limit` unless
// `showAll`. Both lists most recent activity first (stable; never-active last). `more` is how
// many seen-only folders are hidden.
export function splitProjects(projects = [], { limit = 5, showAll = false } = {}) {
  const sorted = (projects || [])
    .filter((p) => p?.id)
    .map((p, i) => [p, i])
    .sort(([a, i], [b, j]) => (Number(b.last_activity_at) || -Infinity) - (Number(a.last_activity_at) || -Infinity) || i - j)
    .map(([p]) => p);
  const registered = sorted.filter((p) => p.registered);
  const seen = sorted.filter((p) => !p.registered);
  const shown = showAll ? seen : seen.slice(0, Math.max(0, limit));
  return { registered, seen: shown, more: seen.length - shown.length };
}

// Project names by id, for session rows that only carry project_id. A registered project's
// `aliases` (folders folded into it, e.g. sessions recorded before it was added) map to its name.
export function projectNames(projects = []) {
  const names = new Map();
  for (const p of projects || []) if (p?.id && p.name) names.set(p.id, p.name);
  for (const p of projects || []) if (p?.registered && p.name) for (const a of p.aliases || []) if (a) names.set(a, p.name);
  return names;
}

// Every id the project list accounts for: its rows plus the aliases folded into them.
export function projectIds(projects = []) {
  const ids = new Set();
  for (const p of projects || []) {
    if (!p?.id) continue;
    ids.add(p.id);
    for (const a of p.aliases || []) if (a) ids.add(a);
  }
  return ids;
}

// The project ids whose sessions and events belong to a scope: the project and its aliases.
// null = no scope (all projects).
export function scopeIds(projects = [], scope = "") {
  if (!scope) return null;
  const row = (projects || []).find((p) => p?.id === scope);
  return new Set([scope, ...((row?.aliases || []).filter(Boolean))]);
}

// Where a session was started, for people ("started_in" is mc | claude-code | t3 | other).
const STARTED_IN = { mc: "Mission Control", "claude-code": "Claude Code", t3: "T3 Code" };
export function startedInLabel(session) {
  return STARTED_IN[session?.started_in] || (session?.source_tool ? String(session.source_tool) : "Other");
}

// "Add as project" for a folder only seen in sessions: what to prefill in the folder field.
// /api/v1/projects gives seen folders a ~ path (inside home) or just the folder name; the add
// API takes a full or ~ path, so `complete` says whether the user only needs to confirm.
export function addPathFor(project) {
  const path = String(project?.path || "").trim();
  if (/^~([\\/]|$)/.test(path) || /^([A-Za-z]:[\\/]|[\\/])/.test(path)) return { value: path, complete: true };
  return { value: path || String(project?.name || ""), complete: false };
}

// ---- Live refresh (event stream) ----
export const SESSIONS_GAP_MS = 4000; // at most one stream-driven sessions refetch per 4 s
export const PROJECTS_MAX_AGE_MS = 30000; // other events refresh projects at most every 30 s

// How long to wait before a refetch so two refetches are at least `gapMs` apart (0 = now).
export function refetchDelay(lastAt, now, gapMs) {
  return lastAt == null ? 0 : Math.max(0, lastAt + gapMs - now);
}

// Whether a stream event should refresh the project list: a session started or ended, the
// event names a project not in the list yet, or the list is older than `maxAgeMs`.
// `knownIds` is null while the list has not loaded (its first fetch is on the way).
export function projectsNeedRefetch(event, knownIds, lastAt, now, maxAgeMs = PROJECTS_MAX_AGE_MS) {
  if (!event || typeof event !== "object") return false;
  if (event.type === "session.started" || event.type === "session.ended") return true;
  if (event.project && knownIds && !knownIds.has(event.project)) return true;
  return lastAt == null || now - lastAt >= maxAgeMs;
}

// The project Home is scoped to. Until the project list has loaded the stored id is unconfirmed,
// so Home shows all projects; once loaded, an id that is not a registered project is all too.
// `missing` says the stored id can be forgotten (the list loaded and it is really not there).
export function resolveScope(stored, projects) {
  if (!stored) return { scope: "", missing: false };
  if (!Array.isArray(projects)) return { scope: "", missing: false };
  const found = projects.some((p) => p?.registered && p.id === stored);
  return { scope: found ? stored : "", missing: !found };
}

// ---- Command palette ----
// DOM id for a command: stable across result changes, and distinct ids stay distinct
// (every character outside [A-Za-z0-9-], "_" included, becomes _<hex>_).
export const optionDomId = (id) => "palette-" + String(id).replace(/[^A-Za-z0-9-]/g, (c) => "_" + c.charCodeAt(0).toString(16) + "_");

// Ranked commands in sections by group, groups in order of their best match, commands keeping
// their rank inside a group. Returns [{ group, items }]; the flat order is the visual order.
export function groupCommands(commands = []) {
  const groups = new Map();
  for (const c of commands) {
    const g = c?.group || "";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(c);
  }
  return [...groups].map(([group, items]) => ({ group, items }));
}

// 0: label starts with the query, 1: a word in it does, 2: it contains it; -1: no match.
function score(label, q) {
  const s = String(label || "").toLowerCase();
  const at = s.indexOf(q);
  if (at < 0) return -1;
  if (at === 0) return 0;
  for (let i = at; i >= 0; i = s.indexOf(q, i + 1)) if (!/[\p{L}\p{N}]/u.test(s[i - 1])) return 1;
  return 2;
}

// Palette ranking: case-insensitive, prefix > word start > substring, stable within a rank.
// An empty query keeps every command in the given order. Matches `label`, then `keywords`
// (a lower rank than any label match).
export function rankCommands(commands = [], query = "", limit = 50) {
  const q = String(query || "").trim().toLowerCase();
  const n = Math.max(0, limit);
  if (!q) return commands.slice(0, n);
  const ranked = [];
  commands.forEach((c, i) => {
    let r = score(c?.label, q);
    if (r < 0 && c?.keywords) r = score(c.keywords, q) < 0 ? -1 : 3;
    if (r >= 0) ranked.push([r, i, c]);
  });
  return ranked
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .slice(0, n)
    .map(([, , c]) => c);
}
