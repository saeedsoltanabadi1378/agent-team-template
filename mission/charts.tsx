import React, { useEffect, useRef, useState } from "react";
import { bucketSessions, extent, linearScale, safeCost } from "./chart-math.mjs";

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const update = () => setWidth(Math.max(240, Math.round(node.getBoundingClientRect().width)));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export function Sparkline({ values, label = "Trend", color = "var(--link)" }: { values: Array<number | null | undefined>; label?: string; color?: string }) {
  const valid = values.map((value) => value == null || !Number.isFinite(value) ? null : value);
  const numbers = valid.filter((value): value is number => value !== null);
  if (!numbers.length) return <span className="spark-empty" aria-label={`${label}: no history`} />;
  const [min, max] = extent(numbers);
  const y = linearScale([min === max ? min - 1 : min, min === max ? max + 1 : max], [24, 3]);
  const step = 96 / Math.max(1, valid.length - 1);
  return <svg className="sparkline" viewBox="0 0 100 28" role="img" aria-label={`${label}: ${numbers.length} data points`}>
    {valid.map((value, i) => value == null ? null : <circle key={i} cx={2 + i * step} cy={y(value)} r="1.7" fill={color} />)}
    {valid.slice(1).map((value, i) => value == null || valid[i] == null ? null : <line key={`l${i}`} x1={2 + i * step} y1={y(valid[i]!)} x2={2 + (i + 1) * step} y2={y(value)} stroke={color} strokeWidth="1.5" />)}
  </svg>;
}

export function StackBar({ values, label }: { values: Array<{ label: string; value: number; color: string }>; label: string }) {
  const total = values.reduce((sum, item) => sum + Math.max(0, item.value), 0);
  return <div className="stackbar-wrap">
    <div className="stackbar" role="img" aria-label={label}>{values.filter((x) => x.value > 0).map((item) => <i key={item.label} title={`${item.label}: ${item.value}`} style={{ flexGrow: item.value, background: item.color }} />)}</div>
    {total > 0 && <div className="stackbar-legend">{values.filter((x) => x.value > 0).map((item) => <span key={item.label}><i style={{ background: item.color }} />{item.label} <b>{item.value}</b></span>)}</div>}
  </div>;
}

export function BarCell({ value, max = 1, label }: { value: number; max?: number; label: string }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, value / max * 100)) : 0;
  return <span className="bar-cell" role="img" aria-label={label}><i style={{ width: `${pct}%` }} /></span>;
}

