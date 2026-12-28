import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { modelLabel } from "./routing-state.mjs";

// Model fields shared by the Routing editor and the AI pages. Every route step and every AI page
// picks its own model: there is no default model.

// Suggested model ids per CLI (typing any other id works too).
export const KNOWN_MODELS: Record<string, string[]> = {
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
};

// The OpenCode provider whose models the picker opens on when a field has none yet: OpenCode's
// own service, whose free models need no key.
export const OPENCODE_FIRST = "opencode";
// OpenCode's own services, always offered: the free tier and OpenCode Go (a subscription).
const OPENCODE_OWN = [OPENCODE_FIRST, "opencode-go"];

// One request per page load for each list; a failed one is tried again next time.
const modelLists = new Map<string, Promise<any>>();
function loadOpencodeModels(provider: string) {
  if (!modelLists.has(provider)) {
    const req = fetch("/providers/opencode/models?provider=" + encodeURIComponent(provider))
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((d) => {
        if (!d) modelLists.delete(provider);
        return d || { models: [], error: "Could not reach the local server." };
      });
    modelLists.set(provider, req);
  }
  return modelLists.get(provider)!;
}
let connectedList: Promise<string[]> | null = null;
// The OpenCode providers OpenCode has a key for.
function loadConnected() {
  connectedList ||= fetch("/providers")
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => (Array.isArray(d?.opencode?.connected) ? d.opencode.connected : []))
    .catch(() => ((connectedList = null), []));
  return connectedList;
}

type FieldProps = { id: string; value: string; label: string; onChange: (v: string) => void; required?: boolean; disabled?: boolean };

// A model field for one CLI, with the same picker for every CLI. For OpenCode, `onPick` also gets
// the model's OpenCode provider.
export function ModelInput({ provider, via, onPick, ...field }: FieldProps & { provider: string; via?: string; onPick?: (model: string, via: string) => void }) {
  return <ModelPicker {...field} cli={provider} via={via} onPick={provider === "opencode" && onPick ? onPick : (m) => field.onChange(m)} />;
}

const CLI_TABS: Record<string, string> = { antigravity: "Antigravity", claude: "Claude", codex: "Codex" };

