// Apply and undo rules learned from repeated corrections. Each rule is one bullet line
// in a marked block of a rules file the agent reads:
//   ~/.claude/CLAUDE.md, ~/.codex/AGENTS.md, or the project's CLAUDE.md / AGENTS.md.
// Analyses (skill tips, sideways sessions, AI analysis) use the same code with ADVICE_BLOCK.
// Applied rules are recorded in ~/.config/agent-team/mission-learned.json so they can be undone.
import fs from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { activeRow, appendRow, readRows } from "./ledger.mjs";
import { addRule, removeRule } from "./model-fixes.mjs";
import { cleanRule } from "./corrections.mjs";

export const LEARNED_BLOCK = {
  start: "<!-- mission-control:learned-rules start -->",
  end: "<!-- mission-control:learned-rules end -->",
  title: "## Learned from your corrections (added by Mission Control)",
};

// Instructions applied from an analysis (skill tips, sessions that went sideways, AI analysis).
export const ADVICE_BLOCK = {
  start: "<!-- mission-control:advice start -->",
  end: "<!-- mission-control:advice end -->",
  title: "## Suggested by analysis (added by Mission Control)",
};
const BLOCKS = { learned: LEARNED_BLOCK, advice: ADVICE_BLOCK };
// Ids of applied instructions: the target and the line, so the same line can go to two files.
export const adviceId = (target, line) => createHash("sha256").update(target + "\0" + line).digest("hex").slice(0, 12);

const statePath = (home) => join(home, ".config/agent-team/mission-learned.json");
const tilde = (p, home) => (p.startsWith(home) ? "~" + p.slice(home.length) : p).replaceAll("\\", "/");
function load(home) {
  try {
    return JSON.parse(fs.readFileSync(statePath(home), "utf8")) || {};
  } catch {
    return {};
  }
}
function save(home, state) {
  const p = statePath(home);
  fs.mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, p);
}

const roots = new Map();
export function projectRoot(cwd) {
  if (!cwd || typeof cwd !== "string") return null;
  if (roots.has(cwd)) return roots.get(cwd);
  let root = null;
  try {
    if (fs.existsSync(cwd)) {
      const r = spawnSync("git", ["-c", "core.fsmonitor=false", "-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: 5000, windowsHide: true });
      if (r.status === 0) root = r.stdout.trim().replaceAll("/", process.platform === "win32" ? "\\" : "/") || null;
    }
  } catch {}
  roots.set(cwd, root);
  return root;
}

// Where a rule can go. Project files are offered when every correction came from one project.
export function ruleTargets(home = homedir(), cwd = null) {
  const claude = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const codex = process.env.CODEX_HOME || join(home, ".codex");
  const out = [
    { id: "claude", label: "All projects, Claude Code", file: join(claude, "CLAUDE.md") },
    { id: "codex", label: "All projects, Codex", file: join(codex, "AGENTS.md") },
  ];
  const root = projectRoot(cwd);
  if (root) {
    const name = root.split(/[\\/]/).pop();
    out.push({ id: "project-claude", label: `${name} only, Claude Code`, file: join(root, "CLAUDE.md") });
    out.push({ id: "project-agents", label: `${name} only, AGENTS.md`, file: join(root, "AGENTS.md") });
  }
  return out.map((t) => ({ ...t, path: tilde(t.file, home) }));
}

export function learnedState(home = homedir()) {
  const state = load(home);
  const out = {};
  for (const [id, v] of Object.entries(state)) if (v && typeof v === "object") out[id] = { at: v.at, path: v.path, line: v.line, changeId: v.changeId, target: v.target, block: v.block || "learned" };
  return out;
}

// Where a learned rule went, for the history: host, target and (for project files) a
// hash of the project folder instead of its path.
export function ruleMeta(file, target) {
  const meta = { target, host: target === "codex" || target === "project-agents" ? "Codex" : "Claude Code" };
  if (target.startsWith("project-")) meta.project = createHash("sha256").update(dirname(file)).digest("hex").slice(0, 12);
  return meta;
}

export function ruleInPlace(entry) {
  try {
    return fs.readFileSync(entry.file, "utf8").split(/\r?\n/).includes(entry.line);
  } catch {
    return false;
  }
}

// The rule's text is nowhere in its file any more (removed by hand, or the file is gone).
// A line that was only edited around still counts as present.
function ruleGone(entry) {
  try {
    return !fs.readFileSync(entry.file, "utf8").includes(entry.line);
  } catch (e) {
    return e?.code === "ENOENT";
  }
}

export function applyRule(home, { id, target, text, block = "learned", source = "mission" }, targets) {
  if (typeof id !== "string" || !/^[0-9a-f]{12}$/.test(id)) throw Object.assign(new Error("Unknown rule"), { code: "invalid" });
  const line = cleanRule(text);
  if (!line) throw Object.assign(new Error("A rule is one line of 4 to 300 characters."), { code: "invalid" });
  const t = (targets || []).find((x) => x.id === target);
  if (!t) throw Object.assign(new Error("Pick where the rule goes."), { code: "invalid" });
  const state = load(home);
  if (state[id] && !ruleGone(state[id])) throw Object.assign(new Error("This rule is already applied. Undo it first."), { code: "exists" });
  if (!BLOCKS[block]) throw Object.assign(new Error("Unknown rule block"), { code: "invalid" });
  addRule(t.file, line, BLOCKS[block]);
  const row = appendRow(home, { kind: "rule", action: "apply", source, ref: id, ...ruleMeta(t.file, t.id) });
  state[id] = { at: row?.at ?? Date.now(), file: t.file, path: t.path, line, target: t.id, changeId: row?.id, ...(block === "learned" ? {} : { block }) };
  save(home, state);
  return learnedState(home);
}

export function learnedEntry(home, id) {
  const v = load(home)[id];
  return v && typeof v === "object" ? v : null;
}

export function undoRule(home, id) {
  const state = load(home);
  const v = state[id];
  if (!v) throw Object.assign(new Error("Nothing to undo."), { code: "missing" });
  // Already gone: only forget it. Otherwise removeRule needs the line unchanged.
  if (!ruleGone(v)) {
    if (!ruleInPlace(v)) throw Object.assign(new Error("The rule was edited by hand, so nothing was changed."), { code: "conflict", conflicts: ["file"] });
    removeRule(v.file, v.line, BLOCKS[v.block] || LEARNED_BLOCK);
  }
  const active = activeRow(readRows(home), "rule", id);
  appendRow(home, { kind: "rule", action: "undo", source: active?.source === "analysis" ? "analysis" : "mission", ref: id, undoOf: active?.id, target: active?.target, host: active?.host, project: active?.project });
  delete state[id];
  save(home, state);
  return learnedState(home);
}
