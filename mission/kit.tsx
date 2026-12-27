import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, Info } from "lucide-react";

export function Panel({ title, summary, actions, footer, className = "", children, ...props }: React.ComponentProps<"section"> & {
  title?: React.ReactNode; summary?: React.ReactNode; actions?: React.ReactNode; footer?: React.ReactNode;
}) {
  return <section className={`panel ${className}`} {...props}>
    {(title || summary || actions) && <header className="panel-head"><div className="panel-heading">{title && <h2>{title}</h2>}{summary && <span className="panel-summary">{summary}</span>}</div>{actions && <div className="panel-actions">{actions}</div>}</header>}
    <div className="panel-body">{children}</div>
    {footer && <footer className="panel-foot">{footer}</footer>}
  </section>;
}

export function InfoTip({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  return <span className="info-tip" ref={box}>
    <button className="info-tip-button" type="button" aria-label={`About ${label}`} aria-expanded={open} onClick={() => setOpen(!open)}><Info size={14} aria-hidden="true" /></button>
    {open && <span className="info-tip-pop" role="tooltip">{children}</span>}
  </span>;
}

export function Details({ children, ...props }: React.ComponentProps<"details">) {
  return <details className="chart-details" {...props}><summary>Details</summary>{children}</details>;
}

export function Row({ title, meta, value, action, children, className = "" }: {
  title: React.ReactNode; meta?: React.ReactNode; value?: React.ReactNode; action?: React.ReactNode; children?: React.ReactNode; className?: string;
}) {
  const [open, setOpen] = useState(false);
  return <div className={`row ${className}`}>
    <button type="button" className="row-expand" aria-label={`${open ? "Hide" : "Show"} details: ${typeof title === "string" ? title : "row"}`} aria-expanded={open} onClick={() => setOpen(!open)}><ChevronDown size={14} aria-hidden="true" /></button>
    <div className="row-main"><div className="row-title">{title}</div>{meta && <div className="row-meta">{meta}</div>}{open && children && <div className="row-detail">{children}</div>}</div>
    {value && <div className="row-value">{value}</div>}{action && <div className="row-action">{action}</div>}
  </div>;
}

export function Meter({ value, projected, label }: { value: number; projected?: number; label: string }) {
  const used = Math.max(0, Math.min(100, value));
  const forecast = Math.max(used, Math.min(100, projected ?? used));
  return <div className="meter-wrap" role="img" aria-label={`${label}: ${used}% used${projected == null ? "" : `, ${forecast}% projected`}`}>
    <span className="meter-track"><i className="meter-projected" style={{ width: `${forecast}%` }} /><i className="meter-used" style={{ width: `${used}%` }} /></span>
  </div>;
}

export function KpiTile({ label, value, delta, sparkline, info, onClick, className = "", ariaLabel }: {
  label: React.ReactNode; value: React.ReactNode; delta?: React.ReactNode; sparkline?: React.ReactNode; info?: React.ReactNode; onClick?: () => void; className?: string; ariaLabel?: string;
}) {
  const content = <><span className="kpi-label">{label}{info && <InfoTip label={typeof label === "string" ? label : "metric"}>{info}</InfoTip>}</span><span className="kpi-body"><strong className="kpi-value">{value}</strong>{(delta || sparkline) && <span className="kpi-meta">{delta && <span className="kpi-delta">{delta}</span>}{sparkline && <span className="kpi-spark">{sparkline}</span>}</span>}</span></>;
  return onClick ? <button type="button" className={`kpi-tile interactive ${className}`} onClick={onClick} aria-label={ariaLabel}>{content}</button> : <div className={`kpi-tile ${className}`} aria-label={ariaLabel}>{content}</div>;
}