// A model field with a picker. OpenCode: one tab per OpenCode provider (OpenCode's own service,
// those OpenCode has a key for, and the field's own), each listing that provider's models with
// free ones first; picking a model also picks its provider. Other CLIs: one tab, their known models.
function ModelPicker({ id, value, via, label, onChange, onPick, required, disabled, cli }: FieldProps & { cli: string; via?: string; onPick: (model: string, via: string) => void }) {
  const oc = cli === "opencode";
  const [connected, setConnected] = useState<string[]>([]);
  useEffect(() => {
    if (!oc) return;
    let live = true;
    loadConnected().then((c) => live && setConnected(c));
    return () => {
      live = false;
    };
  }, [oc]);
  const current = oc ? via || OPENCODE_FIRST : cli;
  const inUse = oc ? via : value.trim() ? cli : undefined;
  const tabs = oc ? [...new Set([...OPENCODE_OWN, ...connected, current])] : [cli];
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const [tab, setTab] = useState(current);
  const [filter, setFilter] = useState("");
  const [list, setList] = useState<{ provider: string; models: any[]; error?: string } | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const load = oc ? loadOpencodeModels(tab) : Promise.resolve({ models: (KNOWN_MODELS[cli] || []).map((m) => ({ id: m, name: m })) });
    load.then((d: any) => live && setList({ provider: tab, models: d.models || [], error: d.error }));
    return () => {
      live = false;
    };
  }, [open, tab, cli, oc]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  const shown = list?.provider === tab ? list : null;
  const q = filter.trim().toLowerCase();
  const models = (shown?.models || []).filter((m) => !q || m.id.toLowerCase().includes(q) || String(m.name || "").toLowerCase().includes(q));
  const missing = required && !value.trim();
  const tabKeys = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = tabs[(tabs.indexOf(tab) + d + tabs.length) % tabs.length];
    setTab(next);
    (e.currentTarget.querySelector(`[data-tab="${CSS.escape(next)}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <span className="model-pick" ref={box} onKeyDown={(e) => e.key === "Escape" && open && (e.stopPropagation(), setOpen(false))}>
      <input
        className="model-input"
        aria-label={label}
        aria-invalid={missing || undefined}
        id={id}
        value={value}
        title={oc && via ? `${via}/${value}` : undefined}
        disabled={disabled}
        placeholder={required ? "Pick a model" : oc ? "OpenCode default" : "CLI default"}
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
      />
      <button type="button" className="icon" aria-label={`Choose ${label}`} aria-expanded={open} aria-controls={id + "-pick"} disabled={disabled} onClick={() => {
        setTab(current);
        setFilter("");
        // Open upward when the list (about 400px) would run past the bottom of the window.
        const r = box.current?.getBoundingClientRect();
        setUp(!!r && window.innerHeight - r.bottom < 420 && r.top > window.innerHeight - r.bottom);
        setOpen(!open);
      }}>
        <ChevronDown size={14} className={open ? "turn" : ""} aria-hidden="true" />
      </button>
      {open && (
        <div className={"model-pop" + (up ? " up" : "")} id={id + "-pick"} role="dialog" aria-label={`Choose ${label}`}>
          <div className="tabbar" role="tablist" aria-label={oc ? "OpenCode providers" : "Models"} onKeyDown={tabKeys}>
            {tabs.map((p) => (
              <button key={p} data-tab={p} type="button" role="tab" aria-selected={tab === p} tabIndex={tab === p ? 0 : -1} onClick={() => setTab(p)}>
                {oc ? p : CLI_TABS[p] || p}
                {p === inUse && <Check size={12} aria-label="in use" />}
              </button>
            ))}
          </div>
          <input type="search" className="model-filter" aria-label="Filter models" placeholder="Filter models" value={filter} onChange={(e) => setFilter(e.target.value)} autoFocus />
          {!shown ? (
            <p className="muted model-pop-note"><Loader2 size={13} className="spin" aria-hidden="true" /> Loading {tab} models…</p>
          ) : shown.error ? (
            <p className="muted model-pop-note">{shown.error}</p>
          ) : !models.length ? (
            <p className="muted model-pop-note">{q ? "No models match. You can still type any model id in the field." : oc ? `OpenCode lists no text models for ${tab}.` : "No suggestions. Type the model id in the field."}</p>
          ) : (
            <ul className="model-options" aria-label={`${tab} models`}>
              {models.map((m) => (
                <li key={m.id}>
                  <button type="button" aria-pressed={tab === inUse && m.id === value} onClick={() => { onPick(m.id, tab); setOpen(false); }}>
                    <span className="model-id">{m.id}</span>
                    {m.name !== m.id && <small className="muted">{modelLabel({ ...m, free: false })}</small>}
                    {m.free && <b className="model-free">free</b>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {oc && tab === "opencode-go" && !connected.includes("opencode-go") && !connected.includes("opencode") && <p className="muted model-pop-note">OpenCode Go needs a subscription and your OpenCode key in OpenCode.</p>}
          {oc && !OPENCODE_OWN.includes(tab) && !connected.includes(tab) && <p className="muted model-pop-note">OpenCode has no {tab} key yet. Add one under Settings.</p>}
        </div>
      )}
    </span>
  );
}

// ---- AI pages: which CLI and model run the analysis ----
type AiStatus = { enabled: boolean; providers: { id: string; available: boolean }[] } | null;
const AI_LABELS: Record<string, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" };

// The installed AI CLIs (GET /hints/ai/status).
export function useAiProviders() {
  const [status, setStatus] = useState<AiStatus>(null);
  useEffect(() => {
    fetch("/hints/ai/status")
      .then((r) => r.json())
      .then(setStatus, () => setStatus({ enabled: false, providers: [] }));
  }, []);
  return status;
}

// The provider and model an AI page picked. `page` names the page; the server remembers the pick
// for it (mission-settings.json "ai") when a run starts, and this restores it. Changing the
// provider clears the model: each CLI has its own models.
export function useAiChoice(page: string) {
  const status = useAiProviders();
  const [pick, setPick] = useState<{ provider?: string; model: string; via?: string }>({ model: "" });
  useEffect(() => {
    let live = true;
    fetch("/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const p = d?.ai?.[page];
        if (live && p?.provider) setPick((cur) => (cur.provider ? cur : { provider: p.provider, model: p.model || "", via: p.opencode_provider }));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [page]);
  const available = (status?.providers || []).filter((p) => p.available);
  const provider = pick.provider && available.some((p) => p.id === pick.provider) ? pick.provider : available[0]?.id || "claude";
  const model = pick.provider === provider ? pick.model : "";
  const via = provider === "opencode" && pick.provider === provider ? pick.via : undefined;
  const body = { provider, model: model.trim(), ...(via ? { opencode_provider: via } : {}) };
  return {
    page,
    status,
    available,
    provider,
    model,
    via,
    body,
    // Runs wait for a model.
    ready: available.length > 0 && !!model.trim(),
    setProvider: (p: string) => setPick({ provider: p, model: "" }),
    setModel: (m: string, v?: string) => setPick({ provider, model: m, via: v ?? via }),
  };
}

// The CLI select and its model field, side by side.
export function ProviderSelect({ ai, busy }: { ai: ReturnType<typeof useAiChoice>; busy: boolean }) {
  return (
    <span className="ai-pick">
      <select aria-label="AI provider" value={ai.provider} disabled={busy || !ai.available.length} onChange={(e) => ai.setProvider(e.target.value)}>
        {(ai.status?.providers || []).map((p) => (
          <option key={p.id} value={p.id} disabled={!p.available}>
            {AI_LABELS[p.id] || p.id} CLI
            {p.available ? "" : " (not found)"}
          </option>
        ))}
      </select>
      <ModelInput
        id={`ai-${ai.page}-model`}
        provider={ai.provider}
        value={ai.model}
        via={ai.via}
        label={`${AI_LABELS[ai.provider] || ai.provider} model`}
        required
        disabled={busy || !ai.available.length}
        onChange={(v) => ai.setModel(v)}
        onPick={(m, v) => ai.setModel(m, v)}
      />
    </span>
  );
}
