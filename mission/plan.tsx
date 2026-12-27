import React, { useState } from "react";
import {
  ChevronDown,
  ClipboardList,
  Gavel,
  ListChecks,
  FileText,
} from "lucide-react";

// Minimal Markdown -> React (no HTML injection): headings, lists, checkboxes,
// tables, code fences, quotes, **bold**, `code`, [links](url) shown as text.
function inline(text: string, key = 0): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  let last = 0,
    m: RegExpExecArray | null,
    i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("`")) out.push(<code key={key + "-" + i++}>{t.slice(1, -1)}</code>);
    else if (t.startsWith("**")) out.push(<b key={key + "-" + i++}>{t.slice(2, -2)}</b>);
    else {
      const [, label, url] = t.match(/\[([^\]]+)\]\(([^)]+)\)/)!;
      out.push(
        <u key={key + "-" + i++} title={url}>
          {label}
        </u>,
      );
    }
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].startsWith("```"); i++) body.push(lines[i]);
      i++;
      blocks.push(<pre key={i}>{body.join("\n")}</pre>);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)/);
    if (h) {
      const Tag = ("h" + Math.min(6, h[1].length + 2)) as "h3";
      blocks.push(<Tag key={i}>{inline(h[2], i)}</Tag>);
      i++;
      continue;
    }
    if (/^\s*\|/.test(line)) {
      const rows: string[][] = [];
      for (; i < lines.length && /^\s*\|/.test(lines[i]); i++)
        if (!/^\s*\|[\s|:-]+\|\s*$/.test(lines[i]))
          rows.push(lines[i].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
      const [head, ...body] = rows;
      blocks.push(
        <div className="md-table" key={i}>
          <table>
            <thead>
              <tr>{head.map((c, j) => <th key={j}>{inline(c, j)}</th>)}</tr>
            </thead>
            <tbody>
              {body.map((r, k) => (
                <tr key={k}>{r.map((c, j) => <td key={j}>{inline(c, j)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*([-*+]|\d+\.)\s/.test(line)) {
      const items: React.ReactNode[] = [];
      const ordered = /^\s*\d+\./.test(line);
      for (; i < lines.length && /^\s*([-*+]|\d+\.)\s/.test(lines[i]); i++) {
        const body = lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, "");
        const box = body.match(/^\[([ xX])\]\s*(.*)/);
        items.push(
          <li key={i} className={box ? (box[1] === " " ? "todo" : "done") : undefined}>
            {box ? <i>{box[1] === " " ? "☐" : "☑"}</i> : null}
            {inline(box ? box[2] : body, i)}
          </li>,
        );
      }
      blocks.push(ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>);
      continue;
    }
    if (line.startsWith(">")) {
      const body: string[] = [];
      for (; i < lines.length && lines[i].startsWith(">"); i++) body.push(lines[i].replace(/^>\s?/, ""));
      blocks.push(<blockquote key={i}>{inline(body.join(" "), i)}</blockquote>);
      continue;
    }
    const para: string[] = [];
    for (
      ;
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6}\s|```|\s*\||\s*([-*+]|\d+\.)\s|>)/.test(lines[i]);
      i++
    )
      para.push(lines[i]);
    blocks.push(<p key={i}>{inline(para.join(" "), i)}</p>);
  }
  return <div className="md">{blocks}</div>;
}

const when = (t: number) =>
  new Date(t).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

type Details = {
  decisions: any[];
  plans: any[];
  checklist: any;
  folders: any[];
};

export function PlanPanel({ details, demo }: { details: Details | null; demo: boolean }) {
  const [tab, setTab] = useState("plan");
  const [folder, setFolder] = useState(0);
  if (demo)
    return (
      <details open className="plan-panel">
        <summary>
          <ChevronDown /> Plan &amp; decisions
        </summary>
        <p className="empty">Demo mode has no plans or decisions. Pick a real session.</p>
      </details>
    );
  if (!details) return <p className="empty-line">Loading this session's plan and decisions…</p>;
  const folders = details.folders || [];
  const f = folders[Math.min(folder, folders.length - 1)];
  const asked = details.decisions || [];
  const counts = {
    decisions: asked.length + (f?.files.decisions ? 1 : 0),
    plan: (details.plans?.length || 0) + (f?.files.plan ? 1 : 0) + (details.checklist ? 1 : 0),
    progress: f?.files.progress ? 1 : 0,
  };
  const tabs: [string, string, any][] = [
    ["plan", "Plan", ClipboardList],
    ["decisions", "Decisions", Gavel],
    ["progress", "Progress", ListChecks],
  ];
  const file = (name: string) =>
    f?.files[name] ? (
      <section className="plan-file">
        <header>
          <FileText size={14} /> {f.id}/{name}.md
          <small>updated {when(f.files[name].mtimeMs)}</small>
        </header>
        <Markdown text={f.files[name].text} />
      </section>
    ) : null;
  return (
    <details open className="plan-panel">
      <summary>
        <ChevronDown /> Plan &amp; decisions
        {f && <small className="plan-source">{f.id} · {f.evidence}</small>}
      </summary>
      <div className="tabs">
        {tabs.map(([id, label, Icon]) => (
          <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
            <Icon />
            {label} ({counts[id as keyof typeof counts]})
          </button>
        ))}
      </div>
      {folders.length > 1 && (
        <div className="plan-folders" role="group" aria-label="Plan folders">
          {folders.map((x, i) => (
            <button key={x.dir} aria-pressed={i === folder} onClick={() => setFolder(i)} title={x.dir}>
              {x.id}
              <small>{x.evidence}</small>
            </button>
          ))}
        </div>
      )}
      <div className="plan-body">
        {tab === "decisions" && (
          <>
            {asked.length > 0 && (
              <section className="asked">
                <header>Asked in this session</header>
                {asked.map((d, i) => (
                  <article key={i} className={d.answer ? "" : "pending"}>
                    <small>
                      {when(d.t)} · {d.header || "Question"}
                    </small>
                    <p>{d.question}</p>
                    {d.options?.length > 0 && (
                      <div className="options">
                        {d.options.map((o: string, j: number) => (
                          <em key={j} className={d.answer && d.answer.startsWith(o) ? "chosen" : ""}>
                            {o}
                          </em>
                        ))}
                      </div>
                    )}
                    <b>{d.answer ? "→ " + d.answer : "Pending — no answer recorded"}</b>
                  </article>
                ))}
              </section>
            )}
            {file("decisions")}
            {counts.decisions === 0 && (
              <p className="empty">
                No decisions recorded: no questions asked in this session and no linked
                decisions.md.
              </p>
            )}
          </>
        )}
        {tab === "plan" && (
          <>
            {file("plan")}
            {details.checklist && (
              <section className="plan-file">
                <header>
                  <ListChecks size={14} /> Checklist ({details.checklist.source})
                  <small>{when(details.checklist.t)}</small>
                </header>
                {details.checklist.note && <p>{details.checklist.note}</p>}
                <ul className="md checklist">
                  {details.checklist.items.map((x: any, i: number) => (
                    <li key={i} className={x.status === "completed" ? "done" : x.status === "in_progress" ? "doing" : "todo"}>
                      <i>{x.status === "completed" ? "☑" : x.status === "in_progress" ? "◐" : "☐"}</i>
                      {x.text}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {(details.plans || []).map((p, i) => (
              <section className="plan-file" key={i}>
                <header>
                  <ClipboardList size={14} /> Plan mode · {p.status}
                  <small>{when(p.t)}</small>
                </header>
                <Markdown text={p.text} />
              </section>
            ))}
            {counts.plan === 0 && (
              <p className="empty">No plan recorded: no linked plan.md, plan-mode plan or checklist.</p>
            )}
          </>
        )}
        {tab === "progress" &&
          (file("progress") || (
            <p className="empty">No linked progress.md for this session.</p>
          ))}
      </div>
    </details>
  );
}
