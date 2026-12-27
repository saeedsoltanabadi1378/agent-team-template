// Server data layer for skill hints: cached installed-skill inventory,
// async incremental log scanner (Claude Code & Codex, with Claude subagent merge),
// and cross-session hint/candidate aggregation. Read-only.
import fs from "node:fs";
import { join, dirname, basename } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { inventory, userRoots, projectRoots, usesInLine, skillForRole } from "./skills.mjs";
import { WORKFLOW_MARKERS, actionsFromRows, buildWorkflow } from "./workflow.mjs";
import { claudeTitle, title } from "./sources.mjs";
import { dispatchLogPath, scoreRows } from "./team.mjs";
import { facets, sessionHints, aggregateHints, actionSteps, candidates, refineCandidates } from "./hints.mjs";
import { scanFile, prices as priceTable } from "./usage-data.mjs";
import { runMetrics, aggregate } from "./rightsize.mjs";
import { normalizeModel, tokens, add, emptyUsage } from "./usage.mjs";
import { isCorrection } from "./corrections.mjs";

const TTL_MS = 60 * 1000;
export const MAX_SESSIONS = 300;
const BYTE_CAP = 64 * 1024 * 1024;
const hash = (x) => createHash("sha256").update(x).digest("hex").slice(0, 20);
const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

function envKey(home) {
  return `${home}\0${process.env.CLAUDE_CONFIG_DIR || ""}\0${process.env.CODEX_HOME || ""}`;
}

function t3ProjectRoots(home) {
  const path = join(home, ".t3/userdata/statev2.sqlite");
  if (!fs.existsSync(path)) return [];
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const rows = db.prepare("select workspace_root from projection_projects").all();
    return [...new Set(rows.map((r) => r.workspace_root).filter((x) => typeof x === "string" && x))];
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

// ---- installedSkills(home, cwds) cached 60 s ----
const installedCache = new Map(); // key -> { at, list }
const hintsCache = new Map(); // key -> { at, result }
const inFlight = new Map(); // key -> { gen, promise }
let cacheGen = 0;

export function invalidateSkillCaches() {
  cacheGen++;
  installedCache.clear();
  hintsCache.clear();
}

export function installedSkills(home = homedir(), cwds = []) {
  const extra = Array.isArray(cwds) ? [...new Set(cwds.filter((x) => typeof x === "string" && x))].sort() : [];
  const key = envKey(home) + "\0" + extra.join("\0");
  const hit = installedCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.list;

  const allCwds = [...new Set([...extra, ...t3ProjectRoots(home)])];
  const roots = [...userRoots(home), ...projectRoots(allCwds)];
  const raw = inventory(roots);
  const byName = new Map();
  for (const s of raw) {
    const k = s.name.toLowerCase();
    if (!byName.has(k)) {
      byName.set(k, { id: s.id, name: s.name, description: s.description || "" });
    } else if (!byName.get(k).description && s.description) {
      byName.get(k).description = s.description;
    }
  }
  const list = [...byName.values()];
  if (installedCache.size > 32) installedCache.clear();
  installedCache.set(key, { at: Date.now(), list });
  return list;
}

// ---- Claude subagent sync reader for snapshot() ----
const subagentSyncCache = new Map(); // dir -> { sig, actions, typedSkills }

export function claudeSubagentActions(parentLogPath) {
  if (typeof parentLogPath !== "string" || !parentLogPath.endsWith(".jsonl")) {
    return { actions: [], typedSkills: [] };
  }
  const subDir = join(dirname(parentLogPath), basename(parentLogPath, ".jsonl"), "subagents");
  let entries;
  try {
    entries = fs.readdirSync(subDir, { withFileTypes: true });
  } catch {
    return { actions: [], typedSkills: [] };
  }
  const files = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
    const p = join(subDir, e.name);
    try {
      const st = fs.statSync(p);
      if (st.size <= 16 * 1024 * 1024) files.push({ path: p, size: st.size, mtimeMs: st.mtimeMs });
    } catch {}
  }
  if (!files.length) return { actions: [], typedSkills: [] };
  const sig = files.map((f) => `${f.path}:${f.size}:${f.mtimeMs}`).join("|");
  const hit = subagentSyncCache.get(subDir);
  if (hit && hit.sig === sig) return { actions: hit.actions, typedSkills: hit.typedSkills };

  const actions = [];
  const typedSkills = [];
  for (const f of files) {
    let text;
    try {
      text = fs.readFileSync(f.path, "utf8");
    } catch {
      continue;
    }
    const lines = text.split("\n");
    const rows = [];
    for (const l of lines) {
      if (WORKFLOW_MARKERS.some((m) => l.includes(m))) {
        const r = parse(l);
        if (r) rows.push(r);
      }
      if (l.includes("<command-name>")) {
        for (const u of usesInLine(l)) {
          if (u.how === "typed" && u.skill) typedSkills.push(u.skill);
        }
      }
    }
    for (const a of actionsFromRows(rows)) {
      a.sidechain = true;
      actions.push(a);
    }
  }
  if (subagentSyncCache.size > 64) subagentSyncCache.clear();
  subagentSyncCache.set(subDir, { sig, actions, typedSkills });
  return { actions, typedSkills };
}

