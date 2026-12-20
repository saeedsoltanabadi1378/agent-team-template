import { Office } from "./office";
import { Parallel } from "./parallel";
import { PlanPanel } from "./plan";
import { TeamPanel } from "./team";
import { AttentionPanel } from "./attention";
import { TicketList, TicketView, TicketChips } from "./tickets";
import { WorkflowPanel } from "./workflow";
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
const SessionList = React.memo(function SessionList({
  entries,
  selected,
  aliases,
  openSession,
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
      box.scrollTop = row.offsetTop;
  }, [selected, entries.length === 0]);
  return (
    <div ref={list} className="session-list">
      {entries.map((c) => {
        const title = sessionName(c, aliases);
        const time = new Date(c.t);
        return (
          <button
            key={c.key}
            data-session={c.key}
            aria-current={selected === c.key ? "page" : undefined}
            onClick={() => openSession(c.key)}
            title={title + " / " + (c.ref || c.key)}
          >
            <b>{title}</b>
            <small>
              {[c.name, c.provider].filter(Boolean).join(" / ")}
              {aliases[c.key] && c.title ? " / " + c.title : ""}
            </small>
            <time
              dateTime={
                Number.isFinite(time.getTime()) ? time.toISOString() : undefined
              }
            >
              {time.toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </time>
          </button>
        );
      })}
      {!entries.length && <p>No matching sessions</p>}
    </div>
  );
});
function App() {
  const [data, set] = useState({ events: [], providers: [], warnings: [] }),
    [online, connect] = useState(false),
    [now, tick] = useState(Date.now()),
    [sim, toggle] = useState(false),
    [map, view] = useState(false),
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
  const [sidebar, showSidebar] = useState(
    () => !matchMedia("(max-width: 900px)").matches,
  );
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
    if (matchMedia("(max-width: 900px)").matches) showSidebar(false);
    window.scrollTo(0, 0);
  }, []);
  const ticketId = key.startsWith("ticket:") ? key.slice(7) : null;
  const openTicket = (k) => openSession("ticket:" + k);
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
  return (
    <main>
      <header>
        <strong>
          <Radar /> Agent Mission Control
        </strong>
        <div className="right">
          <em>{sim ? "SIMULATION" : online ? "● LIVE" : "RECONNECTING"}</em>
          <button
            onClick={() => {
              toggle(!sim);
              pick("");
              filter("");
              select("");
              search("");
            }}
          >
            {sim ? "Exit demo" : "Demo mode"}
          </button>
        </div>
      </header>
      <div className={sidebar && !sim ? "dashboard split" : "dashboard"}>
        {!sim && sidebar && (
          <nav className="sessions" aria-label="Sessions">
            <div className="session-head">
              Sessions <small>{matches.length}</small>
              <button
                aria-label="Hide sessions"
                onClick={() => showSidebar(false)}
              >
                <X />
              </button>
            </div>
            <input
              type="search"
              aria-label="Find session"
              placeholder="Find name, ID or date"
              value={term}
              onChange={(e) => findSession(e.target.value)}
            />
            <select
              aria-label="Session source"
              value={source}
              onChange={(e) => scope(e.target.value)}
            >
              <option value="">All sources</option>
              {[...new Set(catalog.map((c) => c.name))].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
            {catalog.some((c) => c.name === "T3") && (
              <button
                className="all-t3"
                aria-current={key === "all-t3" ? "page" : undefined}
                onClick={() => openSession("all-t3")}
              >
                <Network />
                All T3 sessions
              </button>
            )}
            <TicketList open={openTicket} selected={ticketId || ""} term={term} />
            <SessionList
              entries={matches}
              selected={key}
              aliases={aliases}
              openSession={openSession}
            />
          </nav>
        )}
        <div className={ticketId && !sim ? "workspace ticket-mode" : "workspace"}>
          <AttentionPanel
            demo={sim}
            openSession={openSession}
            known={new Set(catalog.map((c) => c.key))}
          />
          {ticketId && !sim && <TicketView id={ticketId} openSession={openSession} />}
          <section>
            <div className="office-title">
              {!sim && !sidebar && (
                <button
                  aria-label="Show sessions"
                  onClick={() => showSidebar(true)}
                >
                  <PanelLeft />
                  Sessions
                </button>
              )}
              <h1>
                {sim
                  ? "Agent office"
                  : key === "all-t3"
                    ? "All T3 sessions"
                    : aliases[key] || "Agent office"}
              </h1>
            </div>
            <span>
              <Folder size={16} />
              {latest?.project || "Project unavailable"} /{" "}
              {sim
                ? "Synthetic events"
                : current
                  ? sessionName(current, aliases)
                  : "Local"}
            </span>
            {!sim && current && (
              <button
                onClick={() => {
                  const result = window.prompt(
                    "Session nickname (saved in this browser only)",
                    aliases[key] || "",
                  );
                  if (result === null) return;
                  const next = {
                    ...aliases,
                    [key]: result.trim().slice(0, 60),
                  };
                  try {
                    localStorage.setItem("mission.names", JSON.stringify(next));
                  } catch {
                    window.alert(
                      "Browser storage unavailable. Name lasts until reload.",
                    );
                  }
                  rename(next);
                }}
              >
                Rename
              </button>
            )}
            {!sim && current && <TicketChips text={current.title} open={openTicket} />}
          </section>
          {!sim && data.warnings.map((w) => <p key={w}>{w}</p>)}
          <details open className="office-shell">
            <summary>
              <ChevronDown /> Office floor
            </summary>
            <div className="tabs">
              <button aria-pressed={!map} onClick={() => view(false)}>
                <Monitor />
                Office
              </button>
              <button aria-pressed={map} onClick={() => view(true)}>
                <Network />
                Flow map
              </button>
            </div>
            {map ? (
              <>
                <div className="map">
                  <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                    {edges.map((e, i) => {
                      const [x, y] = point(
                          agents.findIndex((a) => a.name === e.from),
                        ),
                        [u, v] = point(
                          agents.findIndex((a) => a.id === lane(e)),
                        );
                      return (
                        <line
                          key={i}
                          x1={x}
                          y1={y}
                          x2={u}
                          y2={v}
                          stroke={e.color}
                          strokeWidth=".5"
                          className={now - e.timestamp < 10000 ? "pulse" : ""}
                        />
                      );
                    })}
                  </svg>
                  {agents.map((x) => {
                    const [left, top] = point(agents.indexOf(x));
                    return (
                      <button
                        key={x.id}
                        style={{
                          left: left + "%",
                          top: top + "%",
                          color: x.color,
                        }}
                        onClick={() => pick(x.id)}
                      >
                        {x.name}
                        <br />
                        {x.state}
                      </button>
                    );
                  })}
                </div>
                <p>
                  {edges.length
                    ? edges
                        .slice(0, 6)
                        .map(
                          (e) => e.from + " → " + e.provider + " · " + e.type,
                        )
                        .join("　")
                    : "No explicit handoffs in this window."}
                  　{active} active lanes* · {done}/{tasks.size} tasks complete
                </p>
                {!links.length && (
                  <p>
                    Parent sessions, message recipients and dependencies
                    unavailable.
                  </p>
                )}
                {links.map((x) => (
                  <p key={x}>{x}</p>
                ))}
              </>
            ) : (
              <Office agents={agents} pick={pick} action={action} />
            )}
            <footer>
              * Recent window · One desk per agent thread · Tokens from latest
              session report · Activity inferred for 90s · Pending inferred from
              task IDs · — unavailable
            </footer>
          </details>
          <div className="metrics">
            {metrics.map(([Icon, title, value, note]) => (
              <article key={title}>
                <span>
                  <Icon size={16} />
                  {title}
                </span>
                <h2>{value}</h2>
                <small>{note}</small>
              </article>
            ))}
          </div>
          <TeamPanel
            demo={sim}
            coordinator={(() => {
              const t = ((current?.name || "") + " " + (current?.provider || "")).toLowerCase();
              return /claude/.test(t) ? "claude" : /codex/.test(t) ? "codex" : /gemini|antigravity/.test(t) ? "antigravity" : /opencode/.test(t) ? "opencode" : "claude";
            })()}
          />
          <WorkflowPanel
            key={"wf-" + key}
            workflow={data.key === key ? data.details?.workflow || null : null}
            demo={sim}
          />
          <PlanPanel
            key={"plan-" + (sim ? "demo" : key)}
            details={data.key === key ? data.details || null : null}
            demo={sim}
          />
          <Parallel
            key={sim ? "demo" : key}
            rows={rows}
            now={now}
            pick={pick}
            all={!sim && key === "all-t3"}
            aliases={aliases}
            demo={sim}
          />
          {total.length > 0 && (
            <details open>
              <summary>
                <ChevronDown /> Run history ({total.length})
              </summary>
              <div className="sequence" aria-label="Runs from oldest to newest">
                {total
                  .slice()
                  .reverse()
                  .map((e) => (
                    <button
                      key={lane(e) + e.taskId}
                      style={{ background: e.color }}
                      aria-label={e.provider + " " + e.taskId}
                      title={[
                        e.provider,
                        e.model,
                        action(e),
                        clock(e.timestamp),
                      ]
                        .filter(Boolean)
                        .join(" / ")}
                      onClick={() => pick({ ...e, runOnly: true })}
                    />
                  ))}
              </div>
              <div className="runs">
                {total.map((e) => {
                  const run = rows.filter(
                    (r) => r.taskId === e.taskId && lane(r) === lane(e),
                  );
                  const skills = [
                    ...new Set(
                      run
                        .filter((r) => r.skill)
                        .map((r) => r.skill + " / " + r.evidence),
                    ),
                  ];
                  return (
                    <button
                      key={lane(e) + e.taskId}
                      onClick={() => pick({ ...e, runOnly: true })}
                    >
                      <time>
                        {new Date(e.start || e.timestamp).toLocaleString()}
                      </time>
                      <b style={{ color: e.color }}>{e.provider}</b>
                      <span>{e.model || "Model unavailable"}</span>
                      <span>{skills.join(", ") || "Skill not reported"}</span>
                      <small>{action(e)}</small>
                    </button>
                  );
                })}
              </div>
            </details>
          )}
          <details open>
            <summary>
              <ChevronDown /> Activity stream
            </summary>
            <div className="filters">
              <span>
                <Search />
                <input
                  placeholder="Search activity"
                  value={q}
                  onChange={(e) => search(e.target.value)}
                />
              </span>
              {[
                [who, filter, names, "All providers"],
                [
                  kind,
                  select,
                  [...new Set(rows.map((e) => e.type))],
                  "All events",
                ],
              ].map(([v, f, l, title]) => (
                <select
                  key={title}
                  aria-label={title}
                  value={v}
                  onChange={(e) => f(e.target.value)}
                >
                  <option value="">{title}</option>
                  {l.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              ))}
            </div>
            <Feed
              pick={pick}
              rows={rows.filter(
                (e) =>
                  (!who || who === e.provider) &&
                  (!kind || kind === e.type) &&
                  (label(e) + e.provider + e.sessionId + e.model + e.skill)
                    .toLowerCase()
                    .includes(q.toLowerCase()),
              )}
            />
          </details>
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
        </div>
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")).render(<App />);
