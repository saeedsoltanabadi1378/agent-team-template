// Server side of the team Insights view: reads the metadata-only dispatch log and
// the git history of the template's skills, then hands both to teamInsights().
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dispatchLogPath, scoreRows } from "./team.mjs";
import { skillForRole } from "./skills.mjs";
import { teamInsights } from "./insights.mjs";
import { teamUsage } from "./usage-data.mjs";
import { money } from "./usage.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

// skill name -> commit times (ms) that touched skills/<name>/, oldest first.
export function parseSkillLog(text) {
  const changes = {};
  let t = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\d{9,11}$/.test(line)) t = Number(line) * 1000;
    else {
      const m = /^skills\/([^/]+)\//.exec(line);
      if (m && t && NAME.test(m[1])) (changes[m[1]] ||= new Set()).add(t);
    }
  }
  return Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, [...v].sort((a, b) => a - b)]));
}

let gitCache = { at: 0, changes: {} };
function skillChanges(run = spawnSync) {
  if (Date.now() - gitCache.at < 60000) return gitCache.changes;
  let changes = {};
  try {
    const r = run("git", ["-C", REPO, "log", "--format=%ct", "--name-only", "--", "skills"], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    if (r.status === 0) changes = parseSkillLog(r.stdout || "");
  } catch {}
  gitCache = { at: Date.now(), changes };
  return changes;
}

let logCache = { key: "", rows: [] };
export function insights(home = homedir(), now = Date.now()) {
  const path = dispatchLogPath(home);
  let rows = [],
    status = null;
  if (!path) status = "Dispatch logging is turned off (TEAM_DISPATCH_LOG=off).";
  else if (!fs.existsSync(path)) status = "No advisor dispatches recorded yet.";
  else {
    const { mtimeMs, size } = fs.statSync(path);
    const key = path + ":" + mtimeMs + ":" + size;
    if (logCache.key !== key)
      logCache = { key, rows: scoreRows(fs.readFileSync(path, "utf8"), 20000, { links: true }) };
    rows = logCache.rows;
  }
  const result = teamInsights(rows, { changes: skillChanges(), skillForRole, now });
  let usage = null;
  try {
    usage = teamUsage(home, { now });
  } catch {}
  if (usage && !usage.scanning && usage.total.cost > 0) {
    const top = usage.groups[0];
    if (top && top.cost / usage.total.cost >= 0.5)
      result.findings.push({
        id: "cost-model",
        category: "cost",
        severity: "info",
        title: `${top.key} accounts for ${Math.round((top.cost / usage.total.cost) * 100)}% of API-equivalent cost (${money(top.cost)} of ${money(usage.total.cost)})`,
        detail:
          "Most spend runs through one model. Check which roles could use a cheaper model without losing quality.",
      });
    if (usage.total.cacheShare != null && usage.total.cacheShare < 0.6)
      result.findings.push({
        id: "cost-cache",
        category: "cost",
        severity: "warn",
        title: `Only ${Math.round(usage.total.cacheShare * 100)}% of prompt tokens came from cache`,
        detail:
          "Cache reads are a small fraction of the price of fresh input. Frequent restarts and model switches break the cache.",
      });
  }
  return { ...result, usage, status };
}
