import React, { useState } from "react";
import { Maximize2, Minimize2, ChevronRight, Users } from "lucide-react";

function Loft() {
  return (
    <svg
      className="loft"
      aria-hidden="true"
      viewBox="0 0 960 184"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id="twilight" x2="0" y2="1">
          <stop stopColor="#132346" />
          <stop offset=".57" stopColor="#57549c" />
          <stop offset="1" stopColor="#cd829e" />
        </linearGradient>
        <radialGradient id="lamp">
          <stop stopColor="#ffc374" stopOpacity=".46" />
          <stop offset="1" stopColor="#ffc374" stopOpacity="0" />
        </radialGradient>
        <pattern
          id="brick"
          width="46"
          height="22"
          patternUnits="userSpaceOnUse"
        >
          <path
            stroke="#394058"
            opacity=".48"
            d="M0 0H46M0 11H46M0 0V11M23 11V22"
          />
        </pattern>
      </defs>
      <path fill="#232a40" d="M0 0h960v184H0z" />
      <path fill="url(#brick)" d="M0 0h960v184H0z" />
      <rect x="147" y="12" width="666" height="151" fill="url(#twilight)" />
      {Array.from({ length: 72 }, (_, i) => (
        <circle
          key={i}
          cx={153 + ((i * 193) % 650)}
          cy={16 + ((i * 43) % 75)}
          r={i % 4 === 0 ? 1.2 : 0.6}
          fill="#f2e6ff"
          opacity=".75"
        />
      ))}
      <circle
        cx="670"
        cy="56"
        r="19"
        fill="#fff2cf"
        style={{ filter: "drop-shadow(0 0 15px #f7cbff)" }}
      />
      {[0, 1].map((j) => (
        <g key={j}>
          {Array.from({ length: 25 }, (_, i) => {
            const h = 18 + ((i * 47 + j * 33) % (j ? 46 : 75));
            return (
              <g key={i} transform={`translate(${148 + 26 * i} ${161 - h})`}>
                <rect width="28" height={h} fill={j ? "#1d2946" : "#3d4168"} />
                {i % 5 === 0 && (
                  <path d="M15 0v-15" stroke="#252d4a" strokeWidth="2" />
                )}
                {Array.from({ length: Math.floor(h / 9) * 3 }, (_, n) =>
                  (n * 7 + i) % 5 < 2 ? (
                    <rect
                      key={n}
                      x={4 + (n % 3) * 7}
                      y={4 + Math.floor(n / 3) * 9}
                      width="4"
                      height="3"
                      fill={n % 4 ? "#8db4fc" : "#ffcc94"}
                      opacity={j ? 0.85 : 0.45}
                    />
                  ) : null,
                )}
              </g>
            );
          })}
        </g>
      ))}
      <g stroke="#101a2d" strokeWidth="8" fill="none">
        <path d="M148 162V12H812V162ZM148 82H812" />
        {[259, 370, 480, 590, 701].map((x) => (
          <path key={x} d={`M${x} 12V162`} />
        ))}
      </g>
      <path fill="#57607a" d="M139 161H821V168H139z" />
      <path fill="#141d31" d="M138 168H822V176H138z" />
      {[0, 832].map((x) => (
        <g key={x} transform={`translate(${x} 0)`}>
          {[72, 142].map((y, j) => (
            <g key={y} transform={`translate(14 ${y})`}>
              <rect width="102" height="7" fill="#966f61" />
              <rect y="7" width="102" height="5" fill="#131d30" />
              {["#658fa0", "#da947c", "#e6b577", "#647296", "#709c8d"].map(
                (c, i) => (
                  <rect
                    key={i}
                    x={j ? 45 + i * 9 : 5 + i * 9}
                    y={-23 - ((i * 5) % 14)}
                    width="8"
                    height={23 + ((i * 5) % 14)}
                    fill={c}
                  />
                ),
              )}
              <Plant x={j ? 19 : 79} y={0} scale={0.48} />
            </g>
          ))}
        </g>
      ))}
      <rect
        x="377"
        y="37"
        width="206"
        height="61"
        rx="8"
        fill="#111d31"
        stroke="#626783"
        strokeWidth="3"
      />
      <text
        x="480"
        y="76"
        fill="#74ffda"
        fontFamily="monospace"
        fontWeight="bold"
        letterSpacing="4"
        fontSize="23"
        textAnchor="middle"
        style={{ filter: "drop-shadow(0 0 6px #41e8c3)" }}
      >
        AGENT HQ
      </text>
      {[202, 758].map((x) => (
        <g key={x} transform={`translate(${x} 0)`}>
          <path d="M0 0V41" stroke="#111925" strokeWidth="4" />
          <circle cy="76" r="65" fill="url(#lamp)" />
          <circle cy="58" r="10" fill="#ffde9d" />
          <path
            d="M-30 58L-12 36H12L30 58Z"
            fill="#202c42"
            stroke="#57657d"
            strokeWidth="2"
          />
          <path d="M-29 58H29" stroke="#ffe1a1" strokeWidth="4" />
        </g>
      ))}
    </svg>
  );
}
function Plant({ x, y, scale = 1 }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <path
        d="M0-24Q-35-31-33-62Q-7-61 0-24M1-25Q26-33 31-66Q0-60 1-25"
        fill="#388176"
      />
      <path
        d="M0-25Q-17-72 5-92Q22-65 0-25M0-27Q-34-29-39-44Q-11-51 0-27M0-29Q9-56 39-46Q24-30 0-29"
        fill="#65b696"
      />
      <path d="M-18-30H18L13 0H-13Z" fill="#bd7b62" />
      <rect x="-20" y="-32" width="40" height="7" rx="2" fill="#e6ab82" />
    </g>
  );
}
function Station({ agent: a }) {
  const c = a.color;
  return (
    <svg
      viewBox="0 0 310 196"
      aria-hidden="true"
      className={"station " + a.state}
    >
      <ellipse cx="155" cy="174" rx="142" ry="17" fill="#0d1425" opacity=".6" />
      <path d="M36 148L70 130H237L278 151L251 181H59Z" fill={c} opacity=".12" />
      <path
        d="M125 121V166M106 171L125 165L145 171"
        fill="none"
        stroke="#10172b"
        strokeWidth="8"
        strokeLinecap="round"
      />
      <rect
        x="79"
        y="57"
        width="87"
        height="86"
        rx="22"
        fill="#151d30"
        stroke="#4b5774"
        strokeWidth="5"
      />
      <rect x="83" y="76" width="79" height="52" rx="16" fill="#323c54" />
      <path d="M96 117V94Q98 77 120 77H139Q160 80 160 110V119" fill={c} />
      <path d="M114 83L128 97L141 83" fill="#243249" />
      <path d="M126 97V116" stroke="#fbffff" strokeWidth="2" />
      <g className="bot">
        <path d="M120 33V15" stroke="#93a3bb" strokeWidth="4" />
        <circle cx="120" cy="13" r="6" fill={c} />
        <rect x="76" y="41" width="99" height="25" rx="9" fill={c} />
        <rect
          x="83"
          y="23"
          width="85"
          height="62"
          rx="21"
          fill="#dae0eb"
          stroke="#8092a8"
          strokeWidth="3"
        />
        <rect x="94" y="31" width="70" height="44" rx="15" fill="#111d31" />
        {[115, 145].map((x) => (
          <rect
            key={x}
            x={x}
            y="46"
            rx="4"
            width="8"
            height={a.state === "idle" ? 4 : 14}
            fill={c}
            className="eyes"
          />
        ))}
        <path d="M128 62q5 5 10 0" stroke={c} fill="none" strokeWidth="2" />
        {a.i === 0 && (
          <path
            d="M78 50Q82 12 123 14Q173 14 174 53"
            stroke={c}
            strokeWidth="6"
            fill="none"
          />
        )}
        {a.i === 1 && (
          <path d="M84 35Q84 12 126 16Q157 16 164 32L184 36L163 39Z" fill={c} />
        )}
        {a.i === 2 && (
          <path d="M89 32L87 8L107 25M145 25L165 8L164 36" fill={c} />
        )}
        {a.i === 3 && (
          <path
            d="M103 43H133V62H103ZM137 43H160V62H137ZM133 49H137"
            stroke={c}
            strokeWidth="2"
            fill="none"
          />
        )}
      </g>
      <path d="M38 126V170H48V127M261 126V170H271V127" fill="#68738c" />
      <path d="M23 123L39 101H273L288 123V131H23Z" fill="#955f50" />
      <path d="M23 123L39 101H273L288 123Z" fill="#d09776" />
      <rect x="49" y="133" width="49" height="37" rx="3" fill="#39435c" />
      <path
        d="M50 151H97M68 141H80M68 159H80"
        stroke="#19243b"
        strokeWidth="3"
      />
      <Plant x={56} y={113} scale={0.47} />
      <path d="M102 118L109 106H170L178 118Z" fill="#243047" />
      <g className="hands" fill={c}>
        <rect x="108" y="98" width="24" height="15" rx="7" />
        <rect x="141" y="98" width="23" height="15" rx="7" />
      </g>
      <path
        d="M210 89V111M192 111H229"
        stroke="#26334b"
        strokeWidth="7"
        strokeLinecap="round"
      />
      <rect
        x="172"
        y="37"
        width="91"
        height="61"
        rx="6"
        fill="#0e1728"
        stroke="#5c6984"
        strokeWidth="4"
      />
      <circle cx="182" cy="47" r="2" fill={c} />
      <path d="M189 47H252" stroke="#414d69" strokeWidth="2" />
      {[32, 52, 24, 48, 36].map((w, i) => (
        <rect
          key={i}
          x={183 + (i % 2) * 8}
          y={55 + 7 * i}
          width={w}
          height="3"
          rx="1"
          fill={i % 2 ? "#a1b0cf" : c}
          opacity={a.active ? 0.94 : 0.32}
        />
      ))}
      <path
        d="M249 103h12v11h-12zM261 105q8 2 0 7"
        fill="#f1d4ac"
        stroke="#f1d4ac"
        strokeWidth="2"
      />
      <text
        className="signal"
        x="190"
        y="25"
        fontSize="21"
        fontWeight="bold"
        fill={c}
      >
        {
          {
            thinking: "•••",
            communicating: "↗",
            waiting: "◷",
            completed: "✓",
            error: "!",
            idle: "z",
            working: "⌁",
          }[a.state]
        }
      </text>
    </svg>
  );
}
export function Office({ agents, pick, action }) {
  const [wide, expand] = useState(false),
    [focus, highlight] = useState("");
  const active = agents.filter((a) => a.active).length;
  // Advisor children read "Codex · review advisor"; inferred ones say so.
  const name = (a) =>
    a.e?.payload?.role
      ? a.name + " · " + a.e.payload.role + " advisor" + (a.e.inferred ? " (inferred)" : "")
      : a.name +
        (agents.filter((b) => b.name === a.name).length > 1
          ? " " + a.id.slice(-6)
          : "");
  const work = (a) =>
    a.e.payload?.role
      ? a.e.payload.outcome
      : a.e.payload?.tool || a.e.payload?.file || action(a.e);
  const count = (n, label) => n + " " + label + (n === 1 ? "" : "s");
  const interactions = (a) => ({
    onClick: () => pick(a.id),
    onMouseEnter: () => highlight(a.id),
    onMouseLeave: () => highlight(""),
    onFocus: () => highlight(a.id),
    onBlur: () => highlight(""),
    style: { color: a.color },
    "data-highlight": focus === a.id,
  });
  return (
    <div className={"hq" + (wide ? " wide" : "")}>
      <div className="office">
        <Loft />
        <div className="floor">
          {!agents.length && <p>No desks occupied in this session.</p>}
          {agents.map((a) => (
            <button
              key={a.id}
              {...interactions(a)}
              aria-label={"Inspect " + name(a)}
            >
              <div className="station-frame">
                <Station agent={a} />
                {a.session.filter((r) => r.toolInterval?.to === null).length >
                  1 && (
                  <div className="parallel-badge">
                    {
                      a.session.filter((r) => r.toolInterval?.to === null)
                        .length
                    }{" "}
                    tools
                  </div>
                )}
              </div>
              <div className="plate">
                <b>{name(a)}</b>
                <em>● {a.state}</em>
              </div>
              <div className="desk-task">
                {a.active ? "Now" : "Last"} / {work(a)}
              </div>
              <div className="brief">
                {a.model || "Model unavailable"} ·{" "}
                {a.skill?.skill || "Skill not reported"}
              </div>
            </button>
          ))}
        </div>
      </div>
      <aside>
        <div className="rosterTitle">
          <Users size={17} /> Team{" "}
          <small>
            {active} active / {agents.length}
          </small>
          <button
            aria-label={wide ? "Show team panel" : "Expand office"}
            onClick={() => expand(!wide)}
          >
            {wide ? <Minimize2 /> : <Maximize2 />}
          </button>
        </div>
        {!wide && (
          <div className="roster">
            {agents.map((a) => {
              const live = a.session.filter((r) => r.interval?.to === null);
              const jobs = a.session.filter((r) => r.toolInterval?.to === null);

              return (
                <button key={a.id} {...interactions(a)}>
                  <b>
                    {name(a)}
                    <ChevronRight />
                  </b>
                  <div className="brief">
                    <span>MODEL</span>
                    {a.model || "Unavailable"}
                    <span>SKILL · {a.skill?.evidence || "NO SIGNAL"}</span>
                    {a.skill?.skill || "Not reported"}
                  </div>
                  <div className="current">
                    {a.active ? "Now" : "Last"} · {work(a)}
                  </div>
                  {(live.length > 0 || jobs.length > 0) && (
                    <small>
                      {count(live.length, "run")} · {count(jobs.length, "tool")}{" "}
                      in progress
                    </small>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </aside>
    </div>
  );
}
