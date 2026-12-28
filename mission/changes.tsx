import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Wrench, Route, Shuffle, BookOpen, Sparkles, ChevronDown, Check, Loader2, Undo2, FolderGit2 } from "lucide-react";

// The change history (GET /changes): what was changed, what happened afterwards,
// and Keep / Undo. Shared by the Models hub and the Report.

// ---- names and formats ----
export const PROVIDER_NAME: Record<string, string> = { antigravity: "Antigravity", claude: "Claude", codex: "Codex", opencode: "OpenCode" };
export const providerName = (p: string) => PROVIDER_NAME[p] || p;
export const modelName = (m: string | null | undefined) => (m && /^(opus|sonnet|haiku|fable)$/.test(m) ? m[0].toUpperCase() + m.slice(1) : m || "");

export const shortDay = (t: number) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
export const stamp = (t: number) => new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const clock = (t: number) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayHeading = (t: number) => {
  const d = new Date(t);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(d.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) });
};

// `code` spans inside server text.
export const rich = (s: string) => s.split(/(`[^`]+`)/).map((p, i) => (p.startsWith("`") ? <code key={i}>{p.slice(1, -1)}</code> : p));

export const makes = (c: any) => ["apply", "set", "reset", "create"].includes(c.action);
export const roleList = (c: any): string[] => (c.roles?.length ? c.roles : (c.diff || []).map((d: any) => d.role));
const TARGET: Record<string, string> = { claude: "Claude", codex: "Codex", "project-claude": "Claude, project", "project-agents": "AGENTS.md, project" };

const PROJECT_EDIT: Record<string, string> = {
  profile: "Project profile saved",
  pointer: "Instruction file pointed at AGENTS.md",
  topic: "Shared topic created",
  promote: "Note added to shared knowledge",
  note: "Note added to shared knowledge",
};

// Titles are built here from ids and model or provider names only.
export function changeTitle(c: any, all: any[] = []): string {
  if (c.action === "undo") {
    const of = all.find((x) => x.id === c.undoOf);
    if (of) return "Undid: " + changeTitle(of, all);
    return c.kind === "route" ? "Undid a route change" : "Undid a change";
  }
  const provider = providerName(c.provider || c.ref || "");
  if (c.kind === "auto") {
    if (c.action === "restore") return `Routes restored after ${provider}’s limit`;
    if (c.action === "restore-skipped") return `Restore skipped for ${provider}: routes had changed`;
    return `Routes moved off ${provider}`;
  }
  if (c.kind === "project") return PROJECT_EDIT[c.what] || "Project files edited";
  if (c.kind === "skill") return `Skill created: ${c.skill || c.ref}`;
  if (c.kind === "rule") return `${c.source === "analysis" ? "Rule from analysis" : "Learned rule"} added (${TARGET[c.target] || c.host || "Claude"})`;
  if (c.kind === "route") {
    if (c.action === "reset") return "Routes reset to defaults";
    const roles = roleList(c);
    const first = c.diff?.[0]?.after?.[0]?.provider;
    if (c.source === "suggestion" && roles.length === 1 && first) return `${providerName(first)} first for ${roles[0]}`;
    if (c.source === "setup") return "Advisor routes set up";
    if (roles.length === 1) return `${roles[0]} route changed`;
    if (roles.length) return `Routes changed for ${roles.length} roles`;
    return "Default models changed";
  }
  const to = modelName(c.alias?.to || c.model?.to);
  if (c.fixKind === "codex-profile") return "Light Codex profile" + (to ? " on " + to : "");
  if (to && c.agentType) return c.group === "main" ? `${to} ${c.agentType} subagent for code reading` : `${to} for ${c.agentType} subagents`;
  return "Model change";
}

const KIND: Record<string, { label: string; filter: string; Icon: React.ElementType }> = {
  fix: { label: "Model fix", filter: "Model fixes", Icon: Wrench },
  route: { label: "Route", filter: "Routes", Icon: Route },
  auto: { label: "Auto-route", filter: "Auto-route", Icon: Shuffle },
  rule: { label: "Rule", filter: "Rules", Icon: BookOpen },
  skill: { label: "Skill", filter: "Skills", Icon: Sparkles },
  project: { label: "Project", filter: "Projects", Icon: FolderGit2 },
};
export const sourceLabel = (c: any) =>
  c.action === "undo"
    ? "Undo"
    : c.action === "restore"
      ? "Restored"
      : c.action === "restore-skipped"
        ? "Restore skipped"
        : c.action === "reset"
        ? "Reset"
        : { mission: "You", suggestion: "Suggestion", auto: "Auto-route", external: "Outside Mission Control", setup: "Setup", backfill: "Recorded after the fact" }[c.source as string] || c.source;

// ---- data ----
const CHANGED = "mission:changed";
// Something changed `kind` (fix, route, rule, skill): views that show it reload.
export function emitChanged(kind: string, from = "") {
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: { kind, from } }));
}
export function useChanged(fn: (d: { kind: string; from: string }) => void) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    const on = (e: any) => latest.current(e.detail);
    window.addEventListener(CHANGED, on);
    return () => window.removeEventListener(CHANGED, on);
  }, []);
}

