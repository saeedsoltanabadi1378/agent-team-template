import React, { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  Trophy,
  Route,
  RefreshCw,
  SlidersHorizontal,
  ArrowUp,
  ArrowDown,
  Plus,
  X,
  RotateCcw,
  Check,
} from "lucide-react";
import { aggregate, totals, stepStats, providerNames, outcomes, logModel } from "./team-stats.mjs";

const SUBSCRIPTION_PROVIDERS = ["antigravity", "claude", "codex"] as const;
const DEFAULT_MODEL_FOR_PROVIDER: Record<string, string> = {
  antigravity: "gemini-4-neon-medium",
  claude: "sonnet",
  codex: "",
};
const KNOWN_MODELS: Record<string, string[]> = {
  antigravity: [
    "gemini-4-neon-low",
    "gemini-4-neon-medium",
    "gemini-4-neon-high",
    "gemini-4-neon-xhigh",
    "gemini-4-carbon-low",
    "gemini-4-carbon-medium",
    "gemini-4-carbon-high",
    "gemini-4-helium-low",
    "gemini-4-helium-medium",
    "gemini-4-helium-high",
    "gemini-4-helium-xhigh",
    "gemini-4-hydrogen-low",
    "gemini-4-hydrogen-medium",
    "gemini-4-hydrogen-high",
    "gemini-4-hydrogen-xhigh",
    "claude-opus-5-5-low",
    "claude-opus-5-5-medium",
    "claude-opus-5-5-high",
    "claude-sonnet-5-5-low",
    "claude-sonnet-5-5-medium",
    "claude-sonnet-5-5-high",
  ],
  claude: [
    "sonnet",
    "opus",
    "haiku",
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-fable-5-2",
    "claude-haiku-5-5",
  ],
  codex: [
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.1-terra",
    "gpt-6-luna",
  ],
  opencode: [
    "nvidia/nemotron-3-ultra-550b-a55b",
  ],
};
const CUSTOM_SENTINEL = "__custom__";

