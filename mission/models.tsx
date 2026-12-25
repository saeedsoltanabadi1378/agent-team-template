import React, { useEffect, useState } from "react";
import { Gauge, ChevronDown, Copy, Check, Bot, Terminal, Info, Wrench, Undo2, Loader2, FileCode } from "lucide-react";
import { PageHeader } from "./shell";

// Model right-sizing (GET /models/rightsize): light work done on a top-tier
// model, and what one tier down would have cost.

const usd = (x: number) => (x >= 100 ? "$" + Math.round(x) : x >= 1 ? "$" + x.toFixed(2) : x > 0 ? "$" + x.toFixed(3) : "$0");
const SHORT: Record<string, string> = {
  "claude-opus-5-6": "Opus 5.6",
  "claude-opus-5-5": "Opus 5.5",
  "claude-fable-5-2": "Fable 5.2",
  "claude-sonnet-5-6": "Sonnet 5.6",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-haiku-5-5": "Haiku 5.5",
};
const nice = (m: string | null | undefined) => (m ? SHORT[m] || m : "?");

let cached: { days: number; at: number; data: any } | null = null;
function useRightsize(days: number) {
  const [data, setData] = useState<any>(cached && cached.days === days ? cached.data : null);
  useEffect(() => {
    let live = true;
    let timer: any;
    const load = () =>
      fetch("/models/rightsize?days=" + days)
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((d) => {
          if (!live) return;
          cached = { days, at: Date.now(), data: d };
          setData(d);
          if (d?.scan && !d.scan.complete) timer = setTimeout(load, 5000);
        })
        .catch(() => live && setData((x: any) => x || { error: "Could not reach the local server." }));
    if (!cached || cached.days !== days || Date.now() - cached.at > 60000) load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [days]);
  return data;
}

function CopyButton({ text, label = "Copy instruction" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="ghost small"
      title={text}
      onClick={() =>
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        })
      }
    >
      {done ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      <span aria-live="polite">{done ? "Copied" : label}</span>
    </button>
  );
}

