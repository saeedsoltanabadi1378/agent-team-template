import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Bot, Check, ChevronRight, Coins, FilePen, Inbox, MessageSquare, Radio, ShieldQuestion, Terminal, TriangleAlert, User, Wrench, X, Circle, Flag } from "lucide-react";
import { PageHeader, useMedia } from "./shell";
import { Panel } from "./kit";
import { LoadState } from "./projects-common";
import { catalogKey, isRunning, recentSessions, startedInLabel } from "./home-data.mjs";
import type { Session } from "./home";
// The same fold the server and Replay use (pure, browser-safe).
import { createView, addSteps, toStep, agentList, agentState, agentName, lanes, graph, summary } from "./events/views.mjs";
import { layoutGraph, graphCols, nextNode, pathOf, GRAPH, spanBox, spanKinds, timelineGroups, isFailed, fmtDuration, fmtOffset, liveHash, liveRoute, LIVE_TABS, laneWindow, defaultLaneWindow, LANE_WINDOWS, shortSessionTitle } from "./live-layout.mjs";

// #live (platform mode only): pick a session, then watch it as a graph of agents, a timeline of
// steps or lanes on a time axis. Steps come from /api/v1/steps, then the event stream (SSE).

const SYSTEM_SESSION = "mc-system";
const FLUSH_MS = 250; // fold incoming steps and re-render at most 4 times a second
const TICK_MS = 5000; // agent states (working -> idle) age without new events
const PAGE = 500; // timeline rows per "Show earlier"
const ANNOUNCE_MS = 10000; // the status node speaks at most this often (except for changes of state)
const NOT_RUNNING = "The event log is not running. Restart Mission Control with MISSION_PLATFORM=1.";

// One formatter for every clock on the page (thousands of timeline rows).
const TIME = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const clock = (t: number) => TIME.format(t);
const ago = (t: number, now: number) => {
  const m = Math.max(0, Math.round((now - t) / 60000));
  return m < 1 ? "just now" : m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago";
};
const plural = (n: number, one: string, many = one + "s") => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const tail = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;

function useNow(everyMs: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

// Event-log sessions (newest 200), refetched every 15 s while the page is open.
function useLiveSessions() {
  const [state, setState] = useState<{ data: Session[] | null; error: string }>({ data: null, error: "" });
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    fetch("/api/v1/sessions?limit=200")
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!live) return;
        if (r.ok && Array.isArray(body?.sessions)) setState({ data: body.sessions, error: "" });
        else setState((s) => ({ data: s.data, error: r.status === 404 ? NOT_RUNNING : `Could not read sessions (${r.status}).` }));
      })
      .catch(() => live && setState((s) => ({ data: s.data, error: "Could not reach the local server." })));
    const t = setTimeout(() => setN((x) => x + 1), 15000);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [n]);
  return { ...state, reload: () => setN((x) => x + 1) };
}

type Props = {
  route: string; // the hash without "#"
  names: Map<string, string>; // project id -> name
  aliases: Record<string, string>;
  openSession: (key: string) => void;
};

export function LivePage({ route, names, aliases, openSession }: Props) {
  const r = liveRoute(route) || { session: "", tab: "graph" };
  const sessions = useLiveSessions();
  if (!r.session) return <LivePicker sessions={sessions} names={names} aliases={aliases} />;
  return <LiveSession key={r.session} id={r.session} initialTab={r.tab} row={sessions.data?.find((s) => s.id === r.session)} listed={!!sessions.data} names={names} aliases={aliases} openSession={openSession} />;
}

const sessionTitle = (s: Session, aliases: Record<string, string>) => aliases[catalogKey(s)] || s.title || "Untitled " + (s.source_tool || "") + " session · " + catalogKey(s).slice(-8);

// ---- Session picker ----

// Opens the only running session once per page load (going back to #live later shows the list).
let autoOpened = false;

