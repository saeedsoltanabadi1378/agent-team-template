import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, GitFork, MessagesSquare, Workflow } from "lucide-react";
import { actorKey, execution, outcome } from "./execution.mjs";
import { Communication } from "./communication";
import { Panel } from "./kit";

type Actor = { kind: string; name: string; model?: string; id?: string };
type Node = ReturnType<typeof execution>["nodes"][number];
const time = (t: number) =>
  new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const name = (a: Actor) => (a.name === "Unrecorded provider" ? "Provider not recorded" : a.name);
const role = (a: Actor) =>
  ({
    coordinator: "Coordinator",
    subagent: "Subagent",
    provider: "Provider",
    recipient: "Recipient",
    advisor: "Advisor",
  })[a.kind];
// The panel remounts when its tab is reopened; apply each Insights link only once.
let focused = 0;
const tone = (ok: boolean | null) => (ok === false ? "bad" : ok === true ? "good" : "");

function Graph({
  nodes,
  labels,
  selected,
  inspect,
  threads,
}: {
  nodes: Node[];
  labels: Map<string, string>;
  selected: string | null;
  inspect: (node: Node) => void;
  threads: any[];
}) {
  const actorName = (a: Actor) => {
    if (a.kind !== "subagent" || !/t3 delegate|subagent/i.test(a.name)) return name(a);
    const child = threads.find((t) => t.id === a.id || t.name === a.id || t.title === a.id || t.name === a.name);
    const title = child?.title || child?.name;
    return title?.split(/[/:]/).filter(Boolean).pop()?.replace(/[-_]/g, " ").replace(/\b\w/g, (x: string) => x.toUpperCase()) || "Subagent";
  };
  const [limit, setLimit] = useState(16);
  const offset = Math.max(0, nodes.length - limit);
  const paired = nodes.some((n) => n.to);
  return (
    <div className={"ex-canvas" + (paired ? "" : " solo")}>
      {offset > 0 && (
        <button className="small ex-more" onClick={() => setLimit(limit + 24)}>
          Show earlier steps ({offset})
        </button>
      )}
      {paired && (
        <div className="ex-lanes">
          <span>Initiator</span>
          <span>· Agents &amp; advisors</span>
        </div>
      )}
      {nodes.slice(offset).map((node, index) => {
        const { step, last, count, from, to, action, id } = node;
        const next = nodes[offset + index + 1];
        const returned =
          node.returned && (!next || (step.resultAt <= next.step.t && actorKey(from) === actorKey(next.from)));
        const retry = action === "Retry";
        const duration = step.resultAt > step.t ? Math.ceil((step.resultAt - step.t) / 1000) + "s" : "";
        const text = count > 1 ? count + " actions · " + last.label : step.label;
        return (
          <React.Fragment key={id}>
            <div className="ex-pair">
              <button
                type="button"
                data-node={id}
                className={"ex-block " + (to ? (retry ? "bad" : "") : tone(step.ok))}
                aria-current={selected === id ? "step" : undefined}
                onClick={() => inspect(node)}
              >
                <span className="ex-stamp">
                  <span>
                    {offset + index + 1} · {labels.get(step.stage)}
                  </span>
                  <time>{time(step.t)}</time>
                </span>
                <b>{to ? actorName(from) : text}</b>
                <small>{to ? (retry ? "Retry · " : "") + text : name(from) + " · " + outcome(step)}</small>
              </button>
              {to && (
                <>
                  <span className={"ex-wire " + (retry || step.ok === false ? "bad" : "")}>
                    <span>
                      {action === "Request"
                        ? "Ask"
                        : action === "Delegate"
                          ? "Assign"
                          : action === "Message"
                            ? "Send"
                            : action}
                    </span>
                  </span>
                  <button
                    type="button"
                    className={"ex-block " + tone(step.ok)}
                    onClick={() => inspect(node)}
                    aria-current={selected === id ? "step" : undefined}
                  >
                    <span className="ex-stamp">
                      <span>{outcome(step)}</span>
                      {duration && <time>{duration}</time>}
                    </span>
                    <b>{actorName(to)}</b>
                    <small>{[threads.find((t) => t.id === to.id || t.name === to.name)?.provider || role(to), threads.find((t) => t.id === to.id || t.name === to.name)?.model || to.model].filter(Boolean).join(" · ")}</small>
                  </button>
                </>
              )}
            </div>
            {(next || returned) && (
              <div className={"ex-bridge " + (returned ? "result " + tone(step.ok) : "")}>
                <span>
                  {returned
                    ? step.ok
                      ? "Result returned"
                      : "Error returned"
                    : next.action === "Retry"
                      ? "Retry"
                      : "Next"}
                </span>
              </div>
            )}
            {!next && returned && (
              <div className="ex-pair">
                <button className={"ex-block " + tone(step.ok)} onClick={() => inspect(node)}>
                  <span className="ex-stamp">
                    <span>{step.ok ? "Result received" : "Error received"}</span>
                    <time>{time(step.resultAt)}</time>
                  </span>
                  <b>{name(from)}</b>
                  <small>
                    {name(to)} · {outcome(step)}
                  </small>
                </button>
              </div>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}

export function ExecutionPanel({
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
  const { nodes, entries } = React.useMemo(() => execution(workflow), [workflow]);
  const [graph, setGraph] = useState(true);
  const [scope, setScope] = useState<string | null>(null);
  const [stage, setStage] = useState("");
  const [actor, setActor] = useState("");
  const header = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const labels = new Map<string, string>(workflow.stages.filter((s) => s.count).map((s) => [s.id, s.label]));
  const current = nodes.find((n) => n.id === scope);
  const activeStage = labels.has(stage) ? stage : "";
  const byStage = entries.filter((e) => !activeStage || e.stage === activeStage);
  const actors = new Map<string, Actor>();
  for (const { from, to } of byStage) {
    actors.set(actorKey(from), from);
    if (to) actors.set(actorKey(to), to);
  }
  const selected = actors.has(actor) ? actor : "";
  const shown = byStage.filter((e) =>
    current ? e.id === current.id : !selected || actorKey(e.from) === selected || (e.to && actorKey(e.to) === selected),
  );
  function switchView(showGraph: boolean, node?: Node) {
    if (node) {
      setScope(node.id);
      setStage(node.step.stage);
      setActor("");
    }
    setGraph(showGraph);
    requestAnimationFrame(() => {
      const target =
        showGraph && current
          ? origin.current?.isConnected
            ? origin.current
            : panel.current?.querySelector<HTMLButtonElement>('[data-node="' + current.id + '"]')
          : null;
      const focus = target || header.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      focus?.focus({ preventScroll: true });
      focus?.scrollIntoView({ block: "nearest" });
    });
  }
  // Evidence links from Insights open the cited step in Agent handoffs.
  useEffect(() => {
    if (!focus || focus.n === focused) return;
    focused = focus.n;
    const node = nodes.find((n) => n.id === focus.id);
    if (!node) return;
    origin.current = null;
    switchView(false, node);
    requestAnimationFrame(() => panel.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }, [focus?.n]);
  function chooseStage(id: string) {
    setScope(null);
    setActor("");
    setStage(id);
  }
  const reads = workflow.stages.reduce((n, s) => n + s.minor, 0);
  const fails = workflow.stages.reduce((n, s) => n + s.failures, 0);
  return (
    <Panel className="execution" ref={panel as any} aria-label="Workflow" title={<><Workflow size={16} /> Workflow {demo && <small>Sample session</small>}</>} summary={<>{workflow.total} steps · {labels.size} stages · {fails} failed</>}>
      <div className="ex-top">
        <span className="ex-top-label">Agent workflow</span>
      </div>
      {!nodes.length ? (
        <p className="empty-line">
          {reads ? "Only code reading recorded so far (" + reads + " reads)." : "No workflow actions recorded yet."}
        </p>
      ) : (
        <>
          <div className="seg ex-modes" role="group" aria-label="Workflow view" ref={header}>
            <button aria-pressed={graph} onClick={() => switchView(true)}>
              <GitFork /> Execution graph
            </button>
            <button aria-pressed={!graph} onClick={() => switchView(false)}>
              <MessagesSquare /> Agent handoffs
            </button>
          </div>
          {workflow.total > workflow.stages.reduce((n, s) => n + s.steps.length, 0) && (
            <p className="ex-note">Showing the latest 60 steps per stage and recorded agent exchanges.</p>
          )}
          <div hidden={!graph}>
            <Communication
              entries={entries}
              inspect={(id) => {
                origin.current = panel.current?.querySelector(".comm-row[aria-pressed=true]") || null;
                switchView(
                  false,
                  nodes.find((n) => n.id === id),
                );
              }}
            />
            <p className="ex-note">
              Select a step to inspect it. “Next” follows recorded order, including overlapping work.
            </p>
            <Graph
              nodes={nodes}
              labels={labels}
              selected={current?.id}
              inspect={(node) => {
                origin.current = null;
                switchView(false, node);
              }}
              threads={threads}
            />
          </div>
          {!graph && (
            <>
              <div className="ex-filters" role="group" aria-label="Filter by stage">
                {[["", "All stages"], ...labels].map(([id, label]) => (
                  <button className="small" key={id} aria-pressed={activeStage === id} onClick={() => chooseStage(id)}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="ex-grid">
                <div className="ex-people" role="group" aria-label="Filter by participant">
                  <h3>Participants</h3>
                  {[...actors].map(([key, a]) => (
                    <button
                      key={key}
                      aria-pressed={selected === key}
                      onClick={() => {
                        setScope(null);
                        setActor(selected === key ? "" : key);
                      }}
                    >
                      <span className={"ex-avatar " + a.kind}>{name(a)[0]}</span>
                      <span>
                        {name(a)}
                        <small>{[role(a), a.model].filter(Boolean).join(" · ")}</small>
                      </span>
                    </button>
                  ))}
                </div>
                <section className="ex-thread" aria-label="Activity in time order">
                  <div className="ex-top">
                    <h3 aria-live="polite">
                      {current
                        ? "Selected step"
                        : selected
                          ? name(actors.get(selected)!)
                          : labels.get(activeStage) || "All activity"}{" "}
                      · {shown.length}
                    </h3>
                    {(current || selected) && (
                      <button className="link" onClick={() => chooseStage(activeStage)}>
                        {activeStage ? "Show all in stage" : "Show all"}
                      </button>
                    )}
                  </div>
                  <ol key={activeStage + selected + scope}>
                    {shown.map((e, i) => (
                      <li className={tone(e.ok)} key={e.id + "-" + i}>
                        <div className="ex-stamp">
                          <span>
                            {e.action}
                            {e.status && " · " + e.status}
                          </span>
                          <time title={new Date(e.t).toLocaleString()}>{time(e.t)}</time>
                        </div>
                        <b>
                          {name(e.from)}
                          {e.to && (
                            <>
                              <ArrowRight size={14} aria-label="to" />
                              {name(e.to)}
                            </>
                          )}
                        </b>
                        <small>
                          {!activeStage && labels.get(e.stage) + " · "}
                          {e.label}
                          {e.acknowledged && " · Delivery acknowledged"}
                        </small>
                      </li>
                    ))}
                  </ol>
                </section>
              </div>
            </>
          )}
        </>
      )}
    </Panel>
  );
}
