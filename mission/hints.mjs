// Pure skill-hint engine: extracts session facets, deterministic hints (rules a–e),
// allowlisted command verbs, and repeated command-sequence candidates. No fs access.
import { classify } from "./workflow.mjs";

const ROLE_SKILL = {
  research: "team-scout",
  architecture: "team-architect",
  implement: "team-developer",
  "db-administrator": "team-db-administrator",
  backend: "team-backend-developer",
  frontend: "team-frontend-developer",
  design: "team-designer",
  review: "team-reviewer",
  qa: "team-qa",
};

const plainSkill = (n) =>
  typeof n === "string" ? n.trim().replace(/^(?:userSettings|projectSettings|localSettings):/, "") : "";
const bareSkill = (n) => {
  const s = plainSkill(n);
  const i = s.lastIndexOf(":");
  return (i >= 0 ? s.slice(i + 1) : s).toLowerCase();
};

// ---- path & command classifiers ----
const DB_PATH = /\.sql$|(^|\/)migrations?\/|schema\.prisma$|(^|\/)alembic\/|knexfile|drizzle|\.(?:db|sqlite3?)$/i;
const FRONTEND_PATH = /\.(?:tsx|jsx|vue|svelte|css|scss|sass|less|html)$/i;
export const DOCS_PATH = /\.(?:md|mdx|txt)$/i;
export const PLAN_FILE = /(?:^|\/)\.agents\/plans\/|(?:^|\/)(?:plan|decisions|progress)\.md$/i;
export const MEMORY_FILE = /(?:^|\/)memory\/[^/]+\.md$/i;
const SKILL_MD = /(?:^|\/)([\w.-]+)\/SKILL\.md$/i;

export const TESTS = /\b(npm(?:\.cmd)? (?:run )?test|node --test|dotnet test|pytest|python3? -m (?:unittest|pytest)|go test|cargo test|vitest|jest|playwright test)\b/i;
export const GIT_COMMIT = /\bgit\s+(?:-[A-Za-z]\s+\S+\s+|--[\w-]+(?:=\S+)?\s+)*commit\b/;
const GIT_PUSH = /\bgit\s+(?:-[A-Za-z]\s+\S+\s+|--[\w-]+(?:=\S+)?\s+)*push\b/;
const GH_PR = /\bgh\s+pr\s+(?:create|edit|ready|merge)\b/;
const TEAM_SKILL_MENTION = /\b(team-(?:planner|scout|architect|designer|developer|backend-developer|frontend-developer|db-administrator|qa|reviewer|verifier|feature-research))\b/gi;

const normPath = (p) => (typeof p === "string" ? p.replaceAll("\\", "/").trim() : "");

