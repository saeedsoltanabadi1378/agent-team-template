import React, { useEffect, useState } from "react";
import { Inbox } from "lucide-react";
import { Panel } from "./kit";
import { LoadState, useGet } from "./projects-common";
import { SessionRows, type Session } from "./home";
import { isRunning, recentSessions } from "./home-data.mjs";

// Project page, Sessions tab (platform mode): this project's sessions from the event log,
// newest first. Rows open the existing session view, as on Home.

const NO_NAMES = new Map<string, string>();
const LIMIT = 100;

export function ProjectSessions({ id, aliases, openSession }: { id: string; aliases: Record<string, string>; openSession: (key: string) => void }) {
  const list = useGet<{ sessions: Session[] }>("/api/v1/sessions?project=" + encodeURIComponent(id) + "&limit=" + LIMIT);
  // "Running" ages out without a reload, so re-check every 30 seconds.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);
  const rows = recentSessions(list.data?.sessions || [], { limit: LIMIT });
  const running = rows.filter((s) => isRunning(s, now)).length;
  return (
    <Panel
      title="Sessions"
      summary={list.data ? <><b>{rows.length >= LIMIT ? "Latest " + LIMIT : rows.length}</b>{running ? ` · ${running} running` : ""}</> : undefined}
      aria-label="Project sessions"
      actions={
        <button type="button" className="ghost small" onClick={list.reload} disabled={!list.data && !list.error}>
          Refresh
        </button>
      }
    >
      {list.error && list.data && <LoadState error={list.error} reload={list.reload} text="" />}
      {!list.data ? (
        list.error ? (
          <LoadState error={list.status === 404 ? "The event log is not running. Restart Mission Control with MISSION_PLATFORM=1." : list.error} reload={list.reload} text="" />
        ) : (
          <div className="skeleton-rows" aria-label="Loading sessions">
            <i />
            <i />
            <i />
          </div>
        )
      ) : rows.length ? (
        <div className="home-page">
          <SessionRows rows={rows} running={(s) => isRunning(s, now)} now={now} names={NO_NAMES} aliases={aliases} openSession={openSession} showProject={false} startedIn watchLive />
        </div>
      ) : (
        <p className="empty-line">
          <Inbox size={16} aria-hidden="true" /> No sessions recorded for this project yet. They appear here a minute or so after an agent starts in its folder.
        </p>
      )}
    </Panel>
  );
}
