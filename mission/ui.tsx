import { Office } from "./office";
import { Parallel } from "./parallel";
import { PlanPanel } from "./plan";
import { TeamPanel } from "./team";
import { useAttention, AttentionBell, AttentionBanner, SessionAttention } from "./attention";
import { TicketList, TicketView, TicketChips, keysIn } from "./tickets";
import { WorkflowPanel } from "./workflow";
import { SessionHints } from "./hints";
import { SessionInsights, TeamInsights } from "./insights";
import { groupSessions } from "./session-group.mjs";
import { useSkills, SkillList, SkillsOverview, SkillView, SKILL_FILTERS } from "./skills";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Radar,
  Activity,
  Network,
  Monitor,
  Search,
  ChevronDown,
  Users,
  CheckCheck,
  Timer,
  Coins,
  TriangleAlert,
  Folder,
  PanelLeft,
  X,
  Terminal,
  Menu,
  Copy,
  Pencil,
  Ticket,
  Bot,
  LayoutDashboard,
  FileText,
  ListTree,
  Inbox,
  Sparkles,
  ChevronRight,
  Lightbulb,
} from "lucide-react";
const colors = ["#ffa071", "#61ebbc", "#83b4ff", "#cb9aff", "#ffd374", "#9aa3ad"];
const clock = (t) => new Date(t).toLocaleTimeString("en-GB");
const duration = (t) =>
  Math.floor(t / 60000) + "m " + Math.floor((t / 1000) % 60) + "s";
function demo(names, now) {
  return names.map((provider, i) => ({
    provider,
    sessionId: "demo-" + i,
    model: ["Sonnet", "GPT", "Gemini", "Nemotron", "Gemini Pro"][i],
    skill: [
      "team-architect",
      "team-backend-developer",
      "team-designer",
      "team-qa",
      "team-reviewer",
    ][i],
    evidence: "demo",
    taskId: "D-" + i,
    source: "Demo",
    project: "Orbit",
    timestamp: now - 1000 * i,
    start: now - [125000, 91000, 68000, 103000, 16000][i],
    interval: {
      from: now - [125000, 91000, 68000, 103000, 16000][i],
      to: i === 3 ? now - 32000 : i === 4 ? now - 3000 : null,
    },
    toolInterval: {
      from: now - [58000, 50000, 45000, 61000, 13000][i],
      to: i === 3 ? now - 36000 : i === 4 ? now - 8000 : null,
    },
    type: ["assignment", "message", "tool", "completion", "waiting"][i],
    status: ["working", "communicating", "thinking", "completed", "waiting"][i],
    dependencies: i === 4 ? ["D-1", "D-3"] : [],
    from: [null, names[0], names[0], names[2], names[1]][i],
    payload: {
      tool: [
        "Plan API",
        "Share schema",
        "Design layout",
        "Run tests",
        "Review merge",
      ][i],
    },
    tokens: 1250 + i * 500,
    cost: 0.02,
  }));
}
// Sidebar label: local nickname, then the source's own title, then a short id.
const sessionName = (c, aliases) =>
  aliases[c.key] ||
  c.title ||
  "Untitled " + c.name + " session \u00b7 " + (c.ref || c.key).slice(-8);
const label = (e) =>
  [e?.type, e?.operation, e?.payload?.tool, e?.payload?.file, e?.phase]
    .filter(Boolean)
    .join(" · ");
const action = (e) =>
  e?.operation ||
  {
    terminal: "Running a command",
    thinking: "Thinking",
    message: "Exchanging messages",
    file: "File activity",
    assignment: "Starting a task",
    completion: "Task completed",
    error: "Error reported",
    tool: "Calling a tool",
    delegation: "Delegating work",
    handoff: "Transferring context",
    waiting: "Awaiting input",
    warning: "Warning reported",
  }[e?.type] ||
  e?.type ||
  "No activity";
function Feed({ rows, pick }) {
  return (
    <div className="rows">
      {rows.map((e, i) => (
        <button key={i} onClick={() => pick(e)}>
          <time title={new Date(e.timestamp).toLocaleString()}>
            {clock(e.timestamp)}
          </time>
          <b style={{ color: e.color }} title={e.provider}>{e.agentName || e.provider}</b>
          <span>
            {label(e)}{" "}
            {e.skill && (
              <strong>
                {e.skill} · {e.evidence}
              </strong>
            )}
          </span>
          <small>{e.model}</small>
          <small>{e.source || "CLI"}</small>
        </button>
      ))}
      {!rows.length && <p>No matching activity</p>}
    </div>
  );
}
const ago = (t, now = Date.now()) => {
  const m = Math.max(0, Math.round((now - t) / 60000));
  return m < 1 ? "just now" : m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago";
};
// Today / Yesterday / This week / Older, from local midnight.
const dayGroup = (t, now) => {
  const d0 = new Date(now);
  d0.setHours(0, 0, 0, 0);
  const day = 86400000;
  return t >= d0.getTime() ? "Today" : t >= d0.getTime() - day ? "Yesterday" : t >= d0.getTime() - 6 * day ? "This week" : "Older";
};
// Status dot: waiting on you > problem > running (activity in the last 2 minutes) > idle.
const sessionState = (c, flags, now) =>
  flags[c.key] === "action" ? "waiting" : flags[c.key] === "warn" ? "failed" : now - c.t < 120000 ? "running" : "idle";
