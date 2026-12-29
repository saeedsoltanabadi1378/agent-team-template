// Fixes for model right-sizing findings. Each fix is a small, previewable,
// undoable change to one file:
//   claude-rule    a line in a marked block of ~/.claude/CLAUDE.md
//   agent-model    `model:` in a custom agent's frontmatter (~/.claude/agents/<type>.md)
//   codex-profile  a [profiles.light] table in ~/.codex/config.toml
// Nothing is written until applyFix() is called for a fix the user accepted.
import fs from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { ALIAS } from "./rightsize.mjs";
import { activeRow, appendRow, readRows } from "./ledger.mjs";

const BLOCK_START = "<!-- mission-control:model-rules start -->";
const BLOCK_END = "<!-- mission-control:model-rules end -->";
const BLOCK_TITLE = "## Model choices (added by Mission Control)";
const PROFILE_HEADER = "[profiles.light]";
const PROFILE_NOTE = "# Added by Mission Control: lighter model for quick questions. Start with: codex -p light";

const id = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12);
const claudeDir = (home) => process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
const codexDir = (home) => process.env.CODEX_HOME || join(home, ".codex");
const statePath = (home) => join(home, ".config/agent-team/mission-applied.json");
const tilde = (p, home) => (p.startsWith(home) ? "~" + p.slice(home.length) : p).replaceAll("\\", "/");
const read = (p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
};
const eol = (text) => (text && text.includes("\r\n") ? "\r\n" : "\n");
function write(p, text) {
  fs.mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, p);
}
// What a rule written by buildFixes() targets, read back from its line.
export function ruleMeta(line) {
  const sub = /spawn ([\w.:-]{1,64}) subagents\b.*model: "([\w.-]{1,64})"/.exec(line || "");
  if (sub) return { group: "subagent", agentType: sub[1], alias: sub[2] };
  const main = /Explore subagent with model: "([\w.-]{1,64})"/.exec(line || "");
  return main ? { group: "main", agentType: "Explore", alias: main[1] } : {};
}
export function loadState(home) {
  try {
    return JSON.parse(fs.readFileSync(statePath(home), "utf8")) || {};
  } catch {
    return {};
  }
}
export function saveState(home, state) {
  write(statePath(home), JSON.stringify(state, null, 2) + "\n");
}

const AGENT_NAME = /^[A-Za-z0-9][\w.-]{0,63}$/;
function agentFile(home, type) {
  if (!AGENT_NAME.test(type || "")) return null;
  const p = join(claudeDir(home), "agents", type + ".md");
  return fs.existsSync(p) ? p : null;
}
function frontmatterModel(text) {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text || "");
  if (!m) return { has: false, value: null };
  const line = /^model:\s*["']?([^"'\r\n]*)["']?\s*$/m.exec(m[1]);
  return { has: true, value: line ? line[1].trim() : null };
}

