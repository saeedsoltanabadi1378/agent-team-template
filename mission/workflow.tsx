import React, { useState } from "react";
import { ChevronDown, Info, Workflow as WorkflowIcon } from "lucide-react";
import { ExecutionPanel } from "./execution";
import { sampleWorkflow } from "./execution.mjs";

const PATTERN_NOTE =
  "Stages come from fixed patterns: skills invoked, subagents, advisor calls, edits, test and build commands, commits and PRs. Reading code counts as light research. Commands themselves are never shown.";

const providerLabel = (n: string | null) =>
  !n ? "" : n === "Unrecorded provider" ? "provider not recorded" : n;
const actorLabel = (a: any) =>
  a.kind === "advisor"
    ? `Advisor · ${providerLabel(a.name)}${a.model ? " " + a.model : ""}`
    : a.kind === "subagent"
      ? `Subagent · ${a.name}${a.model ? " (" + a.model + ")" : ""}`
      : `${a.name}${a.model ? " · " + a.model : ""}`;
const clock = (t: number) =>
  new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const span = (a: number, b: number) => {
  const m = Math.round((b - a) / 60000);
  return m < 1 ? "<1m" : m < 60 ? m + "m" : Math.floor(m / 60) + "h " + (m % 60) + "m";
};
const STATUS: Record<string, string> = {
  done: "Done",
  failed: "Last attempt failed",
  unknown: "Outcome not recorded",
  light: "Only reading, no stage actions",
  skipped: "Not seen in this session",
};

export function WorkflowPanel({
  workflow,
  demo,
  focus,
  threads = [],
}: {
  workflow: any;
  demo: boolean;
  focus?: { id: string; n: number } | null;
  threads?: any[];
}) {
  const sample = React.useMemo(() => demo ? sampleWorkflow() : null, [demo]);
  const data = sample || workflow;
  if (!data) return null;
  return <>
    {data.total > 0 && <StageSummary workflow={data} />}
    <ExecutionPanel key={demo ? "demo" : "session"} workflow={data} demo={demo} focus={focus} threads={threads} />
  </>;
}

function StageSummary({ workflow }: { workflow: any }) {
  const [open, setOpen] = useState<string | null>(null);
  const [showUnused, setShowUnused] = useState(false);
  const { stages, flow, total } = workflow;
  const seen = stages.filter((s: any) => s.count > 0).length;
  const skippedCount = stages.filter((s: any) => s.status === "skipped").length;
  const visibleStages = showUnused || seen === 0 ? stages : stages.filter((s: any) => s.status !== "skipped");
  const failures = stages.reduce((n: number, s: any) => n + s.failures, 0);
  const sel = stages.find((s: any) => s.id === open);
  const short = Object.fromEntries(stages.map((s: any) => [s.id, s.label]));
  return (
    <details className="workflow-panel" open>
      <summary>
        <ChevronDown /> <WorkflowIcon size={16} /> Stage summary
        <small className="plan-source">
          {total} steps · {seen} of {stages.length} stages · {failures} failed attempt{failures === 1 ? "" : "s"}
        </small>
      </summary>
      <span className="wf-controls">
        {skippedCount > 0 && seen > 0 && (
          <button
            type="button"
            className="ghost small wf-toggle"
            aria-pressed={showUnused}
            onClick={() => setShowUnused((v) => !v)}
          >
            {showUnused ? "Hide unused" : `Show unused (${skippedCount})`}
          </button>
        )}
        <span
          className="wf-info"
          tabIndex={0}
          role="note"
          aria-label={PATTERN_NOTE}
          title={PATTERN_NOTE}
        >
          <Info size={14} />
        </span>
      </span>
      <StageDiagram workflow={workflow} visibleStages={visibleStages} seen={seen} open={open} setOpen={setOpen} />
      <ol className="stage-list" aria-label="Stages">
        {visibleStages.map((s: any) => {
          const back = (workflow.edges || []).filter((e: any) => e.from === s.id && e.back);
          return (
            <li key={s.id} className={s.status}>
              <button disabled={!s.count && !s.minor} aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>
                <i style={{ background: STAGE_COLOR[s.id] }} />
                <span className="glyph">{GLYPH[s.status]}</span>
                <b>{s.label}</b>
                <span className="n">{s.count || (s.minor ? s.minor + " reads" : "not seen")}</span>
                {s.failures > 0 && <em>{s.failures} failed</em>}
                {back.map((e: any) => (
                  <small key={e.to}>↩ {short[e.to]} ×{e.n}</small>
                ))}
              </button>
            </li>
          );
        })}
      </ol>
      {flow.length > 0 && (
        <div className="flow" aria-label="Order the stages happened in">
          <small>Sequence</small>
          {flow.map((f: any, i: number) => (
            <React.Fragment key={i}>
              {i > 0 && <i>→</i>}
              <button
                type="button"
                className={"flow-step " + f.stage + (f.ok === false ? " failed" : "") + (open === f.stage ? " selected" : "")}
                aria-pressed={open === f.stage}
                onClick={() => setOpen(open === f.stage ? null : f.stage)}
                title={`${short[f.stage]} · ${f.n} step${f.n > 1 ? "s" : ""} · ${clock(f.from)}${f.to > f.from ? " – " + span(f.from, f.to) : ""}`}
              >
                {short[f.stage]}
                {f.n > 1 && <sup>{f.n}</sup>}
              </button>
            </React.Fragment>
          ))}
        </div>
      )}
      {sel && (
        <section className="stage-detail">
          <header>
            <b>{sel.label}</b>
            <small>
              {sel.first && clock(sel.first)}
              {sel.last && sel.last > sel.first ? " – " + clock(sel.last) : ""} · {sel.count} steps
              {sel.minor ? ` · ${sel.minor} reads` : ""}
            </small>
          </header>
          <div className="stage-actors">
            {sel.actors.map((a: any, i: number) => (
              <span key={i} className={"actor " + a.kind}>
                {actorLabel(a)} <small>×{a.n}{a.failed ? ` · ${a.failed} failed` : ""}</small>
              </span>
            ))}
          </div>
          <ol>
            {sel.steps
              .slice()
              .reverse()
              .map((s: any, i: number) => (
                <li key={i} className={s.ok === false ? "failed" : s.ok === true ? "ok" : "unknown"}>
                  <time>{clock(s.t)}</time>
                  <span>{s.label}</span>
                  <small>{actorLabel(s.actor)}</small>
                  <em>{s.ok === false ? "failed" + (s.note ? ": " + s.note : "") : s.ok === true ? "ok" : "no result"}</em>
                </li>
              ))}
          </ol>
        </section>
      )}
    </details>
  );
}

