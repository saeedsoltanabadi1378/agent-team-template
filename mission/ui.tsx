import { Office } from "./office";
import { Parallel } from "./parallel";
import { PlanPanel } from "./plan";
import { TeamPanel } from "./team";
import { useAttention, AttentionBell, AttentionBanner, SessionAttention } from "./attention";
import { TicketList, TicketView, TicketChips, keysIn } from "./tickets";
import { WorkflowPanel } from "./workflow";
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
          <b style={{ color: e.color }}>{e.provider}</b>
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
function RunHistory({ total, rows, lane, pick, limit = 0, more }) {
  if (!total.length) return null;
  const shown = limit ? total.slice(0, limit) : total;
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
          {total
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
      <div className="runs">
        {shown.map((e) => {
          const run = rows.filter((r) => r.taskId === e.taskId && lane(r) === lane(e));
          const skills = [...new Set(run.filter((r) => r.skill).map((r) => r.skill))];
          return (
            <button key={lane(e) + e.taskId} onClick={() => pick({ ...e, runOnly: true })}>
              <time title={new Date(e.start || e.timestamp).toLocaleString()}>{ago(e.start || e.timestamp)}</time>
              <b style={{ color: e.color }}>{e.provider}</b>
              <span>{e.model || <i className="muted">model not reported</i>}</span>
              <span>{skills.join(", ") || <i className="muted">—</i>}</span>
              <small>{action(e)}</small>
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
  const view =
    key === "advisors"
      ? "advisors"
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
  const skill = skillId && skillData?.skills ? skillData.skills.find((s) => s.id === skillId) : null;
  const lane = (e) => e.provider + ":" + (e.agentId || e.sessionId);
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
    color: colors[data.providers.indexOf(e.provider)],
  }));
  const agents = [...new Set(rows.map(lane))].sort().map((id) => {
    const history = rows.filter((e) => lane(e) === id),
      e = history.find((r) => r.type !== "usage") || history[0],
      name = e.provider,
      i = data.providers.indexOf(name),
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
    .find((x) => x.name === latest?.provider)
    ?.history.find((e) => e.tokens != null && e.project === latest.project);
  const tasks = new Map();
  for (const r of rows)
    if (r.type !== "usage" && r.taskId && !tasks.has(r.sessionId + r.taskId))
      tasks.set(r.sessionId + r.taskId, r);
  const total = [...tasks.values()],
    done = total.filter((r) => r.type === "completion").length;
  const links = [
    ...new Set(
      rows.flatMap((e) => [
        ...(e.parentAgentId
          ? [e.parentAgentId + " → " + e.agentId + " · child session"]
          : []),
        ...(e.recipient
          ? [e.agentId + " → " + e.recipient + " · message"]
          : []),
        ...(e.dependencies || []).map(
          (d) => d + " → " + e.taskId + " · prerequisite",
        ),
      ]),
    ),
  ];
  const edges = rows.filter(
    (e) => e.from && agents.filter((a) => a.name === e.from).length === 1,
  );
  const point = (i) => [
    50 + 37 * Math.sin((i * 2 * Math.PI) / agents.length),
    50 - 37 * Math.cos((i * 2 * Math.PI) / agents.length),
  ];
  const metrics = [
    [
      Users,
      "Agents",
      agents.length,
      active +
        " active · " +
        agents.filter((x) => x.state === "idle").length +
        " idle",
    ],
    [
      CheckCheck,
      "Tasks",
      done + " / " + tasks.size,
      "Completed · " +
        total.filter(
          (x) => !["completion", "error", "warning"].includes(x.type),
        ).length +
        " pending*",
    ],
    [
      Timer,
      "Run duration",
      latest?.start
        ? duration(
            (["error", "completion"].includes(latest.type)
              ? latest.timestamp
              : now) - latest.start,
          )
        : "—",
      latest?.provider || "Unavailable",
    ],
    [
      Coins,
      "Tokens",
      usage?.tokens ?? "—",
      usage?.cost != null ? "$" + usage.cost.toFixed(3) : "Cost unavailable",
    ],
    [
      TriangleAlert,
      "Errors",
      rows.filter((e) => e.type === "error").length,
      data.warnings.length +
        rows.filter((e) => e.type === "warning").length +
        " warnings",
    ],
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
  const shownMetrics = metrics.filter(([, , value]) => value !== "—" && value !== "" && value != null);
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
  const hasRail = view !== "advisors";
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
                const [x, y] = point(agents.findIndex((a) => a.name === e.from)),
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
              ? edges.slice(0, 6).map((e) => e.from + " → " + e.provider + " · " + e.type).join("　")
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
              <SkillList data={skillData} term={term} kind={skillKind} selected={skillId || ""} open={openSkill} />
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
            <SkillsOverview data={skillData} open={openSkill} />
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
              </div>
              <div className="meta-row">
                <span>
                  <Folder size={14} /> {latest?.project || "Project not reported"}
                </span>
                {current && !sim && <span>{[current.name, current.provider].filter(Boolean).join(" / ")}</span>}
                {latest?.model && <span className="mono">{latest.model}</span>}
                {started && <span title={new Date(started).toLocaleString()}>started {ago(started, now)}</span>}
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
                      <Copy /> {copied ? "Copied" : "Copy ID"}
                    </button>
                  </span>
                )}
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
                <dl className="stats">
                  {shownMetrics.map(([Icon, name, value, note]) => (
                    <div key={name}>
                      <dt>
                        <Icon size={14} /> {name}
                      </dt>
                      <dd>{value}</dd>
                      <small>{note}</small>
                    </div>
                  ))}
                </dl>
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
                    </button>
                  ))}
                </div>
                <div className="tabpanel" id={"panel-" + activeTab} role="tabpanel" aria-labelledby={"tab-" + activeTab}>
                  {activeTab === "overview" && (
                    <>
                      {!sim && <SessionAttention att={att} session={key} known={known} />}
                      <WorkflowPanel key={"wf-" + key} workflow={data.key === key ? data.details?.workflow || null : null} demo={sim} />
                      <RunHistory total={total} rows={rows} lane={lane} pick={pick} limit={5} more={() => chooseTab("agents")} />
                      {(sim || !data.details?.workflow) && !total.length && (
                        <p className="empty-line">
                          <Inbox size={16} /> Nothing recorded for this session yet.
                        </p>
                      )}
                    </>
                  )}
                  {activeTab === "plan" && (
                    <PlanPanel key={"plan-" + (sim ? "demo" : key)} details={data.key === key ? data.details || null : null} demo={sim} />
                  )}
                  {activeTab === "agents" && (
                    <>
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
                            (label(e) + e.provider + e.sessionId + e.model + e.skill).toLowerCase().includes(q.toLowerCase()),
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
              Status: a.e?.runStatus || a.state,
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
                  a.session.map((r) => r.payload.file).filter(Boolean),
                ),
              ].join(", "),
            }).map(([k, v]) => (
              <p key={k}>
                {k}　{v || v === 0 ? v : "Unavailable"}
              </p>
            ))}
            <h3>{chosen?.runOnly ? "Run history" : "Session history"}</h3>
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
