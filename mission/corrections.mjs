// Pure: find the corrections a user keeps repeating to their agents ("no, use pnpm",
// "don't touch the lockfile") and draft one rule line for each repeated theme.
// Message text never leaves this module except as the quotes and drafts it returns,
// and the server only serves those when the user has turned message reading on.
import { createHash } from "node:crypto";

const MAX_LEN = 400;
const LEAD =
  /^(?:no+\b|nope\b|nah\b|wrong\b|stop\b|wait\b|don'?t\b|do not\b|never\b|always\b|actually\b|instead\b|why (?:did|are|do) you\b|i (?:said|told you|asked you|already said)\b|that'?s not\b|thats not\b|not what i\b|please (?:don'?t|do not|stop|never|always)\b|you (?:should(?:n'?t| not)?|forgot|didn'?t|did not|keep|always|never)\b|undo\b|revert (?:that|this|it)\b)/i;
const ANYWHERE =
  /\b(?:instead of|i told you|i already (?:said|told)|stop (?:doing|using|adding|creating|changing|running)|(?:don'?t|do not|never) (?:ever )?(?:use|add|touch|change|create|run|commit|push|modify|delete|remove|edit|install|write|mock|skip))\b/i;

// Corrections that state a standing preference ("don't …", "always …", "use X instead of Y"),
// as opposed to one-off redirects ("no, for now do the handover"). Only these become rules.
const DIRECTIVE = /\b(?:don'?t|do not|dont|never|always|stop|avoid|instead of|rather than|make sure|from now on|every time|each time|no need to|you should(?:n'?t| not)?|prefer)\b/i;
export function isDirective(text) {
  return isCorrection(text) && DIRECTIVE.test(String(text).slice(0, 240)) && !/^\s*(?:i mean|for now|this time)\b/i.test(text);
}

// True for a short user message that reads like a correction of the agent.
export function isCorrection(text) {
  if (typeof text !== "string") return false;
  const t = text.trim();
  if (t.length < 4 || t.length > MAX_LEN) return false;
  if (/^[<[#/!`]|^caveat:/i.test(t)) return false; // injected context, commands, interrupts, code
  return LEAD.test(t) || ANYWHERE.test(t.slice(0, 200));
}

const STOP = new Set(
  "the a an and or but to of in on at for with from by is are was were be been it its this that these those you your i me my we our they them he she his her do does did done don't dont not no nope nah never always please just again now then so if as can could should would will wont won't use using used make made get got have has had what why how when where which who there here also only still really very too all any some more most other than into about like want need said told asked already instead stop wait actually thing things one way time file files code".split(
    " ",
  ),
);

export function terms(text) {
  const out = new Set();
  for (const raw of String(text || "").toLowerCase().match(/[a-z0-9][a-z0-9._+-]*[a-z0-9+]|[a-z0-9]/g) || []) {
    const w = raw.replace(/\.$/, "");
    if (w.length < 3 && !/\d/.test(w)) continue;
    if (STOP.has(w)) continue;
    out.add(w);
  }
  return out;
}

const overlap = (a, b) => {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n;
};

const sentenceCase = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// A first draft of one rule line from a correction. The user edits it before applying.
export function draftRule(text) {
  let s = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  // First sentence only.
  s = s.split(/(?<=[.!?])\s+(?=[A-Z])/)[0] || s;
  for (let i = 0; i < 4; i++) {
    const next = s
      .replace(/^(?:no+(?! need\b)|nope|nah|wrong|wait|actually|hmm+|ugh|again|ok(?:ay)?|so|well|hey|please|pls)\b[\s,.!:;-]*/i, "")
      .replace(/^(?:that'?s|thats|this is) (?:not|wrong)(?: what i (?:asked|wanted|meant))?[\s,.!:;-]*/i, "");
    if (next === s) break;
    s = next;
  }
  s = s
    .replace(/^i (?:told|asked) you not to\s+/i, "don't ")
    .replace(/^i (?:told|asked) you to\s+/i, "")
    .replace(/^i (?:already )?said\s+(?:to\s+)?/i, "")
    .replace(/^you (?:should not|shouldn'?t)\s+/i, "don't ")
    .replace(/^you should\s+/i, "")
    .replace(/^you (?:forgot|didn'?t|did not) (?:to\s+)?/i, "always ")
    .replace(/^you keep\s+(\w+ing)\b/i, (_, v) => "don't keep " + v)
    .replace(/^why (?:are|did|do) you (?:keep )?(?:using|use)\s+/i, "don't use ")
    .replace(/^no need to\s+/i, "don't ")
    .replace(/^(?:do not|dont)\b/i, "don't")
    .replace(/^stop\s+(\w+ing)\b/i, (_, v) => "don't keep " + v)
    .replace(/[\s,;:-]+$/, "");
  if (!s) return "";
  s = sentenceCase(s);
  if (s.length > 200) s = s.slice(0, 197).replace(/\s+\S*$/, "") + "…";
  if (!/[.!?…]$/.test(s)) s += ".";
  return s;
}

const idOf = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12);

// messages: [{ session, title?, cwd?, host, t, text }]
// Returns themes repeated across at least `minSessions` sessions, strongest first.
export function correctionThemes(messages, { minSessions = 2, limit = 12 } = {}) {
  const items = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || !isDirective(m.text)) continue;
    const words = terms(m.text);
    if (words.size < 1) continue;
    items.push({ ...m, words });
  }
  items.sort((a, b) => a.t - b.t);
  const clusters = [];
  for (const it of items) {
    let best = null,
      bestScore = 0;
    for (const c of clusters) {
      const shared = overlap(it.words, c.core);
      const jac = shared / (it.words.size + c.core.size - shared || 1);
      // Two shared terms, or one distinctive shared term (a tool or path-like word) in short messages.
      const distinctive = [...it.words].some((w) => c.core.has(w) && (/[\d._+-]/.test(w) || w.length >= 6));
      const ok = shared >= 2 ? jac >= 0.2 : shared === 1 && distinctive && it.words.size <= 4 && c.core.size <= 4;
      const score = shared + jac;
      if (ok && score > bestScore) {
        best = c;
        bestScore = score;
      }
    }
    if (best) {
      best.items.push(it);
      for (const w of it.words) best.counts.set(w, (best.counts.get(w) || 0) + 1);
      best.words = new Set([...best.words, ...it.words]);
      const need = Math.max(2, Math.ceil(best.items.length / 2));
      best.core = new Set([...best.counts].filter(([, n]) => n >= need).map(([w]) => w));
      if (!best.core.size) best.core = new Set(it.words);
    } else {
      clusters.push({ items: [it], words: new Set(it.words), core: new Set(it.words), counts: new Map([...it.words].map((w) => [w, 1])) });
    }
  }
  const themes = [];
  for (const c of clusters) {
    const sessions = new Set(c.items.map((i) => i.session));
    if (sessions.size < minSessions) continue;
    // Representative: the message sharing the most core terms, shorter wins ties.
    const rep = c.items
      .slice()
      .sort((a, b) => overlap(b.words, c.core) - overlap(a.words, c.core) || a.text.length - b.text.length)[0];
    const cwds = new Set(c.items.map((i) => i.cwd || ""));
    const hosts = [...new Set(c.items.map((i) => i.host).filter(Boolean))];
    const key = [...c.core].sort().join(" ") || rep.text.toLowerCase();
    themes.push({
      id: idOf(key),
      rule: draftRule(rep.text),
      terms: [...c.core].slice(0, 6),
      sessions: sessions.size,
      times: c.items.length,
      last: Math.max(...c.items.map((i) => i.t)),
      hosts,
      cwd: cwds.size === 1 ? [...cwds][0] || null : null,
      quotes: c.items
        .slice(-5)
        .reverse()
        .map((i) => ({ text: i.text.length > 240 ? i.text.slice(0, 237) + "…" : i.text, session: i.session, title: i.title || null, t: i.t })),
    });
  }
  themes.sort((a, b) => b.sessions - a.sessions || b.times - a.times || b.last - a.last);
  return themes.slice(0, limit);
}

// The rule as written to a rules file: one bullet line, no newlines or markers.
export function cleanRule(text) {
  if (typeof text !== "string") return null;
  const s = text.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().replace(/^[-*]\s+/, "");
  if (s.length < 4 || s.length > 300) return null;
  if (/<!--|-->/.test(s)) return null;
  return "- " + s;
}
