import React, { useState } from "react";
import { ArrowRight, ArrowRightLeft } from "lucide-react";
import { actorKey, agentExchanges } from "./execution.mjs";

const clock = (t: number) => new Date(t).toLocaleTimeString("en-GB");
const display = (a) =>
  a.kind === "coordinator" ? "Coordinator" : a.name === "Unrecorded provider" ? "Unknown advisor" : a.name;
const caption = (e) =>
  e.action === "Delegate" ? "Assign" : e.ok === false && e.action !== "Error" ? "Failed" : e.action;
const detail = (e) =>
  [e.action, e.status, e.elapsed > 0 && Math.ceil(e.elapsed / 1000) + "s", e.acknowledged && "Delivery acknowledged"]
    .filter(Boolean)
    .join(" · ");
const description = (e) => display(e.from) + " → " + display(e.to) + " · " + detail(e);

export function Communication({ entries, inspect }) {
  const { agents, exchanges } = React.useMemo(() => agentExchanges(entries), [entries]);
  const [active, filter] = useState("");
  const [peers, peerOnly] = useState(false);
  const [selection, select] = useState("");
  if (!exchanges.length) return null;
  const peerCount = exchanges.filter((e) => e.peer).length;
  const current = agents.some((a) => actorKey(a) === active) ? active : "";
  const rows = exchanges.filter(
    (e) => (!peers || e.peer) && (!current || actorKey(e.from) === current || actorKey(e.to) === current),
  );
  const lanes = new Map(agents.map((a, i) => [actorKey(a), i]));
  const width = 100 / agents.length;
  const eventKey = (e) => e.id + ":" + e.action;
  const selected = rows.find((e) => eventKey(e) === selection);
  const choose = (key: string) => {
    filter(current === key ? "" : key);
    select("");
  };
  return (
    <div className="comm" role="region" aria-label="Agent communication">
      <div className="ex-top">
        <h3>
          <ArrowRightLeft size={15} /> Agent communication{" "}
          <small>
            {rows.length} of {exchanges.length}
          </small>
        </h3>
        <div className="comm-controls">
          <select value={current} aria-label="Filter exchanges by agent" onChange={(e) => choose(e.target.value)}>
            <option value="">All agents</option>
            {agents.map((a) => (
              <option key={actorKey(a)} value={actorKey(a)}>
                {display(a)}
              </option>
            ))}
          </select>
          <button
            className="small"
            aria-pressed={peers}
            onClick={() => {
              peerOnly(!peers);
              filter("");
              select("");
            }}
          >
            Between subagents ({peerCount})
          </button>
        </div>
      </div>
      {!peerCount && <p className="ex-note">No direct exchanges between subagents were recorded.</p>}
      {!!rows.length && (
        <div className="comm-scroll" key={current + peers}>
          <div className="comm-sheet" style={{ "--lanes": agents.length } as React.CSSProperties}>
            <div className="comm-head">
              <small>Time</small>
              {agents.map((a) => (
                <button
                  key={actorKey(a)}
                  aria-pressed={current === actorKey(a)}
                  title={[a.name, a.provider, a.model].filter(Boolean).join(" · ")}
                  onClick={() => choose(actorKey(a))}
                >
                  <span>{display(a)}</span>
                  <small>
                    {a.kind === "coordinator"
                      ? a.name
                      : a.provider ||
                        (a.kind === "advisor" ? "Advisor" : a.kind === "recipient" ? "Recipient" : "Subagent")}
                  </small>
                </button>
              ))}
            </div>
            {rows.map((e) => {
              const start = lanes.get(actorKey(e.from)),
                end = lanes.get(actorKey(e.to));
              const id = eventKey(e);
              const tone = e.ok === false ? "bad" : e.action === "Result" ? "good" : e.peer ? "peer" : "";
              return (
                <button
                  key={id}
                  className={"comm-row " + tone}
                  aria-pressed={selected === e}
                  aria-label={clock(e.t) + " " + description(e)}
                  title={description(e)}
                  onClick={() => select(selected === e ? "" : id)}
                >
                  <time>{clock(e.t)}</time>
                  <span className="comm-track" aria-hidden="true">
                    <span
                      className={"comm-arrow" + (end < start ? " back" : "")}
                      style={{
                        left: (Math.min(start, end) + 0.5) * width + "%",
                        width: Math.abs(end - start) * width + "%",
                      }}
                    >
                      <span>{caption(e)}</span>
                    </span>
                  </span>
                  <span className="comm-route">
                    {display(e.from)} <ArrowRight /> {display(e.to)}
                  </span>
                  <span className="comm-action">{caption(e)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="comm-detail" aria-live="polite">
        {selected ? (
          <>
            <div>
              <b>
                {display(selected.from)} → {display(selected.to)}
              </b>
              <small>
                {new Date(selected.t).toLocaleString()} · {detail(selected)}
              </small>
            </div>
            <button className="link" onClick={() => inspect(selected.id)}>
              View handoff <ArrowRight size={14} />
            </button>
          </>
        ) : (
          <small>
            {rows.length
              ? "Select an exchange for details or an agent to filter the graph."
              : "No matching exchanges. Choose another filter."}
          </small>
        )}
      </div>
    </div>
  );
}
