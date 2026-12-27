import React, { useEffect, useMemo, useState } from "react";
import { ArrowUp, ArrowDown, X, Plus, Check, RotateCcw, Loader2, Route, ChevronDown, History, Undo2 } from "lucide-react";
import { useMedia } from "./shell";
import { providerName, emitChanged, useChanged, useConfirm, postJson, roleList, sourceLabel, stamp, type Changes } from "./changes";

// Advisor routing: for each advisor skill (role), the ordered list of
// provider + model to try. Saved to models.json through PUT /team/models.
// The Routing tab of the Models page.
const PROVIDERS = ["antigravity", "claude", "codex"];
// Small-task chains may also use OpenCode (free or cheap models through any OpenCode provider).
const SMALL_PROVIDERS = [...PROVIDERS, "opencode"];
const MODES: [string, string][] = [
  ["never", "Never"],
  ["small", "When the call passes --small"],
  ["always", "Always"],
];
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

const steps = (chain: any[] | null | undefined): Step[] => (chain || []).map(([provider, model]: [string, string | null]) => ({ provider, model: model || "" }));
const fromRouting = (r: any): Draft => {
  const roles = Object.entries<any>(r.roles || {});
  return {
    codex_model: r.codex_model || "",
    opencode_model: r.opencode_model || "",
    opencode_provider: r.opencode_provider && r.opencode_provider !== "nvidia" ? r.opencode_provider : "",
    roles: Object.fromEntries(roles.map(([role, v]) => [role, steps(v.chain)])),
    custom: Object.fromEntries(roles.filter(([, v]) => v.custom).map(([role, v]) => [role, { skill: v.skill || "", task: v.task || "" }])),
    small: Object.fromEntries(roles.map(([role, v]) => [role, { mode: v.light || "never", chain: v.small_chain ? steps(v.small_chain) : null }])),
  };
};
const defaultMode = (info: any) => info?.light_default || "never";
// What PUT /team/models stores: only the small-task settings that differ from advisor.py's defaults.
const toPayload = (d: Draft, routing: any) => {
  const role_options: Record<string, any> = {};
  for (const [role, s] of Object.entries(d.small)) {
    const o: any = {};
    if (s.mode !== defaultMode(routing.roles?.[role])) o.small = s.mode;
    if (s.chain?.length) o.small_chain = s.chain;
    if (Object.keys(o).length) role_options[role] = o;
  }
  return {
    codex_model: d.codex_model,
    opencode_model: d.opencode_model,
    opencode_provider: d.opencode_provider || null,
    roles: d.roles,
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
  chain?.length ? chain.map((s) => providerName(s.provider) + (s.model ? ` (${s.model})` : "")).join(" → ") : "not set";

const metaText = (m: any) => {
  if (!m) return "not set";
  const parts = [];
  if (m.custom) parts.push(`custom role (skill ${m.custom.skill})`);
  if (m.options?.small) parts.push(`small tasks: ${m.options.small}`);
  if (m.options?.small_chain) parts.push(`small-task chain: ${chainText(m.options.small_chain)}`);
  return parts.join(", ") || "not set";
};

export function RouteDiff({ diff, defaults }: { diff?: any[]; defaults?: any[] }) {
  const lines: [string, string, string][] = [
    ...(diff || []).flatMap((d): [string, string, string][] => [
      ...(JSON.stringify(d.before) !== JSON.stringify(d.after) || !d.meta ? [[d.role, chainText(d.before), chainText(d.after)] as [string, string, string]] : []),
      ...(d.meta ? [[d.role + " settings", metaText(d.meta.before), metaText(d.meta.after)] as [string, string, string]] : []),
    ]),
    ...(defaults || []).map((d): [string, string, string] => [d.key, d.from || "not set", d.to || "not set"]),
  ];
  const [all, setAll] = useState(false);
  if (!lines.length) return null;
  const shown = all ? lines : lines.slice(0, 3);
  return (
    <>
      <pre className="fix-preview" dir="ltr">
        {shown.map(([name, from, to]) => (
          <React.Fragment key={name}>
            <span className="del">
              - {name}: {from}
            </span>
            {"\n"}
            <span className="ins">
              + {name}: {to}
            </span>
            {"\n"}
          </React.Fragment>
        ))}
      </pre>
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
  if (health.status === "absent") return null;
  const h = health.data?.roles?.[role];
  const window = `in ${health.data?.days || health.days} days`;
  const bad = (n: number, label: string, cls: string) => <dd className={n ? cls : "muted"}>{`${label} ${n}`}</dd>;
  return (
    <div className="route-health">
      {health.status === "loading" ? (
        <p className="muted">Reading the dispatch log…</p>
      ) : health.status === "error" ? (
        <p className="muted">Health unavailable.</p>
      ) : !h?.requests ? (
        <p className="muted">No advisor calls {window}.</p>
      ) : (
        <>
          <dl>
            {h.requests < 5 ? (
              <dd className="muted">
                {h.requests} {h.requests === 1 ? "call" : "calls"} {window}. Too few for rates.
              </dd>
            ) : (
              <>
                <dd>First try {rate(h.firstTry, h.requests)}</dd>
                <dd>{h.requests} calls</dd>
              </>
            )}
            {bad(h.quota, "Quota", "tone-warn")}
            {bad(h.errors, "Errors", "tone-bad")}
            {h.requests >= 5 && (
              <>
                <dd title="Worked out from the log">Fallback used {rate(h.fallbackUsed, h.requests)}</dd>
                <dd>Median {seconds(h.medianMs)}</dd>
                <dd className="muted">Cost not logged</dd>
              </>
            )}
          </dl>
          {h.providers?.length > 0 && (
            <details>
              <summary>By provider</summary>
              <div className="table-scroll">
                <table className="provider-table">
                  <thead>
                    <tr>
                      <th scope="col">Provider and model</th>
                      <th scope="col">Tried</th>
                      <th scope="col">Worked</th>
                      <th scope="col">Quota</th>
                      <th scope="col">Errors</th>
                      <th scope="col">Median</th>
                    </tr>
                  </thead>
                  <tbody>
                    {h.providers.map((p: any) => (
                      <tr key={p.provider + p.model}>
                        <th scope="row">
                          {providerName(p.provider)} {p.model && <bdi className="muted">{p.model}</bdi>}
                        </th>
                        <td>{p.tried}</td>
                        <td>{p.worked}</td>
                        <td>{p.quota}</td>
                        <td>{p.errors}</td>
                        <td>{seconds(p.medianMs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}

function summaryLine(h: any) {
  if (!h?.requests) return "No advisor calls";
  const first = h.requests < 5 ? `${h.requests} ${h.requests === 1 ? "call" : "calls"}` : `${rate(h.firstTry, h.requests)} first try`;
  return first + (h.quota ? ` · ${h.quota} quota` : "") + (h.errors ? ` · ${h.errors} errors` : "");
}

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

function ChainEditor({ id, chain, set, providers = PROVIDERS }: { id: string; chain: Step[]; set: (c: Step[]) => void; providers?: string[] }) {
  const move = (i: number, d: number) => {
    const next = chain.slice();
    [next[i], next[i + d]] = [next[i + d], next[i]];
    set(next);
  };
  const update = (i: number, patch: Partial<Step>) => set(chain.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const unused = providers.find((p) => !chain.some((s) => s.provider === p)) || "claude";
  return (
    <>
      <ol className="route-chain">
        {chain.map((s, i) => (
          <li key={i}>
            <span className="route-n" title={i ? "Fallback" : "Tried first"}>
              {i + 1}
            </span>
            <select aria-label={`${id} step ${i + 1} provider`} value={s.provider} onChange={(e) => update(i, { provider: e.target.value, model: "" })}>
              {providers.map((p) => (
                <option key={p} value={p}>
                  {providerName(p)}
                </option>
              ))}
            </select>
            <ModelInput id={`${id}-${i}`} provider={s.provider} value={s.model} label={`${id} step ${i + 1} model`} onChange={(v) => update(i, { model: v })} />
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
  );
}

// Small tasks: when the role uses its small-task chain, and which providers/models that chain tries.
function SmallTasks({ role, info, small, set, opencodeModel }: { role: string; info: any; small: Small; set: (s: Small) => void; opencodeModel: string }) {
  const def = defaultMode(info);
  return (
    <div className="route-small">
      <label>
        Small tasks
        <select aria-label={`${role} small tasks`} value={small.mode} onChange={(e) => set({ ...small, mode: e.target.value })}>
          {MODES.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
              {v === def ? " (default)" : ""}
            </option>
          ))}
        </select>
      </label>
      {small.mode !== "never" &&
        (small.chain ? (
          <>
            <p className="muted small-print">Small-task chain, tried instead of the chain above:</p>
            <ChainEditor id={`${role} small`} chain={small.chain} set={(c) => set({ ...small, chain: c })} providers={SMALL_PROVIDERS} />
            <button type="button" className="link" onClick={() => set({ ...small, chain: null })}>
              Use the default small-task chain
            </button>
          </>
        ) : (
          <p className="muted small-print">
            Tries OpenCode ({opencodeModel || "default model"}) first, then the chain above.{" "}
            <button type="button" className="link" onClick={() => set({ ...small, chain: [{ provider: "opencode", model: "" }, { provider: "claude", model: "haiku" }] })}>
              Pick models for small tasks
            </button>
          </p>
        ))}
    </div>
  );
}

// `folds` cards (phone, all but the first) start as a one-line summary of the chain.
function RoleCard({
  role,
  info,
  chain,
  set,
  folds,
  health,
  small,
  setSmall,
  opencodeModel,
  remove,
}: {
  role: string;
  info: any;
  chain: Step[];
  set: (c: Step[]) => void;
  folds: boolean;
  health: Health;
  small: Small;
  setSmall: (s: Small) => void;
  opencodeModel: string;
  remove?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const shut = folds && !open;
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
        <>
          <p className="muted route-summary">{chain.map((s, i) => `${i + 1}. ${providerName(s.provider)}`).join(" → ")}</p>
          {health.status === "ok" && <p className="muted route-summary">{summaryLine(health.data.roles?.[role])}</p>}
        </>
      ) : (
        <>
          {info.task && <p className="muted route-task">{info.task}</p>}
          <ChainEditor id={role} chain={chain} set={set} />
          <SmallTasks role={role} info={info} small={small} set={setSmall} opencodeModel={opencodeModel} />
          <RouteHealth role={role} health={health} />
          {remove && (
            <button type="button" className="ghost small danger-text" onClick={remove}>
              <X size={14} /> Remove this role
            </button>
          )}
        </>
      )}
    </section>
  );
}

// ---- Route history: the saved versions of models.json, from the change history ----
const EFFECT: Record<string, string> = {
  helping: "Helping",
  hurting: "Hurting",
  unclear: "No clear change yet",
  "no-baseline": "Not enough history",
  scanning: "Waiting for logs",
};

function HistoryRow({ c, blocked, base, onUndone, reload }: { c: any; blocked: string; base: string | undefined; onUndone: (routing: any) => void; reload: () => void }) {
  const { confirm, trigger, open, close } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const roles = roleList(c).join(", ") || "default models";
  const when = stamp(c.at);
  const verdict = c.action !== "undo" && EFFECT[c.impact?.verdict];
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
        <b>{roles}</b>
        {c.canUndo && !confirm && (
          <button ref={trigger} type="button" className="ghost small push" disabled={!!blocked} title={blocked || undefined} aria-label={`Undo this change: ${roles}, ${when}`} onClick={open}>
            <Undo2 size={14} aria-hidden="true" /> Undo this change
          </button>
        )}
      </div>
      <RouteDiff diff={c.diff} defaults={c.defaults} />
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

function RouteHistory({ changes, blocked, base, onUndone }: { changes: Changes; blocked: string; base: string | undefined; onUndone: (routing: any) => void }) {
  const [all, setAll] = useState(false);
  const rows: any[] = (changes.data?.changes || []).filter((c: any) => c.kind === "route");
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
        <ul className="history-list">
          {shown.map((c) => (
            <HistoryRow key={c.id} c={c} blocked={blocked} base={base} onUndone={onUndone} reload={changes.reload} />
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
function AddRole({ taken, add }: { taken: string[]; add: (role: string, c: Custom) => void }) {
  const [skills, setSkills] = useState<{ name: string; description: string }[]>([]);
  const [open, setOpen] = useState(false);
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
  if (!open)
    return (
      <button type="button" className="ghost small add-role" onClick={() => setOpen(true)}>
        <Plus size={14} /> Add a skill to the advisor team
      </button>
    );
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
      {desc && <p className="muted small-print">{desc}</p>}
      <label>
        Role name
        <input value={role} spellCheck={false} onChange={(e) => setRole(e.target.value.toLowerCase())} />
      </label>
      <label>
        What it should do (one line, optional)
        <input value={task} maxLength={400} placeholder="Give concise, concrete advice for this task." onChange={(e) => setTask(e.target.value)} />
      </label>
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

export function RoutingPanel({ health, changes, onDirty }: { health: Health; changes: Changes; onDirty: (dirty: boolean) => void }) {
  const [routing, setRouting] = useState<any>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; stale?: boolean } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const phone = useMedia("(max-width: 759.98px)");
  const load = (r: any) => {
    setRouting(r);
    setDraft(fromRouting(r));
  };
  const fetchRoutes = () =>
    fetch("/team")
      .then((r) => r.json())
      .then((d) => load(d.routing || { error: d.error || "Routing unavailable" }))
      .catch(() => setRouting({ error: "Could not reach the local server." }));
  useEffect(() => {
    fetchRoutes();
  }, []);
  const base = useMemo(() => (routing ? JSON.stringify(fromRouting(routing)) : ""), [routing]);
  const dirty = !!draft && JSON.stringify(draft) !== base;
  useEffect(() => onDirty(dirty), [dirty]);
  // Routes changed elsewhere: reload, unless that would drop an unsaved draft
  // (the save is then refused as stale, and says so).
  useChanged((d) => d.kind === "route" && d.from !== "routing" && !dirty && fetchRoutes());
  const hash: string | undefined = routing?.models_hash;
  const send = async (method: "PUT" | "DELETE") => {
    setSaving(true);
    setNotice(null);
    try {
      const r = await fetch("/team/models" + (method === "DELETE" && hash ? "?base=" + encodeURIComponent(hash) : ""), {
        method,
        headers: method === "PUT" ? { "Content-Type": "application/json" } : undefined,
        body: method === "PUT" && draft ? JSON.stringify({ ...toPayload(draft, routing), base: hash }) : undefined,
      });
      const body = await r.json().catch(() => null);
      if (r.status === 409 && body?.code === "stale")
        setNotice({ ok: false, stale: true, text: "models.json changed since this page loaded, so nothing was written. Reloading shows the current routes and drops your edits." });
      else if (!r.ok) setNotice({ ok: false, text: body?.error || `Saving failed (${r.status}).` });
      else {
        load(body.routing);
        setNotice({ ok: true, text: method === "PUT" ? `Saved to ${body.models_file || "models.json"}. New advisor calls use it right away.` : "Reset to the built-in defaults." });
        emitChanged("route", "routing");
      }
    } catch {
      setNotice({ ok: false, text: "Could not reach the local server." });
    }
    setSaving(false);
    setConfirmReset(false);
  };
  const onUndone = (next: any) => {
    if (next?.roles) load(next);
    else fetchRoutes();
    setNotice({ ok: true, text: "Change undone." });
    emitChanged("route", "routing");
  };
  if (!routing) return <p className="empty-line">Loading advisor routes…</p>;
  const roles = [...Object.keys(routing.roles || {}), ...Object.keys(draft?.custom || {}).filter((r) => !routing.roles?.[r])];
  const infoOf = (role: string) => routing.roles?.[role] || { skill: draft?.custom[role]?.skill, task: draft?.custom[role]?.task, custom: true, light_default: null };
  const move = health.data?.route || (changes.data?.changes || []).find((c: any) => c.kind === "auto" && c.active);
  const moved = movedText(move);
  const blocked = dirty ? "Save or discard your route edits first." : moved;
  return (
    <div className="advisors-page">
      {Object.entries(KNOWN_MODELS).map(([p, list]) => (
        <datalist id={"models-" + p} key={p}>
          {list.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      ))}
      <p className="muted small-print">
        Number 1 is tried first; the rest are fallbacks when it fails or hits a usage limit. Leave a model empty for the provider's default.
        {health.status !== "absent" && " Health counts advisor.py calls only, not native or delegated workers."}
      </p>
      {moved && <p className="notice info">{moved}</p>}
      {routing.error && <p className="notice">{routing.error}</p>}
      {(routing.warnings || []).map((w: string) => (
        <p className="notice" key={w}>
          {w}
        </p>
      ))}
      {health.status === "ok" && health.data.status && <p className="muted small-print">{health.data.status}</p>}
      {notice && (
        <p className={"notice" + (notice.ok ? " ok" : "")} role={notice.ok ? "status" : "alert"}>
          {notice.ok && <Check size={14} aria-hidden="true" />}
          <span>{notice.text} </span>
          {notice.stale && (
            <button
              type="button"
              className="ghost small"
              onClick={() => {
                setNotice(null);
                fetchRoutes();
              }}
            >
              Reload routes
            </button>
          )}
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
                info={infoOf(role)}
                health={health}
                chain={draft.roles[role] || []}
                set={(c) => setDraft({ ...draft, roles: { ...draft.roles, [role]: c } })}
                small={draft.small[role] || { mode: defaultMode(infoOf(role)), chain: null }}
                setSmall={(v) => setDraft({ ...draft, small: { ...draft.small, [role]: v } })}
                opencodeModel={draft.opencode_model}
                remove={
                  draft.custom[role]
                    ? () => {
                        const strip = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== role));
                        setDraft({ ...draft, custom: strip(draft.custom), roles: strip(draft.roles), small: strip(draft.small) });
                      }
                    : undefined
                }
              />
            ))}
          </div>
          <AddRole
            taken={roles}
            add={(role, c) =>
              setDraft({
                ...draft,
                custom: { ...draft.custom, [role]: c },
                roles: { ...draft.roles, [role]: [{ provider: "claude", model: "sonnet" }, { provider: "codex", model: "" }] },
                small: { ...draft.small, [role]: { mode: "never", chain: null } },
              })
            }
          />
          <section className="card route-defaults" aria-label="Default models">
            <h2 className="card-title">
              <Route size={16} /> Default models
            </h2>
            <label>
              Codex, when a step leaves the model empty
              <ModelInput id="codex-default" provider="codex" value={draft.codex_model} label="Codex default model" onChange={(v) => setDraft({ ...draft, codex_model: v })} />
            </label>
            <label>
              OpenCode model (default first step for small tasks)
              <ModelInput id="opencode-default" provider="opencode" value={draft.opencode_model} label="OpenCode model" onChange={(v) => setDraft({ ...draft, opencode_model: v })} />
            </label>
            <label>
              OpenCode provider (the API key is set in Settings → Providers &amp; keys)
              <input
                className="model-input"
                value={draft.opencode_provider}
                placeholder="nvidia"
                spellCheck={false}
                aria-label="OpenCode provider"
                onChange={(e) => setDraft({ ...draft, opencode_provider: e.target.value.trim() })}
              />
            </label>
          </section>
        </>
      )}
      <RouteHistory changes={changes} blocked={blocked} base={hash} onUndone={onUndone} />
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
