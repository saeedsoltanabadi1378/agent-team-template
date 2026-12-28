import React, { useContext, useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Copy, Loader2, Plus, Sparkles, X } from "lucide-react";
import { Panel } from "./kit";
import { AiProcess, aiName, aiSignIn, OPENCODE_NOTE } from "./apply";
import { ProviderSelect, useAiChoice } from "./model-pick";
import { postJson, shortDay } from "./changes";
import { Change, LoadState, ProjectContext, messageOf, tokenText, useGet } from "./projects-common";

// The Knowledge and Shared knowledge tabs of a project.

const AGENTS: [string, string][] = [
  ["claude", "Claude"],
  ["codex", "Codex"],
  ["gemini", "Gemini"],
  ["opencode", "OpenCode"],
  ["cursor", "Cursor"],
  ["copilot", "Copilot"],
];
const AGENT: Record<string, string> = Object.fromEntries(AGENTS);
const KIND: Record<string, string> = { instructions: "Instructions", rules: "Rules", skill: "Skill", memory: "Memory", mcp: "MCP", import: "Import", topic: "Topic" };
const TYPE: Record<string, string> = { duplicate: "Duplicate", contradiction: "Contradiction", "stale-path": "Stale path", "stale-command": "Stale command", pointer: "Pointer", gap: "Gap", ai: "AI" };
const SEVERITY: Record<string, [string, string]> = { high: ["High", "failed"], medium: ["Medium", "waiting"], low: ["Low", ""] };

function fixTarget(f: any) {
  const p = f.fix.params || {};
  if (f.fix.action === "pointer") return `${p.agent === "gemini" ? "GEMINI.md" : "CLAUDE.md"} pointer`;
  return f.title;
}

// ---- the project's knowledge: one fetch for Overview, Problems and Files ----
const MAX_POLLS = 15;
export type Filter = { type?: string; severity?: string; q?: string };
export type Knowledge = ReturnType<typeof useKnowledge>;

export function useKnowledge(id: string) {
  const k = useGet("/projects/knowledge?id=" + encodeURIComponent(id));
  const [ideas, setIdeas] = useState<any[]>([]);
  // Dismissed or restored here, before the next read from the server.
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  const data: any = k.data;
  const scanning = !!data?.scan && !data.scan.complete;
  const polls = useRef(0);
  // The server reads session logs in slices; poll until the scan is complete, up to a limit.
  useEffect(() => {
    if (!scanning || polls.current >= MAX_POLLS) return;
    polls.current++;
    const t = setTimeout(k.reload, 4000);
    return () => clearTimeout(t);
  }, [data]);
  const findings: any[] = data ? [...(data.findings || []), ...ideas].map((f) => (f.id in marks ? { ...f, dismissed: marks[f.id] } : f)) : [];
  const dismiss = async (ids: string[], on: boolean) => {
    const before = marks;
    setMarks((m) => ({ ...m, ...Object.fromEntries(ids.map((x) => [x, on])) }));
    const r = await postJson("/projects/dismiss", { id, findings: ids, dismissed: on });
    if (r.ok) return "";
    setMarks(before);
    return messageOf(r);
  };
  return {
    k,
    data,
    files: [...(data?.files || [])].sort((a: any, b: any) => b.tokens - a.tokens),
    findings,
    open: findings.filter((f) => !f.dismissed),
    scanning,
    stalled: polls.current >= MAX_POLLS,
    setIdeas,
    dismiss,
  };
}

