import React, { useEffect, useMemo, useState } from "react";
import { ArrowUp, ArrowDown, X, Plus, Check, RotateCcw, Loader2, Route, ChevronDown } from "lucide-react";
import { PageHeader, useMedia } from "./shell";

// Advisor routing: for each advisor skill (role), the ordered list of
// provider + model to try. Saved to models.json through PUT /team/models.
const PROVIDERS = ["antigravity", "claude", "codex"];
const PROVIDER_NAME: Record<string, string> = { antigravity: "Antigravity", claude: "Claude", codex: "Codex", opencode: "OpenCode" };
const KNOWN_MODELS: Record<string, string[]> = {
  antigravity: [
    "gemini-4-neon-low",
    "gemini-4-neon-medium",
    "gemini-4-neon-high",
    "gemini-4-carbon-low",
    "gemini-4-carbon-medium",
    "gemini-4-carbon-high",
    "gemini-4-helium-low",
    "gemini-4-helium-medium",
    "gemini-4-helium-high",
    "gemini-4-hydrogen-low",
    "gemini-4-hydrogen-medium",
    "gemini-4-hydrogen-high",
    "claude-opus-5-5-medium",
    "claude-sonnet-5-5-medium",
  ],
  claude: ["sonnet", "opus", "haiku", "claude-opus-5-6", "claude-sonnet-5-6", "claude-fable-5-2", "claude-haiku-5-5"],
  codex: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"],
  opencode: ["nvidia/nemotron-3-ultra-550b-a55b"],
};

type Step = { provider: string; model: string };
type Draft = { codex_model: string; opencode_model: string; roles: Record<string, Step[]> };

const fromRouting = (r: any): Draft => ({
  codex_model: r.codex_model || "",
  opencode_model: r.opencode_model || "",
  roles: Object.fromEntries(
    Object.entries<any>(r.roles || {}).map(([role, v]) => [role, (v.chain || []).map(([provider, model]: [string, string | null]) => ({ provider, model: model || "" }))]),
  ),
});

function ModelInput({ id, provider, value, onChange, label }: { id: string; provider: string; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <>
      <input
        className="model-input"
        list={"models-" + provider}
        aria-label={label}
        id={id}
        value={value}
        placeholder={provider === "codex" ? "Codex default" : "Provider default"}
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
      />
    </>
  );
}

