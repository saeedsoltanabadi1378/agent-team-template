import React, { useState } from "react";
import { ChevronDown, Layers } from "lucide-react";
import { layout } from "./timeline.mjs";
function stamp(t, long = false) {
  const d = new Date(t);
  return (
    (long
      ? d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
        " "
      : "") + d.toLocaleTimeString("en-GB")
  );
}
function count(n, word) {
  return n + " " + word + (n === 1 ? "" : "s");
}
function elapsed(t) {
  if (t < 1000) return Math.round(t) + "ms";
  if (t < 60000) return (t / 1000).toFixed(1) + "s";
  return Math.floor(t / 60000) + "m " + Math.floor((t / 1000) % 60) + "s";
}
export function Parallel({ rows, now, pick, all, aliases, demo }) {
  const [mode, change] = useState("Runs"),
    [windowSize, zoom] = useState(-1),
    [overlap, only] = useState(false);
  const tools = mode === "Tools";
  const items = rows.flatMap((e) => {
    const interval = tools ? e.toolInterval : e.interval;
    if (!interval) return [];
    const agent = e.laneId || e.provider + ":" + (e.agentId || e.sessionId);
    const related = tools
      ? [e]
      : rows.filter(
          (r) =>
            r.taskId === e.taskId &&
            r.sessionId === e.sessionId &&
            r.provider === e.provider,
        );
    const work = related.find(
      (r) => r.operation || r.payload?.tool || r.payload?.file,
    );
    const skill = related.find((r) => r.skill);
    const title =
      work?.operation || work?.payload?.file || work?.payload?.tool || e.type;
    return [{ ...interval, e, agent, title, skill }];
  });
  const latest = Math.max(0, ...items.map((s) => s.to ?? now));
  const range =
    windowSize === -1 ? (latest >= now - 300000 ? 300000 : 0) : windowSize;
  const end = range ? now : latest;
  const start = range
    ? now - range
    : Math.min(end - 1000, ...items.map((s) => s.from));
  const { lanes, bands, peak, agents } = layout(items, start, end);
  const running = items.filter((s) => s.to === null);
  const visible = overlap
    ? lanes
        .map((l) => ({
          ...l,
          bars: l.bars.filter((b) =>
            bands.some((x) => x.left < b.right && x.right > b.left),
          ),
        }))
        .filter((l) => l.bars.length)
    : lanes;
  const pos = (t) => (100 * (t - start)) / (end - start);
  const coords = (s) => ({
    left: pos(s.left) + "%",
    width: pos(s.right) - pos(s.left) + "%",
  });
  const long = end - start > 86400000;
  return (
    <details open className="parallel">
      <summary>
        <ChevronDown />
        <Layers /> Parallel execution
      </summary>
      <div className="parallel-controls">
        {["Runs", "Tools"].map((m) => (
          <button key={m} aria-pressed={m === mode} onClick={() => change(m)}>
            {m}
          </button>
        ))}
        <select
          aria-label="Timeline range"
          value={windowSize}
          onChange={(e) => zoom(+e.target.value)}
        >
          <option value={-1}>Auto range</option>
          <option value={0}>Fit history</option>
          <option value={300000}>Last 5 min</option>
          <option value={3600000}>Last hour</option>
          <option value={86400000}>Last day</option>
        </select>
        <button aria-pressed={overlap} onClick={() => only(!overlap)}>
          Overlaps only
        </button>
        {!demo && (
          <button onClick={() => (location.hash = all ? "" : "all-t3")}>
            {all ? "Latest session" : "All T3 sessions"}
          </button>
        )}
      </div>
      {items.length ? (
        <>
          <div className="counts">
            <b>{count(running.length, tools ? "tool" : "run")} in progress</b>
            <span>
              {count(new Set(running.map((r) => r.agent)).size, "agent")} now
            </span>
            <span>
              Peak {count(peak, tools ? "tool" : "run")} /{" "}
              {count(agents, "agent")}
            </span>
            <span>
              {elapsed(bands.reduce((n, b) => n + b.right - b.left, 0))}{" "}
              overlapping
            </span>
          </div>
          <div className="timeline">
            <div className="canvas">
              <div className="track axis">
                <small>
                  {all
                    ? "Across T3 sessions"
                    : demo
                      ? "Simulation"
                      : "Selected session"}
                </small>
                <div>
                  {[0, 0.25, 0.5, 0.75, 1].map((f) => (
                    <time key={f}>
                      {stamp(start + f * (end - start), long)}
                    </time>
                  ))}
                </div>
              </div>
              {visible.map((l, i) => {
                const last = l.bars.at(-1),
                  e = last.e;
                return (
                  <div className="track" key={l.agent + i}>
                    <div className="agentlabel">
                      <b style={{ color: e.color }}>
                        {e.agentName || e.provider} {!e.agentName && <small>{e.agentId?.slice(-6)}</small>}
                      </b>
                      <small>{e.model || "Model unavailable"}</small>
                      {all && (
                        <small>
                          {aliases["T3:" + e.sessionId] ||
                            e.sessionId.slice(-10)}
                        </small>
                      )}
                      <small>{last.title}</small>
                    </div>
                    <div className="rail">
                      {bands.map((b) => (
                        <i
                          key={b.left}
                          style={coords(b)}
                          className={b.agents > 1 ? "multi" : ""}
                        />
                      ))}
                      {l.bars.map((s, j) => {
                        const label = [
                          s.e.provider,
                          s.e.model,
                          s.skill?.skill,
                          s.title,
                          stamp(s.from, true),
                          s.to ? stamp(s.to, true) : "running",
                          elapsed((s.to ?? now) - s.from),
                        ]
                          .filter(Boolean)
                          .join(" / ");
                        return (
                          <button
                            key={j}
                            className={s.to === null ? "ongoing" : ""}
                            style={{ ...coords(s), backgroundColor: s.e.color }}
                            title={label}
                            aria-label={label}
                            onClick={() => pick({ ...s.e, runOnly: !tools })}
                          >
                            {s.title} · {elapsed((s.to ?? now) - s.from)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          {!visible.length && (
            <p>
              No matching intervals. Try Fit history or turn off Overlaps only.
            </p>
          )}
          <footer>
            <span className="keyMulti" /> Multiple agents　
            <span className="keySingle" /> Same agent　▨ In progress　·　Select
            a bar for details. Peak counts use the visible time range.
          </footer>
        </>
      ) : (
        <p>
          Timing unavailable for this view. Try Tools, All T3 sessions or Demo
          mode.
        </p>
      )}
    </details>
  );
}