const countBy = (list: any[], key: (f: any) => string) => [...list.reduce((m, f) => m.set(key(f), (m.get(key(f)) || 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// ---- Overview ----
export function OverviewTab({ kn, detail, go, remove }: { kn: Knowledge; detail: any; go: (tab: string, filter?: Filter) => void; remove: () => void }) {
  if (!kn.data) return <LoadState error={kn.k.error} reload={kn.k.reload} text="Reading project…" />;
  const open = kn.open;
  const severities = countBy(open, (f) => f.severity).sort((a, b) => ["high", "medium", "low"].indexOf(a[0]) - ["high", "medium", "low"].indexOf(b[0]));
  const types = countBy(open, (f) => f.type);
  const dismissed = kn.findings.length - open.length;
  const unread = kn.files.filter((f: any) => (f.kind === "topic" ? !f.linked : !f.agents?.length));
  const latest = [...kn.files].sort((a: any, b: any) => (b.mtime || 0) - (a.mtime || 0))[0];
  const readers = AGENTS.filter(([a]) => (kn.data.totals?.[a] || 0) > 0);
  const total = kn.files.reduce((n: number, f: any) => n + (f.tokens || 0), 0);
  const p = detail.profile || {};
  return (
    <div className="projects-stack">
      {kn.k.error && <LoadState error={kn.k.error} reload={kn.k.reload} text="" />}
      <Panel title="Health" aria-label="Health">
        {open.length ? (
          <div className="overview-health">
            <p className="overview-headline">
              <b>{plural(open.length, "open problem")}</b>
              {severities.map(([sev, n]) => {
                const [name, cls] = SEVERITY[sev] || SEVERITY.low;
                return (
                  <span key={sev} className={"badge " + cls}>
                    {n} {name.toLowerCase()}
                  </span>
                );
              })}
            </p>
            <ul className="overview-chips" aria-label="Problems by kind">
              {types.map(([t, n]) => (
                <li key={t}>
                  <button type="button" className="ghost small" onClick={() => go("problems", { type: t })}>
                    {TYPE[t] || t} <b>{n}</b>
                  </button>
                </li>
              ))}
            </ul>
            <div className="projects-actions">
              <button type="button" className="small approve" onClick={() => go("problems")}>
                Review problems
              </button>
            </div>
          </div>
        ) : (
          <p className="empty-line">{kn.scanning ? "No problems so far. Still reading sessions…" : "No open problems."}</p>
        )}
        {dismissed > 0 && <p className="muted small-print">{plural(dismissed, "dismissed problem")} hidden.</p>}
      </Panel>
      <div className="overview-grid">
        <Panel title="Instruction files" aria-label="Instruction files summary">
          <dl className="overview-facts">
            <dt>Files</dt>
            <dd>
              {kn.files.length} · ≈ {tokenText(total)} tokens
            </dd>
            <dt>Read per session</dt>
            <dd>
              {readers.length ? (
                <ul className="overview-inline">
                  {readers.map(([a, name]) => (
                    <li key={a}>
                      {name} ≈ {tokenText(kn.data.totals[a])}
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="muted">No agent reads these files.</span>
              )}
            </dd>
            {unread.length > 0 && (
              <>
                <dt>Not read by any agent</dt>
                <dd>{plural(unread.length, "file")}</dd>
              </>
            )}
            {latest?.mtime && (
              <>
                <dt>Last changed</dt>
                <dd>
                  <bdi dir="ltr">{latest.rel}</bdi> · {shortDay(new Date(latest.mtime).getTime())}
                </dd>
              </>
            )}
          </dl>
          <div className="projects-actions">
            <button type="button" className="ghost small" onClick={() => go("files")}>
              See all files
            </button>
          </div>
        </Panel>
        <Panel title="About this project" aria-label="About this project">
          <dl className="overview-facts">
            <dt>What it is</dt>
            <dd>{p.what ? <bdi>{p.what}</bdi> : <span className="muted">Not described yet.</span>}</dd>
            {p.stack && (
              <>
                <dt>Stack</dt>
                <dd>
                  <bdi>{p.stack}</bdi>
                </dd>
              </>
            )}
            {p.test && (
              <>
                <dt>Test</dt>
                <dd>
                  <code dir="ltr">{p.test}</code>
                </dd>
              </>
            )}
          </dl>
          <div className="projects-actions">
            <button type="button" className="ghost small" onClick={() => go("profile")}>
              Edit profile
            </button>
            <button type="button" className="ghost small" title="Removes it from Mission Control only. No files are deleted." onClick={remove}>
              Remove from list
            </button>
          </div>
        </Panel>
      </div>
    </div>
  );
}

// ---- Problems ----
const where = (f: any) => f.refs?.[0]?.rel || (f.type === "gap" ? "Sessions" : "Project");
const shortTitle = (f: any) => (f.type === "stale-path" ? f.title.replace(/^Missing path: /, "") : f.title);
const SEV_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 };
const PAGE = 20;
const matches = (f: any, q: string) => !q || [f.title, f.detail, ...(f.refs || []).flatMap((r: any) => [r.rel, r.text])].some((x) => typeof x === "string" && x.toLowerCase().includes(q));

function CopyText({ text, label, name }: { text: string; label: string; name: string }) {
  const [state, setState] = useState("");
  return (
    <>
      <button
        type="button"
        className="ghost small"
        aria-label={label + ": " + name}
        onClick={() =>
          navigator.clipboard.writeText(text).then(
            () => setState("Copied"),
            () => setState("Couldn't copy"),
          )
        }
      >
        <Copy size={14} aria-hidden="true" /> {label}
      </button>
      <span role="status" className="muted">
        {state}
      </span>
    </>
  );
}

// An AI finding is advice: it is applied as a note, which the user can edit and place first.
function NoteFix({ f, destinations }: { f: any; destinations: string[] }) {
  const [text, setText] = useState(f.fix?.params?.text || "");
  const [dest, setDest] = useState(f.fix?.params?.dest || "AGENTS.md");
  const id = "note-" + f.id;
  const list = destinations.includes(dest) ? destinations : [dest, ...destinations];
  return (
    <div className="projects-promote">
      <label htmlFor={id}>{f.fix ? "Suggested note (edit it if you like)" : "Note to add"}</label>
      <textarea id={id} rows={2} maxLength={4096} dir="auto" value={text} placeholder={f.fix ? undefined : "The AI suggested no line for this one. Write what agents should know."} onChange={(e) => setText(e.target.value)} />
      <label htmlFor={id + "-dest"}>Add it to</label>
      <select id={id + "-dest"} dir="ltr" value={dest} onChange={(e) => setDest(e.target.value)}>
        {list.map((d) => (
          <option key={d}>{d}</option>
        ))}
      </select>
      <Change action="note" params={{ text: text.trim(), dest }} label="Preview fix" target={`note in ${dest}`} disabled={!text.trim()} />
    </div>
  );
}

type Fixes = { destinations: string[]; editable: Set<string> };
const lineRefs = (f: any, editable: Set<string>) => (f.refs || []).filter((r: any) => typeof r.raw === "string" && r.line && editable.has(r.rel));

// Edit or remove the lines a finding points to (missing paths and scripts, contradictions).
function LineFix({ f, editable }: { f: any; editable: Set<string> }) {
  const refs = lineRefs(f, editable);
  const [rows, setRows] = useState(() => refs.map((r: any) => ({ rel: r.rel, line: r.line, raw: r.raw, to: r.raw, remove: false })));
  const set = (i: number, patch: any) => setRows(rows.map((r: any, j: number) => (i === j ? { ...r, ...patch } : r)));
  const lines = rows.filter((r: any) => r.remove || r.to !== r.raw).map((r: any) => ({ rel: r.rel, line: r.line, from: r.raw, to: r.remove ? null : r.to }));
  const swapIn = (raw: string, to: string) => raw.replace(f.path, f.path.endsWith("/") ? to + "/" : to);
  return (
    <div className="projects-promote">
      {rows.map((r: any, i: number) => {
        const id = `line-${f.id}-${i}`;
        return (
          <div key={id} className="line-fix">
            <label htmlFor={id}>
              <code dir="ltr">
                {r.rel}:{r.line}
              </code>
            </label>
            <input id={id} dir="auto" value={r.to} maxLength={4096} disabled={r.remove} onChange={(e) => set(i, { to: e.target.value })} />
            <div className="projects-actions">
              {f.type === "stale-path" &&
                (f.suggest || []).map((c: string) => (
                  <button key={c} type="button" className="ghost small" disabled={r.remove} onClick={() => set(i, { to: swapIn(r.raw, c) })}>
                    Use <bdi dir="ltr">{c}</bdi>
                  </button>
                ))}
              {r.to !== r.raw && !r.remove && (
                <button type="button" className="link small" onClick={() => set(i, { to: r.raw })}>
                  Reset
                </button>
              )}
              <label className="projects-check">
                <input type="checkbox" checked={r.remove} onChange={(e) => set(i, { remove: e.target.checked })} /> Remove this line
              </label>
            </div>
          </div>
        );
      })}
      {f.type === "stale-path" && !f.suggest?.length && <p className="muted small-print">No file of that name was found in the project. Correct the path, or remove the line.</p>}
      <Change action="lines" params={{ lines }} label="Preview fix" target={lines.length === 1 ? `${lines[0].rel} line ${lines[0].line}` : `${lines.length} lines`} disabled={!lines.length} />
    </div>
  );
}

// Keep a repeated line in one file and remove the other copies.
function DuplicateFix({ f, editable }: { f: any; editable: Set<string> }) {
  const files: string[] = [...new Set<string>((f.refs || []).map((r: any) => r.rel))];
  const [keep, setKeep] = useState(files.includes("AGENTS.md") ? "AGENTS.md" : files[0]);
  const lines = lineRefs(f, editable)
    .filter((r: any) => r.rel !== keep)
    .map((r: any) => ({ rel: r.rel, line: r.line, from: r.raw, to: null }));
  const group = "keep-" + f.id;
  return (
    <div className="projects-promote">
      <fieldset className="dup-keep">
        <legend>Keep it in</legend>
        {files.map((rel) => (
          <label key={rel} className="projects-check">
            <input type="radio" name={group} checked={keep === rel} onChange={() => setKeep(rel)} /> <code dir="ltr">{rel}</code>
          </label>
        ))}
      </fieldset>
      {lines.length ? (
        <Change action="lines" params={{ lines: lines.slice(0, 20) }} label={`Preview removing ${plural(lines.length, "copy", "copies")}`} target={`repeated ${lines.length === 1 ? "line" : "lines"}`} />
      ) : (
        <p className="muted small-print">The other copies are in files Mission Control doesn't edit (your own or personal files).</p>
      )}
    </div>
  );
}

function ProblemRow({ f, restoring, dismiss, fixes }: { f: any; restoring: boolean; dismiss: (ids: string[], on: boolean) => void; fixes: Fixes }) {
  const [open, setOpen] = useState(false);
  const [severity, cls] = SEVERITY[f.severity] || SEVERITY.low;
  const line = f.refs?.[0]?.line;
  const panel = "problem-" + f.id;
  return (
    <li className="problem-row">
      <div className="problem-line">
        <button type="button" className="problem-toggle" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
          <ChevronRight size={14} className="problem-chev rtl-flip" aria-hidden="true" />
          <span className={"problem-dot " + cls} title={severity} aria-label={severity} />
          <span className="problem-title" dir={f.type === "stale-path" ? "ltr" : "auto"}>
            {shortTitle(f)}
          </span>
          {line ? <small className="muted">line {line}</small> : null}
        </button>
        <button type="button" className="ghost small" aria-label={(restoring ? "Restore: " : "Dismiss: ") + f.title} onClick={() => dismiss([f.id], !restoring)}>
          {restoring ? "Restore" : "Dismiss"}
        </button>
      </div>
      {open && (
        <div className="problem-detail" id={panel}>
          {f.detail && <p>{f.detail}</p>}
          {!!f.refs?.length && (
            <ul className="projects-refs">
              {f.refs.map((r: any, i: number) => (
                <li key={i}>
                  <code dir="ltr">
                    {r.rel}
                    {r.line ? ":" + r.line : ""}
                  </code>
                  {r.text && <q dir="auto">{r.text}</q>}
                </li>
              ))}
            </ul>
          )}
          {f.sessions > 0 && <p className="muted small-print">Seen in {plural(f.sessions, "session")}.</p>}
          {f.type === "ai" ? (
            <NoteFix f={f} destinations={fixes.destinations} />
          ) : f.type === "duplicate" && lineRefs(f, fixes.editable).length ? (
            <DuplicateFix f={f} editable={fixes.editable} />
          ) : !f.fix && lineRefs(f, fixes.editable).length ? (
            <LineFix f={f} editable={fixes.editable} />
          ) : f.fix ? (
            <Change action={f.fix.action} params={f.fix.params} label="Preview fix" target={fixTarget(f)} />
          ) : (
            f.refs?.[0]?.rel && (
              <div className="projects-actions">
                <CopyText text={f.refs[0].rel} label="Copy path" name={f.refs[0].rel} />
              </div>
            )
          )}
        </div>
      )}
    </li>
  );
}

function ProblemGroup({ file, type, items, restoring, dismiss, startOpen, fixes }: { file: string; type: string; items: any[]; restoring: boolean; dismiss: (ids: string[], on: boolean) => void; startOpen: boolean; fixes: Fixes }) {
  const [open, setOpen] = useState(startOpen);
  const [limit, setLimit] = useState(PAGE);
  const worst = items.reduce((w, f) => (SEV_ORDER[f.severity] < SEV_ORDER[w] ? f.severity : w), "low");
  const [severity, cls] = SEVERITY[worst] || SEVERITY.low;
  const panel = "group-" + items[0].id;
  const kind = TYPE[type] || type;
  return (
    <li className="problem-group">
      <div className="problem-group-head">
        <button type="button" className="problem-toggle" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
          <ChevronRight size={14} className="problem-chev rtl-flip" aria-hidden="true" />
          <span className={"badge " + cls}>{severity}</span>
          <code dir="ltr" className="problem-file">
            {file}
          </code>
          <span className="muted">{kind}</span>
          <b className="problem-count">{items.length}</b>
        </button>
        <div className="projects-actions">
          {type === "stale-path" && !restoring && <CopyText text={items.map(shortTitle).join("\n")} label="Copy paths" name={file} />}
          <button type="button" className="ghost small" aria-label={(restoring ? "Restore all " : "Dismiss all ") + kind + " in " + file} onClick={() => dismiss(items.map((f) => f.id), !restoring)}>
            {restoring ? "Restore all" : "Dismiss all"}
          </button>
        </div>
      </div>
      {open && (
        <div id={panel}>
          <ul className="problem-rows">
            {items.slice(0, limit).map((f) => (
              <ProblemRow key={f.id} f={f} restoring={restoring} dismiss={dismiss} fixes={fixes} />
            ))}
          </ul>
          {items.length > limit && (
            <button type="button" className="link small" onClick={() => setLimit(items.length)}>
              Show all {items.length}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export function ProblemsTab({ kn, filter, setFilter }: { kn: Knowledge; filter: Filter; setFilter: (f: Filter) => void }) {
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState("");
  if (!kn.data) return <LoadState error={kn.k.error} reload={kn.k.reload} text="Reading project…" />;
  const pool = kn.findings.filter((f) => !!f.dismissed === restoring);
  const q = (filter.q || "").trim().toLowerCase();
  const shown = pool.filter((f) => (!filter.type || f.type === filter.type) && (!filter.severity || f.severity === filter.severity) && matches(f, q));
  const groups = [...shown.reduce((m, f) => {
    const key = where(f) + "\0" + f.type;
    return m.set(key, [...(m.get(key) || []), f]);
  }, new Map<string, any[]>())].sort((a, b) => SEV_ORDER[a[1][0].severity] - SEV_ORDER[b[1][0].severity] || b[1].length - a[1].length);
  const dismissedCount = kn.findings.length - kn.open.length;
  const narrowed = !!(filter.type || filter.severity || q);
  const dismiss = async (ids: string[], on: boolean) => setError(await kn.dismiss(ids, on));
  const fixes: Fixes = {
    destinations: ["AGENTS.md", ...kn.files.filter((f: any) => f.scope === "repo" && f.kind === "topic").map((f: any) => f.rel).sort()],
    // The files the "lines" action may edit (as the server decides it).
    editable: new Set(kn.files.filter((f: any) => f.scope === "repo" && !f.personal && ["instructions", "rules", "import", "topic", "skill"].includes(f.kind)).map((f: any) => f.rel)),
  };
  return (
    <div className="projects-stack">
      {kn.k.error && <LoadState error={kn.k.error} reload={kn.k.reload} text="" />}
      <Panel title={restoring ? "Dismissed problems" : "Problems"} aria-label="Problems">
        <div className="problem-tools" role="search" aria-label="Filter problems">
          <input type="search" aria-label="Search problems" placeholder="Search paths, files, text…" value={filter.q || ""} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
          <select aria-label="Kind" value={filter.type || ""} onChange={(e) => setFilter({ ...filter, type: e.target.value || undefined })}>
            <option value="">All kinds</option>
            {countBy(pool, (f) => f.type).map(([t, n]) => (
              <option key={t} value={t}>
                {TYPE[t] || t} ({n})
              </option>
            ))}
          </select>
          <select aria-label="Severity" value={filter.severity || ""} onChange={(e) => setFilter({ ...filter, severity: e.target.value || undefined })}>
            <option value="">Any severity</option>
            {["high", "medium", "low"].map((s) => (
              <option key={s} value={s}>
                {SEVERITY[s][0]}
              </option>
            ))}
          </select>
          {narrowed && (
            <button type="button" className="ghost small" onClick={() => setFilter({})}>
              Clear filters
            </button>
          )}
          {(dismissedCount > 0 || restoring) && (
            <label className="projects-check">
              <input type="checkbox" checked={restoring} onChange={(e) => setRestoring(e.target.checked)} /> Show dismissed ({dismissedCount})
            </label>
          )}
        </div>
        <p className="muted small-print" role="status">
          {kn.scanning ? (kn.stalled ? "Session history is still being read. Reload to check again. " : "Still reading sessions… ") : ""}
          {narrowed ? `${shown.length} of ${pool.length} shown` : plural(pool.length, restoring ? "dismissed problem" : "problem")}
          {groups.length > 1 ? ` in ${groups.length} groups` : ""}.
        </p>
        {error && (
          <p className="idea-error" role="alert">
            {error}
          </p>
        )}
        {groups.length ? (
          <ul className="problem-groups">
            {groups.map(([key, items]) => (
              <ProblemGroup key={key + (restoring ? "/d" : "")} file={key.split("\0")[0]} type={items[0].type} items={items} restoring={restoring} dismiss={dismiss} startOpen={groups.length === 1 || narrowed} fixes={fixes} />
            ))}
          </ul>
        ) : (
          <p className="empty-line">{narrowed ? "Nothing matches these filters." : restoring ? "Nothing dismissed." : "No problems found."}</p>
        )}
      </Panel>
      <Panel title="Check with AI" aria-label="Check with AI">
        <AiCheck found={kn.setIdeas} />
      </Panel>
    </div>
  );
}

// One AI pass over the instruction files; it only runs on request.
function AiCheck({ found }: { found: (list: any[]) => void }) {
  const { id } = useContext(ProjectContext);
  const ai = useAiChoice("projects");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (ai.status && !ai.status.enabled) return null;
  const run = async () => {
    setBusy(true);
    setError("");
    const r = await postJson("/projects/ai", { id, ...ai.body });
    setBusy(false);
    if (r.ok) return found(r.body?.findings || []);
    const code = r.body?.code || r.body?.error;
    setError(
      code === "auth"
        ? aiSignIn(ai.provider)
        : code === "missing-cli"
          ? `The ${ai.provider} CLI wasn't found on this computer.`
          : code === "busy"
            ? "Another AI request is still running. Try again in a moment."
            : r.status === 504
              ? "The CLI took too long to answer. Try again."
              : messageOf(r),
    );
  };
  return (
    <div className="projects-ai">
      <div className="projects-actions">
        <ProviderSelect ai={ai} busy={busy} />
        <button type="button" className="small" disabled={busy || !ai.ready} onClick={run}>
          {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />} Analyze with AI
        </button>
      </div>
      <p className="muted small-print">
        Sends excerpts of this repository's instruction files to {aiName(ai.provider)}. CLAUDE.local.md, memory and your personal instruction files are not sent. Nothing changes until you press Apply.
        {ai.provider === "opencode" && " " + OPENCODE_NOTE}
      </p>
      {error && (
        <p className="idea-error" role="alert">
          {error}
        </p>
      )}
      <AiProcess traceKey="projects" running={busy} />
    </div>
  );
}

// ---- Files ----
const FILE_GROUPS: [string, string, string][] = [
  ["repo", "Repository instructions", "Loaded by agents at the start of each session."],
  ["topic", "Topics", "Read on demand, when AGENTS.md points to them."],
  ["skill", "Skills", "Loaded when a task needs the skill."],
  ["user", "Your own files", "On this computer only: your personal instructions and memory."],
];
const groupOf = (f: any) => (f.scope === "user" ? "user" : f.kind === "topic" ? "topic" : f.kind === "skill" ? "skill" : "repo");
const ALL_AGENTS = AGENTS.length - 1; // Gemini reads GEMINI.md only

function Readers({ f }: { f: any }) {
  if (f.kind === "topic") return f.linked ? <span className="badge running">On demand</span> : <span className="badge waiting">Not linked</span>;
  if (!f.agents?.length) return <span className="muted">No agent</span>;
  if (f.agents.length >= ALL_AGENTS) return <span className="badge">All agents</span>;
  return (
    <>
      {f.agents.map((a: string) => (
        <span key={a} className="badge">
          {AGENT[a] || a}
        </span>
      ))}
    </>
  );
}

function FileGroup({ name, note, files, startOpen }: { name: string; note: string; files: any[]; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const tokens = files.reduce((n, f) => n + (f.tokens || 0), 0);
  const unlinked = files.filter((f) => f.kind === "topic" && !f.linked).length;
  const panel = "files-" + name.replace(/\W+/g, "-").toLowerCase();
  return (
    <li className="problem-group">
      <div className="problem-group-head">
        <button type="button" className="problem-toggle" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
          <ChevronRight size={14} className="problem-chev rtl-flip" aria-hidden="true" />
          <b>{name}</b>
          <span className="muted">
            {plural(files.length, "file")} · ≈ {tokenText(tokens)} tokens
          </span>
          {unlinked > 0 && <span className="badge waiting">{unlinked} not linked</span>}
        </button>
      </div>
      {open && (
        <div id={panel}>
          <p className="muted small-print files-note">{note}</p>
          <ul className="file-rows">
            {files.map((f) => (
              <li key={f.scope + f.rel}>
                <div className="file-row">
                  <span className="file-name" dir="ltr" title={f.rel}>
                    {f.rel}
                  </span>
                  <span className="file-readers">
                    <Readers f={f} />
                    {f.pointer && <span className="badge">Pointer</span>}
                    {f.personal && (
                      <span className="badge" title="Not sent to AI">
                        Personal
                      </span>
                    )}
                  </span>
                  <span className="num muted">≈ {tokenText(f.tokens)}</span>
                  <span className="muted file-date">{f.mtime ? shortDay(new Date(f.mtime).getTime()) : ""}</span>
                </div>
                {f.kind === "topic" && !f.linked && (
                  <Change action="link" params={{ topic: f.rel.slice("docs/agents/".length, -3) }} label="Link from AGENTS.md" target={`link to ${f.rel}`} />
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

export function FilesTab({ kn, setUp }: { kn: Knowledge; setUp: () => void }) {
  if (!kn.data) return <LoadState error={kn.k.error} reload={kn.k.reload} text="Reading project…" />;
  const files = kn.files;
  const data = kn.data;
  const readers = AGENTS.filter(([a]) => (data.totals?.[a] || 0) > 0);
  return (
    <div className="projects-stack">
      {kn.k.error && <LoadState error={kn.k.error} reload={kn.k.reload} text="" />}
      <Panel title="Instruction files" aria-label="Instruction files">
        {readers.length > 0 && (
          <p className="files-totals">
            <span className="muted">Read per session:</span>
            {readers.map(([a, name]) => (
              <span key={a}>
                {name} <b>≈ {tokenText(data.totals[a])}</b>
              </span>
            ))}
          </p>
        )}
        {files.length ? (
          <ul className="problem-groups">
            {FILE_GROUPS.map(([key, name, note]) => {
              const list = files.filter((f: any) => groupOf(f) === key);
              return list.length ? <FileGroup key={key} name={name} note={note} files={list} startOpen={key !== "skill" && key !== "user"} /> : null;
            })}
          </ul>
        ) : (
          <p className="empty-line">
            No instruction files found.{" "}
            <button type="button" className="small" onClick={setUp}>
              Set up shared knowledge
            </button>
          </p>
        )}
      </Panel>
    </div>
  );
}

// ---- Shared knowledge ----
const POINTER: Record<string, string> = { pointer: "Pointer", own: "Has own content", missing: "Missing" };
const TOPIC = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function PointerRow({ agent, status }: { agent: "claude" | "gemini"; status: string }) {
  const [move, setMove] = useState(true);
  const file = agent === "claude" ? "CLAUDE.md" : "GEMINI.md";
  const ok = status === "pointer";
  return (
    <li className="pointer-row">
      <p className="projects-status">
        {ok ? <Check size={14} className="ok-text" aria-hidden="true" /> : <X size={14} className="warn-text" aria-hidden="true" />}
        <code dir="ltr">{file}</code>
        <span className="muted">{ok ? "points to AGENTS.md" : status === "own" ? "has its own instructions" : "is missing"}</span>
      </p>
      {!ok && (
        <div className="pointer-fix">
          {status === "own" && (
            <label className="projects-check">
              <input type="checkbox" checked={move} onChange={(e) => setMove(e.target.checked)} /> Move it into AGENTS.md
            </label>
          )}
          <Change action="pointer" params={{ agent, move: status === "own" && move }} label={`Make ${file} a pointer`} target={`${file} pointer`} />
        </div>
      )}
    </li>
  );
}

function NewTopic({ topics }: { topics: string[] }) {
  const [topic, setTopic] = useState("");
  const [text, setText] = useState("");
  const invalid = !!topic && !TOPIC.test(topic);
  const exists = topics.includes(topic);
  return (
    <div className="projects-form">
      <div className="projects-field">
        <label htmlFor="topic-name">Topic</label>
        <div>
          <input id="topic-name" dir="ltr" value={topic} aria-invalid={invalid || exists} aria-describedby="topic-help" onChange={(e) => setTopic(e.target.value)} />
          <small id="topic-help" className={invalid || exists ? "idea-error" : "muted"}>
            {exists ? "That topic already exists." : "Lowercase letters, numbers and hyphens."}
          </small>
        </div>
      </div>
      <div className="projects-field">
        <label htmlFor="topic-text">First notes (optional)</label>
        <textarea id="topic-text" rows={3} maxLength={4096} dir="auto" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <Change
        action="topic"
        params={{ topic, text: text.trim() || undefined }}
        label={
          <>
            Create <bdi dir="ltr">docs/agents/{topic || "<topic>"}.md</bdi>
          </>
        }
        target={`docs/agents/${topic}.md`}
        disabled={!topic || invalid || exists}
      />
    </div>
  );
}

function PromoteForm({ item, destinations }: { item: any; destinations: string[] }) {
  const [text, setText] = useState(item.text);
  const [dest, setDest] = useState(destinations[0] || "AGENTS.md");
  const [read, setRead] = useState(false);
  // Changing the text means reading it again.
  useEffect(() => setRead(false), [text]);
  const id = "promote-" + item.id;
  return (
    <div className="projects-promote">
      <label htmlFor={id}>Text</label>
      <textarea id={id} rows={3} maxLength={4096} dir="auto" value={text} onChange={(e) => setText(e.target.value)} />
      <label htmlFor={id + "-dest"}>Destination</label>
      <select id={id + "-dest"} dir="ltr" value={dest} onChange={(e) => setDest(e.target.value)}>
        {destinations.map((d) => (
          <option key={d}>{d}</option>
        ))}
      </select>
      <Change
        action="promote"
        params={{ itemId: item.id, text: text.trim(), dest }}
        label="Preview"
        target={`note in ${dest}`}
        disabled={!text.trim()}
        extra={item.personal ? { confirm: read } : undefined}
        blocked={item.personal && !read}
        confirm={
          item.personal && (
            <label className="projects-check">
              <input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} /> I've read this text. It goes into the repository and becomes public to anyone with access once pushed.
            </label>
          )
        }
      />
    </div>
  );
}

const baseName = (p: string) => String(p || "").split(/[\\/]/).pop() || p;

function Promotable({ item, destinations }: { item: any; destinations: string[] }) {
  const [open, setOpen] = useState(false);
  const panel = "promote-row-" + item.id;
  return (
    <li className="promote-row">
      <div className="promote-line">
        <span className="promote-text">
          <span className="promote-meta">
            {item.source === "learned" ? "Learned rule" : "Memory"} · <bdi dir="ltr">{baseName(item.origin)}</bdi>
            {item.personal && <span className="badge waiting">Personal</span>}
          </span>
          <span className="promote-first" dir="auto" title={item.text}>
            {item.text}
          </span>
        </span>
        <button type="button" className="ghost small" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
          {open ? "Close" : "Promote…"}
        </button>
      </div>
      {open && (
        <div id={panel}>
          <PromoteForm item={item} destinations={destinations} />
        </div>
      )}
    </li>
  );
}

const PROMOTE_PAGE = 10;

export function SharedTab() {
  const { id } = useContext(ProjectContext);
  const s = useGet("/projects/shared?id=" + encodeURIComponent(id));
  const [showFiles, setShowFiles] = useState(false);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
  const [source, setSource] = useState("");
  const [limit, setLimit] = useState(PROMOTE_PAGE);
  const data: any = s.data;
  if (!data) return <LoadState error={s.error} reload={s.reload} text="Reading project…" />;
  const promotable: any[] = data.promotable || [];
  const sources: any[] = data.sources || [];
  const needle = q.trim().toLowerCase();
  const shown = promotable.filter((x) => (!source || x.source === source) && (!needle || [x.text, x.origin].some((t) => String(t || "").toLowerCase().includes(needle))));
  const learned = promotable.filter((x) => x.source === "learned").length;
  return (
    <div className="projects-stack">
      {s.error && <LoadState error={s.error} reload={s.reload} text="" />}
      <Panel title="Shared files" aria-label="Shared files">
        <p className="files-totals">
          {sources.length ? (
            <>
              <span>
                <b>{plural(sources.length, "shared file")}</b> · ≈ {tokenText(sources.reduce((n, f) => n + (f.tokens || 0), 0))} tokens
              </span>
              <button type="button" className="link small" aria-expanded={showFiles} aria-controls="shared-sources" onClick={() => setShowFiles(!showFiles)}>
                {showFiles ? "Hide files" : "Show files"}
              </button>
            </>
          ) : (
            <span className="muted">No shared files yet.</span>
          )}
        </p>
        {showFiles && (
          <ul className="projects-sources" id="shared-sources">
            {sources.map((f: any) => (
              <li key={f.rel}>
                <code dir="ltr">{f.rel}</code>
                <span className="muted">≈ {tokenText(f.tokens)} tokens</span>
              </li>
            ))}
          </ul>
        )}
        <ul className="projects-pointers" aria-label="Agent files">
          {(["claude", "gemini"] as const).map((a) => (
            <PointerRow key={a} agent={a} status={data.pointers?.[a] || "missing"} />
          ))}
        </ul>
        <div className="projects-actions">
          <button type="button" className="ghost small" aria-expanded={adding} aria-controls="new-topic" onClick={() => setAdding(!adding)}>
            <Plus size={14} aria-hidden="true" /> New topic
          </button>
        </div>
        {adding && (
          <div id="new-topic" className="new-topic">
            <NewTopic topics={data.topics || []} />
          </div>
        )}
      </Panel>
      <Panel title="Promote to the repository" summary={promotable.length ? plural(promotable.length, "note") : undefined} aria-label="Promote to the repository">
        {promotable.length ? (
          <>
            <p className="muted small-print">Notes from your memory and learned rules that could help everyone working in this repository. Open one to edit it, pick where it goes, and preview.</p>
            <div className="problem-tools" role="search" aria-label="Filter notes">
              <input type="search" aria-label="Search notes" placeholder="Search notes…" value={q} onChange={(e) => (setQ(e.target.value), setLimit(PROMOTE_PAGE))} />
              {learned > 0 && learned < promotable.length && (
                <select aria-label="Source" value={source} onChange={(e) => (setSource(e.target.value), setLimit(PROMOTE_PAGE))}>
                  <option value="">All notes</option>
                  <option value="memory">Memory ({promotable.length - learned})</option>
                  <option value="learned">Learned rules ({learned})</option>
                </select>
              )}
            </div>
            <p className="muted small-print" role="status">
              {needle || source ? `${shown.length} of ${promotable.length} shown.` : ""}
            </p>
            {shown.length ? (
              <ul className="promote-rows">
                {shown.slice(0, limit).map((item) => (
                  <Promotable key={item.id} item={item} destinations={data.destinations || []} />
                ))}
              </ul>
            ) : (
              <p className="empty-line">Nothing matches.</p>
            )}
            {shown.length > limit && (
              <button type="button" className="ghost small" onClick={() => setLimit(limit + PROMOTE_PAGE)}>
                Show {Math.min(PROMOTE_PAGE, shown.length - limit)} more ({shown.length - limit} left)
              </button>
            )}
          </>
        ) : (
          <p className="empty-line">Nothing to promote.</p>
        )}
      </Panel>
    </div>
  );
}
