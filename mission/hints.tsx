import React, { useEffect, useId, useRef, useState } from "react";
import { Sparkles, TriangleAlert, Info, Clock, X, RotateCcw, ArrowRight, Loader2, Copy, Check, Plus } from "lucide-react";

type Hint = {
  id: string;
  rule: string;
  level: "warn" | "info";
  skill: string | null;
  title: string;
  detail: string;
  instruction?: string;
  evidence?: { label: string; n: number }[];
  sessions?: { key: string; title?: string; source?: string }[];
  sessionCount?: number;
};

const STORE = "mission.hints";
const OPT_IN = "mission.aiHints";
const WEEK = 7 * 86400000;
const PROVIDERS: Record<string, string> = { claude: "Claude CLI", codex: "Codex CLI" };

// `code` spans inside hints.
const rich = (s: string) =>
  (s || "").split(/(`[^`]+`)/).map((p, i) => (p.startsWith("`") ? <code key={i}>{p.slice(1, -1)}</code> : p));

// id -> hidden until (timestamp), or 0 for dismissed for good.
function loadStore(): Record<string, number> {
  try {
    const d = JSON.parse(localStorage.getItem(STORE) || "{}");
    return d && typeof d === "object" ? d : {};
  } catch {
    return {};
  }
}

function useHintStore() {
  const [store, setStore] = useState(loadStore);
  const hidden = (id: string) => store[id] === 0 || store[id] > Date.now();
  const set = (id: string, until: number | null) => {
    const next = { ...store };
    delete next[id];
    if (until !== null) next[id] = until;
    // Neither view knows every id, so only expired snoozes are stale for sure; the cap bounds the rest.
    const kept = Object.fromEntries(
      Object.entries(next)
        .filter(([, v]) => v === 0 || v > Date.now())
        .slice(-500),
    );
    setStore(kept);
    try {
      localStorage.setItem(STORE, JSON.stringify(kept));
    } catch {}
  };
  return { hidden, set };
}
type Store = ReturnType<typeof useHintStore>;

function SkillChip({ name, open }: { name: string; open?: (id: string) => void }) {
  return open ? (
    <button type="button" className="skill-chip hint-skill" title={"Open " + name} onClick={() => open(name)}>
      {name}
    </button>
  ) : (
    <code className="skill-chip">{name}</code>
  );
}

// Without `compact` the caller already shows the text, so only a failure needs words.
function CopyButton({ text, compact, label }: { text: string; compact?: boolean; label?: string }) {
  const [state, setState] = useState<"" | "copied" | "failed">("");
  const timer = useRef<any>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
      timer.current = setTimeout(() => setState(""), 2000);
    } catch {
      setState("failed");
    }
  };
  const Icon = state === "copied" ? Check : Copy;
  return (
    <>
      <button type="button" className="ghost small hint-copy" aria-label={label || "Copy instruction"} title={compact ? text : "Copy instruction"} onClick={copy}>
        <Icon size={14} aria-hidden="true" />
        {!compact && (state === "copied" ? "Copied" : "Copy")}
      </button>
      <span className="sr-only" aria-live="polite">
        {state === "copied" ? "Copied" : ""}
      </span>
      {state === "failed" && (
        <span className="hint-copy-failed" role="alert">
          Copy failed — select the text
          {compact && <code className="hint-instruction-text">{text}</code>}
        </span>
      )}
    </>
  );
}

// The server sends at most 10 session links but the true total in sessionCount.
function sessionLabel(h: Hint) {
  const shown = h.sessions?.length || 0;
  const total = Math.max(h.sessionCount ?? shown, shown);
  const noun = total === 1 ? "session" : "sessions";
  return total > shown ? `${total} ${noun} (latest ${shown})` : `${total} ${noun}`;
}

function SessionLinks({ label, sessions, openSession }: { label: string; sessions: NonNullable<Hint["sessions"]>; openSession: (k: string) => void }) {
  if (!sessions.length) return null;
  return (
    <details className="hint-sessions">
      <summary>{label}</summary>
      <ul>
        {sessions.map((s) => (
          <li key={s.key}>
            <button type="button" className="link" onClick={() => openSession(s.key)}>
              {s.title || "Session " + s.key.slice(-8)}
            </button>{" "}
            <small className="muted">{s.source}</small>
          </li>
        ))}
      </ul>
    </details>
  );
}