const cached: Record<string, any> = {};
// GET /changes. With `scan`, the server reads session logs and this re-reads every
// 5 s until it is done; without it (the Report), only cached figures are asked for.
export function useChanges(enabled = true, scan = true) {
  const url = scan ? "/changes" : "/changes?scan=0";
  const [state, setState] = useState<{ data: any; error: boolean }>({ data: cached[url] || null, error: false });
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  useChanged(reload);
  useEffect(() => {
    if (!enabled) return;
    let live = true,
      timer: any;
    const load = () =>
      fetch(url)
        .then((r) => (r.ok ? r.json() : Promise.reject()))
        .then((d) => {
          if (!Array.isArray(d?.changes)) throw new Error("bad response");
          if (!live) return;
          cached[url] = d;
          setState({ data: d, error: false });
          if (scan && d.scan && !d.scan.complete) timer = setTimeout(load, 5000);
        })
        // A failed poll keeps the last good data.
        .catch(() => {
          if (!live) return;
          setState((s) => ({ data: s.data, error: true }));
        });
    load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [enabled, n]);
  return { ...state, reload };
}
export type Changes = ReturnType<typeof useChanges>;

// The models.json version a route write is based on.
export const routingHash = () =>
  fetch("/team")
    .then((r) => r.json())
    .then((d) => d?.routing?.models_hash as string | undefined)
    .catch(() => undefined);

// Words for a refused write (409 and friends).
export function refusal(body: any, status: number): string {
  const c: string[] = body?.conflicts || [];
  if (body?.code === "stale") return "models.json changed since this page loaded, so nothing was changed. Try again.";
  if (body?.code === "conflict" && c.length && c[0] !== "file") return `${c.join(", ")} has changed since, so nothing was undone. Edit it on the Routing tab.`;
  if (body?.code === "auto-route") return "Temporary routing is active; restore first.";
  if (body?.code === "undone") return "That change was already undone.";
  return body?.error || `Failed (${status}).`;
}

export async function postJson(path: string, payload: any): Promise<{ ok: boolean; status: number; body: any; error: string }> {
  try {
    const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const body = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, body, error: r.ok ? "" : refusal(body, r.status) };
  } catch {
    return { ok: false, status: 0, body: null, error: "Could not reach the local server." };
  }
}

// An inline confirm. Closing it (Cancel, or a refused write) puts focus back on the
// button that opened it; `close(false)` leaves focus alone.
export function useConfirm() {
  const [confirm, setConfirm] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (!confirm && back.current) trigger.current?.focus();
    back.current = false;
  }, [confirm]);
  const close = (refocus = true) => {
    back.current = refocus;
    setConfirm(false);
  };
  return { confirm, trigger, open: () => setConfirm(true), close };
}

