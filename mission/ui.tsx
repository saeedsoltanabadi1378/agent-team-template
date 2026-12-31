import { useAttention, AttentionBell, AttentionBanner, SessionAttention } from "./attention";
import { PlanPanel } from "./plan";
import { groupSessions } from "./session-group.mjs";
import { SkillsPage } from "./skills";
import { ProjectsPage } from "./projects";
import { SessionTips } from "./tips";
import { ModelsPage, SessionModelTip } from "./models";
import { ReportPage } from "./report";
import { SettingsDialog } from "./settings";
import { KpiTile } from "./kit";
import { SetupPage } from "./setup";
import { WorkflowPanel } from "./workflow";
import { HomePage, useProjects } from "./home";
import { resolveScope, projectNames } from "./home-data.mjs";
import { LivePage } from "./live";
import { liveViewFor, liveHash, liveSessionId } from "./live-layout.mjs";
import { CommandPalette, type Command } from "./palette";
import { Sidebar, PageHeader, ShellLead, Modal, useMedia, useOverlay } from "./shell";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  Search,
  Users,
  CheckCheck,
  Timer,
  Coins,
  TriangleAlert,
  Folder,
  X,
  Pencil,
  Bot,
  LayoutDashboard,
  ListTree,
  Inbox,
  ChevronRight,
  PanelLeftOpen,
  ClipboardList,
  Radio,
} from "lucide-react";
const COLLAPSED = "mission.sidebarCollapsed";
// One colour per provider, from the theme tokens (--cat-3: --accent is too close to --purple).
const colors = ["var(--orange)", "var(--cat-3)", "var(--info)", "var(--purple)", "var(--warn)", "var(--text-muted)"];
const clock = (t) => new Date(t).toLocaleTimeString("en-GB");
const duration = (t) =>
  Math.floor(t / 60000) + "m " + Math.floor((t / 1000) % 60) + "s";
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
              <small>
                {[c.name, c.provider].filter(Boolean).join(" / ")}
                {c.members?.length ? `, ${c.members.length} subagents` : ""}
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
// Old links keep working: #advisors is now the Routing tab of the Models page.
const route = () => {
  const h = location.hash.slice(1);
  if (h !== "advisors") return h;
  history.replaceState(null, "", "#models/routing");
  return "models/routing";
};
const TABS = [
  ["overview", "Overview", LayoutDashboard],
  ["plan", "Plan & decisions", ClipboardList],
  ["activity", "Activity", Activity],
];
function App() {
  const [data, set] = useState({ events: [], providers: [], warnings: [] }),
    [online, connect] = useState(false),
    [now, tick] = useState(Date.now()),
    [chosen, pick] = useState(""),
    [q, search] = useState("");
  // No fragment: open the Report, the home page (Home instead once /settings says platform mode).
  const startedBlank = React.useRef(!location.hash.slice(1));
  const [key, choose] = useState(() => {
    const h = route();
    if (!h) history.replaceState(null, "", "#report");
    return h || "report";
  });
  const [settingsOpen, showSettings] = useState(false);
  // Routing needs the team workflow's advisor.py; null until /settings has answered.
  const [hasAdvisors, setHasAdvisors] = useState<boolean | null>(null);
  // First visit on a machine without the team workflow: open Setup instead of the Report.
  const [needsSetup, setNeedsSetup] = useState(false);
  const [teamUpdate, setTeamUpdate] = useState(false);
  // Platform mode (MISSION_PLATFORM=1): Home, project switcher and command palette. null until /settings answers.
  const [platform, setPlatform] = useState<boolean | null>(null);
  const refreshFeatures = React.useCallback((redirect = false) => {
    fetch("/settings")
      .then((r) => r.json())
      .then((d) => {
        setHasAdvisors(d?.features?.advisors !== false);
        setNeedsSetup(Boolean(d?.features?.setupNeeded));
        setTeamUpdate(Boolean(d?.features?.teamUpdate));
        setPlatform(d?.features?.platform === true);
        if (redirect && d?.features?.setupNeeded) {
          if (location.hash === "#report" || !location.hash) location.hash = "setup";
        } else if (redirect && d?.features?.platform === true && startedBlank.current && location.hash === "#report") {
          history.replaceState(null, "", "#home");
          choose("home");
        }
        // Unreachable /settings: no platform features (the Projects page waits for this answer).
      }, () => setPlatform((p) => p ?? false));
  }, []);
  useEffect(() => {
    refreshFeatures(true);
  }, [refreshFeatures]);
  useEffect(() => {
    const change = () => {
      choose(route());
      pick("");
      search("");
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
        const initial = next.catalog.find((c) => c.name === "T3") || next.catalog[0];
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
  // T3 keeps its own copy of the CLI sessions it drives, so the list can show one side.
  const [source, setSource] = useState("All");
  const [aliases, rename] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("mission.names") || "{}");
    } catch {
      return {};
    }
  });
  const [listOpen, showList] = useState(false); // list drawer, below 900px only
  // Desktop preference only; on tablets the sidebar is a rail with a passing flyout.
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSED) === "1";
    } catch {
      return false;
    }
  });
  const [flyout, setFlyout] = useState(false);
  const [searchFocus, setSearchFocus] = useState(0);
  const narrow = useMedia("(max-width: 1099.98px)"),
    drawerList = useMedia("(max-width: 899.98px)"),
    phone = useMedia("(max-width: 759.98px)");
  const [tab, setTab] = useState(() => localStorage.getItem("mission.tab") || "overview");
  const att = useAttention(false);
  const platformOn = platform === true;
  const projects = useProjects(platformOn);
  // Project switcher (platform mode): "" is all projects. A stored id counts only once the project
  // list confirms it is registered; until then (or if the list fails) Home shows all projects.
  const [project, setProjectState] = useState(() => {
    try {
      return localStorage.getItem("mission.project") || "";
    } catch {
      return "";
    }
  });
  // The switcher and the palette offer registered projects only (event-log projects with registered: true).
  const registered = (projects.data || []).filter((p) => p.registered);
  const { scope, missing } = resolveScope(project, projects.data);
  const setProject = (id) => {
    setProjectState(id);
    try {
      localStorage.setItem("mission.project", id);
    } catch {}
  };
  // Forget a stored project only once the list has loaded and it is really gone.
  useEffect(() => {
    if (missing) setProject("");
  }, [missing]);
  const [paletteOpen, showPalette] = useState(false);
  const searchBox = React.useRef(null);
  // #home is Home only once /settings says platform mode; until then, or with it off, the Report.
  // #live and #live/<id> (platform mode): the Live page; with it off, Home's fallback (the Report).
  const liveFor = liveViewFor(key, platform); // null: not a Live route
  const isLive = liveFor !== null;
  const view = isLive ? (liveFor === "wait" ? "live-wait" : liveFor) : key === "home" ? (platform === true ? "home" : "report") : key === "setup" ? "setup" : key === "report" ? "report" : key === "models" || key.startsWith("models/") ? "models" : key === "skills" || key.startsWith("skill:") ? "skills" : key === "projects" || key.startsWith("project:") ? "projects" : "sessions";
  useEffect(() => {
    if (view === "sessions" && key) localStorage.setItem("mission.lastSession", key);
  }, [key]);
  useEffect(() => {
    if (isLive && platform === false) {
      history.replaceState(null, "", "#home");
      choose("home");
    }
  }, [isLive, platform]);
  const [, modelsTab, changeId] = view === "models" ? key.split("/") : [];
  useEffect(() => {
    if (hasAdvisors === false && key === "models/routing") {
      history.replaceState(null, "", "#models");
      choose("models");
    }
  }, [hasAdvisors, key]);
  const chooseTab = (t) => {
    setTab(t);
    try {
      localStorage.setItem("mission.tab", t);
    } catch {}
  };
  const catalog = data.catalog || [];
  const current = catalog.find((c) => c.key === key);
  const matches = React.useMemo(
    () =>
      catalog.filter((c) =>
        (source === "All" || (c.name === "T3") === (source === "T3")) &&
        [
          c.ref,
          c.key,
          c.name,
          c.provider,
          c.title,
          aliases[c.key],
          ...(c.members || []).flatMap((m) => [m.key, m.title, aliases[m.key]]),
          new Date(c.t).toLocaleString(),
        ]
          .join(" ")
          .toLowerCase()
          .includes(term.trim().toLowerCase()),
      ),
    [catalog, aliases, term, source],
  );
  const openSession = React.useCallback((id) => {
    location.hash = id;
    showList(false);
    setFlyout(false);
    window.scrollTo(0, 0);
  }, []);
  const threads = data.key === key ? data.details?.threads || [] : [];
  const members = new Map(threads.map((t) => [t.id, t]));
  const lane = (e) => e.laneId || e.provider + ":" + (e.agentId || e.sessionId);
  const rows = (data.key === key ? data.events : []).map((e) => ({
    ...e,
    laneId: members.has(e.agentId) ? e.agentId : undefined,
    agentName: members.get(e.agentId)?.depth ? members.get(e.agentId).name : e.agentName,
    color: colors[data.providers.indexOf(e.provider)],
  }));
  const agents = [...new Set(rows.map(lane))].sort().map((id) => {
    const history = rows.filter((e) => lane(e) === id),
      e = history.find((r) => r.type !== "usage") || history[0],
      session = history.filter((r) => r.sessionId === e.sessionId);
    return {
      name: e.agentName || e.provider,
      id,
      model: e.model || session.find((r) => r.model)?.model,
      e,
      history,
      session,
      state: now - e.timestamp > 90000 ? "idle" : e.status,
      color: colors[data.providers.indexOf(e.provider)],
    };
  });
  const selected = agents.find((x) => x.id === (chosen?.provider ? lane(chosen) : chosen));
  const a =
      chosen?.provider && selected
        ? {
            ...selected,
            e: chosen,
            state: chosen.status,
            session: selected.history.filter(
              (x) => x.sessionId === chosen.sessionId && (!chosen.runOnly || x.taskId === chosen.taskId),
            ),
          }
        : selected,
    latest = rows[0];
  const usage = agents
    .find((x) => latest && x.id === lane(latest))
    ?.history.find((e) => e.tokens != null && e.project === latest.project);
  const tasks = new Map();
  for (const r of rows)
    if (r.type !== "usage" && r.taskId && !tasks.has(r.sessionId + r.taskId)) tasks.set(r.sessionId + r.taskId, r);
  const total = [...tasks.values()],
    done = total.filter((r) => r.type === "completion").length;
  const errorCount = rows.filter((e) => e.type === "error").length;
  const metrics = [
    {
      Icon: CheckCheck,
      name: "Tasks",
      value: done + " / " + tasks.size,
      progress: tasks.size ? done / tasks.size : 0,
    },
    {
      Icon: Timer,
      name: "Run time",
      value: latest?.start
        ? duration((["error", "completion"].includes(latest.type) ? latest.timestamp : now) - latest.start)
        : "—",
    },
    {
      Icon: Coins,
      name: "Tokens",
      value: usage?.tokens ?? "—",
    },
    {
      Icon: TriangleAlert,
      name: "Errors",
      value: errorCount,
      danger: errorCount > 0,
      onClick:
        errorCount > 0
          ? () => {
              search("error");
              chooseTab("activity");
            }
          : undefined,
      ariaLabel: errorCount > 0 ? `${errorCount} error${errorCount === 1 ? "" : "s"}, view in Activity` : undefined,
    },
  ];
  const known = new Set(catalog.map((c) => c.key));
  const loading = view === "sessions" && data.key !== key;
  const goto = (v) => {
    findSession("");
    if (v === "home") location.hash = "home";
    else if (v === "live") location.hash = "live";
    else if (v === "report") location.hash = "report";
    else if (v === "setup") location.hash = "setup";
    else if (v === "skills") location.hash = "skills";
    else if (v === "models") location.hash = "models";
    else if (v === "projects") location.hash = "projects";
    else location.hash = localStorage.getItem("mission.lastSession") || catalog[0]?.key || "";
    showList(false);
    setFlyout(false);
  };
  const flags = att.bySession;
  const status =
    flags[key] === "action"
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
  const title = current ? sessionName(current, aliases) : "Session";
  const railName = "Sessions";
  const hasList = view === "sessions";
  const rail = phone || (narrow ? !flyout : collapsed);
  const flyoutOpen = narrow && !phone && flyout;
  const listOverlay = hasList && drawerList && listOpen;
  const model = threads[0]?.model || latest?.model;
  const sidebarRef = React.useRef(null);
  const listRef = React.useRef(null);
  useOverlay(flyoutOpen, sidebarRef, () => setFlyout(false));
  useOverlay(listOverlay, listRef, () => showList(false), ".list-trigger");
  const toggleSidebar = () => {
    if (narrow) return setFlyout(!flyout);
    setCollapsed(!collapsed);
    try {
      localStorage.setItem(COLLAPSED, collapsed ? "0" : "1");
    } catch {}
  };
  const openSettings = () => {
    setFlyout(false);
    showSettings(true);
  };
  // Ctrl/Cmd+K: jump to the search box of the current list (Sessions from anywhere else).
  // Platform mode: opens the command palette instead; its "Find session…" does the jump.
  const openPalette = () => {
    setFlyout(false);
    projects.reload(); // cheap: a project added on the Projects page shows up in the palette
    showPalette(true);
  };
  const shell = React.useRef({ hasList, drawerList, goto, platformOn, openPalette });
  shell.current = { hasList, drawerList, goto, platformOn, openPalette };
  const findSessionNow = () => {
    const s = shell.current;
    if (!s.hasList) s.goto("sessions");
    setFlyout(false);
    if (s.drawerList) showList(true);
    setSearchFocus((n) => n + 1);
  };
  useEffect(() => {
    const k = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "k" || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      const s = shell.current;
      if (s.platformOn) return s.openPalette();
      // Leaving a page from inside one of its fields would drop what was typed.
      if (!s.hasList && e.target instanceof Element && e.target.matches("input, select, textarea")) return;
      findSessionNow();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  const commands: Command[] = platformOn
    ? [
        ...[
          ["home", "Home"],
          ["live", "Live"],
          ["report", "Report"],
          ["sessions", "Sessions"],
          ["projects", "Projects"],
          ["skills", "Skills"],
          ["models", "Models"],
        ].map(([id, name]) => ({ id: "view:" + id, label: name, group: "Go to", run: () => goto(id) })),
        { id: "view:settings", label: "Settings", group: "Go to", keywords: "preferences notifications", run: openSettings },
        { id: "find-session", label: "Find session…", group: "Actions", keywords: "search", run: findSessionNow },
        // Each project twice: open its page, or scope Home to it (the switcher's choice, shared).
        ...registered.map((p) => ({ id: "project:" + p.id, label: "Open " + p.name, group: "Projects", keywords: p.name, run: () => openSession("project:" + p.id) })),
        ...(scope ? [{ id: "home-scope:", label: "Show all projects on Home", group: "Show on Home", run: () => (setProject(""), goto("home")) }] : []),
        ...registered
          .filter((p) => p.id !== scope)
          .map((p) => ({ id: "home-scope:" + p.id, label: "Show " + p.name + " on Home", group: "Show on Home", keywords: p.name, run: () => (setProject(p.id), goto("home")) })),
        ...[...catalog]
          .sort((x, y) => (y.t || 0) - (x.t || 0))
          .slice(0, 8)
          .map((c) => ({ id: "session:" + c.key, label: sessionName(c, aliases), group: "Recent sessions", keywords: [c.name, c.provider].filter(Boolean).join(" "), run: () => openSession(c.key) })),
      ]
    : [];
  // Declared after the overlay hooks so the search box wins over their first focus.
  useEffect(() => {
    if (!searchFocus || !searchBox.current) return;
    searchBox.current.focus();
    setSearchFocus(0);
  }, [searchFocus, hasList, listOpen]);
  useEffect(() => setFlyout(false), [narrow, phone, key]);
  // The drawer closes on navigation and resizing, unless Ctrl+K is on its way to the search box.
  useEffect(() => {
    if (!searchFocus) showList(false);
  }, [key, drawerList]);
  const listTrigger = hasList && (
    <button type="button" className="list-trigger small" aria-expanded={listOpen} onClick={() => showList(!listOpen)}>
      <PanelLeftOpen size={14} aria-hidden="true" /> {railName}
    </button>
  );
  return (
    <div className={"app" + (rail ? " sidebar-collapsed" : "") + (flyoutOpen ? " sidebar-flyout" : "") + (hasList ? " has-list" : "") + (listOpen ? " list-open" : "")}>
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
      <Sidebar
        ref={sidebarRef}
        view={view}
        rail={rail}
        canToggle={!phone}
        toggle={toggleSidebar}
        goto={goto}
        setup={needsSetup || teamUpdate || view === "setup"}
        setupPending={needsSetup || teamUpdate}
        setupLabel={teamUpdate && !needsSetup ? "Update skills" : "Set up"}
        online={online}
        bell={<AttentionBell att={att} openSession={openSession} known={known} rail={rail} />}
        openSettings={openSettings}
        platform={platformOn}
        project={scope}
        projects={registered}
        setProject={setProject}
        openPalette={openPalette}
      />
      {flyoutOpen && <div className="scrim" onClick={() => setFlyout(false)} />}
      {listOverlay && <div className="scrim list-scrim" onClick={() => showList(false)} />}
      {hasList && (
        <nav ref={listRef} className="list-pane" aria-label={railName} inert={flyoutOpen}>
          <div className="list-head">
            <b>{railName}</b>
            {view === "sessions" && <small>{matches.length}</small>}
            <button type="button" className="icon close" aria-label="Hide list" onClick={() => showList(false)}>
              <X />
            </button>
          </div>
          {/* Only with T3 Code installed: it keeps its own copy of the CLI sessions it drives. */}
          {view === "sessions" && catalog.some((c) => c.name === "T3") && (
            <div className="seg source-filter" role="group" aria-label="Source">
              {["All", "CLI", "T3"].map((s) => (
                <button key={s} type="button" aria-pressed={source === s} onClick={() => setSource(s)}>
                  {s}
                </button>
              ))}
            </div>
          )}
          <label className="search">
            <Search />
            <input
              ref={searchBox}
              type="search"
              aria-label="Find session"
              placeholder="Find name, ID or date"
              value={term}
              onChange={(e) => findSession(e.target.value)}
              onKeyDown={(e) => {
                // Escape clears the text first; only an empty box lets it close the drawer.
                if (e.key !== "Escape" || !term) return;
                e.preventDefault();
                findSession("");
              }}
            />
            {/* Platform mode: Ctrl+K opens the command palette, whose "Find session…" lands here. */}
            {!platformOn && <kbd>Ctrl K</kbd>}
          </label>
          <SessionList
            key={source}
            entries={matches}
            selected={key}
            aliases={aliases}
            openSession={openSession}
            flags={flags}
            minute={Math.floor(now / 60000)}
          />
        </nav>
      )}
      <main id="content" tabIndex={-1} className="content" inert={flyoutOpen || listOverlay}>
        <ShellLead.Provider value={listTrigger}>
        <AttentionBanner att={att} openSession={openSession} known={known} />
        {view === "home" && platformOn && <HomePage project={scope} projects={projects} registered={registered} setProject={setProject} showProjectSelect={rail} att={att} known={known} aliases={aliases} openSession={openSession} />}
        {view === "live" && platformOn && <LivePage route={key} names={projectNames(projects.data || [])} aliases={aliases} openSession={openSession} />}
        {view === "live-wait" && (
          <div className="skeleton" aria-label="Loading" role="status">
            <i className="s-strip" />
            <i className="s-card" />
          </div>
        )}
        {view === "skills" && (
          <SkillsPage
            openSession={openSession}
            selected={key.startsWith("skill:") ? decodeURIComponent(key.slice(6)) : ""}
            openSkill={(n) => openSession(n ? "skill:" + encodeURIComponent(n) : "skills")}
            openAdvisors={() => openSession("models/routing")}
          />
        )}
        {view === "projects" && <ProjectsPage route={key} platform={platform} aliases={aliases} openSession={openSession} />}
        {view === "setup" && (
          <SetupPage
            goto={(v) => {
              setNeedsSetup(false);
              refreshFeatures(false);
              goto(v);
            }}
            onDone={() => {
              setNeedsSetup(false);
              refreshFeatures(false);
            }}
            onChanged={() => refreshFeatures(false)}
          />
        )}
        {view === "report" && <ReportPage openSession={openSession} goto={goto} openSettings={openSettings} />}
        {view === "models" && (
          <ModelsPage openSession={openSession} tab={(modelsTab as any) || "recommendations"} changeId={changeId ? decodeURIComponent(changeId) : ""} advisors={hasAdvisors} />
        )}
        {view === "sessions" && (
          <>
            <PageHeader
              title={title}
              badge={status && <span className={"badge " + status}>{STATE_LABEL[status]}</span>}
              actions={
                current && (
                  <>
                    {/* Platform mode: the same session on the Live page (event-log id from the key). */}
                    {platformOn && (
                      <button type="button" className="ghost small" onClick={() => (location.hash = liveHash(liveSessionId(key)).slice(1))}>
                        <Radio size={14} aria-hidden="true" /> Watch live
                      </button>
                    )}
                    <button type="button" className="ghost small" onClick={renameSession}>
                      <Pencil size={14} aria-hidden="true" /> Rename
                    </button>
                  </>
                )
              }
              meta={
                <>
                  <span>
                    <Folder size={14} /> {latest?.project || "Project not reported"}
                  </span>
                  {model && <span className="mono">{model}</span>}
                  {started && <span title={new Date(started).toLocaleString()}>started {ago(started, now)}</span>}
                </>
              }
            />
            {data.warnings.map((w) => (
              <p className="notice" key={w}>
                {w}
              </p>
            ))}
            {loading ? (
              <div className="skeleton" aria-label="Loading session">
                <i className="s-strip" />
                <i className="s-tabs" />
                <i className="s-card" />
              </div>
            ) : (
              <>
                <div className="stat-bar" role="region" aria-label="Session summary">
                  {shownMetrics.map(({ Icon, name, value, progress, danger, onClick, ariaLabel }) => {
                    return <KpiTile key={name} label={<><Icon size={14} aria-hidden="true" /> {name}</>} value={value} className={danger ? "danger" : ""} onClick={onClick} ariaLabel={ariaLabel} sparkline={progress !== undefined ? <span className="stat-progress" aria-hidden="true"><i style={{ width: Math.round(Math.max(0, Math.min(1, progress)) * 100) + "%" }} /></span> : undefined} />;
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
                      {id === "activity" && errorCount > 0 && (
                        <i className="tab-dot" aria-label={`${errorCount} errors`} title={`${errorCount} errors`} />
                      )}
                    </button>
                  ))}
                </div>
                <div className="tabpanel" id={"panel-" + activeTab} role="tabpanel" aria-labelledby={"tab-" + activeTab}>
                  {activeTab === "overview" && (
                    <>
                      <SessionAttention att={att} session={key} known={known} />
                      {data.key === key && data.details?.workflow ? (
                        <WorkflowPanel workflow={data.details.workflow} threads={data.details.threads || []} demo={false} />
                      ) : <SessionTeam threads={threads} agents={agents} pick={pick} />}
                      <div className="tip-pair">
                        <SessionTips items={data.key === key ? data.details?.hints?.items : undefined} session={key} />
                        <SessionModelTip session={key} />
                      </div>
                      <RunHistory total={total} rows={rows} lane={lane} pick={pick} limit={10} more={() => chooseTab("activity")} />
                      {!total.length && (
                        <p className="empty-line">
                          <Inbox size={16} /> Nothing recorded for this session yet.
                        </p>
                      )}
                    </>
                  )}
                  {activeTab === "plan" && <PlanPanel details={data.key === key ? data.details : null} demo={false} />}
                  {activeTab === "activity" && (
                    <section className="card">
                      <h2 className="card-title">
                        <Activity size={16} /> Activity
                        <span className="filters-inline">
                          <label className="search small">
                            <Search />
                            <input placeholder="Search activity" aria-label="Search activity" value={q} onChange={(e) => search(e.target.value)} />
                          </label>
                        </span>
                      </h2>
                      <Feed
                        pick={pick}
                        rows={rows.filter((e) =>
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
        </ShellLead.Provider>
      </main>
      {paletteOpen && <CommandPalette commands={commands} onClose={() => showPalette(false)} />}
      {settingsOpen && (
        <SettingsDialog
          onClose={() => showSettings(false)}
          openSetup={() => {
            showSettings(false);
            goto("setup");
          }}
          onSetupChange={() => refreshFeatures(false)}
        />
      )}
      {a && (
        <Modal className="run-dialog" aria-label={a.name} onClose={() => pick("")}>
          <button type="button" className="icon close-x" aria-label="Close" onClick={() => pick("")}>
            <X />
          </button>
          <h2 style={{ color: a.color }}>{a.name}</h2>
          {Object.entries({
            Status: a.e?.runStatus || members.get(a.e.agentId)?.status || a.state,
            Model: a.e?.model || a.model,
            Activity: action(a.e),
            Skill: a.e?.skill,
            Started: a.e?.interval?.from ? new Date(a.e.interval.from).toLocaleString() : undefined,
            Finished: a.e?.interval?.to ? new Date(a.e.interval.to).toLocaleString() : undefined,
            Tokens: a.session.find((r) => r.tokens != null)?.tokens,
          })
            .filter(([, v]) => v || v === 0)
            .map(([k, v]) => (
              <p key={k}>
                {k}　{v}
              </p>
            ))}
          <h3>{chosen?.runOnly ? "Run history" : members.get(a.e.agentId)?.depth ? "Subagent history" : "Session history"}</h3>
          <Feed rows={a.session} pick={pick} />
        </Modal>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