// ---- build the fix list from a modelRightsize() result ----
export function buildFixes(result, home = homedir()) {
  const fixes = [];
  const claudeMd = join(claudeDir(home), "CLAUDE.md");
  const claudeText = read(claudeMd) || "";

  // Subagents: one fix per agent type. Target = the group with the most light runs.
  const byType = new Map();
  for (const g of result?.subagents || []) {
    if (!g.target || !g.agentType) continue;
    const list = byType.get(g.agentType) || [];
    list.push(g);
    byType.set(g.agentType, list);
  }
  for (const [type, groups] of byType) {
    const why = (gs) => {
      const runs = gs.reduce((n, g) => n + g.light, 0);
      return `${runs} light ${type} run${runs === 1 ? "" : "s"}, about $${gs.reduce((n, g) => n + g.saving, 0).toFixed(2)} at list prices`;
    };
    const file = agentFile(home, type);
    if (file) {
      // An agent file holds one model, so it gets one fix: the target with the most light runs.
      const current = frontmatterModel(read(file));
      if (current.has) {
        const main = groups.slice().sort((a, b) => b.light - a.light)[0];
        const alias = ALIAS[main.target] || main.target;
        fixes.push({
          id: "agent:" + type,
          kind: "agent-model",
          group: "subagent",
          title: `Run ${type} subagents on ${alias}`,
          why: why(groups),
          file,
          path: tilde(file, home),
          change: { set: `model: ${alias}`, from: current.value ? `model: ${current.value}` : null },
          applied: current.value === alias,
          agentType: type,
          alias,
          targets: groups.map((g) => g.target),
          saving: groups.reduce((n, g) => n + g.saving, 0),
        });
        continue;
      }
    }
    // A rule per target model, so each Details card can apply its own.
    const byAlias = new Map();
    for (const g of groups) {
      const alias = ALIAS[g.target] || g.target;
      byAlias.set(alias, [...(byAlias.get(alias) || []), g]);
    }
    for (const [alias, gs] of byAlias) {
      // Haiku is only suggested for read-only work, so a Haiku rule never covers edits.
      // When a Haiku rule covers read-only runs, a bigger model's rule covers the small edits.
      const scope =
        alias === "haiku" || (!byAlias.has("haiku") && gs.every((g) => g.examples.every((e) => !e.edits)))
          ? "read-only"
          : byAlias.has("haiku")
            ? "edits"
            : "light";
      const what = { "read-only": "read-only searching", edits: "small, contained edits", light: "read-only searching or small, contained edits" }[scope];
      const line = `- When you spawn ${type} subagents for ${what}, pass model: "${alias}".`;
      fixes.push({
        id: "rule:" + id(line),
        kind: "claude-rule",
        group: "subagent",
        title: `Use ${alias} for ${scope === "read-only" ? "read-only " : scope === "edits" ? "small-edit " : "light "}${type} subagents`,
        why: why(gs),
        file: claudeMd,
        path: tilde(claudeMd, home),
        change: { add: line },
        applied: claudeText.includes(line),
        agentType: type,
        alias,
        targets: gs.map((g) => g.target),
        saving: gs.reduce((n, g) => n + g.saving, 0),
      });
    }
  }

  // Main Claude sessions that only read: let the big model hand searching to a cheaper subagent.
  const claudeMain = (result?.main || []).filter((g) => /^claude-/.test(g.model || "") && g.target);
  const reading = claudeMain.flatMap((g) => g.examples.filter((e) => !e.edits));
  if (reading.length) {
    const saving = claudeMain.reduce((n, g) => n + g.saving, 0);
    const line = `- For a question that only needs reading or searching code, hand the searching to an Explore subagent with model: "sonnet" and answer from its findings.`;
    fixes.push({
      id: "rule:" + id(line),
      kind: "claude-rule",
      group: "main",
      title: "Let Opus hand code reading to a Sonnet subagent",
      why: `${reading.length}+ question-only sessions on Opus; up to about $${saving.toFixed(2)} at list prices`,
      file: claudeMd,
      path: tilde(claudeMd, home),
      change: { add: line },
      applied: claudeText.includes(line),
      note: "For quick questions you can also start the session with /model sonnet.",
      agentType: "Explore",
      alias: "sonnet",
      saving,
    });
  }

  // Main Codex sessions: a light profile to start quick sessions with.
  const codexMain = (result?.main || []).filter((g) => /^gpt-/.test(g.model || "") && g.target);
  if (codexMain.length) {
    const target = codexMain[0].target;
    const cfg = join(codexDir(home), "config.toml");
    const text = read(cfg) || "";
    const has = text.split(/\r?\n/).some((l) => l.trim() === PROFILE_HEADER);
    const saving = codexMain.reduce((n, g) => n + g.saving, 0);
    const runs = codexMain.reduce((n, g) => n + g.light, 0);
    fixes.push({
      id: "codex:light",
      kind: "codex-profile",
      group: "main",
      title: `Add a "light" Codex profile on ${target}`,
      why: `${runs} quick Codex session${runs === 1 ? "" : "s"}; about $${saving.toFixed(2)} at list prices`,
      file: cfg,
      path: tilde(cfg, home),
      change: { add: [PROFILE_NOTE, PROFILE_HEADER, `model = "${target}"`].join("\n") },
      applied: has && text.includes(`model = "${target}"`),
      blocked: has && !text.includes(PROFILE_NOTE) ? "A [profiles.light] table already exists in config.toml; edit it by hand." : null,
      note: "Then start quick sessions with: codex -p light",
      target,
      saving,
    });
  }
  const known = new Set(fixes.filter((f) => f.kind === "claude-rule").map((f) => f.change.add));
  for (const line of blockRules(claudeText)) {
    if (known.has(line)) continue;
    fixes.push({
      id: "rule:" + id(line),
      kind: "claude-rule",
      group: "earlier",
      title: "Rule added earlier",
      why: "No longer matched by the current findings; keep it or undo it.",
      file: claudeMd,
      path: tilde(claudeMd, home),
      change: { add: line },
      applied: true,
      agentType: ruleMeta(line).agentType,
      alias: ruleMeta(line).alias,
      saving: 0,
    });
  }
  return fixes.sort((a, b) => b.saving - a.saving);
}

