import { createHash } from "node:crypto";
import fs from "node:fs";
import { join, basename } from "node:path";
import { homedir } from "node:os";
import { sessionWindow } from "./session-group.mjs";
import { DatabaseSync } from "node:sqlite";
import { t3Family, t3Parents } from "./t3-family.mjs";
import { t3TokenUsage } from "./t3-usage.mjs";
import { t3SessionUsage, logSessionUsage } from "./usage-data.mjs";
import { WORKFLOW_MARKERS, actionsFromRows, actionsFromT3, advisorActions, buildWorkflow } from "./workflow.mjs";
import { facets, sessionHints } from "./hints.mjs";
import { installedSkills, claudeSubagentActions } from "./hints-data.mjs";

// The one rule for Claude Code subagent transcript names, shared by the catalog (which skips
// them: they belong to their parent session), the transcript reader (events/claude-subagents.mjs)
// and the phantom-session cleanup (events/ingest.mjs). Group 1 is the id after "agent-".
export const SUBAGENT_FILE_RE = /^agent-([A-Za-z0-9_-]{1,64})\.jsonl$/;
export const SUBAGENT_PATH_RE = new RegExp("[\\\\/]subagents[\\\\/]" + SUBAGENT_FILE_RE.source.slice(1));
// A log file's catalog key (and so its observed session id, "obs-" + key): sha256 of the path
// exactly as the catalog walk builds it, first 20 hex chars.
export const catalogKey = (path) => createHash("sha256").update(path).digest("hex").slice(0, 20);
export const providers = [
  "Claude Code",
  "Codex",
  "Gemini CLI",
  "OpenCode",
  "Antigravity",
  "Unrecorded provider",
];
const [claude, codex, gemini, open, agy, unknown] = providers;
// advisor.py provider names -> dashboard providers.
const advisorProvider = {
  claude: claude,
  codex: codex,
  gemini: gemini,
  opencode: open,
  antigravity: agy,
  agy: agy,
  "anthropic-api": claude,
};
const roleSkill = {
  research: "scout",
  architecture: "architect",
  implement: "developer",
  "db-administrator": "db-administrator",
  backend: "backend-developer",
  frontend: "frontend-developer",
  design: "designer",
  review: "reviewer",
  qa: "qa",
};
const safe = (x) =>
  typeof x === "string" &&
  /^[\w.+:@/-]{1,160}$/.test(x) &&
  !/(sk-|ghp_|github_pat_|AIza|token|secret|password|bearer|AKIA|eyJ)/i.test(x)
    ? x
    : null;
const secretish =
  /(sk-[\w-]{8,}|ghp_\w+|github_pat_\w+|AIza[\w-]+|AKIA[A-Z0-9]+|eyJ[\w.-]{10,}|(bearer|token|secret|password|api[_-]?key)\s*[:=]\s*\S+)/gi;
