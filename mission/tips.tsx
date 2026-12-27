import React, { useState } from "react";
import { InfoTip } from "./kit";
import { Lightbulb, Copy, Check, X, ChevronDown, RotateCcw } from "lucide-react";
import { ApplyInstruction, useInstructions } from "./apply";

// Hints about installed skills (rules in hints.mjs: missed-skill, rework,
// unreviewed, read-not-invoked, unused). Aggregated ones come from
// GET /skills/hints `items`; per-session ones from the session's details.hints.

type Tip = {
  id: string;
  rule: string;
  level: "warn" | "info";
  skill: string | null;
  title: string;
  detail?: string;
  instruction?: string;
  evidence?: { label: string; n: number }[];
  sessionCount?: number;
  sessions?: { key: string; title?: string | null; source?: string }[];
};

const STORE = "mission.dismissedTips";
// "Commits" -> "31 commits", "PRs" -> "1 PR", skill names unchanged.
const count = ({ label, n }: { label: string; n: number }) => {
  let l = /^[A-Z]{2}/.test(label) ? label : label.toLowerCase();
  if (n === 1 && /[a-z]s$/i.test(l) && !l.includes("-")) l = l.slice(0, -1);
  return `${n} ${l}`;
};
const load = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(STORE) || "{}");
  } catch {
    return {};
  }
};

// A dismissed tip comes back when it shows up in more sessions than when it was dismissed.
function useDismissed() {
  const [store, setStore] = useState(load);
  const save = (next: Record<string, number>) => {
    setStore(next);
    try {
      localStorage.setItem(STORE, JSON.stringify(next));
    } catch {}
  };
  return {
    hidden: (t: Tip) => t.id in store && (t.sessionCount || 0) <= store[t.id],
    dismiss: (t: Tip) => save({ ...store, [t.id]: t.sessionCount || 0 }),
    restoreAll: (ids: string[]) => {
      const next = { ...store };
      ids.forEach((id) => delete next[id]);
      save(next);
    },
  };
}

function CopyInstruction({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="ghost small"
      title={text}
      onClick={() =>
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        })
      }
    >
      {done ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      <span aria-live="polite">{done ? "Copied" : "Copy instruction"}</span>
    </button>
  );
}