// ---- Async incremental log scanner ----
const fileCache = new Map(); // path -> { size, offset, actions, pending: Map<id, index>, typedSkills, truncated, cwd, start, end, interrupts, userMsgs, corrections }
const exitCode = (text) => text.match(/(?:exit(?:_code"?|\s*code)|process exited with code)\W+(-?\d+)/i)?.[1];

function appendRows(hit, rows) {
  for (const r of rows) {
    const t = Date.parse(r.timestamp);
    if (!Number.isFinite(t)) continue;
    const a = r.payload || r.message || r;
    const sidechain = !!r.isSidechain;
    for (const b of Array.isArray(a.content) ? a.content : []) {
      if (b.type === "tool_use" && b.name) {
        const x = { t, tool: b.name, input: b.input || {}, ok: null, sidechain };
        const idx = hit.actions.push(x) - 1;
        if (b.id) hit.pending.set(b.id, idx);
      }
      if (b.type === "tool_result" && hit.pending.has(b.tool_use_id)) {
        const idx = hit.pending.get(b.tool_use_id);
        const x = hit.actions[idx];
        if (x) {
          const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content || "");
          x.ok = b.is_error ? false : /running in background with ID/.test(text) ? null : true;
          if (x.ok !== null) {
            x.resultAt = t;
            hit.pending.delete(b.tool_use_id);
          }
        }
      }
    }
    if ((a.type === "function_call" || a.type === "custom_tool_call") && a.name) {
      const input = parse(a.arguments) || (typeof a.input === "string" ? { cmd: a.input } : {});
      const x = { t, tool: a.name, input, ok: null };
      if (/^(shell|exec_command|shell_command|local_shell)$/.test(a.name)) {
        x.cmd = Array.isArray(input.command) ? input.command.join(" ") : input.cmd || input.command;
      }
      const idx = hit.actions.push(x) - 1;
      if (a.call_id) hit.pending.set(a.call_id, idx);
    }
    if ((a.type === "function_call_output" || a.type === "custom_tool_call_output") && hit.pending.has(a.call_id)) {
      const idx = hit.pending.get(a.call_id);
      const call = hit.actions[idx];
      if (call) {
        const text = typeof a.output === "string" ? a.output : JSON.stringify(a.output || "");
        const code = exitCode(text);
        call.ok = code ? code === "0" : !/^(?:error|failed)\b/i.test(text.trim());
        call.resultAt = t;
      }
      hit.pending.delete(a.call_id);
    }
  }
}

// Session-level signals that are not tool calls: working folder, first/last
// timestamp, user turns, interrupts, and short correction-like user messages.
// Correction text stays in this in-memory cache; the server serves it only
// when message reading is turned on in Settings.
const TS = /"timestamp":"([^"]{10,40})"/;
const CWD = /"cwd":"((?:[^"\\]|\\.){1,1024})"/;
function userText(r) {
  if (!r || r.isSidechain || r.isMeta) return null;
  if (r.type === "user" && r.message?.role === "user") {
    const c = r.message.content;
    if (typeof c === "string") return c;
    if (Array.isArray(c) && !c.some((b) => b?.type === "tool_result"))
      return c.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n") || null;
    return null;
  }
  const p = r.payload;
  if (r.type === "response_item" && p?.type === "message" && p.role === "user" && Array.isArray(p.content))
    return p.content.filter((b) => b?.type === "input_text" && typeof b.text === "string").map((b) => b.text).join("\n") || null;
  return null;
}
function readUserSignals(hit, line) {
  const ts = TS.exec(line);
  const t = ts ? Date.parse(ts[1]) : NaN;
  if (Number.isFinite(t)) {
    if (hit.start === null || t < hit.start) hit.start = t;
    if (hit.end === null || t > hit.end) hit.end = t;
  }
  if (!hit.cwd && line.includes('"cwd":"')) {
    const m = CWD.exec(line);
    if (m)
      try {
        hit.cwd = JSON.parse('"' + m[1] + '"');
      } catch {}
  }
  const claudeUser = line.includes('"type":"user"');
  if (claudeUser && line.includes('"text":"[Request interrupted by user')) {
    const r = parse(line);
    const c = r?.type === "user" && !r.isSidechain ? r.message?.content : null;
    if (Array.isArray(c) && c.some((b) => b?.type === "text" && /^\[Request interrupted by user/.test(b.text || "")) && Number.isFinite(t))
      hit.interrupts.push(t);
    return;
  }
  if (line.includes('"turn_aborted"') && line.includes('"interrupted"')) {
    if (Number.isFinite(t)) hit.interrupts.push(t);
    return;
  }
  if (!(claudeUser || (line.includes('"role":"user"') && line.includes('"input_text"')))) return;
  if (line.length > 200000) return;
  const text = userText(parse(line));
  if (typeof text !== "string" || !text.trim() || /^\s*</.test(text)) return;
  hit.userMsgs++;
  if (isCorrection(text) && hit.corrections.length < 200) hit.corrections.push({ t: Number.isFinite(t) ? t : 0, text: text.trim() });
}

export async function scanLogFile(path, size, budget) {
  let hit = fileCache.get(path);
  if (hit && hit.size === size && !hit.truncated) return hit;
  if (!hit || size < hit.size) {
    hit = { size: 0, offset: 0, actions: [], pending: new Map(), typedSkills: [], truncated: false, cwd: null, start: null, end: null, interrupts: [], userMsgs: 0, corrections: [] };
  }
  const isSub = /[\\/]subagents[\\/]/.test(path);
  const toRead = size - hit.offset;
  if (toRead <= 0) {
    hit.size = size;
    hit.truncated = false;
    fileCache.set(path, hit);
    return hit;
  }
  if (budget.remaining <= 0) {
    hit.truncated = true;
    fileCache.set(path, hit);
    return hit;
  }

  const chunkLen = Math.min(toRead, budget.remaining);
  budget.remaining -= chunkLen;
  const fh = await fs.promises.open(path, "r");
  try {
    const buf = Buffer.alloc(chunkLen);
    const { bytesRead } = await fh.read(buf, 0, chunkLen, hit.offset);
    const lastNl = buf.lastIndexOf(10, Math.max(0, bytesRead - 1));
    let end = 0;
    if (lastNl >= 0) {
      end = lastNl + 1;
    } else if (hit.offset + bytesRead >= size) {
      // At EOF without trailing newline: consume only if it is a complete JSON line.
      const tail = buf.toString("utf8", 0, bytesRead);
      if (parse(tail) !== null) end = bytesRead;
    }
    if (end > 0) {
      const text = buf.toString("utf8", 0, end);
      hit.offset += end;
      hit.size = hit.offset;

      const rows = [];
      for (const line of text.split("\n")) {
        if (!line) continue;
        if (!isSub) readUserSignals(hit, line);
        if (WORKFLOW_MARKERS.some((m) => line.includes(m))) {
          const r = parse(line);
          if (r) rows.push(r);
        }
        if (line.includes("<command-name>")) {
          for (const u of usesInLine(line)) {
            if (u.how === "typed" && u.skill) hit.typedSkills.push(u.skill);
          }
        }
      }
      if (rows.length) appendRows(hit, rows);
    }
    hit.truncated = hit.offset < size;
  } finally {
    await fh.close();
  }
  fileCache.set(path, hit);
  return hit;
}

export function readCodexTitles(home) {
  const out = new Map();
  const path = join(process.env.CODEX_HOME || join(home, ".codex"), "session_index.jsonl");
  if (!fs.existsSync(path)) return out;
  try {
    for (const line of fs.readFileSync(path, "utf8").split("\n")) {
      const r = parse(line);
      if (r?.id && r.thread_name) out.set(r.id, title(r.thread_name));
    }
  } catch {}
  return out;
}

export function discoverSessions(home, since, max = MAX_SESSIONS) {
  const claudeRoot = join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects");
  const codexRoot = join(process.env.CODEX_HOME || join(home, ".codex"), "sessions");
  const sessions = [];

  // Claude Code: <projects>/<proj>/<sessionId>.jsonl and <projects>/<proj>/<sessionId>/subagents/*.jsonl
  const claudeParents = new Map(); // "<projDir>\0<sessionId>" -> session record
  const claudeSubs = []; // { parentKey, path, size, mtimeMs }
  const walkClaude = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory() && depth < 4) {
        walkClaude(p, depth + 1);
      } else if (e.isFile() && e.name.endsWith(".jsonl")) {
        let st;
        try {
          st = fs.statSync(p);
        } catch {
          continue;
        }
        if (st.mtimeMs < since || st.size >= 512 * 1024 * 1024) continue;
        // Check if inside <proj>/<sessionId>/subagents/*.jsonl
        const norm = p.replaceAll("\\", "/");
        const subMatch = /^(.+)\/([^/]+)\/subagents\/[^/]+\.jsonl$/i.exec(norm);
        if (subMatch) {
          claudeSubs.push({
            parentKey: subMatch[1].toLowerCase() + "\0" + subMatch[2].toLowerCase(),
            path: p,
            size: st.size,
            mtimeMs: st.mtimeMs,
          });
        } else {
          const parentKey = dirname(p).replaceAll("\\", "/").toLowerCase() + "\0" + basename(p, ".jsonl").toLowerCase();
          const rec = {
            source: "Claude Code",
            path: p,
            key: hash(p),
            size: st.size,
            mtimeMs: st.mtimeMs,
            subagents: [],
          };
          claudeParents.set(parentKey, rec);
          sessions.push(rec);
        }
      }
    }
  };
  walkClaude(claudeRoot, 0);

  for (const sub of claudeSubs) {
    const parent = claudeParents.get(sub.parentKey);
    if (parent) {
      parent.subagents.push(sub);
      if (sub.mtimeMs > parent.mtimeMs) parent.mtimeMs = sub.mtimeMs;
    }
  }

  // Codex: <sessions>/.../*.jsonl
  const walkCodex = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory() && depth < 5) {
        walkCodex(p, depth + 1);
      } else if (e.isFile() && e.name.endsWith(".jsonl")) {
        let st;
        try {
          st = fs.statSync(p);
        } catch {
          continue;
        }
        if (st.mtimeMs < since || st.size >= 512 * 1024 * 1024) continue;
        sessions.push({
          source: "Codex",
          path: p,
          key: hash(p),
          size: st.size,
          mtimeMs: st.mtimeMs,
          subagents: [],
        });
      }
    }
  };
  walkCodex(codexRoot, 0);

  sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return sessions.slice(0, max);
}

