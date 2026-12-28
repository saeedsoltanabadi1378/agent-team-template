import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, ArrowDown, X, Plus, Check, RotateCcw, Loader2, Route, History, Undo2, Pencil } from "lucide-react";
import { InfoTip } from "./kit";
import { providerName, emitChanged, useChanged, useConfirm, postJson, roleList, sourceLabel, stamp, changeTitle, type Changes } from "./changes";
import { activeExhausted, changedRoles, exhaustedFor, chipStates, providerStatus, triedChain, unavailableProviders } from "./routing-state.mjs";
import { ModelInput } from "./model-pick";

// Advisor routing: for each advisor skill (role), the ordered list of
// provider + model to try. Saved to models.json through PUT /team/models.
// The Routing tab of the Models page.
const SUBSCRIPTIONS = ["antigravity", "claude", "codex"];
// OpenCode (free or cheap models through any OpenCode provider) can be a step of any chain.
const PROVIDERS = [...SUBSCRIPTIONS, "opencode"];
const MODES: [string, string][] = [
  ["never", "Never"],
  ["small", "When the call passes --small"],
  ["always", "Always"],
];

// opencode_provider: an OpenCode step's own OpenCode provider; without one it uses the default.
type Step = { provider: string; model: string; opencode_provider?: string };
type Custom = { skill: string; task: string };
type Small = { mode: string; chain: Step[] | null };
type Draft = {
  codex_model: string;
  opencode_model: string;
  opencode_provider: string;
  roles: Record<string, Step[]>;
  custom: Record<string, Custom>;
  small: Record<string, Small>;
};

const steps = (chain: any[] | null | undefined): Step[] =>
  (chain || []).map(([provider, model, via]: [string, string | null, string?]) => (via ? { provider, model: model || "", opencode_provider: via } : { provider, model: model || "" }));
// Only OpenCode steps carry an OpenCode provider.
const cleanSteps = (chain: Step[]) => chain.map(({ opencode_provider, ...s }) => (s.provider === "opencode" && opencode_provider ? { ...s, opencode_provider } : s));
// Every step names its model. Steps saved without one get what they ran on before: the Codex or
// OpenCode default from models.json (OpenCode steps also its provider). Claude and Antigravity
// steps stay empty and must be picked before saving.
const prefill = (r: any) => (s: Step): Step => {
  if (s.provider === "codex" && !s.model && r.codex_model) return { ...s, model: r.codex_model };
  if (s.provider !== "opencode") return s;
  const out = { ...s, model: s.model || r.opencode_model || "" };
  const via = s.opencode_provider || r.opencode_provider;
  return via ? { ...out, opencode_provider: via } : out;
};
// The small-task chain when small tasks are on: the one saved, else what advisor.py tries now:
// OpenCode first, then the role chain (or the role chain alone when it starts with OpenCode).
const smallStart = (chain: Step[], opencode: Step): Step[] =>
  chain[0]?.provider === "opencode" ? chain.map((s) => ({ ...s })) : [opencode, ...chain.filter((s) => !(s.provider === "opencode" && s.model === opencode.model && (s.opencode_provider || "") === (opencode.opencode_provider || "")))];
// Steps without a model, as "role step n" labels; Save waits until there are none.
const missingModels = (d: Draft) =>
  Object.entries(d.roles).flatMap(([role, chain]) => [
    ...chain.flatMap((s, i) => (s.model.trim() ? [] : [`${role} step ${i + 1}`])),
    ...(d.small[role]?.mode !== "never" ? (d.small[role]?.chain || []).flatMap((s, i) => (s.model.trim() ? [] : [`${role} small-task step ${i + 1}`])) : []),
  ]);
const fromRouting = (r: any): Draft => {
  const roles = Object.entries<any>(r.roles || {});
  const fill = prefill(r);
  const chainOf = (v: any) => steps(v.chain).map(fill);
  return {
    codex_model: r.codex_model || "",
    opencode_model: r.opencode_model || "",
    opencode_provider: r.opencode_provider && r.opencode_provider !== "nvidia" ? r.opencode_provider : "",
    roles: Object.fromEntries(roles.map(([role, v]) => [role, chainOf(v)])),
    custom: Object.fromEntries(roles.filter(([, v]) => v.custom).map(([role, v]) => [role, { skill: v.skill || "", task: v.task || "" }])),
    small: Object.fromEntries(roles.map(([role, v]) => {
      const mode = v.light || "never";
      const chain = v.small_chain ? steps(v.small_chain).map(fill) : mode === "never" ? null : smallStart(chainOf(v), fill({ provider: "opencode", model: "" }));
      return [role, { mode, chain }];
    })),
  };
};
const defaultMode = (info: any) => info?.light_default || "never";
// What PUT /team/models stores: only the small-task settings that differ from advisor.py's defaults.
const toPayload = (d: Draft, routing: any) => {
  const role_options: Record<string, any> = {};
  for (const [role, s] of Object.entries(d.small)) {
    const o: any = {};
    if (s.mode !== defaultMode(routing.roles?.[role])) o.small = s.mode;
    // Kept with small tasks off too, so a saved small-task chain survives turning them off.
    if (s.chain?.length) o.small_chain = cleanSteps(s.chain);
    if (Object.keys(o).length) role_options[role] = o;
  }
  return {
    codex_model: d.codex_model,
    opencode_model: d.opencode_model,
    opencode_provider: d.opencode_provider || null,
    roles: Object.fromEntries(Object.entries(d.roles).map(([role, chain]) => [role, cleanSteps(chain)])),
    custom_roles: d.custom,
    role_options,
  };
};

