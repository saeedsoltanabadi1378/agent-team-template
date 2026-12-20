import React, { useState } from "react";
import { ChevronDown, Workflow as WorkflowIcon, Check, X, CircleDashed, HelpCircle, Minus } from "lucide-react";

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
const STATUS: Record<string, [any, string]> = {
  done: [Check, "Done"],
  failed: [X, "Last attempt failed"],
  unknown: [HelpCircle, "Outcome not recorded"],
  light: [CircleDashed, "Only reading, no stage actions"],
  skipped: [Minus, "Not seen in this session"],
};

export function WorkflowPanel({ workflow, demo }: { workflow: any; demo: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  if (demo || !workflow) return null;
  const { stages, flow, total } = workflow;
  const seen = stages.filter((s: any) => s.count > 0).length;
  const failures = stages.reduce((n: number, s: any) => n + s.failures, 0);
  const sel = stages.find((s: any) => s.id === open);
  const short = Object.fromEntries(stages.map((s: any) => [s.id, s.label]));
  return (
    <details open className="workflow-panel">
      <summary>
        <ChevronDown /> <WorkflowIcon size={16} /> Workflow
        <small className="plan-source">
          {total} steps · {seen} of {stages.length} stages · {failures} failed attempt{failures === 1 ? "" : "s"}
        </small>
      </summary>
      {total === 0 ? (
        <p className="empty">
          No team-workflow actions recorded in this session yet (skills, subagents, advisors, edits, tests, commits or
          PRs).
        </p>
      ) : (
        <>
          <ol className="pipeline" aria-label="Team stages">
            {stages.map((s: any) => {
              const [Icon, title] = STATUS[s.status];
              return (
                <li key={s.id} className={s.status + (open === s.id ? " selected" : "")}>
                  <button
                    onClick={() => setOpen(open === s.id ? null : s.id)}
                    disabled={!s.count && !s.minor}
                    title={title}
                    aria-expanded={open === s.id}
                  >
                    <span className="stage-head">
                      <Icon size={14} />
                      {s.label}
                    </span>
                    <b>{s.count || (s.minor ? "·" : "—")}</b>
                    <small>
                      {s.count
                        ? s.actors
                            .slice(0, 2)
                            .map((a: any) => (a.kind === "coordinator" ? "coordinator" : a.kind === "advisor" ? providerLabel(a.name) : a.name))
                            .join(", ")
                        : s.minor
                          ? `${s.minor} reads`
                          : "not seen"}
                    </small>
                    {s.failures > 0 && <em>{s.failures} failed</em>}
                  </button>
                </li>
              );
            })}
          </ol>
          {flow.length > 0 && (
            <div className="flow" aria-label="Order the stages happened in">
              <small>Order</small>
              {flow.map((f: any, i: number) => (
                <React.Fragment key={i}>
                  {i > 0 && <i>→</i>}
                  <span
                    className={"flow-step " + f.stage + (f.ok === false ? " failed" : "")}
                    title={`${short[f.stage]} · ${f.n} step${f.n > 1 ? "s" : ""} · ${clock(f.from)}${f.to > f.from ? " – " + span(f.from, f.to) : ""}`}
                  >
                    {short[f.stage]}
                    {f.n > 1 && <sup>{f.n}</sup>}
                  </span>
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
          <footer>
            Stages come from fixed patterns: skills invoked, subagents, advisor calls, edits, test and build commands,
            commits and PRs. Reading code counts as light research. Commands themselves are never shown.
          </footer>
        </>
      )}
    </details>
  );
}
