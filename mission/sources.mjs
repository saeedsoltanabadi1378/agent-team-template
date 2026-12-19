import { createHash } from "node:crypto";
import fs from "node:fs";
import { join, basename } from "node:path";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
export const providers = [
  "Claude Code",
  "Codex",
  "Gemini CLI",
  "OpenCode",
  "Antigravity",
];
const [claude, codex, gemini, open, agy] = providers;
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
function claudeTitle(path, size, mtimeMs) {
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
      /\bpython3?\s+[^;\n|]*?advisor\.py["']?\s+(research|architecture|implement|backend|frontend|design|review|qa)\b/i,
    )?.[1]
    ?.toLowerCase();
  if (role)
    return {
      skill:
        "team-" +
        {
          research: "scout",
          architecture: "architect",
          implement: "developer",
          backend: "backend-developer",
          frontend: "frontend-developer",
          design: "designer",
          review: "reviewer",
          qa: "qa",
        }[role],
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
export function t3(db, selected = null) {
  const out = [],
    runs = new Map();
  const projects = new Map(
    db
      .prepare(
        "select thread_id,workspace_root from orchestration_v2_projection_threads join projection_projects using(project_id)",
      )
      .all()
      .map((r) => [r.thread_id, file(r.workspace_root)]),
  );
  const names = {
    claude,
    "claude-code": claude,
    codex,
    gemini,
    antigravity: agy,
    opencode: open,
  };
  const parents = new Map(
    db
      .prepare(
        "select provider_thread_id,provider from orchestration_v2_projection_provider_threads",
      )
      .all()
      .map((r) => [r.provider_thread_id, names[r.provider]]),
  );
  for (const r of db
    .prepare(
      "select provider_thread_id,run_id,thread_id,provider,status,requested_at,json_extract(payload_json,'$.startedAt') started,completed_at,json_extract(payload_json,'$.modelSelection.model') model from orchestration_v2_projection_runs where (? is null or thread_id=?) order by rowid desc limit 100",
    )
    .all(selected, selected)) {
    const p = names[r.provider];
    if (!p) continue;
    const add = (t, k, x) => {
      if (x?.toolInterval?.to === null && r.status !== "running")
        x.toolInterval = null;
      out.push(
        event(p, r.thread_id, t, k, {
          source: "T3",
          agentId: safe(r.provider_thread_id) || p,
          project: projects.get(r.thread_id),
          taskId: safe(r.run_id),
          model: safe(r.model),
          start: Date.parse(r.requested_at),
          ...x,
        }),
      );
    };
    runs.set(r.run_id, add);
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
  for (const r of db
    .prepare(
      "select run_id,updated_at,type,status,json_extract(payload_json,'$.startedAt') started,json_extract(payload_json,'$.completedAt') finished,json_extract(payload_json,'$.input') args,json_extract(payload_json,'$.fromProviderThreadIds[0]') origin,json_extract(payload_json,'$.toolName') tool,json_extract(payload_json,'$.fileName') filename from orchestration_v2_projection_turn_items where (? is null or thread_id=?) order by rowid desc limit 600",
    )
    .all(selected, selected)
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
      runs.get(r.run_id)?.(r.updated_at, r.status === "failed" ? "error" : k, {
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
function logs(root, p, catalog, key, names = new Map()) {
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
          : path.endsWith(".jsonl"))
      )
        list.push({ path, ...fs.statSync(path) });
    }
  }
  walk(root, 0);
  for (const item of list) {
    item.key = createHash("sha256")
      .update(item.path)
      .digest("hex")
      .slice(0, 20);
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
      if (cache.get(path)?.mtimeMs === mtimeMs) return cache.get(path).events;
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
      const events = jsonEvents(
        p,
        rows,
        doc?.sessionId || basename(path, ".jsonl"),
      ).slice(-90);
      if (cache.size > 30) cache.clear();
      cache.set(path, { mtimeMs, events });
      return events;
    });
}
export function snapshot(home = homedir(), key = "") {
  const events = [],
    catalog = [],
    warnings = [];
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
      logs(x, p, catalog, key, p === codex ? codexTitles(home) : undefined),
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
              ? "select r.thread_id id,max(r.requested_at) t,r.provider,max(th.title) title from orchestration_v2_projection_runs r left join orchestration_v2_projection_threads th on th.thread_id=r.thread_id group by r.thread_id"
              : "select id,time_updated t,title from session_v2",
          )
          .all();
        for (const r of ids) {
          if (!safe(r.id)) continue;
          const id = name + ":" + r.id;
          catalog.push({
            key: id,
            name,
            ref: safe(r.id),
            provider: safe(r.provider),
            title: title(r.title),
            t: typeof r.t === "number" ? r.t : Date.parse(r.t),
          });
        }
        if (name === "T3" && key === "all-t3") return t3(db, null);
        const selected = ids.find((r) => name + ":" + r.id === key);
        return selected ? fn(db, selected.id) : [];
      } finally {
        db.close();
      }
    });
  events.sort((a, b) => b.timestamp - a.timestamp);
  catalog.sort((a, b) => b.t - a.t);
  return { catalog, key, events: events.slice(0, 1200), warnings };
}