// ---- apply / undo ----
const MODEL_BLOCK = { start: BLOCK_START, end: BLOCK_END, title: BLOCK_TITLE };
export function addRule(file, line, { start: BLOCK_START, end: BLOCK_END, title: BLOCK_TITLE } = MODEL_BLOCK) {
  const text = read(file) || "";
  if (text.includes(line)) return;
  const nl = eol(text);
  const s = text.indexOf(BLOCK_START);
  const e = text.indexOf(BLOCK_END);
  let next;
  if (s >= 0 && e > s) next = text.slice(0, e) + line + nl + text.slice(e);
  else {
    const block = [BLOCK_START, BLOCK_TITLE, "", line, BLOCK_END].join(nl) + nl;
    next = text ? text.replace(/\s*$/, "") + nl + nl + block : block;
  }
  write(file, next);
}

export function removeRule(file, line, { start: BLOCK_START, end: BLOCK_END, title: BLOCK_TITLE } = MODEL_BLOCK) {
  const text = read(file);
  if (text == null || !text.includes(line)) return;
  const nl = eol(text);
  let lines = text.split(/\r?\n/).filter((l) => l !== line);
  // Drop the whole block when no rules are left in it.
  const s = lines.indexOf(BLOCK_START);
  const e = lines.indexOf(BLOCK_END);
  if (s >= 0 && e > s && !lines.slice(s + 1, e).some((l) => l.trim() && l !== BLOCK_TITLE)) {
    lines.splice(s, e - s + 1);
    while (s > 0 && s <= lines.length && !(lines[s - 1] || "").trim() && !(lines[s] || "").trim()) lines.splice(s - 1, 1);
  }
  const out = lines.join(nl).replace(/\s*$/, "");
  write(file, out ? out + nl : "");
}

// Rules in the marked block that the current findings no longer produce (kept so they can be undone).
function blockRules(text) {
  const lines = (text || "").split(/\r?\n/);
  const s = lines.indexOf(BLOCK_START);
  const e = lines.indexOf(BLOCK_END);
  return s >= 0 && e > s ? lines.slice(s + 1, e).filter((l) => l.startsWith("- ")) : [];
}

function setAgentModel(file, alias) {
  const text = read(file);
  const m = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---)/.exec(text || "");
  if (!m) throw Object.assign(new Error("Agent file has no frontmatter"), { code: "invalid" });
  const body = /^model:.*$/m.test(m[2]) ? m[2].replace(/^model:.*$/m, `model: ${alias}`) : m[2] + eol(text) + `model: ${alias}`;
  write(file, m[1] + body + m[3] + text.slice(m[0].length));
}

function restoreAgentModel(file, previous) {
  const text = read(file);
  const m = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---)/.exec(text || "");
  if (!m) return;
  const body = previous ? m[2].replace(/^model:.*$/m, `model: ${previous}`) : m[2].replace(/\r?\n?^model:.*$/m, "");
  write(file, m[1] + body + m[3] + text.slice(m[0].length));
}

function addProfile(file, block) {
  const text = read(file) || "";
  if (text.split(/\r?\n/).some((l) => l.trim() === PROFILE_HEADER)) throw Object.assign(new Error("[profiles.light] already exists"), { code: "exists" });
  const nl = eol(text);
  write(file, (text ? text.replace(/\s*$/, "") + nl + nl : "") + block.split("\n").join(nl) + nl);
}