// Diagram geometry (SVG units).
const NODE_W = 122, NODE_H = 74, GAP = 32, PAD = 18, TOP = 76, BELOW = 84;
const STAGE_COLOR: Record<string, string> = {
  communication: "var(--link)",
  plan: "var(--ok)", research: "var(--link)", architecture: "var(--cat-7)", design: "var(--cat-6)", implement: "var(--serious)",
  qa: "var(--warn)", review: "var(--cat-4)", verify: "var(--ok)", deliver: "var(--info)",
};
const GLYPH: Record<string, string> = { done: "✓", failed: "✕", unknown: "?", light: "○", skipped: "–" };
const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + "…" : t);

function StageDiagram({
  workflow,
  visibleStages,
  seen,
  open,
  setOpen,
}: {
  workflow: any;
  visibleStages: any[];
  seen: number;
  open: string | null;
  setOpen: (s: string | null) => void;
}) {
  const { edges = [], start, end } = workflow;
  const at = Object.fromEntries(visibleStages.map((s: any, i: number) => [s.id, i]));
  const visibleEdges = edges.filter((e: any) => at[e.from] !== undefined && at[e.to] !== undefined);
  const x = (i: number) => PAD + i * (NODE_W + GAP);
  const cx = (i: number) => x(i) + NODE_W / 2;
  const width = PAD * 2 + visibleStages.length * NODE_W + Math.max(0, visibleStages.length - 1) * GAP;
  const height = TOP + NODE_H + BELOW;
  const maxN = Math.max(1, ...visibleEdges.map((e: any) => e.n));
  const stroke = (n: number) => 1.4 + (2.6 * (n - 1)) / Math.max(1, maxN - 1);
  const label = (id: string) => visibleStages[at[id]]?.label || id;

  const paths = visibleEdges.map((e: any) => {
    const a = at[e.from], b = at[e.to];
    const dist = Math.abs(b - a);
    let d: string, lx: number, ly: number;
    if (!e.back && dist === 1) {
      const y = TOP + NODE_H / 2;
      d = `M${x(a) + NODE_W + 2},${y} L${x(b) - 4},${y}`;
      lx = (x(a) + NODE_W + x(b)) / 2;
      ly = y - 10;
    } else if (!e.back) {
      const h = Math.min((TOP - 14) / 0.75, 22 + 14 * dist);
      const x1 = cx(a) + 14, x2 = cx(b) - 14, y = TOP;
      d = `M${x1},${y} C${x1},${y - h} ${x2},${y - h} ${x2},${y - 3}`;
      lx = (x1 + x2) / 2;
      ly = y - 0.75 * h;
    } else {
      const h = Math.min((BELOW - 16) / 0.75, 24 + 14 * dist);
      const x1 = cx(a) - 14, x2 = cx(b) + 14, y = TOP + NODE_H;
      d = `M${x1},${y} C${x1},${y + h} ${x2},${y + h} ${x2},${y + 3}`;
      lx = (x1 + x2) / 2;
      ly = y + 0.75 * h + 4;
    }
    const touches = !open || e.from === open || e.to === open;
    return { e, d, lx, ly, touches };
  });

  const toggle = (s: any) => (s.count || s.minor) && setOpen(open === s.id ? null : s.id);
  return (
    <div className="stage-diagram">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ maxWidth: width + "px", minWidth: Math.min(width, 640) + "px" }}
        width="100%"
        role="img"
        aria-label="Workflow diagram: stages and hand-offs"
      >
        <defs>
          {[["fwd", "#7f93ab"], ["back", "#ffa071"]].map(([id, c]) => (
            <marker key={id} id={"wf-" + id} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
              <path d="M0,1 L9,5 L0,9 z" fill={c} />
            </marker>
          ))}
        </defs>
        {paths.map(({ e, d, lx, ly, touches }: any) => (
          <g key={e.from + ">" + e.to} className={"edge" + (e.back ? " back" : "") + (touches ? "" : " dim")}>
            <path d={d} strokeWidth={stroke(e.n)} markerEnd={`url(#wf-${e.back ? "back" : "fwd"})`}>
              <title>
                {`${label(e.from)} → ${label(e.to)}: ${e.n} time${e.n > 1 ? "s" : ""}${e.back ? " (went back: rework)" : ""}${e.last ? " · last " + clock(e.last) : ""}`}
              </title>
            </path>
            {e.n > 1 && (
              <g className="edge-badge" transform={`translate(${lx},${ly})`}>
                <rect x="-14" y="-9" width="28" height="16" rx="8" />
                <text y="3" textAnchor="middle">
                  ×{e.n}
                </text>
              </g>
            )}
          </g>
        ))}
        {visibleStages.map((s: any, i: number) => {
          const clickable = !!(s.count || s.minor);
          const who = s.count
            ? s.actors
                .slice(0, 2)
                .map((a: any) => (a.kind === "coordinator" ? "coordinator" : a.kind === "advisor" ? providerLabel(a.name) : a.name))
                .join(", ")
            : s.minor
              ? `${s.minor} reads`
              : "not seen";
          const tag =
            s.id === start && s.id === end
              ? seen === 1
                ? "ONLY"
                : "START · LATEST"
              : s.id === start
                ? "START"
                : s.id === end
                  ? "LATEST"
                  : "";
          const kinds = new Set(s.actors.map((a: any) => a.kind));
          const roleDots = ["advisor", "subagent"].filter((k) => kinds.has(k));
          return (
            <g
              key={s.id}
              className={"node " + s.status + (open === s.id ? " selected" : "") + (clickable ? " clickable" : "")}
              transform={`translate(${x(i)},${TOP})`}
              role={clickable ? "button" : undefined}
              tabIndex={clickable ? 0 : undefined}
              aria-pressed={clickable ? open === s.id : undefined}
              onClick={() => toggle(s)}
              onKeyDown={(ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), toggle(s))}
            >
              <title>{`${s.label} · ${STATUS[s.status]}${s.count ? ` · ${s.count} steps` : ""}${s.failures ? ` · ${s.failures} failed` : ""}`}</title>
              <rect className="box" width={NODE_W} height={NODE_H} rx="10" />
              <rect className="strip" width={NODE_W} height="4" rx="2" fill={STAGE_COLOR[s.id]} />
              <text className="glyph" x="10" y="22">{GLYPH[s.status]}</text>
              <text className="name" x="24" y="22">{clip(s.label, roleDots.length > 0 ? 12 : 15)}</text>
              {roleDots.map((k, j) => (
                <circle key={k} className={"kind " + k} cx={NODE_W - 10 - j * 10} cy="18" r="3.5" />
              ))}
              {tag && <text className="tag" x="2" y="-7">{tag}</text>}
              <text className="count" x="10" y="46">{s.count || (s.minor ? "·" : "—")}</text>
              {s.failures > 0 && <text className="fails" x={NODE_W - 10} y="46" textAnchor="end">{s.failures} failed</text>}
              <text className="who" x="10" y="63">{clip(who, 20)}</text>
            </g>
          );
        })}
      </svg>
      <div className="diagram-legend">
        <span><i className="l-fwd" /> moved forward</span>
        <span><i className="l-back" /> rework</span>
        <span><b className="dot advisor" /> advisor</span>
        <span><b className="dot subagent" /> subagent</span>
        <span className="legend-hint">thicker line = more hand-offs</span>
      </div>
    </div>
  );
}