function HintItem({
  hint: h,
  store,
  openSkill,
  openSession,
  note,
}: {
  hint: Hint;
  store: Store;
  openSkill?: (id: string) => void;
  openSession?: (k: string) => void;
  note?: string;
}) {
  const off = store.hidden(h.id);
  const warn = h.level === "warn";
  const Icon = warn ? TriangleAlert : Info;
  const ai = h.rule === "ai";
  return (
    <li className={"finding hint-item " + (warn ? "warn" : "info") + (ai ? " ai-hint" : "") + (off ? " dismissed" : "")}>
      <Icon size={16} aria-hidden="true" />
      <div className="hint-body">
        <p className="finding-head">
          <span className="sr-only">{warn ? "Warning" : "Info"}: </span>
          <b>{h.title}</b>
          {h.skill && <SkillChip name={h.skill} open={openSkill} />}
          {ai && (
            <span className="hint-ai-tag">
              <Sparkles size={12} aria-hidden="true" /> AI suggestion
            </span>
          )}
          {note && <small className="muted">{note}</small>}
        </p>
        <p className="finding-detail">{rich(h.detail)}</p>
        {h.instruction && (
          <div className="hint-instruction">
            <code className="hint-instruction-text">{h.instruction}</code>
            <CopyButton key={h.instruction} text={h.instruction} />
          </div>
        )}
        {!!h.evidence?.length && (
          <p className="finding-evidence">
            {h.evidence.map((e) => (
              <span key={e.label} className="badge">
                {e.label}: {e.n}
              </span>
            ))}
          </p>
        )}
        {openSession && h.sessions && (
          <SessionLinks label={sessionLabel(h)} sessions={h.sessions} openSession={openSession} />
        )}
      </div>
      <span className="att-actions">
        {off ? (
          <button type="button" className="ghost small" aria-label="Restore hint" title="Restore hint" onClick={() => store.set(h.id, null)}>
            <RotateCcw size={14} aria-hidden="true" />
          </button>
        ) : (
          <>
            <button type="button" className="ghost small" aria-label="Snooze for 7 days" title="Snooze for 7 days" onClick={() => store.set(h.id, Date.now() + WEEK)}>
              <Clock size={14} aria-hidden="true" />
            </button>
            <button type="button" className="ghost small" aria-label="Dismiss hint" title="Dismiss hint" onClick={() => store.set(h.id, 0)}>
              <X size={14} aria-hidden="true" />
            </button>
          </>
        )}
      </span>
    </li>
  );
}

function DismissedToggle({ n, shown, toggle }: { n: number; shown: boolean; toggle: () => void }) {
  if (!n) return null;
  return (
    <button type="button" className="link hint-toggle" aria-expanded={shown} onClick={toggle}>
      {shown ? "Hide dismissed" : `Show dismissed (${n})`}
    </button>
  );
}

/* AI hints. Runs live outside the component so a result survives tab and session switches. */
type Run = { running?: boolean; start?: number; error?: string; items?: Hint[]; provider?: string; model?: string };
const runs = new Map<string, Run>();
const listeners = new Set<() => void>();
const setRun = (session: string, run: Run) => {
  runs.set(session, run);
  listeners.forEach((f) => f());
};

function aiError(status: number, body: any) {
  if (status === 403) return "AI hints are disabled or the request was blocked by the local server.";
  if (status === 409) return "Another AI request is already running. Try again when it finishes.";
  if (status === 504) return "The AI request timed out after 120 s.";
  if (status === 502) {
    if (body?.code === "missing-cli") return "That CLI was not found on this machine.";
    if (body?.code === "auth") return "The CLI is not signed in. Sign in from a terminal, then try again.";
    if (body?.code === "bad-output") return "The AI reply could not be read. Try again.";
  }
  return body?.error || `AI request failed (${status}).`;
}

async function askAi(session: string, provider: string) {
  setRun(session, { running: true, start: Date.now() });
  try {
    const r = await fetch("/hints/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session, provider }),
    });
    const body = await r.json().catch(() => null);
    if (r.ok && Array.isArray(body?.items)) setRun(session, { items: body.items, provider: body.provider, model: body.model });
    else setRun(session, { error: aiError(r.status, body) });
  } catch {
    setRun(session, { error: "Could not reach the local server." });
  }
}

