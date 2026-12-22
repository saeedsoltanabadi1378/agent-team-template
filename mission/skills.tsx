import React, { useEffect, useMemo, useState } from "react";
import { Sparkles, Check, Minus, Link2, Copy as CopyIcon, FileText, Clock, Bot, Terminal, BookOpen, Package, FolderGit2, Puzzle, Inbox } from "lucide-react";
import { Markdown } from "./plan";
import { SkillSuggestions } from "./hints";

const ago = (t?: number | null) => {
  if (!t) return "";
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago";
};
const base = (p?: string | null) => (p || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p || "";
export const uses = (s: any) => (s.usage?.invoked || 0) + (s.usage?.read || 0) + (s.usage?.advisor || 0);

// One load shared by the list and the page: the server scan is cached, so a
// minute between refreshes is plenty.
export function useSkills(active: boolean) {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const load = () =>
      fetch("/skills")
        .then((r) => r.json())
        .then((d) => live && setData(d))
        .catch(() => live && setData((x: any) => x || { error: "Could not load skills from the local server." }));
    load();
    const id = setInterval(load, 60000);
    // Reload right after a skill is created.
    window.addEventListener("mission:skills-refresh", load);
    return () => {
      live = false;
      clearInterval(id);
      window.removeEventListener("mission:skills-refresh", load);
    };
  }, [active]);
  return data;
}

export function groupOf(s: any) {
  if (s.scope === "plugin") return "Plugin & built-in";
  if (s.scope === "project") return "Project · " + base(s.project);
  return s.template ? "This template" : "Your other skills";
}
const GROUP_ORDER = (g: string) => (g === "This template" ? 0 : g === "Your other skills" ? 1 : g.startsWith("Project") ? 2 : 3);

export const SKILL_FILTERS: [string, string][] = [
  ["", "All"],
  ["template", "Template"],
  ["project", "Project"],
  ["plugin", "Plugin"],
  ["unused", "Unused"],
];
export function filterSkills(list: any[], term: string, kind: string) {
  const q = term.trim().toLowerCase();
  return list.filter(
    (s) =>
      (!q || s.name.toLowerCase().includes(q) || (s.description || "").toLowerCase().includes(q)) &&
      (!kind ||
        (kind === "template" && s.template) ||
        (kind === "project" && s.scope === "project") ||
        (kind === "plugin" && s.scope === "plugin") ||
        (kind === "unused" && !uses(s))),
  );
}

export function SkillList({ data, term, kind, selected, open }: { data: any; term: string; kind: string; selected: string; open: (id: string) => void }) {
  if (!data)
    return (
      <div className="skeleton-rows" aria-label="Loading skills">
        <i /><i /><i /><i />
      </div>
    );
  if (data.error) return <p className="empty">{data.error}</p>;
  const shown = filterSkills(data.skills, term, kind);
  const groups = new Map<string, any[]>();
  for (const s of shown) groups.set(groupOf(s), [...(groups.get(groupOf(s)) || []), s]);
  const ordered = [...groups.entries()].sort((a, b) => GROUP_ORDER(a[0]) - GROUP_ORDER(b[0]) || a[0].localeCompare(b[0]));
  if (!shown.length) return <p className="empty">No skills{term ? " for this search" : ""}.</p>;
  return (
    <div className="session-list skill-list">
      {ordered.map(([g, items]) => (
        <React.Fragment key={g}>
          <h3 className="group">{g}</h3>
          {items
            .sort((a, b) => uses(b) - uses(a) || a.name.localeCompare(b.name))
            .map((s) => {
              const n = uses(s);
              return (
                <button key={s.id} className="skill-row" aria-current={selected === s.id ? "page" : undefined} onClick={() => open(s.id)} title={s.description || s.name}>
                  <b>{s.name}</b>
                  <small>{n ? `${n} use${n > 1 ? "s" : ""} · ${ago(s.usage.last)}` : "Not used lately"}</small>
                  <i className="use-bar" style={{ width: Math.min(100, n * 4) + "%" }} aria-hidden />
                </button>
              );
            })}
        </React.Fragment>
      ))}
    </div>
  );
}

const HOST_ICON: Record<string, any> = { claude: Terminal, codex: Terminal, agents: Package, antigravity: Package };

