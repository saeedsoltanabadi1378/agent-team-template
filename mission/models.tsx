import React, { useEffect, useRef, useState } from "react";
import { Gauge, ChevronDown, Copy, Check, Bot, Terminal, Info, Wrench, Undo2, Loader2, FileCode, Route } from "lucide-react";
import { PageHeader } from "./shell";
import { RoutingPanel, RouteDiff, useHealth, movedText, type Health } from "./advisors";
import { ChangesPanel, useChanges, useChanged, useConfirm, emitChanged, postJson, providerName, modelName } from "./changes";
import { Details, InfoTip, KpiTile } from "./kit";
import { Dumbbell } from "./charts";

// The Models page: one hub with Recommendations, Routing and Changes tabs.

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

function useInsights() {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    let live = true;
    fetch("/insights").then((r) => r.ok ? r.json() : Promise.reject()).then((d) => live && setData(d)).catch(() => live && setData({ error: true }));
    return () => { live = false; };
  }, []);
  return data;
}

function SpendByWeek() {
  const data = useInsights();
  const weeks = Array.isArray(data?.usage?.weeks) ? data.usage.weeks : [];
  const values = weeks.map((w: any) => Number(w.cost) || 0);
  const max = Math.max(1, ...values);
  return <section className="card spend-weeks" aria-label="Spend by week">
    <h2 className="card-title">Spend by week <small>Last 90 days</small></h2>
    {data?.usage?.scanning ? <p className="empty-line">Reading logs…</p> : data?.error ? <p className="empty-line">Weekly spend is unavailable right now.</p> : weeks.length ? <>
      <div className="week-chart" role="img" aria-label={`Weekly API-equivalent spend: ${weeks.map((w: any) => `$${Number(w.cost || 0).toFixed(2)}`).join(", ")}`}>
        <div className="week-y-labels"><span>{usd(max)}</span><span>{usd(max / 2)}</span><span>$0</span></div>
        <div className="week-bars">{weeks.map((w: any, i: number) => <span key={w.from || i} title={`${w.from ? new Date(w.from).toLocaleDateString() : `Week ${i + 1}`}: ${usd(Number(w.cost) || 0)}`} style={{ height: `${Math.max(2, (values[i] / max) * 100)}%` }} />)}</div>
        <div className="week-x-labels">{weeks.map((w: any, i: number) => <span key={w.from || i}>{i % Math.ceil(weeks.length / 6) === 0 || i === weeks.length - 1 ? (w.from ? new Date(w.from).toLocaleDateString([], { month: "short", day: "numeric" }) : `W${i + 1}`) : ""}</span>)}</div>
      </div>
      <Details><table className="data-table"><thead><tr><th>Week</th><th className="num">Spend</th></tr></thead><tbody>{weeks.map((w: any, i: number) => <tr key={w.from || i}><td>{w.from ? new Date(w.from).toLocaleDateString() : `Week ${i + 1}`}</td><td className="num">{usd(Number(w.cost) || 0)}</td></tr>)}</tbody></table></Details>
    </> : <p className="empty-line">No weekly spend recorded yet.</p>}
  </section>;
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

// The recommended change that covers a Details group, if any.
function fixFor(g: any, kind: "main" | "subagent", fixes: any[] | null) {
  if (!fixes) return null;
  if (kind === "subagent") {
    const mine = fixes.filter((f) => f.group === "subagent" && f.agentType === g.agentType);
    return mine.find((f) => f.kind === "agent-model") || mine.find((f) => f.targets?.includes(g.target)) || null;
  }
  const codex = /^gpt-/.test(g.model || "");
  return fixes.find((f) => f.group === "main" && (codex ? f.kind === "codex-profile" : f.kind === "claude-rule")) || null;
}

function GroupApply({ f, days, update }: { f: any; days: number; update: (fixes: any[]) => void }) {
  const { send, busy, error, confirm, setConfirm } = useFixAction(f, days, update);
  const spin = busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : null;
  return (
    <>
      {f.applied ? (
        <>
          <span className="fix-done">
            <Check size={14} aria-hidden="true" /> Applied
          </span>
          <button type="button" className="ghost small" disabled={busy} aria-label={"Undo: " + f.title} title={f.title} onClick={() => send("undo")}>
            {spin || <Undo2 size={14} aria-hidden="true" />} Undo
          </button>
        </>
      ) : f.blocked ? null : confirm ? (
        <>
          <span className="rs-confirm">
            {f.title} — change <code>{f.path}</code>?
          </span>
          <button type="button" className="small approve" autoFocus disabled={busy} aria-label={"Yes, apply: " + f.title} onClick={() => send("apply")}>
            {spin || <Check size={14} aria-hidden="true" />} Yes, apply
          </button>
          <button type="button" className="ghost small" disabled={busy} onClick={() => setConfirm(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" className="small approve" aria-label={"Apply…: " + f.title} title={f.title} onClick={() => setConfirm(true)}>
          <Wrench size={14} aria-hidden="true" /> Apply…
        </button>
      )}
      {error && (
        <p className="idea-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function Group({ g, kind, openSession, fix, days, update }: { g: any; kind: "main" | "subagent"; openSession: (k: string) => void; fix: any; days: number; update: (fixes: any[]) => void }) {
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
        {fix && <GroupApply f={fix} days={days} update={update} />}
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
  const [n, setN] = useState(0);
  const shownDays = useRef(0);
  useChanged((d) => d.kind === "fix" && d.from !== "fixes" && setN((x) => x + 1));
  useEffect(() => {
    let live = true;
    // A reload keeps the list on screen; a new time window starts over.
    if (shownDays.current !== days) setFixes(null);
    shownDays.current = days;
    fetch("/models/fixes?days=" + days)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => {
        if (!live) return;
        setError("");
        setFixes(d.fixes || []);
      })
      .catch(() => live && setError("Could not load recommended changes."));
    return () => {
      live = false;
    };
  }, [days, n]);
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

function Applied({ changeId, after }: { changeId?: string | null; after: string }) {
  return (
    <p className="notice ok" role="status">
      <Check size={14} aria-hidden="true" />
      Applied. We'll check back after {after}.{" "}
      <a href={"#models/changes" + (changeId ? "/" + encodeURIComponent(changeId) : "")}>See it in Changes</a>
    </p>
  );
}

// What applying a fix should do, said before it is applied.
function expected(f: any, days: number) {
  if (f.kind === "codex-profile")
    return (
      <>
        Only sessions started with <code>codex -p light</code> change.
      </>
    );
  if (f.saving > 0) return <>Expected effect: about ${f.saving.toFixed(2)} less per {days} days on these runs.</>;
  return f.alias ? <>Expected effect: these runs move to {modelName(f.alias)}.</> : null;
}

// Apply or undo one recommended change, after the user confirms it.
function useFixAction(f: any, days: number, update: (fixes: any[]) => void, onApplied?: (changeId: string | null | undefined, applied: boolean) => void) {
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
      else {
        update(body.fixes || []);
        onApplied?.(body.changeId, action === "apply");
        emitChanged("fix", "fixes");
      }
    } catch {
      setError("Could not reach the local server.");
    }
    setBusy(false);
    setConfirm(false);
  };
  return { send, busy, error, confirm, setConfirm };
}

function FixItem({ f, days, update, onApplied }: { f: any; days: number; update: (fixes: any[]) => void; onApplied: (changeId: string | null | undefined, applied: boolean) => void }) {
  const { send, busy, error, confirm, setConfirm } = useFixAction(f, days, update, onApplied);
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
        {f.changeId && (
          <a className="link" href={"#models/changes/" + encodeURIComponent(f.changeId)} aria-label={"See effect: " + f.title}>
            See effect
          </a>
        )}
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
      {!f.blocked && expected(f, days) && (
        <p className="muted small-print">
          {expected(f, days)} We'll check back after 8 similar sessions.
        </p>
      )}
      {failed}
      <div className="fix-actions">
        {f.blocked ? (
          <p className="notice">{f.blocked}</p>
        ) : confirm ? (
          <>
            <span>
              Change <code>{f.path}</code>?
            </span>
            <button type="button" className="small approve" disabled={busy} aria-label={"Yes, apply: " + f.title} onClick={() => send("apply")}>
              {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />} Yes, apply
            </button>
            <button type="button" className="ghost small" disabled={busy} onClick={() => setConfirm(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" className="small approve" aria-label={"Apply…: " + f.title} onClick={() => setConfirm(true)}>
            <Wrench size={14} aria-hidden="true" /> Apply…
          </button>
        )}
      </div>
    </li>
  );
}

function Fixes({ days, state }: { days: number; state: ReturnType<typeof useFixes> }) {
  const { fixes, setFixes, error } = state;
  const [done, setDone] = useState<{ changeId?: string | null } | null>(null);
  if (error) return <p className="notice">{error}</p>;
  if (!fixes) return <p className="empty-line">Working out recommended changes…</p>;
  // Changes that can be made come first; blocked ones after them.
  const todo = fixes.filter((f) => !f.applied).sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked));
  const applied = fixes.filter((f) => f.applied);
  const item = (f: any) => <FixItem key={f.id} f={f} days={days} update={setFixes} onApplied={(changeId, applied) => setDone(applied ? { changeId } : null)} />;
  return (
    <section className="card fixes" aria-label="Recommended changes">
      <h2 className="card-title">
        <Wrench size={16} aria-hidden="true" /> Recommended changes <small>{todo.length}</small>
      </h2>
      <p className="muted small-print">Confirm each file edit before applying; Undo removes only what was added. Changes apply to new sessions. <InfoTip label="About recommended changes">Each suggestion is one small edit to one file, shown exactly below. Nothing is written until you confirm, and Undo removes only what was added.</InfoTip></p>
      {done && <Applied changeId={done.changeId} after="8 similar sessions" />}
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

// ---- Routing suggestions (from GET /advisors/health) ----
const DISMISSED = "mission.dismissedSuggestions";
const loadDismissed = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(DISMISSED) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

function Suggestion({ s, blocked, base, onApplied, onStale, dismiss }: { s: any; blocked: string; base: string; onApplied: (changeId: string) => void; onStale: () => void; dismiss: () => void }) {
  const { confirm, trigger, open, close } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const first = s.after?.[0];
  const apply = async () => {
    setBusy(true);
    setError("");
    const r = await postJson("/advisors/suggestions/apply", { id: s.id, base });
    setBusy(false);
    close(!r.ok);
    if (r.ok) onApplied(r.body?.changeId);
    else if (r.body?.code === "stale") onStale();
    else setError(r.error);
  };
  return (
    <li className="fix">
      <div className="fix-head">
        <b>{s.reason}</b>
        <span className="badge">
          Last {s.days} days · {s.calls} calls
        </span>
      </div>
      {first && (
        <p>
          Move {providerName(first.provider)} {modelName(first.model)} to first place for {s.role}.
        </p>
      )}
      <RouteDiff diff={[{ role: s.role, before: s.before, after: s.after }]} />
      <p className="muted small-print">Expected effect: fewer failed first tries. We'll check back after 8 {s.role} calls.</p>
      {blocked && <p className="notice">{blocked}</p>}
      {error && (
        <p className="idea-error" role="alert">
          {error}
        </p>
      )}
      <div className="fix-actions">
        {confirm ? (
          <>
            <span>Change the {s.role} route?</span>
            <button type="button" className="small approve" autoFocus disabled={busy || !!blocked} aria-label={"Yes, apply: " + s.reason} onClick={apply}>
              {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />} Yes, apply
            </button>
            <button type="button" className="ghost small" disabled={busy} onClick={() => close()}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button ref={trigger} type="button" className="small approve" disabled={!!blocked} aria-label={"Apply…: " + s.reason} onClick={open}>
              <Wrench size={14} aria-hidden="true" /> Apply…
            </button>
            <button type="button" className="ghost small" aria-label={"Not now: " + s.reason} onClick={dismiss}>
              Not now
            </button>
          </>
        )}
      </div>
    </li>
  );
}

function Suggestions({ health, dirty }: { health: Health; dirty: boolean }) {
  const [dismissed, setDismissed] = useState(loadDismissed);
  const [applied, setApplied] = useState<{ changeId?: string; role: string } | null>(null);
  const [changed, setChanged] = useState("");
  const list: any[] = (health.data?.suggestions || []).filter((s: any) => !dismissed.includes(s.id)).slice(0, 3);
  if (!list.length && !applied && !changed) return null;
  const blocked = dirty ? "Save or discard your route edits first." : movedText(health.data?.route);
  const dismiss = (id: string) => {
    const next = [...dismissed, id].slice(-50);
    setDismissed(next);
    try {
      localStorage.setItem(DISMISSED, JSON.stringify(next));
    } catch {}
  };
  return (
    <section className="card fixes" aria-label="Routing suggestions">
      <h2 className="card-title">
        <Route size={16} aria-hidden="true" /> Routing suggestions <small>{list.length || ""}</small>
      </h2>
      <p className="muted small-print">Based on the last 7 days of advisor calls, whatever time window is picked above.</p>
      {applied && <Applied changeId={applied.changeId} after={`8 ${applied.role} calls`} />}
      {changed && (
        <p className="notice" role="status">
          {changed}
        </p>
      )}
      <ul className="fix-list">
        {list.map((s) => (
          <Suggestion
            key={s.id}
            s={s}
            blocked={blocked}
            base={health.data.base}
            dismiss={() => dismiss(s.id)}
            onStale={() => {
              setChanged(`The ${s.role} route changed. Showing the new suggestion.`);
              health.reload();
            }}
            onApplied={(changeId) => {
              setChanged("");
              setApplied({ changeId, role: s.role });
              emitChanged("route", "suggestions");
            }}
          />
        ))}
      </ul>
    </section>
  );
}

function Recommendations({ days, health, advisors, dirty, openSession }: { days: number; health: Health; advisors: boolean; dirty: boolean; openSession: (k: string) => void }) {
  const data = useRightsize(days);
  const fixState = useFixes(days);
  const t = data?.totals;
  const chartRows = [...(data?.subagents || []), ...(data?.main || [])].slice(0, 7).map((g: any) => ({ label: `${g.agentType ? g.agentType + " · " : ""}${nice(g.model)}`, before: Number(g.lightSpend) || 0, after: Math.max(0, (Number(g.lightSpend) || 0) - (Number(g.saving) || 0)) }));
  return (
    <>
      {!data ? (
        <p className="empty-line">Reading your session logs… the first pass can take a minute.</p>
      ) : data.error ? (
        <p className="notice">{data.error}</p>
      ) : (
        <>
          {data.scan && !data.scan.complete && <p className="muted small-print">Still reading logs ({data.scan.pending} sessions left), so numbers will grow.</p>}
          <div className="stat-bar models-kpis" role="region" aria-label="Right-sizing summary">
            <KpiTile label="Light runs" value={`${t.light} / ${t.priced}`} />
            <KpiTile label="Their cost" value={usd(t.lightSpend)} />
            <KpiTile label="On smaller model" value={usd(t.lightNext)} />
            <KpiTile label="Possible saving" value={usd(t.saving)} delta={<>{t.spend ? Math.round((t.saving / t.spend) * 100) : 0}% of {usd(t.spend)} total</>} />
          </div>
          <div className="rs-charts">
            {chartRows.length ? <section className="card rs-dumbbell" aria-label="Where it goes">
              <h2 className="card-title">Where it goes <small>Current vs smaller model</small></h2>
              <Dumbbell rows={chartRows} label="Estimated spend before and after right-sizing by model group" />
              <Details><p>Each row compares current spend with the estimate after moving light work one model tier down.</p></Details>
            </section> : <section className="card rs-dumbbell" aria-label="Where it goes"><h2 className="card-title">Where it goes</h2><p className="empty-line">There is not enough priced work to compare yet.</p></section>}
            <SpendByWeek />
          </div>
          <Fixes days={days} state={fixState} />
          {advisors && <Suggestions health={health} dirty={dirty} />}
          <h2 className="section-h">Details</h2>
          <div className="rs-pair">
            <section className="card" aria-label="Subagents">
              <h2 className="card-title">
                <Bot size={16} aria-hidden="true" /> Subagents <small>{data.subagents.length}</small>
              </h2>
              <p className="muted small-print">
                Subagents follow your instructions, so a rule in <code>CLAUDE.md</code> is the easiest win. Apply adds that card's change, the same one listed in Recommended changes above.
              </p>
              {data.subagents.length ? (
                <ul className="rs-list">
                  {data.subagents.map((g: any) => (
                    <Group key={g.agentType + g.model} g={g} kind="subagent" openSession={openSession} fix={fixFor(g, "subagent", fixState.fixes)} days={days} update={fixState.setFixes} />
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
                    <Group key={g.model} g={g} kind="main" openSession={openSession} fix={fixFor(g, "main", fixState.fixes)} days={days} update={fixState.setFixes} />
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
    </>
  );
}

const TABS = [
  ["recommendations", "Recommendations", "What to change so work runs on a model that fits it."],
  ["routing", "Routing", "Which models each advisor tries, in order, and how that is going."],
  ["changes", "Changes", "Everything you changed, and what happened afterwards."],
] as const;
export type ModelsTab = (typeof TABS)[number][0];
export const modelsHash = (tab: ModelsTab) => (tab === "recommendations" ? "models" : "models/" + tab);

// `advisors` is null until /settings has answered.
export function ModelsPage({ openSession, tab, changeId, advisors }: { openSession: (k: string) => void; tab: ModelsTab; changeId: string; advisors: boolean | null }) {
  const [days, setDays] = useState(30);
  const [dirty, setDirty] = useState(false);
  const tabs = TABS.filter(([id]) => id !== "routing" || advisors !== false);
  const active = tabs.some(([id]) => id === tab) ? tab : "recommendations";
  // A panel mounts on its first visit and stays, so an unsaved route draft survives tab switches.
  const visited = useRef(new Set<ModelsTab>());
  visited.current.add(active);
  const health = useHealth(days, advisors !== false);
  const changes = useChanges(visited.current.has("routing") || visited.current.has("changes"));
  // The list can be out of date (changed in another tab, by hand or by auto-route):
  // read it again on every return to it and on every deep link. The first visit loads by itself.
  const loaded = useRef(false);
  useEffect(() => {
    if (active === "recommendations") return;
    if (loaded.current) changes.reload();
    loaded.current = true;
  }, [active, changeId]);
  const select = (next: ModelsTab) => (location.hash = modelsHash(next));
  const keys = (e: React.KeyboardEvent) => {
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const i = tabs.findIndex(([id]) => id === active);
    const step = e.key === "ArrowRight" ? (rtl ? -1 : 1) : e.key === "ArrowLeft" ? (rtl ? 1 : -1) : 0;
    const j = step ? i + step : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
    if (j === null) return;
    e.preventDefault();
    const next = tabs[(j + tabs.length) % tabs.length][0];
    select(next);
    setTimeout(() => document.getElementById("mtab-" + next)?.focus(), 0);
  };
  const panel = (id: ModelsTab, content: () => React.ReactNode) =>
    tabs.some(([t]) => t === id) && (
      <div className="tabpanel" id={"mpanel-" + id} role="tabpanel" aria-labelledby={"mtab-" + id} hidden={active !== id}>
        {visited.current.has(id) && content()}
      </div>
    );
  return (
    <div className="models-page models-hub">
      <PageHeader
        title="Models"
        actions={
          active !== "changes" && (
            <span className="seg" role="group" aria-label="Time window">
              {[7, 30, 90].map((d) => (
                <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}>
                  {d} days
                </button>
              ))}
            </span>
          )
        }
        subtitle={TABS.find(([id]) => id === active)![2]}
      />
      <div className="tabbar" role="tablist" aria-label="Model sections" onKeyDown={keys}>
        {tabs.map(([id, name]) => (
          <button key={id} id={"mtab-" + id} type="button" role="tab" aria-selected={active === id} aria-controls={"mpanel-" + id} tabIndex={active === id ? 0 : -1} onClick={() => select(id)}>
            {name}
            {id === "routing" && dirty && (
              <>
                <i className="tab-dot accent" aria-hidden="true" />
                <span className="sr-only">unsaved changes</span>
              </>
            )}
          </button>
        ))}
      </div>
      {panel("recommendations", () => (
        <Recommendations days={days} health={health} advisors={advisors !== false} dirty={dirty} openSession={openSession} />
      ))}
      {panel("routing", () => (
        <RoutingPanel health={health} changes={changes} onDirty={setDirty} />
      ))}
      {panel("changes", () => (
        <ChangesPanel changes={changes} focus={active === "changes" ? changeId : ""} routing={advisors !== false} seeRecommendations={() => select("recommendations")} />
      ))}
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