function AiHints({ session, store, openSkill }: { session: string; store: Store; openSkill: (id: string) => void }) {
  const [status, setStatus] = useState<any>(null);
  const [optedIn, setOptedIn] = useState(() => {
    try {
      return localStorage.getItem(OPT_IN) === "1";
    } catch {
      return false;
    }
  });
  const [chosen, choose] = useState("");
  const [, redraw] = useState(0);
  const run = runs.get(session) || {};
  useEffect(() => {
    const f = () => redraw((n) => n + 1);
    listeners.add(f);
    let live = true;
    fetch("/hints/ai/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => live && setStatus(d))
      .catch(() => {});
    return () => {
      live = false;
      listeners.delete(f);
    };
  }, []);
  useEffect(() => {
    if (!run.running) return;
    const id = setInterval(() => redraw((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [run.running]);
  if (!status?.enabled || !status.providers?.length) return null;
  const available = status.providers.filter((p: any) => p.available);
  const provider = available.some((p: any) => p.id === chosen) ? chosen : available[0]?.id || "";
  const opt = (on: boolean) => {
    setOptedIn(on);
    try {
      localStorage.setItem(OPT_IN, on ? "1" : "0");
    } catch {}
  };
  return (
    <div className="hint-ai-box">
      <label className="hint-optin">
        <input type="checkbox" checked={optedIn} onChange={(e) => opt(e.target.checked)} /> Enable on-demand AI hints
      </label>
      <p className="hint-disclosure muted">
        Runs your local CLI on demand. It sends stage counts, activity counts and your installed skill names/descriptions; no file paths, commands or
        messages.
      </p>
      <div className="hint-ai-controls">
        <select aria-label="AI provider" value={provider} disabled={!optedIn || run.running || !available.length} onChange={(e) => choose(e.target.value)}>
          {status.providers.map((p: any) => (
            <option key={p.id} value={p.id} disabled={!p.available}>
              {(PROVIDERS[p.id] || p.id) + (p.available ? "" : " (not found)")}
            </option>
          ))}
        </select>
        <button type="button" className="small" disabled={!optedIn || run.running || !provider} onClick={() => askAi(session, provider)}>
          {run.running ? (
            <>
              <Loader2 size={14} className="spin" aria-hidden="true" /> Running… {Math.floor((Date.now() - (run.start || Date.now())) / 1000)}s
            </>
          ) : (
            <>
              <Sparkles size={14} aria-hidden="true" /> Ask AI for hints
            </>
          )}
        </button>
        {!available.length && <small className="muted">No supported CLI was found on this machine.</small>}
      </div>
      <div aria-live="polite" aria-busy={!!run.running}>
        {run.error && (
          <p className="notice" role="alert">
            {run.error}
          </p>
        )}
        {run.items &&
          (run.items.length ? (
            <ul className="finding-list">
              {run.items
                .filter((h) => !store.hidden(h.id))
                .map((h) => (
                  <HintItem key={h.id} hint={{ ...h, rule: "ai" }} store={store} openSkill={openSkill} note={[run.provider, run.model].filter(Boolean).join(" · ")} />
                ))}
            </ul>
          ) : (
            <p className="empty-line">The AI had no extra suggestions.</p>
          ))}
      </div>
    </div>
  );
}

const DEMO_HINTS: Hint[] = [
  {
    id: "demo:missed-skill",
    rule: "missed-skill",
    level: "warn",
    skill: "team-db-administrator",
    title: "Database work without team-db-administrator",
    detail: "Sample hint: migrations were edited and the database skill was not used.",
    evidence: [{ label: "DB edits", n: 1 }],
    instruction: "Use the team-db-administrator skill for all database work in this task (SQL, migrations, schema, queries).",
  },
  {
    id: "demo:rework",
    rule: "rework",
    level: "info",
    skill: "team-qa",
    title: "Repeated checks suggest a test pass",
    detail: "Sample hint: `team-qa` can turn repeated failures into regression tests.",
    evidence: [{ label: "Failed checks", n: 2 }],
    instruction: "Use the team-qa skill to turn the repeated failures into regression tests.",
  },
];

export function SessionHints({
  hints,
  session,
  demo,
  openSkill,
}: {
  hints?: { items?: Hint[] } | null;
  session: string;
  demo: boolean;
  openSkill: (id: string) => void;
}) {
  const store = useHintStore();
  const [showAll, setShowAll] = useState(false);
  const items = demo ? DEMO_HINTS : hints?.items;
  if (!items) return null;
  const active = items.filter((h) => !store.hidden(h.id));
  const off = items.length - active.length;
  // Demo has no skill inventory to open.
  const open = demo ? undefined : openSkill;
  return (
    <section className="card session-hints" aria-label="Skill hints">
      <h2 className="card-title">
        <Sparkles size={16} aria-hidden="true" /> Skill hints <small>{active.length}</small>
      </h2>
      {(active.length > 0 || showAll) && (
        <ul className="finding-list">
          {(showAll ? items : active).map((h) => (
            <HintItem key={h.id} hint={h} store={store} openSkill={open} />
          ))}
        </ul>
      )}
      {!active.length && <p className="empty-line">No skill hints for this session.</p>}
      <DismissedToggle n={off} shown={showAll && off > 0} toggle={() => setShowAll(!showAll)} />
      {!demo && <AiHints key={session} session={session} store={store} openSkill={openSkill} />}
    </section>
  );
}

// Aggregated across sessions; same cadence as useSkills.
function useSkillHints() {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    let live = true;
    let soon: any = null;
    const fail = () => live && setData((x: any) => x || { error: "Could not load suggestions from the local server." });
    const load = () =>
      fetch("/skills/hints")
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((d) => {
          if (!live) return;
          setData(d);
          // The server reads logs in slices; poll faster until the scan is complete.
          clearTimeout(soon);
          if (d?.scan && !d.scan.complete) soon = setTimeout(load, 4000);
        })
        .catch(fail);
    load();
    const id = setInterval(load, 60000);
    window.addEventListener("mission:hints-refresh", load);
    return () => {
      live = false;
      clearInterval(id);
      clearTimeout(soon);
      window.removeEventListener("mission:hints-refresh", load);
    };
  }, []);
  return data;
}

export function SkillSuggestions({ open, openSession }: { open: (id: string) => void; openSession: (k: string) => void }) {
  const data = useSkillHints();
  const store = useHintStore();
  const [showAll, setShowAll] = useState(false);
  if (!data)
    return (
      <div className="skeleton-rows" aria-label="Loading suggestions">
        <i /><i /><i />
      </div>
    );
  if (data.error) return <p className="notice" role="alert">{data.error}</p>;
  const items: Hint[] = data.items || [];
  const shown = showAll ? items : items.filter((h) => !store.hidden(h.id));
  const main = shown.filter((h) => h.rule !== "unused");
  const unused = shown.filter((h) => h.rule === "unused" && h.skill);
  const off = items.filter((h) => store.hidden(h.id)).length;
  return (
    <>
      <section className="card skill-suggestions" aria-label="Suggestions">
        <h2 className="card-title">
          <Sparkles size={16} aria-hidden="true" /> Suggestions <small>{main.filter((h) => !store.hidden(h.id)).length}</small>
        </h2>
        {data.scan && !data.scan.complete && (
          <p className="hint-scan" role="status">
            Still reading logs: {data.scan.pending} of {data.sessions} sessions left. Suggestions will update.
          </p>
        )}
        {main.length ? (
          <ul className="finding-list">
            {main.map((h) => (
              <HintItem key={h.id} hint={h} store={store} openSkill={open} openSession={openSession} />
            ))}
          </ul>
        ) : (
          <p className="empty-line">No suggestions in the last {data.days} days.</p>
        )}
        {unused.length > 0 && (
          <details className="hint-unused">
            <summary>Unused installed skills ({unused.length})</summary>
            <ul className="chips">
              {unused.map((h) => {
                const gone = store.hidden(h.id);
                return (
                  <li key={h.id} className={gone ? "dismissed" : ""}>
                    <SkillChip name={h.skill!} open={open} />
                    {h.instruction && <CopyButton compact text={h.instruction} label={"Copy instruction for " + h.skill} />}
                    <button
                      type="button"
                      className="ghost small"
                      aria-label={(gone ? "Restore " : "Dismiss ") + h.skill}
                      title={gone ? "Restore hint" : "Dismiss hint"}
                      onClick={() => store.set(h.id, gone ? null : 0)}
                    >
                      {gone ? <RotateCcw size={12} aria-hidden="true" /> : <X size={12} aria-hidden="true" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </details>
        )}
        <DismissedToggle n={off} shown={showAll && off > 0} toggle={() => setShowAll(!showAll)} />
      </section>
      <CandidateList candidates={data.candidates || []} open={open} openSession={openSession} />
    </>
  );
}

/* Create skill. State lives outside the component so drafts, in-flight requests and results
   survive tab switches and the candidate leaving the server list. */
type Draft = { name: string; description: string; body: string };
type Field = keyof Draft | "form";
type Idea = {
  candidate: any;
  form?: Draft;
  busy?: boolean;
  errors?: Partial<Record<Field, string>>;
  created?: { name: string; linked: string[] };
  focus?: boolean; // move focus to the result once
};
const ideas = new Map<string, Idea>();
const ideaListeners = new Set<() => void>();
const setIdea = (id: string, idea: Idea | null) => {
  if (idea) ideas.set(id, idea);
  else ideas.delete(id);
  ideaListeners.forEach((f) => f());
};

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const HOSTS: Record<string, string> = { claude: "Claude Code", codex: "Codex" };

// Mirrors the server checks; the server stays authoritative.
function checkDraft({ name, description, body }: Draft) {
  const errors: Idea["errors"] = {};
  if (name.length < 2 || name.length > 64 || !NAME.test(name)) errors.name = "Use 2–64 lowercase letters, digits and single hyphens.";
  else if (RESERVED.test(name)) errors.name = "That name is reserved by Windows.";
  const d = description.trim();
  if (CONTROL.test(d)) errors.description = "Use a single line without control characters.";
  else if (d.length < 10 || d.length > 600) errors.description = "Use 10–600 characters.";
  if (new TextEncoder().encode(body).length > 16 * 1024) errors.body = "Body must be 16 KB or less.";
  else if (!body.trim()) errors.body = "Body is required.";
  else if (body.includes("!`") || /```\s*!/.test(body)) errors.body = "Remove load-time command syntax (!` or ```!).";
  return Object.keys(errors).length ? errors : undefined;
}

function createError(status: number, body: any): Idea["errors"] {
  if (status === 400) {
    const field: Field = ["name", "description", "body"].includes(body?.field) ? body.field : "form";
    return { [field]: body?.error || "The draft was rejected." };
  }
  if (status === 409) return { name: "A skill with this name already exists." };
  if (status === 413) return { form: "The draft is too large." };
  if (status === 403) return { form: "The request was blocked by the local server." };
  if (status === 500) return { form: "Could not write the skill files." };
  return { form: body?.error || `Creating the skill failed (${status}).` };
}

async function createSkill(id: string) {
  const idea = ideas.get(id);
  if (!idea?.form || idea.busy) return;
  const form = { ...idea.form, description: idea.form.description.trim() };
  const invalid = checkDraft(form);
  if (invalid) return setIdea(id, { ...idea, errors: invalid });
  setIdea(id, { ...idea, busy: true, errors: undefined });
  const fail = (errors: Idea["errors"]) => setIdea(id, { ...idea, busy: false, errors });
  try {
    const r = await fetch("/skills/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form),
    });
    const body = await r.json().catch(() => null);
    if (!r.ok) return fail(createError(r.status, body));
    setIdea(id, { candidate: idea.candidate, created: { name: body?.name || form.name, linked: body?.linked || [] }, focus: true });
    window.dispatchEvent(new Event("mission:skills-refresh"));
    window.dispatchEvent(new Event("mission:hints-refresh"));
  } catch {
    fail({ form: "Could not reach the local server." });
  }
}

function SkillEditor({ id, idea, cancel }: { id: string; idea: Idea; cancel: () => void }) {
  const form = idea.form!;
  const errors = idea.errors || {};
  const nameRef = useRef<HTMLInputElement>(null);
  const uid = "idea-" + useId().replace(/:/g, "");
  useEffect(() => nameRef.current?.focus(), []);
  const bind = (field: keyof Draft) => ({
    id: `${uid}-${field}`,
    value: form[field],
    readOnly: idea.busy,
    "aria-invalid": !!errors[field],
    "aria-describedby": errors[field] ? `${uid}-${field}-error` : undefined,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setIdea(id, { ...idea, form: { ...form, [field]: e.target.value }, errors: { ...errors, [field]: undefined, form: undefined } }),
  });
  const error = (field: Field) =>
    errors[field] && (
      <p className="idea-error" id={`${uid}-${field}-error`} role="alert">
        {errors[field]}
      </p>
    );
  return (
    <form
      className="idea-editor"
      aria-label={"Create skill " + idea.candidate.name}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        createSkill(id);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || idea.busy) return;
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }}
    >
      <label htmlFor={`${uid}-name`}>Name</label>
      <input ref={nameRef} type="text" spellCheck={false} autoComplete="off" {...bind("name")} />
      {error("name")}
      <div className="idea-label">
        <label htmlFor={`${uid}-description`}>Description</label>
        <small className={form.description.trim().length > 600 ? "idea-over" : "muted"}>{form.description.trim().length}/600</small>
      </div>
      <input type="text" autoComplete="off" {...bind("description")} />
      {error("description")}
      <label htmlFor={`${uid}-body`}>Body</label>
      <textarea rows={10} spellCheck={false} {...bind("body")} />
      {error("body")}
      <p className="hint-disclosure muted">
        Creates <code>~/.agents/skills/{form.name || "<name>"}/SKILL.md</code> and links it for Claude Code and Codex where installed.
      </p>
      {error("form")}
      <div className="hint-ai-controls">
        <button type="submit" className="small" disabled={idea.busy}>
          {idea.busy ? (
            <>
              <Loader2 size={14} className="spin" aria-hidden="true" /> Creating…
            </>
          ) : (
            "Create"
          )}
        </button>
        <button type="button" className="ghost small" disabled={idea.busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function CreatedNote({ idea, open }: { idea: Idea; open: (id: string) => void }) {
  const { name, linked } = idea.created!;
  const box = useRef<HTMLDivElement>(null);
  // The editor just closed; keep keyboard focus here, but not on later remounts.
  useEffect(() => {
    if (idea.focus) box.current?.focus();
    idea.focus = false;
  }, []);
  return (
    <div className="idea-created" role="status" tabIndex={-1} ref={box}>
      <Check size={14} aria-hidden="true" />
      <p>
        Created <b>{name}</b> · {linked.length ? "linked for " + linked.map((h) => HOSTS[h] || h).join(", ") : "not linked to a host"}
      </p>
      <button type="button" className="small" onClick={() => open(name)}>
        Open skill
      </button>
    </div>
  );
}

function IdeaItem({ candidate: c, open, openSession }: { candidate: any; open: (id: string) => void; openSession: (k: string) => void }) {
  const idea = ideas.get(c.id);
  const button = useRef<HTMLButtonElement>(null);
  const [refocus, setRefocus] = useState(false);
  useEffect(() => {
    if (!refocus) return;
    button.current?.focus();
    setRefocus(false);
  }, [refocus]);
  return (
    <li className="idea-item">
      <p className="finding-head">
        <b>{c.name}</b>
        <small className="muted">
          {c.occurrences} runs · {c.sessions} sessions
        </small>
      </p>
      <ol className="idea-steps">
        {c.steps.map((step: string, i: number) => (
          <li key={i}>
            {i > 0 && <ArrowRight size={12} className="rtl-flip" aria-hidden="true" />}
            <code className="skill-chip">{step}</code>
          </li>
        ))}
      </ol>
      <SessionLinks label={`Examples (${c.examples?.length || 0})`} sessions={c.examples || []} openSession={openSession} />
      {idea?.created ? (
        <CreatedNote idea={idea} open={open} />
      ) : idea?.form ? (
        <SkillEditor
          id={c.id}
          idea={idea}
          cancel={() => {
            setIdea(c.id, null);
            setRefocus(true);
          }}
        />
      ) : c.installed ? (
        <div className="idea-created">
          <span className="skill-chip">Installed</span>
          <button type="button" className="small" onClick={() => open(c.draft?.name || c.name)}>
            Open skill
          </button>
        </div>
      ) : (
        c.draft && (
          <button ref={button} type="button" className="small idea-create" onClick={() => setIdea(c.id, { candidate: c, form: { ...c.draft } })}>
            <Plus size={14} aria-hidden="true" /> Create skill
          </button>
        )
      )}
    </li>
  );
}

function CandidateList({ candidates, open, openSession }: { candidates: any[]; open: (id: string) => void; openSession: (k: string) => void }) {
  const [, redraw] = useState(0);
  useEffect(() => {
    const f = () => redraw((n) => n + 1);
    ideaListeners.add(f);
    return () => {
      ideaListeners.delete(f);
    };
  }, []);
  // Keep rows being edited or just created even if the server no longer suggests them.
  const listed = new Set(candidates.map((c) => c.id));
  const rows = [...candidates, ...[...ideas].filter(([id]) => !listed.has(id)).map(([, idea]) => idea.candidate)];
  return (
    <section className="card skill-ideas" aria-label="New skill ideas">
      <h2 className="card-title">
        <Sparkles size={16} aria-hidden="true" /> New skill ideas <small>{rows.length}</small>
      </h2>
      {rows.length ? (
        <ul className="idea-list">
          {rows.map((c) => (
            <IdeaItem key={c.id} candidate={c} open={open} openSession={openSession} />
          ))}
        </ul>
      ) : (
        <p className="empty-line">No repeated command patterns found yet.</p>
      )}
    </section>
  );
}
