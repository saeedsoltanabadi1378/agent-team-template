import React, { useEffect, useState } from "react";
import {
  LayoutDashboard,
  GitMerge,
  Coins,
  TriangleAlert,
  Gauge,
  Lightbulb,
  MessageSquareQuote,
  Hourglass,
  ChevronDown,
  ArrowRight,
  Undo2,
  Check,
  Loader2,
  Route,
  Inbox,
  ShieldCheck,
} from "lucide-react";
import { ApplyInstruction, AiAnalysis } from "./apply";
import { PageHeader } from "./shell";
import { ReportStrip, emitChanged, useChanged, useChanges } from "./changes";
import { Details, InfoTip, KpiTile, Meter, Panel } from "./kit";
import { DivergingColumns, Sparkline } from "./charts";

// The Report (GET /report?days=N): what came of your agent sessions, what went
// sideways, corrections you keep repeating, and usage limits ahead.

const usd = (x: number | null | undefined) => (x == null ? "–" : x >= 100 ? "$" + Math.round(x) : x >= 1 ? "$" + x.toFixed(2) : x > 0 ? "$" + x.toFixed(2) : "$0");
const pct = (x: number) => Math.round((x || 0) * 100) + "%";
const when = (t: number | null | undefined) => (t ? new Date(t).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "?");
const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 60 ? m + " min ago" : m < 48 * 60 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " days ago";
};

const OUTCOME_LABEL: Record<string, string> = {
  merged: "Merged",
  shipped: "Shipped",
  reverted: "Reverted",
  tested: "Tested, not committed",
  unfinished: "Unfinished",
  "no-code": "No code changes",
};
const OUTCOME_HELP: Record<string, string> = {
  merged: "A commit it made is on your default branch, or it merged a PR.",
  shipped: "It committed, pushed or opened a PR.",
  reverted: "A commit it made was reverted later.",
  tested: "It changed code and its last test run passed, but nothing was committed.",
  unfinished: "It changed code but neither committed nor ended on a passing test.",
};
const BAR = ["merged", "shipped", "tested", "unfinished", "reverted"];

async function post(path: string, body: any) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "Request failed");
  return d;
}