function InstallGrid({ skills, hosts, open }: { skills: any[]; hosts: any[]; open: (id: string) => void }) {
  return (
    <div className="install-grid" role="table" aria-label="Where template skills are installed" style={{ ["--cols" as any]: hosts.length }}>
      <div role="row" className="head">
        <span role="columnheader">Skill</span>
        {hosts.map((h) => (
          <span role="columnheader" key={h.id} title={h.antigravity ? "Antigravity reads this folder through skills.json" : undefined}>
            {h.host}
            {h.antigravity ? " + Antigravity" : ""}
          </span>
        ))}
      </div>
      {skills.map((s) => (
        <div role="row" key={s.id}>
          <span role="cell">
            <button className="link" onClick={() => open(s.id)}>{s.name}</button>
          </span>
          {hosts.map((h) => {
            const i = s.installs.find((x: any) => x.root === h.id);
            return (
              <span role="cell" key={h.id} className={i ? "ok" : "missing"} title={i ? i.path + (i.linked ? " (linked to the template)" : " (copy)") : "Not installed here"}>
                {i ? <Check size={15} aria-label="installed" /> : <Minus size={15} aria-label="missing" />}
                {i && !i.linked && <small>copy</small>}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export function SkillsOverview({ data, open, openSession }: { data: any; open: (id: string) => void; openSession: (k: string) => void }) {
  if (!data)
    return (
      <div className="skeleton" aria-label="Loading skills">
        <i className="s-strip" />
        <i className="s-card" />
      </div>
    );
  if (data.error) return <p className="notice">{data.error}</p>;
  const all = data.skills;
  const installed = all.filter((s: any) => s.scope !== "plugin");
  const template = installed.filter((s: any) => s.template);
  const used = all.filter((s: any) => uses(s));
  const top = [...used].sort((a: any, b: any) => uses(b) - uses(a)).slice(0, 10);
  const max = Math.max(1, ...top.map(uses));
  const unused = installed.filter((s: any) => !uses(s));
  const gaps = template.filter((s: any) => data.hosts.some((h: any) => h.exists && !s.installs.some((i: any) => i.root === h.id)));
  return (
    <>
      <div className="page-head">
        <h1>Skills</h1>
        <p className="sub muted">
          Every skill the hosts can load on this machine, where it is installed and how often sessions used it in the last {data.days} days.
        </p>
      </div>
      <dl className="stats">
        {[
          [Sparkles, "Installed", installed.length, `${template.length} from this template`],
          [FolderGit2, "Project skills", installed.filter((s: any) => s.scope === "project").length, "in folders sessions ran in"],
          [Bot, "Used", used.length, `in ${data.days} days`],
          [Inbox, "Not used", unused.length, "installed, no recent use"],
        ].map(([Icon, name, value, note]: any) => (
          <div key={name}>
            <dt>
              <Icon size={14} /> {name}
            </dt>
            <dd>{value}</dd>
            <small>{note}</small>
          </div>
        ))}
      </dl>
      <div className="skills-grid">
        <section className="card">
          <h2 className="card-title">
            <Bot size={16} /> Most used
          </h2>
          {top.length ? (
            <ol className="bars">
              {top.map((s: any) => (
                <li key={s.id}>
                  <button className="link" onClick={() => open(s.id)}>{s.name}</button>
                  <span className="bar" aria-hidden>
                    <i className="inv" style={{ width: (s.usage.invoked / max) * 100 + "%" }} />
                    <i className="read" style={{ width: (s.usage.read / max) * 100 + "%" }} />
                    <i className="adv" style={{ width: (s.usage.advisor / max) * 100 + "%" }} />
                  </span>
                  <small>{uses(s)}</small>
                </li>
              ))}
            </ol>
          ) : (
            <p className="empty-line">No skill use found in session logs yet.</p>
          )}
          <p className="legend-line">
            <i className="inv" /> invoked or typed <i className="read" /> instructions read <i className="adv" /> advisor calls
          </p>
        </section>
        <section className="card">
          <h2 className="card-title">
            <Package size={16} /> Template install
            {gaps.length ? <small className="warn-chip">{gaps.length} missing</small> : <small>in sync</small>}
          </h2>
          {template.length ? (
            <InstallGrid skills={template} hosts={data.hosts.filter((h: any) => h.exists)} open={open} />
          ) : (
            <p className="empty-line">
              No skills from this template are installed. Run <code>python install.py</code> in the template folder.
            </p>
          )}
        </section>
      </div>
      <SkillSuggestions open={open} openSession={openSession} />
    </>
  );
}

export function SkillView({ skill, hosts, openSession }: { skill: any; hosts: any[]; openSession: (k: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setText(null);
    setErr(null);
    if (skill.scope === "plugin") return;
    let live = true;
    fetch("/skill?id=" + encodeURIComponent(skill.id))
      .then((r) => r.json())
      .then((d) => live && (d.text != null ? setText(d.text) : setErr(d.error || "Could not read this skill.")))
      .catch(() => live && setErr("Could not read this skill."));
    return () => {
      live = false;
    };
  }, [skill.id]);
  const body = useMemo(() => (text || "").replace(/^\ufeff?---\r?\n[\s\S]*?\r?\n---\r?\n?/, ""), [text]);
  const u = skill.usage;
  const missing = skill.template ? hosts.filter((h) => h.exists && !skill.installs.some((i: any) => i.root === h.id)) : [];
  const scopeBadge =
    skill.scope === "plugin" ? "Plugin or built-in" : skill.scope === "project" ? "Project · " + base(skill.project) : skill.template ? "This template" : "User skill";
  return (
    <>
      <div className="session-header">
        <div className="title-row">
          <h1 title={skill.name}>{skill.name}</h1>
          <span className={"badge" + (skill.template ? " running" : "")}>{scopeBadge}</span>
        </div>
        {skill.description && <p className="skill-desc">{skill.description}</p>}
        <div className="meta-row">
          {skill.role && (
            <span title="advisor.py role that loads this skill">
              <Bot size={14} /> Advisor role <code>{skill.role}</code>
            </span>
          )}
          {skill.lines ? (
            <span>
              <FileText size={14} /> {skill.lines} lines{skill.files?.length ? " · " + skill.files.join(", ") : ""}
            </span>
          ) : null}
          {skill.modified ? (
            <span>
              <Clock size={14} /> Changed {ago(skill.modified)}
            </span>
          ) : null}
          {skill.declared && <span className="warn-text">Frontmatter name is “{skill.declared}”</span>}
        </div>
      </div>
      {missing.length > 0 && (
        <p className="notice">
          Not installed for {missing.map((h) => h.host).join(", ")}. Run <code>python install.py</code> in the template folder.
        </p>
      )}
      <dl className="stats">
        {[
          [Sparkles, "Invoked", u.invoked, "by a skill call or slash command"],
          [BookOpen, "Read", u.read, "SKILL.md opened by an agent"],
          [Bot, "Advisor calls", u.advisor, u.advisor ? `${u.advisorSuccess} succeeded` : "through advisor.py"],
          [Terminal, "Sessions", u.sessionCount, u.sessions[0] ? "last " + ago(u.sessions[0].last) : u.advisor ? "advisor calls only" : "none lately"],
        ].map(([Icon, name, value, note]: any) => (
          <div key={name}>
            <dt>
              <Icon size={14} /> {name}
            </dt>
            <dd>{value}</dd>
            <small>{note}</small>
          </div>
        ))}
      </dl>
      <div className="skills-grid">
        <section className="card">
          <h2 className="card-title">
            <Package size={16} /> Installed in
          </h2>
          {skill.installs.length ? (
            <ul className="installs">
              {skill.installs.map((i: any) => {
                const Icon = HOST_ICON[i.root] || Puzzle;
                return (
                  <li key={i.root + i.path}>
                    <Icon size={15} />
                    <div>
                      <b>
                        {i.host}
                        {i.antigravity ? " + Antigravity" : ""}
                      </b>
                      <small className="mono">{i.path}</small>
                    </div>
                    <span className="tag" title={i.linked ? "A link to the source folder: edits show up everywhere" : "A separate copy: edits elsewhere do not reach it"}>
                      {i.linked ? <Link2 size={13} /> : <CopyIcon size={13} />} {i.linked ? "linked" : "copy"}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="empty-line">Loaded by a plugin or built into the host, not from a skills folder on this machine.</p>
          )}
        </section>
        <section className="card">
          <h2 className="card-title">
            <Terminal size={16} /> Recent sessions
            {u.sessionCount > u.sessions.length && <small>{u.sessions.length} of {u.sessionCount}</small>}
          </h2>
          {u.sessions.length ? (
            <ul className="skill-sessions">
              {u.sessions.map((s: any) => (
                <li key={s.key}>
                  <button className="link" onClick={() => openSession(s.key)} title={s.title || s.key}>
                    {s.title || "Session " + s.key.slice(0, 8)}
                  </button>
                  <small>
                    {[s.source, s.n > 1 ? s.n + " uses" : null, ago(s.last)].filter(Boolean).join(" · ")}
                  </small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty-line">{u.advisor ? "Used only through advisor calls." : "No session used this skill lately."}</p>
          )}
        </section>
      </div>
      {skill.scope !== "plugin" && (
        <section className="card skill-text">
          <h2 className="card-title">
            <FileText size={16} /> Instructions
          </h2>
          {err ? <p className="empty-line">{err}</p> : text == null ? <div className="skeleton-rows"><i /><i /><i /></div> : <Markdown text={body} />}
        </section>
      )}
    </>
  );
}
