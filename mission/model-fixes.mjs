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
    const main = groups.slice().sort((a, b) => b.light - a.light)[0];
    const alias = ALIAS[main.target] || main.target;
    const runs = groups.reduce((n, g) => n + g.light, 0);
    const saving = groups.reduce((n, g) => n + g.saving, 0);
    // Haiku is only suggested for read-only work, so a Haiku rule never covers edits.
    const readOnly = alias === "haiku" || groups.every((g) => g.examples.every((e) => !e.edits));
    const why = `${runs} light ${type} run${runs === 1 ? "" : "s"}, about $${saving.toFixed(2)} at list prices`;
    const file = agentFile(home, type);
    if (file) {
      const current = frontmatterModel(read(file));
      if (current.has) {
        fixes.push({
          id: "agent:" + type,
          kind: "agent-model",
          group: "subagent",
          title: `Run ${type} subagents on ${alias}`,
          why,
          file,
          path: tilde(file, home),
          change: { set: `model: ${alias}`, from: current.value ? `model: ${current.value}` : null },
          applied: current.value === alias,
          agentType: type,
          alias,
          saving,
        });
        continue;
      }
    }
    const line = `- When you spawn ${type} subagents for ${readOnly ? "read-only searching" : "read-only searching or small, contained edits"}, pass model: "${alias}".`;
    fixes.push({
      id: "rule:" + id(line),
      kind: "claude-rule",
      group: "subagent",
      title: `Use ${alias} for ${readOnly ? "read-only " : "light "}${type} subagents`,
      why,
      file: claudeMd,
      path: tilde(claudeMd, home),
      change: { add: line },
      applied: claudeText.includes(line),
      saving,
    });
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

export function applyFix(home, fix) {
  if (!fix) throw Object.assign(new Error("Unknown fix"), { code: "missing" });
  if (fix.blocked) throw Object.assign(new Error(fix.blocked), { code: "exists" });
  const state = loadState(home);
  if (fix.kind === "claude-rule") addRule(fix.file, fix.change.add);
  else if (fix.kind === "codex-profile") addProfile(fix.file, fix.change.add);
  else if (fix.kind === "agent-model") {
    state[fix.id] = { ...(state[fix.id] || {}), previous: frontmatterModel(read(fix.file)).value };
    setAgentModel(fix.file, fix.alias);
  } else throw Object.assign(new Error("Unsupported fix"), { code: "invalid" });
  state[fix.id] = { ...(state[fix.id] || {}), at: Date.now(), file: fix.path, kind: fix.kind };
  saveState(home, state);
}

export function undoFix(home, fix) {
  if (!fix) throw Object.assign(new Error("Unknown fix"), { code: "missing" });
  const state = loadState(home);
  if (fix.kind === "claude-rule") removeRule(fix.file, fix.change.add);
  else if (fix.kind === "codex-profile") removeProfile(fix.file, fix.change.add);
  else if (fix.kind === "agent-model") restoreAgentModel(fix.file, state[fix.id]?.previous ?? null);
  delete state[fix.id];
  saveState(home, state);
}

export function appliedAt(home) {
  const state = loadState(home);
  return Object.fromEntries(Object.entries(state).map(([k, v]) => [k, v?.at || null]));
}
