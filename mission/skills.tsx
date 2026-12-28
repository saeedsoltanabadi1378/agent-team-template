import React, { useCallback, useEffect, useRef, useState } from "react";
import { SkillTips } from "./tips";
import { SkillDetail, builtIn } from "./skill-detail";
import { PageHeader } from "./shell";
import { AiProcess, aiName, aiSignIn, OPENCODE_NOTE, useAiProviders } from "./apply";
import { Sparkline, StackBar } from "./charts";
import { InfoTip, KpiTile } from "./kit";
import { Sparkles, Check, X, Search, ArrowRight, Loader2, Pencil, Inbox, ChevronRight, ChevronDown, Info, Wand2, EyeOff, Plus } from "lucide-react";

type Draft = { name: string; description: string; body: string };
type Errors = Partial<Record<keyof Draft | "form", string>>;

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const HOSTS: Record<string, string> = { claude: "Claude Code", codex: "Codex" };
const DISMISSED = "mission.dismissedSkills";

// Same rules as skill-create.mjs; the server stays authoritative.
function checkDraft({ name, description, body }: Draft): Errors | undefined {
  const errors: Errors = {};
  if (name.length < 2 || name.length > 64 || !NAME.test(name)) errors.name = "Use 2–64 lowercase letters, digits and single hyphens.";
  else if (RESERVED.test(name)) errors.name = "That name is reserved by Windows.";
  const d = description.trim();
  if (CONTROL.test(d)) errors.description = "Use a single line.";
  else if (d.length < 10 || d.length > 600) errors.description = "Use 10–600 characters.";
  if (!body.trim()) errors.body = "Instructions are required.";
  else if (new TextEncoder().encode(body).length > 16 * 1024) errors.body = "Keep it under 16 KB.";
  else if (body.includes("!`") || /```\s*!/.test(body)) errors.body = "Remove load-time command syntax (!` or ```!).";
  return Object.keys(errors).length ? errors : undefined;
}

function createError(status: number, body: any): Errors {
  if (status === 400) return { [["name", "description", "body"].includes(body?.field) ? body.field : "form"]: body?.error || "The skill was rejected." };
  if (status === 409) return { name: "A skill with this name already exists." };
  if (status === 403) return { form: "The local server blocked the request." };
  return { form: body?.error || `Adding the skill failed (${status}).` };
}

// "skill x" -> "x skill", "mcp server/tool" -> "tool (server)", commands unchanged.
const showStep = (step: string) => {
  const [kind, ...rest] = step.split(" ");
  const arg = rest.join(" ");
  if (kind === "skill") return arg + " skill";
  if (kind === "agent") return arg + " subagent";
  if (kind === "mcp") {
    const [server, tool] = arg.split("/");
    return `${tool} (${server})`;
  }
  return step;
};

function useJson(url: string) {
  const [data, setData] = useState<any>(null);
  const load = useCallback(
    () =>
      fetch(url)
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then(setData)
        .catch(() => setData((x: any) => x || { error: "Could not reach the local server." })),
    [url],
  );
  useEffect(() => {
    load();
  }, [load]);
  return [data, load] as const;
}

function useDismissed() {
  const [ids, setIds] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(DISMISSED) || "[]");
    } catch {
      return [];
    }
  });
  const dismiss = (id: string) => {
    const next = [...ids, id];
    setIds(next);
    try {
      localStorage.setItem(DISMISSED, JSON.stringify(next));
    } catch {}
  };
  return [new Set(ids), dismiss] as const;
}

// startEditing marks a new skill (AI draft or blank): the editor stays open and the actions are labeled.
// locked freezes the card (a draft request is running); onDirty / onSaving report edits and the save in flight.
type CardProps = { c: any; added: (name: string, linked: string[]) => void; dismiss?: () => void; note?: string; startEditing?: boolean; locked?: boolean; onDirty?: (dirty: boolean) => void; onSaving?: (saving: boolean) => void };
function Suggestion({ c, added, dismiss, note, startEditing, locked, onDirty, onSaving }: CardProps) {
  const [form, setForm] = useState<Draft>({ ...c.draft });
  const [editing, setEditing] = useState(!!startEditing);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const moreId = c.id + "-more";
  const approve = async () => {
    const draft = { ...form, description: form.description.trim() };
    const invalid = checkDraft(draft);
    if (invalid) {
      setErrors(invalid);
      setEditing(true);
      return;
    }
    setBusy(true);
    onSaving?.(true);
    setErrors({});
    try {
      const r = await fetch("/skills/create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft) });
      const body = await r.json().catch(() => null);
      if (!r.ok) {
        const e = createError(r.status, body);
        setErrors(e);
        if (!e.form) setEditing(true);
      } else added(body?.name || draft.name, body?.linked || []);
    } catch {
      setErrors({ form: "Could not reach the local server." });
    }
    setBusy(false);
    onSaving?.(false);
  };
  const field = (k: keyof Draft, label: string, input: React.ReactNode) => (
    <>
      <label htmlFor={c.id + k}>{label}</label>
      {input}
      {errors[k] && (
        <p className="idea-error" role="alert">
          {errors[k]}
        </p>
      )}
    </>
  );
  const bind = (k: keyof Draft) => ({
    id: c.id + k,
    value: form[k],
    readOnly: busy || locked,
    "aria-invalid": !!errors[k],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const next = { ...form, [k]: e.target.value };
      setForm(next);
      onDirty?.((Object.keys(next) as (keyof Draft)[]).some((key) => next[key] !== c.draft[key]));
      setErrors({ ...errors, [k]: undefined, form: undefined });
    },
  });
  const approveLabel = startEditing ? "Save skill" : "Approve & add";
  const busyLabel = startEditing ? "Saving skill" : "Adding skill";
  return (
    <li className={"suggestion" + (startEditing ? " new-skill" : "")}>
      <div className="suggestion-head">
        <b title={form.name}>{form.name || "New skill"}</b>
        <small className="muted">
          {note || (c.sessions ? `seen ${c.occurrences} times in ${c.sessions} sessions` : c.ai ? "AI idea" : "")}
          {c.variants ? ` · ${c.variants} similar merged` : ""}
        </small>
      </div>
      {c.steps?.length > 0 && (
        <ol className="idea-steps suggestion-steps">
          {c.steps.map((step: string, i: number) => (
            <li key={i}>
              {i > 0 && <ArrowRight size={12} aria-hidden="true" />}
              <code className="skill-chip" title={step}>{showStep(step)}</code>
            </li>
          ))}
        </ol>
      )}
      {startEditing && c.why && <p className="suggestion-why">{c.why}</p>}
      <div className="suggestion-actions">
        {!startEditing && <button type="button" className="ghost small" aria-label={open ? "Hide details" : "Details"} title={open ? "Hide details" : "Details"} aria-expanded={open} aria-controls={open ? moreId : undefined} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={14} aria-hidden="true" /> : <Info size={14} aria-hidden="true" />} {open ? "Hide details" : "Details"}
        </button>}
        <button type="button" className="small approve" aria-label={busy ? busyLabel : approveLabel} title={busy ? busyLabel : approveLabel} disabled={busy || locked} onClick={approve}>
          {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
          {busy ? (startEditing ? "Saving…" : "Adding…") : approveLabel}
        </button>
        {!startEditing && <button type="button" className="ghost small" aria-label={editing ? "Hide editor" : "Edit first"} title={editing ? "Hide editor" : "Edit first"} disabled={busy} aria-expanded={editing} onClick={() => setEditing(!editing)}>
          <Pencil size={14} aria-hidden="true" /> {editing ? "Hide editor" : "Edit first"}
        </button>}
        {dismiss && (
          <button type="button" className="ghost small" aria-label="Dismiss" title="Dismiss" disabled={busy} onClick={dismiss}>
            <X size={14} aria-hidden="true" /> Dismiss
          </button>
        )}
      </div>
      {open && (
        <div className="suggestion-more" id={moreId}>
          {form.description && <p className="suggestion-desc">{form.description}</p>}
          {c.why && <p className="suggestion-why">{c.why}</p>}
          {c.steps?.length > 0 && (
            <ol className="suggestion-full-steps">
              {c.steps.map((step: string, i: number) => (
                <li key={i}>
                  <code>{step}</code>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
      {editing && (
        <div className="idea-editor">
          {field("name", "Name", <input type="text" spellCheck={false} autoComplete="off" {...bind("name")} />)}
          {field("description", "Description", <input type="text" autoComplete="off" {...bind("description")} />)}
          {field("body", "Instructions (SKILL.md)", <textarea rows={10} spellCheck={false} {...bind("body")} />)}
        </div>
      )}
      {errors.form && (
        <p className="idea-error" role="alert">
          {errors.form}
        </p>
      )}
    </li>
  );
}

function FilteredNote({ hints, added, names }: { hints: any; added: (n: string, l: string[]) => void; names: Set<string> }) {
  const [open, setOpen] = useState(false);
  const f = hints?.filtered;
  const covered = (hints?.covered || []).filter((c: any) => !names.has(c.draft?.name));
  if (!f) return null;
  const parts = [
    f.versionControl && `${f.versionControl} git-only`,
    f.singleTool && `${f.singleTool} single-tool`,
    f.merged && `${f.merged} near-duplicates merged`,
    covered.length && `${covered.length} already covered by your skills`,
  ].filter(Boolean);
  if (!parts.length) return null;
  return (
    <div className="filtered-note">
      <p className="muted">
        <EyeOff size={13} aria-hidden="true" /> Hidden: {parts.join(" · ")}.
        {covered.length > 0 && (
          <>
            {" "}
            <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? "Hide covered" : "Show covered"}
            </button>
          </>
        )}
      </p>
      {open && (
        <ul className="suggestion-list">
          {covered.map((c: any) => (
            <Suggestion key={c.id} c={c} note={`looks covered by ${c.coveredBy}`} added={added} />
          ))}
        </ul>
      )}
    </div>
  );
}

const AI_ERRORS: Record<number, string> = {
  403: "AI suggestions are turned off (MISSION_AI_HINTS=0) or the request was blocked.",
  409: "Another AI request is still running. Try again in a moment.",
  504: "The CLI took too long to answer.",
};

const aiError = (status: number, body: any, provider: string) =>
  body?.code === "auth"
    ? aiSignIn(provider)
    : body?.code === "missing-cli"
      ? `The ${provider} CLI wasn't found on this computer.`
      : AI_ERRORS[status] || body?.error || `AI suggestions failed (${status}).`;

// The installed AI CLIs, with the first available one preselected.
export function useAiChoice() {
  const status = useAiProviders();
  const [picked, setProvider] = useState("");
  const available = (status?.providers || []).filter((p) => p.available);
  return { status, provider: picked || available[0]?.id || "claude", setProvider, available };
}

export function ProviderSelect({ ai, busy }: { ai: ReturnType<typeof useAiChoice>; busy: boolean }) {
  return (
    <select aria-label="AI provider" value={ai.provider} disabled={busy || !ai.available.length} onChange={(e) => ai.setProvider(e.target.value)}>
      {(ai.status?.providers || []).map((p) => (
        <option key={p.id} value={p.id} disabled={!p.available}>
          {aiName(p.id as any)} CLI
          {p.available ? "" : " (not found)"}
        </option>
      ))}
    </select>
  );
}

// "Describe it": one AI draft from the user's words, opened in the editor.
function DescribeSkill({ ai, added, busy, setBusy, saving, onSaving }: { ai: ReturnType<typeof useAiChoice>; added: (n: string, l: string[]) => void; busy: boolean; setBusy: (b: boolean) => void; saving: boolean; onSaving: (b: boolean) => void }) {
  const [need, setNeed] = useState("");
  const [dirty, setDirty] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [needError, setNeedError] = useState("");
  const [result, setResult] = useState<any>(null);
  const [run, setRun] = useState(0);
  const { provider } = ai;
  const length = need.trim().length;
  // A response that arrives after Cancel lands on an unmounted panel and is dropped by React.
  const ask = async () => {
    setConfirming(false);
    setBusy(true);
    setError("");
    setNeedError("");
    try {
      const r = await fetch("/skills/ai/draft", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider, need: need.trim() }) });
      const body = await r.json().catch(() => null);
      if (r.ok && body?.draft) {
        setResult(body);
        setRun((n) => n + 1);
        setDirty(false);
      } else if (r.status === 400 && body?.field === "need") setNeedError(body.error || "Check your description.");
      else setError(aiError(r.status, body, provider));
    } catch {
      setError("Could not reach the local server.");
    }
    setBusy(false);
  };
  return (
    <div className="new-skill-describe">
      <label htmlFor="skill-need">What should the skill help with?</label>
      <textarea
        id="skill-need"
        rows={4}
        maxLength={2000}
        value={need}
        readOnly={busy}
        aria-invalid={!!needError}
        aria-describedby="skill-need-count"
        onChange={(e) => {
          setNeed(e.target.value);
          setNeedError("");
        }}
      />
      <small id="skill-need-count" className="muted">
        {length}/2000 · at least 10 characters
      </small>
      {needError && (
        <p className="idea-error" role="alert">
          {needError}
        </p>
      )}
      <div className="ai-ideas-bar">
        <ProviderSelect ai={ai} busy={busy} />
        <button type="button" className="small" disabled={busy || saving || !ai.available.length || length < 10} onClick={() => (dirty ? setConfirming(true) : ask())}>
          {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}
          {busy ? "Drafting… (up to 3 min)" : result ? "Draft again" : "Draft with AI"}
        </button>
      </div>
      {confirming && !busy && (
        <div className="new-skill-confirm" role="group" aria-label="Replace your edited draft?">
          <span role="alert">Replace your edited draft?</span>
          <button type="button" className="small" onClick={ask}>
            Replace
          </button>
          <button type="button" className="ghost small" autoFocus onClick={() => setConfirming(false)}>
            Keep editing
          </button>
        </div>
      )}
      <p className="muted small-print">
        Runs your local CLI once. It receives your description and your skill names and descriptions.{provider === "opencode" && " " + OPENCODE_NOTE}
      </p>
      {error && (
        <p className="idea-error" role="alert">
          {error}
        </p>
      )}
      <AiProcess traceKey="skill-draft" running={busy} />
      {result && (
        <>
          <ul className="suggestion-list">
            <Suggestion key={run} c={{ id: "new:" + result.draft.name, name: result.draft.name, why: result.why, draft: result.draft, ai: true }} note="AI draft" startEditing added={added} locked={busy} onDirty={setDirty} onSaving={onSaving} />
          </ul>
          {result.model && <p className="muted small-print">Model: {result.model}</p>}
        </>
      )}
    </div>
  );
}

