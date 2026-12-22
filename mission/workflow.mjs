// Session workflow: map what a session did onto the team stages
// (plan → research → architecture → design → implement → qa → review → verify → deliver)
// from its full log (Claude Code / Codex) or T3's turn items, plus advisor dispatches.
// Commands are classified with fixed patterns and never returned; only labels are.

export const STAGES = [
  ["plan", "Plan & clarify"],
  ["research", "Research"],
  ["architecture", "Architecture"],
  ["design", "Design"],
  ["implement", "Implement"],
  ["qa", "QA"],
  ["review", "Review"],
  ["verify", "Verify"],
  ["deliver", "Deliver"],
];
const ROLE_STAGE = {
  research: "research",
  architecture: "architecture",
  design: "design",
  implement: "implement",
  "db-administrator": "implement",
  backend: "implement",
  frontend: "implement",
  qa: "qa",
  review: "review",
};
const safe = (x, max = 80) =>
  typeof x === "string" && x.trim() ? x.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : null;
const base = (p) => (typeof p === "string" ? p.split(/[\\/]/).filter(Boolean).pop() || null : null);
const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

function skillStage(name) {
  const s = (name || "").toLowerCase();
  if (/planner|create-task|plan$/.test(s)) return "plan";
  if (/feature-research|scout|research/.test(s)) return "research";
  if (/architect/.test(s)) return "architecture";
  if (/design/.test(s)) return "design";
  if (/developer|implement/.test(s)) return "implement";
  if (/(^|-)qa$/.test(s)) return "qa";
  if (/review|simplify/.test(s)) return "review";
  if (/verif|build/.test(s)) return "verify";
  return null;
}
function intentStage(text) {
  const s = (text || "").toLowerCase();
  if (/\breview|audit|critique/.test(s)) return "review";
  if (/\bqa\b|boundary|test cases|edge cases/.test(s)) return "qa";
  if (/architect|design the|boundar/.test(s)) return "architecture";
  if (/\bui\b|ux|layout|mockup/.test(s)) return "design";
  if (/implement|write|fix|refactor|add |build |change/.test(s)) return "implement";
  if (/verify|run tests|build check/.test(s)) return "verify";
  return "research";
}
const TESTS = /\b(npm(?:\.cmd)? (?:run )?test|node --test|dotnet test|pytest|python3? -m (?:unittest|pytest)|go test|cargo test|vitest|jest|playwright test)\b/i;
const BUILD = /\b(npm(?:\.cmd)? run build|dotnet build|cargo build|go build|tsc\b|esbuild|mvn (?:package|verify)|gradlew? build)\b/i;
const LINT = /\b(eslint|ruff|dotnet format|prettier --check|flake8|mypy)\b/i;
const READS = /^\s*(?:cd [^;&]+[;&]+\s*)?(?:cat|head|tail|sed -n|grep|rg|find|ls|wc|git (?:status|diff|log|show|branch)|Get-Content|Get-ChildItem|Select-String)\b/i;
const PLAN_FILE = /[\\/]\.agents[\\/]plans[\\/]|(?:^|[\\/])(?:plan|decisions|progress)\.md$/i;
const MEMORY_FILE = /[\\/]memory[\\/][^\\/]+\.md$/i;

