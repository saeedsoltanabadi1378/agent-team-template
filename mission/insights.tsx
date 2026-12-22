import React, { useEffect, useMemo, useState } from "react";
import {
  Lightbulb,
  Gauge,
  Repeat,
  MessagesSquare,
  Bot,
  Sparkles,
  TriangleAlert,
  CircleCheck,
  Info,
  OctagonAlert,
  ArrowRight,
  Clock,
  TrendingUp,
  Coins,
} from "lucide-react";
import { money, compact } from "./usage.mjs";
import { sessionInsights, minutes } from "./insights.mjs";
import { sampleWorkflow } from "./execution.mjs";

const pct = (x: number | null | undefined) => (x == null ? "—" : Math.round(x * 100) + "%");
const tone = (x: number | null | undefined) => (x == null ? "" : x >= 0.9 ? "good" : x >= 0.7 ? "meh" : "bad");
const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const day = (t: number) => new Date(t).toLocaleDateString([], { month: "short", day: "numeric" });
const SEVERITY: Record<string, [string, any]> = {
  risk: ["Needs attention", OctagonAlert],
  warn: ["Investigate", TriangleAlert],
  info: ["Worth a look", Info],
  good: ["Healthy", CircleCheck],
};
const CATEGORY: Record<string, string> = {
  bottleneck: "Bottleneck",
  rework: "Rework",
  communication: "Communication",
  performance: "Performance",
  skills: "Skills",
  summary: "Summary",
  cost: "Cost",
};

