// Claude Code keeps each subagent's transcript next to the parent log:
//   <project>/<session>.jsonl  and  <project>/<session>/subagents/agent-<id>.jsonl (+ .meta.json)
// This reads those transcripts into the same internal events sources.mjs produces, tagged with
// the subagent's own id, type and description, so the event log shows who did what.
// Read-only; a file over 4 MiB is read from its tail; past 200 transcripts the oldest are skipped. Cached by size and mtime.
import fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { jsonEvents, providers, redact, SUBAGENT_FILE_RE } from "../sources.mjs";

const TAIL = 4 * 1024 * 1024; // a transcript larger than this is read from its last 4 MiB
const MAX_FILES = 200; // the newest transcripts by modified time
const MAX_CACHE = 400; // least recently used transcripts are dropped past this
const cache = new Map(); // transcript path -> { sig, events }, oldest use first
const ID_RE = SUBAGENT_FILE_RE; // the shared name rule (sources.mjs)
const short = (x, n) => (typeof x === "string" && x.trim() ? x.trim().slice(0, n) : null);

function readMeta(path) {
  try {
    const m = JSON.parse(fs.readFileSync(path, "utf8"));
    return m && typeof m === "object" ? m : {};
  } catch {
    return {};
  }
}

// The whole file, or for a very large one its tail (from the first full line).
function readText(path, size) {
  if (size <= TAIL) return fs.readFileSync(path, "utf8");
  const fd = fs.openSync(path, "r");
  try {
    const buf = Buffer.alloc(TAIL);
    const n = fs.readSync(fd, buf, 0, TAIL, size - TAIL);
    const text = buf.subarray(0, n).toString("utf8");
    return text.slice(text.indexOf("\n") + 1);
  } finally {
    fs.closeSync(fd);
  }
}

function readTranscript(path, id, meta, mainId, size) {
  const rows = [];
  for (const line of readText(path, size).split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {}
  }
  const agentId = "agent-" + id;
  const agentType = short(meta.agentType, 64) || "subagent";
  const agentName = short(redact(meta.description, 120), 120);
  // A nested subagent names its parent (without the agent- prefix); depth 1 hangs off the session.
  const parent = typeof meta.parentAgentId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(meta.parentAgentId) ? "agent-" + meta.parentAgentId : mainId;
  const events = jsonEvents(providers[0], rows, agentId)
    .filter((e) => e && Number.isFinite(e.timestamp))
    .map((e) => ({
      ...e,
      agentId,
      agentType,
      ...(agentName ? { agentName } : {}),
      ...(parent ? { parentAgentId: parent } : {}),
      ...(!e.model && short(meta.model, 80) ? { model: short(meta.model, 80) } : {}),
      subLog: agentId,
    }));
  if (events.length && meta.finished === true) {
    const last = events.reduce((m, e) => Math.max(m, e.timestamp), 0);
    events.push({ type: "agent_end", timestamp: last, agentId, agentType, subLog: agentId, ...(parent ? { parentAgentId: parent } : {}) });
  }
  return events;
}

// logPath: the parent session's .jsonl; mainId: the parent's agent id (its session id).
export function claudeSubagentEvents(logPath, mainId = null) {
  if (typeof logPath !== "string" || !logPath.endsWith(".jsonl")) return [];
  const dir = join(dirname(logPath), basename(logPath, ".jsonl"), "subagents");
  let files;
  try {
    files = fs
      .readdirSync(dir)
      .filter((n) => ID_RE.test(n))
      .map((name) => {
        try {
          return { name, path: join(dir, name), st: fs.statSync(join(dir, name)) };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)
      .slice(0, MAX_FILES);
  } catch {
    return [];
  }
  const out = [];
  for (const { name, path, st } of files) {
    const metaPath = path.slice(0, -".jsonl".length) + ".meta.json";
    try {
      let mt = 0;
      try {
        mt = fs.statSync(metaPath).mtimeMs;
      } catch {}
      const sig = `${st.size}:${st.mtimeMs}:${mt}:${mainId}`;
      const hit = cache.get(path);
      if (hit && hit.sig === sig) {
        cache.delete(path);
        cache.set(path, hit);
        out.push(...hit.events);
        continue;
      }
      const events = readTranscript(path, name.match(ID_RE)[1], readMeta(metaPath), mainId, st.size);
      cache.delete(path);
      cache.set(path, { sig, events });
      while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
      out.push(...events);
    } catch {}
  }
  return out;
}