function useReport(days: number) {
  const [data, setData] = useState<any>(null);
  const [n, reload] = useState(0);
  useEffect(() => {
    let live = true,
      timer: any;
    const load = () =>
      fetch("/report?days=" + days)
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((d) => {
          if (!live) return;
          setData(d);
          if (d?.scan && !d.scan.complete) timer = setTimeout(load, 5000);
        })
        .catch(() => live && setData((x: any) => x || { error: "Could not reach the local server." }));
    load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [days, n]);
  return { data, setData, reload: () => reload((x) => x + 1) };
}

function usePrevious(days: number, ready: boolean) {
  const [result, setResult] = useState<any>(undefined);
  useEffect(() => {
    let live = true;
    setResult(undefined);
    if (!ready || (days !== 7 && days !== 30)) return () => { live = false; };
    fetch(`/report/previous?days=${days}`).then((r) => r.ok ? r.json() : Promise.reject())
      .then((d) => live && setResult(d?.previous || null)).catch(() => live && setResult(null));
    return () => { live = false; };
  }, [days, ready]);
  return days === 90 ? null : result;
}

function KpiDelta({ label, current, previous, format, betterWhen }: { label: string; current: number | null; previous: number | null; format: (n: number) => string; betterWhen: "up" | "down" }) {
  if (previous == null || current == null) return <span className="kpi-no-history">No earlier data</span>;
  const delta = current - previous;
  const positive = betterWhen === "up" ? delta > 0 : delta < 0;
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
  return <span className={`kpi-delta ${delta === 0 ? "neutral" : positive ? "good" : "bad"}`} aria-label={`${positive ? "Improved" : "Changed"} ${format(Math.abs(delta))} versus previous ${label}`}>
    {delta > 0 ? "↑" : delta < 0 ? "↓" : "→"} {sign}{format(Math.abs(delta))} <small>vs previous</small>
  </span>;
}

function Ledger({ sessions, days, openSession }: { sessions: any[] | undefined; days: number; openSession: (key: string) => void }) {
  const codeSessions = (sessions || []).filter((x) => x.outcome !== "no-code");
  const landed = codeSessions.filter((x) => x.outcome === "merged" || x.outcome === "shipped").reduce((sum, x) => sum + (Number(x.cost) || 0), 0);
  const total = codeSessions.reduce((sum, x) => sum + (Number(x.cost) || 0), 0);
  return <Panel className="ledger-panel" title="Spend that landed" summary={<><b>{usd(landed)}</b> landed above / {usd(Math.max(0, total - landed))} did not, below</>} footer={<><span className="ledger-legend"><i className="landed" />Landed <i className="adrift" />Did not land <i className="sideways" />Went sideways</span><Details><p>Shipped means committed, pushed, opened or merged a pull request. No-code sessions are left out of the ledger.</p><ul className="ledger-table">{codeSessions.map((x) => <li key={x.key}><button type="button" onClick={() => openSession(x.key)}>{x.title || "Untitled session"}</button><span>{OUTCOME_LABEL[x.outcome] || x.outcome}</span><b>{usd(x.cost)}</b></li>)}</ul></Details></>}>
    {sessions?.length ? <DivergingColumns sessions={codeSessions.map((x) => ({ ...x, title: x.title || "Untitled session" }))} start={Date.now() - days * 864e5} end={Date.now()} label={`${usd(landed)} of ${usd(total)} spent on code landed in the last ${days} days`} openSession={openSession} /> : <p className="ledger-empty">Session history will appear here when the server provides ledger data.</p>}
  </Panel>;
}

function ReportTop({ summary, data, setData, days, openSession, goto }: { summary: any; data: any; setData: (f: any) => void; days: number; openSession: (key: string) => void; goto: (page: string) => void }) {
  const previous = usePrevious(days, true);
  const delta = (key: string, format: (n: number) => string, direction: "up" | "down") => <KpiDelta label={key} current={summary[key]} previous={previous?.[key] ?? null} format={format} betterWhen={direction} />;
  const ledger = data.ledger as any[] | undefined;
  const code = ledger?.filter((x) => x.outcome !== "no-code") || [];
  const spark = (key: string, mode: string) => {
    const width = 28;
    if (!ledger?.length) return undefined;
    const now = Date.now(), day = 864e5;
    const vals = Array.from({ length: width }, (_, i) => {
      const from = now - (width - i) * day, to = from + day;
      return code.filter((x) => x.t >= from && x.t < to && (mode !== "sideways" || x.sideways)).reduce((n, x) => n + (mode === "ship" ? Number(x.outcome === "merged" || x.outcome === "shipped") : Number(x.cost) || 0), 0);
    });
    return <Sparkline values={vals} label={`${key} history`} />;
  };
  const cost = summary.costPerShipped == null ? null : summary.costPerShipped;
  return <>
    <div className="stat-bar report-kpis" role="region" aria-label="Report summary">
      <KpiTile label="Shipped" value={summary.codeSessions ? pct(summary.shipRate) : "–"} info="Share of sessions that changed code and shipped work." delta={delta("shipRate", (n) => `${(n * 100).toFixed(0)} pts`, "up")} sparkline={spark("Shipped", "ship")} />
      <KpiTile label="Cost per shipped" value={usd(cost)} info="API-equivalent cost divided by shipped code sessions." delta={delta("costPerShipped", usd, "down")} sparkline={spark("Cost per shipped", "cost")} />
      <KpiTile label="API-equivalent spend" value={usd(summary.cost)} delta={delta("cost", usd, "down")} sparkline={spark("Spend", "cost")} />
      <KpiTile label="Went sideways" value={summary.sideways} info={`About ${usd(summary.sidewaysCost)} spent after things went wrong.`} delta={delta("sideways", (n) => String(n), "down")} sparkline={spark("Sideways", "sideways")} />
      {summary.savings != null && <KpiTile label="Could save" value={usd(summary.savings)} onClick={() => goto("models")} />}
    </div>
    <ReportStrip changes={useChanges(true, false)} />
    <div className="report-top-grid">
      <Ledger sessions={ledger} days={days} openSession={openSession} />
      <Limits data={data} setData={setData} />
    </div>
  </>;
}

function Stat({ Icon, label, value, sub, onClick, tone }: any) {
  const inner = (
    <>
      <div className="stat-top">
        <span className="stat-label">
          <Icon size={14} /> {label}
        </span>
      </div>
      <div className="stat-val">
        <b className={tone ? "tone-" + tone : ""}>{value}</b>
      </div>
      {sub && <small className="muted stat-sub">{sub}</small>}
    </>
  );
  return onClick ? (
    <button type="button" className="stat-cell interactive" onClick={onClick}>
      {inner}
    </button>
  ) : (
    <div className="stat-cell">{inner}</div>
  );
}

function OutcomeBar({ counts }: { counts: Record<string, number> }) {
  const total = BAR.reduce((s, k) => s + (counts[k] || 0), 0);
  if (!total) return null;
  return (
    <div className="outcome-bar-wrap">
      <div className="outcome-bar" role="img" aria-label={BAR.map((k) => `${OUTCOME_LABEL[k]} ${counts[k] || 0}`).join(", ")}>
        {BAR.map((k) => (counts[k] ? <i key={k} className={"o-" + k} style={{ flexGrow: counts[k] }} title={`${OUTCOME_LABEL[k]}: ${counts[k]}`} /> : null))}
      </div>
      <ul className="outcome-legend">
        {BAR.map((k) => (
          <li key={k} title={OUTCOME_HELP[k]}>
            <i className={"o-" + k} /> {OUTCOME_LABEL[k]} <b>{counts[k] || 0}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

const GROUPS: [string, string][] = [
  ["byModel", "Model"],
  ["byKind", "Kind of task"],
  ["byHost", "Agent"],
  ["bySkill", "Skill used"],
];
function Breakdown({ summary }: { summary: any }) {
  const [by, setBy] = useState("byModel");
  const rows = summary[by] || [];
  const best = rows.length > 1 ? Math.max(...rows.map((r: any) => r.shipRate)) : null;
  return (
    <section className="card">
      <h2 className="card-title">
        <GitMerge size={16} /> What gets shipped
        <span className="seg" role="group" aria-label="Group by">
          {GROUPS.map(([id, name]) => (
            <button key={id} type="button" aria-pressed={by === id} onClick={() => setBy(id)}>
              {name}
            </button>
          ))}
        </span>
      </h2>
      {rows.length ? (
        <div className="table-scroll">
          <table className="report-table">
            <thead>
              <tr>
                <th scope="col">{GROUPS.find(([id]) => id === by)?.[1]}</th>
                <th scope="col" className="num">Sessions</th>
                <th scope="col">Shipped</th>
                <th scope="col" className="num">Reverted</th>
                <th scope="col" className="num">Cost per shipped</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r: any) => (
                <tr key={r.key}>
                  <th scope="row" className="mono">
                    {r.key}
                  </th>
                  <td className="num">{r.sessions}</td>
                  <td>
                    <span className="rate">
                      <i style={{ width: pct(r.shipRate) }} className={best !== null && r.shipRate === best ? "best" : ""} />
                    </span>
                    {pct(r.shipRate)}
                  </td>
                  <td className="num">{r.reverted || "–"}</td>
                  <td className="num">{usd(r.costPerShipped)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty-line">Not enough sessions yet to compare (2 or more per group).</p>
      )}
      <p className="muted small-print">
        Counts sessions that changed code. Shipped = committed, pushed, opened or merged a PR. Cost is the API-equivalent list price; on a subscription it shows how much of your limit the work used.
      </p>
    </section>
  );
}

function Sideways({ items, openSession, total }: { items: any[]; openSession: (k: string) => void; total: number }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="card">
      <h2 className="card-title">
        <TriangleAlert size={16} /> Sessions that went sideways <small>{total}</small>
      </h2>
      {!items.length ? (
        <p className="empty-line">
          <Check size={16} /> None in this window: no long test-fail loops, no file edited over and over, no big spend that went nowhere.
        </p>
      ) : (
        <ul className="sw-list">
          {items.map((x) => {
            const isOpen = open === x.key;
            const first = x.signals[0];
            return (
              <li key={x.key} className="sw-item">
                <div className="sw-head">
                  <button type="button" className="link sw-title" onClick={() => openSession(x.key)}>
                    {x.title || "Untitled session"}
                  </button>
                  <span className="muted">
                    {x.host}
                    {x.project ? " · " + x.project : ""} · {ago(x.start)}
                  </span>
                  <span className="sw-cost">{x.costAfter ? "≈" + usd(x.costAfter) + " after" : usd(x.cost)}</span>
                </div>
                <p className="sw-what">
                  {x.signals.map((s: any) => s.title).join(" · ")}
                  {x.minutesIn != null && first.kind !== "no-ship" ? <span className="muted"> · went wrong {x.minutesIn} min in{x.minutes ? ` (of ${x.minutes})` : ""}</span> : null}
                </p>
                <p className="sw-prevent">
                  <Lightbulb size={14} aria-hidden="true" /> {x.prevent}
                </p>
                <div className="tip-actions">
                  {x.prevent && <ApplyInstruction text={x.prevent} session={x.key} label="Apply as a rule…" />}
                  <button type="button" className="ghost small" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : x.key)}>
                    <ChevronDown size={14} className={isOpen ? "turn" : ""} aria-hidden="true" /> What happened
                  </button>
                </div>
                {isOpen && (
                  <ul className="sw-signals">
                    {x.signals.map((s: any) => (
                      <li key={s.kind}>
                        <b>{s.title}.</b> {s.detail}
                        {s.at && s.kind !== "no-ship" ? <span className="muted"> Started {new Date(s.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.</span> : null}
                        {s.kind !== x.signals[0].kind && <span className="muted"> Next time: {s.prevent}</span>}
                      </li>
                    ))}
                    <li className="muted">
                      Session cost {usd(x.cost)}
                      {x.model ? " on " + x.model : ""}. Outcome: {OUTCOME_LABEL[x.outcome] || x.outcome}.
                    </li>
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Limits({ data, setData }: { data: any; setData: (f: any) => void }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [skipped, setSkipped] = useState("");
  const list = (data.forecasts || []) as any[];
  const route = data.route;
  const act = (path: string, body: any) => {
    setBusy(path);
    setError("");
    setSkipped("");
    post(path, body)
      .then((d) => {
        if (d.restored === false) setSkipped(d.reason || "nothing was restored");
        setData((x: any) => ({ ...x, forecasts: d.forecasts, route: d.route, plans: d.plans }));
        emitChanged("route", "report");
      })
      .catch((e) => setError(e.message))
      .finally(() => setBusy(""));
  };
  if (!list.length && !route && !skipped) return null;
  return (
    <section className="card">
      <h2 className="card-title">
        <Hourglass size={16} /> Usage limits
      </h2>
      <ul className="limit-list">
        {list.map((f) => {
          const name = f.provider === "codex" ? "Codex" : "Claude";
          const plan = data.plans?.[f.provider];
          const bad = f.hitsBeforeReset;
          return (
            <li key={f.provider + f.window} className={bad ? (f.limitedNow ? "limit danger" : "limit warn") : "limit"}>
              <div className="limit-head">
                <b>
                  {name} · {f.window}
                </b>
                {f.used != null && (
                  <span className="meter" aria-label={`${f.used}% used`}>
                    <i style={{ width: Math.min(100, f.used) + "%" }} />
                  </span>
                )}
                <span className="muted">{f.used != null ? f.used + "% used" : ""}</span>
              </div>
              <p>
                {f.limitedNow
                  ? `At the limit now${f.resets ? ", resets " + f.resets : ""}.`
                  : bad
                    ? `At this pace it runs out ${when(f.eta)}${f.resetsAt ? ", before it resets " + when(f.resetsAt) : ""}.`
                    : f.resetsAt
                      ? `On track. Resets ${when(f.resetsAt)}.`
                      : "On track."}
                {f.basis === "learned" && (
                  <span className="muted">
                    {" "}
                    Estimated from {f.samples} past limit hit{f.samples === 1 ? "" : "s"} (about {usd(f.threshold)} of API-equivalent use per {f.window} window).
                  </span>
                )}
              </p>
              {bad && !route && plan?.changed?.length > 0 && (
                <div className="tip-actions">
                  <button type="button" className="small" disabled={!!busy} onClick={() => act("/routes/apply", { provider: f.provider })}>
                    {busy ? <Loader2 size={14} className="spin" /> : <Route size={14} />} Route {plan.changed.length} advisor role{plan.changed.length === 1 ? "" : "s"} off {name} until it resets
                  </button>
                  <span className="muted small-print">{plan.changed.map((c: any) => `${c.role} → ${c.to}`).join(", ")}</span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {route && (
        <p className="notice ok">
          <Route size={14} /> {route.auto ? "Auto-route moved" : "Moved"} {route.changed.length} advisor role{route.changed.length === 1 ? "" : "s"} off {route.provider} until {when(route.until)}. They go back on their own then.
          <button type="button" className="ghost small" disabled={!!busy} onClick={() => act("/routes/restore", {})}>
            <Undo2 size={14} /> Restore now
          </button>
        </p>
      )}
      {skipped && (
        <p className="notice" role="status">
          Restore skipped: {skipped}.
        </p>
      )}
      {error && <p className="notice">{error}</p>}
    </section>
  );
}

function Rule({ t, days, onApplied }: { t: any; days: number; onApplied: (applied: any) => void }) {
  const [text, setText] = useState(t.rule);
  const [target, setTarget] = useState(t.targets.find((x: any) => x.id.startsWith("project"))?.id || (t.hosts.includes("Codex") && !t.hosts.includes("Claude Code") ? "codex" : "claude"));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const applied = t.applied;
  const go = (path: string, body: any) => {
    setBusy(true);
    setError("");
    post(path, body)
      .then((d) => {
        onApplied(d.applied);
        emitChanged("rule", "report");
      })
      .catch((e) => setError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <li className="rule">
      <div className="rule-head">
        <span className="muted">
          Said in {t.sessions} sessions ({t.times} times){t.project ? " · " + t.project : ""}
        </span>
        <button type="button" className="ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronDown size={14} className={open ? "turn" : ""} aria-hidden="true" /> What you said
        </button>
      </div>
      {open && (
        <ul className="quotes">
          {t.quotes.map((q: any, i: number) => (
            <li key={i}>
              “{q.text}” <span className="muted">· {q.title || "Untitled session"}</span>
            </li>
          ))}
        </ul>
      )}
      {applied ? (
        <p className="notice ok">
          <Check size={14} /> Added to {applied.path}: <code>{applied.line}</code>
          <button type="button" className="ghost small" disabled={busy} onClick={() => go("/rules/undo", { id: t.id })}>
            <Undo2 size={14} /> Undo
          </button>
        </p>
      ) : (
        <div className="rule-edit">
          <label className="sr-only" htmlFor={"rule-" + t.id}>
            Rule text
          </label>
          <input id={"rule-" + t.id} value={text} maxLength={300} onChange={(e) => setText(e.target.value)} />
          <label className="sr-only" htmlFor={"target-" + t.id}>
            Where to add it
          </label>
          <select id={"target-" + t.id} value={target} onChange={(e) => setTarget(e.target.value)}>
            {t.targets.map((x: any) => (
              <option key={x.id} value={x.id}>
                {x.label} ({x.path})
              </option>
            ))}
          </select>
          <button type="button" className="small" disabled={busy || text.trim().length < 4} onClick={() => go("/rules/apply", { id: t.id, target, text, days })}>
            {busy ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Add rule
          </button>
        </div>
      )}
      {error && <p className="notice">{error}</p>}
    </li>
  );
}

function Corrections({ c, days, enable, setThemes }: { c: any; days: number; enable: () => void; setThemes: (fn: (t: any[]) => any[]) => void }) {
  return (
    <section className="card">
      <h2 className="card-title">
        <MessageSquareQuote size={16} /> Learned rules
      </h2>
      {!c?.enabled ? (
        <>
          <p>
            When you correct an agent the same way in several sessions ("no, use pnpm", "don't touch the lockfile"), that belongs in your rules file, so you never have to say it again.
            {c?.found ? (
              <b>
                {" "}
                You repeated {c.found} kind{c.found === 1 ? "" : "s"} of correction across sessions.
              </b>
            ) : null}
          </p>
          <p className="muted small-print">
            <ShieldCheck size={13} /> This reads your own messages in the agent logs on this machine. Nothing is sent anywhere, and nothing is written until you press Add rule.
          </p>
          <div className="tip-actions">
            <button type="button" className="small" onClick={enable}>
              Learn from my corrections
            </button>
          </div>
        </>
      ) : !c.themes.length ? (
        <p className="empty-line">No correction repeated across sessions in this window. Nice.</p>
      ) : (
        <>
          <p className="muted small-print">Edit the draft so it reads the way you want, pick where it goes, then add it. Each rule is one line in a marked block, and Undo removes exactly that line.</p>
          <ul className="rule-list">
            {c.themes.map((t: any) => (
              <Rule
                key={t.id}
                t={t}
                days={days}
                onApplied={(applied) => setThemes((list) => list.map((x) => ({ ...x, applied: applied[x.id] || null })))}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Onboarding() {
  return (
    <div className="placeholder onboarding">
      <Inbox size={28} />
      <h1>No agent sessions found yet</h1>
      <p>Mission Control reads the history your coding agents already keep on this machine:</p>
      <ul>
        <li>
          Claude Code: <code>~/.claude/projects</code>
        </li>
        <li>
          Codex CLI: <code>~/.codex/sessions</code>
        </li>
        <li>
          Gemini CLI: <code>~/.gemini/tmp</code>
        </li>
        <li>OpenCode and T3 Code: their local databases</li>
      </ul>
      <p className="muted">Work with any of them for a while, then come back. This page fills in on its own.</p>
    </div>
  );
}

export function ReportPage({ openSession, goto, openSettings }: { openSession: (k: string) => void; goto: (v: string) => void; openSettings: () => void }) {
  const [days, setDays] = useState(() => Number(localStorage.getItem("mission.reportDays")) || 30);
  const { data, setData, reload } = useReport(days);
  const pickDays = (d: number) => {
    setDays(d);
    try {
      localStorage.setItem("mission.reportDays", String(d));
    } catch {}
  };
  const s = data?.summary;
  // Read as the Report mounts (cached figures only, never a scan), not after /report.
  // A rule undone from the drawer while this page is open.
  useChanged((d) => d.kind === "rule" && d.from !== "report" && reload());
  const enableCorrections = () => post("/settings", { readMessages: true }).then(reload, () => {});
  return (
    <div className="models-page report-page">
      <PageHeader
        title="Report"
        actions={
          <span className="seg" role="group" aria-label="Time window">
            {[7, 30, 90].map((d) => (
              <button key={d} type="button" aria-pressed={days === d} onClick={() => pickDays(d)}>
                {d} days
              </button>
            ))}
          </span>
        }
        subtitle="What your coding agents got done, where they went in circles, and what to change."
      />
      {!data ? (
        <p className="empty-line">
          <Loader2 size={16} className="spin" /> Reading your session logs… the first pass can take a minute.
        </p>
      ) : data.error ? (
        <p className="notice">{data.error}</p>
      ) : !s.sessions && data.scan?.complete ? (
        <Onboarding />
      ) : (
        <>
          {data.scan && !data.scan.complete && (
            <p className="muted small-print">
              Still reading logs ({data.scan.sessionsFound - data.scan.pending} of {data.scan.sessionsFound} sessions), so numbers will grow.
            </p>
          )}
          <ReportTop summary={s} data={data} setData={setData} days={days} openSession={openSession} goto={goto} />
          <AiAnalysis days={days} />
          <div className="report-pair report-outcomes-grid">
            <section className="card outcome-panel">
              <h2 className="card-title">
                <LayoutDashboard size={16} /> Outcomes <small>{s.sessions} sessions</small>
              </h2>
              <OutcomeBar counts={s.counts} />
              <p className="muted small-print">
                {s.counts["no-code"]} sessions made no code changes (questions, research, reviews) and are left out of the rates.
                {s.interrupts ? ` You stopped an agent mid-task ${s.interrupts} times.` : ""}
              </p>
            </section>
            <Breakdown summary={s} />
          </div>
          {/* Pairs: side by side when there is room; a card on its own takes the row. */}
          <div className="report-pair">
            <Sideways items={data.sideways} total={s.sideways} openSession={openSession} />
          </div>
          <div className="report-pair">
            <Corrections
              c={data.corrections}
              days={days}
              enable={enableCorrections}
              setThemes={(fn) => setData((x: any) => ({ ...x, corrections: { ...x.corrections, themes: fn(x.corrections.themes) } }))}
            />
            {data.tips?.length > 0 && (
              <section className="card">
                <h2 className="card-title">
                  <Lightbulb size={16} /> Skill tips
                  <button type="button" className="link" onClick={() => goto("skills")}>
                    All tips <ArrowRight size={13} />
                  </button>
                </h2>
                <ul className="report-tips">
                  {data.tips.slice(0, 3).map((t: any) => (
                    <li key={t.id}>
                      <b>{t.title}</b>
                      {t.sessions ? <span className="muted"> · {t.sessions} sessions</span> : null}
                      <p className="muted">{t.detail}</p>
                      {t.instruction && (
                        <div className="tip-actions">
                          <ApplyInstruction text={t.instruction} />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
          <div className="muted small-print report-foot">
            <span>
              Want a ping when an agent is waiting on you?{" "}
              <button type="button" className="link" onClick={openSettings}>
                Set up notifications
              </button>
            </span>
            <span>
              Same report in a terminal: <code>npx agent-team-mission-control report</code>
            </span>
          </div>
        </>
      )}
    </div>
  );
}