export function DivergingColumns({ sessions, start, end, label, openSession, height = 240 }: {
  sessions: any[]; start: number; end: number; label: string; openSession?: (key: string) => void; height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<any>(null);
  const buckets = bucketSessions(sessions, start, end, Math.max(5, Math.floor(width / 72)));
  const landed = (x: any) => x.outcome === "merged" || x.outcome === "shipped";
  const positive = Math.max(1, ...sessions.filter(landed).map((x) => safeCost(x.cost)));
  const negative = Math.max(1, ...sessions.filter((x) => !landed(x)).map((x) => safeCost(x.cost)));
  const chartHeight = Math.max(height, 280);
  const baseline = Math.round(chartHeight * .5);
  const left = 42, right = width - 10, plotWidth = Math.max(1, right - left);
  const half = Math.max(1, baseline - 32);
  const outcome = (value: string) => ({ merged: "Merged", shipped: "Shipped", tested: "Tested, not committed", unfinished: "Unfinished", reverted: "Reverted" }[value] || value || "Unknown outcome");
  const date = (t: number) => Number.isFinite(t) ? new Date(t).toLocaleDateString([], { month: "short", day: "numeric" }) : "Unknown date";
  const money = (n: number) => "$" + (Number(n) || 0).toFixed(2);
  const ticks = width < 520 ? [0, .5, 1] : [0, .25, .5, .75, 1];
  return <div className="diverging-wrap" ref={ref}>
    <svg className="diverging-chart" width="100%" height={chartHeight} viewBox={`0 0 ${width} ${chartHeight}`} role="group" aria-label={label} dir="ltr">
      {[.5, 1].map((factor) => <React.Fragment key={factor}>
        <line x1={left} x2={right} y1={baseline - half * factor} y2={baseline - half * factor} className="chart-grid" />
        <line x1={left} x2={right} y1={baseline + half * factor} y2={baseline + half * factor} className="chart-grid" />
        <text className="chart-label chart-axis-label" x={left - 5} y={baseline - half * factor + 4} textAnchor="end">{money(positive * factor)}</text>
        <text className="chart-label chart-axis-label" x={left - 5} y={baseline + half * factor - 2} textAnchor="end">{money(negative * factor)}</text>
      </React.Fragment>)}
      <line x1={left} x2={right} y1={baseline} y2={baseline} className="chart-axis" />
      <text className="chart-label chart-axis-label" x={left - 5} y={baseline + 4} textAnchor="end">$0</text>
      <text className="ledger-half-label" x={left + 5} y="17">Landed {money(sessions.filter(landed).reduce((n, x) => n + (safeCost(x.cost)), 0))}</text>
      <text className="ledger-half-label" x={left + 5} y={baseline + half - 4}>Did not land {money(sessions.filter((x) => !landed(x)).reduce((n, x) => n + (safeCost(x.cost)), 0))}</text>
      {ticks.map((fraction) => {
        const x = left + plotWidth * fraction;
        return <g key={fraction}><line x1={x} x2={x} y1={chartHeight - 28} y2={chartHeight - 23} className="chart-axis"/><text className="chart-label chart-date-label" x={x} y={chartHeight - 7} textAnchor={fraction === 0 ? "start" : fraction === 1 ? "end" : "middle"}>{date(start + (end - start) * fraction)}</text></g>;
      })}
      {buckets.flatMap((bucket, i) => bucket.sessions.map((session: any, j) => {
        const good = landed(session);
        const n = Math.max(1, bucket.sessions.length);
        const slot = plotWidth / buckets.length / n;
        const barWidth = Math.max(3, Math.min(22, slot * .64));
        const x = left + i * (plotWidth / buckets.length) + j * slot + (slot - barWidth) / 2;
        const h = Math.max(2, (safeCost(session.cost) / (good ? positive : negative)) * half * .85);
        const title = session.title || "Untitled session";
        const tooltip = `${title} · ${date(session.t)} · ${outcome(session.outcome)} · ${money(safeCost(session.cost))}`;
        const fill = good ? (session.outcome === "merged" ? "var(--landed-1)" : "var(--landed-2)") : `var(--adrift-${session.outcome === "reverted" ? "1" : session.outcome === "tested" ? "3" : "2"})`;
        return <rect key={session.key || `${i}-${j}`} x={x} y={good ? baseline - h : baseline} width={barWidth} height={h} rx="3" fill={fill} tabIndex={0} role="button" aria-label={tooltip} onMouseEnter={() => setActive(session)} onMouseLeave={() => setActive(null)} onFocus={() => setActive(session)} onBlur={() => setActive(null)} onClick={() => session.key && openSession?.(session.key)} onKeyDown={(event) => (event.key === "Enter" || event.key === " ") && session.key && openSession?.(session.key)}><title>{tooltip}</title></rect>;
      }))}
    </svg>
    {active && <div className="ledger-tooltip" role="status">{active.title || "Untitled session"} · {date(active.t)} · {outcome(active.outcome)} · {money(safeCost(active.cost))}</div>}
  </div>;
}

export function Dumbbell({ rows, label }: { rows: Array<{ label: string; before: number; after: number }>; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const max = Math.max(1, ...rows.flatMap((x) => [x.before, x.after]));
  const labelWidth = Math.min(190, Math.max(112, width * .30));
  const valueWidth = Math.min(128, Math.max(100, width * .25));
  const x = linearScale([0, max], [labelWidth + 12, Math.max(labelWidth + 28, width - valueWidth - 10)]);
  return <div className="dumbbell-wrap" ref={ref}><svg width="100%" height={Math.max(100, rows.length * 42)} viewBox={`0 0 ${width} ${Math.max(100, rows.length * 42)}`} role="img" aria-label={label}>
    {rows.map((row, i) => <g key={row.label} transform={`translate(0 ${i * 42 + 18})`}><text className="chart-label" x="0" y="4">{row.label.length > 27 ? row.label.slice(0, 26) + "…" : row.label}</text><line x1={x(row.before)} x2={x(row.after)} y1="0" y2="0" className="chart-grid" strokeWidth="4"/><circle cx={x(row.before)} cy="0" r="4" fill="var(--text-muted)"/><circle cx={x(row.after)} cy="0" r="5" fill="var(--link)"/><text className="chart-label" x={width - 2} y="4" textAnchor="end">${row.before.toFixed(2)} → ${row.after.toFixed(2)}</text></g>)}
  </svg></div>;
}

export function Lanes({ lanes, label }: { lanes: Array<{ label: string; start: number; end: number; color?: string }>; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [min, max] = extent(lanes.flatMap((x) => [x.start, x.end]));
  const x = linearScale([min, max], [4, width - 4]);
  return <div className="lanes-wrap" ref={ref}><svg width="100%" height={lanes.length * 30 + 8} viewBox={`0 0 ${width} ${lanes.length * 30 + 8}`} role="img" aria-label={label}>
    {lanes.map((lane, i) => <g key={`${lane.label}-${i}`} transform={`translate(0 ${i * 30 + 5})`}><text className="chart-label" x="0" y="15">{lane.label}</text><rect x={x(lane.start)} y="3" width={Math.max(2, x(lane.end) - x(lane.start))} height="17" rx="4" fill={lane.color || "var(--link)"} /></g>)}
  </svg></div>;
}
