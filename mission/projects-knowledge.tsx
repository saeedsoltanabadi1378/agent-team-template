import React, { useContext, useEffect, useRef, useState } from "react";
import { Copy, Loader2, Sparkles } from "lucide-react";
import { Panel, KpiTile } from "./kit";
import { AiProcess, aiName, aiSignIn, OPENCODE_NOTE } from "./apply";
import { ProviderSelect, useAiChoice } from "./skills";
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

function CopyPath({ path }: { path: string }) {
  const [state, setState] = useState("");
  return (
    <div className="projects-actions">
      <button
        type="button"
        className="ghost small"
        aria-label={"Copy path: " + path}
        onClick={() =>
          navigator.clipboard.writeText(path).then(
            () => setState("Copied"),
            () => setState("Couldn't copy"),
          )
        }
      >
        <Copy size={14} aria-hidden="true" /> Copy path
      </button>
      <span role="status" className="muted">
        {state}
      </span>
    </div>
  );
}

function Finding({ f }: { f: any }) {
  const [severity, cls] = SEVERITY[f.severity] || SEVERITY.low;
  return (
    <li className="projects-finding">
      <p className="projects-finding-head">
        <span className={"badge " + cls}>{severity}</span>
        <span className="muted">{TYPE[f.type] || f.type}</span>
        <b>{f.title}</b>
      </p>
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
      {f.sessions > 0 && <p className="muted small-print">Seen in {f.sessions === 1 ? "1 session" : f.sessions + " sessions"}.</p>}
      {f.fix ? <Change action={f.fix.action} params={f.fix.params} label="Preview fix" target={fixTarget(f)} /> : f.refs?.[0]?.rel && <CopyPath path={f.refs[0].rel} />}
    </li>
  );
}

