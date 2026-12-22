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
  if (/^(Agent|Task)$/.test(name)) {
    const kind = safe(input.subagent_type, 40) || "general-purpose";
    const stage = kind === "Explore" ? "research" : kind === "Plan" ? "architecture" : intentStage((input.description || "") + " " + (input.prompt || "").slice(0, 400));
    return { stage, label: "Subagent: " + (safe(input.description, 60) || kind), actor: { kind: "subagent", name: kind, model: safe(input.model, 40) } };
  }
  if (/^(spawn_agent|mcp__t3-code__delegate_task)$/.test(name)) {
    const text = String(input.message || input.task || input.prompt || "");
    return { stage: intentStage(text.slice(0, 400)), label: "Delegated a task", actor: { kind: "subagent", name: name === "spawn_agent" ? "Codex worker" : "T3 delegate", model: safe(input.model, 40) } };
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
      byId.get(a.call_id).ok = code ? code === "0" : true;
    }
  }
  return out;
}

export function actionsFromT3(db, threadId) {
  return db
    .prepare(
      "select updated_at t, type, status, json_extract(payload_json,'$.input') args, json_extract(payload_json,'$.toolName') tool, json_extract(payload_json,'$.fileName') filename from orchestration_v2_projection_turn_items where thread_id=? and type in ('command_execution','dynamic_tool','file_change') order by rowid limit 20000",
    )
    .all(threadId)
    .map((r) => {
      const ok = r.status === "failed" ? false : r.status === "completed" ? true : null;
      const t = Date.parse(r.t);
      if (r.type === "command_execution") return { t, tool: "shell", cmd: typeof r.args === "string" ? r.args : "", ok };
      if (r.type === "file_change") return { t, tool: "file_change", file: r.filename, ok };
      return { t, tool: r.tool || "", input: parse(r.args) || {}, ok };
    });
}

// Advisor attempts from snapshot events (logged or inferred).
export function advisorActions(events) {
  return events
    .filter((e) => e.payload?.tool === "advisor.py" && e.payload.role && ["completion", "warning", "error"].includes(e.type))
    .map((e) => ({
      t: e.interval?.from || e.timestamp,
      advisor: { role: e.payload.role, provider: e.provider, model: e.model || null, outcome: e.payload.outcome, inferred: !!e.inferred },
      ok: e.type === "completion",
    }));
}

// ---- summary ----
export function buildWorkflow(actions, { coordinator = "Coordinator", model = null } = {}) {
  const steps = [];
  let implemented = false;
  for (const a of actions.slice().sort((x, y) => x.t - y.t)) {
    if (!Number.isFinite(a.t)) continue;
    if (a.advisor) {
      const stage = ROLE_STAGE[a.advisor.role];
      if (!stage) continue;
      steps.push({
        t: a.t,
        stage,
        label: `${a.advisor.role} advisor${a.advisor.inferred ? " (inferred)" : ""}`,
        actor: { kind: "advisor", name: a.advisor.provider, model: a.advisor.model },
        ok: a.ok,
        note: a.advisor.outcome && a.ok === false ? String(a.advisor.outcome).slice(0, 80) : null,
      });
      continue;
    }
    const c = classify(a);
    if (!c || !c.stage) continue;
    if (c.stage === "implement") implemented = true;
    steps.push({
      t: a.t,
      stage: c.early && !implemented ? c.early : c.stage,
      label: c.label,
      actor: c.actor || (a.sidechain ? { kind: "subagent", name: "subagent", model: null } : { kind: "coordinator", name: coordinator, model }),
      ok: a.ok,
      minor: !!c.minor,
    });
  }
  steps.sort((a, b) => a.t - b.t);
  const stages = STAGES.map(([id, label]) => {
    const all = steps.filter((s) => s.stage === id);
    const major = all.filter((s) => !s.minor);
    const decisive = major.filter((s) => s.ok !== null);
    const last = decisive.at(-1);
    const actors = new Map();
    for (const s of all) {
      const k = s.actor.kind + "|" + s.actor.name + "|" + (s.actor.model || "");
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
      steps: major.slice(-60).map(({ minor, ...s }) => s),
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
  const order = Object.fromEntries(STAGES.map(([id], i) => [id, i]));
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
    stages,
    flow: flow.slice(-60),
    edges: [...edges.values()],
    start: flow[0]?.stage || null,
    end: flow.at(-1)?.stage || null,
    total: steps.filter((s) => !s.minor).length,
  };
}