// ---- impact ----
export function VerdictBadge({ verdict }: { verdict: string }) {
  const [label, cls] =
    verdict === "helping"
      ? ["Helping", "running"]
      : verdict === "hurting"
        ? ["Hurting", "failed"]
        : verdict === "unclear"
          ? ["No clear change yet", ""]
          : verdict === "no-baseline"
            ? ["Not enough history", "hollow"]
            : verdict === "scanning"
              ? ["Waiting for logs", "hollow"]
              : ["", ""];
  return label ? <span className={"badge " + cls}>{label}</span> : null;
}

const MEASURE: Record<string, string> = {
  cost_per_shipped: "Cost per shipped session",
  cost_per_run: "Cost per run",
  ship_rate: "Ship rate",
  sideways_rate: "Went sideways",
  compliance: "On the target model",
  first_try_rate: "Worked first try",
  errors_per_session: "Errors per session",
  interrupts_per_session: "Interrupts per session",
  failed_attempts_per_call: "Failed attempts per call",
  uses: "Sessions that used it",
  median_ms: "Median time",
};
const measureName = (key: string) => MEASURE[key] || key;
const round = (x: number) => String(Math.round(x * 10) / 10);
const money = (x: number) => (x >= 100 ? "$" + Math.round(x) : "$" + x.toFixed(2));

function formatValue(m: any, v: number) {
  if (m.unit === "usd") return money(v);
  if (m.unit === "ratio") return Math.round(v * 100) + "%";
  if (m.unit === "ms") return v < 10000 ? round(v / 1000) + " s" : Math.round(v / 1000) + " s";
  return round(v);
}
const Missing = ({ cost }: { cost?: boolean }) =>
  cost ? (
    <>not priced</>
  ) : (
    <>
      <span aria-hidden="true">–</span>
      <span className="sr-only">no data</span>
    </>
  );
// `counts`: a small sample shows "2 of 3" instead of a rate.
function Value({ m, side, counts }: { m: any; side: "before" | "after"; counts?: boolean }) {
  const n = m[side + "Count"];
  if (counts && n) return <>{`${n.k} of ${n.n}`}</>;
  return m[side] == null ? <Missing cost={m.unit === "usd"} /> : <>{formatValue(m, m[side])}</>;
}

// Direction is always said in words, so colour is never the only signal.
function deltaText(m: any): string {
  if (m.delta == null) return "";
  const size = Math.abs(m.delta);
  if (m.unit === "usd") {
    const pct = m.before ? Math.round((size / m.before) * 100) : null;
    const amount = pct === null ? money(size) : pct + "%";
    return m.delta === 0 ? "no change" : `${amount} ${m.delta < 0 ? "lower" : "higher"}`;
  }
  const amount = m.unit === "ratio" ? Math.round(size * 100) : m.unit === "ms" ? round(size / 1000) : round(size);
  if (!Number(amount)) return "no change";
  const unit = m.unit === "ratio" ? (amount === 1 ? " point" : " points") : m.unit === "ms" ? " s" : "";
  return `${amount}${unit} ${m.delta < 0 ? "lower" : "higher"}`;
}
const tone = (m: any) => (m.material && m.good != null ? (m.good ? "tone-good" : "tone-bad") : "");
export const figure = (m: any) => `${measureName(m.key).replace(/ session$/, "").toLowerCase()} ${deltaText(m)}`;