// One AI pass over the instruction files; it only runs on request.
function AiCheck({ found }: { found: (list: any[]) => void }) {
  const { id } = useContext(ProjectContext);
  const ai = useAiChoice();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (ai.status && !ai.status.enabled) return null;
  const run = async () => {
    setBusy(true);
    setError("");
    const r = await postJson("/projects/ai", { id, provider: ai.provider });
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
        <button type="button" className="small" disabled={busy || !ai.available.length} onClick={run}>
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

const MAX_POLLS = 15;

export function KnowledgeTab({ setUp }: { setUp: () => void }) {
  const { id } = useContext(ProjectContext);
  const k = useGet("/projects/knowledge?id=" + encodeURIComponent(id));
  const [ideas, setIdeas] = useState<any[] | null>(null);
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
  if (!data) return <LoadState error={k.error} reload={k.reload} text="Reading project…" />;
  const files = [...(data.files || [])].sort((a, b) => b.tokens - a.tokens);
  const findings = [...(data.findings || []), ...(ideas || [])];
  return (
    <div className="projects-stack">
      {k.error && <LoadState error={k.error} reload={k.reload} text="" />}
      <div className="stat-bar projects-kpis" role="region" aria-label="Tokens per session">
        {AGENTS.map(([a, name]) => (
          <KpiTile key={a} label={name} value={"≈ " + tokenText(data.totals?.[a] || 0)} delta="tokens per session" />
        ))}
      </div>
      <Panel title="Instruction files" aria-label="Instruction files">
        {files.length ? (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Instruction files table">
            <table className="report-table">
              <thead>
                <tr>
                  <th scope="col">File</th>
                  <th scope="col">Read by</th>
                  <th scope="col" className="num">
                    Tokens
                  </th>
                  <th scope="col">Last changed</th>
                  <th scope="col">Kind</th>
                </tr>
              </thead>
              <tbody>
                {files.map((f) => (
                  <tr key={f.scope + f.rel}>
                    <th scope="row" dir="ltr" title={f.rel}>
                      {f.rel}
                    </th>
                    <td>
                      {f.agents?.length ? (
                        f.agents.map((a: string) => (
                          <span key={a} className="badge">
                            {AGENT[a] || a}
                          </span>
                        ))
                      ) : (
                        <span className="muted">No agent</span>
                      )}
                    </td>
                    <td className="num">{tokenText(f.tokens)}</td>
                    <td>{f.mtime ? shortDay(new Date(f.mtime).getTime()) : ""}</td>
                    <td>
                      {KIND[f.kind] || f.kind}
                      {f.pointer && <span className="badge">Pointer</span>}
                      {f.personal && (
                        <span className="badge" title="Not sent to AI">
                          Personal
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty-line">
            No instruction files found.{" "}
            <button type="button" className="small" onClick={setUp}>
              Set up shared knowledge
            </button>
          </p>
        )}
      </Panel>
      <Panel title="Problems" aria-label="Problems">
        {scanning && <p className="muted small-print">{polls.current >= MAX_POLLS ? "Session history is still being read. Reload to check again." : "Still reading sessions…"}</p>}
        {findings.length ? (
          <ul className="projects-findings">
            {findings.map((f) => (
              <Finding key={f.id} f={f} />
            ))}
          </ul>
        ) : (
          <p className="empty-line">No problems found.</p>
        )}
        <AiCheck found={setIdeas} />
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
  return (
    <li>
      <p className="projects-status">
        <code dir="ltr">{file}</code>
        <span className={"badge " + (status === "own" ? "waiting" : status === "pointer" ? "running" : "hollow")}>{POINTER[status] || status}</span>
      </p>
      {status === "own" && (
        <label className="projects-check">
          <input type="checkbox" checked={move} onChange={(e) => setMove(e.target.checked)} /> Move it into AGENTS.md
        </label>
      )}
      <Change action="pointer" params={{ agent, move: status === "own" && move }} label={`Make ${file} a pointer`} target={`${file} pointer`} disabled={status === "pointer"} />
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

function Promotable({ item, destinations }: { item: any; destinations: string[] }) {
  const [text, setText] = useState(item.text);
  const [dest, setDest] = useState(destinations[0] || "AGENTS.md");
  const [read, setRead] = useState(false);
  // Changing the text means reading it again.
  useEffect(() => setRead(false), [text]);
  const id = "promote-" + item.id;
  return (
    <li className="projects-promote">
      <p className="muted small-print">
        {item.source === "learned" ? "Learned rule" : "Memory"} · <bdi>{item.origin}</bdi>
        {item.personal && <span className="badge waiting">Personal</span>}
      </p>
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
    </li>
  );
}

export function SharedTab() {
  const { id } = useContext(ProjectContext);
  const s = useGet("/projects/shared?id=" + encodeURIComponent(id));
  const data: any = s.data;
  if (!data) return <LoadState error={s.error} reload={s.reload} text="Reading project…" />;
  const promotable: any[] = data.promotable || [];
  return (
    <div className="projects-stack">
      {s.error && <LoadState error={s.error} reload={s.reload} text="" />}
      <Panel title="Shared files" aria-label="Shared files">
        {data.sources?.length ? (
          <ul className="projects-sources">
            {data.sources.map((f: any) => (
              <li key={f.rel}>
                <code dir="ltr">{f.rel}</code>
                <span className="muted">≈ {tokenText(f.tokens)} tokens</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty-line">No shared files yet.</p>
        )}
        <ul className="projects-pointers">
          {(["claude", "gemini"] as const).map((a) => (
            <PointerRow key={a} agent={a} status={data.pointers?.[a] || "missing"} />
          ))}
        </ul>
      </Panel>
      <Panel title="New topic" aria-label="New topic">
        <NewTopic topics={data.topics || []} />
      </Panel>
      <Panel title="Promote to the repository" aria-label="Promote to the repository">
        {promotable.length ? (
          <ul className="projects-promotable">
            {promotable.map((item) => (
              <Promotable key={item.id} item={item} destinations={data.destinations || []} />
            ))}
          </ul>
        ) : (
          <p className="empty-line">Nothing to promote.</p>
        )}
      </Panel>
    </div>
  );
}
