import React, { useEffect, useState } from "react";
import { ArrowLeft, FolderOpen, Activity, Route, FileText, Lightbulb, Link2, Copy as CopyIcon, Check, ExternalLink } from "lucide-react";
import { Markdown } from "./plan";
import { PageHeader } from "./shell";
import { SkillReview } from "./apply";
import { addToAdvisorTeam } from "./advisors";
import { useChanged } from "./changes";
import { Sparkline } from "./charts";
import { KpiTile } from "./kit";

// Full view of one skill: rendered instructions, where it is installed,
// how it was used, related tips, and its advisor models when it is an advisor role.

const ago = (t: number) => {
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 1 ? "just now" : m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago";
};
const PROVIDER: Record<string, string> = { antigravity: "Antigravity", claude: "Claude", codex: "Codex", opencode: "OpenCode" };

// Split "---\nkey: value\n---\nbody" into fields and body. Values stay plain text.
export function splitFrontmatter(text: string) {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text || "");
  if (!m) return { fields: [] as [string, string][], body: text || "" };
  const fields: [string, string][] = [];
  let last: [string, string] | null = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) {
      last = [kv[1], kv[2].replace(/^["']|["']$/g, "")];
      fields.push(last);
    } else if (last && line.trim()) last[1] = (last[1] + " " + line.trim().replace(/^-\s*/, "")).trim();
  }
  return { fields, body: text.slice(m[0].length) };
}

// Used in sessions but not on disk here: a CLI's own skills and plugin skills.
export const builtIn = (s: any) => s.scope === "plugin" || !s.installs?.length;

function useSkillText(id: string | null) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [n, setN] = useState(0);
  // An applied or undone AI review rewrote the file.
  useChanged((d) => d.kind === "skill" && d.from === "review" && setN((x) => x + 1));
  useEffect(() => {
    setText(null);
    setError("");
    if (!id) return;
    fetch("/skill?id=" + encodeURIComponent(id))
      .then((r) => r.json())
      .then((d) => (d.text != null ? setText(d.text) : setError(d.error || "SKILL.md unavailable")))
      .catch(() => setError("Could not reach the local server."));
  }, [id, n]);
  return { text, error };
}

// The advisor role briefed with this skill, and whether the team workflow (advisor.py) is installed.
function useAdvisorChain(name: string) {
  const [chain, setChain] = useState<{ role: string; steps: [string, string | null][] } | null>(null);
  const [team, setTeam] = useState(false);
  useEffect(() => {
    fetch("/team")
      .then((r) => r.json())
      .then((d) => {
        const roles = d?.routing?.roles || {};
        setTeam(!d?.routing?.error && Object.keys(roles).length > 0);
        const entry = Object.entries<any>(roles).find(([, v]) => v.skill === name);
        setChain(entry ? { role: entry[0], steps: entry[1].chain || [] } : null);
      })
      .catch(() => setChain(null));
  }, [name]);
  return { chain, team };
}

function CopyPath({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="icon"
      aria-label={"Copy path " + text}
      title="Copy path"
      onClick={() =>
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        })
      }
    >
      {done ? <Check size={13} /> : <CopyIcon size={13} />}
    </button>
  );
}

