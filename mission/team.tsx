import React, { useEffect, useMemo, useState } from "react";
import { ChevronDown, Trophy, Route, RefreshCw } from "lucide-react";
import { aggregate, totals, stepStats, providerNames, outcomes, logModel } from "./team-stats.mjs";

const DAY = 86400000;
const windows: [string, number][] = [
  ["24h", DAY],
  ["7d", 7 * DAY],
  ["30d", 30 * DAY],
  ["All", Infinity],
];
const groupings: [string, string][] = [
  ["model", "Provider · model"],
  ["role", "Role"],
  ["role-model", "Role × model"],
];
const pct = (x: number | null) => (x == null ? "—" : Math.round(x * 100) + "%");
const secs = (ms: number | null) =>
  ms == null ? "—" : ms < 60000 ? (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + "s" : Math.round(ms / 60000) + "m";
const ago = (t: number, now: number) => {
  const m = Math.round((now - t) / 60000);
  return m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago";
};
const who = (p: string | null, m: string | null) =>
  p ? (providerNames[p as keyof typeof providerNames] || p) + (m ? " · " + m : " · (default model)") : "";

function Bar({ g }: { g: any }) {
  return (
    <span className="outcome-bar" title={outcomes.map((o) => `${o} ${g[o]}`).join(" · ")}>
      {outcomes.map((o) => (g[o] ? <i key={o} className={o} style={{ flexGrow: g[o] }} /> : null))}
    </span>
  );
}

function Scoreboard({ rows, status, now }: { rows: any[]; status: string | null; now: number }) {
  const [win, setWin] = useState("7d");
  const [by, setBy] = useState("model");
  const span = windows.find((w) => w[0] === win)![1];
  const since = span === Infinity ? 0 : now - span;
  const groups = useMemo(() => aggregate(rows, { since, by }), [rows, since, by]);
  const t = useMemo(() => totals(rows, since), [rows, since]);
  return (
    <div className="team-body">
      <div className="team-controls">
        <span role="group" aria-label="Time window">
          {windows.map(([id]) => (
            <button key={id} aria-pressed={win === id} onClick={() => setWin(id)}>
              {id}
            </button>
          ))}
        </span>
        <span role="group" aria-label="Group by">
          {groupings.map(([id, label]) => (
            <button key={id} aria-pressed={by === id} onClick={() => setBy(id)}>
              {label}
            </button>
          ))}
        </span>
      </div>
      <div className="team-totals">
        <b>{t.n}</b> attempts · <b className="success">{pct(t.n ? t.success / t.n : null)}</b> success ·{" "}
        <b className="quota">{t.quota}</b> quota · <b className="auth">{t.auth}</b> sign-in ·{" "}
        <b className="error">{t.error}</b> error
      </div>
      {groups.length === 0 ? (
        <p className="empty">
          {status || "No advisor attempts in this window."} Each advisor.py call adds one line per attempt to the
          dispatch log (metadata only).
        </p>
      ) : (
        <div className="md-table">
          <table className="score">
            <thead>
              <tr>
                {by !== "model" && <th>Role</th>}
                {by !== "role" && <th>Provider · model</th>}
                <th>Attempts</th>
                <th>Success</th>
                <th>Outcomes</th>
                <th>Median time</th>
                <th>Last used</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.key}>
                  {by !== "model" && <td>{g.role}</td>}
                  {by !== "role" && <td>{who(g.provider, g.model)}</td>}
                  <td>{g.n}</td>
                  <td className={g.rate >= 0.8 ? "good" : g.rate >= 0.5 ? "meh" : "bad"}>{pct(g.rate)}</td>
                  <td>
                    <Bar g={g} />
                  </td>
                  <td title="successful attempts only">{secs(g.medianMs)}</td>
                  <td>{ago(g.last, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <footer>
        Attempts, not tasks: one call that falls back counts once per provider tried. Success means a non-empty
        reply, not that the advice was right. Times are wall-clock per attempt.
      </footer>
    </div>
  );
}

function Step({ i, p, m, role, rows, since }: any) {
  const s = stepStats(rows, role, p, m, since);
  return (
    <span className={"step " + p}>
      <small>{i}</small>
      {providerNames[p as keyof typeof providerNames] || p}
      <code>{logModel(p, m) || "default model"}</code>
      <em title="last 30 days, this role">{s.n ? `${pct(s.rate)} of ${s.n}` : "no data"}</em>
    </span>
  );
}

function Routing({ data, rows, now, initial }: { data: any; rows: any[]; now: number; initial: string }) {
  const coords: string[] = data.coordinators || [];
  const [coord, setCoord] = useState(coords.includes(initial) ? initial : coords[0] || "claude");
  const since = now - 30 * DAY;
  if (data.error) return <p className="empty">Routing unavailable: {data.error}</p>;
  return (
    <div className="team-body">
      <div className="team-controls">
        <span role="group" aria-label="Coordinator">
          <small>Coordinator</small>
          {coords.map((c) => (
            <button key={c} aria-pressed={coord === c} onClick={() => setCoord(c)}>
              {providerNames[c as keyof typeof providerNames] || c}
            </button>
          ))}
        </span>
      </div>
      <p className="team-source">
        Models from <b>{data.models_file || "built-in defaults"}</b> · Codex model{" "}
        <code>{data.codex_model || "(CLI default)"}</code> · engine {data.advisor}
      </p>
      {(data.warnings || []).map((w: string) => (
        <p key={w} className="team-warning">
          {w}
        </p>
      ))}
      <div className="routes">
        {Object.entries(data.roles || {}).map(([role, r]: [string, any]) => {
          const plan = r.plans?.[coord] || { normal: [] };
          const skipped = (r.chain || []).filter(([p]: [string]) => p === coord);
          return (
            <article key={role}>
              <header>
                <b>{role}</b>
                <small>{r.skill}</small>
                {r.light === "always" && <em>OpenCode first</em>}
              </header>
              <div className="chain">
                {plan.normal.length ? (
                  plan.normal.map(([p, m]: [string, string], i: number) => (
                    <Step key={i} i={i + 1} p={p} m={m} role={role} rows={rows} since={since} />
                  ))
                ) : (
                  <span className="none">No external advisor: the coordinator uses its native workers</span>
                )}
              </div>
              {plan.small && (
                <div className="chain small-chain">
                  <small>with --small</small>
                  {plan.small.map(([p, m]: [string, string], i: number) => (
                    <Step key={i} i={i + 1} p={p} m={m} role={role} rows={rows} since={since} />
                  ))}
                </div>
              )}
              {skipped.length > 0 && (
                <p className="skipped">
                  Skipped as the coordinator:{" "}
                  {skipped
                    .map(([p, m]: [string, string]) => who(p, m || (p === "codex" ? data.codex_model : null)))
                    .join(", ")}
                </p>
              )}
            </article>
          );
        })}
      </div>
      <footer>
        Order is what advisor.py --dry-run would try; the first provider that answers wins. Percentages are this
        role's success rate on that exact provider and model over the last 30 days.
      </footer>
    </div>
  );
}

export function TeamPanel({ demo, coordinator, defaultOpen = false }: { demo: boolean; coordinator: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [tab, setTab] = useState("score");
  const [data, setData] = useState<any>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now());
  const load = () =>
    fetch("/team")
      .then((r) => r.json())
      .then((d) => {
        setData(d);
        setFailed(false);
        setNow(Date.now());
      })
      .catch(() => setFailed(true));
  useEffect(() => {
    if (!open || demo) return;
    load();
    const id = setInterval(load, 15000);
    return () => clearInterval(id);
  }, [open, demo]);
  if (demo) return null;
  const rows = data?.scoreboard?.rows || [];
  return (
    <details className="team-panel" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        <ChevronDown /> Advisors &amp; routing
        <small className="plan-source">all sessions · from the dispatch log and advisor.py</small>
      </summary>
      <div className="tabs">
        <button aria-pressed={tab === "score"} onClick={() => setTab("score")}>
          <Trophy />
          Scoreboard
        </button>
        <button aria-pressed={tab === "route"} onClick={() => setTab("route")}>
          <Route />
          Routing
        </button>
        <button onClick={load} aria-label="Refresh">
          <RefreshCw />
        </button>
      </div>
      {failed && <p className="empty">Could not load team data from the local server.</p>}
      {!data && !failed && <p className="empty">Loading…</p>}
      {data?.error && <p className="empty">{data.error}</p>}
      {data &&
        !data.error &&
        (tab === "score" ? (
          <Scoreboard rows={rows} status={data.scoreboard?.status || null} now={now} />
        ) : (
          <Routing data={data.routing || {}} rows={rows} now={now} initial={coordinator} />
        ))}
    </details>
  );
}
