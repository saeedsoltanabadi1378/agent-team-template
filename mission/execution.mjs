import { buildWorkflow } from "./workflow.mjs";

// Display identities are scoped by role and model. A provider can be both lead and advisor.
export const actorKey = (actor) => actor.id || JSON.stringify([actor.kind, actor.name, actor.model || null]);

export function outcome(step) {
  if (step.communication === "handoff") return "Transferred";
  if (step.communication === "worker" && step.ok == null) {
    if (step.nativeStatus === "running") return "Running";
    if (step.nativeStatus === "interrupted") return "Interrupted";
    if (["cancelled", "canceled"].includes(step.nativeStatus)) return "Cancelled";
  }
  if (step.ok === false) return step.note || "Failed";
  if (step.ok !== true) return "No result recorded";
  if (step.communication === "delegation") return "Dispatch accepted";
  if (step.communication === "message") return "Sent";
  return "Completed";
}

export function execution(workflow) {
  const steps = workflow.stages.flatMap((stage) => stage.steps).sort((a, b) => a.t - b.t || a.order - b.order);
  const nodes = [];
  const entries = [];
  const lead = workflow.coordinator || { kind: "coordinator", name: "Coordinator" };
  const workers = new Map();
  for (const step of steps) {
    if (!["worker", "delegation"].includes(step.communication)) continue;
    const worker = step.actor;
    for (const alias of new Set([worker.name, worker.name.replace(/^\/root\//, ""), worker.id].filter(Boolean))) {
      const previous = workers.get(alias);
      // Reused names do not establish which of two distinct workers received a message.
      workers.set(alias, previous === null || (previous && actorKey(previous) !== actorKey(worker)) ? null : worker);
    }
  }
  for (const step of steps) {
    const { t, stage, communication, actor, ok, resultAt, label } = step;
    const from = step.sender || (communication ? lead : actor);
    let to = communication ? actor : null;
    if (communication === "handoff") to = { kind: "provider", name: step.recipient || "Unknown recipient" };
    if (communication === "message")
      to = step.target ||
        workers.get(step.recipient) || { kind: "recipient", name: step.recipient || "Unknown recipient" };
    const prev = nodes.at(-1);
    const retry =
      communication === "advisor" &&
      prev?.step.communication === "advisor" &&
      actorKey(from) === actorKey(prev.from) &&
      prev.step.role === step.role &&
      prev.step.ok === false &&
      Number.isFinite(prev.step.resultAt) &&
      prev.step.resultAt <= t;
    const action = step.followup
      ? "Follow-up"
      : retry
        ? "Retry"
        : {
            advisor: "Request",
            delegation: "Delegate",
            worker: "Delegate",
            message: "Message",
            handoff: "Handoff",
          }[communication] || "Local action";
    const same =
      !to &&
      prev &&
      !prev.to &&
      stage === prev.step.stage &&
      ok === prev.step.ok &&
      actorKey(from) === actorKey(prev.from);
    const id = same ? prev.id : [stage, t, step.order].join("-");
    const returned =
      ["advisor", "worker"].includes(communication) &&
      step.hasResult !== false &&
      !step.inferred &&
      typeof ok === "boolean" &&
      Number.isFinite(resultAt) &&
      resultAt >= t;
    if (same) {
      prev.count++;
      prev.last = step;
    } else {
      nodes.push({ id, step, last: step, from, to, action, returned, count: 1 });
    }
    const status = outcome(step);
    const base = { id, stage, from, to, t, action, label, communication };
    // A dispatch acknowledgement is not evidence that the worker finished or replied.
    if (returned) {
      entries.push(base, {
        ...base,
        from: to,
        to: from,
        t: resultAt,
        action: ok ? "Result" : "Error",
        status,
        ok,
        acknowledged: step.acknowledged,
        elapsed: resultAt - t,
      });
    } else {
      entries.push({ ...base, status, ok });
    }
  }
  return { nodes, entries: entries.sort((a, b) => a.t - b.t) };
}

// Retain dispatch and return as separate events even when other workers start in between.
export function agentExchanges(entries) {
  const participants = new Map();
  const exchanges = [];
  for (const e of entries) {
    if (!e.to || e.communication === "handoff" || actorKey(e.from) === actorKey(e.to)) continue;
    const peer = e.from.kind === "subagent" && e.to.kind === "subagent";
    for (const a of [e.from, e.to]) participants.set(actorKey(a), a);
    exchanges.push({ ...e, peer });
  }
  const agents = [...participants.values()].sort(
    (a, b) => Number(b.kind === "coordinator") - Number(a.kind === "coordinator"),
  );
  return { agents, exchanges };
}

export function sampleWorkflow() {
  const start = new Date().setHours(14, 0, 0, 0);
  const at = (minutes) => start + minutes * 60000;
  const advisor = (minute, role, provider, model, seconds, outcome = "success") => ({
    t: at(minute),
    resultAt: at(minute) + seconds * 1000,
    advisor: { role, provider, model, outcome },
    ok: outcome === "success",
  });
  return buildWorkflow(
    [
      {
        t: at(5),
        tool: "Agent",
        childId: "explore",
        input: { subagent_type: "Explore", description: "Map the workflow code" },
        ok: true,
      },
      { t: at(6), nativeWorker: true, childId: "layout", ok: true, resultAt: at(8) },
      { t: at(7), owner: "explore", childId: "layout", tool: "SendMessage", input: { recipient: "Layout" }, ok: true },
      advisor(9, "design", "Antigravity", "neon-med", 24),
      advisor(14, "frontend", "OpenCode", "nemotron", 4, "Quota reached"),
      advisor(15, "frontend", "Antigravity", "neon-med", 19),
      ...["workflow.tsx", "style.css", "workflow.mjs"].map((file, i) => ({
        t: at(18) + i * 1000,
        tool: "file_change",
        file,
        ok: true,
      })),
      { t: at(21), tool: "shell", cmd: "node --test", ok: false },
      { t: at(24), tool: "SendMessage", input: { recipient: "Explore" }, ok: true },
      { t: at(29), tool: "shell", cmd: "node --test", ok: true },
      advisor(30, "review", "Antigravity", "opus", 21),
    ],
    {
      coordinator: "Claude Code",
      model: "Sonnet",
      threads: [
        { id: "lead", depth: 0 },
        { id: "explore", depth: 1, name: "Explore", provider: "Claude Code", model: "Haiku" },
        { id: "layout", depth: 1, name: "Layout", provider: "Codex", model: "GPT" },
      ],
    },
  );
}