// ---- health and suggestions (GET /advisors/health) ----
export function useHealth(days: number, enabled: boolean) {
  const [state, setState] = useState<{ status: "loading" | "ok" | "absent" | "error"; data: any; days: number }>({ status: "loading", data: null, days });
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  useChanged((d) => d.kind === "route" && reload());
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setState((s) => (s.days === days && s.data ? s : { status: "loading", data: null, days }));
    fetch("/advisors/health?days=" + days)
      .then(async (r) => {
        // A server without the endpoint: health and suggestions stay hidden.
        if (r.status === 404) return { status: "absent" as const, data: null, days };
        const data = r.ok ? await r.json() : null;
        if (!data?.roles) throw new Error("health unavailable");
        return { status: "ok" as const, data, days };
      })
      .then((s) => live && setState(s))
      .catch(() => live && setState({ status: "error", data: null, days }));
    return () => {
      live = false;
    };
  }, [days, enabled, n]);
  return { ...state, reload };
}
export type Health = ReturnType<typeof useHealth>;

// Why route writes are held back while a temporary move is active.
export const movedText = (move: any) => (move ? `Routes are temporarily moved off ${providerName(move.provider)}${move.until ? " until " + stamp(move.until) : ""}.` : "");

export const chainText = (chain: any[] | null | undefined) =>
  chain?.length ? chain.map((s) => providerName(s.provider) + (s.model ? ` (${s.opencode_provider ? s.opencode_provider + "/" : ""}${s.model})` : "")).join(" → ") : "not set";

const metaText = (m: any) => {
  if (!m) return "not set";
  const parts = [];
  if (m.custom) parts.push(`custom role (skill ${m.custom.skill})`);
  if (m.options?.small) parts.push(`small tasks: ${m.options.small}`);
  if (m.options?.small_chain) parts.push(`small-task chain: ${chainText(m.options.small_chain)}`);
  return parts.join(", ") || "not set";
};

export function RouteDiff({ diff, defaults }: { diff?: any[]; defaults?: any[] }) {
  type Line = { name: string; from: any; to: any; chain?: boolean };
  const lines: Line[] = [
    ...(Array.isArray(diff) ? diff : []).flatMap((d): Line[] => [
      ...(JSON.stringify(d.before) !== JSON.stringify(d.after) || !d.meta ? [{ name: d.role, from: d.before, to: d.after, chain: true }] : []),
      ...(d.meta ? [{ name: d.role + " settings", from: metaText(d.meta.before), to: metaText(d.meta.after) }] : []),
    ]),
    ...(Array.isArray(defaults) ? defaults : []).map((d): Line => ({ name: d.key, from: d.from || "not set", to: d.to || "not set" })),
  ];
  const [all, setAll] = useState(false);
  if (!lines.length) return null;
  const shown = all ? lines : lines.slice(0, 3);
  const chain = (value: any, other: any, side: "before" | "after") => {
    const list = Array.isArray(value) ? value : [];
    if (!list.length) return <span className="route-diff-empty">not set</span>;
    const peers = Array.isArray(other) ? other : [];
    return list.map((s: any, i: number) => {
      const item = Array.isArray(s) ? { provider: s[0], model: s[1] } : s;
      const peer = Array.isArray(peers[i]) ? { provider: peers[i][0], model: peers[i][1] } : peers[i];
      const changed = peer?.provider !== item?.provider || (peer?.model || null) !== (item?.model || null);
      return <React.Fragment key={`${item?.provider}-${item?.model}-${i}`}>{i > 0 && <span aria-hidden="true"> → </span>}<span className={`route-diff-chip ${changed ? "changed" : "unchanged"} ${side}`}><b>{providerName(item?.provider || "")}</b>{item?.model && <code>{item.model}</code>}</span></React.Fragment>;
    });
  };
  return (
    <>
      <ul className="route-diff" dir="ltr">{shown.map((line) => <li key={line.name}><b>{line.name}</b><span className={`route-diff-before${line.chain ? " route-diff-chain" : ""}`}>{line.chain ? chain(line.from, line.to, "before") : line.from}</span><span aria-hidden="true">→</span><span className="sr-only"> changed to </span><span className={`route-diff-after${line.chain ? " route-diff-chain" : ""}`}>{line.chain ? chain(line.to, line.from, "after") : line.to}</span></li>)}</ul>
      {lines.length > 3 && (
        <button type="button" className="link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${lines.length - 3} more`}
        </button>
      )}
    </>
  );
}

const rate = (k: number, n: number) => (n ? Math.round((k / n) * 100) + "%" : "–");
const seconds = (ms: number | null | undefined) => (ms == null ? "–" : (ms < 10000 ? Math.round(ms / 100) / 10 : Math.round(ms / 1000)) + " s");