// ---- Codex exec JS parser (R1) ----
// Tokenizes JS just enough to find string literals passed to apply_patch,
// shell/exec_command, and read_file without ever running regexes over patch bodies.
function tokenizeJs(code) {
  const tokens = [];
  let i = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    if (ch <= " ") {
      i++;
      continue;
    }
    if (ch === "/" && code[i + 1] === "/") {
      i += 2;
      while (i < n && code[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      let val = "";
      let dynamic = false;
      i++;
      while (i < n && code[i] !== q) {
        if (q === "`" && code[i] === "$" && code[i + 1] === "{") {
          dynamic = true;
          let depth = 1;
          i += 2;
          while (i < n && depth > 0) {
            if (code[i] === "{") depth++;
            else if (code[i] === "}") depth--;
            i++;
          }
          continue;
        }
        if (code[i] === "\\" && i + 1 < n) {
          const esc = code[i + 1];
          val += esc === "n" ? "\n" : esc === "r" ? "\r" : esc === "t" ? "\t" : esc;
          i += 2;
          continue;
        }
        val += code[i++];
      }
      if (i < n) i++;
      tokens.push({ t: "str", v: val, dynamic });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let s = i++;
      while (i < n && /[\w$]/.test(code[i])) i++;
      tokens.push({ t: "id", v: code.slice(s, i) });
      continue;
    }
    tokens.push({ t: "p", v: ch });
    i++;
  }
  return tokens;
}

function patchHeaderPaths(patchText) {
  const paths = [];
  if (typeof patchText !== "string") return paths;
  for (const line of patchText.split(/\r?\n/)) {
    const m = /^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/.exec(line.trim());
    if (m) paths.push(m[1].trim());
  }
  return paths;
}

const EXEC_SHELL_CALLS = /^(?:shell|exec_command|shell_command|local_shell|run_command)$/;
const EXEC_READ_CALLS = /^(?:read_file|view_file|read|open|list_dir|list_directory|grep|glob|search_file_content|find_by_name)$/;

// Extract paths, commands, skill reads and opacity flag from a Codex exec JS body.
export function parseCodexExec(code) {
  const res = { paths: [], commands: [], reads: [], opaque: false };
  if (typeof code !== "string" || !code.trim()) {
    res.opaque = true;
    return res;
  }
  const toks = tokenizeJs(code);
  let recognized = 0;
  for (let i = 0; i < toks.length; i++) {
    const cur = toks[i];
    if (cur.t !== "id" || toks[i + 1]?.t !== "p" || toks[i + 1].v !== "(") continue;
    // Collect tokens inside matching (...)
    let depth = 1;
    let j = i + 2;
    const args = [];
    while (j < toks.length && depth > 0) {
      if (toks[j].t === "p" && toks[j].v === "(") depth++;
      else if (toks[j].t === "p" && toks[j].v === ")") depth--;
      if (depth > 0) args.push(toks[j]);
      j++;
    }
    if (cur.v === "apply_patch") {
      recognized++;
      let found = false;
      for (const a of args) {
        if (a.t === "str" && !a.dynamic) {
          const ps = patchHeaderPaths(a.v);
          if (ps.length) {
            res.paths.push(...ps);
            found = true;
          }
        }
      }
      if (!found) res.opaque = true;
      i = j - 1;
      continue;
    }
    if (EXEC_SHELL_CALLS.test(cur.v)) {
      recognized++;
      let found = false;
      // Direct string literal: exec_command("npm test")
      if (args.length && args[0].t === "str" && !args[0].dynamic) {
        res.commands.push(args[0].v);
        found = true;
      } else {
        // Object literal: exec_command({ cmd: "npm test" }) or { command: ["git", "push"] }
        for (let k = 0; k < args.length; k++) {
          const key = args[k];
          if ((key.t === "id" || key.t === "str") && (key.v === "cmd" || key.v === "command") && args[k + 1]?.v === ":") {
            const val = args[k + 2];
            if (val?.t === "str" && !val.dynamic) {
              res.commands.push(val.v);
              found = true;
            } else if (val?.t === "p" && val.v === "[") {
              const parts = [];
              let ok = true;
              let m = k + 3;
              while (m < args.length && !(args[m].t === "p" && args[m].v === "]")) {
                if (args[m].t === "str" && !args[m].dynamic) parts.push(args[m].v);
                else if (args[m].t === "p" && args[m].v === ",") {
                  // separator
                } else ok = false;
                m++;
              }
              if (ok && parts.length) {
                res.commands.push(parts.join(" "));
                found = true;
              }
            }
          }
        }
      }
      if (!found) res.opaque = true;
      i = j - 1;
      continue;
    }
    if (EXEC_READ_CALLS.test(cur.v)) {
      recognized++;
      for (const a of args) {
        if (a.t === "str" && !a.dynamic) res.reads.push(a.v);
      }
      i = j - 1;
      continue;
    }
  }
  if (recognized === 0) res.opaque = true;
  return res;
}

// Extract all commands from an action (including Codex exec JS-wrapped calls).
export function actionCommands(a) {
  if (!a || typeof a !== "object") return [];
  const name = a.tool || "";
  const input = a.input || {};
  if (name === "exec") {
    const code = typeof a.cmd === "string" ? a.cmd : typeof input.cmd === "string" ? input.cmd : typeof input.code === "string" ? input.code : typeof input.input === "string" ? input.input : "";
    return parseCodexExec(code).commands;
  }
  const cmd =
    typeof a.cmd === "string"
      ? a.cmd
      : typeof input.command === "string"
        ? input.command
        : Array.isArray(input.command)
          ? input.command.join(" ")
          : typeof input.cmd === "string"
            ? input.cmd
            : "";
  return cmd ? [cmd] : [];
}

// Paths one action edited (Edit/Write tools, apply_patch headers, Codex exec), normalised to "/".
export function editedPaths(a) {
  if (!a || typeof a !== "object") return [];
  const name = a.tool || "";
  const input = a.input || {};
  if (name === "exec") {
    const code = [a.cmd, input.cmd, input.code, input.input].find((x) => typeof x === "string") || "";
    return parseCodexExec(code).paths.map(normPath).filter(Boolean);
  }
  if (/^apply_patch$/i.test(name)) {
    const text = [input.patch, input.cmd, a.cmd].find((x) => typeof x === "string") || "";
    const ps = patchHeaderPaths(text);
    return (ps.length ? ps : [input.file_path || input.path || a.file].filter(Boolean)).map(normPath);
  }
  if (/^(Edit|Write|MultiEdit|NotebookEdit|write_file|replace|edit|file_change)$/i.test(name)) {
    const p = normPath(input.file_path || input.path || input.notebook_path || a.file || "");
    return p ? [p] : [];
  }
  return [];
}

// ---- facets(actions, { source, typedSkills }) ----
export function facets(actions, { source = "", typedSkills = [] } = {}) {
  const list = Array.isArray(actions) ? actions.slice().sort((a, b) => (a?.t || 0) - (b?.t || 0)) : [];
  const isCodex = /codex/i.test(source);
  const used = new Set();
  const readSkills = new Set();
  const editedSkills = new Set();
  for (const s of Array.isArray(typedSkills) ? typedSkills : []) {
    const p = plainSkill(s);
    if (p) used.add(p);
  }

  let db = 0;
  let frontend = 0;
  let edits = 0;
  let docs = 0;
  let tests = 0;
  let testFails = 0;
  let commits = 0;
  let pushes = 0;
  let prs = 0;
  let review = 0;
  let plan = 0;
  let opaque = false;

  // Rework cycle state machine: 0=idle, 1=failed check, 2=failed check -> edit
  let reworkState = 0;
  let reworkCycles = 0;
  let lastEditIdx = -1;
  let lastReviewIdx = -1;

  const recordPathEdit = (rawPath, idx) => {
    const p = normPath(rawPath);
    if (!p || MEMORY_FILE.test(p)) return;
    const skillEdit = SKILL_MD.exec(p);
    if (skillEdit) editedSkills.add(bareSkill(skillEdit[1]));
    if (PLAN_FILE.test(p)) {
      plan++;
      return;
    }
    edits++;
    lastEditIdx = idx;
    if (reworkState === 1) reworkState = 2;
    if (DOCS_PATH.test(p)) docs++;
    if (DB_PATH.test(p)) db++;
    if (FRONTEND_PATH.test(p)) frontend++;
  };

  const recordSkillRead = (rawPath) => {
    const m = SKILL_MD.exec(normPath(rawPath));
    if (!m) return;
    const sk = plainSkill(m[1]);
    if (!sk) return;
    if (isCodex) used.add(sk);
    else readSkills.add(sk);
  };

  const recordCommand = (cmd, ok, idx) => {
    if (!cmd) return;
    // Check SKILL.md read via shell command
    const readMatch = /(?:^|[\s;])(?:Get-Content|cat|type|head|tail)\s+["']?([^"';\n|]*?SKILL\.md)["']?/i.exec(cmd);
    if (readMatch) recordSkillRead(readMatch[1]);
    // Advisor call in shell command
    const advMatch = /\bpython3?\s+[^;\n|]*?advisor\.py["']?\s+(research|architecture|implement|db-administrator|backend|frontend|design|review|qa)\b/i.exec(cmd);
    if (advMatch) {
      const role = advMatch[1].toLowerCase();
      const sk = ROLE_SKILL[role];
      if (sk) used.add(sk);
      if (role === "review") {
        review++;
        lastReviewIdx = idx;
      }
      return;
    }
    if (/\bplan\.py\b/.test(cmd)) plan++;
    const isTest = TESTS.test(cmd);
    if (isTest) {
      tests++;
      if (ok === false) testFails++;
    }
    if (GIT_COMMIT.test(cmd)) commits++;
    if (GIT_PUSH.test(cmd)) pushes++;
    if (GH_PR.test(cmd)) prs++;
  };

  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a || typeof a !== "object") continue;

    // Advisor action (from advisorActions(events))
    if (a.advisor?.role) {
      const role = String(a.advisor.role).toLowerCase();
      const sk = ROLE_SKILL[role];
      if (sk) used.add(sk);
      if (role === "review") {
        review++;
        lastReviewIdx = i;
      }
      if (role === "qa" || role === "review") {
        if (a.ok === false) {
          if (reworkState === 2) reworkCycles++;
          reworkState = 1;
        } else if (a.ok === true) {
          reworkState = 0;
        }
      }
      continue;
    }

    const name = a.tool || "";
    const input = a.input || {};
    const c = classify(a);

    // Explicit Skill invocation
    if (/^(Skill|activate_skill|skill)$/i.test(name)) {
      const sk = plainSkill(input.skill || input.name);
      if (sk) used.add(sk);
      if (sk && /review/i.test(bareSkill(sk))) {
        review++;
        lastReviewIdx = i;
      }
    }

    // Subagent / delegate prompts naming a skill (R3)
    if (/^(Agent|Task)$|^(?:collaboration[.:]+)?spawn_agent$|^(?:mcp__t3[-_]code(?:_direct)?__)?delegate_task$/.test(name)) {
      const text = [input.subagent_type, input.description, input.task_name, input.prompt, input.task, input.message]
        .filter((x) => typeof x === "string")
        .join(" ")
        .slice(0, 1200);
      for (const m of text.matchAll(TEAM_SKILL_MENTION)) used.add(m[1].toLowerCase());
      for (const m of text.matchAll(/(?:^|[\s"'(/\\])([\w.-]+)\/SKILL\.md\b/gi)) used.add(plainSkill(m[1]));
    }

    // Codex exec JS-wrapped tool calls (R1)
    if (name === "exec") {
      const code =
        typeof a.cmd === "string"
          ? a.cmd
          : typeof input.cmd === "string"
            ? input.cmd
            : typeof input.code === "string"
              ? input.code
              : typeof input.input === "string"
                ? input.input
                : "";
      const parsed = parseCodexExec(code);
      if (parsed.opaque) opaque = true;
      for (const p of parsed.paths) recordPathEdit(p, i);
      for (const r of parsed.reads) recordSkillRead(r);
      let hadCheck = false;
      for (const cmd of parsed.commands) {
        recordCommand(cmd, a.ok, i);
        if (TESTS.test(cmd) || /\b(eslint|ruff|tsc|npm(?:\.cmd)? run build|dotnet build|cargo build|go build)\b/i.test(cmd)) {
          hadCheck = true;
        }
      }
      if (hadCheck) {
        if (a.ok === false) {
          if (reworkState === 2) reworkCycles++;
          reworkState = 1;
        } else if (a.ok === true) {
          reworkState = 0;
        }
      }
      continue;
    }

    // Direct apply_patch tool (patch headers only, never regex patch bodies)
    if (/^apply_patch$/i.test(name)) {
      const patchText = typeof input.patch === "string" ? input.patch : typeof input.cmd === "string" ? input.cmd : typeof a.cmd === "string" ? a.cmd : "";
      const ps = patchHeaderPaths(patchText);
      if (ps.length) {
        for (const p of ps) recordPathEdit(p, i);
      } else {
        const directPath = input.file_path || input.path || a.file;
        if (directPath) recordPathEdit(directPath, i);
        else opaque = true;
      }
      continue;
    }

    // Standard file edits
    if (/^(Edit|Write|MultiEdit|NotebookEdit|write_file|replace|edit|file_change)$/i.test(name)) {
      const p = input.file_path || input.path || input.notebook_path || a.file || "";
      if (p) recordPathEdit(p, i);
      else {
        edits++;
        lastEditIdx = i;
        if (reworkState === 1) reworkState = 2;
      }
      continue;
    }

    // File reads (SKILL.md detection)
    if (/^(Read|read_file)$/i.test(name)) {
      recordSkillRead(input.file_path || input.path || "");
    }

    // PR tools
    if (/pull_request_create|link_pull_request/i.test(name)) prs++;

    // Shell commands
    const cmds = actionCommands(a);
    for (const cmd of cmds) recordCommand(cmd, a.ok, i);

    // Stage-level tracking from workflow.classify()
    if (c?.stage === "plan") plan++;
    if (c?.stage === "review") {
      review++;
      lastReviewIdx = i;
    }
    if (c?.stage === "verify" || c?.stage === "qa" || c?.stage === "review") {
      if (a.ok === false) {
        if (reworkState === 2) reworkCycles++;
        reworkState = 1;
      } else if (a.ok === true) {
        reworkState = 0;
      }
    }
  }

  const usedArr = [...used];
  const usedBare = new Set(usedArr.map(bareSkill));
  const readOnly = isCodex
    ? []
    : [...readSkills].filter((s) => !usedBare.has(bareSkill(s)) && !editedSkills.has(bareSkill(s)));

  return {
    db,
    frontend,
    edits,
    docs,
    tests,
    testFails,
    commits,
    pushes,
    prs,
    review,
    plan,
    used: usedArr,
    coverage: opaque ? "partial" : "full",
    reworkCycles,
    reviewAfterEdit: lastEditIdx >= 0 && lastReviewIdx > lastEditIdx,
    readOnly,
  };
}

// ---- sessionHints({ facets, workflow, source, installed, sessionKey }) ----
function normalizeInstalled(installed) {
  const names = [];
  for (const item of Array.isArray(installed) ? installed : []) {
    const n = typeof item === "string" ? item : item?.name;
    if (typeof n === "string" && n.trim()) names.push(n.trim());
  }
  return names;
}

// Any installed skill that does the job, for people without the team-* skills:
// by name first (e.g. "code-review"), then by description.
const CATEGORY = {
  db: /\b(?:database|sql|migrations?|schema|postgres(?:ql)?|mysql|sqlite|orm|prisma)\b/i,
  frontend: /\b(?:front-?end|ui|ux|css|react|vue|svelte|designer|web design)\b/i,
  plan: /\b(?:plan|planning|planner|specs?)\b/i,
  verify: /\b(?:tests?|testing|qa|verif(?:y|ier|ication)|regression)\b/i,
  review: /\b(?:review|reviewer|code[- ]review)\b/i,
};
export function skillForCategory(cat, installed = []) {
  const re = CATEGORY[cat];
  if (!re) return null;
  const list = (Array.isArray(installed) ? installed : [])
    .map((x) => (typeof x === "string" ? { name: x, description: "" } : { name: x?.name, description: x?.description || "" }))
    .filter((x) => typeof x.name === "string" && x.name.trim() && !/^team-/i.test(bareSkill(x.name)));
  const words = (n) => bareSkill(n).replace(/[-_.]+/g, " ");
  return (list.find((x) => re.test(words(x.name))) || list.find((x) => re.test(String(x.description).slice(0, 240))))?.name?.trim() || null;
}

function resolveInstalled(desiredList, installedNames) {
  for (const desired of desiredList) {
    const target = desired.toLowerCase();
    const exact = installedNames.find((n) => n.toLowerCase() === target);
    if (exact) return exact;
    const prefixed = installedNames.find((n) => {
      const l = n.toLowerCase();
      return l.endsWith(":" + target);
    });
    if (prefixed) return prefixed;
  }
  return null;
}

function flowReworkCycles(flow) {
  if (!Array.isArray(flow) || flow.length < 3) return 0;
  let state = 0;
  let cycles = 0;
  for (const step of flow) {
    const isCheck = step.stage === "verify" || step.stage === "qa" || step.stage === "review";
    if (isCheck) {
      if (step.ok === false) {
        if (state === 2) cycles++;
        state = 1;
      } else if (step.ok === true) {
        state = 0;
      }
    } else if (step.stage === "implement" && state === 1) {
      state = 2;
    }
  }
  return cycles;
}

const hintId = (rule, skill, sessionKey) =>
  `${rule}:${skill || "none"}${sessionKey ? ":" + sessionKey : ""}`;

export function instructionFor(hint) {
  if (!hint || typeof hint !== "object") return "";
  const rule = hint.rule || "";
  const skill = typeof hint.skill === "string" && hint.skill.trim() ? hint.skill.trim() : "";
  const b = bareSkill(skill);

  if (rule === "missed-skill") {
    if (b === "team-db-administrator") {
      return `Use the ${skill} skill for all database work in this task (SQL, migrations, schema, queries).`;
    }
    if (b === "team-frontend-developer") {
      return `Use the ${skill} skill for UI and frontend changes in this task.`;
    }
    if (b === "team-designer") {
      return `Use the ${skill} skill to design and review the UI and UX for this task.`;
    }
    if (b === "team-planner") {
      return `Use the ${skill} skill to plan and scope this change before making further edits.`;
    }
    if (b === "team-verifier") {
      return `Use the ${skill} skill to run targeted builds, linters, and tests before finishing.`;
    }
    if (b === "team-qa") {
      return `Use the ${skill} skill to design and run targeted regression tests for these changes.`;
    }
    return skill
      ? `Use the ${skill} skill for this part of the task.`
      : "Use the relevant installed skill for this part of the task.";
  }

  if (rule === "rework") {
    if (b === "team-reviewer" || (b && CATEGORY.review.test(b.replace(/[-_.]+/g, " ")))) {
      return `Pause edits and run the ${skill} skill on the current diff for an independent review before continuing.`;
    }
    return `Use the ${skill || "team-qa"} skill to write targeted regression tests that reproduce the failure before making more fixes.`;
  }

  if (rule === "unreviewed") {
    return `Before committing or pushing, run the ${skill || "team-reviewer"} skill on the current diff and address its findings.`;
  }

  if (rule === "read-not-invoked") {
    if (skill) {
      return `Invoke the ${skill} skill through the Skill tool instead of reading its SKILL.md file directly.`;
    }
    const names = (Array.isArray(hint.evidence) ? hint.evidence : [])
      .map((e) => (typeof e?.label === "string" ? e.label.trim() : ""))
      .filter(Boolean)
      .slice(0, 6);
    if (names.length) {
      return `Invoke skills through the Skill tool instead of reading their SKILL.md files directly (e.g., ${names.join(", ")}).`;
    }
    return "Invoke skills through the Skill tool instead of reading their SKILL.md files directly.";
  }

  if (rule === "unused") {
    return skill
      ? `When relevant, use the ${skill} skill rather than handling that work ad hoc.`
      : "When relevant, use installed skills rather than handling that work ad hoc.";
  }

  return skill
    ? `Use the ${skill} skill for this task.`
    : "Apply the suggested skill for this task.";
}

export function sessionHints({ facets: f, workflow = null, source = "", installed = [], sessionKey = "" } = {}) {
  if (!f || typeof f !== "object") return [];
  const installedNames = normalizeInstalled(installed);
  if (!installedNames.length) return [];
  const pick = (desired, cat) => resolveInstalled(desired, installedNames) || skillForCategory(cat, installed);

  const usedBare = new Set((Array.isArray(f.used) ? f.used : []).map(bareSkill));
  const isUsed = (...names) => names.some((n) => usedBare.has(bareSkill(n)));
  const stageById = (id) => workflow?.stages?.find((s) => s.id === id) || null;
  const hasStage = (id) => (stageById(id)?.count || 0) > 0;

  const full = f.coverage === "full";
  const nonDocEdits = Math.max(0, (f.edits || 0) - (f.docs || 0));
  const hints = [];
  const seen = new Set();
  const push = (h) => {
    if (!h || seen.has(h.id)) return;
    seen.add(h.id);
    hints.push({ ...h, instruction: h.instruction || instructionFor(h) });
  };

  // Rule a: missed-skill (absence rules -> full coverage only)
  if (full) {
    const dbSkill = pick(["team-db-administrator"], "db");
    if ((f.db || 0) >= 1 && !isUsed("team-db-administrator", dbSkill || "")) {
      const skill = dbSkill;
      if (skill) {
        push({
          id: hintId("missed-skill", skill, sessionKey),
          rule: "missed-skill",
          level: "warn",
          skill,
          title: `Database work without ${skill}`,
          detail: `Edited database or migration files without invoking ${skill}.`,
          evidence: [{ label: "DB edits", n: f.db }],
        });
      }
    }

    const feSkill = pick(["team-frontend-developer", "team-designer"], "frontend");
    if ((f.frontend || 0) >= 3 && !isUsed("team-frontend-developer", "team-designer", feSkill || "")) {
      const skill = feSkill;
      if (skill) {
        push({
          id: hintId("missed-skill", skill, sessionKey),
          rule: "missed-skill",
          level: "info",
          skill,
          title: `Frontend edits without ${skill}`,
          detail: `Edited multiple UI or style files without invoking ${skill}.`,
          evidence: [{ label: "Frontend edits", n: f.frontend }],
        });
      }
    }

    const planSkill = pick(["team-planner"], "plan");
    if (nonDocEdits >= 8 && (f.plan || 0) === 0 && !hasStage("plan") && !isUsed("team-planner", planSkill || "")) {
      const skill = planSkill;
      if (skill) {
        push({
          id: hintId("missed-skill", skill, sessionKey),
          rule: "missed-skill",
          level: "info",
          skill,
          title: `Large change without ${skill}`,
          detail: `Made ${nonDocEdits} code edits with no recorded planning step.`,
          evidence: [{ label: "Code edits", n: nonDocEdits }],
        });
      }
    }

    const verifySkill = pick(["team-verifier", "team-qa"], "verify");
    if (nonDocEdits >= 3 && (f.tests || 0) === 0 && !isUsed("team-qa", "team-verifier", verifySkill || "")) {
      const skill = verifySkill;
      if (skill) {
        push({
          id: hintId("missed-skill", skill, sessionKey),
          rule: "missed-skill",
          level: "info",
          skill,
          title: `Code edits without test runs`,
          detail: `Made ${nonDocEdits} code edits with no recorded test run; consider ${skill}.`,
          evidence: [
            { label: "Code edits", n: nonDocEdits },
            { label: "Test runs", n: 0 },
          ],
        });
      }
    }
  }

  // Rule b: rework (R9: >=2 failed check -> edit -> failed check cycles, or >=3 back-edges with >=1 test failure)
  const backEdges = (workflow?.edges || [])
    .filter((e) => e.back && (e.from === "verify" || e.from === "qa" || e.from === "review") && e.to === "implement")
    .reduce((sum, e) => sum + (e.n || 0), 0);
  const cycles = Math.max(f.reworkCycles || 0, flowReworkCycles(workflow?.flow));
  if (cycles >= 2 || (backEdges >= 3 && (f.testFails || 0) >= 1)) {
    const qaSkill = pick(["team-qa"], "verify");
    const ev = [];
    if (cycles > 0) ev.push({ label: "Rework cycles", n: cycles });
    if (backEdges > 0) ev.push({ label: "Back-edges", n: backEdges });
    if ((f.testFails || 0) > 0) ev.push({ label: "Test failures", n: f.testFails });
    if (qaSkill) {
      push({
        id: hintId("rework", qaSkill, sessionKey),
        rule: "rework",
        level: "warn",
        skill: qaSkill,
        title: `Repeated rework loops — consider ${qaSkill}`,
        detail: `Multiple check-and-fix cycles occurred; ${qaSkill} can design targeted regression tests.`,
        evidence: ev,
      });
    }
    const reviewSkill = pick(["team-reviewer"], "review");
    if (full && (f.review || 0) === 0 && !hasStage("review") && !isUsed("team-reviewer", reviewSkill || "")) {
      const revSkill = reviewSkill;
      if (revSkill) {
        push({
          id: hintId("rework", revSkill, sessionKey),
          rule: "rework",
          level: "warn",
          skill: revSkill,
          title: `Rework without review — consider ${revSkill}`,
          detail: `Repeated check failures occurred with no independent review.`,
          evidence: ev,
        });
      }
    }
  }

  // Rule c: unreviewed (R3: edits, then commit/push/PR with no review after last edit; full coverage only)
  const delivered = (f.commits || 0) + (f.pushes || 0) + (f.prs || 0);
  if (full && (f.edits || 0) > 0 && delivered > 0) {
    const reviewStage = stageById("review");
    const implStage = stageById("implement");
    const wfReviewedAfterEdit =
      (reviewStage?.count || 0) > 0 && (!implStage?.last || (reviewStage.last || 0) >= implStage.last);
    const reviewedAfterEdit =
      typeof f.reviewAfterEdit === "boolean" ? f.reviewAfterEdit || wfReviewedAfterEdit : (f.review || 0) > 0 || wfReviewedAfterEdit;
    if (!reviewedAfterEdit) {
      const skill = pick(["team-reviewer"], "review");
      if (skill) {
        const ev = [];
        if (f.commits > 0) ev.push({ label: "Commits", n: f.commits });
        if (f.pushes > 0) ev.push({ label: "Pushes", n: f.pushes });
        if (f.prs > 0) ev.push({ label: "PRs", n: f.prs });
        push({
          id: hintId("unreviewed", skill, sessionKey),
          rule: "unreviewed",
          level: "warn",
          skill,
          title: `Changes shipped without ${skill}`,
          detail: `Committed, pushed, or opened a PR after edits with no review after the last edit.`,
          evidence: ev,
        });
      }
    }
  }

  // Rule d: read-not-invoked (Claude Code only, full coverage only; max 2 per-skill then 1 combined)
  const isClaude = /^claude/i.test(source);
  if (full && isClaude && Array.isArray(f.readOnly) && f.readOnly.length) {
    const resolved = [];
    const seenRead = new Set();
    for (const raw of f.readOnly) {
      const skill = resolveInstalled([raw], installedNames);
      if (skill && !seenRead.has(skill.toLowerCase())) {
        seenRead.add(skill.toLowerCase());
        resolved.push(skill);
      }
    }
    const individual = resolved.slice(0, 2);
    const overflow = resolved.slice(2);
    for (const skill of individual) {
      push({
        id: hintId("read-not-invoked", skill, sessionKey),
        rule: "read-not-invoked",
        level: "info",
        skill,
        title: `${skill} read but not invoked`,
        detail: `SKILL.md was read directly instead of invoking ${skill} through the Skill tool.`,
        evidence: [{ label: "SKILL.md reads", n: 1 }],
      });
    }
    if (overflow.length) {
      push({
        id: hintId("read-not-invoked", "more", sessionKey),
        rule: "read-not-invoked",
        level: "info",
        skill: null,
        title: `${overflow.length} more skill${overflow.length === 1 ? "" : "s"} read but not invoked`,
        detail: `Additional SKILL.md files were read directly instead of invoking skills through the Skill tool.`,
        evidence: overflow.slice(0, 6).map((name) => ({ label: name, n: 1 })),
      });
    }
  }

  return hints;
}

// ---- aggregateHints(perSession, installed, { days, advisorUsed, scanComplete }) ----
function aggregateDetail(rule, skill, fallback) {
  const b = bareSkill(skill || "");
  if (rule === "missed-skill") {
    if (b === "team-db-administrator") return `Edited database or migration files without invoking ${skill}.`;
    if (b === "team-frontend-developer" || b === "team-designer")
      return `Edited multiple UI or style files without invoking ${skill}.`;
    if (b === "team-planner") return `Made large code changes with no recorded planning step.`;
    if (b === "team-verifier" || b === "team-qa")
      return `Made code edits with no recorded test run; consider ${skill}.`;
  }
  if (rule === "rework") {
    if (b === "team-reviewer") return `Repeated check failures occurred with no independent review.`;
    return `Multiple check-and-fix cycles occurred; ${skill} can design targeted regression tests.`;
  }
  if (rule === "unreviewed") {
    return `Committed, pushed, or opened a PR after edits with no review after the last edit.`;
  }
  return fallback;
}

export function aggregateHints(
  perSession,
  installed = [],
  { days = 90, advisorUsed = new Set(), scanComplete = true } = {},
) {
  const installedList = Array.isArray(installed) ? installed : [];
  const installedNames = normalizeInstalled(installedList);
  const groups = new Map();
  const usedAcross = new Set();

  // Combined read-not-invoked accumulator across sessions
  const rniSkillCounts = new Map(); // installedName -> session count
  const rniSessions = [];
  const rniSessionKeys = new Set();

  for (const s of advisorUsed) usedAcross.add(bareSkill(s));

  for (const sess of Array.isArray(perSession) ? perSession : []) {
    for (const u of sess.facets?.used || []) usedAcross.add(bareSkill(u));
    // Rule e: count reads as use too
    for (const r of sess.facets?.readOnly || []) usedAcross.add(bareSkill(r));
    const meta = { key: sess.key, title: sess.title || null, source: sess.source || "" };

    // Collect read-not-invoked from facets (Claude Code + full coverage) so capped per-session hints don't lose counts
    if (/^claude/i.test(sess.source || "") && sess.facets?.coverage === "full" && Array.isArray(sess.facets.readOnly)) {
      const seenInSess = new Set();
      for (const raw of sess.facets.readOnly) {
        const skill = resolveInstalled([raw], installedNames);
        if (!skill || seenInSess.has(skill.toLowerCase())) continue;
        seenInSess.add(skill.toLowerCase());
        rniSkillCounts.set(skill, (rniSkillCounts.get(skill) || 0) + 1);
      }
      if (seenInSess.size && !rniSessionKeys.has(sess.key)) {
        rniSessionKeys.add(sess.key);
        rniSessions.push(meta);
      }
    }

    for (const h of sess.hints || []) {
      if (h.rule === "read-not-invoked") continue; // emitted as one combined aggregate hint below
      const id = `${h.rule}:${h.skill || "none"}`;
      let g = groups.get(id);
      if (!g) {
        g = {
          id,
          rule: h.rule,
          level: h.level,
          skill: h.skill,
          title: h.title,
          detail: aggregateDetail(h.rule, h.skill, h.detail),
          evMap: new Map(),
          sessions: [],
          sessionKeys: new Set(),
        };
        groups.set(id, g);
      }
      if (!g.sessionKeys.has(sess.key)) {
        g.sessionKeys.add(sess.key);
        g.sessions.push(meta);
      }
      for (const e of h.evidence || []) {
        g.evMap.set(e.label, (g.evMap.get(e.label) || 0) + (e.n || 0));
      }
    }
  }

  const items = [...groups.values()].map((g) => {
    const item = {
      id: g.id,
      rule: g.rule,
      level: g.level,
      skill: g.skill,
      title: g.title,
      detail: g.detail,
      evidence: [
        { label: "Sessions", n: g.sessions.length },
        ...[...g.evMap.entries()].map(([label, n]) => ({ label, n })),
      ],
      sessionCount: g.sessions.length,
      sessions: g.sessions.slice(0, 10),
    };
    item.instruction = instructionFor(item);
    return item;
  });

  if (rniSessions.length) {
    const topSkills = [...rniSkillCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([label, n]) => ({ label, n }));
    const rniItem = {
      id: "read-not-invoked:all",
      rule: "read-not-invoked",
      level: "info",
      skill: null,
      title: `Skills read directly without invoking`,
      detail: `SKILL.md files were read directly instead of invoking skills through the Skill tool.`,
      evidence: topSkills,
      sessionCount: rniSessions.length,
      sessions: rniSessions.slice(0, 10),
    };
    rniItem.instruction = instructionFor(rniItem);
    items.push(rniItem);
  }

  items.sort((a, b) => (a.level === "warn" ? 0 : 1) - (b.level === "warn" ? 0 : 1) || (b.sessionCount || 0) - (a.sessionCount || 0));

  // Rule e: unused installed skills (R10); only emit once scan is complete
  if (scanComplete) {
    const seenSkill = new Set();
    for (const s of installedList) {
      const name = typeof s === "string" ? s : s?.name;
      if (!name || seenSkill.has(name.toLowerCase())) continue;
      seenSkill.add(name.toLowerCase());
      if (usedAcross.has(bareSkill(name))) continue;
      const unusedItem = {
        id: `unused:${name}`,
        rule: "unused",
        level: "info",
        skill: name,
        title: `${name} unused`,
        detail: `No recorded use in Claude Code / Codex logs (${days} days).`,
        evidence: [{ label: "Uses", n: 0 }],
      };
      unusedItem.instruction = instructionFor(unusedItem);
      items.push(unusedItem);
    }
  }

  return items;
}

// ---- commandVerb(cmd) (R4) ----
const SUBCOMMANDS = {
  git: new Set([
    "add", "commit", "push", "pull", "fetch", "status", "diff", "log", "show",
    "branch", "checkout", "switch", "merge", "rebase", "stash", "reset", "restore",
    "cherry-pick", "tag", "worktree", "clone", "init", "rev-parse", "ls-files",
    "blame", "bisect", "clean", "rm", "mv", "remote", "submodule", "describe",
  ]),
  npm: new Set([
    "test", "run", "install", "ci", "build", "start", "lint", "check", "audit",
    "update", "outdated", "pack", "publish", "version", "exec", "init", "ls",
    "list", "prune", "rebuild", "uninstall", "add", "remove",
  ]),
  pnpm: new Set([
    "test", "run", "install", "build", "start", "dev", "lint", "check", "format",
    "typecheck", "audit", "update", "pack", "publish", "exec", "dlx", "add", "remove",
  ]),
  yarn: new Set([
    "test", "run", "install", "build", "start", "dev", "lint", "check", "format",
    "typecheck", "audit", "pack", "publish", "dlx", "add", "remove",
  ]),
  npx: new Set([
    "tsc", "eslint", "prettier", "vitest", "jest", "playwright", "prisma",
    "drizzle-kit", "esbuild", "vite", "next", "tsx", "biome", "stylelint", "storybook",
  ]),
  uv: new Set(["run", "sync", "pip", "add", "remove", "lock", "venv", "build", "publish", "tool", "python", "init", "tree"]),
  pip: new Set(["install", "uninstall", "freeze", "list", "show", "check", "download", "wheel"]),
  cargo: new Set(["build", "test", "run", "check", "clippy", "fmt", "clean", "doc", "add", "remove", "update", "bench", "publish", "init", "new", "tree", "audit"]),
  go: new Set(["build", "test", "run", "vet", "fmt", "mod", "get", "install", "generate", "clean", "doc", "work", "list", "env"]),
  dotnet: new Set(["build", "test", "run", "restore", "publish", "clean", "format", "pack", "add", "remove", "new", "ef", "watch", "tool"]),
  docker: new Set(["build", "run", "compose", "ps", "logs", "exec", "stop", "start", "rm", "rmi", "images", "pull", "push", "tag", "network", "volume", "inspect", "prune"]),
  gh: new Set(["pr", "issue", "run", "workflow", "repo", "release", "auth", "status", "search", "api", "gist"]),
  make: new Set(["all", "build", "test", "check", "clean", "install", "lint", "fmt", "format", "dev", "run", "docs", "dist", "release", "verify"]),
};

const SAFE_RUN_SCRIPTS = new Set([
  "test", "build", "lint", "dev", "start", "check", "format", "typecheck",
  "preview", "clean", "migrate", "seed", "e2e", "coverage", "bench", "docs", "verify",
]);

const PYTHON_MODULES = new Set(["pytest", "unittest", "pip", "venv", "ruff", "mypy", "black", "flake8", "build"]);

function unwrapShell(s) {
  let cur = s.trim();
  for (let depth = 0; depth < 2; depth++) {
    let m = /^(?:(?:[A-Za-z]:)?[^\s"']*[\\/])?(?:bash|sh|zsh)(?:\.exe)?\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*c\s+(['"])([\s\S]*)\1\s*$/i.exec(cur);
    if (m) {
      cur = m[2].trim();
      continue;
    }
    m = /^(?:(?:[A-Za-z]:)?[^\s"']*[\\/])?(?:bash|sh|zsh)(?:\.exe)?\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*c\s+([^\s"'][\s\S]*)$/i.exec(cur);
    if (m) {
      cur = m[1].trim();
      continue;
    }
    m = /^(?:(?:[A-Za-z]:)?[^\s"']*[\\/])?(?:powershell|pwsh)(?:\.exe)?\s+(?:-[a-zA-Z]+(?:\s+(?!-)[^\s"']+)?\s+)*-(?:Command|c)\s+(['"])([\s\S]*)\1\s*$/i.exec(cur);
    if (m) {
      cur = m[2].trim();
      continue;
    }
    m = /^(?:(?:[A-Za-z]:)?[^\s"']*[\\/])?(?:powershell|pwsh)(?:\.exe)?\s+(?:-[a-zA-Z]+\s+)*-(?:Command|c)\s+([^\s"'][\s\S]*)$/i.exec(cur);
    if (m) {
      cur = m[1].trim();
      continue;
    }
    m = /^cmd(?:\.exe)?\s+\/c\s+(['"]?)([\s\S]*?)\1\s*$/i.exec(cur);
    if (m) {
      cur = m[2].trim();
      continue;
    }
    break;
  }
  return cur;
}

function stripHeredocs(s) {
  return s.replace(/<<-?\s*['"]?([A-Za-z_]\w*)['"]?[^\r\n]*\r?\n[\s\S]*?(?:\r?\n\1(?=\s*(?:\r?\n|$))|$)/g, "");
}

function splitCommands(s) {
  // Split on top-level &&, ||, ;, and newlines while ignoring quotes; skip cd/pushd/export/set/$env:
  const segments = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === "\\" && quote === '"' && i + 1 < s.length) {
        cur += s[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "\r") {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      continue;
    }
    if ((ch === "&" && s[i + 1] === "&") || (ch === "|" && s[i + 1] === "|")) {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      i++;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());

  return segments.filter((seg) => !/^(?:cd|chdir|pushd|Set-Location|sl|export|set|\$env:\w+\s*=)\b/i.test(seg));
}

function tokenizeArgs(seg) {
  const out = [];
  let i = 0;
  const n = seg.length;
  while (i < n) {
    while (i < n && seg[i] <= " ") i++;
    if (i >= n) break;
    let tok = "";
    while (i < n && seg[i] > " ") {
      const ch = seg[i];
      if (ch === '"' || ch === "'") {
        const q = ch;
        i++;
        while (i < n && seg[i] !== q) {
          if (ch === '"' && seg[i] === "\\" && i + 1 < n) i++;
          tok += seg[i++];
        }
        if (i < n) i++;
      } else {
        tok += seg[i++];
      }
    }
    if (tok) out.push(tok);
  }
  return out;
}

function segmentVerb(seg) {
  if (!seg) return null;
  const toks = tokenizeArgs(seg);
  // Strip leading env var assignments like TOKEN=abc FOO="bar"
  // and wrappers that only change how the real program runs (sudo, env).
  let idx = 0;
  for (;;) {
    while (idx < toks.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[idx])) idx++;
    const w = toks[idx]?.toLowerCase();
    if (w !== "sudo" && w !== "env") break;
    idx++;
    while (idx < toks.length && toks[idx].startsWith("-")) idx++;
  }
  if (idx >= toks.length) return null;

  let prog = toks[idx].replace(/^.*[\\/]/, "").replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase();
  if (/^python3(?:\.\d+)?$|^py$/.test(prog)) prog = "python";
  else if (prog === "pip3") prog = "pip";

  const rest = toks.slice(idx + 1);

  if (prog === "pytest") return "pytest";

  if (prog === "node") {
    if (rest.includes("--test")) return "node --test";
    if (rest.includes("--check") || rest.includes("-c")) return "node --check";
    return null;
  }

  if (prog === "python") {
    const mIdx = rest.indexOf("-m");
    if (mIdx >= 0 && rest[mIdx + 1]) {
      const mod = rest[mIdx + 1].toLowerCase();
      if (mod === "pytest") return "pytest";
      if (PYTHON_MODULES.has(mod)) return `python ${mod}`;
    }
    return null;
  }

  if (prog === "make") {
    const target = rest.find((t) => !t.startsWith("-") && !t.includes("="))?.toLowerCase();
    if (!target) return "make";
    return SUBCOMMANDS.make.has(target) ? `make ${target}` : "make";
  }

  const allowed = SUBCOMMANDS[prog];
  if (!allowed) return null;

  // Skip leading global flags (e.g. git -C dir commit, npm --prefix mission test)
  let sIdx = 0;
  while (sIdx < rest.length && rest[sIdx].startsWith("-")) {
    const flag = rest[sIdx];
    sIdx++;
    // Flags that take a separate value argument
    if (
      (prog === "git" && (flag === "-C" || flag === "-c" || flag === "--git-dir" || flag === "--work-tree")) ||
      ((prog === "npm" || prog === "pnpm" || prog === "yarn") && (flag === "--prefix" || flag === "-C" || flag === "--cwd")) ||
      (prog === "docker" && (flag === "-H" || flag === "--context"))
    ) {
      sIdx++;
    }
  }
  const sub = rest[sIdx]?.toLowerCase();
  if (!sub || !allowed.has(sub)) return null;

  if ((prog === "npm" || prog === "pnpm" || prog === "yarn") && sub === "run") {
    const script = rest[sIdx + 1]?.toLowerCase();
    if (script && SAFE_RUN_SCRIPTS.has(script)) return `${prog} ${script}`;
    return `${prog} run`;
  }

  return `${prog} ${sub}`;
}

export function commandVerbs(cmd) {
  if (typeof cmd !== "string" || !cmd.trim()) return [];
  const unwrapped = stripHeredocs(unwrapShell(cmd));
  const segs = splitCommands(unwrapped);
  const out = [];
  for (const seg of segs) {
    const v = segmentVerb(seg);
    if (v) out.push(v);
  }
  return out;
}

export function commandVerb(cmd) {
  return commandVerbs(cmd)[0] ?? null;
}

// ---- workflow steps beyond shell commands ----
// A step is "prog sub" for a shell command, or "skill <name>", "agent <type>",
// "mcp <server>/<tool>". Only names are kept, never arguments.
const STEP_NAME = /^[\w.:-]{1,64}$/;
// Host bookkeeping tools (plans, turn wrap-up, artifact publishing) are not workflow steps.
const SKIP_MCP = /^(?:t3[-_]code|claude[-_]artifacts|ccd[-_].*)$/i;

export function actionSteps(a) {
  if (!a || typeof a !== "object") return [];
  const tool = typeof a.tool === "string" ? a.tool : "";
  const input = a.input && typeof a.input === "object" ? a.input : {};
  if (tool === "Skill") {
    const name = bareSkill(input.skill);
    return name && STEP_NAME.test(name) ? ["skill " + name] : [];
  }
  if (tool === "Agent" || tool === "Task") {
    const type = typeof input.subagent_type === "string" ? input.subagent_type.trim() : "";
    return type && STEP_NAME.test(type) ? ["agent " + type] : [];
  }
  if (tool.startsWith("mcp__")) {
    const [, rawServer = "", ...rest] = tool.split("__");
    let server = rawServer.replace(/^claude_ai_/i, "").replace(/_/g, "-").toLowerCase();
    // Some connectors are registered under an id; show them by their tool name only.
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(server)) server = "connector";
    const name = rest.join("__");
    if (!server || !name || SKIP_MCP.test(server) || !STEP_NAME.test(server) || !STEP_NAME.test(name)) return [];
    return [`mcp ${server}/${name}`];
  }
  const out = [];
  for (const cmd of actionCommands(a)) out.push(...commandVerbs(cmd));
  return out;
}

const stepKind = (step) => {
  const sp = step.indexOf(" ");
  const head = sp < 0 ? step : step.slice(0, sp);
  return head === "skill" || head === "agent" || head === "mcp" ? head : "command";
};
const stepArg = (step) => step.slice(step.indexOf(" ") + 1);

// Group key used to tell one tool from another: git, dotnet, node, skill:<name>, mcp:<server> ...
const FAMILY = { npm: "node", npx: "node", pnpm: "node", yarn: "node", node: "node", pip: "python", uv: "python", python: "python", pytest: "python" };
export function stepProgram(step) {
  const kind = stepKind(step);
  if (kind === "command") {
    const prog = step.split(" ")[0];
    return FAMILY[prog] || prog;
  }
  if (kind === "mcp") return "mcp:" + stepArg(step).split("/")[0];
  return kind + ":" + stepArg(step);
}

// Words used for names: drop the kind prefix, split MCP tool names.
function stepWords(step) {
  const kind = stepKind(step);
  if (kind === "command") return step;
  const arg = stepArg(step);
  if (kind === "mcp") return arg.split("/").pop().replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
  return arg;
}

function plainStep(step) {
  const kind = stepKind(step);
  const arg = stepArg(step);
  if (kind === "skill") return `${arg} skill`;
  if (kind === "agent") return `${arg} subagent`;
  if (kind === "mcp") {
    const [server, tool] = arg.split("/");
    return `${tool} (${server})`;
  }
  return step;
}

function stepInstruction(step) {
  const kind = stepKind(step);
  const arg = stepArg(step);
  if (kind === "skill") return `Use the \`${arg}\` skill`;
  if (kind === "agent") return `Delegate to a \`${arg}\` subagent`;
  if (kind === "mcp") {
    const [server, tool] = arg.split("/");
    return `Call \`${tool}\` from the \`${server}\` connector`;
  }
  return `Run \`${step} <fill in arguments>\``;
}

// ---- refineCandidates(cands, installed) ----
// Removes suggestions that are not worth a skill and explains what was removed:
//  - versionControl: only git steps (agents already do these)
//  - singleTool: one build tool, alone or with git (dotnet build -> dotnet test -> git commit)
//  - merged: near-duplicates of a stronger suggestion (same steps, other order or length)
//  - covered: an installed skill's name/description already describes the steps
const GENERIC_WORDS = new Set(["get", "list", "search", "create", "update", "read", "fetch", "find", "with", "from", "info"]);
const hasWord = (text, w) => {
  const esc = w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`).test(text);
};

function stepCoveredBy(step, skill, text) {
  const kind = stepKind(step);
  const arg = stepArg(step).toLowerCase();
  if (kind === "skill") return skill.name.toLowerCase() === arg || hasWord(text, arg);
  if (kind === "agent") return hasWord(text, arg);
  if (kind === "mcp") {
    const [server, tool = ""] = arg.split("/");
    const words = stepWords(step)
      .toLowerCase()
      .split(" ")
      .filter((w) => w.length >= 4 && !GENERIC_WORDS.has(w));
    return hasWord(text, server) || words.some((w) => hasWord(text, w)) || (tool && hasWord(text, tool));
  }
  const [prog, sub] = step.toLowerCase().split(" ");
  return sub ? hasWord(text, sub) : hasWord(text, prog);
}

export function coveringSkill(steps, installed = []) {
  let best = null;
  const need = Math.max(2, Math.ceil(steps.length * 0.75));
  for (const s of Array.isArray(installed) ? installed : []) {
    if (!s || typeof s.name !== "string") continue;
    const text = (s.name.replace(/[-_:]+/g, " ") + " " + (s.description || "")).toLowerCase();
    const n = steps.filter((st) => stepCoveredBy(st, s, text)).length;
    if (n >= need && (!best || n > best.n)) best = { name: s.name, n };
  }
  return best?.name || null;
}

const BROWSER_MCP = /^mcp:(?:claude-browser|claude-in-chrome|playwright|computer-use|chrome.*|browser.*)$/;

const overlap = (a, b) => {
  const A = new Set(a),
    B = new Set(b);
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n / Math.min(A.size, B.size);
};

export function refineCandidates(cands, installed = [], { limit = 12 } = {}) {
  const hidden = { versionControl: 0, singleTool: 0, merged: 0 };
  const covered = [];
  const kept = [];
  const list = (Array.isArray(cands) ? cands : []).slice().sort((a, b) => b.sessions - a.sessions || b.occurrences - a.occurrences);
  const installedNames = new Set((installed || []).map((s) => (s?.name || "").toLowerCase()));
  for (const c of list) {
    const others = [...new Set(c.steps.map(stepProgram))].filter((p) => p !== "git");
    if (!others.length) {
      hidden.versionControl++;
      continue;
    }
    // Skill, subagent and connector steps make a workflow worth naming even with one tool;
    // browser automation clicks do not.
    if (others.length === 1 && (!others[0].includes(":") || BROWSER_MCP.test(others[0]))) {
      hidden.singleTool++;
      continue;
    }
    const twin = kept.find((k) => overlap(k.steps, c.steps) >= 0.65);
    if (twin) {
      hidden.merged++;
      twin.variants = (twin.variants || 0) + 1;
      continue;
    }
    kept.push({ ...c });
  }
  const out = [];
  for (const c of kept) {
    // An exact-name install is reported as installed, not as covered.
    const by = installedNames.has((c.draft?.name || c.name || "").toLowerCase()) ? null : coveringSkill(c.steps, installed);
    if (by) covered.push({ ...c, coveredBy: by });
    else out.push(c);
  }
  return { candidates: out.slice(0, limit), covered, hidden };
}

// ---- candidates(perSession) (R4) ----
const READONLY_GIT_VERBS = new Set([
  "git status",
  "git log",
  "git diff",
  "git show",
  "git fetch",
  "git branch",
]);

function suggestName(steps) {
  const parts = [];
  let prevProg = "";
  for (const raw of steps) {
    const step = stepWords(raw);
    const [prog, ...rest] = step.split(" ");
    const cleanRest = rest.map((r) => r.replace(/^-+/, "")).filter(Boolean);
    if (prog === prevProg && cleanRest.length) {
      parts.push(...cleanRest);
    } else {
      parts.push(prog, ...cleanRest);
      prevProg = prog;
    }
  }
  return parts
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

export function skillDraft(candidate) {
  const steps = Array.isArray(candidate?.steps)
    ? candidate.steps.map((s) => (typeof s === "string" ? s.trim() : "")).filter(Boolean)
    : [];
  const rawName =
    typeof candidate?.name === "string" && candidate.name.trim()
      ? candidate.name.trim()
      : suggestName(steps);
  const name = rawName
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "") || "custom-workflow";

  const stepList = steps.map(plainStep).join(", ");
  const description = (
    stepList
      ? `Run the ${stepList} workflow. Use only when the user asks to run ${stepList}.`
      : "Run this repeated workflow. Use only when the user asks to run it."
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);

  const numbered = steps.length
    ? steps.map((s, i) => `${i + 1}. ${stepInstruction(s)}`).join("\n")
    : "1. Run `<fill in command> <fill in arguments>`";

  const purpose = stepList
    ? `Run the repeated \`${steps.map(plainStep).join(" -> ")}\` workflow consistently.`
    : "Run this repeated workflow consistently.";

  const body = [
    purpose,
    "",
    "## When to use",
    "Use this skill only when the user explicitly asks to run this workflow.",
    "",
    "## Steps",
    numbered,
    "",
    "## Checks",
    "Fill in the arguments and checks you use before and after running these steps.",
  ].join("\n");

  return { name, description, body };
}

export function candidates(perSession, { limit = 12 } = {}) {
  // Group by canonical verb set so equivalent reorderings merge; track each ordering's frequency
  const bySet = new Map();
  for (const sess of Array.isArray(perSession) ? perSession : []) {
    const raw = Array.isArray(sess.verbs)
      ? sess.verbs.filter((v) => typeof v === "string" && v && !READONLY_GIT_VERBS.has(v))
      : [];
    // Collapse consecutive duplicate verbs within a session
    const seq = [];
    for (const v of raw) {
      if (seq.at(-1) !== v) seq.push(v);
    }
    if (seq.length < 3) continue;
    const meta = { key: sess.key, title: sess.title || null, source: sess.source || "" };

    for (let len = 3; len <= Math.min(5, seq.length); len++) {
      for (let i = 0; i <= seq.length - len; i++) {
        const slice = seq.slice(i, i + len);
        const distinct = [...new Set(slice)];
        if (distinct.length < 3) continue;
        const setKey = distinct.sort().join("\0");
        const orderKey = slice.join("\0");
        let rec = bySet.get(setKey);
        if (!rec) {
          rec = {
            distinctCount: distinct.length,
            sessionKeys: new Set(),
            examples: [],
            occurrences: 0,
            orderings: new Map(),
          };
          bySet.set(setKey, rec);
        }
        rec.occurrences++;
        if (!rec.sessionKeys.has(sess.key)) {
          rec.sessionKeys.add(sess.key);
          if (rec.examples.length < 5) rec.examples.push(meta);
        }
        let ord = rec.orderings.get(orderKey);
        if (!ord) {
          ord = { steps: slice, sessionKeys: new Set(), occurrences: 0 };
          rec.orderings.set(orderKey, ord);
        }
        ord.occurrences++;
        ord.sessionKeys.add(sess.key);
      }
    }
  }

  // Keep verb sets appearing in >= 3 distinct sessions, picking the most frequent ordering
  const qualified = [];
  for (const rec of bySet.values()) {
    if (rec.sessionKeys.size < 3) continue;
    let best = null;
    for (const ord of rec.orderings.values()) {
      if (
        !best ||
        ord.sessionKeys.size > best.sessionKeys.size ||
        (ord.sessionKeys.size === best.sessionKeys.size && ord.occurrences > best.occurrences) ||
        (ord.sessionKeys.size === best.sessionKeys.size &&
          ord.occurrences === best.occurrences &&
          ord.steps.length < best.steps.length)
      ) {
        best = ord;
      }
    }
    qualified.push({
      steps: best.steps,
      verbSet: new Set(best.steps),
      sessionKeys: rec.sessionKeys,
      occurrences: rec.occurrences,
      examples: rec.examples,
    });
  }

  // Drop sub-sets strictly subsumed by a larger verb set with at least as many sessions
  const kept = qualified.filter((cand) => {
    return !qualified.some(
      (other) =>
        other.verbSet.size > cand.verbSet.size &&
        other.sessionKeys.size >= cand.sessionKeys.size &&
        [...cand.verbSet].every((v) => other.verbSet.has(v)),
    );
  });

  return kept
    .sort(
      (a, b) =>
        b.sessionKeys.size - a.sessionKeys.size ||
        b.occurrences - a.occurrences ||
        b.steps.length - a.steps.length,
    )
    .slice(0, limit)
    .map((r) => {
      const name = suggestName(r.steps);
      return {
        id: "cand:" + r.steps.join("->").replace(/[^a-z0-9>-]+/gi, "-"),
        steps: r.steps,
        sessions: r.sessionKeys.size,
        occurrences: r.occurrences,
        examples: r.examples,
        name,
        draft: skillDraft({ name, steps: r.steps }),
      };
    });
}