// One action → { stage, label, actor?, minor? } or null.
export function classify(a) {
  if (a.handoff) return { communication: "handoff", label: "Context handoff", recipient: safe(a.handoff.to) };
  if (a.nativeWorker) return {
    communication: "worker",
    label: a.exchange === "followup" ? "Worker follow-up" : "Native worker",
    actor: { kind: "subagent", name: safe(a.input?.task_name) || "T3 worker", model: safe(a.input?.model) },
  };
  const name = a.tool || "";
  const input = a.input || {};
  const cmd = typeof a.cmd === "string" ? a.cmd : typeof input.command === "string" ? input.command : typeof input.cmd === "string" ? input.cmd : "";
  if (/^(Skill|activate_skill|skill)$/i.test(name)) {
    const skill = safe(input.skill || input.name, 60);
    const stage = skillStage(skill);
    return stage ? { stage, label: "Skill " + skill } : skill ? { stage: null, label: "Skill " + skill } : null;
  }
  if (/^(ExitPlanMode|EnterPlanMode|TodoWrite|update_plan)$/.test(name)) return { stage: "plan", label: name === "ExitPlanMode" ? "Plan proposed" : "Checklist updated" };
  if (/^(AskUserQuestion|request_user_input)$/.test(name)) return { stage: "plan", label: "Asked you a question" };
  if (/^(SendMessage|send_message|followup_task|collaboration[.:]+(?:send_message|followup_task)|(?:mcp__t3[-_]code(?:_direct)?__)?t3_thread_send)$/i.test(name)) {
    const recipient = safe(input.recipient || input.target, 90);
    const followup = /followup_task|t3_thread_send/.test(name);
    return recipient || a.childId ? { communication: "message", label: followup ? "Follow-up" : "Message", recipient, followup } : null;
  }
  if (/^(Agent|Task)$/.test(name)) {
    const kind = safe(input.subagent_type, 40) || "general-purpose";
    const stage = kind === "Explore" ? "research" : kind === "Plan" ? "architecture" : intentStage((input.description || "") + " " + (input.prompt || "").slice(0, 400));
    return { stage, label: "Subagent: " + (safe(input.description, 60) || kind), actor: { kind: "subagent", name: safe(input.name, 60) || kind, model: safe(input.model, 40) } };
  }
  if (/^(?:collaboration[.:]+)?spawn_agent$|^(?:mcp__t3[-_]code(?:_direct)?__)?delegate_task$/.test(name)) {
    const text = String(input.message || input.task || input.prompt || "");
    return { stage: intentStage(text.slice(0, 400)), label: "Delegated a task", actor: { kind: "subagent", name: safe(input.task_name, 60) || (name.endsWith("spawn_agent") ? "Codex worker" : "T3 delegate"), model: safe(input.model || input.target?.model, 60) } };
  }
  if (/^(WebSearch|WebFetch)$/.test(name) || /web.?fetch|web.?search/i.test(name)) return { stage: "research", label: "Web research" };
  if (/pull_request_create|link_pull_request/i.test(name)) return { stage: "deliver", label: "Opened / linked a PR" };
  // Picking up a ticket (status change, assignment) is planning; the same calls after implementation are delivery.
  if (/JiraIssueComment|transitionJiraIssue|createJiraIssue|editJiraIssue/i.test(name))
    return { stage: "deliver", early: "plan", label: "Updated the issue tracker" };
  if (/^(Edit|Write|MultiEdit|NotebookEdit|apply_patch|write_file|replace|edit|file_change)$/i.test(name)) {
    const path = String(input.file_path || input.path || input.notebook_path || a.file || "");
    if (MEMORY_FILE.test(path)) return null;
    if (PLAN_FILE.test(path)) return { stage: "plan", label: "Plan file edited: " + (base(path) || "") };
    return { stage: "implement", label: "Edited " + (base(path) || "files") };
  }
  if (/^(Read|Grep|Glob|read_file|list_directory|search_file_content|glob)$/i.test(name)) return { stage: "research", label: "Read code", minor: true };
  if (cmd) {
    if (/advisor\.py/.test(cmd)) return null; // reported from the dispatch log / inference instead
    if (/\bplan\.py\b/.test(cmd)) return { stage: "plan", label: "Plan folder created" };
    if (TESTS.test(cmd)) return { stage: "verify", label: "Ran tests" };
    if (BUILD.test(cmd)) return { stage: "verify", label: "Built" };
    if (LINT.test(cmd)) return { stage: "verify", label: "Linted" };
    if (/\bgh pr (create|edit|ready)\b/.test(cmd)) return { stage: "deliver", label: "Opened / updated a PR" };
    if (/\bgh pr merge\b/.test(cmd)) return { stage: "deliver", label: "Merged a PR" };
    if (/\bgit push\b/.test(cmd)) return { stage: "deliver", label: "Pushed" };
    if (/\bgit commit\b/.test(cmd)) return { stage: "deliver", label: "Committed" };
    if (/\bgit (worktree add|checkout -b|switch -c)\b/.test(cmd)) return { stage: "implement", label: "Created a branch / worktree" };
    if (READS.test(cmd)) return { stage: "research", label: "Read code", minor: true };
    return null;
  }
  return null;
}