// `folds` cards (phone, all but the first) start as a one-line summary of the chain.
function RoleCard({ role, info, chain, set, folds }: { role: string; info: any; chain: Step[]; set: (c: Step[]) => void; folds: boolean }) {
  const [open, setOpen] = useState(false);
  const shut = folds && !open;
  const move = (i: number, d: number) => {
    const next = chain.slice();
    [next[i], next[i + d]] = [next[i + d], next[i]];
    set(next);
  };
  const update = (i: number, patch: Partial<Step>) => set(chain.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const unused = PROVIDERS.find((p) => !chain.some((s) => s.provider === p)) || "claude";
  return (
    <section className="card route-card" aria-label={info.skill || role}>
      <h2 className="card-title">
        {folds ? (
          <button type="button" className="route-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span>{info.skill || role}</span>
            <small>{role}</small>
            <ChevronDown size={16} className={open ? "turn" : ""} aria-hidden="true" />
          </button>
        ) : (
          <>
            {info.skill || role}
            <small>{role}</small>
          </>
        )}
      </h2>
      {shut ? (
        <p className="muted route-summary">{chain.map((s, i) => `${i + 1}. ${PROVIDER_NAME[s.provider] || s.provider}`).join(" → ")}</p>
      ) : (
        <>
          {info.task && <p className="muted route-task">{info.task}</p>}
          <ol className="route-chain">
            {chain.map((s, i) => (
              <li key={i}>
                <span className="route-n" title={i ? "Fallback" : "Tried first"}>
                  {i + 1}
                </span>
                <select
                  aria-label={`${role} step ${i + 1} provider`}
                  value={s.provider}
                  onChange={(e) => update(i, { provider: e.target.value, model: "" })}
                >
                  {PROVIDERS.map((p) => (
                    <option key={p} value={p}>
                      {PROVIDER_NAME[p]}
                    </option>
                  ))}
                </select>
                <ModelInput id={`${role}-${i}`} provider={s.provider} value={s.model} label={`${role} step ${i + 1} model`} onChange={(v) => update(i, { model: v })} />
                <span className="route-tools">
                  <button type="button" className="icon" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp size={14} />
                  </button>
                  <button type="button" className="icon" aria-label="Move down" disabled={i === chain.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown size={14} />
                  </button>
                  <button type="button" className="icon" aria-label="Remove" disabled={chain.length === 1} onClick={() => set(chain.filter((_, j) => j !== i))}>
                    <X size={14} />
                  </button>
                </span>
              </li>
            ))}
          </ol>
          {chain.length < 12 && (
            <button type="button" className="ghost small" onClick={() => set([...chain, { provider: unused, model: "" }])}>
              <Plus size={14} /> Add fallback
            </button>
          )}
        </>
      )}
    </section>
  );
}

export function AdvisorsPage() {
  const [routing, setRouting] = useState<any>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const phone = useMedia("(max-width: 759.98px)");
  const load = (r: any) => {
    setRouting(r);
    setDraft(fromRouting(r));
  };
  useEffect(() => {
    fetch("/team")
      .then((r) => r.json())
      .then((d) => load(d.routing || { error: d.error || "Routing unavailable" }))
      .catch(() => setRouting({ error: "Could not reach the local server." }));
  }, []);
  const base = useMemo(() => (routing ? JSON.stringify(fromRouting(routing)) : ""), [routing]);
  const dirty = !!draft && JSON.stringify(draft) !== base;
  const send = async (method: "PUT" | "DELETE") => {
    setSaving(true);
    setNotice(null);
    try {
      const r = await fetch("/team/models", {
        method,
        headers: method === "PUT" ? { "Content-Type": "application/json" } : undefined,
        body: method === "PUT" ? JSON.stringify(draft) : undefined,
      });
      const body = await r.json().catch(() => null);
      if (!r.ok) setNotice({ ok: false, text: body?.error || `Saving failed (${r.status}).` });
      else {
        load(body.routing);
        setNotice({ ok: true, text: method === "PUT" ? `Saved to ${body.models_file || "models.json"}. New advisor calls use it right away.` : "Reset to the built-in defaults." });
      }
    } catch {
      setNotice({ ok: false, text: "Could not reach the local server." });
    }
    setSaving(false);
    setConfirmReset(false);
  };
  if (!routing) return <p className="empty-line">Loading advisor routes…</p>;
  const roles = Object.keys(routing.roles || {});
  return (
    <div className="advisors-page">
      {Object.entries(KNOWN_MODELS).map(([p, list]) => (
        <datalist id={"models-" + p} key={p}>
          {list.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      ))}
      <PageHeader
        title="Advisors"
        subtitle="Choose the models each advisor skill uses. Number 1 is tried first; the rest are fallbacks when it fails or hits a usage limit. Leave a model empty for the provider's default."
      />
      {routing.error && <p className="notice">{routing.error}</p>}
      {(routing.warnings || []).map((w: string) => (
        <p className="notice" key={w}>
          {w}
        </p>
      ))}
      {notice && (
        <p className={"notice" + (notice.ok ? " ok" : "")} role="status">
          {notice.ok && <Check size={14} aria-hidden="true" />}
          <span>{notice.text}</span>
        </p>
      )}
      {draft && roles.length > 0 && (
        <>
          <div className="route-grid">
            {roles.map((role, i) => (
              <RoleCard
                key={role}
                folds={phone && i > 0}
                role={role}
                info={routing.roles[role]}
                chain={draft.roles[role] || []}
                set={(c) => setDraft({ ...draft, roles: { ...draft.roles, [role]: c } })}
              />
            ))}
          </div>
          <section className="card route-defaults" aria-label="Default models">
            <h2 className="card-title">
              <Route size={16} /> Default models
            </h2>
            <label>
              Codex, when a step leaves the model empty
              <ModelInput id="codex-default" provider="codex" value={draft.codex_model} label="Codex default model" onChange={(v) => setDraft({ ...draft, codex_model: v })} />
            </label>
            <label>
              OpenCode (used for small tasks)
              <ModelInput id="opencode-default" provider="opencode" value={draft.opencode_model} label="OpenCode model" onChange={(v) => setDraft({ ...draft, opencode_model: v })} />
            </label>
          </section>
        </>
      )}
      <div className={"save-bar" + (dirty ? " dirty" : "")}>
        <span className="muted save-path" title={routing.models_file || undefined}>
          {dirty ? "Unsaved changes" : routing.models_file ? `Using ${routing.models_file}` : "Using built-in defaults"}
        </span>
        {confirmReset ? (
          <>
            <span>Remove your custom routes?</span>
            <button type="button" className="small danger" disabled={saving} onClick={() => send("DELETE")}>
              Yes, reset
            </button>
            <button type="button" className="ghost small" onClick={() => setConfirmReset(false)}>
              Cancel
            </button>
          </>
        ) : (
          routing.models_file && (
            <button type="button" className="ghost small" disabled={saving} onClick={() => setConfirmReset(true)}>
              <RotateCcw size={14} /> Reset to defaults
            </button>
          )
        )}
        <button type="button" className="ghost small" disabled={!dirty || saving} onClick={() => setDraft(fromRouting(routing))}>
          Discard
        </button>
        <button type="button" className="small approve" disabled={!dirty || saving} onClick={() => send("PUT")}>
          {saving ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Save
        </button>
      </div>
    </div>
  );
}
