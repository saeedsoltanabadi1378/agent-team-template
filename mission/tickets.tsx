import React, { useEffect, useMemo, useState } from "react";
import { Ticket, ChevronDown, GitPullRequest, GitBranch, FolderOpen, Clock, Bot, MessagesSquare, ExternalLink } from "lucide-react";
import { Markdown } from "./plan";
import { aggregate, providerNames, outcomes } from "./team-stats.mjs";

const KEY = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g;
const NOT = new Set("UTF,SHA,ISO,GPT,HTTP,TLS,SSL,RFC,AES,RSA,MD,ES,H,X,COVID,IPV,WCAG,PEP,ECMA,CP,WIN,MP,V,R".split(","));
export const keysIn = (s?: string | null) =>
  [...new Set((s || "").match(KEY) || [])].filter((k) => !NOT.has(k.split("-")[0]));
const when = (t: number) =>
  new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const ago = (t: number) => {
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago";
};

// Sidebar list of tickets found in titles, advisor calls, PRs and plan folders.
export function TicketList({ open, selected, term }: { open: (k: string) => void; selected: string; term: string }) {
  const [list, setList] = useState<any[] | null>(null);
  const [expanded, setExpanded] = useState(() => localStorage.getItem("mission.tickets") === "open");
  useEffect(() => {
    if (!expanded) return;
    let live = true;
    const load = () =>
      fetch("/tickets")
        .then((r) => r.json())
        .then((d) => live && setList(d.tickets || []))
        .catch(() => live && setList([]));
    load();
    const id = setInterval(load, 30000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [expanded]);
  const q = term.trim().toUpperCase();
  const shown = (list || []).filter((t) => !q || t.key.includes(q)).slice(0, 60);
  return (
    <details
      className="ticket-list"
      open={expanded}
      onToggle={(e) => {
        const v = (e.target as HTMLDetailsElement).open;
        setExpanded(v);
        try {
          localStorage.setItem("mission.tickets", v ? "open" : "closed");
        } catch {}
      }}
    >
      <summary>
        <Ticket size={15} /> Tickets {list && <small>{list.length}</small>}
      </summary>
      {!list && expanded && <p className="empty">Loading…</p>}
      {list && !shown.length && <p className="empty">No tickets found{q ? " for this search" : ""}.</p>}
      {shown.map((t) => (
        <button key={t.key} aria-current={selected === t.key ? "page" : undefined} onClick={() => open(t.key)}>
          <b>{t.key}</b>
          <small>
            {[
              t.sessions && `${t.sessions} session${t.sessions > 1 ? "s" : ""}`,
              t.prs && `${t.prs} PR${t.prs > 1 ? "s" : ""}`,
              t.advisor && `${t.advisor} advisor`,
              t.plan && "plan",
            ]
              .filter(Boolean)
              .join(" · ")}
            {t.last ? " · " + ago(t.last) : ""}
          </small>
        </button>
      ))}
    </details>
  );
}

export function TicketChips({ text, open }: { text?: string | null; open: (k: string) => void }) {
  const keys = keysIn(text);
  if (!keys.length) return null;
  return (
    <span className="ticket-chips">
      {keys.map((k) => (
        <button key={k} onClick={() => open(k)} title="Open the ticket view">
          <Ticket size={14} /> {k}
        </button>
      ))}
    </span>
  );
}

function PrRow({ pr }: { pr: any }) {
  return (
    <li className={"pr " + (pr.state || "unknown")}>
      <GitPullRequest size={15} />
      <div>
        <a href={pr.url} target="_blank" rel="noreferrer noopener">
          {pr.repository || "PR"}#{pr.number}
        </a>
        {pr.title && <span className="pr-title">{pr.title}</span>}
        <small>
          {[pr.state, pr.head && pr.base ? `${pr.head} → ${pr.base}` : pr.head, pr.via.join(", ")].filter(Boolean).join(" · ")}
        </small>
      </div>
    </li>
  );
}

export function TicketView({ id, openSession }: { id: string; openSession: (k: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [planTab, setPlanTab] = useState("progress");
  useEffect(() => {
    let live = true;
    setData(null);
    const load = () =>
      fetch("/ticket?key=" + encodeURIComponent(id))
        .then((r) => r.json())
        .then((d) => live && setData(d))
        .catch(() => live && setData({ error: "Could not load the ticket from the local server." }));
    load();
    const t = setInterval(load, 15000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [id]);
  const groups = useMemo(() => (data?.advisor ? aggregate(data.advisor, { by: "role-model" }) : []), [data]);
  if (!data) return <section className="ticket-view"><p className="empty">Loading {id}…</p></section>;
  if (data.error) return <section className="ticket-view"><p className="empty">{data.error}</p></section>;
  const plan = data.plans[0];
  const primary = data.prs.filter((p: any) => p.primary);
  const related = data.prs.filter((p: any) => !p.primary);
  const empty = !data.sessions.length && !data.prs.length && !data.advisor.length && !data.plans.length;
  return (
    <section className="ticket-view" aria-label={"Ticket " + id}>
      <header>
        <Ticket />
        <h1>{id}</h1>
        <small>
          {data.sessions.length} sessions · {primary.length} PRs · {data.advisor.length} advisor attempts ·{" "}
          {data.plans.length ? "plan folder found" : "no plan folder"}
        </small>
      </header>
      {empty && <p className="empty">Nothing recorded for {id} yet.</p>}
      {data.branches.length > 0 && (
        <p className="ticket-branches">
          <GitBranch size={14} /> {data.branches.map((b: string) => <code key={b}>{b}</code>)}
        </p>
      )}
      <div className="ticket-grid">
        <section className="ticket-card">
          <h2><MessagesSquare size={16} /> Sessions</h2>
          {data.sessions.length ? (
            <ul>
              {data.sessions.map((s: any) => (
                <li key={s.key}>
                  <div>
                    <b>{s.title || "Untitled " + s.source + " session"}</b>
                    <small>
                      {s.source}
                      {s.last ? " · last active " + ago(s.last) : ""}
                      {s.cwd ? " · " + s.cwd.split(/[\\/]/).slice(-2).join("/") : ""} · {s.why.join(", ")}
                    </small>
                  </div>
                  <button onClick={() => openSession(s.key)}>
                    <ExternalLink size={14} /> Open
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">No session title, branch or advisor call names this ticket.</p>
          )}
        </section>
        <section className="ticket-card">
          <h2><GitPullRequest size={16} /> Pull requests</h2>
          {primary.length ? <ul>{primary.map((p: any) => <PrRow key={p.url} pr={p} />)}</ul> : <p className="empty">No PRs linked to this ticket.</p>}
          {related.length > 0 && (
            <details className="related-prs">
              <summary>Also mentioned in these sessions ({related.length})</summary>
              <ul>{related.map((p: any) => <PrRow key={p.url} pr={p} />)}</ul>
            </details>
          )}
        </section>
        <section className="ticket-card">
          <h2><Bot size={16} /> Advisors</h2>
          {groups.length ? (
            <table className="score">
              <thead>
                <tr><th>Role</th><th>Provider · model</th><th>Attempts</th><th>Outcomes</th></tr>
              </thead>
              <tbody>
                {groups.map((g: any) => (
                  <tr key={g.key}>
                    <td>{g.role}</td>
                    <td>{(providerNames as any)[g.provider] || g.provider}{g.model ? " · " + g.model : ""}</td>
                    <td>{g.n}</td>
                    <td>{outcomes.filter((o) => g[o]).map((o) => `${g[o]} ${o}`).join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="empty">No advisor calls filed under {id} (calls need <code>--ticket {id}</code>).</p>
          )}
        </section>
        <section className="ticket-card">
          <h2><Clock size={16} /> Timeline</h2>
          {data.timeline.length ? (
            <ol className="ticket-timeline">
              {data.timeline.slice(0, 40).map((e: any, i: number) => (
                <li key={i} className={e.kind + (e.outcome ? " " + e.outcome : "")}>
                  <time>{when(e.t)}</time>
                  <span>
                    {e.session ? <button className="link" onClick={() => openSession(e.session)}>{e.text}</button> : e.url ? <a href={e.url} target="_blank" rel="noreferrer noopener">{e.text}</a> : e.text}
                    {e.detail && <small>{e.detail}</small>}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="empty">No dated activity.</p>
          )}
        </section>
      </div>
      {plan && (
        <details open className="plan-panel">
          <summary>
            <ChevronDown /> <FolderOpen size={16} /> Plan folder <small className="plan-source">{plan.dir}</small>
          </summary>
          <div className="tabs">
            {["progress", "plan", "decisions"].map((f) => (
              <button key={f} aria-pressed={planTab === f} disabled={!plan.files[f]} onClick={() => setPlanTab(f)}>
                {f}.md
              </button>
            ))}
          </div>
          <div className="plan-body">
            {plan.files[planTab] ? (
              <section className="plan-file">
                <header>
                  {planTab}.md <small>updated {when(plan.files[planTab].mtimeMs)}</small>
                </header>
                <Markdown text={plan.files[planTab].text} />
              </section>
            ) : (
              <p className="empty">No {planTab}.md in this folder.</p>
            )}
          </div>
        </details>
      )}
    </section>
  );
}