function RouteHealth({ role, health }: { role: string; health: Health }) {
  const h = health.data?.roles?.[role];
  return <div className="route-health">
    {health.status === "loading" ? <span className="muted">Reading the log…</span> : health.status === "error" || health.status === "absent" ? <span className="muted">Unavailable</span> : !h?.requests ? <span className="muted">No calls</span> : <>
      {h.requests < 5 ? <span className="muted">{h.requests} {h.requests === 1 ? "call" : "calls"}, too few for rates</span> : <>
        <span className="route-health-bar" role="img" aria-label={`${rate(h.firstTry, h.requests)} first try, ${rate(h.fallbackUsed, h.requests)} fallback, ${rate(Math.max(0, h.requests - h.firstTry - h.fallbackUsed), h.requests)} no answer`}>
          <i style={{ width: rate(h.firstTry, h.requests) }} /><i style={{ width: rate(h.fallbackUsed, h.requests) }} /><i style={{ width: rate(Math.max(0, h.requests - h.firstTry - h.fallbackUsed), h.requests) }} />
        </span>
        <b>{rate(h.firstTry, h.requests)}</b><span>{h.requests} calls</span>
      </>}
      {!!h.quota && <span className="badge tone-warn">{h.quota} quota</span>}
      {!!h.errors && <span className="badge tone-bad">{h.errors} {h.errors === 1 ? "error" : "errors"}</span>}
      {h.medianMs != null && <span className="muted">{seconds(h.medianMs)} median</span>}
    </>}
  </div>;
}

function ProviderBreakdown({ role, health }: { role: string; health: Health }) {
  const rows = health.data?.roles?.[role]?.providers || [];
  if (!rows.length) return null;
  return <section className="route-provider-breakdown" aria-label="By provider"><h3>By provider</h3><div className="table-scroll"><table className="provider-table"><thead><tr><th>Provider</th><th>Tried</th><th>Worked</th><th>Quota</th><th>Errors</th><th>Median</th></tr></thead><tbody>
    {rows.map((p: any) => <tr key={p.provider + p.model}><th>{providerName(p.provider)} {p.model && <small>{p.model}</small>}</th><td>{p.tried}</td><td><span className="provider-worked-bar" role="img" aria-label={`${p.worked} of ${p.tried} worked`}><i style={{width:rate(p.worked,p.tried)}}/></span>{p.worked}</td><td>{p.quota}</td><td>{p.errors}</td><td>{seconds(p.medianMs)}</td></tr>)}
  </tbody></table></div></section>;
}

// `small`: a small-task chain, where OpenCode is the usual choice.
function ChainEditor({ id, chain, set, small = false }: { id: string; chain: Step[]; set: (c: Step[]) => void; small?: boolean }) {
  const move = (i: number, d: number) => {
    const next = chain.slice();
    [next[i], next[i + d]] = [next[i + d], next[i]];
    set(next);
  };
  const update = (i: number, patch: Partial<Step>) => set(chain.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const unused = (small ? PROVIDERS : SUBSCRIPTIONS).find((p) => !chain.some((s) => s.provider === p)) || "claude";
  return (
    <>
      <ol className="route-chain">
        {chain.map((s, i) => (
          <li key={i}>
            <span className="route-n" title={i ? "Fallback" : "Tried first"}>
              {i + 1}
            </span>
            <select aria-label={`${id} step ${i + 1} provider`} value={s.provider} onChange={(e) => update(i, { provider: e.target.value, model: "", opencode_provider: undefined })}>
              {PROVIDERS.map((p) => (
                <option key={p} value={p}>
                  {providerName(p)}
                </option>
              ))}
            </select>
            <ModelInput id={`${id}-${i}`} provider={s.provider} value={s.model} via={s.opencode_provider} label={`${id} step ${i + 1} model`} required onChange={(v) => update(i, { model: v })} onPick={(model, via) => update(i, { model, opencode_provider: via })} />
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
            {!small && s.provider === "opencode" && <small className="route-warn">Third-party model: keep briefs small and sanitized.</small>}
          </li>
        ))}
      </ol>
      {chain.length < 12 && (
        <button type="button" className="ghost small" onClick={() => set([...chain, { provider: unused, model: "" }])}>
          <Plus size={14} /> Add fallback
        </button>
      )}
    </>
  );
}

// Small tasks: when the role uses its small-task chain, and which providers/models that chain tries.
function SmallTasks({ role, info, small, set, chain, first }: { role: string; info: any; small: Small; set: (s: Small) => void; chain: Step[]; first: Step }) {
  const def = defaultMode(info);
  return (
    <div className="route-small">
      <label>
        Small tasks
        <select aria-label={`${role} small tasks`} value={small.mode} onChange={(e) => {
          const mode = e.target.value;
          // Turning small tasks on starts the small-task chain as OpenCode, then the role chain.
          set({ mode, chain: mode === "never" ? small.chain : small.chain || smallStart(chain, first) });
        }}>
          {MODES.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
              {v === def ? " (default)" : ""}
            </option>
          ))}
        </select>
      </label>
      {small.mode !== "never" && small.chain && (
        <>
          <p className="muted small-print">Small-task chain, tried instead of the chain above:</p>
          <ChainEditor id={`${role} small`} chain={small.chain} set={(c) => set({ ...small, chain: c })} small />
        </>
      )}
    </div>
  );
}

