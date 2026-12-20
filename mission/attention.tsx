import React, { useEffect, useState } from "react";
import { BellRing, CheckCircle2, X, RotateCcw, ExternalLink } from "lucide-react";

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

export function AttentionPanel({
  demo,
  openSession,
  known,
}: {
  demo: boolean;
  openSession: (key: string) => void;
  known: Set<string>;
}) {
  const [data, setData] = useState<any>(null);
  const [failed, setFailed] = useState(false);
  const [dismissed, setDismissed] = useState(loadDismissed);
  const [showAll, setShowAll] = useState(false);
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
  const items: any[] = data?.items || [];
  const visible = items.filter((x) => showAll || !dismissed[x.id]);
  const open = items.filter((x) => !dismissed[x.id]);
  const urgent = open.filter((x) => x.severity === "action").length;
  useEffect(() => {
    const base = "Agent Mission Control";
    document.title = demo || !open.length ? base : `(${urgent || open.length}${urgent ? "!" : ""}) ${base}`;
  }, [demo, open.length, urgent]);
  if (demo) return null;
  const save = (next: Record<string, number>) => {
    // Keep the store small: forget dismissals for items that no longer exist.
    const ids = new Set(items.map((x) => x.id));
    const kept = Object.fromEntries(Object.entries(next).filter(([k]) => ids.has(k)));
    setDismissed(kept);
    try {
      localStorage.setItem(STORE, JSON.stringify(kept));
    } catch {}
  };
  const now = data?.checked || Date.now();
  const hidden = items.length - open.length;
  if (!items.length || (!open.length && !showAll))
    return (
      <div className="attention calm" role="status">
        <CheckCircle2 size={16} />
        {failed ? "Could not check for problems (local server unreachable)" : data ? "Nothing needs you right now" : "Checking…"}
        {data && <small>checked {new Date(data.checked).toLocaleTimeString("en-GB")}</small>}
        {hidden > 0 && (
          <button onClick={() => setShowAll(true)}>
            <RotateCcw size={14} /> {hidden} dismissed
          </button>
        )}
        {(data?.warnings || []).map((w: string) => (
          <small key={w} className="notice">
            {w}
          </small>
        ))}
      </div>
    );
  return (
    <section className="attention" aria-label="Needs attention">
      <header>
        <BellRing size={16} />
        <b>Needs attention</b>
        <small>
          {open.length} open{urgent ? ` · ${urgent} waiting on you` : ""} · all sessions · checked{" "}
          {new Date(data.checked).toLocaleTimeString("en-GB")}
        </small>
        {hidden > 0 && (
          <button onClick={() => setShowAll(!showAll)}>{showAll ? "Hide dismissed" : `Show ${hidden} dismissed`}</button>
        )}
      </header>
      <ul>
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
            {x.session && known.has(x.session) && (
              <button onClick={() => openSession(x.session)} title="Open this session">
                <ExternalLink size={14} /> Open
              </button>
            )}
            {dismissed[x.id] ? (
              <button
                onClick={() => {
                  const { [x.id]: _, ...rest } = dismissed;
                  save(rest);
                }}
                title="Show again"
              >
                <RotateCcw size={14} />
              </button>
            ) : (
              <button onClick={() => save({ ...dismissed, [x.id]: Date.now() })} title="Dismiss until it changes">
                <X size={14} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {(data?.warnings || []).map((w: string) => (
        <small key={w} className="notice">
          {w}
        </small>
      ))}
    </section>
  );
}