function LivePicker({ sessions, names, aliases }: { sessions: ReturnType<typeof useLiveSessions>; names: Map<string, string>; aliases: Record<string, string> }) {
  const now = useNow(30000);
  const all = sessions.data || [];
  const running = recentSessions(all.filter((s) => s.id !== SYSTEM_SESSION && isRunning(s, now)), { limit: 50 });
  const recent = recentSessions(all.filter((s) => !isRunning(s, now) && s.id !== SYSTEM_SESSION), { limit: 20 });
  useEffect(() => {
    if (autoOpened || !sessions.data) return;
    autoOpened = true;
    if (running.length === 1) location.replace(liveHash(running[0].id));
  }, [sessions.data]);
  const rows = (list: Session[], live: boolean) => (
    <ul className="projects-list home-sessions live-picker-list">
      {list.map((s) => (
        <li key={s.id}>
          <button type="button" onClick={() => (location.hash = liveHash(s.id).slice(1))} title={sessionTitle(s, aliases)}>
            <b>
              {live && <i className="dot running" aria-hidden="true" />}
              <span className="home-title">{sessionTitle(s, aliases)}</span>
              {live && <span className="badge running">Running</span>}
            </b>
            <small className="muted">
              {[startedInLabel(s), names.get(s.project_id)].filter(Boolean).join(" · ")}
              {s.last_event_at != null && (
                <>
                  {" · "}
                  <time dateTime={new Date(s.last_event_at).toISOString()} title={new Date(s.last_event_at).toLocaleString()}>
                    {ago(s.last_event_at, now)}
                  </time>
                </>
              )}
            </small>
            <ChevronRight size={14} className="rtl-flip" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
  const busy = !sessions.data && !sessions.error;
  return (
    <div className="projects-page home-page live-page">
      <PageHeader title="Live" subtitle="Watch a session as it runs: its agents, every step and who worked when. From the event log." />
      <Panel className="home-card" title="Running now" summary={running.length ? <b>{running.length}</b> : undefined} aria-label="Running now" aria-busy={busy || undefined}>
        {busy ? (
          <div className="skeleton-rows" aria-label="Loading sessions">
            <i />
            <i />
          </div>
        ) : !sessions.data ? (
          <LoadState error={sessions.error} reload={sessions.reload} text="" />
        ) : running.length ? (
          rows(running, true)
        ) : (
          <p className="empty-line">
            <Radio size={16} aria-hidden="true" /> Nothing running. Start a session in Claude Code, T3 or Codex and it appears here.
          </p>
        )}
      </Panel>
      <Panel className="home-card" title="Recent sessions" aria-label="Recent sessions">
        {busy ? (
          <div className="skeleton-rows" aria-label="Loading sessions">
            <i />
            <i />
            <i />
          </div>
        ) : !sessions.data ? null : recent.length ? (
          rows(recent, false)
        ) : (
          <p className="empty-line">
            <Inbox size={16} aria-hidden="true" /> No other sessions in the event log yet.
          </p>
        )}
      </Panel>
    </div>
  );
}

// ---- One session ----

type View = ReturnType<typeof createView>;
type Step = { id: string | null; seq: number | null; ts: number; type: string; inst: string | null; atype: string | null; label: string; kind: string; ok: boolean | null; dur: number | null; file: string | null; model: string | null };
// off: the server answers 404 (event log or platform mode turned off); no more retries.
type Stream = "connecting" | "live" | "reconnecting" | "off";

// Loads the steps, then follows the stream from `tailFrom`. The view is folded in place and
// `version` ticks (throttled) when it changes.
function useLiveSteps(id: string) {
  const view = useRef<View>(createView());
  const [version, setVersion] = useState(0);
  const [load, setLoad] = useState<{ status: "loading" | "ready" | "error"; error: string; truncated: boolean }>({ status: "loading", error: "", truncated: false });
  const [stream, setStream] = useState<Stream>("connecting");
  const [attempt, setAttempt] = useState(0); // reconnect tries since the stream was last up
  const [n, setN] = useState(0); // reload
  const retry = useRef<() => void>(() => {});
  useEffect(() => {
    let live = true;
    let es: EventSource | null = null;
    let cursor = 0;
    let backoff = 1000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let lastFlush = 0;
    let buffer: Step[] = [];
    let tries = 0;
    let wasDown = false;
    view.current = createView();
    setLoad({ status: "loading", error: "", truncated: false });
    setStream("connecting");
    const flush = () => {
      flushTimer = undefined;
      lastFlush = Date.now();
      const batch = buffer;
      buffer = [];
      if (addSteps(view.current, batch)) setVersion((v) => v + 1);
    };
    const later = () => {
      setStream("reconnecting");
      setAttempt(++tries);
      timer = setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 30000);
    };
    const connect = () => {
      if (!live) return;
      clearTimeout(timer);
      es?.close();
      es = new EventSource("/api/v1/events/stream?after=" + cursor);
      es.onopen = () => {
        tries = 0;
        backoff = 1000;
        setAttempt(0);
        setStream("live");
        if (!wasDown) return;
        wasDown = false;
        // After a server restart the log may be a different one (a reset or restored database):
        // its newest seq is below our cursor, so nothing would ever arrive. Load again from scratch.
        fetch("/api/v1/events?session=" + encodeURIComponent(id) + "&after=" + cursor + "&limit=1")
          .then((r) => (r.ok ? r.json() : null))
          .then((b) => live && b && Number.isFinite(Number(b.latestSeq)) && Number(b.latestSeq) < cursor && setN((x) => x + 1))
          .catch(() => {});
      };
      es.onmessage = (m) => {
        let e: any;
        try {
          e = JSON.parse(m.data);
        } catch {
          return;
        }
        const seq = Number(e?.seq ?? m.lastEventId);
        if (Number.isFinite(seq) && seq > cursor) cursor = seq;
        if (!e || e.session === SYSTEM_SESSION || e.session !== id) return;
        const st = toStep(e);
        if (!st) return;
        buffer.push(st);
        if (!flushTimer) flushTimer = setTimeout(flush, Math.max(0, FLUSH_MS - (Date.now() - lastFlush)));
      };
      es.onerror = () => {
        es?.close();
        es = null;
        if (!live) return;
        wasDown = true;
        // EventSource hides the status: ask a plain route. 404 = the event log is off; stop.
        fetch("/api/v1/sessions?limit=1")
          .then((r) => {
            if (!live) return;
            if (r.status === 404) setStream("off");
            else later();
          })
          .catch(() => live && later());
      };
    };
    retry.current = () => {
      backoff = 1000;
      connect();
    };
    fetch("/api/v1/steps?session=" + encodeURIComponent(id))
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!live) return;
        if (!r.ok || !Array.isArray(body?.steps)) {
          setLoad({ status: "error", error: r.status === 404 ? NOT_RUNNING : `Could not read this session (${r.status}).`, truncated: false });
          return;
        }
        addSteps(view.current, body.steps);
        cursor = Number(body.tailFrom) || 0;
        setLoad({ status: "ready", error: "", truncated: body.truncated === true });
        setVersion((v) => v + 1);
        connect();
      })
      .catch(() => live && setLoad({ status: "error", error: "Could not reach the local server.", truncated: false }));
    return () => {
      live = false;
      clearTimeout(timer);
      clearTimeout(flushTimer);
      es?.close();
    };
  }, [id, n]);
  return { view: view.current, version, load, stream, attempt, retry: () => retry.current(), reload: () => setN((x) => x + 1) };
}

// One polite status node for the whole page. Changes of state (connection lost or back, the first
// new steps) speak at once; a growing count speaks at most every ANNOUNCE_MS.
function useAnnouncer() {
  const [text, setText] = useState("");
  const last = useRef(0);
  const pending = useRef<{ text: string; timer?: ReturnType<typeof setTimeout> }>({ text: "" });
  useEffect(() => () => clearTimeout(pending.current.timer), []);
  return {
    text,
    say(next: string, now = false) {
      const wait = last.current + ANNOUNCE_MS - Date.now();
      clearTimeout(pending.current.timer);
      if (now || wait <= 0) {
        last.current = Date.now();
        setText(next);
        return;
      }
      pending.current = {
        text: next,
        timer: setTimeout(() => {
          last.current = Date.now();
          setText(pending.current.text);
        }, wait),
      };
    },
  };
}