function RouteChips({ chain, skipped, routed, opencode }: { chain: Step[]; skipped: Set<string>; routed: string | null; opencode: any }) {
  const states: string[][] = chipStates(chain, skipped, routed, opencode);
  return <ol className="route-chips" aria-label="Provider chain, tried left to right">{chain.map((step, i) => {
    const state = states[i].join(", ");
    const full = step.model || "default";
    const short = step.provider === "opencode" ? full.replace(/^.*\//, "") : full.replace(/^gemini-4-/, "").replace(/^claude-/, "");
    return <li key={i} className={`route-chip ${states[i].map((s) => s.replace(/ /g, "-")).join(" ")}`} aria-label={`${providerName(step.provider)} ${full}, ${state}`} title={`${providerName(step.provider)} ${full} · ${state}`}>
      {states[i].includes("routed off") ? <Route size={12} aria-hidden="true" /> : null}<span>{providerName(step.provider)}</span><code>{short}</code>
    </li>;
  })}</ol>;
}

function RoleCard({ role, info, chain, set, health, small, setSmall, opencodeModel, smallFirst, remove, open, toggle, edited, skipped, routed, opencode }: {
  role: string; info: any; chain: Step[]; set: (c: Step[]) => void; health: Health; small: Small; setSmall: (s: Small) => void; opencodeModel: string; smallFirst: Step; remove?: () => void;
  open: boolean; toggle: () => void; edited: boolean; skipped: Set<string>; routed: string | null; opencode: any;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) editor.current?.querySelector<HTMLSelectElement>(".route-chain select")?.focus(); }, [open]);
  const shownChain: Step[] = triedChain(chain, small, opencodeModel);
  const opencodeFirst = chain[0]?.provider === "opencode";
  const smallSteps = small.chain ? chainText(small.chain) : opencodeFirst ? "the role chain" : "OpenCode first, then the role chain";
  const smallTitle = small.mode === "never" ? "Always uses the role chain" : small.mode === "always" ? smallSteps : `With --small: ${smallSteps}`;
  return <li className="card route-card" aria-label={info.skill || role} title={info.task || undefined}>
    <div className="route-row" onClick={(e) => { if (!(e.target as HTMLElement).closest("button,a,select,input,summary")) toggle(); }}>
      <div className="route-role"><strong>{info.skill || role}</strong><small>{role}</small><span className="route-flags">{info.custom && <em>Custom</em>}{edited && <em>Edited</em>}</span></div>
      <RouteChips chain={shownChain} skipped={skipped} routed={routed} opencode={opencode} />
      <span className={`route-small-pill ${small.mode === "never" ? "hollow" : ""}`} title={smallTitle}>{small.mode === "never" ? "Never" : small.mode === "always" ? "Always" : "With --small"}</span>
      <RouteHealth role={role} health={health} />
      <button ref={button} type="button" className="icon route-edit" aria-expanded={open} aria-controls={`route-editor-${role}`} aria-label={`Edit ${info.skill || role} route`} title={open ? "Close editor" : "Edit route"} onClick={toggle}><Pencil size={14} aria-hidden="true" /></button>
    </div>
    {open && <div id={`route-editor-${role}`} ref={editor} className="route-editor" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); toggle(); button.current?.focus(); } }}>
      <section className="route-editor-col"><h3>Chain</h3>{info.task && <p className="muted small-print">{info.task}</p>}<ChainEditor id={role} chain={chain} set={set} /></section>
      <section className="route-editor-col"><h3>Small tasks</h3><SmallTasks role={role} info={info} small={small} set={setSmall} chain={chain} first={smallFirst} /></section>
      <section className="route-editor-col"><ProviderBreakdown role={role} health={health} />{remove && <button type="button" className="ghost small danger-text" onClick={remove}><X size={14} /> Remove this role</button>}</section>
    </div>}
  </li>;
}

// ---- Route history: the saved versions of models.json, from the change history ----
const EFFECT: Record<string, string> = {
  helping: "Helping",
  hurting: "Hurting",
  unclear: "No clear change yet",
  "no-baseline": "Not enough history",
  scanning: "Waiting for logs",
};

type Restore = { run: () => void; disabledBy: string }; // disabledBy: why Restore now is off, "" when it is on