function Group({ g, kind, openSession }: { g: any; kind: "main" | "subagent"; openSession: (k: string) => void }) {
  const [open, setOpen] = useState(false);
  const pct = g.lightSpend ? Math.round((g.saving / g.lightSpend) * 100) : 0;
  return (
    <li className="rs-group">
      <div className="rs-head">
        <span className="rs-name">
          {kind === "subagent" ? <Bot size={15} aria-hidden="true" /> : <Terminal size={15} aria-hidden="true" />}
          {kind === "subagent" && <b>{g.agentType}</b>}
          <code>{nice(g.model)}</code>
          <span className="rs-arrow">→</span>
          <code className="rs-target">{nice(g.target)}</code>
        </span>
        <span className="rs-num">
          <b>{usd(g.saving)}</b> <small className="muted">saved of {usd(g.lightSpend)} ({pct}%)</small>
        </span>
      </div>
      <p className="muted rs-sub">
        {g.light} of {g.runs} {kind === "subagent" ? "runs" : "sessions"} did light work on {nice(g.model)}.
      </p>
      <div className="tip-actions">
        {g.instruction && <CopyButton text={g.instruction} label="Copy rule" />}
        <button type="button" className="ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronDown size={14} className={open ? "turn" : ""} aria-hidden="true" /> {kind === "subagent" ? "Runs" : "Sessions"} ({g.examples.length}
          {g.light > g.examples.length ? ` of ${g.light}` : ""})
        </button>
      </div>
      {open && (
        <ul className="rs-examples">
          {g.examples.map((e: any, i: number) => (
            <li key={e.key + i}>
              <button type="button" className="link" onClick={() => openSession(e.key)}>
                {e.title || "Untitled session"}
              </button>
              <small className="muted">
                {e.reason} · {e.toolCalls} tool calls · {usd(e.cost)} → {usd(e.cost - e.saving)}
              </small>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function useFixes(days: number) {
  const [fixes, setFixes] = useState<any[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setFixes(null);
    fetch("/models/fixes?days=" + days)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => live && setFixes(d.fixes || []))
      .catch(() => live && setError("Could not load recommended changes."));
    return () => {
      live = false;
    };
  }, [days]);
  return { fixes, setFixes, error };
}

function ChangePreview({ f }: { f: any }) {
  if (f.kind === "agent-model")
    return (
      <pre className="fix-preview">
        {f.change.from ? <span className="del">- {f.change.from}</span> : null}
        {f.change.from ? "\n" : ""}
        <span className="ins">+ {f.change.set}</span>
      </pre>
    );
  return (
    <pre className="fix-preview">
      {f.change.add.split("\n").map((l: string, i: number) => (
        <span key={i} className="ins">
          + {l}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}

function FixItem({ f, days, update }: { f: any; days: number; update: (fixes: any[]) => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async (action: "apply" | "undo") => {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/models/fixes/" + action, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: f.id, days }) });
      const body = await r.json().catch(() => null);
      if (!r.ok) setError(body?.error || `Failed (${r.status}).`);
      else update(body.fixes || []);
    } catch {
      setError("Could not reach the local server.");
    }
    setBusy(false);
    setConfirm(false);
  };
  const where =
    f.kind === "claude-rule"
      ? "Adds this line to the “Model choices” section of"
      : f.kind === "agent-model"
        ? "Changes the model in"
        : "Adds this profile to the end of";
  const failed = error && (
    <p className="idea-error" role="alert">
      {error}
    </p>
  );
  if (f.applied)
    return (
      <li className="fix applied">
        <b>{f.title}</b>
        <code>{f.path}</code>
        <span className="fix-done">
          <Check size={14} aria-hidden="true" /> Applied{f.appliedAt ? " " + new Date(f.appliedAt).toLocaleDateString() : ""}
        </span>
        <button type="button" className="ghost small" disabled={busy} aria-label={"Undo: " + f.title} onClick={() => send("undo")}>
          {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Undo2 size={14} aria-hidden="true" />} Undo
        </button>
        {failed}
      </li>
    );
  return (
    <li className="fix">
      <div className="fix-head">
        <b>{f.title}</b>
        <small className="muted">{f.why}</small>
      </div>
      <p className="fix-where">
        <FileCode size={13} aria-hidden="true" /> {where} <code>{f.path}</code>
      </p>
      <ChangePreview f={f} />
      {f.note && <p className="muted small-print">{f.note}</p>}
      {failed}
      <div className="fix-actions">
        {f.blocked ? (
          <p className="notice">{f.blocked}</p>
        ) : confirm ? (
          <>
            <span>
              Change <code>{f.path}</code>?
            </span>
            <button type="button" className="small approve" disabled={busy} onClick={() => send("apply")}>
              {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />} Yes, apply
            </button>
            <button type="button" className="ghost small" disabled={busy} onClick={() => setConfirm(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" className="small approve" onClick={() => setConfirm(true)}>
            <Wrench size={14} aria-hidden="true" /> Apply…
          </button>
        )}
      </div>
    </li>
  );
}

function Fixes({ days }: { days: number }) {
  const { fixes, setFixes, error } = useFixes(days);
  if (error) return <p className="notice">{error}</p>;
  if (!fixes) return <p className="empty-line">Working out recommended changes…</p>;
  // Changes that can be made come first; blocked ones after them.
  const todo = fixes.filter((f) => !f.applied).sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked));
  const applied = fixes.filter((f) => f.applied);
  const item = (f: any) => <FixItem key={f.id} f={f} days={days} update={setFixes} />;
  return (
    <section className="card fixes" aria-label="Recommended changes">
      <h2 className="card-title">
        <Wrench size={16} aria-hidden="true" /> Recommended changes <small>{todo.length}</small>
      </h2>
      <p className="muted small-print">
        Each change is one small edit to one file, shown exactly below. Nothing is written until you confirm, and Undo removes only what was added. Changes apply to new
        sessions.
      </p>
      {todo.length ? (
        <ul className="fix-list">{todo.map(item)}</ul>
      ) : (
        <p className="empty-line">{applied.length ? "All recommended changes are applied." : "Nothing to change — your models already fit the work."}</p>
      )}
      {applied.length > 0 && (
        <div className="fix-applied">
          <h3 className="side-h">Applied ({applied.length})</h3>
          <ul className="fix-list">{applied.map(item)}</ul>
        </div>
      )}
    </section>
  );
}

export function ModelsPage({ openSession }: { openSession: (k: string) => void }) {
  const [days, setDays] = useState(30);
  const data = useRightsize(days);
  const t = data?.totals;
  return (
    <div className="models-page">
      <PageHeader
        title="Models"
        actions={
          <span className="seg" role="group" aria-label="Time window">
            {[7, 30, 90].map((d) => (
              <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}>
                {d} days
              </button>
            ))}
          </span>
        }
        subtitle="Work that a smaller model could have done: quick questions, reading, searching and one-file fixes that ran on a top-tier model."
      />
      {!data ? (
        <p className="empty-line">Reading your session logs… the first pass can take a minute.</p>
      ) : data.error ? (
        <p className="notice">{data.error}</p>
      ) : (
        <>
          {data.scan && !data.scan.complete && <p className="muted small-print">Still reading logs ({data.scan.pending} sessions left), so numbers will grow.</p>}
          <div className="stat-bar" role="region" aria-label="Right-sizing summary">
            <div className="stat-cell">
              <div className="stat-top">
                <span className="stat-label">Light work on big models</span>
              </div>
              <div className="stat-val">
                <b>
                  {t.light} / {t.priced}
                </b>
              </div>
            </div>
            <div className="stat-cell">
              <div className="stat-top">
                <span className="stat-label">Those runs cost</span>
              </div>
              <div className="stat-val">
                <b>{usd(t.lightSpend)}</b>
              </div>
            </div>
            <div className="stat-cell">
              <div className="stat-top">
                <span className="stat-label">On a smaller model</span>
              </div>
              <div className="stat-val">
                <b>{usd(t.lightNext)}</b>
              </div>
            </div>
            <div className="stat-cell">
              <div className="stat-top">
                <span className="stat-label">Possible saving</span>
              </div>
              <div className="stat-val">
                <b className="rs-save">{usd(t.saving)}</b>
                <small className="muted">{t.spend ? Math.round((t.saving / t.spend) * 100) : 0}% of {usd(t.spend)} total</small>
              </div>
            </div>
          </div>
          <Fixes days={days} />
          <h2 className="section-h">Details</h2>
          <div className="rs-pair">
            <section className="card" aria-label="Subagents">
              <h2 className="card-title">
                <Bot size={16} aria-hidden="true" /> Subagents <small>{data.subagents.length}</small>
              </h2>
              <p className="muted small-print">
                Subagents follow your instructions, so a rule in <code>CLAUDE.md</code> (see Recommended changes above) is the easiest win.
              </p>
              {data.subagents.length ? (
                <ul className="rs-list">
                  {data.subagents.map((g: any) => (
                    <Group key={g.agentType + g.model} g={g} kind="subagent" openSession={openSession} />
                  ))}
                </ul>
              ) : (
                <p className="empty-line">Subagents already run on fitting models.</p>
              )}
            </section>
            <section className="card" aria-label="Main sessions">
              <h2 className="card-title">
                <Terminal size={16} aria-hidden="true" /> Main sessions <small>{data.main.length}</small>
              </h2>
              <p className="muted small-print">
                For a quick question or a one-file fix, start the session on a smaller model — <code>/model sonnet</code> in Claude Code or <code>codex -m gpt-6.2-sol</code> — and
                switch back for bigger work.
              </p>
              {data.main.length ? (
                <ul className="rs-list">
                  {data.main.map((g: any) => (
                    <Group key={g.model} g={g} kind="main" openSession={openSession} />
                  ))}
                </ul>
              ) : (
                <p className="empty-line">Your sessions already use fitting models.</p>
              )}
            </section>
          </div>
          <details className="card rs-how">
            <summary>
              <Info size={14} aria-hidden="true" /> How this is worked out
            </summary>
            <ul>
              <li>
                Each session log and each subagent log is one run. Its model is the one that used the most tokens; work is counted from its tool calls (edits, files
                touched, commands).
              </li>
              <li>
                A main session is light when it made at most 3 edits in at most 2 files, used at most 25 tool calls and wrote under 20k output tokens, and did not hand work to
                subagents (coordinating needs the bigger model).
              </li>
              <li>A subagent is light when it only read and searched (40 tool calls or fewer) or made a few small edits.</li>
              <li>
                Suggestions go one tier down only: Opus or Fable → Sonnet, GPT-6.3 → GPT-6.2, and Sonnet → Haiku for read-only subagents. The saving reprices the same tokens
                — a smaller model may use more.
              </li>
              <li>
                Costs are API-equivalent estimates at public list prices. On a subscription the gain is usage limits and speed, not money. Only Claude Code and Codex logs are
                read.
              </li>
            </ul>
          </details>
        </>
      )}
    </div>
  );
}

// Session Overview: one tip when this session did light work on a big model.
export function SessionModelTip({ session }: { session: string }) {
  const data = useRightsize(30);
  const r = data?.byKey?.[session];
  if (!r) return null;
  return (
    <section className="card" aria-label="Model tip">
      <h2 className="card-title">
        <Gauge size={16} aria-hidden="true" /> Model tip
      </h2>
      <ul className="tip-list">
        <li className="tip info">
          <i className="tip-dot" aria-hidden="true" />
          <div className="tip-main">
            <b>
              {nice(r.target)} would likely have been enough here
            </b>
            <p>
              This session ran on {nice(r.model)} for {r.reason}. On {nice(r.target)} it would have cost about {usd(r.cost - r.saving)} instead of {usd(r.cost)} (API
              list prices).
            </p>
          </div>
        </li>
      </ul>
    </section>
  );
}
