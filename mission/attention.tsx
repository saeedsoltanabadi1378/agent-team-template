import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bell, BellRing, CheckCircle2, X, RotateCcw, ExternalLink, Check, Undo2, Loader2 } from "lucide-react";
import { Modal } from "./shell";
import { postJson, emitChanged, useChanged, useConfirm, routingHash } from "./changes";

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
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  // Keeping or undoing a change clears its check-in without waiting for the next poll.
  useChanged(reload);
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
  }, [demo, n]);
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
  return { data, failed, items, open, urgent, dismissed, save, bySession, demo, reload };
}
type Attention = ReturnType<typeof useAttention>;

// A check-in ("Result"): what a change led to. Review opens it; Keep or Undo close it.
function CheckIn({ x, review }: { x: any; review: () => void }) {
  const { confirm, trigger, open, close } = useConfirm();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  // A route undo is checked against the models.json seen when the confirm opened.
  const base = useRef<Promise<string | undefined> | undefined>(undefined);
  const name = x.detail || x.title;
  const run = async (what: "keep" | "undo") => {
    setBusy(what);
    setError("");
    const r = await postJson("/changes/" + what, { id: x.change, ...(what === "undo" ? { base: await base.current } : {}) });
    setBusy("");
    close(!r.ok);
    if (!r.ok) return setError(r.error);
    // Reload whatever this kind of change shows; without a kind, all of them.
    for (const kind of x.changeKind ? [x.changeKind] : ["fix", "route", "rule"]) emitChanged(kind, "drawer");
    emitChanged("check-in", "drawer");
  };
  const ask = () => {
    base.current = x.changeKind === "route" ? routingHash() : undefined;
    open();
  };
  const spin = <Loader2 size={14} className="spin" aria-hidden="true" />;
  return (
    <>
      {confirm ? (
        <>
          <span>Undo this change?</span>
          <button type="button" autoFocus disabled={!!busy} aria-label={"Yes, undo: " + name} onClick={() => run("undo")}>
            {busy ? spin : <Check size={14} aria-hidden="true" />} Yes, undo
          </button>
          <button type="button" disabled={!!busy} onClick={() => close()}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <button type="button" aria-label={"Review: " + name} onClick={review}>
            <ExternalLink size={14} aria-hidden="true" /> Review
          </button>
          <button type="button" disabled={!!busy} aria-label={"Keep: " + name} onClick={() => run("keep")}>
            {busy === "keep" ? spin : <Check size={14} aria-hidden="true" />} Keep
          </button>
          {x.canUndo && (
            <button ref={trigger} type="button" disabled={!!busy} aria-label={"Undo: " + name} onClick={ask}>
              <Undo2 size={14} aria-hidden="true" /> Undo
            </button>
          )}
        </>
      )}
      {error && (
        <span className="idea-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

// Also the Home page's "Needs you" panel (platform mode), with `att.items` narrowed to one project.
export function AttentionList({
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
        <li key={x.id} className={x.severity + (x.kind === "check-in" ? " check-in" : "") + (dismissed[x.id] ? " dismissed" : "")}>
          <em>{x.kind === "check-in" ? "Result" : label[x.severity]}</em>
          <div>
            <b>{x.title}</b>
            <p>{rich(x.detail || "")}</p>
            <small>
              {x.source} · {ago(x.t, now)}
            </small>
          </div>
          <span className="att-actions">
            {x.kind === "check-in" && <CheckIn x={x} review={() => openSession("models/changes/" + encodeURIComponent(x.change))} />}
            {x.session && known.has(x.session) && !only && (
              <button className="att-open" onClick={() => openSession(x.session)} title="Open this session">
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

// Sidebar bell with a count; opens a drawer with every item across sessions.
export function AttentionBell({
  att,
  openSession,
  known,
  rail,
}: {
  att: Attention;
  openSession: (key: string) => void;
  known: Set<string>;
  rail?: boolean;
}) {
  const [shown, setShown] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const { open, urgent, items, data, failed } = att;
  if (att.demo) return null;
  const hidden = items.length - open.length;
  const Icon = open.length ? BellRing : Bell;
  return (
    <>
      <button
        type="button"
        className={"sidebar-item bell" + (urgent ? " urgent" : open.length ? " some" : "")}
        aria-expanded={shown}
        aria-haspopup="dialog"
        onClick={() => setShown(!shown)}
        title={rail ? "Needs attention" : undefined}
      >
        <Icon size={16} aria-hidden="true" />
        <span className="sidebar-text">Needs attention</span>
        <span className="bell-count" aria-live="polite">
          {open.length ? (urgent ? `${urgent}!` : open.length) : ""}
        </span>
      </button>
      {shown &&
        createPortal(
          <Modal className="attention-drawer" aria-label="Needs attention" onClose={() => setShown(false)}>
            <header className="drawer-head">
              <b>Needs attention</b>
              <small>
                {open.length} open{urgent ? ` · ${urgent} waiting on you` : ""}
                {data ? ` · checked ${new Date(data.checked).toLocaleTimeString("en-GB")}` : ""}
              </small>
              <button type="button" className="icon" aria-label="Close" onClick={() => setShown(false)}>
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
          </Modal>,
          document.body,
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
    <section className="session-attention" aria-label="This session needs attention">
      <h2 className="session-attention-title">
        <BellRing size={16} /> Needs attention <small>{mine.length}</small>
      </h2>
      <AttentionList att={att} showAll={false} openSession={() => {}} known={known} only={session} />
    </section>
  );
}