const BLANK = { id: "new-manual", draft: { name: "", description: "", body: "" } };
const MODES = [
  ["describe", "Describe it"],
  ["write", "Write it yourself"],
] as const;

function NewSkill({ added, close }: { added: (n: string, l: string[]) => void; close: () => void }) {
  const ai = useAiChoice();
  const [picked, setMode] = useState<"describe" | "write">("describe");
  // Saving closes the panel, so it waits for a running draft, and the other way round.
  const [drafting, setDrafting] = useState(false);
  const [saving, setSaving] = useState(false);
  const enabled = ai.status?.enabled !== false;
  const mode = enabled ? picked : "write";
  // Radio group keyboard pattern: arrows move the selection, only the checked option is tabbable.
  const arrows = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const next = mode === "describe" ? "write" : "describe";
    setMode(next);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`)?.focus();
  };
  return (
    <section className="card new-skill-panel" id="new-skill-panel" aria-label="New skill">
      <h2 className="card-title">
        <Wand2 size={16} aria-hidden="true" /> New skill
        <button type="button" className="ghost small push" onClick={close}>
          <X size={14} aria-hidden="true" /> Cancel
        </button>
      </h2>
      {enabled && (
        <div className="seg" role="radiogroup" aria-label="How to add the skill" onKeyDown={arrows}>
          {MODES.map(([id, label]) => (
            <button key={id} type="button" role="radio" data-mode={id} aria-checked={mode === id} tabIndex={mode === id ? 0 : -1} autoFocus={mode === id} onClick={() => setMode(id)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {/* Both stay mounted so switching modes keeps what was typed. */}
      {enabled && (
        <div hidden={mode !== "describe"}>
          <DescribeSkill ai={ai} added={added} busy={drafting} setBusy={setDrafting} saving={saving} onSaving={setSaving} />
        </div>
      )}
      <div hidden={mode !== "write"}>
        <ul className="suggestion-list">
          <Suggestion c={BLANK} startEditing added={added} locked={drafting} onSaving={setSaving} />
        </ul>
      </div>
    </section>
  );
}

function AiIdeas({ added, names }: { added: (n: string, l: string[]) => void; names: Set<string> }) {
  const ai = useAiChoice();
  const { status, provider, available } = ai;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<any>(null);
  const ask = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/skills/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider }) });
      const body = await r.json().catch(() => null);
      if (!r.ok) {
        setError(aiError(r.status, body, provider));
      } else setResult(body);
    } catch {
      setError("Could not reach the local server.");
    }
    setBusy(false);
  };
  if (status && !status.enabled) return null;
  const ideas = (result?.ideas || []).filter((i: any) => !names.has(i.draft?.name));
  return (
    <div className="ai-ideas">
      <div className="ai-ideas-bar">
        <b>
          <Wand2 size={15} aria-hidden="true" /> Ask AI for better ideas
        </b>
        <ProviderSelect ai={ai} busy={busy} />
        <button type="button" className="small" disabled={busy || !available.length} onClick={ask}>
          {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}
          {busy ? "Thinking… (up to 3 min)" : result ? "Ask again" : "Suggest with AI"}
        </button>
      </div>
      <p className="muted small-print">
        Runs your local CLI once. It receives step names and counts (like <code>dotnet test</code>) and your skill names and descriptions — no file paths,
        command arguments, messages or session titles.{provider === "opencode" && " " + OPENCODE_NOTE}
      </p>
      {error && (
        <p className="idea-error" role="alert">
          {error}
        </p>
      )}
      <AiProcess traceKey="skill-ideas" running={busy} />
      {result && (
        <>
          {ideas.length ? (
            <ul className="suggestion-list">
              {ideas.map((c: any) => (
                <Suggestion key={c.id} c={{ ...c, ai: true }} added={added} />
              ))}
            </ul>
          ) : (
            <p className="empty-line">The AI found nothing worth a new skill right now.</p>
          )}
          {result.model && <p className="muted small-print">Model: {result.model}</p>}
        </>
      )}
    </div>
  );
}

function SkillRow({ s, fresh, open }: { s: any; fresh: boolean; open: () => void }) {
  const used = (s.usage?.invoked || 0) + (s.usage?.advisor || 0);
  const shipped = builtIn(s);
  return (
    <li className={"skill-row" + (fresh ? " fresh" : "")}>
      <button type="button" onClick={open}>
        <b>
          {s.name}
          {fresh && <span className="badge running">New</span>}
          {shipped && <span className="badge">Built-in</span>}
        </b>
        <small className="muted">{used ? `used ${used}×` : "not used yet"}</small>
        {Array.isArray(s.weekly) && <Sparkline values={s.weekly} label={`${s.name} weekly use`} color="var(--link)" />}
        <ChevronRight size={14} className="rtl-flip" aria-hidden="true" />
        <span className="skill-row-desc">{s.description || (shipped ? "Ships with a CLI or plugin." : "")}</span>
      </button>
    </li>
  );
}

export function SkillsPage({ openSession, selected, openSkill, openAdvisors }: { openSession: (k: string) => void; selected: string; openSkill: (name: string) => void; openAdvisors: () => void }) {
  const [hints, reloadHints] = useJson("/skills/hints");
  const [list, reloadList] = useJson("/skills");
  const [dismissed, dismiss] = useDismissed();
  const [term, setTerm] = useState("");
  const [more, setMore] = useState(false);
  const [adding, setAdding] = useState(false);
  const newButton = useRef<HTMLButtonElement>(null);
  const closeNew = () => {
    setAdding(false);
    newButton.current?.focus();
  };
  const [created, setCreated] = useState<{ name: string; linked: string[] }[]>([]);
  // The server reads logs in slices; poll until the scan is complete.
  useEffect(() => {
    if (!hints?.scan || hints.scan.complete) return;
    const t = setTimeout(reloadHints, 4000);
    return () => clearTimeout(t);
  }, [hints]);
  const names = new Set(created.map((c) => c.name));
  const onAdded = (name: string, linked: string[]) => {
    setCreated((x) => [{ name, linked }, ...x]);
    reloadList();
    reloadHints();
  };
  const suggestions = (hints?.candidates || []).filter((c: any) => c.draft && !c.installed && !dismissed.has(c.id) && !names.has(c.draft.name));
  // The same skill can be installed in several places (user, project, shared); list it once.
  const byName = new Map<string, any>();
  for (const s of list?.skills || []) {
    const seen = byName.get(s.name);
    if (!seen) byName.set(s.name, s);
    else
      byName.set(s.name, {
        ...((seen.usage?.invoked || 0) >= (s.usage?.invoked || 0) ? seen : s),
        installs: [...seen.installs, ...s.installs],
      });
  }
  const skills = [...byName.values()]
    .filter((s: any) => (s.name + " " + (s.description || "")).toLowerCase().includes(term.trim().toLowerCase()))
    .sort((a: any, b: any) => Number(names.has(b.name)) - Number(names.has(a.name)) || a.name.localeCompare(b.name));
  const usedTotal = [...byName.values()].reduce((n, s) => n + (s.usage?.invoked || 0), 0);
  const weeklyUse = Array.from({ length: 13 }, (_, i) => [...byName.values()].reduce((n, s) => n + (Number(s.weekly?.[i]) || 0), 0));
  const hasWeeklyUse = [...byName.values()].some((s) => Array.isArray(s.weekly) && s.weekly.some((v: unknown) => Number(v) > 0));
  const advisorTotal = [...byName.values()].reduce((n, s) => n + (s.usage?.advisor || 0), 0);
  const mostUsed = [...byName.values()].sort((a, b) => ((b.usage?.invoked || 0) + (b.usage?.advisor || 0)) - ((a.usage?.invoked || 0) + (a.usage?.advisor || 0))).slice(0, 8);
  if (selected) {
    const skill = byName.get(selected);
    if (skill) return <SkillDetail skill={skill} tips={hints?.items || []} back={() => openSkill("")} openSession={openSession} openAdvisors={openAdvisors} />;
    if (list && !list.error)
      return (
        <div className="placeholder">
          <h1>Skill not found</h1>
          <p>
            <button type="button" className="link" onClick={() => openSkill("")}>
              Back to all skills
            </button>
          </p>
        </div>
      );
    return <p className="empty-line">Loading skill…</p>;
  }
  return (
    <div className="skills-page">
      <PageHeader
        title="Skills"
        subtitle="Approve a suggestion, or add your own skill."
        actions={
          <button type="button" className="small" ref={newButton} aria-expanded={adding} aria-controls={adding ? "new-skill-panel" : undefined} onClick={() => setAdding(!adding)}>
            <Plus size={14} aria-hidden="true" /> New skill
          </button>
        }
      />
      <div className="stat-bar skills-kpis" role="region" aria-label="Skills summary">
        <KpiTile label="Skills" value={byName.size} />
        <KpiTile label="Used in 90 days" value={usedTotal} sparkline={hasWeeklyUse ? <Sparkline values={weeklyUse} label="Total weekly skill use" /> : undefined} />
        <KpiTile label="Advisor calls" value={advisorTotal} />
        <KpiTile label="Suggested" value={suggestions.length} />
      </div>
      {created.map((c) => (
        <p className="notice ok" role="status" key={c.name}>
          <Check size={14} aria-hidden="true" />
          <span>
            Added <b>{c.name}</b>
            {c.linked.length ? " · available in " + c.linked.map((h) => HOSTS[h] || h).join(" and ") : ""}
          </span>
        </p>
      ))}
      {adding && (
        <NewSkill
          close={closeNew}
          added={(name, linked) => {
            onAdded(name, linked);
            closeNew();
          }}
        />
      )}
      <div className="skills-top">
        <section className="card" aria-label="Suggested skills">
          <h2 className="card-title">
            <Sparkles size={16} aria-hidden="true" /> Suggested for you <small>{suggestions.length}</small>
          </h2>
          {!hints ? (
            <p className="empty-line">Looking for repeated work in your sessions…</p>
          ) : hints.error ? (
            <p className="notice" role="alert">
              {hints.error}
            </p>
          ) : suggestions.length ? (
            <ul className="suggestion-list">
              {(more ? suggestions : suggestions.slice(0, 5)).map((c: any) => (
                <Suggestion
                  key={c.id}
                  c={c}
                  dismiss={() => dismiss(c.id)}
                  added={onAdded}
                />
              ))}
            </ul>
          ) : (
            <p className="empty-line">
              <Inbox size={16} /> No suggestions from your history right now. They appear when the same steps repeat across sessions — or ask the AI below.
            </p>
          )}
          <FilteredNote hints={hints} added={onAdded} names={names} />
          {suggestions.length > 5 && (
            <button type="button" className="link" onClick={() => setMore(!more)}>
              {more ? "Show fewer" : `Show ${suggestions.length - 5} more`}
            </button>
          )}
          {hints?.scan && !hints.scan.complete && <p className="muted">Still reading logs · {hints.scan.pending} sessions left.</p>}
          <AiIdeas added={onAdded} names={names} />
        </section>
        <SkillTips items={hints?.items} error={hints?.error} days={hints?.days} scan={hints?.scan} openSession={openSession} />
      </div>
      {mostUsed.length > 0 && <section className="card skills-most-used" aria-label="Most used skills">
        <h2 className="card-title">Most used <small>90 days</small></h2>
        <div className="most-used-list">{mostUsed.map((s: any) => <div className="most-used-row" key={s.id}>
          <button type="button" className="link" onClick={() => openSkill(s.name)}>{s.name}</button>
          <StackBar label={`${s.name}: ${s.usage?.invoked || 0} invocations, ${s.usage?.advisor || 0} advisor calls`} values={[{ label: "Invoked", value: s.usage?.invoked || 0, color: "var(--cat-1)" }, { label: "Advisor", value: s.usage?.advisor || 0, color: "var(--cat-3)" }]} />
          <b>{(s.usage?.invoked || 0) + (s.usage?.advisor || 0)}</b>
        </div>)}</div>
      </section>}
      <section className="card" aria-label="Your skills">
        <h2 className="card-title">
          Your skills <small>{byName.size}</small>
          <span className="filters-inline">
            <label className="search small">
              <Search />
              <input type="search" placeholder="Find skill" aria-label="Find skill" value={term} onChange={(e) => setTerm(e.target.value)} />
            </label>
          </span>
        </h2>
        {!list ? (
          <p className="empty-line">Loading…</p>
        ) : list.error ? (
          <p className="notice">{list.error}</p>
        ) : (
          <>
            <ul className="skill-rows">
              {skills.map((s: any) => (
                <SkillRow key={s.id} s={s} fresh={names.has(s.name)} open={() => openSkill(s.name)} />
              ))}
            </ul>
            {!skills.length && <p className="empty-line">No matching skills.</p>}
          </>
        )}
      </section>
    </div>
  );
}