const PHRASE: Record<string, [string, string, string]> = {
  // lower, higher, about the same
  cost_per_shipped: ["cheaper shipped sessions", "costlier shipped sessions", "cost per shipped session about the same"],
  cost_per_run: ["cheaper runs", "costlier runs", "cost per run about the same"],
  ship_rate: ["fewer sessions shipped", "more sessions shipped", "ship rate about the same"],
  sideways_rate: ["fewer sessions went sideways", "more sessions went sideways", "as many sessions went sideways"],
  interrupts_per_session: ["fewer interrupts", "more interrupts", "interrupts about the same"],
  errors_per_session: ["fewer errors", "more errors", "errors about the same"],
  first_try_rate: ["fewer calls worked first try", "more calls worked first try", "first-try success about the same"],
  failed_attempts_per_call: ["fewer failed attempts", "more failed attempts", "failed attempts about the same"],
  median_ms: ["faster calls", "slower calls", "call time about the same"],
};
// A note can open with "Mixed: cheaper, but fewer sessions shipped." followed by other remarks.
const MIXED = /^Mixed: (.+?)\.(\s+|$)/;
function sentence(i: any): string {
  const mixed = MIXED.exec(i.note || "");
  if (mixed) return `Associated with this change: mixed results (${mixed[1]}).`;
  const compared = i.measures.filter((m: any) => m.delta != null && PHRASE[m.key]);
  const picked = compared.filter((m: any, n: number) => n < 2 || m.material).slice(0, 3);
  const moved = (m: any) => m.delta !== 0 && (m.material || (i.verdict === "helping" && m.good === true) || (i.verdict === "hurting" && m.good === false));
  const parts = picked.map((m: any) => PHRASE[m.key][moved(m) ? (m.delta < 0 ? 0 : 1) : 2]);
  return parts.length ? `Associated with this change: ${parts.join(", ")}.` : "";
}

const isSmall = (i: any) => i.verdict === "unclear" && !!i.after && i.after.n < i.need;

function range(side: any, open: boolean, unit: string) {
  if (!side) return "–";
  const noun = side.n === 1 ? unit.replace(/s$/, "") : unit;
  if (!side.n) return `0 ${unit}`;
  return `${side.n} ${noun}, ${open ? "since " + shortDay(side.from) : shortDay(side.from) + " – " + shortDay(side.to)}`;
}

function Arrow() {
  return (
    <>
      <ArrowRight size={14} className="rtl-flip" aria-hidden="true" />
      <span className="sr-only">to</span>
    </>
  );
}