function TipItem({ t, openSession, dismiss, session }: { t: Tip; openSession?: (k: string) => void; dismiss?: () => void; session?: string }) {
  const [open, setOpen] = useState(false);
  const examples = Array.isArray(t.sessions) ? t.sessions : [];
  return (
    <li className={"tip " + t.level}>
      <i className="tip-dot" aria-label={t.level === "warn" ? "Worth fixing" : "Suggestion"} />
      <div className="tip-main">
        <b>{t.title}</b>
        {t.detail && <p>{t.detail}</p>}
        {!!t.evidence?.length && (
          <p className="tip-evidence">
            {t.evidence.map((e) => (
              <span key={e.label}>{count(e)}</span>
            ))}
          </p>
        )}
        <div className="tip-actions">
          {t.instruction && <ApplyInstruction text={t.instruction} session={session} />}
          {t.instruction && <CopyInstruction text={t.instruction} />}
          {openSession && examples.length > 0 && (
            <button type="button" className="ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>
              <ChevronDown size={14} className={open ? "turn" : ""} aria-hidden="true" /> Sessions ({examples.length}
              {t.sessionCount && t.sessionCount > examples.length ? ` of ${t.sessionCount}` : ""})
            </button>
          )}
          {dismiss && (
            <button type="button" className="ghost small" onClick={dismiss}>
              <X size={14} aria-hidden="true" /> Dismiss
            </button>
          )}
        </div>
        {open && openSession && (
          <ul className="tip-sessions">
            {examples.map((s) => (
              <li key={s.key}>
                <button type="button" className="link" onClick={() => openSession(s.key)}>
                  {s.title || "Untitled session"}
                </button>
                {s.source && <small className="muted"> · {s.source}</small>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

// Skills page: tips across every session in the window.
export function SkillTips({ items, error, days, scan, openSession }: { items: Tip[] | undefined; error?: string; days?: number; scan?: { complete: boolean; pending: number }; openSession: (k: string) => void }) {
  const store = useDismissed();
  const instructionState = useInstructions("");
  const all = Array.isArray(items) ? items : [];
  const unused = all.filter((t) => t.rule === "unused" && t.skill);
  const tips = all.filter((t) => t.rule !== "unused");
  const appliedLines = new Set(Object.values(instructionState?.applied || {}).map((x) => x.line));
  const isApplied = (t: Tip) => !!t.instruction && appliedLines.has("- " + t.instruction.replace(/\s+/g, " ").trim().replace(/^[-*]\s+/, ""));
  const shown = tips.filter((t) => !store.hidden(t)).sort((a, b) => Number(isApplied(a)) - Number(isApplied(b)) || Number(!!b.instruction) - Number(!!a.instruction) || (a.level === b.level ? 0 : a.level === "warn" ? -1 : 1));
  const hiddenIds = [...tips, ...unused].filter((t) => store.hidden(t)).map((t) => t.id);
  const unusedShown = unused.filter((t) => !store.hidden(t));
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="card" aria-label="Tips for your skills">
      <h2 className="card-title">
        <Lightbulb size={16} aria-hidden="true" /> Tips for your skills <small>{shown.length}</small>
        {hiddenIds.length > 0 && (
          <button type="button" className="link" onClick={() => store.restoreAll(hiddenIds)}>
            <RotateCcw size={12} aria-hidden="true" /> Show {hiddenIds.length} dismissed
          </button>
        )}
      </h2>
      <p className="muted small-print">Tips from sessions{days ? ` in the last ${days} days` : ""}. <InfoTip label="About skill tips">Where sessions skipped a skill that fits the work. Apply an instruction to CLAUDE.md or AGENTS.md (undo any time), or copy it into a prompt.</InfoTip>{scan && !scan.complete && ` Still reading logs (${scan.pending} sessions left), so counts will grow.`}</p>
      {error ? (
        <p className="empty-line">Tips could not be loaded.</p>
      ) : !items ? (
        <p className="empty-line">Looking for tips in your sessions…</p>
      ) : shown.length ? (
        <ul className="tip-list">
          {(expanded ? shown : shown.slice(0, 3)).map((t) => (
            <TipItem key={t.id} t={t} openSession={openSession} dismiss={() => store.dismiss(t)} />
          ))}
        </ul>
      ) : (
        <p className="empty-line">No tips right now — your sessions use the skills that fit their work.</p>
      )}
      {shown.length > 3 && (
        <button type="button" className="link tip-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show fewer tips" : `Show all ${shown.length} tips`}
        </button>
      )}
      {unusedShown.length > 0 && (
        <div className="tip-unused">
          <span className="muted">Not used{days ? ` in ${days} days` : ""}:</span>
          {unusedShown.map((t) => (
            <span key={t.id} className="skill-chip">
              {t.skill}
              <button type="button" aria-label={"Dismiss " + t.skill} title="Dismiss" onClick={() => store.dismiss(t)}>
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

// Session Overview: tips for this session only.
export function SessionTips({ items, session }: { items: Tip[] | undefined; session?: string }) {
  const tips = (Array.isArray(items) ? items : []).filter((t) => t.rule !== "unused");
  if (!tips.length) return null;
  return (
    <section className="card" aria-label="Skill tips for this session">
      <h2 className="card-title">
        <Lightbulb size={16} aria-hidden="true" /> Skill tips <small>{tips.length}</small>
      </h2>
      <ul className="tip-list">
        {tips.map((t) => (
          <TipItem key={t.id} t={t} session={session} />
        ))}
      </ul>
    </section>
  );
}