const DAY = 86400000;
const windows: [string, number][] = [
  ["24h", DAY],
  ["7d", 7 * DAY],
  ["30d", 30 * DAY],
  ["All", Infinity],
];
const groupings: [string, string][] = [
  ["model", "Provider · model"],
  ["role", "Role"],
  ["role-model", "Role × model"],
];
const pct = (x: number | null) => (x == null ? "—" : Math.round(x * 100) + "%");
const secs = (ms: number | null) =>
  ms == null ? "—" : ms < 60000 ? (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + "s" : Math.round(ms / 60000) + "m";
const ago = (t: number, now: number) => {
  const m = Math.round((now - t) / 60000);
  return m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago";
};
const who = (p: string | null, m: string | null) =>
  p ? (providerNames[p as keyof typeof providerNames] || p) + (m ? " · " + m : " · (default model)") : "";

function Bar({ g }: { g: any }) {
  return (
    <span className="outcome-bar" title={outcomes.map((o) => `${o} ${g[o]}`).join(" · ")}>
      {outcomes.map((o) => (g[o] ? <i key={o} className={o} style={{ flexGrow: g[o] }} /> : null))}
    </span>
  );
}

function Scoreboard({ rows, status, now }: { rows: any[]; status: string | null; now: number }) {
  const [win, setWin] = useState("7d");
  const [by, setBy] = useState("model");
  const span = windows.find((w) => w[0] === win)![1];
  const since = span === Infinity ? 0 : now - span;
  const groups = useMemo(() => aggregate(rows, { since, by }), [rows, since, by]);
  const t = useMemo(() => totals(rows, since), [rows, since]);
  return (
    <div className="team-body">
      <div className="team-controls">
        <span role="group" aria-label="Time window">
          {windows.map(([id]) => (
            <button key={id} aria-pressed={win === id} onClick={() => setWin(id)}>
              {id}
            </button>
          ))}
        </span>
        <span role="group" aria-label="Group by">
          {groupings.map(([id, label]) => (
            <button key={id} aria-pressed={by === id} onClick={() => setBy(id)}>
              {label}
            </button>
          ))}
        </span>
      </div>
      <div className="team-totals">
        <b>{t.n}</b> attempts · <b className="success">{pct(t.n ? t.success / t.n : null)}</b> success ·{" "}
        <b className="quota">{t.quota}</b> quota · <b className="auth">{t.auth}</b> sign-in ·{" "}
        <b className="error">{t.error}</b> error
      </div>
      {groups.length === 0 ? (
        <p className="empty">
          {status || "No advisor attempts in this window."} Each advisor.py call adds one line per attempt to the
          dispatch log (metadata only).
        </p>
      ) : (
        <div className="md-table">
          <table className="score">
            <thead>
              <tr>
                {by !== "model" && <th>Role</th>}
                {by !== "role" && <th>Provider · model</th>}
                <th>Attempts</th>
                <th>Success</th>
                <th>Outcomes</th>
                <th>Median time</th>
                <th>Last used</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.key}>
                  {by !== "model" && <td>{g.role}</td>}
                  {by !== "role" && <td>{who(g.provider, g.model)}</td>}
                  <td>{g.n}</td>
                  <td className={g.rate >= 0.8 ? "good" : g.rate >= 0.5 ? "meh" : "bad"}>{pct(g.rate)}</td>
                  <td>
                    <Bar g={g} />
                  </td>
                  <td title="successful attempts only">{secs(g.medianMs)}</td>
                  <td>{ago(g.last, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <footer>
        Attempts, not tasks: one call that falls back counts once per provider tried. Success means a non-empty
        reply, not that the advice was right. Times are wall-clock per attempt.
      </footer>
    </div>
  );
}

function Step({ i, p, m, role, rows, since }: any) {
  const s = stepStats(rows, role, p, m, since);
  return (
    <span className={"step " + p}>
      <small>{i}</small>
      {providerNames[p as keyof typeof providerNames] || p}
      <code>{logModel(p, m) || "default model"}</code>
      <em title="last 30 days, this role">{s.n ? `${pct(s.rate)} of ${s.n}` : "no data"}</em>
    </span>
  );
}

type DraftStep = { provider: string; model: string };
type DraftState = {
  codex_model: string;
  opencode_model: string;
  roles: Record<string, DraftStep[]>;
};

function draftFromRouting(data: any): DraftState {
  const roles: Record<string, DraftStep[]> = {};
  for (const [role, r] of Object.entries<any>(data.roles || {})) {
    roles[role] = (r.chain || []).map(([provider, model]: [string, string | null]) => ({
      provider,
      model: model || "",
    }));
  }
  return {
    codex_model: data.codex_model || "",
    opencode_model: data.opencode_model || "",
    roles,
  };
}

function ModelPicker({
  ariaLabel,
  value,
  options,
  defaultLabel,
  placeholder,
  onChange,
}: {
  ariaLabel: string;
  value: string;
  options: string[];
  defaultLabel: string;
  placeholder: string;
  onChange: (next: string) => void;
}) {
  const isKnown = value === "" || options.includes(value);
  const [customMode, setCustomMode] = useState(!isKnown);
  useEffect(() => {
    if (value !== "" && !options.includes(value)) setCustomMode(true);
  }, [value, options]);

  if (customMode) {
    return (
      <span className="model-custom">
        <input
          aria-label={ariaLabel}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
        />
        <button
          type="button"
          title="Pick from model list"
          onClick={() => {
            setCustomMode(false);
            if (value && !options.includes(value)) onChange(options[0] || "");
          }}
        >
          List
        </button>
      </span>
    );
  }
  return (
    <select
      aria-label={ariaLabel}
      className="model-select"
      value={value}
      onChange={(e) => {
        if (e.target.value === CUSTOM_SENTINEL) {
          setCustomMode(true);
        } else {
          onChange(e.target.value);
        }
      }}
    >
      <option value="">{defaultLabel}</option>
      {options.map((m) => (
        <option key={m} value={m}>
          {m}
        </option>
      ))}
      <option value={CUSTOM_SENTINEL}>Custom model…</option>
    </select>
  );
}

function Routing({
  data,
  rows,
  now,
  initial,
  onRoutingSaved,
}: {
  data: any;
  rows: any[];
  now: number;
  initial: string;
  onRoutingSaved: (nextRouting: any) => void;
}) {
  const coords: string[] = data.coordinators || [];
  const [coord, setCoord] = useState(coords.includes(initial) ? initial : coords[0] || "claude");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const since = now - 30 * DAY;

  const modelSuggestions = useMemo(() => {
    const map: Record<string, Set<string>> = {
      antigravity: new Set(KNOWN_MODELS.antigravity),
      claude: new Set(KNOWN_MODELS.claude),
      codex: new Set(KNOWN_MODELS.codex),
      opencode: new Set(KNOWN_MODELS.opencode),
    };
    if (data.codex_model) map.codex.add(data.codex_model);
    if (data.opencode_model) map.opencode.add(data.opencode_model);
    for (const r of Object.values<any>(data.roles || {})) {
      for (const [p, m] of r.chain || []) {
        if (m && map[p]) map[p].add(m);
      }
    }
    for (const row of rows) {
      if (row.model && map[row.provider]) map[row.provider].add(row.model);
    }
    return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, [...v]]));
  }, [data.roles, data.codex_model, data.opencode_model, rows]);

  if (data.error) return <p className="empty">Routing unavailable: {data.error}</p>;

  const startEdit = () => {
    setDraft(draftFromRouting(data));
    setEditing(true);
    setConfirmReset(false);
    setNotice(null);
  };

  const cancelEdit = () => {
    setEditing(false);
    setDraft(null);
    setConfirmReset(false);
    setNotice(null);
  };

  const updateRole = (role: string, updater: (chain: DraftStep[]) => DraftStep[]) => {
    setDraft((prev) => (prev ? { ...prev, roles: { ...prev.roles, [role]: updater(prev.roles[role] || []) } } : prev));
  };

  const moveStep = (role: string, idx: number, dir: -1 | 1) => {
    updateRole(role, (chain) => {
      const next = [...chain];
      const target = idx + dir;
      if (target < 0 || target >= next.length) return chain;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const changeProvider = (role: string, idx: number, provider: string) => {
    updateRole(role, (chain) =>
      chain.map((s, i) =>
        i === idx
          ? {
              provider,
              model: s.provider === provider ? s.model : (DEFAULT_MODEL_FOR_PROVIDER[provider] ?? ""),
            }
          : s,
      ),
    );
  };

  const changeStep = (role: string, idx: number, patch: Partial<DraftStep>) => {
    updateRole(role, (chain) => chain.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };

  const removeStep = (role: string, idx: number) => {
    updateRole(role, (chain) => (chain.length <= 1 ? chain : chain.filter((_, i) => i !== idx)));
  };

  const addStep = (role: string) => {
    updateRole(role, (chain) => {
      const lastProvider = chain[chain.length - 1]?.provider;
      const used = new Set(chain.map((s) => s.provider));
      const nextProvider =
        SUBSCRIPTION_PROVIDERS.find((p) => !used.has(p)) ||
        SUBSCRIPTION_PROVIDERS.find((p) => p !== lastProvider) ||
        "claude";
      const defaultModel = nextProvider === "claude" ? "sonnet" : nextProvider === "antigravity" ? "gemini-4-neon-medium" : "";
      return [...chain, { provider: nextProvider, model: defaultModel }];
    });
  };

  const saveConfig = async () => {
    if (!draft) return;
    setSaving(true);
    setNotice(null);
    try {
      const payload = {
        codex_model: draft.codex_model.trim() || null,
        opencode_model: draft.opencode_model.trim() || null,
        roles: Object.fromEntries(
          Object.entries(draft.roles).map(([role, chain]) => [
            role,
            chain.map((s) => ({ provider: s.provider, model: s.model.trim() || null })),
          ]),
        ),
      };
      const res = await fetch("/team/models", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const out = await res.json();
      if (!res.ok || out.error) {
        setNotice({ kind: "err", text: out.error || `Save failed (HTTP ${res.status})` });
      } else {
        onRoutingSaved(out.routing);
        setEditing(false);
        setDraft(null);
        setNotice({ kind: "ok", text: `Saved to ${out.models_file || data.models_target || "models.json"}` });
      }
    } catch {
      setNotice({ kind: "err", text: "Could not reach the local server to save." });
    } finally {
      setSaving(false);
    }
  };

  const resetConfig = async () => {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch("/team/models", { method: "DELETE" });
      const out = await res.json();
      if (!res.ok || out.error) {
        setNotice({ kind: "err", text: out.error || `Reset failed (HTTP ${res.status})` });
      } else {
        onRoutingSaved(out.routing);
        setEditing(false);
        setDraft(null);
        setConfirmReset(false);
        setNotice({ kind: "ok", text: "Reset to built-in defaults." });
      }
    } catch {
      setNotice({ kind: "err", text: "Could not reach the local server to reset." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="team-body">
      <div className="team-controls">
        {!editing && (
          <span role="group" aria-label="Coordinator">
            <small>Coordinator</small>
            {coords.map((c) => (
              <button key={c} aria-pressed={coord === c} onClick={() => setCoord(c)}>
                {providerNames[c as keyof typeof providerNames] || c}
              </button>
            ))}
          </span>
        )}
        <span className="route-actions">
          {!editing ? (
            <button onClick={startEdit}>
              <SlidersHorizontal /> Configure models &amp; order
            </button>
          ) : (
            <>
              <button className="primary-btn" disabled={saving} onClick={saveConfig}>
                <Check /> {saving ? "Saving…" : "Save changes"}
              </button>
              <button disabled={saving} onClick={cancelEdit}>
                Cancel
              </button>
              {data.models_file && (
                <button className={confirmReset ? "danger-btn" : ""} disabled={saving} onClick={resetConfig}>
                  <RotateCcw /> {confirmReset ? "Confirm reset to defaults" : "Reset to defaults"}
                </button>
              )}
            </>
          )}
        </span>
      </div>

      {notice && <p className={notice.kind === "err" ? "team-error" : "team-saved"}>{notice.text}</p>}

      <p className="team-source">
        Models from <b>{data.models_file || "built-in defaults"}</b>
        {editing && !data.models_file && data.models_target ? <> (saving creates <code>{data.models_target}</code>)</> : null} ·
        Codex model <code>{data.codex_model || "(CLI default)"}</code> · engine {data.advisor}
      </p>
      {(data.warnings || []).map((w: string) => (
        <p key={w} className="team-warning">
          {w}
        </p>
      ))}

      {editing && draft ? (
        <>
          <div className="global-models">
            <label>
              <span>Codex default model</span>
              <ModelPicker
                ariaLabel="Codex default model"
                value={draft.codex_model}
                options={modelSuggestions.codex || []}
                defaultLabel="(CLI default from ~/.codex/config.toml)"
                placeholder="e.g. gpt-6.3-astra"
                onChange={(next) => setDraft({ ...draft, codex_model: next })}
              />
            </label>
            <label>
              <span>OpenCode model (light / --small roles)</span>
              <ModelPicker
                ariaLabel="OpenCode model"
                value={draft.opencode_model}
                options={modelSuggestions.opencode || []}
                defaultLabel="(built-in default: nvidia/nemotron-3-ultra-550b-a55b)"
                placeholder="e.g. nvidia/nemotron-3-ultra-550b-a55b"
                onChange={(next) => setDraft({ ...draft, opencode_model: next })}
              />
            </label>
          </div>
          <div className="routes">
            {Object.entries(data.roles || {}).map(([role, r]: [string, any]) => {
              const chain = draft.roles[role] || [];
              const hasConsecutiveSame = chain.some((s, i) => i > 0 && chain[i - 1].provider === s.provider);
              return (
                <article key={role} className="editing">
                  <header>
                    <b>{role}</b>
                    <small>{r.skill}</small>
                    {r.light === "always" && <em>OpenCode first</em>}
                    <button
                      type="button"
                      className="add-step"
                      disabled={chain.length >= 12}
                      onClick={() => addStep(role)}
                    >
                      <Plus /> Fallback
                    </button>
                  </header>
                  <div className="edit-chain">
                    {chain.map((step, i) => (
                      <div key={i} className={"edit-step " + step.provider}>
                        <span className="step-num">{i + 1}</span>
                        <span className="step-move">
                          <button
                            type="button"
                            aria-label={`Move ${role} step ${i + 1} up`}
                            disabled={i === 0}
                            onClick={() => moveStep(role, i, -1)}
                          >
                            <ArrowUp />
                          </button>
                          <button
                            type="button"
                            aria-label={`Move ${role} step ${i + 1} down`}
                            disabled={i === chain.length - 1}
                            onClick={() => moveStep(role, i, 1)}
                          >
                            <ArrowDown />
                          </button>
                        </span>
                        <select
                          aria-label={`${role} step ${i + 1} provider`}
                          value={step.provider}
                          onChange={(e) => changeProvider(role, i, e.target.value)}
                        >
                          {SUBSCRIPTION_PROVIDERS.map((p) => (
                            <option key={p} value={p}>
                              {providerNames[p as keyof typeof providerNames] || p}
                            </option>
                          ))}
                        </select>
                        <ModelPicker
                          ariaLabel={`${role} step ${i + 1} model`}
                          value={step.model}
                          options={modelSuggestions[step.provider] || []}
                          defaultLabel={step.provider === "codex" ? "(Codex default)" : "(CLI default)"}
                          placeholder="model name"
                          onChange={(next) => changeStep(role, i, { model: next })}
                        />
                        <button
                          type="button"
                          className="remove-step"
                          aria-label={`Remove ${role} step ${i + 1}`}
                          disabled={chain.length <= 1}
                          onClick={() => removeStep(role, i)}
                        >
                          <X />
                        </button>
                      </div>
                    ))}
                  </div>
                  {hasConsecutiveSame && (
                    <p className="team-warning">
                      Consecutive steps on the same provider share one subscription limit.
                    </p>
                  )}
                </article>
              );
            })}
          </div>
          <footer>
            Order is tried top to bottom. In auto mode, the active coordinator&apos;s own provider is skipped
            automatically. Leave a model blank to use that CLI&apos;s default model.
          </footer>
        </>
      ) : (
        <>
          <div className="routes">
            {Object.entries(data.roles || {}).map(([role, r]: [string, any]) => {
              const plan = r.plans?.[coord] || { normal: [] };
              const skipped = (r.chain || []).filter(([p]: [string]) => p === coord);
              return (
                <article key={role}>
                  <header>
                    <b>{role}</b>
                    <small>{r.skill}</small>
                    {r.light === "always" && <em>OpenCode first</em>}
                  </header>
                  <div className="chain">
                    {plan.normal.length ? (
                      plan.normal.map(([p, m]: [string, string], i: number) => (
                        <Step key={i} i={i + 1} p={p} m={m} role={role} rows={rows} since={since} />
                      ))
                    ) : (
                      <span className="none">No external advisor: the coordinator uses its native workers</span>
                    )}
                  </div>
                  {plan.small && (
                    <div className="chain small-chain">
                      <small>with --small</small>
                      {plan.small.map(([p, m]: [string, string], i: number) => (
                        <Step key={i} i={i + 1} p={p} m={m} role={role} rows={rows} since={since} />
                      ))}
                    </div>
                  )}
                  {skipped.length > 0 && (
                    <p className="skipped">
                      Skipped as the coordinator:{" "}
                      {skipped
                        .map(([p, m]: [string, string]) => who(p, m || (p === "codex" ? data.codex_model : null)))
                        .join(", ")}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
          <footer>
            Order is what advisor.py --dry-run would try; the first provider that answers wins. Percentages are this
            role&apos;s success rate on that exact provider and model over the last 30 days.
          </footer>
        </>
      )}
    </div>
  );
}

export function TeamPanel({ demo, coordinator, defaultOpen = false }: { demo: boolean; coordinator: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [tab, setTab] = useState("score");
  const [data, setData] = useState<any>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now());
  const load = () =>
    fetch("/team")
      .then((r) => r.json())
      .then((d) => {
        setData(d);
        setFailed(false);
        setNow(Date.now());
      })
      .catch(() => setFailed(true));
  useEffect(() => {
    if (!open || demo) return;
    load();
    const id = setInterval(load, 15000);
    return () => clearInterval(id);
  }, [open, demo]);
  if (demo) return null;
  const rows = data?.scoreboard?.rows || [];
  return (
    <details className="team-panel" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        <ChevronDown /> Advisors &amp; routing
        <small className="plan-source">all sessions · from the dispatch log and advisor.py</small>
      </summary>
      <div className="tabs">
        <button aria-pressed={tab === "score"} onClick={() => setTab("score")}>
          <Trophy />
          Scoreboard
        </button>
        <button aria-pressed={tab === "route"} onClick={() => setTab("route")}>
          <Route />
          Routing
        </button>
        <button onClick={load} aria-label="Refresh">
          <RefreshCw />
        </button>
      </div>
      {failed && <p className="empty">Could not load team data from the local server.</p>}
      {!data && !failed && <p className="empty">Loading…</p>}
      {data?.error && <p className="empty">{data.error}</p>}
      {data &&
        !data.error &&
        (tab === "score" ? (
          <Scoreboard rows={rows} status={data.scoreboard?.status || null} now={now} />
        ) : (
          <Routing
            data={data.routing || {}}
            rows={rows}
            now={now}
            initial={coordinator}
            onRoutingSaved={(nextRouting) => {
              setData((prev: any) => (prev ? { ...prev, routing: nextRouting } : prev));
              setNow(Date.now());
            }}
          />
        ))}
    </details>
  );
}