function Measures({ list, counts, afterOnly, caption }: { list: any[]; counts?: boolean; afterOnly?: boolean; caption: string }) {
  const compared = !counts && !afterOnly && list.some((m) => m.delta != null);
  return (
    <table className="impact-table">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Measure</th>
          {!afterOnly && <th scope="col">Before</th>}
          <th scope="col">After</th>
          {compared && (
            <th scope="col" className="chg">
              Change
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {list.map((m) => (
          <tr key={m.key}>
            <th scope="row">{measureName(m.key)}</th>
            {!afterOnly && (
              <td>
                <Value m={m} side="before" counts={counts} />
              </td>
            )}
            <td>
              <Value m={m} side="after" counts={counts} />
              {compared && m.delta != null && <span className={"inline-delta " + tone(m)}>{deltaText(m)}</span>}
            </td>
            {compared && <td className={"chg " + tone(m)}>{m.delta != null ? deltaText(m) : "not compared"}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ImpactBody({ c }: { c: any }) {
  const i = c.impact;
  const unit = i.unit === "calls" ? "calls" : "sessions";
  const note: string = i.note || "";
  const flags = i.flags || {};
  const during = i.duringMove && (
    <p>
      During the move: {i.duringMove.requests} {i.duringMove.requests === 1 ? "call" : "calls"}, {i.duringMove.worked} worked
      {i.duringMove.quota ? `, ${i.duringMove.quota} hit a quota` : ""}
      {i.duringMove.errors ? `, ${i.duringMove.errors} ${i.duringMove.errors === 1 ? "error" : "errors"}` : ""}.
    </p>
  );
  if (i.verdict === "scanning") return <p className="muted">Waiting for logs. Verdicts appear when the first pass is done.</p>;

  const small = isSmall(i);
  const noBase = i.verdict === "no-baseline";
  const descriptive = i.verdict === "none";
  const full = !small && !noBase && !descriptive;
  const measures: any[] = i.measures || [];
  const tiles = full ? measures.filter((m) => m.delta != null).slice(0, 2) : [];
  const rest = measures.filter((m) => !tiles.includes(m));
  const closed = !flags.active || !!c.undoneAt;
  const mixed = MIXED.exec(note);
  // The disagreement is part of the sentence above; the other remarks stay below it.
  const remarks = mixed && full ? note.slice(mixed[0].length) : note;
  const comparison = !!(i.before || i.after);
  return (
    <>
      {during}
      {full && <p>{sentence(i)}</p>}
      {small && (
        <div className="impact-progress">
          <span className="meter" aria-hidden="true">
            <i style={{ width: Math.min(100, (i.after.n / i.need) * 100) + "%" }} />
          </span>
          <span>
            {i.after.n} of {i.need} {unit} so far
          </span>
        </div>
      )}
      {remarks && <p className="muted">{rich(remarks)}</p>}
      {flags.mixed && !mixed && <p className="muted">Another change was made within a day, so their effects can’t be told apart.</p>}
      {noBase && !note && i.before && (
        <p className="muted">
          Not enough history before this change ({i.before.n} of {i.need} {unit}).
        </p>
      )}
      {flags.pooled && !note.includes("pooled") && <p className="muted">All kinds pooled; no single kind has {i.need} yet.</p>}
      {flags.otherChanges > 0 && <p className="muted">Other changes in this period: {flags.otherChanges}.</p>}
      {tiles.length > 0 && (
        <div className="stat-bar">
          {tiles.map((m) => (
            <div key={m.key} className="stat-cell">
              <div className="stat-top">
                <span className="stat-label">{measureName(m.key)}</span>
              </div>
              <div className="stat-val">
                <b>
                  <Value m={m} side="before" /> <Arrow /> <Value m={m} side="after" />
                </b>
              </div>
              <small className={"stat-sub " + (tone(m) || "muted")}>{deltaText(m)}</small>
            </div>
          ))}
        </div>
      )}
      {rest.length > 0 && <Measures list={rest} counts={small || noBase} afterOnly={noBase} caption={tiles.length ? "Supporting measures" : "Measures"} />}
      {(comparison || i.scope) && (
        <dl className="impact-meta">
          {i.scope && (
            <>
              <dt>Compared</dt>
              <dd>{i.scope}</dd>
            </>
          )}
          {i.adoption && (
            <>
              <dt>On target model</dt>
              <dd>
                {i.adoption.onTarget} of {i.adoption.total} runs
              </dd>
            </>
          )}
          {i.before && (
            <>
              <dt>Before</dt>
              <dd>{range(i.before, false, unit)}</dd>
            </>
          )}
          {i.after && (
            <>
              <dt>After</dt>
              <dd>{range(i.after, !closed, unit)}</dd>
            </>
          )}
          {i.coverageFrom && (
            <>
              <dt>Coverage</dt>
              <dd>{unit === "calls" ? `Dispatch log reaches back to ${shortDay(i.coverageFrom)}` : `Logs reach back to ${shortDay(i.coverageFrom)} (newest 300 sessions)`}</dd>
            </>
          )}
        </dl>
      )}
      {comparison && (
        <p className="muted small-print">
          A before/after comparison. Task mix, model releases and other changes can also explain it.
          {unit === "sessions" ? " Recent sessions may still be merged or reverted." : ""}
        </p>
      )}
    </>
  );
}

// What Undo takes back, asked before it happens.
function undoQuestion(c: any) {
  if (c.kind === "route") return `Put ${roleList(c).join(", ") || "the default models"} back as ${roleList(c).length === 1 ? "it was" : "they were"}?`;
  if (c.kind === "project") return "Put the project files back as they were?";
  if (c.kind === "rule") return `Remove the line from ${/agents|codex/.test(c.target || "") ? "AGENTS.md" : "CLAUDE.md"}?`;
  if (c.fixKind === "codex-profile") return "Remove the light profile from config.toml?";
  if (c.fixKind === "claude-rule") return "Remove the line from CLAUDE.md?";
  return c.alias?.from ? `Set ${c.agentType || "the agent"} back to model: ${c.alias.from}?` : `Remove the model setting from ${c.agentType || "the agent"}?`;
}

function Actions({ c, title, reload, announce }: { c: any; title: string; reload: () => void; announce: (s: string) => void }) {
  const { confirm, trigger, open, close } = useConfirm();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [skipped, setSkipped] = useState("");
  const base = useRef<Promise<string | undefined> | undefined>(undefined);
  const keepable = makes(c) && c.kind !== "auto" && !c.undoneAt;
  const undoable = makes(c) && c.canUndo;
  const why = makes(c) && !c.canUndo && !c.undoneAt && c.why;
  const active = c.kind === "auto" && c.active;
  const skill = c.kind === "skill";
  if (!keepable && !undoable && !why && !active && !skipped) return null;

  // Buttons that disappear would drop focus: move it to the card's heading.
  const done = (message: string, kind: string) => {
    document.getElementById("change-head-" + c.id)?.focus();
    announce(message);
    emitChanged(kind, "changes");
  };
  const run = async (what: "keep" | "undo" | "restore") => {
    setBusy(what);
    setError("");
    const r =
      what === "keep"
        ? await postJson("/changes/keep", { id: c.id })
        : what === "restore"
          ? await postJson("/routes/restore", {})
          : await postJson("/changes/undo", { id: c.id, base: c.kind === "route" ? await base.current : undefined });
    setBusy("");
    close(!r.ok);
    if (!r.ok) {
      setError(r.error);
      reload();
    } else if (what === "restore" && r.body?.restored === false) {
      // 200, but the file was left as it is: say why instead of "restored".
      document.getElementById("change-head-" + c.id)?.focus();
      setSkipped(r.body.reason || "nothing was restored");
      emitChanged("route", "changes");
    } else done(what === "keep" ? "Change kept" : what === "restore" ? "Routes restored" : "Change undone", what === "restore" ? "route" : c.kind);
  };
  const ask = () => {
    if (c.kind === "route") base.current = routingHash();
    setError("");
    open();
  };
  const spin = <Loader2 size={14} className="spin" aria-hidden="true" />;
  return (
    <>
      {why && <p className="muted small-print">{why}</p>}
      {skipped && (
        <p className="notice" role="status">
          Restore skipped: {skipped}.
        </p>
      )}
      {error && (
        <p className="idea-error" role="alert">
          {error}
        </p>
      )}
      <div className="fix-actions">
        {active && (
          <button type="button" className="small" disabled={!!busy} aria-label={"Restore now: " + title} onClick={() => run("restore")}>
            {busy === "restore" ? spin : <Undo2 size={14} aria-hidden="true" />} Restore now
          </button>
        )}
        {confirm ? (
          <>
            <span>{undoQuestion(c)}</span>
            <button type="button" className="small approve" autoFocus disabled={!!busy} aria-label={"Yes, undo: " + title} onClick={() => run("undo")}>
              {busy === "undo" ? spin : <Check size={14} aria-hidden="true" />} Yes, undo
            </button>
            <button type="button" className="ghost small" disabled={!!busy} onClick={() => close()}>
              Cancel
            </button>
          </>
        ) : (
          <>
            {keepable &&
              (c.keptAt ? (
                <span className="badge">Kept</span>
              ) : (
                <button type="button" className="small" disabled={!!busy} aria-label={"Keep: " + title} onClick={() => run("keep")}>
                  {busy === "keep" ? spin : <Check size={14} aria-hidden="true" />} Keep
                </button>
              ))}
            {undoable && (
              <button
                ref={trigger}
                type="button"
                className={c.impact?.verdict === "hurting" ? "small approve" : "ghost small"}
                disabled={!!busy}
                aria-label={"Undo…: " + title}
                onClick={ask}
              >
                <Undo2 size={14} aria-hidden="true" /> Undo…
              </button>
            )}
            {skill && (
              <a className="open-skill" href={"#skill:" + encodeURIComponent(c.skill || c.ref)}>
                Open skill
              </a>
            )}
          </>
        )}
      </div>
    </>
  );
}

function ChangeItem({ c, all, open, toggle, reload, announce, goTo }: { c: any; all: any[]; open: boolean; toggle: () => void; reload: () => void; announce: (s: string) => void; goTo: (id: string) => void }) {
  const kind = KIND[c.kind] || KIND.fix;
  const title = changeTitle(c, all);
  const source = c.action !== "undo" && c.source !== "mission" && !(c.kind === "auto" && c.source === "auto") ? sourceLabel(c) : "";
  const linked = c.undoOf || c.of;
  const event = c.action === "undo" || c.action === "restore" || c.action === "restore-skipped";
  return (
    <li className="card change">
      <button type="button" id={"change-head-" + c.id} className="change-head" aria-expanded={open} aria-controls={"change-body-" + c.id} onClick={toggle}>
        <ChevronDown size={14} className={open ? "turn" : ""} aria-hidden="true" />
        <time className="muted" dateTime={new Date(c.at).toISOString()}>
          {clock(c.at)}
        </time>
        <span className="change-kind muted">
          <kind.Icon size={14} aria-hidden="true" /> {kind.label}
          {source ? " · " + source : ""}
        </span>
        <span className="change-title">
          <bdi>{title}</bdi>
        </span>
        <span className="change-badges">
          {c.undoneAt && <span className="badge">Undone</span>}
          {c.restoredAt && <span className="badge">{c.restore === "skipped" ? "Restore skipped" : "Restored"}</span>}
          {makes(c) && <VerdictBadge verdict={c.impact?.verdict} />}
        </span>
      </button>
      <div className="change-body" id={"change-body-" + c.id} hidden={!open}>
        {event ? (
          linked &&
          all.some((x) => x.id === linked) && (
            <p>
              <button type="button" className="link" onClick={() => goTo(linked)}>
                See the original change
              </button>
            </p>
          )
        ) : (
          c.kind !== "project" && <ImpactBody c={c} />
        )}
        <Actions c={c} title={title} reload={reload} announce={announce} />
      </div>
    </li>
  );
}

const PAGE = 30;

// The Changes tab. `focus` is the id from #models/changes/<id>.
export function ChangesPanel({ changes, focus, routing, seeRecommendations }: { changes: Changes; focus: string; routing: boolean; seeRecommendations: () => void }) {
  const { data, error, reload } = changes;
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [announced, setAnnounced] = useState("");
  const [jump, setJump] = useState(focus);
  // Without advisor.py, old route changes stay listed but can't be undone.
  const list: any[] = (data?.changes || []).map((c: any) => (!routing && c.kind === "route" ? { ...c, canUndo: false } : c));
  // Open by default: the newest change with a verdict (the linked one is opened below).
  const first = !focus && list.find((c) => makes(c) && c.kind !== "project" && c.impact?.verdict !== "none")?.id;
  useEffect(() => {
    if (first) setOpen((o) => (Object.keys(o).length ? o : { [first]: true }));
  }, [first]);
  useEffect(() => setJump(focus), [focus]);
  useEffect(() => {
    if (!jump) return;
    const at = list.findIndex((c) => c.id === jump);
    if (at < 0) return;
    setFilter("all");
    setLimit((n) => Math.max(n, at + 1));
    setOpen((o) => ({ ...o, [jump]: true }));
    // After the filter and the list have rendered.
    const t = setTimeout(() => {
      const head = document.getElementById("change-head-" + jump);
      head?.scrollIntoView({ block: "start" });
      head?.focus({ preventScroll: true });
      setJump("");
    }, 0);
    return () => clearTimeout(t);
  }, [jump, data]);

  const kinds = Object.keys(KIND).filter((k) => list.some((c) => c.kind === k));
  const active = kinds.includes(filter) ? filter : "all";
  const filtered = active === "all" ? list : list.filter((c) => c.kind === active);
  const shown = filtered.slice(0, limit);
  const days: [string, any[]][] = [];
  for (const c of shown) {
    const day = dayHeading(c.at);
    if (days[days.length - 1]?.[0] !== day) days.push([day, []]);
    days[days.length - 1][1].push(c);
  }
  const scanning = data?.scan && !data.scan.complete;
  return (
    <section className="changes" aria-label="Changes">
      <p className="sr-only" role="status">
        {announced}
      </p>
      {error && (
        <p className="notice">
          Could not load changes.{" "}
          <button type="button" className="ghost small" onClick={reload}>
            Try again
          </button>
        </p>
      )}
      {!data ? (
        !error && (
          <div className="skeleton-rows" role="status" aria-label="Loading changes">
            <i />
            <i />
            <i />
          </div>
        )
      ) : (
        <>
          {scanning && <p className="notice info">Still reading logs{data.scan.left ? ` (${data.scan.left} sessions left)` : ""}. Verdicts appear when done.</p>}
          {!list.length ? (
            <div className="placeholder">
              <h2>No changes yet</h2>
              <p>Apply a recommendation or edit a route, and its effect shows up here.</p>
              <button type="button" className="small" onClick={seeRecommendations}>
                See recommendations
              </button>
            </div>
          ) : (
            <>
              <div className="seg change-filter" role="group" aria-label="Kind of change">
                <button type="button" aria-pressed={active === "all"} onClick={() => setFilter("all")}>
                  All {list.length}
                </button>
                {kinds.map((k) => (
                  <button key={k} type="button" aria-pressed={active === k} onClick={() => setFilter(k)}>
                    {KIND[k].filter} {list.filter((c) => c.kind === k).length}
                  </button>
                ))}
              </div>
              {days.map(([day, items]) => (
                <React.Fragment key={day}>
                  <h2 className="section-h">{day}</h2>
                  <ol className="change-list">
                    {items.map((c) => (
                      <ChangeItem
                        key={c.id}
                        c={c}
                        all={list}
                        open={!!open[c.id]}
                        toggle={() => setOpen((o) => ({ ...o, [c.id]: !o[c.id] }))}
                        reload={reload}
                        announce={setAnnounced}
                        goTo={setJump}
                      />
                    ))}
                  </ol>
                </React.Fragment>
              ))}
              {filtered.length > shown.length && (
                <button type="button" className="ghost small show-older" onClick={() => setLimit(limit + PAGE)}>
                  Show older
                </button>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

// ---- Report: "Since your last changes" ----
function stripFigure(c: any) {
  const i = c.impact;
  if (isSmall(i)) return `${i.after.n} of ${i.need} ${i.unit} so far`;
  const m = i.measures.find((x: any) => x.material && x.delta != null) || i.measures.find((x: any) => x.delta != null);
  return m ? figure(m) : "no clear difference";
}

export function ReportStrip({ changes }: { changes: Changes }) {
  const { data, error } = changes;
  const all: any[] = data?.changes || [];
  const rows = all
    // Results and progress only: nothing still being read or without a baseline.
    .filter((c) => makes(c) && !c.undoneAt && ["helping", "hurting", "unclear"].includes(c.impact?.verdict))
    .sort((a, b) => Number(b.impact.verdict === "hurting") - Number(a.impact.verdict === "hurting") || b.at - a.at);
  const grouped = new Map<string, { change: any; title: string; count: number }>();
  for (const c of rows) {
    const title = changeTitle(c, all);
    const key = [c.kind, c.source, c.target, c.impact.verdict, title].join("|");
    const found = grouped.get(key);
    if (found) found.count++;
    else grouped.set(key, { change: c, title, count: 1 });
  }
  const compact = [...grouped.values()].slice(0, 3);
  if (error || !compact.length) return null;
  return (
    <section className="report-strip" aria-label="Since your last changes">
      <h2>Since your last changes</h2>
      <ul className="strip-list">
        {compact.map(({ change: c, title, count }) => (
          <li key={c.id}>
            <a href={"#models/changes/" + encodeURIComponent(c.id)} title={title}>
              <VerdictBadge verdict={c.impact.verdict} />
              <bdi>{title}{count > 1 ? ` ×${count}` : ""}</bdi>
              <span className="muted">{stripFigure(c)}</span>
            </a>
          </li>
        ))}
      </ul>
      <a className="link" href="#models/changes">All changes</a>
    </section>
  );
}