// Human session title: display text only, secrets redacted, control chars stripped.
export const title = (x) => {
  if (typeof x !== "string") return null;
  const t = x
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(secretish, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return t ? (t.length > 90 ? t.slice(0, 89) + "\u2026" : t) : null;
};
const titles = new Map();
// Claude Code writes custom-title / ai-title records; read the head and tail only.
export function claudeTitle(path, size, mtimeMs) {
  const hit = titles.get(path);
  if (hit?.mtimeMs === mtimeMs) return hit.title;
  let found = null;
  const fd = fs.openSync(path, "r");
  try {
    for (const start of [Math.max(0, size - 262144), 0]) {
      const buf = Buffer.alloc(Math.min(size - start, 262144));
      fs.readSync(fd, buf, 0, buf.length, start);
      const text = buf.toString();
      for (const m of text.matchAll(
        /"type":"(custom-title|ai-title)","(?:customTitle|aiTitle)":("(?:[^"\\]|\\.)*")/g,
      )) {
        const v = parse(m[2]);
        if (m[1] === "custom-title" || !found) found = v;
      }
      if (found || start === 0) break;
    }
  } finally {
    fs.closeSync(fd);
  }
  titles.set(path, { mtimeMs, title: title(found) });
  return titles.get(path).title;
}
function codexTitles(home) {
  const out = new Map();
  const path = join(
    process.env.CODEX_HOME || join(home, ".codex"),
    "session_index.jsonl",
  );
  if (!fs.existsSync(path)) return out;
  for (const line of fs.readFileSync(path, "utf8").split("\n")) {
    const r = parse(line);
    if (r?.id && r.thread_name) out.set(r.id, title(r.thread_name));
  }
  return out;
}
const file = (x) => (x ? safe(basename(String(x))) : null);
function event(provider, sessionId, t, type, extra = {}) {
  const timestamp = new Date(t).getTime();
  if (!Number.isFinite(timestamp) || !sessionId) return;
  return {
    provider,
    agentId: safe(sessionId),
    sessionId: safe(sessionId),
    timestamp,
    type,
    status:
      {
        completion: "completed",
        error: "error",
        thinking: "thinking",
        message: "communicating",
        waiting: "waiting",
        handoff: "communicating",
      }[type] || "working",
    taskId: null,
    parentAgentId: null,
    payload: {},
    ...extra,
  };
}
function operation(command) {
  if (typeof command !== "string") return null;
  for (const [pattern, title] of [
    [
      /\b(?:npm(?:\.cmd)? (?:run )?test|node --test|dotnet test|pytest|python -m unittest)\b/i,
      "Run tests",
    ],
    [
      /\b(?:npm(?:\.cmd)? run build|dotnet build|cargo build)\b/i,
      "Build project",
    ],
    [/\bgit (status|diff|log|show)\b/i, "Inspect Git changes"],
    [/\b(?:Set-Content|Add-Content|apply_patch)\b/i, "Write files"],
    [/\b(?:Get-Content|Get-ChildItem|rg|grep|cat)\s/i, "Inspect files"],
    [/\badvisor\.py\b/i, "Request advisor"],
  ])
    if (pattern.test(command)) return title;
  return null;
}
export function evidence(name, args) {
  const command =
    typeof args?.cmd === "string"
      ? args.cmd
      : typeof args?.command === "string"
        ? args.command
        : "";
  const path = String(args?.file_path || args?.path || "");
  const explicit = /^(Skill|activate_skill|skill)$/i.test(name)
    ? safe(args?.skill || args?.name)
    : null;
  if (explicit) return { skill: explicit, evidence: "invoked" };
  const read = (
    /^(read|read_file)$/i.test(name)
      ? path
      : command.match(
          /(?:^|[\s;])(?:Get-Content|cat|type)\s+([^;\n|]*?SKILL\.md)\b/i,
        )?.[1] || ""
  ).replaceAll("\\", "/");
  const skill = safe(read.match(/(?:^|\/)([\w-]+)\/SKILL\.md$/i)?.[1]);
  if (skill) return { skill, evidence: "instructions read" };
  const role = command
    .match(
      /\bpython3?\s+[^;\n|]*?advisor\.py["']?\s+(research|architecture|implement|db-administrator|backend|frontend|design|review|qa)\b/i,
    )?.[1]
    ?.toLowerCase();
  if (role)
    return {
      skill: "team-" + roleSkill[role],
      evidence: "advisor requested",
    };
  return {};
}
function tool(name, args) {
  const type =
    /^(bash|shell|exec_command|run_shell_command|shell_command)$/i.test(name)
      ? "terminal"
      : /^(edit|write|apply_patch|write_file|replace|multiedit)$/i.test(name)
        ? "file"
        : "tool";
  return {
    type,
    operation: operation(args?.cmd || args?.command),
    ...evidence(name, args),
    payload: { tool: safe(name), file: file(args?.file_path || args?.path) },
  };
}
export function jsonEvents(p, rows, id) {
  const starts = new Map();
  let ctx = {},
    out = [];
  for (const r of rows) {
    const a = r.payload || r.message || r,
      t = r.timestamp || r.time;
    if (r.type === "session_meta") {
      id = a.id;
      ctx.parentAgentId = safe(
        a.source?.subagent?.thread_spawn?.parent_thread_id,
      );
    }
    if (r.sessionId) id = r.sessionId;
    if (
      p !== codex &&
      r.type === "user" &&
      (typeof a.content === "string" || p === gemini)
    ) {
      ctx.taskId = safe(r.uuid || r.id);
      ctx.start = Date.parse(t);
    }
    if (a.cwd || r.cwd) ctx.project = file(a.cwd || r.cwd);
    if (a.model || r.model) ctx.model = safe(a.model || r.model);
    if (a.turn_id && ctx.taskId !== a.turn_id) {
      ctx.taskId = safe(a.turn_id);
      ctx.start = Date.parse(t);
    }
    const add = (type, x) => out.push(event(p, id, t, type, { ...ctx, ...x }));
    if (p === codex) {
      if (r.type === "event_msg") {
        const kind = {
          task_started: "assignment",
          task_complete: "completion",
          agent_message: "message",
          error: "error",
          turn_aborted: "warning",
          token_count: "usage",
          user_message: "assignment",
        }[a.type];
        if (a.type === "task_started" && a.turn_id) starts.set(a.turn_id, t);
        if (kind) {
          const closed = ["task_complete", "turn_aborted"].includes(a.type);
          add(kind, {
            tokens: a.info?.total_token_usage?.total_tokens,
            interval: closed
              ? timing(starts.get(a.turn_id), t, "closed")
              : null,
          });
          if (closed) starts.delete(a.turn_id);
        }
      }
      if (a.type === "function_call" || a.type === "custom_tool_call") {
        const args = parse(a.arguments);
        if (a.name === "send_input")
          add("message", { recipient: safe(args?.id) });
        else if (a.name === "spawn_agent")
          add("delegation", { payload: { tool: "spawn_agent" } });
        else add("tool", tool(a.name, args));
      }
      if (a.type === "reasoning") add("thinking");
    } else {
      if (r.type === "user" && (typeof a.content === "string" || p === gemini))
        add("assignment");
      if (r.type === "assistant" || r.type === "gemini") {
        add(
          a.stop_reason === "end_turn" ||
            (r.type === "gemini" && !r.toolCalls?.length)
            ? "completion"
            : "message",
          { tokens: r.tokens?.total ?? a.usage?.output_tokens },
        );
        for (const b of [
          ...(Array.isArray(a.content) ? a.content : []),
          ...(r.toolCalls || []),
        ]) {
          if (b.name === "TaskUpdate" && b.input?.taskId) {
            const dep = b.input.addBlockedBy;
            add(b.input.status === "completed" ? "completion" : "assignment", {
              taskId: safe(b.input.taskId),
              dependencies: Array.isArray(dep)
                ? dep.map(safe).filter(Boolean)
                : [],
            });
          } else if (b.name === "SendMessage")
            add("message", { recipient: safe(b.input?.recipient) });
          else if (b.type === "tool_use" || b.name)
            add("tool", tool(b.name, b.input || b.args));
          if (b.type === "thinking") add("thinking");
        }
      }
      if (
        r.type === "error" ||
        r.isApiErrorMessage ||
        r.toolUseResult?.is_error
      )
        add("error");
      if (r.type === "system" && r.subtype === "turn_duration")
        add("completion");
    }
  }
  return out.filter(Boolean);
}
export function openEvents(db, selected = null) {
  return db
    .prepare(
      "select m.type,m.time_created t,m.session_id id,s.parent_id,s.directory,s.cost,s.tokens_input+s.tokens_output tokens,s.model,json_extract(m.data,'$.outcome') outcome from session_message m join session_v2 s on s.id=m.session_id where (? is null or s.id=?) order by m.rowid desc limit 180",
    )
    .all(selected, selected)
    .map((r) =>
      event(
        open,
        r.id,
        r.t,
        r.type === "idle"
          ? /error|fail/.test(r.outcome)
            ? "error"
            : "completion"
          : r.type === "user"
            ? "assignment"
            : "message",
        {
          parentAgentId: safe(r.parent_id),
          project: file(r.directory),
          tokens: r.tokens,
          cost: r.cost,
          model: safe(r.model) || safe(parse(r.model)?.id),
        },
      ),
    );
}
function parse(x) {
  try {
    return JSON.parse(x);
  } catch {
    return null;
  }
}
function timing(start, end, status) {
  const from = Date.parse(start),
    to = Date.parse(end);
  if (!Number.isFinite(from)) return null;
  if (status === "running" && !end) return { from, to: null };
  return to > from ? { from, to } : null;
}
// T3 app-owned thread IDs can contain percent-encoded segments.
const validT3Id = (id) => typeof id === "string" && id.length <= 512 && safe(id.replace(/%[\da-f]{2}/gi, "_"));
const t3Provider = (key) => ({
  claude, "claude-code": claude, claudeAgent: claude, codex, gemini, antigravity: agy, opencode: open,
})[key] || unknown;

export function t3(db, selected = null, threads = []) {
  const out = [],
    runs = new Map();
  const family = new Map(threads.map((thread) => [thread.id, thread]));
  const filter = family.size ? "thread_id in (select value from json_each(?))" : "(? is null or thread_id=?)";
  const params = family.size ? [JSON.stringify([...family.keys()])] : [selected, selected];
  const projects = new Map(
    db
      .prepare(
        "select thread_id,workspace_root from orchestration_v2_projection_threads join projection_projects using(project_id)",
      )
      .all()
      .map((r) => [r.thread_id, file(r.workspace_root)]),
  );
  const parents = new Map(
    db
      .prepare(
        "select provider_thread_id,provider from orchestration_v2_projection_provider_threads",
      )
      .all()
      .map((r) => [r.provider_thread_id, t3Provider(r.provider)]),
  );
  const native = new Map();
  const seen = new Set();
  function addRun(r) {
    const thread = family.get(r.thread_id);
    const p = r.native ? thread.provider : t3Provider(r.provider);
    const taskId = safe(r.run_id) || "t3-" + createHash("sha256").update(r.run_id || r.thread_id).digest("hex").slice(0, 24);
    const add = (t, k, x) => {
      if (x?.toolInterval?.to === null && r.status !== "running")
        x.toolInterval = null;
      out.push(
        event(p, thread ? selected : r.thread_id, t, k, {
          source: "T3",
          agentId: thread?.id || safe(r.provider_thread_id) || p,
          ...(thread ? { parentAgentId: thread.parentId, agentName: thread.name } : {}),
          project: projects.get(r.thread_id) || projects.get(selected),
          taskId,
          model: safe(r.model) || thread?.model || null,
          start: Date.parse(r.requested_at),
          ...x,
        }),
      );
    };
    if (r.native) native.set(r.thread_id, add);
    else runs.set(r.run_id, add);
    seen.add(r.thread_id);
    add(r.requested_at, "assignment", {
      interval: timing(r.started, r.completed_at, r.status),
      runStatus: safe(r.status),
    });
    if (r.completed_at)
      add(
        r.completed_at,
        r.status === "completed"
          ? "completion"
          : r.status === "failed"
            ? "error"
            : "warning",
      );
  }
  for (const r of db.prepare(
    `select provider_thread_id,run_id,thread_id,provider,status,requested_at,json_extract(payload_json,'$.startedAt') started,
       completed_at,json_extract(payload_json,'$.modelSelection.model') model from orchestration_v2_projection_runs
       where ${filter} order by rowid desc limit ?`,
  ).all(...params, family.size ? -1 : 100)) addRun(r);
  // Provider-native children can emit turn items with no run ID or run projection.
  for (const child of threads) {
    if (seen.has(child.id) || child.startedAt == null) continue;
    const started = new Date(child.startedAt).toISOString();
    addRun({
      native: true, thread_id: child.id, status: child.status, requested_at: started, started,
      completed_at: child.completedAt == null ? null : new Date(child.completedAt).toISOString(),
    });
  }
  for (const r of db
    .prepare(
      `select thread_id,run_id,updated_at,type,status,json_extract(payload_json,'$.startedAt') started,json_extract(payload_json,'$.completedAt') finished,json_extract(payload_json,'$.input') args,json_extract(payload_json,'$.fromProviderThreadIds[0]') origin,json_extract(payload_json,'$.toolName') tool,json_extract(payload_json,'$.fileName') filename from orchestration_v2_projection_turn_items where ${filter} order by rowid desc limit ?`,
    )
    .all(...params, family.size ? 1200 : 600)
    .reverse()) {
    const k = {
      command_execution: "terminal",
      assistant_message: "message",
      error: "error",
      file_change: "file",
      dynamic_tool: "tool",
      reasoning: "thinking",
      handoff: "handoff",
      runtime_request: "waiting",
    }[r.type];
    if (k)
      (runs.get(r.run_id) || native.get(r.thread_id))?.(r.updated_at, r.status === "failed" ? "error" : k, {
        ...evidence(
          r.tool,
          r.type === "command_execution" ? { cmd: r.args } : parse(r.args),
        ),
        toolInterval: ["terminal", "tool", "file"].includes(k)
          ? timing(r.started, r.finished, r.status)
          : null,
        operation: r.type === "command_execution" ? operation(r.args) : null,
        phase:
          r.status === "completed"
            ? "finished"
            : r.status === "running"
              ? "in progress"
              : null,
        from: parents.get(r.origin),
        payload: { tool: safe(r.tool), file: file(r.filename) },
      });
  }
  return out;
}
const cache = new Map();
function logs(root, p, catalog, key, names = new Map(), out = {}) {
  const list = [];
  function walk(dir, depth) {
    if (depth > 6) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path, depth + 1);
      else if (
        e.isFile() &&
        (p === gemini
          ? /[\\/]chats[\\/]session-.*\.jsonl?$/.test(path)
          : path.endsWith(".jsonl") &&
            // Claude Code subagent transcripts belong to their parent session (events/claude-subagents.mjs).
            !(p === claude && SUBAGENT_PATH_RE.test(path)))
      )
        list.push({ path, ...fs.statSync(path) });
    }
  }
  walk(root, 0);
  for (const item of list) {
    item.key = catalogKey(item.path);
    const ref = safe(
      basename(item.path).match(/[a-f0-9-]{32,36}(?=\.jsonl$)/i)?.[0],
    );
    let label = null;
    try {
      label =
        p === claude
          ? claudeTitle(item.path, item.size, item.mtimeMs)
          : (ref && names.get(ref)) || null;
    } catch {}
    catalog.push({ key: item.key, name: p, t: item.mtimeMs, ref, title: label });
  }
  return list
    .filter((x) => x.key === key)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)

    .flatMap(({ path, size, mtimeMs }) => {
      if (cache.get(path)?.mtimeMs === mtimeMs) {
        out.notes = cache.get(path).notes;
        out.actions = cache.get(path).actions;
        out.typedSkills = cache.get(path).typedSkills;
        out.truncated = cache.get(path).truncated;
        out.logPath = path;
        return cache.get(path).events;
      }
      const buf = Buffer.alloc(Math.min(size, 2e6)),
        fd = fs.openSync(path, "r");
      try {
        fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      } finally {
        fs.closeSync(fd);
      }
      const doc = path.endsWith(".json") ? parse(buf.toString()) : null;
      if (path.endsWith(".json") && !doc) throw Error();
      const rows =
        doc?.messages || buf.toString().split("\n").map(parse).filter(Boolean);
      const sid = doc?.sessionId || basename(path, ".jsonl");
      const events = jsonEvents(p, rows, sid).slice(-90);
      let notes = null,
        actions = [],
        typedSkills = [],
        truncated = false;
      if (p !== gemini) {
        // advisor calls and plan records may sit before the 2 MB tail: scan the whole log.
        truncated = size > buf.length && size > 64e6;
        const full =
          size > buf.length
            ? size <= 64e6
              ? fs.readFileSync(path, "utf8")
              : buf.toString()
            : buf.toString();
        if (full.includes("<command-name>")) {
          for (const m of full.matchAll(/<command-name>\/?([\w.:-]{1,80})<\/command-name>/g))
            typedSkills.push(m[1]);
        }
        notes = sessionNotes(
          p,
          full
            .split("\n")
            .filter((l) => planMarkers.some((m) => l.includes(m)))
            .map(parse)
            .filter(Boolean),
        );
        actions = actionsFromRows(
          full
            .split("\n")
            .filter((l) => WORKFLOW_MARKERS.some((m) => l.includes(m)))
            .map(parse)
            .filter(Boolean),
        );
        if (full.includes("advisor.py")) {
          const all = full
            .split("\n")
            .filter((l) => l.includes("advisor.py") || l.includes("tool_result") || l.includes("function_call_output") || l.includes('"session_meta"') || l.includes("<task-id>"))
            .map(parse)
            .filter(Boolean);
          const meta = all.find((r) => r.type === "session_meta")?.payload?.id;
          const id = p === codex ? safe(meta) || sid : all.find((r) => r.sessionId)?.sessionId || sid;
          events.push(
            ...inferredDispatches(p, all, id, events.find((e) => e.project)?.project),
          );
        }
      }
      if (cache.size > 30) cache.clear();
      cache.set(path, { mtimeMs, events, notes, actions, typedSkills, truncated });
      out.notes = notes;
      out.actions = actions;
      out.typedSkills = typedSkills;
      out.truncated = truncated;
      out.logPath = path;
      return events;
    });
}
// ---- Plans and decisions -------------------------------------------------
// Local display only; secrets are redacted but plan text is shown as written.
export const redact = (x, max = 200000) =>
  typeof x === "string"
    ? x.replace(secretish, "[redacted]").slice(0, max)
    : null;
