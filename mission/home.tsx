import React, { useEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronRight, FolderGit2, Inbox, Radio } from "lucide-react";
import { liveHash } from "./live-layout.mjs";
import { PageHeader, ProjectSelect } from "./shell";
import { Panel } from "./kit";
import { AttentionList, useAttention } from "./attention";
import { LoadState } from "./projects-common";
import { catalogKey, isRunning, startedInLabel, projectIds, projectNames, scopeIds, projectsNeedRefetch, recentSessions, refetchDelay, splitProjects, SESSIONS_GAP_MS } from "./home-data.mjs";

// #home (platform mode only): what needs you, what is running and recent work, across all
// projects or the one picked in the sidebar switcher. Sessions and projects come from the event log.

// A GET /api/v1/projects row. `registered` = added on the Projects page.
export type Project = {
  id: string;
  name: string;
  path: string;
  registered: boolean;
  first_seen_at: number | null;
  last_activity_at: number | null;
  session_count: number;
  running_count: number;
};
type Projects = { data: Project[] | null; error: string; reload: () => void };
export type Session = {
  id: string;
  project_id: string;
  title: string | null;
  started_in?: string; // mc | claude-code | t3 | other
  source_tool: string | null;
  source_ref: string | null;
  last_event_at: number | null;
  ended_at: number | null;
  event_count: number;
};

const SEEN_LIMIT = 5; // folders not added as projects, before "Show N more"
const NOT_RUNNING = "The event log is not running. Restart Mission Control with MISSION_PLATFORM=1.";

const ago = (t: number, now: number) => {
  const m = Math.max(0, Math.round((now - t) / 60000));
  return m < 1 ? "just now" : m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago";
};
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// Event-log projects (registered and seen-only) for the switcher, the palette and Home.
// One fetch, shared by App; Home reloads it with its sessions when the event stream ticks.
export function useProjects(enabled: boolean): Projects {
  const [state, setState] = useState<{ data: Project[] | null; error: string }>({ data: null, error: "" });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    fetch("/api/v1/projects?limit=200")
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!live) return;
        if (r.ok && Array.isArray(body?.projects)) setState({ data: body.projects, error: "" });
        // A failed reload keeps the last good list.
        else setState((s) => ({ data: s.data, error: r.status === 404 ? NOT_RUNNING : `Could not read projects (${r.status}).` }));
      })
      .catch(() => live && setState((s) => ({ data: s.data, error: "Could not reach the local server." })));
    return () => {
      live = false;
    };
  }, [enabled, n]);
  return { ...state, reload: () => setN((x) => x + 1) };
}

// Turns new events on the stream into refetch ticks (scoped: events of the project and of the
// folders folded into it, `scopeSet`). Sessions: at most one refetch per SESSIONS_GAP_MS.
// Projects: only when a session starts or ends, an event names a project the list doesn't
// account for (rows + aliases), or the list is 30 s old; also spaced out.
function useStreamRefresh(project: string, scopeSet: Set<string> | null, knownIds: Set<string> | null) {
  const [ticks, setTicks] = useState({ sessions: 0, projects: 0 });
  const known = useRef(knownIds);
  known.current = knownIds;
  const inScope = useRef(scopeSet);
  inScope.current = scopeSet;
  useEffect(() => {
    // The page just fetched both when it opened (or the scope changed).
    const last: Record<"sessions" | "projects", number | null> = { sessions: Date.now(), projects: Date.now() };
    const timers: Partial<Record<"sessions" | "projects", ReturnType<typeof setTimeout>>> = {};
    const schedule = (kind: "sessions" | "projects") => {
      if (timers[kind]) return;
      timers[kind] = setTimeout(() => {
        timers[kind] = undefined;
        last[kind] = Date.now();
        setTicks((t) => ({ ...t, [kind]: t[kind] + 1 }));
      }, refetchDelay(last[kind], Date.now(), SESSIONS_GAP_MS));
    };
    const stream = new EventSource("/api/v1/events/stream");
    stream.onmessage = (e) => {
      let event: any;
      try {
        event = JSON.parse(e.data);
      } catch {
        return;
      }
      if (inScope.current && !inScope.current.has(event?.project)) return;
      schedule("sessions");
      if (projectsNeedRefetch(event, known.current, last.projects, Date.now())) schedule("projects");
    };
    return () => {
      stream.close();
      clearTimeout(timers.sessions);
      clearTimeout(timers.projects);
    };
  }, [project]);
  return ticks;
}