function HistoryRow({ c, all, blocked, base, onUndone, restore, reload }: { c: any; all: any[]; blocked: string; base: string | undefined; onUndone: (routing: any) => void; restore: Restore; reload: () => void }) {
  const { confirm, trigger, open, close } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const roles = c.kind === "auto" ? (Array.isArray(c.roles) && c.roles.length ? c.roles.join(", ") : `${providerName(c.provider || c.after?.route?.provider)} route move`) : roleList(c).join(", ") || "default models";
  const when = stamp(c.at);
  const verdict = c.action !== "undo" && EFFECT[c.impact?.verdict];
  const activeMove = c.kind === "auto" && (c.active || c.after?.route?.auto);
  const undo = async () => {
    setBusy(true);
    setError("");
    const r = await postJson("/changes/undo", { id: c.id, base });
    setBusy(false);
    close(!r.ok);
    if (r.ok) onUndone(r.body?.routing);
    else {
      setError(r.body?.code === "conflict" ? `${(r.body.conflicts || []).join(", ") || roles} has changed since, so nothing was undone. Edit it above.` : r.error);
      reload();
    }
  };
  return (
    <li className="history-row">
      <div className="history-head">
        <time dateTime={new Date(c.at).toISOString()}>{when}</time>
        <span className="badge">{sourceLabel(c)}</span>
        {c.undoneAt && <span className="badge">Undone</span>}
        <b>{changeTitle(c, all)}</b>
        {activeMove && <span className="badge tone-warn">Until {stamp(c.until || c.after?.route?.until)}</span>}
        {activeMove && <button type="button" className="link small" disabled={!!restore.disabledBy} title={restore.disabledBy || undefined} onClick={restore.run}>Restore now</button>}
        {c.canUndo && !confirm && (
          <button ref={trigger} type="button" className="ghost small push" disabled={!!blocked} title={blocked || undefined} aria-label={`Undo this change: ${roles}, ${when}`} onClick={open}>
            <Undo2 size={14} aria-hidden="true" /> Undo this change
          </button>
        )}
      </div>
      <details className="route-details"><summary>Details</summary><RouteDiff diff={c.diff} defaults={c.defaults} /></details>
      {verdict && (
        <a className="link" href={"#models/changes/" + encodeURIComponent(c.id)}>
          Effect: {verdict}
        </a>
      )}
      {confirm && (
        <div className="fix-actions">
          <span>Put {roles} back as it was?</span>
          <button type="button" className="small approve" autoFocus disabled={busy || !!blocked} onClick={undo}>
            {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />} Yes, undo
          </button>
          <button type="button" className="ghost small" disabled={busy} onClick={() => close()}>
            Cancel
          </button>
        </div>
      )}
      {error && (
        <p className="idea-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function RouteHistory({ changes, blocked, base, onUndone, restore }: { changes: Changes; blocked: string; base: string | undefined; onUndone: (routing: any) => void; restore: Restore }) {
  const [all, setAll] = useState(false);
  const rows: any[] = (changes.data?.changes || []).filter((c: any) => c.kind === "route" || c.kind === "auto");
  const shown = all ? rows : rows.slice(0, 5);
  return (
    <section className="card" aria-label="Route history">
      <h2 className="card-title">
        <History size={16} aria-hidden="true" /> Route history <small>{changes.data ? rows.length : ""}</small>
      </h2>
      {blocked && rows.some((c) => c.canUndo) && <p className="muted small-print">{blocked}</p>}
      {!changes.data ? (
        <p className="empty-line">{changes.error ? "Could not load the route history." : "Loading route history…"}</p>
      ) : !rows.length ? (
        <p className="empty-line">No route changes recorded yet.</p>
      ) : (
          <ul className="history-list route-history-list">
          {shown.map((c) => (
            <HistoryRow key={c.id} c={c} all={changes.data.changes} blocked={blocked} base={base} onUndone={onUndone} restore={restore} reload={changes.reload} />
          ))}
        </ul>
      )}
      {rows.length > 5 && (
        <button type="button" className="link" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
    </section>
  );
}

// A new advisor role backed by any installed skill. advisor.py briefs it with that skill's instructions.
const ADD_ROLE_KEY = "mission.addRole";
export const addToAdvisorTeam = (skill: string) => {
  try {
    sessionStorage.setItem(ADD_ROLE_KEY, skill);
  } catch {}
  location.hash = "models/routing";
};
function AddRole({ taken, add, open, setOpen }: { taken: string[]; add: (role: string, c: Custom) => void; open: boolean; setOpen: (open: boolean) => void }) {
  const [skills, setSkills] = useState<{ name: string; description: string }[]>([]);
  const [skill, setSkill] = useState("");
  const [role, setRole] = useState("");
  const [task, setTask] = useState("");
  useEffect(() => {
    let wanted = "";
    try {
      wanted = sessionStorage.getItem(ADD_ROLE_KEY) || "";
      sessionStorage.removeItem(ADD_ROLE_KEY);
    } catch {}
    if (wanted) pick(wanted, true);
    fetch("/skills")
      .then((r) => r.json())
      .then((d) => setSkills((d.skills || []).filter((s: any) => s.installs?.length && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.name)).map((s: any) => ({ name: s.name, description: s.description || "" }))))
      .catch(() => {});
  }, []);
  function pick(name: string, show = false) {
    setSkill(name);
    setRole((r) => r || name.replace(/^team-/, "").slice(0, 40));
    if (show) setOpen(true);
  }
  const desc = skills.find((s) => s.name === skill)?.description || "";
  const bad = !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(role) ? "Role names use lowercase letters, digits, - and _." : taken.includes(role) ? "That role already exists." : !skill ? "Pick a skill." : "";
  if (!open) return null;
  return (
    <section className="card route-card add-role-card" aria-label="Add advisor role">
      <h2 className="card-title">
        <Plus size={16} /> Add a skill to the advisor team
      </h2>
      <p className="muted small-print">advisor.py briefs the new role with the skill's instructions. Call it with <code>advisor.py ROLE</code> once saved.</p>
      <label>
        Skill
        <select value={skill} onChange={(e) => pick(e.target.value)}>
          <option value="">Pick an installed skill…</option>
          {skill && !skills.some((s) => s.name === skill) && <option value={skill}>{skill}</option>}
          {skills.map((s) => (
            <option key={s.name} value={s.name}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Role name
        <input value={role} spellCheck={false} onChange={(e) => setRole(e.target.value.toLowerCase())} />
      </label>
      <label>
        What it should do (one line, optional)
        <input value={task} maxLength={400} placeholder="Give concise, concrete advice for this task." onChange={(e) => setTask(e.target.value)} />
      </label>
      {desc && <p className="muted small-print">{desc}</p>}
      {bad && role && <p className="muted small-print">{bad}</p>}
      <div className="tip-actions">
        <button
          type="button"
          className="small approve"
          disabled={!!bad}
          onClick={() => {
            add(role, { skill, task: task.trim() });
            setOpen(false);
            setRole("");
            setSkill("");
            setTask("");
          }}
        >
          <Plus size={14} /> Add role
        </button>
        <button type="button" className="ghost small" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </section>
  );
}

// Alerts, usage forecasts and provider keys: read again after a route change and when the
// browser tab is shown again.
function useRoutingStatus() {
  const [state, setState] = useState<any>({ loaded: false, attention: null, forecast: null, providers: null });
  const [n, setN] = useState(0);
  useChanged((d) => d.kind === "route" && setN((x) => x + 1));
  useEffect(() => {
    const shown = () => document.visibilityState === "visible" && setN((x) => x + 1);
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, []);
  useEffect(() => {
    let live = true;
    const get = (url: string) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    Promise.all([get("/attention"), get("/forecast"), get("/providers")]).then(([attention, forecast, providers]) => live && setState({ loaded: true, attention, forecast, providers }));
    return () => { live = false; };
  }, [n]);
  return state;
}

function ProviderStrip({ health, changes, status, restore }: { health: Health; changes: Changes; status: any; restore: Restore }) {
  const activeAuto = (changes.data?.changes || []).find((c: any) => c.kind === "auto" && c.active);
  const move = health.data?.route || activeAuto;
  const tries = Object.values(health.data?.roles || {}).flatMap((x: any) => x.providers || []);
  const exhausted = activeExhausted(health.data?.exhausted);
  const [clearing, setClearing] = useState("");
  const [failed, setFailed] = useState("");
  const clear = async (provider: string) => {
    setClearing(provider); setFailed("");
    const r = await postJson("/advisors/exhausted/clear", { provider });
    if (r.ok) health.reload();
    else setFailed(`Could not clear the mark for ${providerName(provider)}: ${r.error}`);
    setClearing("");
  };
  const items = ["antigravity", "claude", "codex", "opencode"].map((provider) => {
    const stats = tries.filter((x: any) => x.provider === provider).reduce((a: any, x: any) => ({ tried: a.tried + (x.tried || 0), worked: a.worked + (x.worked || 0) }), { tried: 0, worked: 0 });
    return providerStatus(provider, { ...status, move, rolesMoved: activeAuto?.roles?.length, stats, stamp, exhausted });
  });
  return <>
    <section className="provider-strip" aria-label="Provider status">{items.map((x) => <div className="provider-cell" key={x.provider}><b>{providerName(x.provider)}</b>
      {exhaustedFor(exhausted, x.provider) ? <>
        <small><span className="badge tone-warn">{x.detail}</span></small>
        <button type="button" className="link small" aria-label={`Clear out-of-usage mark for ${providerName(x.provider)}`} disabled={clearing === x.provider} onClick={() => clear(x.provider)}>Clear</button>
      </> : <><span className={`provider-state ${x.tone}`}>{x.state}</span><small>{x.detail}</small></>}
      {(x.state === "Routed off" || (exhaustedFor(exhausted, x.provider) && health.data?.route?.provider === x.provider)) && <button type="button" className="link small" disabled={!!restore.disabledBy} title={restore.disabledBy || undefined} onClick={restore.run}>Restore now</button>}</div>)}</section>
    {failed && <p className="notice" role="alert">{failed}</p>}
  </>;
}

function RoutingKpis({ health, roleCount }: { health: Health; roleCount: number }) {
  const roles = Object.values(health.data?.roles || {}) as any[];
  const total = health.data?.total;
  const sum = (key: string) => roles.reduce((n, r) => n + (Number(r[key]) || 0), 0);
  const requests = total?.requests ?? sum("requests");
  const firstTry = total?.firstTry ?? sum("firstTry");
  const fallback = total?.fallbackUsed ?? sum("fallbackUsed");
  const quota = total?.quota ?? sum("quota");
  const errors = total?.errors ?? sum("errors");
  const providerTotals = roles.flatMap((r) => r.providers || []).reduce((map: any, p: any) => { const x = map[p.provider] || (map[p.provider] = { quota: 0, errors: 0 }); x.quota += p.quota || 0; x.errors += p.errors || 0; return map; }, {});
  const top = (key: string) => Object.entries(providerTotals).filter(([, v]: any) => v[key]).sort((a: any, b: any) => b[1][key] - a[1][key]).slice(0, 2).map(([p, v]: any) => `${providerName(p)} ${v[key]}`).join(" · ") || "None";
  return <section className="routing-kpis" aria-label="Advisor routing summary">
    <div><small>Advisor calls</small><strong>{requests}</strong><span>{roles.filter((r) => r.requests > 0).length} of {Math.max(roleCount, roles.length)} roles used</span></div>
    <div><small>First try</small><strong>{rate(firstTry, requests)}</strong><span className="kpi-route-bar" role="img" aria-label="First try, fallback, and no answer"><i style={{width:rate(firstTry,requests)}}/><i style={{width:rate(fallback,requests)}}/><i style={{width:rate(Math.max(0,requests-firstTry-fallback),requests)}}/></span></div>
    <div><small>Quota hits</small><strong>{quota}</strong><span>{top("quota")}</span></div>
    <div><small>Errors</small><strong>{errors}</strong><span>{top("errors")}</span></div>
    {total?.medianMs != null && <div><small>Median time</small><strong>{seconds(total.medianMs)}</strong><span>successful calls</span></div>}
  </section>;
}

export function RoutingPanel({ health, changes, onDirty }: { health: Health; changes: Changes; onDirty: (dirty: boolean) => void }) {
  const [routing, setRouting] = useState<any>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; stale?: boolean; skipped?: boolean } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [openRole, setOpenRole] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const status = useRoutingStatus();
  const load = (r: any) => { setRouting(r); setDraft(fromRouting(r)); setOpenRole(""); };
  const fetchRoutes = () => fetch("/team").then((r) => r.json()).then((d) => load(d.routing || { error: d.error || "Routing unavailable" })).catch(() => load({ error: "Could not reach the local server." }));
  useEffect(() => { fetchRoutes(); }, []);
  const base = useMemo(() => routing ? JSON.stringify(fromRouting(routing)) : "", [routing]);
  const dirty = !!draft && JSON.stringify(draft) !== base;
  useEffect(() => onDirty(dirty), [dirty]);
  useChanged((d) => d.kind === "route" && d.from !== "routing" && !dirty && fetchRoutes());
  const hash: string | undefined = routing?.models_hash;
  const send = async (method: "PUT" | "DELETE") => {
    setSaving(true); setNotice(null);
    try {
      const r = await fetch("/team/models" + (method === "DELETE" && hash ? "?base=" + encodeURIComponent(hash) : ""), { method, headers: method === "PUT" ? { "Content-Type": "application/json" } : undefined, body: method === "PUT" && draft ? JSON.stringify({ ...toPayload(draft, routing), base: hash }) : undefined });
      const body = await r.json().catch(() => null);
      if (r.status === 409 && body?.code === "stale") setNotice({ ok: false, stale: true, text: "models.json changed since this page loaded, so nothing was written. Reloading shows the current routes and drops your edits." });
      else if (!r.ok) setNotice({ ok: false, text: body?.error || `Saving failed (${r.status}).` });
      else { load(body.routing); setNotice({ ok: true, text: method === "PUT" ? `Saved to ${body.models_file || "models.json"}. New advisor calls use it right away.` : "Reset to the built-in defaults." }); emitChanged("route", "routing"); }
    } catch { setNotice({ ok: false, text: "Could not reach the local server." }); }
    setSaving(false); setConfirmReset(false);
  };
  const restore = async () => {
    const r = await postJson("/routes/restore", {});
    if (!r.ok) return setNotice({ ok: false, text: r.error || "Could not restore the route." });
    // 200 with restored: false means the file was left as it is: say why.
    setNotice(r.body?.restored === false ? { ok: false, skipped: true, text: `Restore skipped: ${r.body.reason || "nothing was restored"}.` } : { ok: true, text: "Temporary route restored." });
    fetchRoutes();
    emitChanged("route", "routing");
  };
  const onUndone = (next: any) => { if (next?.roles) load(next); else fetchRoutes(); setNotice({ ok: true, text: "Change undone." }); emitChanged("route", "routing"); };
  if (!routing) return <div className="routing-loading skeleton" aria-busy="true"><p className="muted">Loading routes…</p><div className="provider-skeletons" aria-hidden="true"><i/><i/><i/><i/></div></div>;
  const roles = [...Object.keys(routing.roles || {}), ...Object.keys(draft?.custom || {}).filter((r) => !routing.roles?.[r])];
  const saved = fromRouting(routing);
  const changed: string[] = draft ? changedRoles(roles, draft, saved) : [];
  const defaultsChanged = !!draft && (draft.codex_model !== saved.codex_model || draft.opencode_model !== saved.opencode_model || draft.opencode_provider !== saved.opencode_provider);
  const unsaved = changed.length + (defaultsChanged ? 1 : 0);
  const missing = draft ? missingModels(draft) : [];
  const missingText = missing.length ? `Pick a model for ${missing.length === 1 ? missing[0] : `${missing.length} steps (${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ", …" : ""})`} first.` : "";
  const infoOf = (role: string) => routing.roles?.[role] || { skill: draft?.custom[role]?.skill, task: draft?.custom[role]?.task, custom: true, light_default: null };
  const move = health.data?.route || (changes.data?.changes || []).find((c: any) => c.kind === "auto" && c.active);
  const blocked = dirty ? "Save or discard your route edits first." : movedText(move);
  const exhausted: Record<string, any> = activeExhausted(health.data?.exhausted);
  const skipped: Set<string> = new Set([...unavailableProviders(status.attention?.items, status.forecast?.forecasts, status.providers), ...Object.keys(exhausted)]);
  const restoring: Restore = { run: restore, disabledBy: dirty ? blocked : "" };
  const routed = move?.provider || null;
  const noticeLine = notice && <p className={"notice routes-notice" + (notice.ok ? " ok" : "")} role={notice.ok || notice.skipped ? "status" : "alert"}>{notice.ok && <Check size={14}/>}<span>{notice.text} </span>{notice.stale && <button type="button" className="ghost small" onClick={() => { setNotice(null); fetchRoutes(); }}>Reload routes</button>}</p>;
  return <div className="advisors-page routing-page">
    {routing.error ? <><p className="notice">{routing.error}</p>{noticeLine}</> : <>
      {(routing.warnings || []).map((w: string) => <p className="notice" key={w}>{w}</p>)}
      <ProviderStrip health={health} changes={changes} status={status} restore={restoring}/>
      {health.status === "ok" && <RoutingKpis health={health} roleCount={roles.length}/>}
      {health.status === "ok" && health.data.status && <p className="muted small-print routing-status-note">{health.data.status}</p>}
      <section className="routes-panel card" aria-label="Advisor routes">
        <header className={"routes-head" + (dirty ? " dirty" : "")}>
          <h2>Routes <small>({roles.length})</small></h2>
          <div className="route-legend" aria-label="Route chip legend"><span className="answers">Answers next</span><span className="skipped">Skipped</span><span className="routed">Routed off</span><InfoTip label="How chains work">Providers are tried left to right. The first usable provider answers next; quota and sign-in failures are skipped. The coordinator’s own provider is skipped by advisor.py.</InfoTip></div>
          {!addOpen && <button type="button" className="ghost small add-role routes-add" onClick={() => setAddOpen(true)}><Plus size={14}/> Add a skill to the advisor team</button>}
          {dirty && <div className="routes-save"><span>{unsaved} unsaved change{unsaved === 1 ? "" : "s"}{changed.length ? ` in ${changed.join(", ")}` : defaultsChanged ? " in default models" : ""}</span>{move && <small>Saving now keeps {providerName(move.provider)} moved; the restore will be skipped.</small>}<button type="button" className="ghost small" disabled={saving} onClick={() => { setDraft(fromRouting(routing)); setOpenRole(""); setAddOpen(false); }}>Discard</button><button type="button" className="small approve" disabled={saving || !!missing.length} title={missingText || undefined} onClick={() => send("PUT")}>{saving ? "Saving…" : "Save"}</button>{missingText && <small className="route-missing" role="status">{missingText}</small>}</div>}
          {!dirty && missingText && <p className="notice" role="status">Every step now names its model. {missingText}</p>}
        </header>
        {noticeLine}
        {Object.keys(exhausted).length > 0 && <p className="notice routes-notice" role="status">Out of usage, so advisor calls skip it: {Object.entries(exhausted).map(([p, e]) => `${providerName(p)} until ${stamp(Date.parse(e.until))}`).join(", ")}.</p>}
        <AddRole open={addOpen} setOpen={setAddOpen} taken={roles} add={(role, c) => { setDraft({ ...draft!, custom: { ...draft!.custom, [role]: c }, roles: { ...draft!.roles, [role]: [{ provider: "claude", model: "sonnet" }, { provider: "codex", model: "" }] }, small: { ...draft!.small, [role]: { mode: "never", chain: null } } }); setOpenRole(role); }}/>
        {health.status === "absent" && <p className="muted small-print">Advisor health is unavailable; routes and editing still work.</p>}
        {roles.length ? <>
          <div className="route-columns" aria-hidden="true"><span>Role</span><span>Chain <small>(tried left to right)</small></span><span>Small tasks</span><span>Last {health.days} days</span><span/></div>
          <ul className="route-grid" aria-label="Advisor role routes">{roles.map((role) => {
            const info = infoOf(role); const chain = draft!.roles[role] || []; const small = draft!.small[role] || { mode: defaultMode(info), chain: null };
            const edited = !!routing.roles?.[role] && changed.includes(role);
            return <RoleCard key={role} role={role} info={info} health={health} chain={chain} set={(c) => setDraft({ ...draft!, roles: { ...draft!.roles, [role]: c } })} small={small} setSmall={(v) => setDraft({ ...draft!, small: { ...draft!.small, [role]: v } })} opencodeModel={draft!.opencode_model} smallFirst={prefill(routing)({ provider: "opencode", model: "" })} remove={draft!.custom[role] ? () => { const strip = <T,>(m: Record<string,T>) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== role)); setDraft({ ...draft!, custom: strip(draft!.custom), roles: strip(draft!.roles), small: strip(draft!.small) }); setOpenRole(""); } : undefined} open={openRole === role} toggle={() => setOpenRole(openRole === role ? "" : role)} edited={edited} skipped={skipped} routed={routed} opencode={status.providers?.opencode}/>;
          })}</ul>
        </> : <p className="empty-line">No advisor roles are configured.</p>}
      </section>
      <section className="card route-defaults" aria-label="Saved routes">
        <footer><span className="muted" title={routing.models_file || undefined}>{routing.models_file ? "Custom routes in models.json" : "Using built-in defaults"}</span>{confirmReset ? <><span>Remove your custom routes?</span><button type="button" className="small danger" disabled={saving} onClick={() => send("DELETE")}>Yes, reset</button><button type="button" className="ghost small" onClick={() => setConfirmReset(false)}>Cancel</button></> : routing.models_file && <button type="button" className="ghost small" disabled={dirty} title={dirty ? blocked : undefined} onClick={() => setConfirmReset(true)}><RotateCcw size={14}/>Reset to defaults</button>}</footer>
      </section>
    </>}
    <RouteHistory changes={changes} blocked={blocked} base={hash} onUndone={onUndone} restore={restoring}/>
  </div>;
}
