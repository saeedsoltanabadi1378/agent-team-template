import React, { useEffect, useRef, useState } from "react";
import { bucketSessions, extent, linearScale } from "./chart-math.mjs";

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
  const buckets = bucketSessions(sessions, start, end, Math.max(5, Math.floor(width / 72)));
  const landed = (x: any) => x.outcome === "merged" || x.outcome === "shipped";
  const positive = Math.max(1, ...buckets.map((b) => b.sessions.filter(landed).reduce((s, x) => s + x.cost, 0)));
  const negative = Math.max(1, ...buckets.map((b) => b.sessions.filter((x: any) => !landed(x)).reduce((s, x) => s + x.cost, 0)));
  const baseline = height / 2;
  const scaleX = width / buckets.length;
  return <div className="diverging-wrap" ref={ref}><svg className="diverging-chart" width="100%" height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label={label} dir="ltr">
    <line x1="0" x2={width} y1={baseline} y2={baseline} className="chart-axis" />
    {buckets.flatMap((bucket, i) => bucket.sessions.map((session: any, j) => {
      const good = landed(session), h = Math.max(2, (session.cost / (good ? positive : negative)) * (height * .38));
      return <rect key={session.key || `${i}-${j}`} x={i * scaleX + scaleX * .28} y={good ? baseline - h : baseline} width={Math.max(3, scaleX * .44)} height={h} rx="3" fill={good ? (session.outcome === "merged" ? "var(--landed-1)" : "var(--landed-2)") : `var(--adrift-${session.outcome === "reverted" ? "1" : session.outcome === "tested" ? "3" : "2"})`} tabIndex={0} role="button" aria-label={`${session.title}: ${session.outcome}, $${Number(session.cost).toFixed(2)}`} onClick={() => session.key && openSession?.(session.key)} onKeyDown={(event) => (event.key === "Enter" || event.key === " ") && session.key && openSession?.(session.key)}><title>{`${session.title}: ${session.outcome}, $${Number(session.cost).toFixed(2)}`}</title></rect>;
    }))}
  </svg></div>;
}

export function Dumbbell({ rows, label }: { rows: Array<{ label: string; before: number; after: number }>; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const max = Math.max(1, ...rows.flatMap((x) => [x.before, x.after]));
  const labelWidth = Math.min(180, Math.max(96, width * .34));
  const x = linearScale([0, max], [labelWidth + 14, width * .68]);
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