function advisorUsedInWindow(home, since) {
  const used = new Set();
  const path = dispatchLogPath(home);
  if (!path || !fs.existsSync(path)) return used;
  try {
    const rows = scoreRows(fs.readFileSync(path, "utf8"), 20000);
    for (const r of rows) {
      if (r.t < since) continue;
      const sk = skillForRole(r.role);
      if (sk) used.add(sk);
    }
  } catch {}
  return used;
}

// ---- skillHints(home) cached 60 s, coalesced per home ----
export async function skillHints(home = homedir(), days = Number(process.env.MISSION_SKILL_DAYS) || 90) {
  const key = envKey(home) + "\0" + days;
  const hit = hintsCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.result;

  while (inFlight.has(key)) {
    const cur = inFlight.get(key);
    if (cur.gen === cacheGen) return cur.promise;
    try {
      await cur.promise;
    } catch {}
    const refreshed = hintsCache.get(key);
    if (refreshed && Date.now() - refreshed.at < TTL_MS) return refreshed.result;
  }

  const gen = cacheGen;
  const task = (async () => {
    const since = Date.now() - days * 864e5;
    const installed = installedSkills(home);
    const sessions = discoverSessions(home, since);
    const codexNames = readCodexTitles(home);
    const advisorUsed = advisorUsedInWindow(home, since);
    const budget = { remaining: BYTE_CAP };

    const perSession = [];
    const activePaths = new Set();
    let pending = 0;
    for (const s of sessions) {
      activePaths.add(s.path);
      for (const sub of s.subagents) activePaths.add(sub.path);
      let main;
      try {
        main = await scanLogFile(s.path, s.size, budget);
      } catch {
        continue;
      }
      const actions = main.actions.slice();
      const typedSkills = main.typedSkills.slice();
      let truncated = !!main.truncated;

      for (const sub of s.subagents) {
        try {
          const subRes = await scanLogFile(sub.path, sub.size, budget);
          for (const a of subRes.actions) actions.push({ ...a, sidechain: true });
          typedSkills.push(...subRes.typedSkills);
          if (subRes.truncated) truncated = true;
        } catch {}
      }
      actions.sort((a, b) => (a?.t || 0) - (b?.t || 0));

      let label = null;
      try {
        if (s.source === "Claude Code") {
          label = claudeTitle(s.path, s.size, s.mtimeMs);
        } else {
          const ref = basename(s.path).match(/[a-f0-9-]{32,36}(?=\.jsonl$)/i)?.[0];
          label = (ref && codexNames.get(ref)) || null;
        }
      } catch {}

      if (truncated) pending++;
      const f = facets(actions, { source: s.source, typedSkills });
      if (truncated) f.coverage = "partial";
      const wf = buildWorkflow(actions, { coordinator: s.source });
      const hints = sessionHints({ facets: f, workflow: wf, source: s.source, installed });

      // Shell commands plus skill, subagent and connector (MCP) calls, in order.
      const verbs = [];
      for (const a of actions) verbs.push(...actionSteps(a));

      perSession.push({
        key: s.key,
        title: label,
        source: s.source,
        facets: f,
        hints,
        verbs,
      });

      // Yield between sessions so the HTTP server stays responsive during large scans
      await new Promise((r) => setImmediate(r));
    }

    // Evict only stale fileCache entries not in the current discovered set
    if (fileCache.size > 1200) {
      for (const p of fileCache.keys()) {
        if (!activePaths.has(p)) fileCache.delete(p);
      }
    }

    const items = aggregateHints(perSession, installed, { days, advisorUsed, scanComplete: pending === 0 });
    const installedSet = new Set(installed.map((s) => s.name.toLowerCase()));
    const mined = candidates(perSession, { limit: 80 });
    const refined = refineCandidates(mined, installed);
    const mark = (c) => {
      const draftName = (c.draft?.name || c.name || "").toLowerCase();
      return installedSet.has(draftName) ? { ...c, installed: true } : c;
    };
    const cands = refined.candidates.map(mark);
    const result = {
      days,
      sessions: perSession.length,
      items,
      candidates: cands,
      // Suggestions an installed skill already seems to cover, and counts of what was filtered out.
      covered: refined.covered,
      filtered: refined.hidden,
      // Step patterns only (no session titles), used for AI skill ideas.
      patterns: mined.slice(0, 30).map((c) => ({ steps: c.steps, sessions: c.sessions, occurrences: c.occurrences })),
      scan: { complete: pending === 0, pending },
    };
    if (gen === cacheGen) {
      if (hintsCache.size > 16) hintsCache.clear();
      // While logs are only partly read (byte cap per refresh), expire the cache
      // quickly and keep reading in the background until every session is in.
      hintsCache.set(key, { at: pending ? Date.now() - TTL_MS + 2000 : Date.now(), result });
      if (pending) setTimeout(() => skillHints(home, days).catch(() => {}), 50).unref?.();
    }
    return result;
  })();

  const entry = { gen, promise: task };
  inFlight.set(key, entry);
  try {
    return await task;
  } finally {
    if (inFlight.get(key) === entry) inFlight.delete(key);
  }
}

