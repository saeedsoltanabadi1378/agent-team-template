import React, { useEffect, useState } from "react";
import { Check, Loader2, Sparkles, Undo2, Wand2, BookOpen, Route, FilePlus2, Terminal, ChevronDown, Copy, CircleX, CircleCheck } from "lucide-react";
import { postJson, emitChanged, useChanged } from "./changes";
import { Markdown } from "./plan";

// "Apply" for every analysis on the page. Instructions (skill tips, sideways sessions, AI
// recommendations) become one line in a marked block of CLAUDE.md or AGENTS.md, and can be undone.

type Target = { id: string; label: string; path: string };
type Applied = Record<string, { at: number; path: string; line: string; target: string }>;

// One shared copy of GET /instructions per session scope, refreshed after any apply or undo.
const cache = new Map<string, Promise<{ targets: Target[]; applied: Applied }>>();
const load = (session = "") => {
  if (!cache.has(session))
    cache.set(
      session,
      fetch("/instructions" + (session ? "?session=" + encodeURIComponent(session) : ""))
        .then((r) => r.json())
        .catch(() => ({ targets: [], applied: {} })),
    );
  return cache.get(session)!;
};
export function useInstructions(session = "") {
  const [state, setState] = useState<{ targets: Target[]; applied: Applied } | null>(null);
  const [n, setN] = useState(0);
  useChanged((d) => {
    if (d.kind === "rule") {
      cache.clear();
      setN((x) => x + 1);
    }
  });
  useEffect(() => {
    let live = true;
    load(session).then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, [session, n]);
  return state;
}
const asLine = (text: string) => "- " + text.replace(/\s+/g, " ").trim().replace(/^[-*]\s+/, "");

export function ApplyInstruction({ text, session = "", label = "Apply…" }: { text: string; session?: string; label?: string }) {
  const [open, setOpen] = useState(false);
  // What is applied is the same everywhere; the session's project targets are looked up (a log read) only once opened.
  const state = useInstructions("");
  const scoped = useInstructions(open ? session : "");
  const [draft, setDraft] = useState(text);
  const [target, setTarget] = useState("claude");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const hits = Object.entries(state?.applied || {}).filter(([, v]) => v.line === asLine(draft) || v.line === asLine(text));
  const undo = async (id: string) => {
    setBusy(true);
    const r = await postJson("/instructions/undo", { id });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    emitChanged("rule", "apply");
  };
  if (hits.length && !open)
    return (
      <span className="applied-note">
        <Check size={14} aria-hidden="true" /> Added to {hits.map(([, v]) => v.path).join(" and ")}
        {hits.map(([id]) => (
          <button key={id} type="button" className="ghost small" disabled={busy} onClick={() => undo(id)}>
            <Undo2 size={14} aria-hidden="true" /> Undo
          </button>
        ))}
        {error && <span className="notice">{error}</span>}
      </span>
    );
  if (!open)
    return (
      <button type="button" className="ghost small" title="Add this as an instruction your agents read" onClick={() => setOpen(true)}>
        <Wand2 size={14} aria-hidden="true" /> {label}
      </button>
    );
  const apply = async () => {
    setBusy(true);
    setError("");
    const r = await postJson("/instructions/apply", { text: draft, target, session: session || undefined });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setOpen(false);
    emitChanged("rule", "apply");
  };
  return (
    <div className="apply-box">
      <label>
        Instruction
        <textarea rows={2} maxLength={300} value={draft} onChange={(e) => setDraft(e.target.value)} />
      </label>
      <label>
        Add it to
        <select value={target} onChange={(e) => setTarget(e.target.value)}>
          {(scoped?.targets || []).map((t) => (
            <option key={t.id} value={t.id}>
              {t.label} ({t.path})
            </option>
          ))}
        </select>
      </label>
      <div className="tip-actions">
        <button type="button" className="small approve" disabled={busy || draft.trim().length < 4} onClick={apply}>
          {busy ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Apply
        </button>
        <button type="button" className="ghost small" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {error && <p className="notice">{error}</p>}
    </div>
  );
}

// ---- the process of an AI run: steps, command, prompt, thinking, answer, checks ----
// Polls GET /ai/trace while the run is going, then shows the finished run until the next one.
// Also keeps polling a run that was already going when the page loaded.
function useTrace(traceKey: string, running: boolean) {
  const [trace, setTrace] = useState<any>(null);
  const going = running || trace?.status === "running";
  useEffect(() => {
    let live = true;
    const get = () =>
      fetch("/ai/trace?key=" + encodeURIComponent(traceKey))
        .then((r) => r.json())
        .then((d) => live && setTrace(d.trace || null), () => {});
    get();
    if (!going) return () => void (live = false);
    const t = setInterval(get, 700);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [traceKey, going]);
  return trace;
}
const secs = (ms: number) => (ms < 0 ? 0 : ms / 1000).toFixed(1) + " s";
const chars = (s: string) => s.length.toLocaleString() + " characters";

function Block({ title, text, open: start = false, live = false, empty }: { title: string; text: string; open?: boolean; live?: boolean; empty?: string }) {
  const [open, setOpen] = useState(start);
  const [copied, setCopied] = useState(false);
  const ref = React.useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (live && open && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [text, live, open]);
  return (
    <div className="trace-block">
      <div className="trace-block-head">
        <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronDown size={13} className={open ? "turn" : ""} aria-hidden="true" /> {title}
        </button>
        <small className="muted">{text ? chars(text) : empty || "empty"}</small>
        {text && (
          <button
            type="button"
            className="icon"
            aria-label={"Copy " + title.toLowerCase()}
            title="Copy"
            onClick={() =>
              navigator.clipboard?.writeText(text).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              })
            }
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
        )}
      </div>
      {open && text && (
        <pre ref={ref} className="trace-pre" dir="ltr">
          {text}
        </pre>
      )}
    </div>
  );
}

export function AiProcess({ traceKey, running }: { traceKey: string; running: boolean }) {
  const trace = useTrace(traceKey, running);
  const [open, setOpen] = useState(false);
  const active = trace?.status === "running";
  useEffect(() => {
    if (active) setOpen(true);
  }, [active]);
  if (!trace) return null;
  const t0 = trace.startedAt;
  const elapsed = (trace.endedAt || trace.now || Date.now()) - t0;
  const provider = aiName(trace.provider === "codex" || trace.provider === "opencode" ? trace.provider : "claude");
  return (
    <div className={"ai-process" + (active ? " active" : "")}>
      <button type="button" className="ai-process-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Terminal size={14} aria-hidden="true" />
        <b>{active ? "Working…" : "How this was made"}</b>
        <span className="muted">
          {provider}
          {trace.model ? ` · ${trace.model}` : ""} · {secs(elapsed)}
          {trace.status === "error" ? " · failed" : ""}
          {!active && trace.endedAt ? ` · ${ago(trace.endedAt)}` : ""}
        </span>
        <ChevronDown size={14} className={open ? "turn" : ""} aria-hidden="true" />
      </button>
      {open && (
        <div className="ai-process-body">
          <ol className="trace-steps">
            {trace.steps.map((s: any, i: number) => (
              <li key={i} className={s.label === "Failed" ? "bad" : ""}>
                <time>+{secs(s.t - t0)}</time>
                <span>
                  {s.label}
                  {s.detail && <small className="muted"> · {s.detail}</small>}
                </span>
              </li>
            ))}
            {active && (
              <li className="now">
                <time>+{secs(elapsed)}</time>
                <span>
                  <Loader2 size={12} className="spin" aria-hidden="true" /> {trace.command ? (trace.answer || trace.thinking ? "Model is writing…" : "Waiting for the model…") : "Preparing…"}
                </span>
              </li>
            )}
          </ol>
          {trace.command && (
            <div className="trace-cmd">
              <code dir="ltr">{trace.command}</code>
              <small className="muted">
                Runs in {trace.cwd}, with no tools, MCP servers or session saving
                {trace.envRemoved?.length ? `; removed from its environment: ${trace.envRemoved.join(", ")}` : ""}.
              </small>
            </div>
          )}
          {trace.prompt && <Block title="Prompt sent" text={trace.prompt} />}
          {(trace.thinking || active) && <Block title="Model thinking" text={trace.thinking} live={active} open={active} empty={active ? "none yet" : "none shared"} />}
          <Block title="Model answer" text={trace.answer} live={active} open={active || !!trace.error} empty={active ? "nothing yet" : "no answer"} />
          {trace.result && (
            <div className="trace-checks">
              <b>Checks</b>
              <ul>
                {trace.result.kept.map((k: any, i: number) => (
                  <li key={"k" + i} className="kept">
                    <CircleCheck size={13} aria-hidden="true" /> {k.title} <small className="muted">({k.type}) kept</small>
                  </li>
                ))}
                {trace.result.dropped.map((d: any, i: number) => (
                  <li key={"d" + i} className="dropped">
                    <CircleX size={13} aria-hidden="true" /> {d.title} <small className="muted">dropped: {d.reason}</small>
                  </li>
                ))}
                {!trace.result.kept.length && !trace.result.dropped.length && <li className="muted">The model suggested nothing.</li>}
              </ul>
            </div>
          )}
          {trace.error && <p className="notice">{trace.error}</p>}
          {trace.exit && (
            <p className="muted small-print">
              Exit code {trace.exit.code} after {secs(trace.exit.ms)}.
            </p>
          )}
          <Block title="Raw CLI output" text={trace.raw} empty="none" />
          {trace.stderr && <Block title="CLI messages (stderr)" text={trace.stderr} />}
        </div>
      )}
    </div>
  );
}

// ---- which local CLI runs an AI analysis ----
export const AI_NAMES: Record<string, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" };
export const aiName = (id: string) => AI_NAMES[id] || id;
// How to sign in, per CLI: OpenCode keeps a key per model provider.
export const aiSignIn = (id: string) =>
  id === "opencode" ? "The OpenCode CLI has no key for its model provider. Run `opencode auth login` in a terminal." : `The ${id} CLI isn't signed in. Run \`${id}\` in a terminal and sign in.`;
// OpenCode sends the summary to a third-party model (NVIDIA's free tier by default).
export const OPENCODE_NOTE = "OpenCode sends the summary to a third-party model (the OpenCode model in Routing, NVIDIA by default).";

export function useAiProviders() {
  const [status, setStatus] = useState<{ enabled: boolean; providers: { id: string; available: boolean }[] } | null>(null);
  useEffect(() => {
    fetch("/hints/ai/status")
      .then((r) => r.json())
      .then(setStatus, () => setStatus({ enabled: false, providers: [] }));
  }, []);
  return status;
}
const aiError = (r: { status: number; body: any; error: string }, provider: string) =>
  r.body?.code === "auth"
    ? aiSignIn(provider)
    : r.body?.code === "missing-cli"
      ? `The ${provider} CLI wasn't found on this computer.`
      : r.status === 409 && r.body?.code === "busy"
        ? "Another AI request is still running. Try again in a moment."
        : r.status === 504
          ? "The CLI took too long to answer. Try again."
          : r.error;

function ProviderPick({ status, provider, setProvider }: { status: any; provider: string; setProvider: (p: string) => void }) {
  const list = (status?.providers || []).filter((p: any) => p.available);
  if (list.length < 2) return null;
  return (
    <span className="seg" role="group" aria-label="Analyze with">
      {list.map((p: any) => (
        <button key={p.id} type="button" aria-pressed={provider === p.id} onClick={() => setProvider(p.id)}>
          {aiName(p.id)}
        </button>
      ))}
    </span>
  );
}
const firstAvailable = (status: any) => status?.providers?.find((p: any) => p.available)?.id || "claude";
const ago = (t: number) => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

// ---- Report: analyze the last N days of sessions; every recommendation can be applied ----
const KIND: Record<string, [string, any]> = { rule: ["Rule", BookOpen], skill: ["New skill", FilePlus2], route: ["Advisor route", Route] };
const hostLabel = (h: string) => (h === "both" ? "Claude Code and Codex" : h === "codex" ? "Codex (AGENTS.md)" : "Claude Code (CLAUDE.md)");

function Recommendation({ it, apply, undo, busy }: { it: any; apply: (id: string) => void; undo: (id: string) => void; busy: string }) {
  const a = it.action;
  const [kind, Icon] = KIND[a.type] || ["Change", Wand2];
  const [show, setShow] = useState(false);
  const working = busy === it.id;
  return (
    <li className="tip info">
      <i className="tip-dot" aria-hidden="true" />
      <div className="tip-main">
        <b>{it.title}</b>
        {it.why && <p>{it.why}</p>}
        <p className="tip-evidence">
          <span>
            <Icon size={12} aria-hidden="true" /> {kind}
          </span>
          {a.type === "rule" && <span>{hostLabel(a.host)}</span>}
          {a.type === "skill" && <span>{a.name}</span>}
          {a.type === "route" && <span>{a.role}</span>}
        </p>
        {a.type === "rule" && <pre className="fix-preview">{"+ - " + a.text}</pre>}
        {a.type === "route" && (
          <pre className="fix-preview">
            {a.chain ? `+ ${a.role}: ${a.chain.map((s: any) => s.provider + (s.model ? ` (${s.model})` : "")).join(" → ")}\n` : ""}
            {a.small ? `+ ${a.role} small tasks: ${a.small}` : ""}
          </pre>
        )}
        {a.type === "skill" && (
          <>
            <p className="muted">{a.description}</p>
            {show && <Markdown text={a.body} />}
          </>
        )}
        <div className="tip-actions">
          {it.applied ? (
            <>
              <span className="applied-note">
                <Check size={14} aria-hidden="true" /> Applied {it.applied.paths ? "to " + it.applied.paths.join(" and ") : it.applied.path ? "at " + it.applied.path : ""}
              </span>
              {a.type !== "skill" && (
                <button type="button" className="ghost small" disabled={!!busy} onClick={() => undo(it.id)}>
                  {working ? <Loader2 size={14} className="spin" /> : <Undo2 size={14} />} Undo
                </button>
              )}
            </>
          ) : (
            <button type="button" className="small approve" disabled={!!busy} onClick={() => apply(it.id)}>
              {working ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Apply
            </button>
          )}
          {a.type === "skill" && (
            <button type="button" className="ghost small" aria-expanded={show} onClick={() => setShow(!show)}>
              {show ? "Hide instructions" : "Show instructions"}
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

export function AiAnalysis({ days }: { days: number }) {
  const status = useAiProviders();
  const [provider, setProvider] = useState("");
  const [data, setData] = useState<any>(null);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    fetch("/analysis")
      .then((r) => r.json())
      .then((d) => setData(d.analysis || null), () => {});
  }, []);
  useChanged((d) => d.kind === "rule" && d.from !== "analysis" && fetch("/analysis").then((r) => r.json()).then((x) => setData(x.analysis || null), () => {}));
  if (!status || !status.enabled) return null;
  const chosen = provider || firstAvailable(status);
  const none = !status.providers.some((p) => p.available);
  const run = async () => {
    setRunning(true);
    setError("");
    const r = await postJson("/analysis/run", { provider: chosen, days });
    setRunning(false);
    if (!r.ok) return setError(aiError(r, chosen));
    setData(r.body.analysis);
  };
  const act = (path: string) => async (id: string) => {
    setBusy(id);
    setError("");
    const r = await postJson(path, { id });
    setBusy("");
    if (!r.ok) return setError(r.error);
    setData(r.body.analysis);
    const it = r.body.analysis?.items?.find((x: any) => x.id === id);
    if (it) emitChanged(it.action.type === "route" ? "route" : it.action.type === "skill" ? "skill" : "rule", "analysis");
  };
  return (
    <section className="card ai-analysis" aria-label="AI analysis">
      <h2 className="card-title">
        <Sparkles size={16} aria-hidden="true" /> Analyze with AI <small>{data?.items?.length || ""}</small>
        <span className="filters-inline">
          <ProviderPick status={status} provider={chosen} setProvider={setProvider} />
          <button type="button" className="small" disabled={running || none} onClick={run}>
            {running ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {data ? "Analyze again" : `Analyze last ${days} days`}
          </button>
        </span>
      </h2>
      <p className="muted small-print">
        {none
          ? "Install and sign in to the Claude Code, Codex or OpenCode CLI to use this."
          : "Your local Claude Code, Codex or OpenCode CLI reviews this window's numbers (outcomes, models, skills, advisor routes; no titles, messages, paths or commands) and recommends changes. Each one can be applied to CLAUDE.md / AGENTS.md, your skills or your advisor routes, and undone."}
        {!none && chosen === "opencode" && " " + OPENCODE_NOTE}
        {running && " This can take a minute or two."}
      </p>
      {error && <p className="notice">{error}</p>}
      <AiProcess traceKey="sessions" running={running} />
      {data && (
        <>
          <p className="muted small-print">
            {data.items.length ? "" : "No changes recommended. "}From {aiName(data.provider === "codex" || data.provider === "opencode" ? data.provider : "claude")}
            {data.model ? ` (${data.model})` : ""} on {ago(data.at)}, last {data.days} days.
          </p>
          {data.items.length > 0 && (
            <ul className="tip-list">
              {data.items.map((it: any) => (
                <Recommendation key={it.id} it={it} busy={busy} apply={act("/analysis/apply")} undo={act("/analysis/undo")} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

// ---- Skill page: review one skill with AI and apply the rewrite ----
export function SkillReview({ id, template }: { id: string; template?: boolean }) {
  const status = useAiProviders();
  const [provider, setProvider] = useState("");
  const [review, setReview] = useState<any>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [show, setShow] = useState(false);
  useEffect(() => {
    setReview(null);
    setError("");
    fetch("/skills/review?id=" + encodeURIComponent(id))
      .then((r) => r.json())
      .then((d) => setReview(d.review || null), () => {});
  }, [id]);
  if (!status || !status.enabled) return null;
  const chosen = provider || firstAvailable(status);
  const none = !status.providers.some((p) => p.available);
  const call = async (path: string, payload: any, what: string) => {
    setBusy(what);
    setError("");
    const r = await postJson(path, payload);
    setBusy("");
    if (!r.ok) return setError(path === "/skills/review" ? aiError(r, chosen) : r.error);
    setReview(r.body.review);
    if (path !== "/skills/review") emitChanged("skill", "review");
  };
  return (
    <section className="card skill-review" aria-label="Review with AI">
      <h2 className="card-title">
        <Wand2 size={16} aria-hidden="true" /> Review with AI
        <span className="filters-inline">
          <ProviderPick status={status} provider={chosen} setProvider={setProvider} />
          <button type="button" className="small" disabled={!!busy || none} onClick={() => call("/skills/review", { id, provider: chosen }, "review")}>
            {busy === "review" ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {review ? "Review again" : "Review"}
          </button>
        </span>
      </h2>
      <p className="muted small-print">
        Sends this skill's SKILL.md and its usage counts to your local CLI and asks for a clearer description and instructions. Nothing changes until you apply it.
        {template && " This skill comes from the agent-team template, so applying edits that copy."}
        {!none && chosen === "opencode" && " OpenCode sends the whole SKILL.md and its counts to a third-party model (the OpenCode model in Routing, NVIDIA by default)."}
      </p>
      {error && <p className="notice">{error}</p>}
      <AiProcess traceKey={"skill-review:" + id} running={busy === "review"} />
      {review && (
        <>
          {review.why && <p>{review.why}</p>}
          <pre className="fix-preview">
            <span className="del">- description: {review.before?.description || "(none)"}</span>
            {"\n"}
            <span className="ins">+ description: {review.description}</span>
          </pre>
          <button type="button" className="link" aria-expanded={show} onClick={() => setShow(!show)}>
            {show ? "Hide new instructions" : "Show new instructions"}
          </button>
          {show && <Markdown text={review.body} />}
          <div className="tip-actions">
            {review.applied ? (
              <>
                <span className="applied-note">
                  <Check size={14} aria-hidden="true" /> Applied {ago(review.applied.at)}
                </span>
                <button type="button" className="ghost small" disabled={!!busy} onClick={() => call("/skills/review/undo", { id }, "undo")}>
                  {busy === "undo" ? <Loader2 size={14} className="spin" /> : <Undo2 size={14} />} Undo
                </button>
              </>
            ) : (
              <button type="button" className="small approve" disabled={!!busy} onClick={() => call("/skills/review/apply", { id }, "apply")}>
                {busy === "apply" ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Apply to SKILL.md
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
