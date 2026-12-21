import React, { useEffect, useState } from "react";
import { Bell, BellRing, CheckCircle2, X, RotateCcw, ExternalLink } from "lucide-react";

const STORE = "mission.dismissed";
const ago = (t: number, now: number) => {
  const m = Math.max(0, Math.round((now - t) / 60000));
  return m < 1 ? "just now" : m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago";
};
const label: Record<string, string> = { action: "Needs you", warn: "Problem", info: "Check" };
// `code` spans inside hints (e.g. "Run `claude auth login`").
const rich = (s: string) =>
  s.split(/(`[^`]+`)/).map((p, i) => (p.startsWith("`") ? <code key={i}>{p.slice(1, -1)}</code> : p));

function loadDismissed(): Record<string, number> {
  try {
    const d = JSON.parse(localStorage.getItem(STORE) || "{}");
    return d && typeof d === "object" ? d : {};
  } catch {
    return {};
  }
}

// One poll of /attention for the whole page: the bell, the banner and the session dots share it.
export function useAttention(demo: boolean) {
  const [data, setData] = useState<any>(null);
  const [failed, setFailed] = useState(false);
  const [dismissed, setDismissed] = useState(loadDismissed);
  useEffect(() => {
    if (demo) return;
    let live = true;
    const load = () =>
      fetch("/attention")
        .then((r) => r.json())
        .then((d) => live && (setData(d), setFailed(false)))
        .catch(() => live && setFailed(true));
    load();
    const id = setInterval(load, 10000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [demo]);
  const items: any[] = demo ? [] : data?.items || [];
  const open = items.filter((x) => !dismissed[x.id]);
  const urgent = open.filter((x) => x.severity === "action").length;
  useEffect(() => {
    const base = "Agent Mission Control";
    document.title = demo || !open.length ? base : `(${urgent || open.length}${urgent ? "!" : ""}) ${base}`;
  }, [demo, open.length, urgent]);
  const save = (next: Record<string, number>) => {
    // Keep the store small: forget dismissals for items that no longer exist.
    const ids = new Set(items.map((x) => x.id));
    const kept = Object.fromEntries(Object.entries(next).filter(([k]) => ids.has(k)));
    setDismissed(kept);
    try {
      localStorage.setItem(STORE, JSON.stringify(kept));
    } catch {}
  };
  // Worst open severity per session, for the status dots in the session list.
  const bySession: Record<string, string> = {};
  const rank: Record<string, number> = { action: 3, warn: 2, info: 1 };
  for (const x of open)
    if (x.session && (rank[x.severity] || 0) > (rank[bySession[x.session]] || 0)) bySession[x.session] = x.severity;
  return { data, failed, items, open, urgent, dismissed, save, bySession, demo };
}
type Attention = ReturnType<typeof useAttention>;

function AttentionList({
  att,
  showAll,
  openSession,
  known,
  only,
}: {
  att: Attention;
  showAll: boolean;
  openSession: (key: string) => void;
  known: Set<string>;
  only?: string;
}) {
  const { items, dismissed, save, data } = att;
  const now = data?.checked || Date.now();
  const visible = items.filter((x) => (showAll || !dismissed[x.id]) && (!only || x.session === only));
  return (
    <ul className="attention-list">
      {visible.map((x) => (
        <li key={x.id} className={x.severity + (dismissed[x.id] ? " dismissed" : "")}>
          <em>{label[x.severity]}</em>
          <div>
            <b>{x.title}</b>
            <p>{rich(x.detail || "")}</p>
            <small>
              {x.source} · {ago(x.t, now)}
            </small>
          </div>
          <span className="att-actions">
            {x.session && known.has(x.session) && !only && (
              <button onClick={() => openSession(x.session)} title="Open this session">
                <ExternalLink size={14} /> Open
              </button>
            )}
            {dismissed[x.id] ? (
              <button
                aria-label="Show again"
                title="Show again"
                onClick={() => {
                  const { [x.id]: _, ...rest } = dismissed;
                  save(rest);
                }}
              >
                <RotateCcw size={14} />
              </button>
            ) : (
              <button
                aria-label="Dismiss"
                onClick={() => save({ ...dismissed, [x.id]: Date.now() })}
                title="Dismiss until it changes"
              >
                <X size={14} />
              </button>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

// Top-bar bell with a count; opens a drawer with every item across sessions.
export function AttentionBell({
  att,
  openSession,
  known,
}: {
  att: Attention;
  openSession: (key: string) => void;
  known: Set<string>;
}) {
  const [shown, setShown] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const { open, urgent, items, data, failed } = att;
  useEffect(() => {
    if (!shown) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setShown(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [shown]);
  if (att.demo) return null;
  const hidden = items.length - open.length;
  const Icon = open.length ? BellRing : Bell;
  return (
    <>
      <button
        className={"bell" + (urgent ? " urgent" : open.length ? " some" : "")}
        aria-expanded={shown}
        aria-haspopup="dialog"
        onClick={() => setShown(!shown)}
        title="Needs attention"
      >
        <Icon size={16} />
        <span className="sr-only">Needs attention</span>
        <span className="bell-count" aria-live="polite">
          {open.length ? (urgent ? `${urgent}!` : open.length) : ""}
        </span>
      </button>
      {shown && (
        <>
          <div className="scrim" onClick={() => setShown(false)} />
          <aside className="drawer attention-drawer" role="dialog" aria-label="Needs attention">
            <header>
              <b>Needs attention</b>
              <small>
                {open.length} open{urgent ? ` · ${urgent} waiting on you` : ""}
                {data ? ` · checked ${new Date(data.checked).toLocaleTimeString("en-GB")}` : ""}
              </small>
              <button aria-label="Close" onClick={() => setShown(false)}>
                <X size={16} />
              </button>
            </header>
            {failed && <p className="notice">Could not check for problems (local server unreachable).</p>}
            {!data && !failed && (
              <div className="skeleton-rows">
                <i /><i /><i />
              </div>
            )}
            {data && !open.length && !showAll && (
              <p className="calm-line">
                <CheckCircle2 size={16} /> Nothing needs you right now.
              </p>
            )}
            <AttentionList
              att={att}
              showAll={showAll}
              known={known}
              openSession={(k) => {
                setShown(false);
                openSession(k);
              }}
            />
            {hidden > 0 && (
              <button className="link" onClick={() => setShowAll(!showAll)}>
                {showAll ? "Hide dismissed" : `Show ${hidden} dismissed`}
              </button>
            )}
            {(data?.warnings || []).map((w: string) => (
              <p key={w} className="notice">
                {w}
              </p>
            ))}
          </aside>
        </>
      )}
    </>
  );
}

// Inline banner, shown only while something is waiting on the user.
export function AttentionBanner({ att, openSession, known }: { att: Attention; openSession: (k: string) => void; known: Set<string> }) {
  const waiting = att.open.filter((x) => x.severity === "action");
  if (att.demo || !waiting.length) return null;
  const first = waiting[0];
  return (
    <div className="attention-banner" role="status">
      <BellRing size={16} />
      <b>
        {waiting.length === 1 ? first.title : `${waiting.length} items are waiting on you`}
      </b>
      {waiting.length === 1 && first.session && known.has(first.session) && (
        <button onClick={() => openSession(first.session)}>
          <ExternalLink size={14} /> Open
        </button>
      )}
    </div>
  );
}

// This session's items, for the Overview tab.
export function SessionAttention({ att, session, known }: { att: Attention; session: string; known: Set<string> }) {
  const mine = att.open.filter((x) => x.session === session);
  if (att.demo || !mine.length) return null;
  return (
    <section className="card session-attention" aria-label="This session needs attention">
      <h2 className="card-title">
        <BellRing size={16} /> Needs attention <small>{mine.length}</small>
      </h2>
      <AttentionList att={att} showAll={false} openSession={() => {}} known={known} only={session} />
    </section>
  );
}