// ---- action extraction ----
export const WORKFLOW_MARKERS = ['"tool_use"', '"tool_result"', '"function_call"', '"custom_tool_call"', "function_call_output"];
const exitCode = (text) => text.match(/(?:exit(?:_code"?|\s*code)|process exited with code)\W+(-?\d+)/i)?.[1];

export function actionsFromRows(rows) {
  const out = [],
    byId = new Map();
  for (const r of rows) {
    const t = Date.parse(r.timestamp);
    if (!Number.isFinite(t)) continue; // duplicate records without timestamps
    const a = r.payload || r.message || r;
    const sidechain = !!r.isSidechain; // Claude subagent transcript lines inside the parent file
    for (const b of Array.isArray(a.content) ? a.content : []) {
      if (b.type === "tool_use" && b.name) {
        const x = { t, tool: b.name, input: b.input || {}, ok: null, sidechain };
        out.push(x);
        if (b.id) byId.set(b.id, x);
      }
      if (b.type === "tool_result" && byId.has(b.tool_use_id)) {
        const x = byId.get(b.tool_use_id);
        const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content || "");
        x.ok = b.is_error ? false : /running in background with ID/.test(text) ? null : true;
        if (x.ok !== null) x.resultAt = t;
      }
    }
    if ((a.type === "function_call" || a.type === "custom_tool_call") && a.name) {
      const input = parse(a.arguments) || (typeof a.input === "string" ? { cmd: a.input } : {});
      const x = { t, tool: a.name, input, ok: null };
      if (/^(shell|exec_command|shell_command|local_shell)$/.test(a.name)) x.cmd = Array.isArray(input.command) ? input.command.join(" ") : input.cmd || input.command;
      out.push(x);
      if (a.call_id) byId.set(a.call_id, x);
    }
    if ((a.type === "function_call_output" || a.type === "custom_tool_call_output") && byId.has(a.call_id)) {
      const text = typeof a.output === "string" ? a.output : JSON.stringify(a.output || "");
      const code = exitCode(text);
      const call = byId.get(a.call_id);
      call.ok = code ? code === "0" : !/^(?:error|failed)\b/i.test(text.trim());
      call.resultAt = t;
    }
  }
  return out;
}

export function actionsFromT3(db, threadId, dispatches = []) {
  const rows = db
    .prepare(
      `select updated_at, type, status,
          payload_json ->> '$.startedAt' started, payload_json ->> '$.completedAt' finished,
          case when type != 'subagent' then payload_json ->> '$.input' end args,
          payload_json ->> '$.toolName' tool, payload_json ->> '$.fileName' filename,
          payload_json ->> '$.id' item, payload_json ->> '$.parentItemId' parent,
          payload_json ->> '$.subagentId' worker, payload_json ->> '$.childThreadId' child,
          payload_json ->> '$.output.agent_id' dispatched, payload_json ->> '$.output.childThreadId' delegated,
          case when type = 'subagent' then payload_json ->> '$.title' end title,
          payload_json ->> '$.model' model
        from orchestration_v2_projection_turn_items
        where thread_id=? and type in ('command_execution','dynamic_tool','file_change','subagent')
        order by rowid limit 20000`,
    )
    .all(threadId);
  // A subagent projection and its matching turn item describe the same attempt.
  // Preserve the turn item's parent link for tool deduplication.
  if (dispatches.length) {
    const projected = new Map(dispatches.map((d) => [d.worker, d]));
    for (const row of rows) {
      if (row.type !== "subagent" || !projected.has(row.worker)) continue;
      Object.assign(row, projected.get(row.worker));
      projected.delete(row.worker);
    }
    rows.push(...projected.values());
  }
  const time = (v) => {
    if (typeof v === "number" || /^\d+$/.test(v)) return Number(v) * (String(v).length === 10 ? 1000 : 1);
    return typeof v === "string" ? Date.parse(v) : NaN;
  };
  // Some providers represent one dispatch as both a tool and a native child.
  // Only collapse explicit links. Concurrent workers can share a name and start time.
  const children = rows.filter((r) => r.type === "subagent");
  const parents = new Set(children.map((r) => r.parent).filter(Boolean));
  const workers = new Set(children.map((r) => r.worker).filter(Boolean));
  const threads = new Set(children.map((r) => r.child).filter(Boolean));
  const actions = [];
  let ordinal = 0;
  for (const r of rows) {
    const start = time(r.started), updated = time(r.updated_at), end = time(r.finished);
    const t = Number.isFinite(start) ? start : Number.isFinite(updated) ? updated : end;
    if (!Number.isFinite(t)) continue;
    const ok = r.status === "failed" ? false : r.status === "completed" ? true : null;
    const resultAt = end >= t ? end : ok !== null && updated >= t ? updated : null;
    if (r.type === "subagent") {
      // Free-form titles, prompts, progress, results and internal identifiers stay local.
      ordinal++;
      const task_name = r.name || /^\/root\/(?:[\w.-]+\/)*([\w.-]{1,60})$/.exec(r.title)?.[1] || "T3 worker " + ordinal;
      const model = /^[\w./:-]{1,60}$/.test(r.model || "") ? r.model : null;
      const nativeStatus = ["running", "completed", "failed", "cancelled", "interrupted"].includes(r.status) ? r.status : null;
      actions.push({ t, tool: "spawn_agent", input: { task_name, model }, ok, resultAt, nativeWorker: true, nativeStatus,
        ...(r.name ? { childId: r.child, exchange: r.exchange || "request", senderConfirmed: !!r.senderConfirmed,
          delivery: r.delivery === "acknowledged" ? "acknowledged" : null, hasResult: !!r.hasResult } : {}) });
    } else if (r.type === "command_execution") {
      actions.push({ t, tool: "shell", cmd: typeof r.args === "string" ? r.args : "", ok });
    } else if (r.type === "file_change") {
      actions.push({ t, tool: "file_change", file: r.filename, ok });
    } else {
      if (/(?:spawn_agent|delegate_task|^Agent|^Task)$/.test(r.tool) &&
          (parents.has(r.item) || workers.has(r.dispatched) || threads.has(r.delegated))) continue;
      actions.push({ t, tool: r.tool || "", input: parse(r.args) || {}, ok, resultAt });
    }
  }
  return actions;
}

// Advisor attempts from snapshot events (logged or inferred).
export function advisorActions(events) {
  const finished = new Set(events.filter((e) => e.payload?.tool === "advisor.py" &&
    ["completion", "warning", "error"].includes(e.type)).map((e) => e.agentId));
  return events
    .filter((e) => e.payload?.tool === "advisor.py" && e.payload.role &&
      (["completion", "warning", "error"].includes(e.type) ||
        (e.type === "assignment" && e.agentId && !e.interval?.to && !finished.has(e.agentId))))
    .map((e) => ({
      t: e.interval?.from || e.timestamp,
      owner: e.parentAgentId,
      advisor: { role: e.payload.role, provider: e.provider, model: e.model || null, outcome: e.payload.outcome, inferred: !!e.inferred },
      resultAt: e.type === "assignment" ? null : e.timestamp,
      ok: e.type === "assignment" ? null : e.type === "completion",
    }));
}

// ---- summary ----
export function buildWorkflow(actions, { coordinator = "Coordinator", model = null, threads = [] } = {}) {
  const steps = [];
  const root = threads.find(thread => thread.depth === 0);
  const lead = { kind: "coordinator", name: coordinator, model, ...(root ? { id: root.id } : {}) };
  const members = new Map(threads.map(thread => [thread.id, thread.depth === 0 ? lead : {
    kind: "subagent", id: thread.id, name: thread.name, model: thread.model, provider: thread.provider,
  }]));
  // Concurrent workers move between stages independently.
  const stagesByOwner = new Map();
  const implemented = new Set();
  for (const a of actions.slice().sort((x, y) => x.t - y.t)) {
    if (!Number.isFinite(a.t)) continue;
    const owner = members.get(a.owner) || lead;
    if (a.advisor) {
      const stage = ROLE_STAGE[a.advisor.role];
      if (!stage) continue;
      stagesByOwner.set(owner, stage);
      steps.push({
        t: a.t,
        stage,
        label: `${a.advisor.role} advisor${a.advisor.inferred ? " (inferred)" : ""}`,
        actor: { kind: "advisor", name: a.advisor.provider || "Unrecorded provider", model: a.advisor.model },
        communication: "advisor",
        sender: owner,
        role: a.advisor.role,
        resultAt: a.resultAt,
        // An inferred shell exit does not confirm an advisor response.
        ok: a.advisor.inferred && a.ok === true ? null : a.ok,
        inferred: !!a.advisor.inferred,
        note: a.advisor.outcome && a.ok === false ? String(a.advisor.outcome).slice(0, 80) : null,
      });
      continue;
    }
    const c = classify(a);
    if (!c || (!c.stage && !c.communication)) continue;
    if (c.stage === "implement") implemented.add(owner);
    const stage = c.communication ? stagesByOwner.get(owner) || "communication" : c.early && !implemented.has(owner) ? "plan" : c.stage;
    if (!c.minor) stagesByOwner.set(owner, stage);
    const child = members.get(a.childId || (c.communication === "message" && a.input?.threadId));
    if (child && a.nativeWorker && !stagesByOwner.has(child)) stagesByOwner.set(child, stage);
    const sender = a.handoff ? { kind: "provider", name: safe(a.handoff.from) || "Unknown sender" }
      : a.sidechain ? { kind: "subagent", name: "subagent", model: null } : owner;
    steps.push({
      t: a.t,
      stage,
      label: c.label,
      actor: child || c.actor || sender,
      ...(c.actor || c.communication ? {
        communication: c.communication || "delegation",
        sender,
        recipient: c.recipient,
        ...(child && c.communication === "message" ? { target: child } : {}),
        ...(c.followup || a.exchange === "followup" ? { followup: true } : {}),
        resultAt: a.resultAt,
        ...(a.nativeWorker ? {
          nativeStatus: a.nativeStatus,
          hasResult: a.hasResult,
          acknowledged: a.delivery === "acknowledged",
        } : {}),
      } : {}),
      ok: a.ok,
      minor: !!c.minor,
    });
  }
  steps.forEach((step, order) => { step.order = order; });
  const definitions = steps.some((s) => s.stage === "communication") ? [["communication", "Communication"], ...STAGES] : STAGES;
  const stages = definitions.map(([id, label]) => {
    const all = steps.filter((s) => s.stage === id);
    const major = all.filter((s) => !s.minor);
    const decisive = major.filter((s) => s.ok !== null);
    const last = decisive.at(-1);
    const actors = new Map();
    for (const s of all) {
      const k = s.actor.id || s.actor.kind + "|" + s.actor.name + "|" + (s.actor.model || "");
      const x = actors.get(k) || { ...s.actor, n: 0, failed: 0 };
      x.n++;
      if (s.ok === false) x.failed++;
      actors.set(k, x);
    }
    return {
      id,
      label,
      status: !all.length ? "skipped" : !major.length ? "light" : last?.ok === false ? "failed" : decisive.length ? "done" : "unknown",
      count: major.length,
      minor: all.length - major.length,
      failures: major.filter((s) => s.ok === false).length,
      first: all[0]?.t || null,
      last: all.at(-1)?.t || null,
      actors: [...actors.values()].sort((a, b) => b.n - a.n),
      steps: major.filter((s, i) => i >= major.length - 60 || (s.communication && s.communication !== "handoff"))
        .map(({ minor, ...s }) => s),
    };
  });
  // Order the stages actually happened in, merging consecutive steps of one stage.
  const flow = [];
  for (const s of steps.filter((x) => !x.minor)) {
    const cur = flow.at(-1);
    if (cur && cur.stage === s.stage) {
      cur.to = s.t;
      cur.n++;
      if (s.ok !== null) cur.ok = s.ok;
    } else flow.push({ stage: s.stage, from: s.t, to: s.t, n: 1, ok: s.ok });
  }
  // Hand-offs between stages, over the whole session: forward moves and loops back (rework).
  const order = Object.fromEntries(definitions.map(([id], i) => [id, i]));
  const edges = new Map();
  for (let i = 1; i < flow.length; i++) {
    const from = flow[i - 1].stage, to = flow[i].stage;
    const k = from + ">" + to;
    const e = edges.get(k) || { from, to, n: 0, back: order[to] < order[from], last: 0 };
    e.n++;
    e.last = flow[i].from;
    edges.set(k, e);
  }
  return {
    coordinator: lead,
    stages,
    flow: flow.slice(-60),
    edges: [...edges.values()],
    start: flow[0]?.stage || null,
    end: flow.at(-1)?.stage || null,
    total: steps.filter((s) => !s.minor).length,
  };
}