const STATE_LABEL = { waiting: "Waiting on you", failed: "Problem", running: "Running", idle: "Idle" };
const SessionList = React.memo(function SessionList({
  entries,
  selected,
  aliases,
  openSession,
  flags,
  minute,
}) {
  const list = React.useRef(null);
  useEffect(() => {
    const box = list.current,
      row = box.querySelector('[aria-current="page"]');
    if (!row) {
      box.scrollTop = 0;
      return;
    }
    if (
      row.offsetTop < box.scrollTop ||
      row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight
    )
      box.scrollTop = row.offsetTop - 40;
  }, [selected, entries.length === 0]);
  const now = minute * 60000;
  // Arrow keys move between rows; Enter/Space opens (native button).
  const keys = (e) => {
    if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
    const rows = [...list.current.querySelectorAll("button[data-session]")];
    const i = rows.indexOf(document.activeElement);
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };
  let group = "";
  return (
    <div ref={list} className="session-list" onKeyDown={keys}>
      {entries.map((c) => {
        const title = sessionName(c, aliases);
        const g = dayGroup(c.t, now);
        const head = g !== group ? (group = g) : null;
        const state = sessionState(c, flags, now);
        const ticket = keysIn(aliases[c.key] || c.title)[0];
        return (
          <React.Fragment key={c.key}>
            {head && <h3 className="group">{head}</h3>}
            <button
              data-session={c.key}
              aria-current={selected === c.key ? "page" : undefined}
              onClick={() => openSession(c.key)}
              title={title + " / " + (c.ref || c.key)}
            >
              <i className={"dot " + state} aria-label={STATE_LABEL[state]} title={STATE_LABEL[state]} />
              <b>{title}</b>
              {ticket && !title.startsWith(ticket) && <code className="chip">{ticket}</code>}
              <small>
                {[c.name, c.provider].filter(Boolean).join(" / ")}
                {c.members?.length ? " · With subagents" : ""}
                {aliases[c.key] && c.title ? " · " + c.title : ""}
              </small>
              <time dateTime={Number.isFinite(c.t) ? new Date(c.t).toISOString() : undefined} title={new Date(c.t).toLocaleString()}>
                {ago(c.t, Date.now())}
              </time>
            </button>
          </React.Fragment>
        );
      })}
      {!entries.length && (
        <p className="empty-line">
          <Inbox size={16} /> No matching sessions
        </p>
      )}
    </div>
  );
});
function SessionTeam({ threads, agents, pick }) {
  const children = threads.filter(t => t.depth > 0);
  if (!children.length) return null;
  const dispatches = children.reduce((n, t) => n + t.attempts, 0);
  return (
    <section className="card session-team" aria-label="Session subagents">
      <h2 className="card-title"><Users size={16}/> Subagents <small>{children.length}</small>
        <span>{dispatches} {dispatches === 1 ? "dispatch" : "dispatches"}</span>
      </h2>
      <div className="team-members">
        {children.map(t => {
          const agent = agents.find(a => a.e.agentId === t.id);
          const parent = t.depth > 1 && threads.find(p => p.id === t.parentId);
          const status = t.status || "unknown";
          return (
            <button key={t.id} disabled={!agent} onClick={() => pick(agent.id)} title={t.name + " · " + (t.model || t.provider)}>
              <span className="member-name"><Bot size={15} />{t.name}</span>
              <span className={"member-state " + status}>{status}</span>
              <small>{[t.provider, t.model, parent && "via " + parent.name].filter(Boolean).join(" · ")}</small>
              <small>{t.attempts} {t.attempts === 1 ? "dispatch" : "dispatches"} <ChevronRight /></small>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function RunHistory({ total, rows, lane, pick, limit = 0, more }) {
  if (!total.length) return null;
  const ordered = total.slice().sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  const shown = limit ? ordered.slice(0, limit) : ordered;
  return (
    <section className="card">
      <h2 className="card-title">
        <ListTree size={16} /> Runs <small>{total.length}</small>
        {limit > 0 && total.length > limit && (
          <button className="link" onClick={more}>
            See all
          </button>
        )}
      </h2>
      {!limit && (
        <div className="sequence" aria-label="Runs from oldest to newest">
          {ordered
            .slice()
            .reverse()
            .map((e) => (
              <button
                key={lane(e) + e.taskId}
                style={{ background: e.color }}
                aria-label={e.provider + " " + e.taskId}
                title={[e.provider, e.model, action(e), clock(e.timestamp)].filter(Boolean).join(" / ")}
                onClick={() => pick({ ...e, runOnly: true })}
              />
            ))}
        </div>
      )}
      <div className="runs-head" aria-hidden="true">
        <span />
        <span>Updated</span>
        <span>Provider</span>
        <span>Model</span>
        <span>Skills</span>
        <span>Last action</span>
        <span />
      </div>
      <div className={"runs" + (limit ? " runs-compact" : "")}>
        {shown.map((e) => {
          const run = rows.filter((r) => r.taskId === e.taskId && lane(r) === lane(e));
          const skills = [...new Set(run.filter((r) => r.skill).map((r) => r.skill))];
          const runState =
            e.type === "error" || run.some((r) => r.type === "error")
              ? "failed"
              : e.type === "warning"
                ? "waiting"
                : e.type === "completion"
                  ? "done"
                  : ["working", "thinking", "communicating"].includes(e.status)
                    ? "running"
                    : "idle";
          const runStateLabel =
            runState === "failed"
              ? "Error"
              : runState === "waiting"
                ? "Warning"
                : runState === "done"
                  ? "Completed"
                  : runState === "running"
                    ? "Running"
                    : "Idle";
          const visibleSkills = skills.slice(0, 2);
          const extraSkills = skills.length - visibleSkills.length;
          const timeTitle =
            "Last activity: " +
            new Date(e.timestamp).toLocaleString() +
            (e.start && e.start !== e.timestamp ? "\nStarted: " + new Date(e.start).toLocaleString() : "");
          return (
            <button key={lane(e) + e.taskId} onClick={() => pick({ ...e, runOnly: true })}>
              <i className={"dot " + runState} aria-label={runStateLabel} title={runStateLabel} />
              <time title={timeTitle}>{ago(e.timestamp)}</time>
              <b style={{ color: e.color }} title={e.agentName || e.provider}>{e.agentName || e.provider}</b>
              <span className="run-model" title={e.model || ""}>
                {e.model || <i className="muted">Unreported</i>}
              </span>
              <span className="run-skills" title={skills.join(", ")}>
                {visibleSkills.length ? (
                  <>
                    {visibleSkills.map((sk) => (
                      <code key={sk} className="skill-chip">
                        {sk}
                      </code>
                    ))}
                    {extraSkills > 0 && <code className="skill-chip more">+{extraSkills}</code>}
                  </>
                ) : (
                  <i className="muted">—</i>
                )}
              </span>
              <small className="run-action" title={action(e)}>
                {action(e)}
              </small>
              <ChevronRight size={14} className="run-chev" aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </section>
  );
}
const TABS = [
  ["overview", "Overview", LayoutDashboard],
  ["plan", "Plan & decisions", FileText],
  ["agents", "Agents", Bot],
  ["insights", "Insights", Lightbulb],
  ["activity", "Activity", Activity],
];
function App() {
  const [data, set] = useState({ events: [], providers: [], warnings: [] }),
    [online, connect] = useState(false),
    [now, tick] = useState(Date.now()),
    [sim, toggle] = useState(false),
    [map, view_] = useState(false),
    [chosen, pick] = useState(""),
    [q, search] = useState(""),
    [who, filter] = useState(""),
    [kind, select] = useState("");
  const [key, choose] = useState(location.hash.slice(1)),
    [source, scope] = useState("");
  useEffect(() => {
    const change = () => {
      choose(location.hash.slice(1));
      pick("");
      filter("");
      search("");
      select("");
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    const s = new EventSource("/events?session=" + encodeURIComponent(key));
    s.onmessage = (e) => {
      const next = JSON.parse(e.data);
      const { sessions, roots } = groupSessions(next.catalog);
      next.catalog = sessions;
      if (roots.has(key)) {
        const parent = roots.get(key);
        history.replaceState(null, "", "#" + parent);
        choose(parent);
        pick("");
        return;
      }
      if (!key && next.catalog.length) {
        const initial =
          next.catalog.find((c) => c.name === "T3") || next.catalog[0];
        history.replaceState(null, "", "#" + initial.key);
        choose(initial.key);
      }
      set(next);
      connect(true);
    };
    s.onerror = () => connect(false);
    const t = setInterval(() => tick(Date.now()), 1000);
    return () => {
      clearInterval(t);
      s.close();
    };
  }, [key]);
  const [term, findSession] = useState("");
  const [aliases, rename] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("mission.names") || "{}");
    } catch {
      return {};
    }
  });
  const [sidebar, showSidebar] = useState(false); // drawer, below 1100px only
  const [tab, setTab] = useState(() => localStorage.getItem("mission.tab") || "overview");
  const [copied, setCopied] = useState(false);
  const att = useAttention(sim);
  const searchBox = React.useRef(null);
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const view =
    key === "advisors"
      ? "advisors"
      : key === "insights"
        ? "insights"
        : key === "tickets" || key.startsWith("ticket:")
        ? "tickets"
        : key === "skills" || key.startsWith("skill:")
          ? "skills"
          : "sessions";
  const [skillKind, setSkillKind] = useState("");
  const skillData = useSkills(view === "skills" && !sim);
  useEffect(() => {
    if (view === "sessions" && key && key !== "all-t3") localStorage.setItem("mission.lastSession", key);
    if (key.startsWith("ticket:")) localStorage.setItem("mission.lastTicket", key);
    if (key.startsWith("skill:")) localStorage.setItem("mission.lastSkill", key);
  }, [key]);
  const chooseTab = (t) => {
    setTab(t);
    try {
      localStorage.setItem("mission.tab", t);
    } catch {}
  };
  // Ctrl/Cmd+K: jump to the search box.
  useEffect(() => {
    const k = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        showSidebar(true);
        setTimeout(() => searchBox.current?.focus(), 0);
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  const catalog = data.catalog || [];
  const current = catalog.find((c) => c.key === key);
  const matches = React.useMemo(
    () =>
      catalog.filter(
        (c) =>
          (!source || c.name === source) &&
          [
            c.ref,
            c.key,
            c.name,
            c.provider,
            c.title,
            aliases[c.key],
            ...(c.members || []).flatMap(m => [m.key, m.title, aliases[m.key]]),
            new Date(c.t).toLocaleString(),
          ]
            .join(" ")
            .toLowerCase()
            .includes(term.trim().toLowerCase()),
      ),
    [catalog, source, aliases, term],
  );
  const openSession = React.useCallback((id) => {
    location.hash = id;
    showSidebar(false);
    window.scrollTo(0, 0);
  }, []);
  const ticketId = key.startsWith("ticket:") ? key.slice(7) : null;
  const openTicket = (k) => openSession("ticket:" + k);
  const skillId = key.startsWith("skill:") ? key.slice(6) : null;
  const openSkill = (id) => openSession(id ? "skill:" + id : "skills");
  const skill = skillId && skillData?.skills ? skillData.skills.find((s) => s.id === skillId) || skillData.skills.find((s) => s.name === skillId) : null;
  const threads = !sim && data.key === key ? data.details?.threads || [] : [];
  const members = new Map(threads.map(t => [t.id, t]));
  const lane = (e) => e.laneId || e.provider + ":" + (e.agentId || e.sessionId);
  const names = sim
    ? data.providers.filter((p) => p !== "Unrecorded provider")
    : [
        ...new Set(
          (data.key === key ? data.events : []).map((e) => e.provider),
        ),
      ];
  const rows = (
    sim ? demo(names, now) : data.key === key ? data.events : []
  ).map((e) => ({
    ...e,
    laneId: members.has(e.agentId) ? e.agentId : undefined,
    agentName: members.get(e.agentId)?.depth ? members.get(e.agentId).name : e.agentName,
    color: colors[data.providers.indexOf(e.provider)],
  }));
  const agents = [...new Set(rows.map(lane))].sort().map((id) => {
    const history = rows.filter((e) => lane(e) === id),
      e = history.find((r) => r.type !== "usage") || history[0],
      name = e.agentName || e.provider,
      i = data.providers.indexOf(e.provider),
      session = history.filter((r) => r.sessionId === e.sessionId);
    const state = !e
      ? "unavailable"
      : now - e.timestamp > 90000
        ? "idle"
        : e.status;
    return {
      name,
      id,
      model: e.model || session.find((r) => r.model)?.model,
      skill: session.find(
        (r) => r.skill && (e.taskId ? r.taskId === e.taskId : r === e),
      ),
      i,
      e,
      history,
      session,
      state,
      color: colors[i],
      active: ["working", "thinking", "communicating", "waiting"].includes(
        state,
      ),
    };
  });
  const selected = agents.find(
    (x) => x.id === (chosen?.provider ? lane(chosen) : chosen),
  );
  const a =
      chosen?.provider && selected
        ? {
            ...selected,
            e: chosen,
            state: chosen.status,
            session: selected.history.filter(
              (x) =>
                x.sessionId === chosen.sessionId &&
                (!chosen.runOnly || x.taskId === chosen.taskId),
            ),
          }
        : selected,
    latest = rows[0],
    active = agents.filter((x) => x.active).length;
  const usage = agents
    .find((x) => latest && x.id === lane(latest))
    ?.history.find((e) => e.tokens != null && e.project === latest.project);
  const tasks = new Map();
  for (const r of rows)
    if (r.type !== "usage" && r.taskId && !tasks.has(r.sessionId + r.taskId))
      tasks.set(r.sessionId + r.taskId, r);
  const total = [...tasks.values()],
    done = total.filter((r) => r.type === "completion").length;
  const memberLabel = (id) => members.get(id)?.name || id;
  const links = [
    ...new Set(
      rows.flatMap((e) => [
        ...(e.parentAgentId && e.parentAgentId !== e.agentId
          ? [memberLabel(e.parentAgentId) + " → " + memberLabel(e.agentId) + " · subagent"]
          : []),
        ...(e.recipient
          ? [memberLabel(e.agentId) + " → " + memberLabel(e.recipient) + " · message"]
          : []),
        ...(e.dependencies || []).map(
          (d) => d + " → " + e.taskId + " · prerequisite",
        ),
      ]),
    ),
  ];
  const seenEdges = new Set();
  const edges = rows.flatMap(e => {
    const parent = e.parentAgentId && agents.find(a => a.id === e.parentAgentId);
    const from = parent || (e.from && agents.filter(a => a.name === e.from).length === 1 && agents.find(a => a.name === e.from));
    if (!from || from.id === lane(e)) return [];
    const edge = JSON.stringify([from.id, lane(e)]);
    if (seenEdges.has(edge)) return [];
    seenEdges.add(edge);
    return [{ ...e, from: from.name, fromId: from.id }];
  });
  const point = (i) => [
    50 + 37 * Math.sin((i * 2 * Math.PI) / agents.length),
    50 - 37 * Math.cos((i * 2 * Math.PI) / agents.length),
  ];
  const errorCount = rows.filter((e) => e.type === "error").length;
  const warningCount =
    data.warnings.length + rows.filter((e) => e.type === "warning").length;
  const pendingCount = total.filter(
    (x) => !["completion", "error", "warning"].includes(x.type),
  ).length;
  const metrics = [
    {
      Icon: Users,
      name: "Agents",
      value: agents.length,
      note:
        active +
        " active · " +
        agents.filter((x) => x.state === "idle").length +
        " idle",
    },
    {
      Icon: CheckCheck,
      name: "Tasks",
      value: done + " / " + tasks.size,
      note: pendingCount + " pending",
      title: "Pending count is inferred from task IDs",
      progress: tasks.size ? done / tasks.size : 0,
    },
    {
      Icon: Timer,
      name: "Run duration",
      value: latest?.start
        ? duration(
            (["error", "completion"].includes(latest.type)
              ? latest.timestamp
              : now) - latest.start,
          )
        : "—",
      note: "Latest run · " + (latest?.provider || "Unavailable"),
    },
    {
      Icon: Coins,
      name: "Tokens",
      value: usage?.tokens ?? "—",
      note:
        usage?.cost != null
          ? "$" + usage.cost.toFixed(3)
          : "Cost unavailable",
    },
    {
      Icon: TriangleAlert,
      name: "Errors",
      value: errorCount,
      note: warningCount + " warnings",
      danger: errorCount > 0,
      onClick:
        errorCount > 0
          ? () => {
              select("error");
              chooseTab("activity");
            }
          : undefined,
      ariaLabel:
        errorCount > 0
          ? `${errorCount} error${errorCount === 1 ? "" : "s"}, view in Activity`
          : undefined,
    },
  ];
  const known = new Set(catalog.map((c) => c.key));
  const coordinator = (() => {
    const t = ((current?.name || "") + " " + (current?.provider || "")).toLowerCase();
    return /claude/.test(t) ? "claude" : /codex/.test(t) ? "codex" : /gemini|antigravity/.test(t) ? "antigravity" : /opencode/.test(t) ? "opencode" : "claude";
  })();
  const loading = !sim && view === "sessions" && data.key !== key;
  const goto = (v) => {
    findSession("");
    if (v === "advisors") location.hash = "advisors";
    else if (v === "insights") location.hash = "insights";
    else if (v === "tickets") location.hash = (localStorage.getItem("mission.lastTicket") || "tickets");
    else if (v === "skills") location.hash = "skills";
    else location.hash = localStorage.getItem("mission.lastSession") || catalog[0]?.key || "";
    showSidebar(false);
  };
  const flags = att.bySession;
  const status = sim
    ? "running"
    : key === "all-t3"
      ? null
      : flags[key] === "action"
        ? "waiting"
        : flags[key] === "warn"
          ? "failed"
          : latest && now - latest.timestamp < 90000
            ? "running"
            : "idle";
  const started = rows.length ? Math.min(...rows.map((e) => e.start || e.timestamp)) : null;
  const shownMetrics = metrics.filter((m) => m.value !== "—" && m.value !== "" && m.value != null);
  const activeTab = TABS.some(([id]) => id === tab) ? tab : "overview";
  const tabKeys = (e) => {
    const i = TABS.findIndex(([id]) => id === activeTab);
    const j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : null;
    if (j === null) return;
    e.preventDefault();
    const next = TABS[(j + TABS.length) % TABS.length][0];
    chooseTab(next);
    setTimeout(() => document.getElementById("tab-" + next)?.focus(), 0);
  };
  const renameSession = () => {
    const result = window.prompt("Session nickname (saved in this browser only)", aliases[key] || "");
    if (result === null) return;
    const next = { ...aliases, [key]: result.trim().slice(0, 60) };
    try {
      localStorage.setItem("mission.names", JSON.stringify(next));
    } catch {
      window.alert("Browser storage unavailable. Name lasts until reload.");
    }
    rename(next);
  };
  const title = sim ? "Demo office" : key === "all-t3" ? "All T3 sessions" : current ? sessionName(current, aliases) : "Session";
  const hasRail = view !== "advisors" && view !== "insights";
  const railName = view === "tickets" ? "Tickets" : view === "skills" ? "Skills" : "Sessions";
  const officeShell = (
    <section className="card office-card">
      <h2 className="card-title">
        <Monitor size={16} /> Office floor
        <span className="seg" role="group" aria-label="Office view">
          <button aria-pressed={!map} onClick={() => view_(false)}>
            <Monitor /> Office
          </button>
          <button aria-pressed={map} onClick={() => view_(true)}>
            <Network /> Flow map
          </button>
        </span>
      </h2>
      {map ? (
        <>
          <div className="map">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none">
              {edges.map((e, i) => {
                const [x, y] = point(agents.findIndex((a) => a.id === e.fromId)),
                  [u, v] = point(agents.findIndex((a) => a.id === lane(e)));
                return (
                  <line key={i} x1={x} y1={y} x2={u} y2={v} stroke={e.color} strokeWidth=".5" className={now - e.timestamp < 10000 ? "pulse" : ""} />
                );
              })}
            </svg>
            {agents.map((x) => {
              const [left, top] = point(agents.indexOf(x));
              return (
                <button key={x.id} style={{ left: left + "%", top: top + "%", color: x.color }} onClick={() => pick(x.id)}>
                  {x.name}
                  <br />
                  {x.state}
                </button>
              );
            })}
          </div>
          <p className="map-note">
            {edges.length
              ? edges.slice(0, 6).map((e) => e.from + " → " + (e.agentName || e.provider) + " · " + e.type).join("　")
              : "No explicit handoffs in this window."}
            　{active} active lanes* · {done}/{tasks.size} tasks complete
          </p>
          {!links.length && <p className="map-note">Parent sessions, message recipients and dependencies unavailable.</p>}
          {links.map((x) => (
            <p className="map-note" key={x}>{x}</p>
          ))}
        </>
      ) : agents.length ? (
        <Office agents={agents} pick={pick} action={action} />
      ) : (
        <p className="empty-line">
          <Inbox size={16} /> No agents in this session's recent window.
        </p>
      )}
      <footer>
        * Recent window · One desk per agent thread · Tokens from latest session report · Activity inferred for 90s · Pending
        inferred from task IDs
      </footer>
    </section>
  );
  return (
    <div className={"app" + (sidebar ? " rail-open" : "") + (hasRail && !(sim && view === "sessions") ? " has-rail" : "")}>
      <a
        className="skip"
        href="#content"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("content")?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="topbar">
        {hasRail && !sim && (
          <button className="icon menu" aria-label="Show list" aria-expanded={sidebar} onClick={() => showSidebar(!sidebar)}>
            <Menu />
          </button>
        )}
        <strong className="brand">
          <Radar /> <span>Mission Control</span>
        </strong>
        <nav className="views" aria-label="Views">
          {[
            ["sessions", "Sessions", Terminal],
            ["tickets", "Tickets", Ticket],
            ["skills", "Skills", Sparkles],
            ["insights", "Insights", Lightbulb],
            ["advisors", "Advisors", Users],
          ].map(([id, name, Icon]) => (
            <button key={id} aria-current={view === id ? "page" : undefined} onClick={() => goto(id)} disabled={sim && id !== "sessions"}>
              <Icon /> <span>{name}</span>
            </button>
          ))}
        </nav>
        <div className="top-right">
          <span className={"live " + (sim ? "sim" : online ? "on" : "off")} title={online ? "Updating every 2 seconds" : "Lost connection to the local server"}>
            <i />
            <span className="live-label">{sim ? "Demo" : online ? "Live" : "Reconnecting…"}</span>
          </span>
          <AttentionBell att={att} openSession={openSession} known={known} />
          <button
            className="ghost"
            onClick={() => {
              toggle(!sim);
              pick("");
              filter("");
              select("");
              search("");
              if (!sim) chooseTab("agents");
            }}
          >
            {sim ? "Exit demo" : "Demo"}
          </button>
        </div>
      </header>
      {hasRail && !sim && (
        <>
          {sidebar && <div className="scrim rail-scrim" onClick={() => showSidebar(false)} />}
          <nav className="siderail" aria-label={railName}>
            <div className="rail-head">
              <b>{railName}</b>
              {view === "sessions" && <small>{matches.length}</small>}
              {view === "skills" && skillData?.skills && <small>{skillData.skills.length}</small>}
              <button className="icon close" aria-label="Hide list" onClick={() => showSidebar(false)}>
                <X />
              </button>
            </div>
            <label className="search">
              <Search />
              <input
                ref={searchBox}
                type="search"
                aria-label={view === "tickets" ? "Find ticket" : view === "skills" ? "Find skill" : "Find session"}
                placeholder={view === "tickets" ? "Find ticket key" : view === "skills" ? "Find name or description" : "Find name, ID or date"}
                value={term}
                onChange={(e) => findSession(e.target.value)}
              />
              <kbd>Ctrl K</kbd>
            </label>
            {view === "sessions" && (
              <div className="chips" role="group" aria-label="Session source">
                {["", ...new Set(catalog.map((c) => c.name))].map((n) => (
                  <button key={n || "all"} aria-pressed={source === n} onClick={() => scope(n)}>
                    {n || "All"}
                  </button>
                ))}
                {catalog.some((c) => c.name === "T3") && (
                  <button className="all-t3" aria-current={key === "all-t3" ? "page" : undefined} onClick={() => openSession("all-t3")}>
                    <Network /> All T3
                  </button>
                )}
              </div>
            )}
            {view === "skills" && (
              <div className="chips" role="group" aria-label="Skill filter">
                {SKILL_FILTERS.map(([id, name]) => (
                  <button key={id || "all"} aria-pressed={skillKind === id} onClick={() => setSkillKind(id)}>
                    {name}
                  </button>
                ))}
                <button className="all-t3" aria-current={key === "skills" ? "page" : undefined} onClick={() => openSkill("")}>
                  <LayoutDashboard /> Summary
                </button>
              </div>
            )}
            {view === "skills" ? (
              <SkillList data={skillData} term={term} kind={skillKind} selected={skill?.id || skillId || ""} open={openSkill} />
            ) : view === "tickets" ? (
              <TicketList open={openTicket} selected={ticketId || ""} term={term} />
            ) : (
              <SessionList
                entries={matches}
                selected={key}
                aliases={aliases}
                openSession={openSession}
                flags={flags}
                minute={Math.floor(now / 60000)}
              />
            )}
          </nav>
        </>
      )}
      <main id="content" tabIndex={-1} className="content">
        <AttentionBanner att={att} openSession={openSession} known={known} />
        {view === "insights" && <TeamInsights />}
        {view === "advisors" && (
          <>
            <TeamPanel demo={false} coordinator={coordinator} defaultOpen />
          </>
        )}
        {view === "skills" &&
          (skill ? (
            <SkillView skill={skill} hosts={skillData.hosts} openSession={openSession} />
          ) : skillId && skillData && !skillData.error ? (
            <div className="placeholder">
              <Sparkles size={28} />
              <h1>Skill not found</h1>
              <p>It may have been removed or renamed. Pick another skill from the list.</p>
            </div>
          ) : (
            <SkillsOverview data={skillData} open={openSkill} openSession={openSession} />
          ))}
        {view === "tickets" &&
          (ticketId ? (
            <TicketView id={ticketId} openSession={openSession} />
          ) : (
            <div className="placeholder">
              <Ticket size={28} />
              <h1>Pick a ticket</h1>
              <p>Each ticket gathers its sessions, pull requests, advisor calls and plan folder.</p>
            </div>
          ))}
        {view === "sessions" && (
          <>
            <div className="session-header">
              <div className="title-row">
                <h1 title={title}>{title}</h1>
                {status && <span className={"badge " + status}>{STATE_LABEL[status]}</span>}
                {!sim && current && <TicketChips text={aliases[key] || current.title} open={openTicket} />}
                {!sim && current && (
                  <span className="actions">
                    <button className="ghost small" onClick={renameSession}>
                      <Pencil /> Rename
                    </button>
                    <button
                      className="ghost small"
                      onClick={() => {
                        navigator.clipboard?.writeText(current.ref || key).then(() => {
                          setCopied(true);
                          setTimeout(() => setCopied(false), 1500);
                        });
                      }}
                    >
                      <Copy /> <span aria-live="polite">{copied ? "Copied" : "Copy ID"}</span>
                    </button>
                  </span>
                )}
              </div>
              <div className="meta-row">
                <span>
                  <Folder size={14} /> {latest?.project || "Project not reported"}
                </span>
                {current && !sim && <span>{[current.name, current.provider].filter(Boolean).join(" / ")}</span>}
                {(threads[0]?.model || latest?.model) && <span className="mono">{threads[0]?.model || latest.model}</span>}
                {started && <span title={new Date(started).toLocaleString()}>started {ago(started, now)}</span>}
              </div>
            </div>
            {!sim && data.warnings.map((w) => <p className="notice" key={w}>{w}</p>)}
            {loading ? (
              <div className="skeleton" aria-label="Loading session">
                <i className="s-strip" />
                <i className="s-tabs" />
                <i className="s-card" />
                <i className="s-card short" />
              </div>
            ) : (
              <>
                <div className="stat-bar" role="region" aria-label="Session summary">
                  {shownMetrics.map(({ Icon, name, value, note, title: noteTitle, progress, danger, onClick, ariaLabel }) => {
                    const inner = (
                      <>
                        <div className="stat-top">
                          <span className="stat-label">
                            <Icon size={14} /> {name}
                          </span>
                          <small title={noteTitle}>{note}</small>
                        </div>
                        <div className="stat-val">
                          <b>{value}</b>
                          {progress !== undefined && (
                            <span className="stat-progress" aria-hidden="true">
                              <i style={{ width: Math.round(Math.max(0, Math.min(1, progress)) * 100) + "%" }} />
                            </span>
                          )}
                          {onClick && <ChevronRight size={14} className="stat-chev" aria-hidden="true" />}
                        </div>
                      </>
                    );
                    return onClick ? (
                      <button
                        key={name}
                        type="button"
                        className={"stat-cell interactive" + (danger ? " danger" : "")}
                        onClick={onClick}
                        aria-label={ariaLabel}
                      >
                        {inner}
                      </button>
                    ) : (
                      <div key={name} className={"stat-cell" + (danger ? " danger" : "")}>
                        {inner}
                      </div>
                    );
                  })}
                </div>
                <div className="tabbar" role="tablist" aria-label="Session sections" onKeyDown={tabKeys}>
                  {TABS.map(([id, name, Icon]) => (
                    <button
                      key={id}
                      id={"tab-" + id}
                      role="tab"
                      aria-selected={activeTab === id}
                      aria-controls={"panel-" + id}
                      tabIndex={activeTab === id ? 0 : -1}
                      onClick={() => chooseTab(id)}
                    >
                      <Icon /> {name}
                      {id === "agents" && agents.length > 0 && <small className="tab-count">{agents.length}</small>}
                      {id === "activity" && errorCount > 0 && (
                        <i className="tab-dot" aria-label={`${errorCount} errors`} title={`${errorCount} errors`} />
                      )}
                    </button>
                  ))}
                </div>
                <div className="tabpanel" id={"panel-" + activeTab} role="tabpanel" aria-labelledby={"tab-" + activeTab}>
                  {activeTab === "overview" && (
                    <>
                      {!sim && <SessionAttention att={att} session={key} known={known} />}
                      <SessionTeam threads={threads} agents={agents} pick={pick} />
                      <WorkflowPanel key={"wf-" + key} workflow={data.key === key ? data.details?.workflow || null : null} demo={sim} focus={focus} />
                      <SessionHints key={"h-" + (sim ? "demo" : key)} hints={data.key === key ? data.details?.hints : null} session={key} demo={sim} openSkill={openSkill} />
                      <RunHistory total={total} rows={rows} lane={lane} pick={pick} limit={5} more={() => chooseTab("agents")} />
                      {(sim || !data.details?.workflow) && !total.length && (
                        <p className="empty-line">
                          <Inbox size={16} /> Nothing recorded for this session yet.
                        </p>
                      )}
                    </>
                  )}
                  {activeTab === "insights" && (
                    <SessionInsights
                      key={"ins-" + (sim ? "demo" : key)}
                      workflow={data.key === key ? data.details?.workflow || null : null}
                      usage={data.key === key ? data.details?.usage || null : null}
                      demo={sim}
                      inspect={(id) => {
                        setFocus({ id, n: Date.now() });
                        chooseTab("overview");
                      }}
                    />
                  )}
                  {activeTab === "plan" && (
                    <PlanPanel key={"plan-" + (sim ? "demo" : key)} details={data.key === key ? data.details || null : null} demo={sim} />
                  )}
                  {activeTab === "agents" && (
                    <>
                      <SessionTeam threads={threads} agents={agents} pick={pick} />
                      {officeShell}
                      <Parallel key={sim ? "demo" : key} rows={rows} now={now} pick={pick} all={!sim && key === "all-t3"} aliases={aliases} demo={sim} />
                      <RunHistory total={total} rows={rows} lane={lane} pick={pick} />
                    </>
                  )}
                  {activeTab === "activity" && (
                    <section className="card">
                      <h2 className="card-title">
                        <Activity size={16} /> Activity
                        <span className="filters-inline">
                          <label className="search small">
                            <Search />
                            <input placeholder="Search activity" aria-label="Search activity" value={q} onChange={(e) => search(e.target.value)} />
                          </label>
                          {[
                            [who, filter, names, "All providers"],
                            [kind, select, [...new Set(rows.map((e) => e.type))], "All events"],
                          ].map(([v, f, l, t]) => (
                            <select key={t} aria-label={t} value={v} onChange={(e) => f(e.target.value)}>
                              <option value="">{t}</option>
                              {l.map((x) => (
                                <option key={x}>{x}</option>
                              ))}
                            </select>
                          ))}
                        </span>
                      </h2>
                      <Feed
                        pick={pick}
                        rows={rows.filter(
                          (e) =>
                            (!who || who === e.provider) &&
                            (!kind || kind === e.type) &&
                            (label(e) + e.provider + e.sessionId + e.model + e.skill + (e.agentName || "")).toLowerCase().includes(q.toLowerCase()),
                        )}
                      />
                    </section>
                  )}
                </div>
              </>
            )}
          </>
        )}
        {a && (
          <dialog
            ref={(el) => {
              if (el && !el.open) el.showModal();
            }}
            onCancel={() => pick("")}
          >
            <button
              style={{ float: "right" }}
              aria-label="Close"
              onClick={() => pick("")}
            >
              <X />
            </button>
            <h2 style={{ color: a.color }}>{a.name}</h2>
            {Object.entries({
              Status: a.e?.runStatus || members.get(a.e.agentId)?.status || a.state,
              Provider: a.e.provider,
              Started: a.e?.interval?.from
                ? new Date(a.e.interval.from).toLocaleString()
                : undefined,
              Finished: a.e?.interval?.to
                ? new Date(a.e.interval.to).toLocaleString()
                : undefined,
              Model: a.e?.model || a.model,
              Agent: a.e?.agentId,
              Activity: action(a.e),
              Skill:
                a.e?.skill ||
                a.session.find(
                  (r) =>
                    r.taskId === a.e?.taskId &&
                    r.skill &&
                    r.timestamp <= a.e.timestamp,
                )?.skill,
              Session: a.e?.sessionId,
              Source: a.e?.source || (a.e ? "CLI" : null),
              Task: a.e?.taskId,
              Latest: label(a.e),
              Tokens: a.session.find((r) => r.tokens != null)?.tokens,
              Cost: a.e?.cost,
              "Events / last minute": a.session.filter(
                (r) => now - r.timestamp < 60000,
              ).length,
              Events: a.session.length,
              Tools: a.session.filter((r) =>
                ["terminal", "tool"].includes(r.type),
              ).length,
              Completions: a.session.filter((r) => r.type === "completion")
                .length,
              Files: [
                ...new Set(
                  a.session.map((r) => r.payload?.file).filter(Boolean),
                ),
              ].join(", "),
            }).map(([k, v]) => (
              <p key={k}>
                {k}　{v || v === 0 ? v : "Unavailable"}
              </p>
            ))}
            <h3>{chosen?.runOnly ? "Run history" : members.get(a.e.agentId)?.depth ? "Subagent history" : "Session history"}</h3>
            <small>
              Message bodies and command arguments withheld for privacy.
            </small>
            <Feed rows={a.session} pick={pick} />
          </dialog>
        )}
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
