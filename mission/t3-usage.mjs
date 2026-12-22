// Maps T3 threads to provider-native sessions and reads the per-turn token usage
// T3 records itself. Reads IDs and counters only, never message text.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NATIVE_IN_ID = /native-thread:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const MODEL = /^[\w.:/@-]{1,80}$/;
const MAX_IDS = 2000;

const PROVIDERS = { claudeagent: "claude", claude: "claude", claudecode: "claude", codex: "codex",
  antigravity: "antigravity", opencode: "opencode" };

export function normalizeProvider(value) {
  const key = String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return PROVIDERS[key] ?? (key.slice(0, 40) || null);
}

const ms = (value) => {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(n) ? n : null;
};
const count = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};
const idList = (threadIds) => JSON.stringify(
  [...new Set((Array.isArray(threadIds) ? threadIds : []).filter(id => typeof id === "string" && id))].slice(0, MAX_IDS),
);

// Older or newer T3 schemas may lack a table or column: return nothing, like the other adapters.
function rows(db, sql, ...params) {
  try {
    return db.prepare(sql).all(...params);
  } catch (error) {
    if (/no such (table|column)/i.test(String(error?.message))) return [];
    throw error;
  }
}

/**
 * Provider-native sessions behind T3 threads.
 * Sources: provider_threads.payload_json.nativeThreadRef.nativeId, run_attempts.payload_json.nativeThreadId,
 * and a `...native-thread:<uuid>` suffix in provider_thread_id.
 * @returns {{ threadId: string, provider: string, sessionId: string }[]}
 */
export function t3NativeSessions(db, threadIds) {
  const ids = idList(threadIds);
  if (ids === "[]") return [];
  const found = [
    ...rows(db, `
      select thread_id threadId, coalesce(provider, driver) provider, provider_thread_id ptid,
             payload_json ->> '$.nativeThreadRef.nativeId' nativeId
        from orchestration_v2_projection_provider_threads
       where thread_id in (select value from json_each(?))`, ids),
    ...rows(db, `
      select thread_id threadId, provider, provider_thread_id ptid, payload_json ->> '$.nativeThreadId' nativeId
        from orchestration_v2_projection_run_attempts
       where thread_id in (select value from json_each(?))`, ids),
  ];
  const seen = new Set();
  const out = [];
  for (const row of found) {
    const provider = normalizeProvider(row.provider);
    if (!provider || typeof row.threadId !== "string") continue;
    for (const candidate of [row.nativeId, NATIVE_IN_ID.exec(row.ptid ?? "")?.[1]]) {
      if (typeof candidate !== "string" || !UUID.test(candidate)) continue;
      const sessionId = candidate.toLowerCase();
      const key = `${row.threadId}\n${provider}\n${sessionId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ threadId: row.threadId, provider, sessionId });
    }
  }
  return out;
}

/**
 * Per-turn token usage T3 records in provider_turns.payload_json.turnTokenUsage.
 * Buckets are disjoint for pricing: `input` is uncached input, so input + cacheRead + cacheWrite is the
 * turn's full prompt. `output` includes `reasoning`. `otherInput`/`otherOutput` are unattributed usage
 * (no model, no cache split) that Claude reports outside the main agent. Turns marked `unavailable`
 * or without usage are skipped; `status` is `complete` or `partial`.
 * @returns {{ threadId: string, provider: string|null, t: number|null, model: string|null, status: string|null,
 *   input: number, output: number, cacheRead: number, cacheWrite: number, reasoning: number,
 *   otherInput: number, otherOutput: number }[]}
 */
export function t3TokenUsage(db, threadIds) {
  const ids = idList(threadIds);
  if (ids === "[]") return [];
  const turns = rows(db, `
    select t.thread_id threadId, pt.provider provider, t.provider_turn_id turnId,
           coalesce(t.completed_at, t.started_at) at,
           coalesce(t.payload_json ->> '$.model', t.payload_json ->> '$.turnTokenUsage.models[0]') model,
           t.payload_json ->> '$.turnTokenUsage.usageStatus' status,
           t.payload_json ->> '$.turnTokenUsage.inputTokens' input,
           t.payload_json ->> '$.turnTokenUsage.outputTokens' output,
           t.payload_json ->> '$.turnTokenUsage.cachedInputTokens' cacheRead,
           t.payload_json ->> '$.turnTokenUsage.cacheCreationTokens' cacheWrite,
           t.payload_json ->> '$.turnTokenUsage.reasoningTokens' reasoning,
           t.payload_json ->> '$.turnTokenUsage.otherUsage.inputTokens' otherInput,
           t.payload_json ->> '$.turnTokenUsage.otherUsage.outputTokens' otherOutput
      from orchestration_v2_projection_provider_turns t
      left join orchestration_v2_projection_provider_threads pt on pt.provider_thread_id = t.provider_thread_id
     where t.thread_id in (select value from json_each(?))
       and t.payload_json ->> '$.turnTokenUsage' is not null
     order by at, t.rowid`, ids);
  const seen = new Set();
  const out = [];
  for (const row of turns) {
    if (typeof row.threadId !== "string" || row.status === "unavailable") continue;
    if (row.turnId != null) {
      if (seen.has(row.turnId)) continue;
      seen.add(row.turnId);
    }
    const cacheRead = count(row.cacheRead), cacheWrite = count(row.cacheWrite);
    const usage = {
      threadId: row.threadId,
      provider: row.provider == null ? null : normalizeProvider(row.provider),
      t: ms(row.at),
      model: typeof row.model === "string" && MODEL.test(row.model) ? row.model : null,
      status: row.status === "complete" || row.status === "partial" ? row.status : null,
      input: Math.max(0, count(row.input) - cacheRead - cacheWrite),
      output: count(row.output),
      cacheRead,
      cacheWrite,
      reasoning: count(row.reasoning),
      otherInput: count(row.otherInput),
      otherOutput: count(row.otherOutput),
    };
    if (usage.input + usage.output + cacheRead + cacheWrite + usage.otherInput + usage.otherOutput > 0) out.push(usage);
  }
  return out;
}