const STATE_LABEL: Record<string, string> = { working: "Working", idle: "Idle", done: "Done" };

function LiveSession({ id, initialTab, row, listed, names, aliases, openSession }: { id: string; initialTab: string; row?: Session; listed: boolean; names: Map<string, string>; aliases: Record<string, string>; openSession: (key: string) => void }) {
  const live = useLiveSteps(id);
  const { view, version, load, stream } = live;
  const now = useNow(TICK_MS);
  const [tab, setTabState] = useState(LIVE_TABS.includes(initialTab) ? initialTab : "graph");
  const [selected, setSelected] = useState<string | null>(null);
  const openedFrom = useRef<HTMLElement | null>(null);
  const announcer = useAnnouncer();
  // The tab lives in the URL (#live/<id>?view=lanes); replaceState keeps Back for real navigation,
  // and a hash change for this session (typed, Back/Forward) moves the tab.
  const setTab = (t: string) => {
    setTabState(t);
    history.replaceState(null, "", liveHash(id, t));
  };
  useEffect(() => {
    const sync = () => {
      const r = liveRoute(location.hash.slice(1));
      if (r && r.session === id) setTabState(r.tab);
    };
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, [id]);
  const narrow = useMedia("(max-width: 1099.98px)"); // the inspector becomes a modal bottom sheet
  const sum = useMemo(() => summary(view, { now }), [version, now]);
  const agents = useMemo(() => agentList(view), [version]);
  const coord = agents.find((a: any) => a.type === "coordinator") || agents[0];
  const ended = row?.ended_at != null || view.steps.some((s: Step) => s.type === "session.ended");
  const last = view.last ?? row?.last_event_at ?? null;
  const state = ended ? "finished" : last != null && isRunning({ ended_at: null, last_event_at: last }, now) ? "running" : "idle";
  const quiet = state === "running" && sum.agents > 0 && sum.working === 0 && last != null ? fmtOffset(now - last) : "";
  // Not in the newest 200 sessions (the list refetches every 15 s): a short id, never the raw obs-… id.
  const title = row ? sessionTitle(row, aliases) : shortSessionTitle(id);
  const sessionKey = row ? catalogKey(row) : id.replace(/^obs-/, "");
  const agent = selected ? view.agents[selected] : null;
  // Opening remembers where focus was (node, span, chip); closing goes back there.
  const open = (inst: string) => {
    if (inst !== selected) openedFrom.current = document.activeElement as HTMLElement | null;
    setSelected(inst);
  };
  const close = () => {
    const inst = selected;
    const back = openedFrom.current;
    setSelected(null);
    setTimeout(() => {
      if (back?.isConnected && back !== document.body) back.focus();
      else if (inst) document.querySelector<HTMLElement>(`[data-agent="${CSS.escape(inst)}"]`)?.focus();
    }, 0);
  };
  const toggle = (inst: string) => (inst === selected ? close() : open(inst));
  // Speak connection changes once (not every "try N").
  const prevStream = useRef(stream);
  useEffect(() => {
    const was = prevStream.current;
    prevStream.current = stream;
    if (stream === "reconnecting" && was !== "reconnecting") announcer.say("Connection lost. Reconnecting…", true);
    else if (stream === "live" && was === "reconnecting") announcer.say("Connection back. Live again.", true);
    else if (stream === "off") announcer.say(NOT_RUNNING, true);
  }, [stream]);
  const prevFresh = useRef(0);
  const onFresh = (n: number) => {
    const was = prevFresh.current;
    prevFresh.current = n;
    if (n > 0 && n !== was) announcer.say(plural(n, "new step"), was === 0);
  };

  const status = (
    <p className="sr-only" role="status">
      {announcer.text}
    </p>
  );
  const header = (
    <PageHeader
      title={title}
      badge={
        load.status === "ready" ? (
          <span className={"badge live-state " + state}>
            {state === "running" && <i className="dot running" aria-hidden="true" />}
            {state === "running" ? (quiet ? `Running · quiet for ${quiet}` : "Running") : state === "finished" ? "Finished" : "Idle"}
          </span>
        ) : undefined
      }
      actions={
        <>
          <button type="button" className="ghost small" onClick={() => (location.hash = "live")}>
            All live sessions
          </button>
          <button type="button" className="ghost small" onClick={() => openSession(sessionKey)}>
            Session page
          </button>
        </>
      }
      meta={
        <>
          {row && <span>Started in {startedInLabel(row)}</span>}
          {row && names.get(row.project_id) && <span>{names.get(row.project_id)}</span>}
          {coord?.model && <span className="mono">{coord.model}</span>}
          {last != null && (
            <span>
              Last activity{" "}
              <time dateTime={new Date(last).toISOString()} title={new Date(last).toLocaleString()}>
                {ago(last, now)}
              </time>
            </span>
          )}
        </>
      }
    />
  );
  let body: React.ReactNode;
  if (load.status === "loading")
    body = (
      <div className="skeleton" aria-label="Loading session">
        <i className="s-strip" />
        <i className="s-tabs" />
        <i className="s-card" />
      </div>
    );
  else if (load.status === "error") body = <LoadState error={load.error} reload={live.reload} text="" />;
  else {
    const missing = !view.steps.length;
    body = (
      <>
        {stream === "reconnecting" && (
          <div className="live-offline">
            <span aria-hidden="true">◆</span>
            <span>
              <b>Reconnecting…</b>
              {live.attempt > 1 ? ` · try ${live.attempt}.` : ""} Showing steps up to {last != null ? clock(last) : "now"}. Agents keep running and this page catches up when the connection is back.
            </span>
            <button type="button" className="ghost small" onClick={live.retry}>
              Retry now
            </button>
          </div>
        )}
        {stream === "off" && <LoadState error={NOT_RUNNING + " Steps shown are from before it stopped."} reload={live.reload} text="" />}
        {load.truncated && <p className="notice info">This session is long: showing its newest {plural(view.steps.length, "step")}. Older steps are left out.</p>}
        {missing ? (
          <p className="empty-line">
            <Inbox size={16} aria-hidden="true" /> {listed && !row ? "This session isn't in the event log yet. It appears a minute or so after the agent starts." : "No steps recorded for this session yet."}
          </p>
        ) : (
          <>
            <div className="live-stats" role="group" aria-label="Session totals">
              <Stat label="Working" value={`${sum.working} of ${sum.agents}`} hint="agents working now, of all agents in this session" />
              <Stat label="Steps" value={sum.steps.toLocaleString()} />
              <Stat label="Tool calls" value={sum.tools.toLocaleString()} />
              <Stat label="Edits" value={sum.edits.toLocaleString()} />
              <Stat label="Errors" value={sum.errors.toLocaleString()} danger={sum.errors > 0} />
              <Stat label="Duration" value={fmtDuration(sum.durationMs)} />
            </div>
            <div className="live-body">
              <div className="live-main">
                <Tabs tabs={[["graph", "Graph"], ["timeline", "Timeline"], ["lanes", "Lanes"]]} active={tab} onChange={setTab} label="Live view" idPrefix="live" />
                <div className="tabpanel" role="tabpanel" id={"live-panel-" + tab} aria-labelledby={"live-tab-" + tab}>
                  {tab === "graph" && <GraphView view={view} version={version} now={now} selected={selected} toggle={toggle} />}
                  {tab === "timeline" && <TimelineView view={view} version={version} selected={selected} toggle={toggle} onFresh={onFresh} />}
                  {tab === "lanes" && <LanesView view={view} version={version} now={now} running={state === "running"} selected={selected} open={open} />}
                </div>
              </div>
              {agent && <Inspector view={view} version={version} agent={agent} now={now} onClose={close} open={open} sheet={narrow} />}
            </div>
          </>
        )}
      </>
    );
  }
  // The status node stays mounted through loading, errors and the page itself.
  return (
    <div className={"live-page" + (agent && load.status === "ready" ? " has-inspector" : "")}>
      {status}
      {header}
      {body}
    </div>
  );
}

function Stat({ label, value, hint, danger }: { label: string; value: React.ReactNode; hint?: string; danger?: boolean }) {
  return (
    <div className={"live-stat" + (danger ? " danger" : "")} title={hint}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

// A tab row: 40px, the selected tab underlined in the accent; arrows, Home and End move.
// Only the selected tab points at a panel (the others are not rendered).
function Tabs({ tabs, active, onChange, label, idPrefix }: { tabs: [string, string][]; active: string; onChange: (t: string) => void; label: string; idPrefix: string }) {
  const keys = (e: React.KeyboardEvent) => {
    const i = tabs.findIndex(([t]) => t === active);
    const j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
    if (j === null) return;
    e.preventDefault();
    const next = tabs[(j + tabs.length) % tabs.length][0];
    onChange(next);
    setTimeout(() => document.getElementById(idPrefix + "-tab-" + next)?.focus(), 0);
  };
  return (
    <div className="tabbar live-tabs" role="tablist" aria-label={label} onKeyDown={keys}>
      {tabs.map(([t, name]) => (
        <button key={t} type="button" role="tab" id={idPrefix + "-tab-" + t} aria-selected={t === active} aria-controls={t === active ? idPrefix + "-panel-" + t : undefined} tabIndex={t === active ? 0 : -1} onClick={() => onChange(t)}>
          {name}
        </button>
      ))}
    </div>
  );
}

// State by shape as well as colour: working = filled dot, idle = ring, done = check mark.
function StateDot({ state }: { state: string }) {
  if (state === "done") return <Check className="live-dot done" size={12} strokeWidth={3.5} aria-hidden="true" />;
  return <i className={"live-dot " + (state === "working" ? "working" : "idle")} aria-hidden="true" />;
}

// ---- Graph ----

function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return w;
}

function GraphView({ view, version, now, selected, toggle }: { view: View; version: number; now: number; selected: string | null; toggle: (id: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const cols = graphCols(width);
  const layout = useMemo(() => layoutGraph(graph(view, { now }), { cols }), [version, now, cols]);
  const [focus, setFocus] = useState<string | null>(null);
  const current = layout.nodes.some((n) => n.id === (focus ?? selected)) ? focus ?? selected : layout.nodes[0]?.id;
  const keys = (e: React.KeyboardEvent) => {
    const next = nextNode(layout, current, e.key);
    if (!next) return;
    e.preventDefault();
    setFocus(next);
    const el = box.current?.querySelector<HTMLElement>(`[data-agent="${CSS.escape(next)}"]`);
    el?.focus();
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const nodes = layout.nodes as any[];
  return (
    <Panel className="live-card" title="Agents" summary={<b>{nodes.length}</b>} aria-label="Agents graph">
      <div ref={box} className="live-graph-box" tabIndex={-1}>
        <div className="live-graph" style={{ width: layout.width, height: layout.height }} onKeyDown={keys} role="group" aria-label={`${nodes.length} agents. Arrow keys move between them, Enter opens one.`}>
          <svg className="live-edges" width={layout.width} height={layout.height} aria-hidden="true">
            {layout.edges.map((e: any) => (
              <path key={e.kind + e.from + e.to} className={"live-edge " + e.kind + (selected && (e.from === selected || e.to === selected) ? " on" : "")} d={pathOf(e.points)} />
            ))}
          </svg>
          {nodes.map((n) => {
            const word = STATE_LABEL[n.state] || n.state;
            return (
              <button
                key={n.id}
                type="button"
                data-agent={n.id}
                className={"live-node " + n.state + (n.type === "coordinator" ? " coord" : "") + (n.placeholder ? " placeholder" : "") + (selected === n.id ? " selected" : "")}
                style={{ left: n.x, top: n.y, width: GRAPH.nodeW, height: GRAPH.nodeH }}
                tabIndex={n.id === current ? 0 : -1}
                aria-pressed={n.placeholder ? undefined : selected === n.id}
                aria-disabled={n.placeholder ? true : undefined}
                aria-label={n.placeholder ? `${n.name}, not seen yet` : `${n.name}, ${word}. ${plural(n.steps, "step")}, ${plural(n.tools, "tool call")}, ${plural(n.edits, "edit")}, ${plural(n.errors, "error")}.`}
                onFocus={() => setFocus(n.id)}
                onClick={() => !n.placeholder && toggle(n.id)}
              >
                <span className="live-node-name">
                  <StateDot state={n.state} />
                  {/* The task label reads better than "type · label"; the type is on the next line. */}
                  <b title={n.name}>{view.agents[n.id]?.label || n.name}</b>
                </span>
                <small title={[word, n.type, n.model].filter(Boolean).join(" · ")}>
                  <span className={"live-state-word " + n.state}>{word}</span> · {[n.type, n.model].filter(Boolean).join(" · ")}
                </small>
                <small className="live-node-counts">
                  {n.steps} steps · {n.tools} tools · {n.edits} edits{n.errors ? <span className="tone-bad"> · {n.errors} errors</span> : ""}
                </small>
              </button>
            );
          })}
        </div>
      </div>
      <div className="live-legend" aria-hidden="true">
        <span>
          <StateDot state="working" /> Working
        </span>
        <span>
          <StateDot state="idle" /> Idle
        </span>
        <span>
          <StateDot state="done" /> Done
        </span>
        <span>
          <i className="live-key spawn" /> Started
        </span>
        <span>
          <i className="live-key message" /> Message or handoff
        </span>
        <span className="live-legend-end">Click an agent to inspect, again to close · scroll to pan</span>
      </div>
    </Panel>
  );
}

// ---- Timeline ----

const KIND_ICON: Record<string, React.ElementType> = { tool: Wrench, terminal: Terminal, edit: FilePen, message: MessageSquare, user: User, turn: Flag, agent: Bot, approval: ShieldQuestion, error: TriangleAlert, warning: TriangleAlert, usage: Coins, other: Circle };
const KIND_NAME: Record<string, string> = { tool: "Tool", terminal: "Command", edit: "Edit", message: "Message", user: "User", turn: "Turn", agent: "Agent", approval: "Approval", error: "Error", warning: "Warning", usage: "Usage", other: "Event" };
const FILTERS: [string, string][] = [["all", "All"], ["tools", "Tools"], ["edits", "Edits"], ["messages", "Messages"], ["errors", "Errors"]];

// Steps never change once folded, so a row renders once.
const TimelineRow = React.memo(function TimelineRow({ st }: { st: Step }) {
  const Icon = KIND_ICON[st.kind] || Circle;
  const bad = isFailed(st);
  return (
    <li className={bad ? "failed" : ""}>
      <time dateTime={new Date(st.ts).toISOString()}>{clock(st.ts)}</time>
      <Icon size={14} aria-label={KIND_NAME[st.kind] || st.kind} className={"live-kind " + st.kind} />
      <span className="live-tl-label" title={st.label}>
        {st.label}
      </span>
      <span className="live-tl-state">{bad ? <span className="tone-bad">✕ failed</span> : st.ok === true ? <span className="tone-good">✓</span> : st.dur ? fmtDuration(st.dur) : ""}</span>
    </li>
  );
});

function TimelineView({ view, version, selected, toggle, onFresh }: { view: View; version: number; selected: string | null; toggle: (id: string) => void; onFresh: (n: number) => void }) {
  const [kind, setKindState] = useState("all");
  const [agentFilter, setAgentState] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const list = useRef<HTMLDivElement>(null);
  // Following: at the top (newest first) as steps arrive. Scrolled away: `pin` holds how many
  // steps matched then; the window grows by every new match, so the rows being read stay put.
  const [pin, setPin] = useState<number | null>(null);
  const follow = pin === null;
  const t = useMemo(() => timelineGroups(view.steps, { kind, agent: agentFilter, limit, pinTotal: pin }), [version, kind, agentFilter, limit, pin]);
  const agents = useMemo(() => agentList(view), [version]);
  const name = (inst: string | null) => (inst && view.agents[inst] ? agentName(view.agents[inst]) : "Session");
  useLayoutEffect(() => {
    if (follow && list.current) list.current.scrollTop = 0;
  }, [version, follow]);
  useEffect(() => onFresh(t.fresh), [t.fresh]);
  useEffect(() => () => onFresh(0), []);
  const onScroll = () => {
    const away = (list.current?.scrollTop || 0) > 24;
    if (away && follow) setPin(t.total);
    else if (!away && !follow) setPin(null);
  };
  const jump = () => {
    setPin(null);
    list.current?.scrollTo({ top: 0 });
  };
  // A new filter starts again at the newest step.
  const refilter = (k: string, a: string) => {
    setKindState(k);
    setAgentState(a);
    setLimit(PAGE);
    jump();
  };
  return (
    <Panel
      className="live-card"
      title="Steps"
      summary={<b>{t.total.toLocaleString()}</b>}
      aria-label="Timeline"
      actions={
        <label className="live-select">
          <span className="sr-only">Agent</span>
          <select value={agentFilter} onChange={(e) => refilter(kind, e.target.value)}>
            <option value="">All agents</option>
            {agents.map((a: any) => (
              <option key={a.inst} value={a.inst}>
                {agentName(a)}
              </option>
            ))}
          </select>
        </label>
      }
    >
      <div className="live-tl-bar">
        <div className="seg" role="group" aria-label="Show">
          {FILTERS.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => refilter(k, agentFilter)}>
              {label}
            </button>
          ))}
        </div>
        {/* The count is visible here; the page's one status node speaks it (throttled). */}
        <div className="live-new">
          {!follow && (
            <button type="button" className="ghost small" onClick={jump}>
              <ArrowUp size={14} aria-hidden="true" /> Jump to latest{t.fresh ? ` · ${plural(t.fresh, "new step")}` : ""}
            </button>
          )}
        </div>
      </div>
      <div ref={list} className="live-tl" onScroll={onScroll} tabIndex={0} aria-label="Steps, newest first">
        {t.groups.length ? (
          <ol className="live-tl-groups">
            {t.groups.map((g) => (
              <li key={g.key} className={"live-tl-group" + (g.inst && g.inst === selected ? " selected" : "")}>
                <div className="live-tl-head">
                  {g.inst ? (
                    <button type="button" className="live-chip" data-agent={g.inst} aria-pressed={g.inst === selected} onClick={() => toggle(g.inst)}>
                      {name(g.inst)}
                    </button>
                  ) : (
                    <span className="live-chip static">Session</span>
                  )}
                  <small>
                    {plural(g.steps.length, "step")} · {clock(g.first)}
                    {g.last !== g.first ? "–" + clock(g.last) : ""}
                  </small>
                </div>
                <ol className="live-tl-rows">
                  {g.steps.map((st: Step) => (
                    <TimelineRow key={st.id || st.ts + "-" + st.seq} st={st} />
                  ))}
                </ol>
              </li>
            ))}
          </ol>
        ) : (
          <p className="empty-line">
            <Inbox size={16} aria-hidden="true" /> No steps match these filters.
          </p>
        )}
        {t.hidden > 0 && (
          <button type="button" className="ghost small live-earlier" onClick={() => setLimit((n) => n + PAGE)}>
            Show earlier ({plural(t.hidden, "step")})
          </button>
        )}
      </div>
    </Panel>
  );
}

// ---- Lanes ----

function LanesView({ view, version, now, running, selected, open }: { view: View; version: number; now: number; running: boolean; selected: string | null; open: (id: string) => void }) {
  const [winChoice, setWin] = useState<string | null>(null); // null: 1 h while running, else All
  const win = winChoice ?? defaultLaneWindow(running);
  const [showQuiet, setShowQuiet] = useState(false);
  const data = useMemo(() => lanes(view, { now }), [version, now]);
  const w = useMemo(() => laneWindow(data, { win, now, running }), [data, win, now, running]);
  const axis = w.axis;
  const rows = showQuiet ? [...w.active, ...w.quiet] : w.active;
  // Roving focus over the spans: [lane, span].
  const [at, setAt] = useState<[number, number]>([0, 0]);
  const [tip, setTip] = useState<[number, number] | null>(null);
  const tipTimer = useRef<ReturnType<typeof setTimeout>>();
  const grid = useRef<HTMLDivElement>(null);
  const cur: [number, number] = rows[at[0]]?.spans[at[1]] ? at : [Math.max(0, rows.findIndex((l: any) => l.spans.length)), 0];
  // The tooltip stays while the pointer moves onto it; Escape closes it from anywhere.
  const showTip = (t: [number, number]) => {
    clearTimeout(tipTimer.current);
    setTip(t);
  };
  const hideTip = (delay = 150) => {
    clearTimeout(tipTimer.current);
    tipTimer.current = setTimeout(() => setTip(null), delay);
  };
  useEffect(() => {
    if (!tip) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setTip(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [!!tip]);
  useEffect(() => () => clearTimeout(tipTimer.current), []);
  const focusSpan = (li: number, si: number) => {
    setAt([li, si]);
    showTip([li, si]);
    // Programmatic focus works on tabIndex -1 too: move it now, so a quick Enter acts on the new span.
    grid.current?.querySelector<HTMLElement>(`[data-span="${li}:${si}"]`)?.focus();
  };
  const keys = (e: React.KeyboardEvent) => {
    const [li, si] = cur;
    const lane = rows[li];
    if (!lane?.spans.length) return;
    if (e.key === "ArrowRight" && si + 1 < lane.spans.length) focusSpan(li, si + 1);
    else if (e.key === "ArrowLeft" && si > 0) focusSpan(li, si - 1);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const t = lane.spans[si].start;
      const step = e.key === "ArrowDown" ? 1 : -1;
      let lj = li + step;
      while (rows[lj] && !rows[lj].spans.length) lj += step;
      if (!rows[lj]) return;
      const sp = rows[lj].spans;
      let best = 0;
      sp.forEach((s: any, k: number) => Math.abs(s.start - t) < Math.abs(sp[best].start - t) && (best = k));
      focusSpan(lj, best);
    } else if (e.key === "Home") focusSpan(li, 0);
    else if (e.key === "End") focusSpan(li, lane.spans.length - 1);
    else if (e.key === "Escape" && tip) setTip(null);
    else return;
    e.preventDefault();
  };
  const real = (s: any) => [s.realStart ?? s.start, s.realEnd ?? s.end];
  const spanText = (s: any) => {
    const [a, b] = real(s);
    return `${clock(a)} to ${clock(b)} (${fmtDuration(b - a)}), ${plural(s.n, "step")}${s.errors ? ", " + plural(s.errors, "error") : ""}`;
  };
  const windows = (
    <div className="seg live-window" role="group" aria-label="Time window">
      {LANE_WINDOWS.map(([k, , label]) => (
        <button key={k} type="button" aria-pressed={win === k} onClick={() => setWin(k)}>
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <Panel
      className="live-card"
      title="Who worked when"
      summary={
        <span>
          {plural(w.active.length, "active agent")} · {win === "all" ? fmtDuration(axis.span) : "last " + fmtOffset(axis.span)}
          {running ? " · live" : ""}
        </span>
      }
      actions={windows}
      aria-label="Lanes"
    >
      <div className="live-lanes-box">
        <div className="live-lanes" ref={grid} onKeyDown={keys} role="group" aria-label="Agent lanes. Arrow keys move between spans, Enter opens the agent.">
          <div className="live-lane live-axis" aria-hidden="true">
            <span />
            <div className="live-track">
              {axis.ticks
                .filter((t: any) => t.label)
                .map((t: any) => (
                  // The last tick sits on the axis end, so it is aligned to that end.
                  <span key={t.t} className="live-tick" style={t.pct > 92 ? { insetInlineEnd: 100 - t.pct + "%" } : { insetInlineStart: t.pct + "%" }}>
                    {t.label}
                  </span>
                ))}
            </div>
          </div>
          {!rows.length && <p className="empty-line live-lanes-empty">No agent was active in this window.</p>}
          {rows.map((l: any, li: number) => {
            const a = view.agents[l.inst];
            const first = l.spans[0];
            const lastSpan = l.spans[l.spans.length - 1];
            const word = STATE_LABEL[l.state] || l.state;
            return (
              <div key={l.inst} className={"live-lane" + (selected === l.inst ? " selected" : "") + (l.spans.length ? "" : " quiet")} onClick={() => open(l.inst)}>
                <span className="live-lane-name">
                  <b title={l.name}>
                    <StateDot state={l.state} /> <span>{a?.label || l.name}</span>
                  </b>
                  <small>
                    <span className={"live-state-word " + l.state}>{word}</span>
                    {[l.type !== "coordinator" && l.type, a?.model].filter(Boolean).map((x) => " · " + x)}
                  </small>
                </span>
                <div className="live-track">
                  {first && <i className="live-life" style={{ insetInlineStart: axis.pct(first.start) + "%", width: Math.max(0, axis.pct(lastSpan.end) - axis.pct(first.start)) + "%" }} />}
                  {l.spans.map((s: any, si: number) => {
                    const box = spanBox(s, axis);
                    const on = tip && tip[0] === li && tip[1] === si;
                    const [ra, rb] = real(s);
                    const end = box.left > 60;
                    return (
                      <React.Fragment key={si}>
                        <button
                          type="button"
                          data-span={li + ":" + si}
                          data-agent={si === 0 ? l.inst : undefined}
                          className={"live-span " + (l.type === "coordinator" ? "coord" : l.state) + (s.errors ? " has-errors" : "")}
                          style={{ insetInlineStart: box.left + "%", width: box.width + "%" }}
                          tabIndex={cur[0] === li && cur[1] === si ? 0 : -1}
                          aria-label={`${l.name}, ${word}: ${spanText(s)}`}
                          onMouseEnter={() => showTip([li, si])}
                          onMouseLeave={() => hideTip()}
                          onFocus={() => (setAt([li, si]), showTip([li, si]))}
                          onBlur={() => hideTip(0)}
                          onClick={(e) => {
                            e.stopPropagation();
                            open(l.inst);
                          }}
                        />
                        {on && (
                          // The span's label says the same, so the tooltip is for the eyes only.
                          <span
                            aria-hidden="true"
                            className="live-tip"
                            style={end ? { insetInlineEnd: 100 - box.left - box.width + "%" } : { insetInlineStart: box.left + "%" }}
                            onMouseEnter={() => showTip([li, si])}
                            onMouseLeave={() => hideTip()}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <b>{l.name}</b>
                            <span>
                              {clock(ra)} – {clock(rb)} · {fmtDuration(rb - ra)}
                            </span>
                            <span>
                              {plural(s.n, "step")}
                              {s.errors ? ` · ${plural(s.errors, "error")}` : ""}
                            </span>
                            <span className="muted">{spanKinds(s, KIND_NAME)}</span>
                          </span>
                        )}
                      </React.Fragment>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {axis.nowPct != null && (
            <div className="live-now-wrap" aria-hidden="true">
              <span />
              <div className="live-track">
                <i className="live-now" style={{ insetInlineStart: axis.nowPct + "%" }}>
                  {axis.anchor !== "end" && <span>now</span>}
                </i>
              </div>
            </div>
          )}
        </div>
        {w.quiet.length > 0 && (
          <button type="button" className="link live-quiet-toggle" aria-expanded={showQuiet} onClick={() => setShowQuiet(!showQuiet)}>
            {showQuiet ? "Hide idle agents" : `Show ${plural(w.quiet.length, "idle agent")}`}
            {win !== "all" ? " (no activity in this window)" : ""}
          </button>
        )}
      </div>
      <div className="live-legend" aria-hidden="true">
        <span>
          <i className="live-key coord" /> Coordinator
        </span>
        <span>
          <i className="live-key working" /> Working
        </span>
        <span>
          <i className="live-key idle" /> Idle
        </span>
        <span>
          <i className="live-key done" /> Done
        </span>
        <span>
          <i className="live-key errors" /> Has errors
        </span>
        <span className="live-legend-end">Hover or focus a span for times · click a lane to inspect</span>
      </div>
    </Panel>
  );
}

// ---- Inspector ----

// Beside the views on wide screens; below 1100px a modal bottom sheet (native <dialog>: the page
// behind is inert, so Tab and Shift+Tab stay in the sheet; Escape or a tap above it closes).
function Inspector({ view, version, agent, now, onClose, open, sheet }: { view: View; version: number; agent: any; now: number; onClose: () => void; open: (id: string) => void; sheet: boolean }) {
  const [tab, setTab] = useState("overview");
  const [failedOnly, setFailedOnly] = useState(false);
  const box = useRef<any>(null);
  const state = agentState(agent, now);
  const name = agentName(agent);
  const mine = useMemo(() => view.steps.filter((s: Step) => s.inst === agent.inst), [version, agent.inst]);
  const tools = mine.filter((s: Step) => s.kind === "tool" || s.kind === "terminal");
  const output = mine.filter((s: Step) => s.kind === "message" || s.kind === "turn");
  const parent = agent.parent ? view.agents[agent.parent] : null;
  useLayoutEffect(() => {
    const d = box.current as HTMLDialogElement | null;
    if (!sheet || !d || d.open) return;
    d.showModal();
    return () => d.close();
  }, [sheet]);
  // Opening moves focus in; Esc inside closes.
  useEffect(() => {
    box.current?.querySelector(".live-insp-close")?.focus({ preventScroll: !sheet });
  }, [agent.inst, sheet]);
  const keys = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    onClose();
  };
  const shownTools = (failedOnly ? tools.filter(isFailed) : tools).slice(-200).reverse();
  const content = (
    <div className="live-insp-inner">
      <div className="live-insp-head">
        <div className="live-insp-label">Selected agent</div>
        <h2>{name}</h2>
        <div className="live-insp-chips">
          <span className="live-tag">{agent.type}</span>
          {agent.model && <span className="live-tag mono">{agent.model}</span>}
          <span className={"live-tag " + state}>
            <StateDot state={state} /> {STATE_LABEL[state]}
          </span>
        </div>
        <button type="button" className="icon live-insp-close" aria-label="Close inspector" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <Tabs tabs={[["overview", "Overview"], ["tools", "Tools"], ["output", "Output"]]} active={tab} onChange={setTab} label="Agent details" idPrefix="insp" />
      <div className="live-insp-body" role="tabpanel" id={"insp-panel-" + tab} aria-labelledby={"insp-tab-" + tab}>
        {tab === "overview" && (
          <>
            <div className="live-insp-stats">
              <Stat label="Steps" value={agent.steps} />
              <Stat label="Tool calls" value={agent.tools} />
              <Stat label="Edits" value={agent.edits} />
              <Stat label="Errors" value={agent.errors} danger={agent.errors > 0} />
              <Stat label="Messages" value={agent.messages} />
              <Stat label="Active for" value={fmtDuration(agent.last - agent.first)} />
            </div>
            <dl className="live-dl">
              <dt>Type</dt>
              <dd>{agent.type}</dd>
              <dt>State</dt>
              <dd>{STATE_LABEL[state]}</dd>
              <dt>Model</dt>
              <dd className={agent.model ? "mono" : "muted"}>{agent.model || "Not reported"}</dd>
              <dt>Started by</dt>
              <dd>
                {parent ? (
                  <button type="button" className="link" onClick={() => open(parent.inst)}>
                    {agentName(parent)}
                  </button>
                ) : (
                  <span className="muted">{agent.parent ? "Not in this view" : "—"}</span>
                )}
              </dd>
              <dt>First step</dt>
              <dd>
                <time dateTime={new Date(agent.first).toISOString()}>{new Date(agent.first).toLocaleString()}</time>
              </dd>
              <dt>Last step</dt>
              <dd>
                <time dateTime={new Date(agent.last).toISOString()}>{new Date(agent.last).toLocaleString()}</time>
              </dd>
              {agent.tokens > 0 && (
                <>
                  <dt>Tokens</dt>
                  <dd>{agent.tokens.toLocaleString()}</dd>
                </>
              )}
            </dl>
            <section aria-labelledby="insp-files" className="live-files">
              <h3 id="insp-files" className="live-insp-label">
                Files edited {agent.files.length ? `(${agent.files.length}${agent.files.length >= 50 ? "+" : ""})` : ""}
              </h3>
              {agent.files.length ? (
                <ul>
                  {agent.files.map((f: string) => (
                    <li key={f} title={f} dir="ltr">
                      <b>{tail(f)}</b> {tail(f) !== f && <span>{f}</span>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="empty-line">No edits.</p>
              )}
            </section>
          </>
        )}
        {tab === "tools" && (
          <>
            <div className="live-insp-bar">
              <span className="muted">
                {plural(tools.length, "call")}
                {tools.some(isFailed) ? ` · ${tools.filter(isFailed).length} failed` : ""}
              </span>
              <div className="seg" role="group" aria-label="Show">
                <button type="button" aria-pressed={!failedOnly} onClick={() => setFailedOnly(false)}>
                  All
                </button>
                <button type="button" aria-pressed={failedOnly} onClick={() => setFailedOnly(true)}>
                  Failed
                </button>
              </div>
            </div>
            {shownTools.length ? (
              <ol className="live-insp-list">
                {shownTools.map((s: Step) => {
                  const Icon = KIND_ICON[s.kind] || Wrench;
                  const bad = isFailed(s);
                  return (
                    <li key={s.id || s.ts + "-" + s.seq} className={bad ? "failed" : ""}>
                      <Icon size={14} aria-label={KIND_NAME[s.kind]} className={"live-kind " + s.kind} />
                      <code title={s.label}>{s.label}</code>
                      <span className="live-insp-meta">
                        {s.dur != null ? fmtDuration(s.dur) : ""}
                        {bad ? <span className="tone-bad"> ✕</span> : s.ok === true ? <span className="tone-good"> ✓</span> : ""}
                      </span>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="empty-line">{failedOnly ? "No failed calls." : "No tool calls."}</p>
            )}
            {tools.length > 200 && <p className="muted live-insp-note">Showing the newest 200 calls.</p>}
          </>
        )}
        {tab === "output" && (
          <>
            <p className="notice info live-insp-note">Message text isn't kept: the event log stores that a message was sent or a turn finished, not what it said.</p>
            {output.length ? (
              <ol className="live-insp-list">
                {output
                  .slice(-200)
                  .reverse()
                  .map((s: Step) => {
                    const Icon = KIND_ICON[s.kind] || MessageSquare;
                    return (
                      <li key={s.id || s.ts + "-" + s.seq}>
                        <Icon size={14} aria-label={KIND_NAME[s.kind]} className={"live-kind " + s.kind} />
                        <span>{s.label}</span>
                        <time className="live-insp-meta" dateTime={new Date(s.ts).toISOString()}>
                          {clock(s.ts)}
                        </time>
                      </li>
                    );
                  })}
              </ol>
            ) : (
              <p className="empty-line">No messages from this agent.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
  if (sheet)
    return (
      <dialog
        ref={box}
        className="live-inspector sheet"
        aria-label={"Inspector: " + name}
        onKeyDown={keys}
        onCancel={(e) => {
          e.preventDefault();
          onClose();
        }}
        // A tap on the backdrop (the page above the sheet) lands on the dialog itself.
        onClick={(e) => e.target === e.currentTarget && onClose()}
      >
        {content}
      </dialog>
    );
  return (
    <aside ref={box} className="live-inspector" aria-label={"Inspector: " + name} onKeyDown={keys}>
      {content}
    </aside>
  );
}