// ---- modelRightsize(home, days) cached 60 s ----
// Per run (main session log or subagent log): work done (edits, files, tool
// calls) and tokens by model, then rightsize.mjs flags light work on top-tier models.
const DAY_MS = 864e5;
const rightsizeCache = new Map(); // key -> { at, promise }

function usageInWindow(path, host, since) {
  const f = scanFile(path, host);
  if (!f) return null;
  const byModel = new Map();
  for (const b of f.buckets.values()) {
    if (b.day * DAY_MS < since - DAY_MS) continue;
    const m = normalizeModel(b.model);
    if (!m) continue;
    add(byModel.get(m) || byModel.set(m, emptyUsage()).get(m), b);
  }
  let best = null;
  for (const [model, usage] of byModel) if (!best || tokens(usage) > tokens(best.usage)) best = { model, usage };
  return best;
}

export function agentTypeOf(subPath) {
  try {
    const meta = JSON.parse(fs.readFileSync(subPath.replace(/\.jsonl$/i, ".meta.json"), "utf8"));
    const t = typeof meta?.agentType === "string" ? meta.agentType.trim() : "";
    return /^[\w.:-]{1,64}$/.test(t) ? t : null;
  } catch {
    return null;
  }
}

export function modelRightsize(home = homedir(), days = 30) {
  const key = envKey(home) + "\0" + days;
  const hit = rightsizeCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const promise = (async () => {
    const since = Date.now() - days * DAY_MS;
    const sessions = discoverSessions(home, since);
    const codexNames = readCodexTitles(home);
    const budget = { remaining: BYTE_CAP };
    const { prices: table } = priceTable(home);
    const runs = [];
    let pending = 0;
    for (const s of sessions) {
      const host = s.source === "Claude Code" ? "claude" : "codex";
      let main;
      try {
        main = await scanLogFile(s.path, s.size, budget);
      } catch {
        continue;
      }
      if (main.truncated) {
        pending++;
        continue;
      }
      let label = null;
      try {
        if (s.source === "Claude Code") label = claudeTitle(s.path, s.size, s.mtimeMs);
        else {
          const ref = basename(s.path).match(/[a-f0-9-]{32,36}(?=\.jsonl$)/i)?.[0];
          label = (ref && codexNames.get(ref)) || null;
        }
      } catch {}
      const u = usageInWindow(s.path, host, since);
      if (u) runs.push({ kind: "main", key: s.key, title: label, source: s.source, model: u.model, usage: u.usage, metrics: runMetrics(main.actions) });
      for (const sub of s.subagents) {
        try {
          const r = await scanLogFile(sub.path, sub.size, budget);
          if (r.truncated) continue;
          const su = usageInWindow(sub.path, "claude", since);
          if (su)
            runs.push({
              kind: "subagent",
              key: hash(sub.path),
              parentKey: s.key,
              title: label,
              source: s.source,
              agentType: agentTypeOf(sub.path),
              model: su.model,
              usage: su.usage,
              metrics: runMetrics(r.actions),
            });
        } catch {}
      }
      await new Promise((r) => setImmediate(r));
    }
    return { days, sessions: sessions.length, scan: { complete: pending === 0, pending }, ...aggregate(runs, table) };
  })();
  rightsizeCache.set(key, { at: Date.now(), promise });
  // While logs are still being read, let the next request start a fresh pass soon.
  promise.then(
    (r) => {
      if (!r.scan.complete) rightsizeCache.set(key, { at: Date.now() - TTL_MS + 4000, promise });
    },
    () => rightsizeCache.delete(key),
  );
  return promise;
}