// Event-log sessions, refetched on every sessions tick.
function useSessions(project: string, tick: number) {
  const [state, setState] = useState<{ project: string; data: Session[] | null; error: string }>({ project, data: null, error: "" });
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    fetch("/api/v1/sessions?limit=200" + (project ? "&project=" + encodeURIComponent(project) : ""))
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!live) return;
        if (r.ok && Array.isArray(body?.sessions)) setState({ project, data: body.sessions, error: "" });
        // A failed reload keeps the last good list.
        else setState((s) => ({ project, data: s.project === project ? s.data : null, error: r.status === 404 ? NOT_RUNNING : `Could not read sessions (${r.status}).` }));
      })
      .catch(() => live && setState((s) => ({ project, data: s.project === project ? s.data : null, error: "Could not reach the local server." })));
    return () => {
      live = false;
    };
  }, [project, n, tick]);
  const current = state.project === project ? state : { project, data: null, error: "" };
  return { ...current, reload: () => setN((x) => x + 1) };
}

// "Running" ages out without new events, so re-check every 30 seconds.
function useNow(everyMs = 30000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

// Also the project page's Sessions tab (platform mode), with `startedIn` and per-row `running`.
// `watchLive`: running rows also get a "Watch live" link to #live/<id> (next to the row, not in it).
export function SessionRows({ rows, running, now, names, aliases, openSession, showProject, startedIn = false, watchLive = false }: {
  rows: Session[];
  running: boolean | ((s: Session) => boolean);
  now: number;
  names: Map<string, string>; // project id -> name; a project not (yet) listed shows no name
  aliases: Record<string, string>;
  openSession: (key: string) => void;
  showProject: boolean;
  startedIn?: boolean; // first meta item: where it was started ("Claude Code") instead of the tool
  watchLive?: boolean;
}) {
  return (
    <ul className="projects-list home-sessions">
      {rows.map((s) => {
        const key = catalogKey(s);
        const title = aliases[key] || s.title || "Untitled " + (s.source_tool || "") + " session · " + key.slice(-8);
        const live = typeof running === "function" ? running(s) : running;
        const meta = [startedIn ? startedInLabel(s) : s.source_tool, showProject && names.get(s.project_id), plural(s.event_count || 0, "event")].filter(Boolean).join(" · ");
        return (
          <li key={s.id} className={watchLive && live ? "has-watch" : undefined}>
            <button type="button" onClick={() => openSession(key)} title={title}>
              <b>
                {live && <i className="dot running" aria-hidden="true" />}
                <span className="home-title">{title}</span>
                {live && <span className="badge running">Running</span>}
              </b>
              <small className="muted">
                {meta}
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
            {watchLive && live && (
              <a className="watch-live" href={liveHash(s.id)} aria-label={"Watch live: " + title}>
                <Radio size={14} aria-hidden="true" /> Watch live
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// One project row: registered ones open the project page, seen-only folders are not links.
// Compact, as in the design: name, running count, then sessions and last activity, and the
// display path (~/… or the folder name) so same-named folders can be told apart.
function ProjectRow({ p, now, open }: { p: Project; now: number; open: (id: string) => void }) {
  const body = (
    <>
      <b>
        <span className="home-title">{p.name}</span>
        {p.running_count > 0 && (
          <span className="home-running">
            <span aria-hidden="true">●</span> {p.running_count} running
          </span>
        )}
        {!p.registered && <span className="badge hollow">Not added</span>}
      </b>
      <small className="muted">
        {plural(p.session_count || 0, "session")}
        {p.last_activity_at != null ? " · last activity " + ago(p.last_activity_at, now) : ""}
      </small>
      {p.path && p.path !== p.name && (
        <span className="home-path" dir="ltr">
          {p.path}
        </span>
      )}
    </>
  );
  return (
    <li>
      {p.registered ? (
        <button type="button" onClick={() => open(p.id)}>
          {body}
          <ChevronRight size={14} className="rtl-flip" aria-hidden="true" />
        </button>
      ) : (
        <div className="home-static">{body}</div>
      )}
    </li>
  );
}

export function HomePage({
  project,
  projects,
  registered,
  setProject,
  showProjectSelect,
  att,
  known,
  aliases,
  openSession,
}: {
  project: string; // "" = all projects
  projects: Projects;
  registered: Project[]; // what the project select offers
  setProject: (id: string) => void;
  showProjectSelect: boolean; // the sidebar has no room for its select (icon rail, phones)

  att: ReturnType<typeof useAttention>;
  known: Set<string>;
  aliases: Record<string, string>;
  openSession: (key: string) => void;
}) {
  const now = useNow();
  const names = projectNames(projects.data || []);
  const ticks = useStreamRefresh(project, scopeIds(projects.data || [], project), projects.data ? projectIds(projects.data) : null);
  const sessions = useSessions(project, ticks.sessions);
  const [showAllSeen, setShowAllSeen] = useState(false);
  // Projects refresh on their stream ticks, and on a return to Home (App's first fetch covers
  // the very first visit).
  useEffect(() => {
    if (ticks.projects > 0 || projects.data) projects.reload();
  }, [ticks.projects]);
  const scoped = project ? (projects.data || []).find((p) => p.id === project) : undefined;
  // Scoped, the server already filtered the sessions, folded folders included (their rows keep
  // the folder's own project_id), so they are not filtered by id again here.
  const all = sessions.data || [];
  const running = recentSessions(all.filter((s) => isRunning(s, now)), { limit: 20 });
  const recent = recentSessions(all.filter((s) => !isRunning(s, now)), { limit: 10 });
  // Scoped: only attention items that belong to this project's sessions.
  const keys = project ? new Set(all.map(catalogKey)) : null;
  const scopedAtt = keys ? { ...att, items: att.items.filter((x) => x.session && keys.has(x.session)) } : att;
  const needs = scopedAtt.items.filter((x) => !att.dismissed[x.id]);
  const busy = !sessions.data && !sessions.error;
  const split = splitProjects(projects.data || [], { limit: SEEN_LIMIT, showAll: showAllSeen });
  const total = split.registered.length + split.seen.length + split.more;
  const openProject = (id: string) => {
    location.hash = "project:" + id;
    window.scrollTo(0, 0);
  };

  return (
    <div className="projects-page home-page">
      <PageHeader
        title="Home"
        subtitle="What needs you, what is running and what happened recently, from the event log."
        meta={
          <span>
            {new Date(now).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })} ·{" "}
            {project ? scoped?.name || "Project" : registered.length > 1 ? `All ${registered.length} projects` : "All projects"}
          </span>
        }
        actions={
          showProjectSelect || scoped?.registered ? (
            <>
              {showProjectSelect && <ProjectSelect id="home-project" className="home-project" project={project} projects={registered} setProject={setProject} />}
              {scoped?.registered && (
                <button type="button" className="ghost small" onClick={() => openProject(project)}>
                  <FolderGit2 size={14} aria-hidden="true" /> Open project
                </button>
              )}
            </>
          ) : undefined
        }
      />
      <div className="home-cols">
        <div className="home-main">
          <Panel className="home-card" title="Needs you" summary={needs.length ? <b>{needs.length}</b> : undefined} aria-label="Needs you">
            {att.failed && !att.data ? (
              <p className="notice">Could not check for problems (local server unreachable).</p>
            ) : !att.data || (project && busy) ? (
              // Scoped, which items belong to the project is known only once its sessions are.
              <div className="skeleton-rows" aria-label="Loading">
                <i />
                <i />
              </div>
            ) : project && !sessions.data ? (
              <LoadState error={sessions.error} reload={sessions.reload} text="" />
            ) : needs.length ? (
              <AttentionList att={scopedAtt} showAll={false} openSession={openSession} known={known} />
            ) : (
              <p className="calm-line">
                <CheckCircle2 size={16} aria-hidden="true" /> Nothing needs you right now.
              </p>
            )}
          </Panel>
          <Panel className="home-card" title="Running now" summary={running.length ? <b>{running.length}</b> : undefined} aria-label="Running now">
            {busy ? (
              <div className="skeleton-rows" aria-label="Loading">
                <i />
                <i />
              </div>
            ) : !sessions.data ? (
              <LoadState error={sessions.error} reload={sessions.reload} text="" />
            ) : running.length ? (
              <SessionRows rows={running} running now={now} names={names} aliases={aliases} openSession={openSession} showProject={!project} watchLive />
            ) : (
              <p className="empty-line">Nothing has run in the last 10 minutes.</p>
            )}
          </Panel>
          <Panel className="home-card" title="Recent sessions" aria-label="Recent sessions">
            {sessions.error && sessions.data && <LoadState error={sessions.error} reload={sessions.reload} text="" />}
            {busy ? (
              <div className="skeleton-rows" aria-label="Loading">
                <i />
                <i />
                <i />
              </div>
            ) : !sessions.data ? (
              <LoadState error={sessions.error} reload={sessions.reload} text="" />
            ) : recent.length ? (
              <SessionRows rows={recent} running={false} now={now} names={names} aliases={aliases} openSession={openSession} showProject={!project} />
            ) : (
              <p className="empty-line">
                <Inbox size={16} aria-hidden="true" />
                {all.length ? "No other sessions." : project ? "No sessions for this project yet." : "No sessions in the event log yet. They appear here a minute or so after an agent starts."}
              </p>
            )}
          </Panel>
        </div>
        {!project && (
          <div className="home-side">
            <Panel
              className="home-card"
              title="Projects"
              summary={total ? <b>{total}</b> : undefined}
              aria-label="Projects"
              actions={
                <a className="home-link" href="#projects">
                  All projects
                </a>
              }
            >
              {projects.error && <LoadState error={projects.error} reload={projects.reload} text="" />}
              {!projects.data && !projects.error ? (
                <div className="skeleton-rows" aria-label="Loading">
                  <i />
                  <i />
                </div>
              ) : total ? (
                <>
                  {split.registered.length > 0 && (
                    <ul className="projects-list home-projects" aria-label="Your projects">
                      {split.registered.map((p) => (
                        <ProjectRow key={p.id} p={p} now={now} open={openProject} />
                      ))}
                    </ul>
                  )}
                  {split.seen.length > 0 && (
                    <ul id="home-seen-projects" className="projects-list home-projects home-seen" aria-label="Folders not added as projects">
                      {split.seen.map((p) => (
                        <ProjectRow key={p.id} p={p} now={now} open={openProject} />
                      ))}
                    </ul>
                  )}
                  {(split.more > 0 || showAllSeen) && split.seen.length + split.more > SEEN_LIMIT && (
                    <button type="button" className="link home-more" aria-expanded={showAllSeen} aria-controls="home-seen-projects" onClick={() => setShowAllSeen(!showAllSeen)}>
                      {showAllSeen ? "Show fewer" : `Show ${split.more} more`}
                    </button>
                  )}
                </>
              ) : (
                <p className="empty-line">No projects yet. Add one on the Projects page.</p>
              )}
            </Panel>
          </div>
        )}
      </div>
    </div>
  );
}