function removeProfile(file, block) {
  const text = read(file);
  if (text == null) return;
  const nl = eol(text);
  const want = block.split("\n");
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l, i) => want.every((w, j) => lines[i + j] === w));
  if (at < 0) return;
  lines.splice(at, want.length);
  write(file, lines.join(nl).replace(/(\r?\n){3,}/g, nl + nl).replace(/(\r?\n)*$/, nl));
}

// State entries from before history was kept don't say what was written (the alias, or the
// profile block). Reading it back from the file would accept whatever is there now, so such
// an entry is only trusted while the file hasn't been touched since it was applied.
const SLACK = 5000;
const legacy = (saved) => !!saved && ((saved.kind === "agent-model" && !saved.alias) || (saved.kind === "codex-profile" && !saved.add));
function untouched(file, at) {
  try {
    return Number.isFinite(at) && fs.statSync(file).mtimeMs <= at + SLACK;
  } catch {
    return false;
  }
}

// Store what a proven legacy entry wrote, so later edits elsewhere in the file don't matter.
export function rememberFix(home, ref, fix) {
  const state = loadState(home);
  const v = state[ref];
  if (!legacy(v) || fix.unproven) return;
  if (v.kind === "agent-model" && fix.alias) v.alias = fix.alias;
  else if (v.kind === "codex-profile" && fix.change?.add) v.add = fix.change.add;
  else return;
  saveState(home, state);
}