export function SkillDetail({
  skill: s,
  tips,
  back,
  openSession,
  openAdvisors,
}: {
  skill: any;
  tips: any[];
  back: () => void;
  openSession: (k: string) => void;
  openAdvisors: () => void;
}) {
  const shipped = builtIn(s);
  const { text, error } = useSkillText(shipped ? null : s.id);
  const { chain, team } = useAdvisorChain(s.name);
  const [raw, setRaw] = useState(false);
  const { fields, body } = splitFrontmatter(text || "");
  const extra = fields.filter(([k]) => k !== "name" && k !== "description");
  const u = s.usage || {};
  const sessions: any[] = Array.isArray(u.sessions) ? u.sessions : [];
  const related = (tips || []).filter((t) => t.skill === s.name || (t.rule === "read-not-invoked" && (t.evidence || []).some((e: any) => e.label === s.name)));
  // The home folder can be scanned as a project too, which lists the same install twice.
  const installs: any[] = [...new Map<string, any>((s.installs || []).map((i: any) => [i.host + "\n" + i.path, i])).values()];
  const hosts = [...new Set(installs.map((i) => i.host))];
  return (
    <div className="skill-detail">
      <button type="button" className="link back" onClick={back}>
        <ArrowLeft size={14} aria-hidden="true" /> All skills
      </button>
      <PageHeader
        title={s.name}
        badge={
          <>
            <span className="badge idle">{shipped ? "Built-in" : s.scope === "project" ? "Project" + (s.project ? " · " + s.project : "") : "User"}</span>
            {s.template && <span className="badge running">Team template</span>}
          </>
        }
        subtitle={s.description}
        meta={
          <>
            <span>
              {(u.invoked || 0) + (u.advisor || 0)
                ? `Used ${(u.invoked || 0) + (u.advisor || 0)}× in 90 days` + (u.advisor ? ` (${u.advisor} as advisor)` : "")
                : u.read
                  ? `Only opened as a file (${u.read}×) in 90 days`
                  : "Not used in 90 days"}
            </span>
            {u.last ? <span>last used {ago(u.last)}</span> : null}
            {s.lines ? <span>{s.lines} lines</span> : null}
            {s.modified ? <span title={new Date(s.modified).toLocaleString()}>edited {ago(s.modified)}</span> : null}
          </>
        }
      />
      <div className="stat-bar skill-detail-kpis" role="region" aria-label="Skill summary">
        <KpiTile label="Uses in 90 days" value={(u.invoked || 0) + (u.advisor || 0)} />
        <KpiTile label="Advisor success" value={u.advisor ? `${Math.round(((u.advisorSuccess || 0) / u.advisor) * 100)}%` : "—"} />
        <KpiTile label="Last used" value={u.last ? ago(u.last) : "Never"} />
        <KpiTile label="Lines" value={s.lines || "—"} />
        {Array.isArray(s.weekly) && <KpiTile label="13-week use" value={u.invoked || 0} sparkline={<Sparkline values={s.weekly} label={`${s.name} weekly use`} />} />}
      </div>
      <div className="skill-detail-grid">
        <section className="card skill-instructions" aria-label="Instructions">
          <h2 className="card-title">
            <FileText size={16} aria-hidden="true" /> Instructions
            {!shipped && (
              <span className="seg" role="group" aria-label="View">
                <button type="button" aria-pressed={!raw} onClick={() => setRaw(false)}>
                  Formatted
                </button>
                <button type="button" aria-pressed={raw} onClick={() => setRaw(true)}>
                  SKILL.md
                </button>
              </span>
            )}
          </h2>
          {shipped ? (
            <p className="notice info">This skill ships with a CLI or plugin, so there is no SKILL.md on this computer to show. Its usage is still counted here.</p>
          ) : error ? (
            <p className="notice">{error}</p>
          ) : text == null ? (
            <p className="empty-line">Loading…</p>
          ) : raw ? (
            <pre className="skill-raw">{text}</pre>
          ) : (
            <>
              {extra.length > 0 && (
                <dl className="skill-fields">
                  {extra.map(([k, v]) => (
                    <React.Fragment key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </React.Fragment>
                  ))}
                </dl>
              )}
              <div className="markdown">{body.trim() ? <Markdown text={body} /> : <p className="muted">No instructions below the description.</p>}</div>
            </>
          )}
        </section>
        <aside className="skill-side">
          {related.length > 0 && (
            <section className="card" aria-label="Tips">
              <h2 className="card-title">
                <Lightbulb size={16} aria-hidden="true" /> Tips <small>{related.length}</small>
              </h2>
              <ul className="side-list">
                {related.map((t) => (
                  <li key={t.id} className={"side-tip " + t.level}>
                    <b>{t.rule === "read-not-invoked" ? `${s.name} was opened as a file instead of invoked` : t.title}</b>
                    {t.detail && t.rule !== "read-not-invoked" && <small>{t.detail}</small>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="card" aria-label="Usage">
            <h2 className="card-title">
              <Activity size={16} aria-hidden="true" /> Usage <small>90 days</small>
            </h2>
            <dl className="side-stats">
              <dt>Invoked as a skill</dt>
              <dd>{u.invoked || 0}</dd>
              <dt>SKILL.md read directly</dt>
              <dd>{u.read || 0}</dd>
              {u.advisor ? (
                <>
                  <dt>Advisor calls</dt>
                  <dd>
                    {u.advisor} · {Math.round(((u.advisorSuccess || 0) / u.advisor) * 100)}% ok
                  </dd>
                </>
              ) : null}
            </dl>
            {sessions.length > 0 && (
              <>
                <h3 className="side-h">Recent sessions</h3>
                <ul className="side-list">
                  {sessions.slice(0, 8).map((x) => (
                    <li key={x.key}>
                      <button type="button" className="link" onClick={() => openSession(x.key)}>
                        {x.title || "Untitled session"}
                      </button>
                      <small className="muted">
                        {x.source}
                        {x.n > 1 ? ` · ${x.n}×` : ""} · {ago(x.last)}
                      </small>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
          {chain && (
            <section className="card" aria-label="Advisor models">
              <h2 className="card-title">
                <Route size={16} aria-hidden="true" /> Advisor models <small>{chain.role}</small>
              </h2>
              <ol className="side-chain">
                {chain.steps.map(([p, m], i) => (
                  <li key={i}>
                    <span>{PROVIDER[p] || p}</span>
                    <code>{m || "default"}</code>
                  </li>
                ))}
              </ol>
              <button type="button" className="link" onClick={openAdvisors}>
                <ExternalLink size={12} aria-hidden="true" /> Change on the Routing tab
              </button>
            </section>
          )}
          {!shipped && !chain && team && (
            <section className="card" aria-label="Advisor team">
              <h2 className="card-title">
                <Route size={16} aria-hidden="true" /> Advisor team
              </h2>
              <p className="muted small-print">Make this skill an advisor role, so <code>advisor.py</code> can consult other models with its instructions. You pick the models next.</p>
              <button type="button" className="small" onClick={() => addToAdvisorTeam(s.name)}>
                Add to advisor team
              </button>
            </section>
          )}
          {!shipped && s.installs?.length > 0 && <SkillReview id={s.id} template={s.template} />}
          {!shipped && <section className="card" aria-label="Installed">
            <h2 className="card-title">
              <FolderOpen size={16} aria-hidden="true" /> Installed for <small>{hosts.join(" · ")}</small>
            </h2>
            <ul className="side-list">
              {installs.map((i: any) => (
                <li key={i.path + i.host} className="install-row">
                  <span>
                    <b>{i.host}</b> {i.linked && <Link2 size={12} aria-label="linked" />}
                  </span>
                  <span className="install-path">
                    <code title={i.path}>{i.path}</code>
                    <CopyPath text={i.path} />
                  </span>
                </li>
              ))}
            </ul>
            {Array.isArray(s.files) && s.files.length > 0 && (
              <>
                <h3 className="side-h">Other files</h3>
                <ul className="side-files">
                  {s.files.slice(0, 20).map((f: any) => (
                    <li key={String(f.name || f)}>
                      <code>{String(f.name || f)}</code>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>}
        </aside>
      </div>
    </div>
  );
}