const planMarkers = [
  "AskUserQuestion",
  "ExitPlanMode",
  "TodoWrite",
  "update_plan",
  "request_user_input",
  ".agents",
  '"answers"',
  '"cwd"',
  "tool_result",
  "function_call_output",
];
const planDirPattern =
  /((?:[A-Za-z]:|\/[a-z](?=\/))?[^\s"'`<>|;]*?[\\/]\.agents[\\/]+plans[\\/]+)([\w.-]+)/g;
const posix = (x) =>
  x
    .replace(/[\\/]+/g, "/")
    .replace(/^\/([a-z])\//i, (_, d) => d.toUpperCase() + ":/");
// Plan-mode plans, answered questions, checklists and plan folders the session touched.
export function sessionNotes(p, rows) {
  const asked = new Map(),
    notes = { decisions: [], plans: [], checklist: null, folders: [], cwd: null };
  const folders = new Map();
  const addFolders = (text, t, edited = false) => {
    for (const m of String(text).matchAll(planDirPattern)) {
      const raw = posix(m[1] + m[2]);
      const dir = /^[A-Za-z]:\//.test(raw) ? raw : raw.replace(/^[./]*/, "");
      const evidence = edited ? "edited in session" : "referenced in session";
      const prev = folders.get(dir.toLowerCase());
      if (!prev || (edited && prev.evidence !== evidence))
        folders.set(dir.toLowerCase(), { id: m[2], dir, evidence, t });
    }
  };
  for (const r of rows) {
    const t = Date.parse(r.timestamp);
    if (!Number.isFinite(t)) continue;
    const a = r.payload || r.message || r;
    if (!notes.cwd && (r.cwd || a.cwd)) notes.cwd = String(r.cwd || a.cwd);
    for (const b of Array.isArray(a.content) ? a.content : []) {
      if (b.type === "tool_use") {
        const input = b.input || {};
        const writes =
          /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(b.name) ||
          (typeof input.command === "string" &&
            /plan\.py|(?:>|Set-Content|Add-Content|Out-File|tee)\s*["']?[^|;\n]*\.agents[\\/]+plans/i.test(input.command));
        addFolders(JSON.stringify(input), t, writes);
        if (b.name === "AskUserQuestion")
          asked.set(b.id, { t, questions: Array.isArray(input.questions) ? input.questions : [] });
        if (b.name === "ExitPlanMode" && typeof input.plan === "string")
          notes.plans.push({ t, id: b.id, text: redact(input.plan), status: "proposed", source: "plan mode" });
        if (b.name === "TodoWrite" && Array.isArray(input.todos))
          notes.checklist = {
            t,
            source: "TodoWrite",
            items: input.todos.map((x) => ({ text: redact(String(x.content || x.activeForm || ""), 300), status: safe(x.status) })),
          };
      }
      if (b.type === "tool_result") {
        const plan = notes.plans.find((x) => x.id === b.tool_use_id);
        if (plan) plan.status = b.is_error ? "rejected or revised" : "approved";
        const q = asked.get(b.tool_use_id);
        const answers = r.toolUseResult?.answers;
        if (q) {
          q.done = true;
          for (const x of q.questions)
            notes.decisions.push({
              t,
              header: redact(x.header, 80),
              question: redact(x.question, 1000),
              options: (x.options || []).map((o) => redact(o.label, 200)),
              answer:
                answers && typeof answers === "object"
                  ? redact(String(answers[x.question] ?? ""), 2000) || "No answer recorded"
                  : b.is_error
                    ? "Dismissed"
                    : "Answer not structured in log",
              source: "asked in session",
            });
        }
      }
    }
    if (a.type === "function_call" && a.name === "update_plan") {
      const x = parse(a.arguments);
      if (Array.isArray(x?.plan))
        notes.checklist = {
          t,
          source: "update_plan",
          note: redact(x.explanation, 1000),
          items: x.plan.map((s) => ({ text: redact(String(s.step || ""), 300), status: safe(s.status) })),
        };
    }
    if (a.type === "function_call" || a.type === "custom_tool_call")
      addFolders(a.arguments || a.input || "", t);
  }
  for (const q of asked.values())
    if (!q.done)
      for (const x of q.questions)
        notes.decisions.push({
          t: q.t,
          header: redact(x.header, 80),
          question: redact(x.question, 1000),
          options: (x.options || []).map((o) => redact(o.label, 200)),
          answer: null,
          source: "asked in session (pending)",
        });
  notes.folders = [...folders.values()].sort(
    (a, b) => (a.evidence === "edited in session" ? 0 : 1) - (b.evidence === "edited in session" ? 0 : 1) || b.t - a.t,
  );
  notes.decisions.sort((a, b) => a.t - b.t);
  return notes;
}
const planFileCache = new Map();
function readPlanFile(path) {
  try {
    const st = fs.statSync(path);
    const hit = planFileCache.get(path);
    if (hit?.mtimeMs === st.mtimeMs) return hit.value;
    const value = { text: redact(fs.readFileSync(path, "utf8")), mtimeMs: st.mtimeMs };
    planFileCache.set(path, { mtimeMs: st.mtimeMs, value });
    return value;
  } catch {
    return null;
  }
}
// Resolve plan folders (team-planner: plan.md, decisions.md, progress.md) for a session.
export function planFolders(notes, { cwd, title, planIds = [] } = {}) {
  const found = new Map();
  const add = (dir, id, evidence) => {
    if (!dir) return;
    const key = dir.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    if (found.has(key)) return;
    const files = {};
    for (const f of ["plan", "decisions", "progress"]) {
      const v = readPlanFile(join(dir, f + ".md"));
      if (v) files[f] = v;
    }
    if (Object.keys(files).length) found.set(key, { id, dir, evidence, files });
  };
  const base = cwd || notes?.cwd;
  for (const f of notes?.folders || [])
    add(/^[A-Za-z]:/.test(f.dir) ? f.dir : base && join(base, f.dir), f.id, f.evidence);
  for (const t of planIds)
    if (base && safe(t)) add(join(base, ".agents/plans", t), t, "plan id of an advisor call");
  if (base && title)
    for (const k of new Set(title.match(/\b[A-Z][A-Z0-9]+-\d+\b/g) || []))
      add(join(base, ".agents/plans", k), k, "plan id in session title (inferred)");
  return [...found.values()];
}
// One advisor attempt as a child agent of the coordinator session.
function advisorEvents(d) {
  const from = Date.parse(d.start),
    to = Date.parse(d.end);
  if (!Number.isFinite(from) || !d.parent || !d.role) return [];
  const agentId = safe(d.parent + ":advisor:" + d.role + ":" + d.n);
  const base = {
    agentId,
    parentAgentId: safe(d.parent),
    from: d.coordinator,
    taskId: agentId,
    model: safe(d.model),
    skill: roleSkill[d.role] ? "team-" + roleSkill[d.role] : null,
    evidence: d.inferred ? "advisor command (inferred)" : "advisor dispatch log",
    operation: "Advisor: " + d.role,
    project: d.project || null,
    inferred: !!d.inferred,
    payload: { tool: "advisor.py", role: d.role, outcome: d.note || d.outcome },
  };
  const end =
    d.outcome === "success"
      ? "completion"
      : d.outcome === "quota" || d.outcome === "auth"
        ? "warning"
        : d.outcome === "running"
          ? null
          : "error";
  return [
    event(d.provider, d.parent, from, "delegation", {
      ...base,
      agentId: safe(d.parent),
      provider: d.coordinator,
      recipient: agentId,
      taskId: null,
      model: null,
      operation: "Dispatch " + d.role + " advisor",
      from: null,
      payload: { tool: "advisor.py", dispatched: d.role },
    }),
    event(d.provider, d.parent, from, "assignment", {
      ...base,
      interval: { from, to: Number.isFinite(to) ? to : null },
      status: d.outcome === "running" ? "working" : undefined,
    }),
    end &&
      Number.isFinite(to) &&
      event(d.provider, d.parent, to, end, {
        ...base,
        interval: to > from ? { from, to } : null,
      }),
  ]
    .filter(Boolean)
    .map((e) => (e.status === undefined ? { ...e, status: "working" } : e));
}
// advisor.py calls found in a Claude Code / Codex log, for sessions recorded
// before advisor.py wrote its dispatch log. Provider/model only when the
// command names them; outcome from the tool's exit status.
export function inferredDispatches(p, rows, sid, project = null) {
  const calls = new Map(),
    out = [];
  const results = new Map(),
    background = new Map();
  rows = rows.filter((r) => r.timestamp);
  // Background commands finish later through a task notification.
  for (const r of rows) {
    const text = JSON.stringify(r);
    for (const m of text.matchAll(
      /<task-id>(\w+)<\/task-id>[\s\S]{0,400}?<status>(\w+)<\/status>(?:[\s\S]{0,300}?exit code (-?\d+))?/g,
    ))
      if (!background.has(m[1]))
        background.set(m[1], { t: r.timestamp, status: m[2], code: m[3] });
  }
  for (const r of rows) {
    const a = r.payload || r.message || r;
    for (const b of Array.isArray(a.content) ? a.content : [])
      if (b.type === "tool_result" && b.tool_use_id && !results.has(b.tool_use_id)) {
        const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content);
        const bg = text.match(/running in background with ID: (\w+)/)?.[1];
        const done = bg && background.get(bg);
        results.set(
          b.tool_use_id,
          bg
            ? done
              ? { t: done.t, error: done.status !== "completed" || (done.code && done.code !== "0"), code: done.code ?? null }
              : null
            : { t: r.timestamp, error: !!b.is_error, code: null },
        );
      }
    if (a.type === "function_call_output" && a.call_id) {
      const text = typeof a.output === "string" ? a.output : "";
      const code = text.match(/exit(?:_code"?|\s*code)\W+(-?\d+)/i)?.[1];
      results.set(a.call_id, { t: r.timestamp, error: code ? code !== "0" : false, code: code ?? null });
    }
  }
  for (const r of rows) {
    const a = r.payload || r.message || r;
    const uses = [
      ...(Array.isArray(a.content) ? a.content : [])
        .filter((b) => b.type === "tool_use")
        .map((b) => [b.id, b.input?.command || b.input?.cmd]),
      ...(a.type === "function_call"
        ? [[a.call_id, (() => {
            const x = parse(a.arguments);
            const c = x?.cmd ?? x?.command;
            return Array.isArray(c) ? c.join(" ") : c;
          })()]]
        : []),
    ];
    for (const [id, command] of uses) {
      if (typeof command !== "string" || !command.includes("advisor.py")) continue;
      for (const m of command.matchAll(
        /advisor\.py["']?\s+(research|architecture|implement|db-administrator|backend|frontend|design|review|qa)\b([^;&|\n]*)/gi,
      )) {
        const named = m[2].match(/--provider[=\s]+(\w+)/i)?.[1]?.toLowerCase();
        const res = results.get(id);
        calls.set(id + ":" + m.index, {
          parent: sid,
          n: calls.size + 1,
          role: m[1].toLowerCase(),
          provider: advisorProvider[named] || unknown,
          coordinator: p,
          model: null,
          start: r.timestamp,
          end: res?.t,
          outcome: !res ? "running" : res.error ? "error" : "success",
          note: !res
            ? "no finish recorded"
            : "shell command " + (res.error ? "failed" : "exited") + (res.code != null ? " " + res.code : "") + "; advisor result not recorded",
          inferred: true,
          project,
        });
      }
    }
  }
  for (const d of calls.values()) out.push(...advisorEvents(d));
  return out;
}
let dispatchCache = { mtimeMs: -1, rows: [] };
function dispatchLog(home) {
  const path =
    process.env.TEAM_DISPATCH_LOG &&
    !/^(off|0|false|none)$/i.test(process.env.TEAM_DISPATCH_LOG)
      ? process.env.TEAM_DISPATCH_LOG
      : join(home, ".config/agent-team/dispatches.jsonl");
  if (!fs.existsSync(path)) return [];
  const { mtimeMs } = fs.statSync(path);
  if (dispatchCache.path !== path || dispatchCache.mtimeMs !== mtimeMs)
    dispatchCache = {
      path,
      mtimeMs,
      // "skipped" (provider out of usage) never ran, so it isn't shown as an agent.
      rows: fs.readFileSync(path, "utf8").split("\n").map(parse).filter((d) => d && d.outcome !== "skipped"),
    };
  return dispatchCache.rows;
}
// Logged dispatches whose parent session is the selected one.
export function loggedDispatches(home, entry, threads) {
  if (!entry?.ref) return [];
  const field = { [claude]: "claude", [codex]: codex.toLowerCase(), T3: "t3", [open]: "opencode", [gemini]: "gemini" }[entry.name];
  let n = 0;
  const owners = new Set(threads?.map(t => t.id) || [entry.ref]);
  return dispatchLog(home)
    .filter((d) => field && owners.has(d.parents?.[field]))
    .flatMap((d) => {
      const owner = d.parents[field];
      const records = advisorEvents({
        parent: entry.ref,
        n: ++n,
        role: safe(d.role),
        provider: advisorProvider[d.provider] || unknown,
        coordinator: advisorProvider[d.coordinator] || entry.provider || claude,
        model: d.model,
        start: d.start,
        end: d.end,
        outcome: d.outcome,
      });
      if (!threads) return records;
      return records.map(e => ({
        ...e, parentAgentId: owner,
        agentId: e.type === "delegation" ? owner : e.agentId,
      }));
    });
}
export function snapshot(home = homedir(), key = "") {
  const events = [],
    catalog = [],
    warnings = [],
    found = {};
  function read(name, path, fn) {
    if (!fs.existsSync(path)) return;
    try {
      events.push(...fn(path).filter(Boolean));
    } catch {
      warnings.push(name + " source unreadable or unsupported");
    }
  }
  for (const [p, path] of [
    [
      claude,
      join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects"),
    ],
    [codex, join(process.env.CODEX_HOME || join(home, ".codex"), "sessions")],
    [gemini, join(home, ".gemini/tmp")],
  ])
    read(p, path, (x) =>
      logs(x, p, catalog, key, p === codex ? codexTitles(home) : undefined, found),
    );
  for (const [name, path, fn] of [
    ["T3", ".t3/userdata/statev2.sqlite", t3],
    [open, ".local/share/opencode/opencode.db", openEvents],
  ])
    read(name, join(home, path), (x) => {
      const db = new DatabaseSync(x, { readOnly: true });
      try {
        const ids = db
          .prepare(
            name === "T3"
              ? "select r.thread_id id,max(r.requested_at) t,r.provider,max(th.title) title,max(pr.workspace_root) cwd from orchestration_v2_projection_runs r left join orchestration_v2_projection_threads th on th.thread_id=r.thread_id left join projection_projects pr on pr.project_id=th.project_id group by r.thread_id"
              : "select id,time_updated t,title from session_v2",
          )
          .all();
        const parents = name === "T3" ? t3Parents(db) : new Map();
        const known = new Set(ids.filter((r) => name === "T3" ? validT3Id(r.id) : safe(r.id)).map((r) => r.id));
        for (const r of ids) {
          if (!known.has(r.id)) continue;
          const id = name + ":" + r.id;
          const parent = parents.get(r.id);
          catalog.push({
            key: id,
            name,
            ref: r.id,
            ...(known.has(parent) ? { parentKey: "T3:" + parent } : {}),
            provider: safe(r.provider),
            title: title(r.title),
            cwd: typeof r.cwd === "string" ? r.cwd : undefined,
            t: typeof r.t === "number" ? r.t : Date.parse(r.t),
          });
        }
        if (name === "T3" && key === "all-t3") return t3(db, null);
        const selected = ids.find((r) => known.has(r.id) && name + ":" + r.id === key);
        if (selected && name === "T3") {
          const family = t3Family(db, selected.id, parents, { provider: t3Provider, safe, validId: validT3Id });
          try {
            found.t3Usage = t3TokenUsage(db, family ? family.threads.map((t) => t.id) : [selected.id]);
          } catch {
            delete found.t3Usage;
          }
          if (family) {
            found.actions = family.actions;
            found.threads = family.threads;
            return t3(db, selected.id, family.threads);
          }
          found.actions = actionsFromT3(db, selected.id);
        }
        return selected ? fn(db, selected.id) : [];
      } finally {
        db.close();
      }
    });
  const entry = catalog.find((c) => c.key === key);
  try {
    const logged = loggedDispatches(home, entry, found.threads);
    if (logged.length) {
      // Prefer the structured log over command-line inference for the same session.
      for (let i = events.length - 1; i >= 0; i--)
        if (events[i].inferred) events.splice(i, 1);
      events.push(...logged);
    }
  } catch {
    warnings.push("advisor dispatch log unreadable");
  }
  let details = null;
  if (entry)
    try {
      const notes = found.notes || null;
      const planIds = [
        ...new Set(
          dispatchLog(home)
            .filter((d) => d.ticket && d.ticket !== "UNTICKETED" && Object.values(d.parents || {}).includes(entry.ref))
            .map((d) => d.ticket),
        ),
      ];
      details = {
        ...(found.threads ? { threads: found.threads } : {}),
        ...(notes || { decisions: [], plans: [], checklist: null }),
        folders: planFolders(notes, { cwd: entry.cwd, title: entry.title, planIds }),
      };
      const host = entry.name === "T3"
        ? (/claude/i.test(entry.provider || "") ? claude : /codex/i.test(entry.provider || "") ? codex : /antigravity|gemini/i.test(entry.provider || "") ? agy : entry.provider || "T3")
        : entry.name;
      try {
        const model = events.find((e) => e.model && (!found.threads || e.agentId === entry.ref) && !e.payload?.tool?.startsWith?.("advisor"))?.model || null;
        const transfers = events.filter((e) => e.type === "handoff").map((e) => ({
          t: e.timestamp, owner: e.agentId, handoff: { from: e.from, to: e.provider }, ok: null,
        }));
        details.workflow = buildWorkflow([...(found.actions || []), ...advisorActions(events), ...transfers], { coordinator: host, model, threads: found.threads });
      } catch {
        warnings.push("workflow unavailable");
      }
      try {
        const sub = entry.name === claude && found.logPath ? claudeSubagentActions(found.logPath) : { actions: [], typedSkills: [] };
        const allActions = [...(found.actions || []), ...sub.actions, ...advisorActions(events)];
        const allTyped = [...(found.typedSkills || []), ...sub.typedSkills];
        const f = facets(allActions, { source: host, typedSkills: allTyped });
        if (found.truncated) f.coverage = "partial";
        const installed = installedSkills(home, [entry.cwd, notes?.cwd].filter(Boolean));
        const items = sessionHints({ facets: f, workflow: details.workflow, source: host, installed, sessionKey: entry.key });
        details.hints = { items, facets: f };
      } catch {
        warnings.push("hints unavailable");
      }
      try {
        // Token usage: T3 records it per turn; Claude Code and Codex logs record it per message.
        const usage = found.t3Usage
          ? t3SessionUsage(found.t3Usage, found.threads || [], home)
          : entry.name === claude || entry.name === codex
            ? logSessionUsage(entry.key, home)
            : null;
        if (usage) details.usage = usage;
      } catch {
        warnings.push("token usage unavailable");
      }
      delete details.cwd;
    } catch {
      warnings.push("plan records unreadable");
    }
  events.sort((a, b) => b.timestamp - a.timestamp);
  catalog.sort((a, b) => b.t - a.t);
  return { catalog, key, events: sessionWindow(events, found.threads), warnings, details, ...(key && found.logPath ? { logPath: found.logPath } : {}) };
}