// Keys someone added under [profiles.light]: removing the header would move them elsewhere.
export function profileExtended(fix) {
  if (fix?.kind !== "codex-profile" || !fix.change?.add) return false;
  const lines = (read(fix.file) || "").split(/\r?\n/);
  const want = fix.change.add.split("\n");
  const at = lines.findIndex((_, i) => want.every((w, j) => lines[i + j] === w));
  if (at < 0) return false;
  for (const raw of lines.slice(at + want.length)) {
    const line = raw.trim();
    if (line.startsWith("[")) return /^\[\[?\s*profiles\.light\./.test(line);
    if (line && !line.startsWith("#")) return true;
  }
  return false;
}

// Is what this fix writes in the file right now?
export function fixInPlace(fix) {
  if (fix.unproven) return false;
  if (fix.kind === "agent-model") return !!fix.alias && frontmatterModel(read(fix.file)).value === fix.alias;
  if (fix.kind === "claude-rule") return !!fix.change?.add && (read(fix.file) || "").split(/\r?\n/).includes(fix.change.add);
  const lines = (read(fix.file) || "").split(/\r?\n/);
  const want = (fix.change?.add || "").split("\n");
  return !!fix.change?.add && lines.some((_, i) => want.every((w, j) => lines[i + j] === w));
}

// Metadata about a fix for the history: names only, never the line that was written.
export function fixMeta(fix, previous = null) {
  const out = { fixKind: fix.kind, group: fix.group, agentType: fix.agentType, host: fix.kind === "codex-profile" ? "Codex" : "Claude Code" };
  if (fix.kind === "codex-profile") out.model = { from: null, to: fix.target || /^model = "([\w./:@+-]{1,200})"$/m.exec(fix.change?.add || "")?.[1] || null };
  else if (fix.alias) out.alias = { from: previous, to: fix.alias };
  return out;
}

// The fix as it was applied, rebuilt from the state file (so it can be undone or recorded
// even when the findings no longer suggest it). Null when there is no such entry.
export function fixFromState(home, ref, alias = null) {
  const v = loadState(home)[ref];
  if (!v || typeof v.file !== "string" || !v.kind) return null;
  const file = v.file.startsWith("~") ? home + v.file.slice(1) : v.file;
  const fix = { id: ref, kind: v.kind, file, path: v.file, change: {}, alias: v.alias || alias || undefined, group: v.group, agentType: v.agentType };
  if (legacy(v) && !untouched(file, v.at)) fix.unproven = true;
  if (v.kind === "agent-model") {
    fix.group = "subagent";
    fix.agentType = ref.replace(/^agent:/, "");
    if (!fix.alias) fix.alias = frontmatterModel(read(file)).value || undefined;
  } else if (v.kind === "claude-rule") {
    const line = v.add || blockRules(read(file)).find((l) => "rule:" + id(l) === ref);
    fix.change.add = line;
    Object.assign(fix, ruleMeta(line));
  } else if (v.kind === "codex-profile") {
    let block = v.add;
    if (!block) {
      const lines = (read(file) || "").split(/\r?\n/);
      const i = lines.indexOf(PROFILE_NOTE);
      if (i >= 0) block = lines.slice(i, i + 3).join("\n");
    }
    fix.change.add = block;
    fix.group = "main";
  }
  return fix;
}

const conflict = (message) => Object.assign(new Error(message), { code: "conflict", conflicts: ["file"] });

// Returns { changed, changeId }. Applying what is already in place changes nothing.
export function applyFix(home, fix, { source = "mission" } = {}) {
  if (!fix) throw Object.assign(new Error("Unknown fix"), { code: "missing" });
  if (fix.blocked) throw Object.assign(new Error(fix.blocked), { code: "exists" });
  const state = loadState(home);
  if (fix.kind !== "codex-profile" && fixInPlace(fix)) return { changed: false, changeId: activeRow(readRows(home), "fix", fix.id)?.id ?? null };
  let previous = null;
  if (fix.kind === "claude-rule") addRule(fix.file, fix.change.add);
  else if (fix.kind === "codex-profile") addProfile(fix.file, fix.change.add);
  else if (fix.kind === "agent-model") {
    previous = frontmatterModel(read(fix.file)).value;
    state[fix.id] = { ...(state[fix.id] || {}), previous };
    setAgentModel(fix.file, fix.alias);
  } else throw Object.assign(new Error("Unsupported fix"), { code: "invalid" });
  const row = appendRow(home, { kind: "fix", action: "apply", source, ref: fix.id, ...fixMeta(fix, previous) });
  state[fix.id] = {
    ...(state[fix.id] || {}),
    at: row?.at ?? Date.now(),
    file: fix.path,
    kind: fix.kind,
    ...(fix.kind === "agent-model" ? {} : { add: fix.change.add }),
    alias: fix.alias,
    group: fix.group,
    agentType: fix.agentType,
    changeId: row?.id,
  };
  saveState(home, state);
  return { changed: true, changeId: row?.id ?? null };
}

// Only undoes what is still as Mission Control left it; otherwise { code: "conflict" }
// and neither the file, the state nor the history is touched.
export function undoFix(home, fix, { source = "mission" } = {}) {
  if (!fix) throw Object.assign(new Error("Unknown fix"), { code: "missing" });
  const state = loadState(home);
  const saved = state[fix.id];
  if (legacy(saved)) {
    // Undo what the untouched file holds, not what would be suggested today.
    const own = fixFromState(home, fix.id);
    if (!own || own.unproven) throw conflict("This was applied before history was kept and the file has changed since, so it was left as it is.");
    fix = own;
  }
  if (fix.kind === "claude-rule") {
    if (!fixInPlace(fix)) throw conflict("The rule is no longer in the file, so nothing was changed.");
    removeRule(fix.file, fix.change.add);
  } else if (fix.kind === "codex-profile") {
    if (!fixInPlace(fix)) throw conflict("The profile was changed or removed, so nothing was changed.");
    if (profileExtended(fix)) throw conflict("Settings were added under [profiles.light], so it was left as it is.");
    removeProfile(fix.file, fix.change.add);
  } else if (fix.kind === "agent-model") {
    if (!saved) throw conflict("Mission Control did not set this model, so it was left as it is.");
    if (!fixInPlace({ ...fix, alias: saved.alias || fix.alias })) throw conflict("The agent's model was changed since, so it was left as it is.");
    restoreAgentModel(fix.file, saved.previous ?? null);
  } else throw Object.assign(new Error("Unsupported fix"), { code: "invalid" });
  const active = activeRow(readRows(home), "fix", fix.id);
  const meta = fixMeta(fix);
  if (meta.alias) meta.alias = { from: saved?.alias || fix.alias, to: saved?.previous ?? null };
  if (meta.model) meta.model = { from: meta.model.to, to: null };
  const row = appendRow(home, { kind: "fix", action: "undo", source, ref: fix.id, undoOf: active?.id, ...meta });
  delete state[fix.id];
  saveState(home, state);
  return { changed: true, changeId: row?.id ?? null };
}

export function appliedAt(home) {
  const state = loadState(home);
  return Object.fromEntries(Object.entries(state).map(([k, v]) => [k, v?.at || null]));
}