function Findings({ findings, inspect }: { findings: any[]; inspect?: (id: string) => void }) {
  const [filter, setFilter] = useState("");
  const cats = [...new Set(findings.map((f) => f.category))];
  const shown = findings.filter((f) => !filter || f.category === filter);
  return (
    <section className="card insights-findings">
      <h2 className="card-title">
        <Lightbulb size={16} /> Findings <small>{findings.length}</small>
        {cats.length > 1 && (
          <span className="chips filters-inline" role="group" aria-label="Filter findings">
            {[["", "All"], ...cats.map((c) => [c, CATEGORY[c] || c])].map(([id, label]) => (
              <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
                {label}
              </button>
            ))}
          </span>
        )}
      </h2>
      {!shown.length ? (
        <p className="empty-line">
          <CircleCheck size={16} /> Nothing to report.
        </p>
      ) : (
        <ul className="finding-list">
          {shown.map((f) => {
            const [label, Icon] = SEVERITY[f.severity] || SEVERITY.info;
            return (
              <li key={f.id} className={"finding " + f.severity}>
                <Icon size={16} aria-hidden="true" />
                <div>
                  <p className="finding-head">
                    <span className="sr-only">{label}: </span>
                    <b>{f.title}</b>
                    <span className="finding-cat">{CATEGORY[f.category] || f.category}</span>
                  </p>
                  <p className="finding-detail">{f.detail}</p>
                  {f.evidence?.length > 0 && (
                    <p className="finding-evidence">
                      <span className="muted">Evidence</span>
                      {f.evidence.map((e: any, i: number) =>
                        inspect ? (
                          <button
                            key={e.id + i}
                            className="small ghost"
                            onClick={() => inspect(e.id)}
                            title="Open in the workflow"
                          >
                            {time(e.t)} · {e.label} <ArrowRight size={12} />
                          </button>
                        ) : (
                          <span key={e.id + i} className="badge">
                            {time(e.t)} · {e.label}
                          </span>
                        ),
                      )}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Stat({ icon: Icon, label, value, hint, danger }: any) {
  return (
    <div className={"stat-cell" + (danger ? " danger" : "")}>
      <div className="stat-top">
        <span className="stat-label">
          <Icon size={13} /> {label}
        </span>
        {hint && <small>{hint}</small>}
      </div>
      <div className="stat-val">
        <b>{value}</b>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- session tab ----
export function SessionInsights({
  workflow,
  usage,
  demo,
  inspect,
}: {
  workflow: any;
  usage?: any;
  demo: boolean;
  inspect: (id: string) => void;
}) {
  const data = useMemo(() => (demo ? sampleWorkflow() : workflow), [demo, workflow]);
  const ins = useMemo(() => sessionInsights(data, demo ? null : usage), [data, usage, demo]);
  if (!data)
    return (
      <p className="empty-line">
        <Clock size={16} /> Loading the session workflow…
      </p>
    );
  if (!ins.metrics)
    return (
      <div className="insights">
        <p className="empty-line">
          <Lightbulb size={16} /> No workflow actions recorded yet, so there is nothing to analyse.
        </p>
        {usage && <UsageCard usage={usage} />}
      </div>
    );
  const m = ins.metrics;
  const c = ins.communication!;
  const r = ins.rework!;
  const share = (x: number) => (m.elapsed ? Math.max(0, Math.min(100, (x / m.elapsed) * 100)) : 0);
  const attention = ins.findings.filter((f: any) => f.severity === "risk" || f.severity === "warn").length;
  return (
    <div className="insights">
      {demo && <p className="ex-note">Sample session. Open a real session to analyse its workflow.</p>}
      <div className="stat-bar">
        <Stat icon={Clock} label="Elapsed" value={minutes(m.elapsed)} hint={m.steps + " steps"} />
        <Stat icon={Bot} label="Agents" value={m.agents} hint={m.dispatches + " assignments"} />
        <Stat
          icon={Gauge}
          label="Parallel work"
          value={pct(m.busy ? m.parallel / m.busy : null)}
          hint={"peak " + m.peak + " at once"}
        />
        <Stat
          icon={Repeat}
          label="Rework loops"
          value={r.loopCount}
          hint={r.failedChecks + " failed checks"}
          danger={r.loopCount > 0}
        />
        {usage?.total && (
          <Stat
            icon={Coins}
            label="API cost"
            value={money(usage.total.cost)}
            hint={compact(usage.total.tokens) + " tokens"}
          />
        )}
        <Stat icon={TriangleAlert} label="Needs a look" value={attention} danger={attention > 0} />
      </div>
      <Findings findings={ins.findings} inspect={inspect} />
      {demo ? (
        <p className="ex-note">Token usage and cost appear for real sessions.</p>
      ) : usage ? (
        <UsageCard usage={usage} />
      ) : (
        <p className="ex-note">No token usage recorded for this session.</p>
      )}
      <div className="insights-grid">
        <section className="card">
          <h2 className="card-title">
            <Gauge size={16} /> Where the time went
          </h2>
          {m.timed ? (
            <>
              <div
                className="time-split"
                role="img"
                aria-label={`Parallel ${minutes(m.parallel)}, one agent ${minutes(m.serial)}, coordinator only ${minutes(m.coordinatorOnly)}`}
              >
                <i className="par" style={{ width: share(m.parallel) + "%" }} />
                <i className="ser" style={{ width: share(m.serial) + "%" }} />
                <i className="solo" style={{ width: share(m.coordinatorOnly) + "%" }} />
              </div>
              <ul className="time-legend">
                <li>
                  <i className="par" /> Agents in parallel <b>{minutes(m.parallel)}</b>
                </li>
                <li>
                  <i className="ser" /> Waiting on one agent <b>{minutes(m.serial)}</b>
                </li>
                <li>
                  <i className="solo" /> Coordinator alone <b>{minutes(m.coordinatorOnly)}</b>
                </li>
              </ul>
            </>
          ) : (
            <p className="empty-line">No assignment has a recorded start and result time.</p>
          )}
          {ins.agents.some((a: any) => a.busyMs > 0) && (
            <ul className="busy-bars" aria-label="Time each agent was busy">
              {ins.agents
                .filter((a: any) => a.busyMs > 0)
                .slice(0, 8)
                .map((a: any) => (
                  <li key={a.key}>
                    <span title={a.name + (a.model ? " · " + a.model : "")}>{a.name}</span>
                    <span className="busy-track">
                      <i style={{ width: share(a.busyMs) + "%" }} className={a.failed ? "bad" : ""} />
                    </span>
                    <b>{minutes(a.busyMs)}</b>
                  </li>
                ))}
            </ul>
          )}
        </section>
        <section className="card">
          <h2 className="card-title">
            <Repeat size={16} /> Rework
            {r.lastCheck && (
              <span className={"badge " + (r.lastCheck.ok ? "running" : "failed")} style={{ marginLeft: "auto" }}>
                Last check {r.lastCheck.ok ? "passed" : "failed"}
              </span>
            )}
          </h2>
          {r.sequence.length ? (
            <ol className="pass-seq" aria-label="Stages in the order they happened">
              {r.sequence.map((p: any, i: number) => (
                <li
                  key={i}
                  className={p.ok === false ? "bad" : p.ok === true ? "good" : ""}
                  title={`${p.label}: ${p.n} step${p.n === 1 ? "" : "s"}`}
                >
                  {p.label}
                  {p.n > 1 && <small>×{p.n}</small>}
                  {p.ok === false && <span className="sr-only"> (failed)</span>}
                </li>
              ))}
            </ol>
          ) : (
            <p className="empty-line">No stages recorded.</p>
          )}
          <p className="ex-note">
            {r.loopCount
              ? `Returned to an earlier stage ${r.loopCount} time${r.loopCount === 1 ? "" : "s"}: ${r.loops.map((l: any) => l.label + (l.n > 1 ? " ×" + l.n : "")).join(", ")}.`
              : "The session never went back to an earlier stage."}{" "}
            {r.implementPasses > 1 && `Implementation ran in ${r.implementPasses} separate passes.`}
          </p>
        </section>
        <section className="card">
          <h2 className="card-title">
            <MessagesSquare size={16} /> Communication
          </h2>
          <dl className="kv">
            <dt>Exchanges</dt>
            <dd>{c.exchanges}</dd>
            <dt>Through the coordinator</dt>
            <dd>
              {c.viaCoordinator} <span className="muted">({pct(c.hubShare)})</span>
            </dd>
            <dt>Directly between subagents</dt>
            <dd>{c.peer}</dd>
            <dt>Follow-ups</dt>
            <dd>{c.followups}</dd>
            <dt>Results not acknowledged</dt>
            <dd className={c.unacknowledged ? "warn" : ""}>{c.unacknowledged}</dd>
            <dt>No recorded result</dt>
            <dd>{c.missing}</dd>
            <dt>Context handoffs</dt>
            <dd>{c.handoffs}</dd>
          </dl>
          {Object.keys(c.kinds).length > 0 && (
            <p className="kind-chips">
              {Object.entries(c.kinds).map(([k, n]: any) => (
                <span key={k} className="badge">
                  {k} {n}
                </span>
              ))}
            </p>
          )}
        </section>
      </div>
      <section className="card">
        <h2 className="card-title">
          <Bot size={16} /> Agent performance <small>this session</small>
        </h2>
        {ins.agents.length ? (
          <div className="table-scroll">
            <table className="score">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Kind</th>
                  <th>Assignments</th>
                  <th>Follow-ups</th>
                  <th>Success</th>
                  <th>Median time</th>
                  <th>Longest</th>
                  <th>Busy</th>
                </tr>
              </thead>
              <tbody>
                {ins.agents.map((a: any) => (
                  <tr key={a.key}>
                    <td>
                      {a.name}
                      {a.model && <small className="muted"> · {a.model}</small>}
                    </td>
                    <td>{a.kind === "advisor" ? "Advisor" : a.kind === "subagent" ? "Subagent" : a.kind}</td>
                    <td>{a.dispatches}</td>
                    <td>{a.followups || "—"}</td>
                    <td className={tone(a.successRate)}>
                      {pct(a.successRate)}
                      {a.failed > 0 && <small> · {a.failed} failed</small>}
                    </td>
                    <td>{minutes(a.medianMs)}</td>
                    <td>{minutes(a.longestMs)}</td>
                    <td>{a.busyMs ? minutes(a.busyMs) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty-line">The coordinator worked alone in this session.</p>
        )}
        <p className="ex-note">
          Success counts only recorded results. A dispatch that was accepted but never reported back is not counted.
        </p>
      </section>
    </div>
  );
}

// ------------------------------------------------------------ token usage ----
const COST_NOTE =
  "Estimated at public API list prices. Subscription plans aren't billed per token, so this is what the same usage would cost on the API.";

function UsageTable({ rows, label, share }: { rows: any[]; label: string; share?: number }) {
  return (
    <div className="table-scroll">
      <table className="score">
        <thead>
          <tr>
            <th>{label}</th>
            <th>Input</th>
            <th>Cache write</th>
            <th>Cache read</th>
            <th>Output</th>
            <th>Cached</th>
            <th>Cost</th>
            {share != null && <th>Share</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((g) => (
            <tr key={g.key}>
              <td>
                {g.key === "unknown" ? "model not recorded" : g.key}
                {label !== "Model" && g.models?.length > 0 && <small className="muted"> · {g.models.join(", ")}</small>}
              </td>
              <td>{compact(g.input)}</td>
              <td>{compact(g.cacheWrite + g.cacheWrite1h)}</td>
              <td>{compact(g.cacheRead)}</td>
              <td>{compact(g.output)}</td>
              <td>{g.cacheShare == null ? "—" : Math.round(g.cacheShare * 100) + "%"}</td>
              <td>
                {g.unpriced && !g.cost ? <span className="muted">no price</span> : money(g.cost)}
                {g.unpriced > 0 && g.cost > 0 && <small className="muted"> + unpriced</small>}
              </td>
              {share != null && <td>{share ? Math.round((g.cost / share) * 100) + "%" : "—"}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function UsageCard({ usage }: { usage: any }) {
  const t = usage.total;
  return (
    <section className="card">
      <h2 className="card-title">
        <Coins size={16} /> Tokens &amp; cost <small>{usage.label}</small>
      </h2>
      <div className="usage-totals">
        <span>
          <b>{money(t.cost)}</b> API-equivalent
        </span>
        <span>
          <b>{compact(t.tokens)}</b> tokens
        </span>
        <span>
          <b>{t.cacheShare == null ? "—" : Math.round(t.cacheShare * 100) + "%"}</b> of prompt tokens from cache
        </span>
        <span>
          <b>{compact(t.output)}</b> output
        </span>
      </div>
      {usage.agents?.length > 1 && <UsageTable rows={usage.agents} label="Agent" share={t.cost} />}
      <UsageTable rows={usage.models} label="Model" share={t.cost} />
      <p className="ex-note">
        {COST_NOTE}
        {usage.source === "t3" &&
          " T3 records cache writes without their duration, so they're priced at the 5-minute rate."}
        {usage.partial > 0 && ` ${usage.partial} turn${usage.partial === 1 ? " was" : "s were"} only partly recorded.`}
      </p>
    </section>
  );
}

function TeamUsage({ usage }: { usage: any }) {
  if (!usage) return null;
  const t = usage.total;
  const peak = Math.max(0.01, ...usage.weeks.map((w: any) => w.cost));
  return (
    <section className="card">
      <h2 className="card-title">
        <Coins size={16} /> Tokens &amp; cost <small>all sessions · {usage.days} days</small>
        {usage.scanning && (
          <span className="badge waiting" style={{ marginLeft: "auto" }}>
            Reading logs{usage.progress ? ` ${usage.progress.done}/${usage.progress.total}` : "…"}
          </span>
        )}
      </h2>
      <div className="usage-totals">
        <span>
          <b>{money(t.cost)}</b> API-equivalent
        </span>
        <span>
          <b>{compact(t.tokens)}</b> tokens
        </span>
        <span>
          <b>{t.cacheShare == null ? "—" : Math.round(t.cacheShare * 100) + "%"}</b> of prompt tokens from cache
        </span>
        {usage.hosts.map((h: any) => (
          <span key={h.key}>
            <b>{money(h.cost)}</b> {h.key === "claude" ? "Claude Code" : h.key === "codex" ? "Codex" : h.key}
          </span>
        ))}
        {usage.sides.map((h: any) => (
          <span key={h.key}>
            <b>{money(h.cost)}</b> {h.key === "subagent" ? "subagents" : "main sessions"}
          </span>
        ))}
      </div>
      <ol className="week-bars" aria-label="API-equivalent cost per week">
        {usage.weeks.map((w: any) => (
          <li key={w.from} title={`${day(w.from)}: ${money(w.cost)}, ${compact(w.tokens)} tokens`}>
            <span className="week-col">
              <i className="cost" style={{ height: (w.cost / peak) * 100 + "%" }} />
            </span>
            <small>{day(w.from)}</small>
            <small className="muted">{money(w.cost)}</small>
          </li>
        ))}
      </ol>
      <UsageTable rows={usage.groups} label="Model" share={t.cost} />
      <p className="ex-note">
        From Claude Code and Codex session logs on this machine, which include sessions run through T3 and advisor calls
        made with those tools. {COST_NOTE} {usage.priceSource}
        {usage.customPrices ? `, plus ${usage.customPrices} from your prices.json` : ""}.
      </p>
    </section>
  );
}

// ---------------------------------------------------------- team-wide view ----
const VERDICT: Record<string, [string, string]> = {
  improved: ["Improved", "running"],
  worse: ["Got worse", "failed"],
  similar: ["No clear change", ""],
  insufficient: ["Not enough data", ""],
  unchanged: ["No recorded change", ""],
};

export function TeamInsights() {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch("/insights")
        .then((r) => r.json())
        .then((d) => live && setData(d))
        .catch(() => live && setData({ error: "Insights unavailable. Is the local server running?" }));
    load();
    const id = setInterval(load, data?.usage?.scanning ? 4000 : 30000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [!!data?.usage?.scanning]);
  if (!data)
    return (
      <div className="skeleton" aria-busy="true" aria-label="Loading insights">
        <div className="s-strip" />
        <div className="s-card" />
      </div>
    );
  if (data.error)
    return (
      <p className="empty-line">
        <TriangleAlert size={16} /> {data.error}
      </p>
    );
  const t = data.totals;
  const peak = Math.max(1, ...data.weeks.map((w: any) => w.n));
  return (
    <div className="insights">
      <div className="session-header">
        <div className="title-row">
          <h1>
            <Lightbulb size={20} /> Team insights
          </h1>
        </div>
        <p className="muted">
          Advisor requests across all sessions in the last {data.days} days, from the dispatch log. A request includes
          every fallback attempt until one succeeded.
        </p>
      </div>
      {data.status && (
        <p className="empty-line">
          <Info size={16} /> {data.status}
        </p>
      )}
      <div className="stat-bar">
        <Stat icon={MessagesSquare} label="Requests" value={t.n} hint={data.calls + " calls"} />
        <Stat icon={CircleCheck} label="First-try success" value={pct(t.firstTry)} />
        <Stat icon={CircleCheck} label="Eventual success" value={pct(t.eventual)} />
        <Stat icon={Repeat} label="Attempts per request" value={t.attempts == null ? "—" : t.attempts.toFixed(2)} />
        <Stat icon={Clock} label="Median time" value={minutes(t.medianMs)} />
      </div>
      <Findings findings={data.findings} />
      <TeamUsage usage={data.usage} />
      <section className="card">
        <h2 className="card-title">
          <TrendingUp size={16} /> Weekly trend
        </h2>
        <ol className="week-bars" aria-label="Requests and first-try success per week">
          {data.weeks.map((w: any) => (
            <li key={w.from} title={`${day(w.from)}: ${w.n} requests, ${pct(w.firstTry)} first-try success`}>
              <span className="week-col">
                <i className={tone(w.firstTry)} style={{ height: (w.n / peak) * 100 + "%" }} />
              </span>
              <small>{day(w.from)}</small>
              <small className="muted">{w.n ? pct(w.firstTry) : "—"}</small>
            </li>
          ))}
        </ol>
      </section>
      <section className="card">
        <h2 className="card-title">
          <Bot size={16} /> Models
        </h2>
        <div className="table-scroll">
          <table className="score">
            <thead>
              <tr>
                <th>Model</th>
                <th>Calls</th>
                <th>Success</th>
                <th>Quota</th>
                <th>Auth</th>
                <th>Errors</th>
                <th>Needed fallback</th>
                <th>Median time</th>
                <th>Roles</th>
              </tr>
            </thead>
            <tbody>
              {data.models.map((m: any) => (
                <tr key={m.provider + m.model}>
                  <td>
                    {m.model || "model not recorded"} <small className="muted">· {m.provider}</small>
                  </td>
                  <td>{m.n}</td>
                  <td className={tone(m.rate)}>{pct(m.rate)}</td>
                  <td>{m.quota || "—"}</td>
                  <td>{m.auth || "—"}</td>
                  <td>{m.error || "—"}</td>
                  <td>{m.fallbacks || "—"}</td>
                  <td>{minutes(m.medianMs)}</td>
                  <td className="muted">{m.roles.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="ex-note">
          The dispatch log doesn't record tokens per advisor call; see Tokens &amp; cost above for usage by model.
        </p>
      </section>
      <section className="card">
        <h2 className="card-title">
          <Repeat size={16} /> Roles and rework
        </h2>
        <div className="table-scroll">
          <table className="score">
            <thead>
              <tr>
                <th>Role</th>
                <th>Requests</th>
                <th>First try</th>
                <th>Eventually</th>
                <th>Attempts</th>
                <th>Sessions</th>
                <th>Ran more than once</th>
                <th>Median time</th>
              </tr>
            </thead>
            <tbody>
              {data.roles.map((r: any) => (
                <tr key={r.role}>
                  <td>{r.role}</td>
                  <td>{r.n}</td>
                  <td className={tone(r.firstTry)}>{pct(r.firstTry)}</td>
                  <td className={tone(r.eventual)}>{pct(r.eventual)}</td>
                  <td>{r.attempts?.toFixed(2) ?? "—"}</td>
                  <td>{r.sessions}</td>
                  <td>{r.repeated ? `${r.repeated} (${pct(r.repeated / r.sessions)})` : "—"}</td>
                  <td>{minutes(r.medianMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="card">
        <h2 className="card-title">
          <Sparkles size={16} /> Skill effectiveness
        </h2>
        <p className="muted">
          Each role's skill is compared before and after its latest change in this repository's git history, using
          first-try success. Fewer than 5 requests on either side isn't enough to judge.
        </p>
        <div className="table-scroll">
          <table className="score">
            <thead>
              <tr>
                <th>Skill</th>
                <th>Last changed</th>
                <th>Before</th>
                <th>After</th>
                <th>Verdict</th>
              </tr>
            </thead>
            <tbody>
              {data.skills.map((s: any) => {
                const [label, cls] = VERDICT[s.verdict] || [s.verdict, ""];
                return (
                  <tr key={s.skill}>
                    <td>
                      {s.skill} <small className="muted">· {s.role}</small>
                    </td>
                    <td>{s.latest ? day(s.latest) : "—"}</td>
                    <td>{s.before ? `${pct(s.before.firstTry)} of ${s.before.n}` : "—"}</td>
                    <td>{s.after ? `${pct(s.after.firstTry)} of ${s.after.n}` : "—"}</td>
                    <td>
                      <span className={"badge " + cls}>{label}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="ex-note">
          Native subagents aren't in the dispatch log, so this view covers advisor calls. Each session's Insights tab
          covers its subagents.
        </p>
      </section>
    </div>
  );
}
