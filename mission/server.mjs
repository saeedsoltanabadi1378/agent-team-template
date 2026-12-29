import { createServer } from "node:http";
import { platformEnabled, startPlatform } from "./events/platform.mjs";
import { snapshot, providers } from "./sources.mjs";
import { team, saveModels, resetModels, advisorPath, modelsHash, recordExternalModels } from "./team.mjs";
import { listChanges, undoChange, keepChange, backfill, markAnnounced } from "./changes.mjs";
import { activeRow, readOnly, readRows } from "./ledger.mjs";
import { needsSessions, refreshSessions } from "./impact.mjs";
import { advisorHealth, applySuggestion } from "./advisor-health.mjs";
import { clearExhausted } from "./exhausted.mjs";
import { attention } from "./attention.mjs";
import { skills, skillText, skillFile, inventory, userRoots, projectRoots } from "./skills.mjs";
import { insights } from "./insights-data.mjs";
import { skillHints, installedSkills, modelRightsize } from "./hints-data.mjs";
import { aiStatus, aiBusy, checkJsonPost, summarize, runAiHints, skillIdeasSummary, runAiSkillIdeas, validateNeed, runAiSkillDraft, isAiProvider, withAiModel } from "./ai-hints.mjs";
import { startTrace, finishTrace, getTrace, activeTrace, step as traceStep } from "./ai-trace.mjs";
import { createSkill, validateSkill } from "./skill-create.mjs";
import { buildFixes, applyFix, undoFix, appliedAt } from "./model-fixes.mjs";
import { report, previousReport, forecast, correctionTheme, isWindow } from "./report-data.mjs";
import { loadSettings, saveSettings, publicSettings, aiPick } from "./settings.mjs";
import { send as sendNotification, startNotifier } from "./notify.mjs";
import { applyRule, undoRule, ruleTargets, adviceId, learnedState } from "./rules.mjs";
import { cleanRule } from "./corrections.mjs";
import { analyzeSessions, publicAnalysis, applyItem, undoItem, reviewSkill, publicSkillReview, applySkillReview, undoSkillReview } from "./analysis.mjs";
import { providersState, detectOpencode, saveOpencode, removeOpencodeKey, opencodeModels } from "./providers.mjs";
import { routeState, previewRoute, applyRoute, restoreRoute, restoreIfDue } from "./routes.mjs";
import { forecastAttention } from "./limits.mjs";
import { setupState, cliStatus, startLogin, runInstall, runUninstall, installState, previewRoutes, writeRoutes, checkCoordinator, savePaidKey, initProject, setupNeeded } from "./setup.mjs";
import { addProject, removeProject, dismissFindings, markDismissed, getProject, listProjects, projectDetail, projectKnowledge } from "./projects.mjs";
import { shared, previewAction, applyAction, undoAction } from "./knowledge-write.mjs";
import { inventory as knowledgeInventory } from "./knowledge.mjs";
import { runAiKnowledge } from "./knowledge-ai.mjs";
import { homedir } from "node:os";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_DRAIN_BYTES = 32 * 1024 * 1024;

function readJsonBody(req, limit = 65536, maxDrain = MAX_DRAIN_BYTES) {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (settled) {
        if (size > maxDrain) req.destroy();
        return;
      }
      if (size > limit) {
        settled = true;
        chunks.length = 0;
        const err = new Error("Request body too large");
        err.code = "too-large";
        reject(err);
        if (size > maxDrain) req.destroy();
        else req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        const err = new Error("Invalid JSON body");
        err.code = "invalid";
        reject(err);
      }
    });
    req.on("error", () => {
      if (settled) return;
      settled = true;
      reject(new Error("Could not read request body"));
    });
  });
}

function sessionInstalledSkills(cwd, home) {
  const roots = [...userRoots(home), ...(cwd ? projectRoots([cwd]) : [])];
  const byName = new Map();
  for (const s of inventory(roots)) {
    const k = s.name.toLowerCase();
    if (!byName.has(k)) {
      byName.set(k, { id: s.id, name: s.name, description: s.description || "" });
    } else if (!byName.get(k).description && s.description) {
      byName.get(k).description = s.description;
    }
  }
  return [...byName.values()];
}

// ---- Report, settings, learned rules and limit routing ----
const REPORT_POSTS = new Set(["/settings", "/settings/test-notify", "/rules/apply", "/rules/undo", "/routes/apply", "/routes/restore"]);
const json = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
};
const statusOf = (e) => ({ invalid: 400, missing: 404, exists: 409, conflict: 409, unavailable: 503 })[e?.code] || 500;

async function forecastView(home) {
  const { forecasts } = await forecast(home).catch(() => ({ forecasts: [] }));
  const route = routeState(home);
  // For each provider expected to hit its limit: which advisor roles would move.
  const plans = {};
  for (const f of forecasts)
    if (f.hitsBeforeReset && !plans[f.provider]) {
      try {
        const p = previewRoute(home, f.provider);
        plans[f.provider] = p.error ? { error: p.error, changed: [] } : { changed: p.changed };
      } catch {
        plans[f.provider] = { error: "advisor routes unavailable", changed: [] };
      }
    }
  return { forecasts, route, plans };
}

async function reportRoutes(req, res, path, home, getForecastItems) {
  const q = new URLSearchParams(req.url.split("?")[1] || "");
  try {
    if (req.method === "GET" && path === "/report") {
      const settings = loadSettings(home);
      const [r, fv] = await Promise.all([report(home, isWindow(q.get("days")), { readMessages: settings.readMessages }), forecastView(home)]);
      return json(res, 200, { ...r, ...fv, settings: publicSettings(settings) });
    }
    if (req.method === "GET" && path === "/report/previous") return json(res, 200, await previousReport(home, Number(q.get("days") ?? 30)));
    if (req.method === "GET" && path === "/forecast") return json(res, 200, await forecastView(home));
    // features: pages that need the optional team workflow (advisor.py) are shown only when it is installed.
    // platform: the new shell (Home, project switcher, command palette) while MISSION_PLATFORM=1.
    if (req.method === "GET" && path === "/settings") {
      const s = loadSettings(home);
      return json(res, 200, { ...publicSettings(s), features: { advisors: existsSync(advisorPath(home)), setupNeeded: setupNeeded(home, s), teamUpdate: installState(home).updateAvailable, platform: platformEnabled() } });
    }
    const body = await readJsonBody(req, 16384);
    if (path === "/settings") return json(res, 200, publicSettings(saveSettings(home, body)));
    if (path === "/settings/test-notify") {
      const item = { id: "test:" + Date.now(), severity: "action", title: "Test notification from Mission Control", detail: "Notifications are working." };
      return json(res, 200, { sent: await sendNotification(item, loadSettings(home)) });
    }
    if (path === "/rules/apply") {
      if (!loadSettings(home).readMessages) return json(res, 403, { error: "Turn on 'Learn from my corrections' in Settings first." });
      const theme = await correctionTheme(home, isWindow(body?.days), body?.id);
      if (!theme) return json(res, 404, { error: "That correction is no longer found. Reload the page." });
      return json(res, 200, { applied: applyRule(home, { id: theme.id, target: body?.target, text: body?.text }, ruleTargets(home, theme.cwd)) });
    }
    if (path === "/rules/undo") return json(res, 200, { applied: undoRule(home, typeof body?.id === "string" ? body.id : "") });
    if (path === "/routes/apply") {
      const fv = await forecastView(home);
      const f = fv.forecasts.find((x) => x.provider === body?.provider && x.hitsBeforeReset);
      const until = f ? (f.resetsAt || (f.eta ? f.eta + (f.window === "weekly" ? 7 * 24 : 5) * 36e5 : null)) : null;
      applyRoute(home, { provider: body?.provider, until });
      return json(res, 200, await forecastView(home));
    }
    if (path === "/routes/restore") {
      const r = restoreRoute(home);
      return json(res, 200, { ...r, ...(await forecastView(home)) });
    }
    return json(res, 404, { error: "not found" });
  } catch (e) {
    if (e?.code === "too-large") return json(res, 413, { error: e.message });
    return json(res, statusOf(e), { error: e?.message || "Request failed" });
  }
}

// ---- Changes (history, impact, Keep, Undo) and advisor health ----
const CHANGE_POSTS = new Set(["/changes/undo", "/changes/keep", "/advisors/suggestions/apply", "/advisors/exhausted/clear"]);
const CHANGE_GETS = new Set(["/changes", "/advisors/health"]);
const CONFLICTS = new Set(["conflict", "stale", "auto-route", "undone", "not-undoable", "not-keepable", "exists"]);
const changeStatus = (e) => (CONFLICTS.has(e?.code) ? 409 : e?.code === "too-large" ? 413 : statusOf(e));
const errorBody = (e, fallback) => ({ error: e?.message || fallback, ...(typeof e?.code === "string" ? { code: e.code } : {}), ...(e?.conflicts ? { conflicts: e.conflicts } : {}) });
async function changeRoutes(req, res, path, home) {
  const q = new URLSearchParams(req.url.split("?")[1] || "");
  try {
    // ?scan=0 answers from cached figures, without reading any session log.
    if (req.method === "GET" && path === "/changes") return json(res, 200, listChanges(home, { scan: q.get("scan") !== "0" }));
    if (req.method === "GET" && path === "/advisors/health") return json(res, 200, advisorHealth(home, { days: isWindow(q.get("days")) }));
    if (req.method !== "POST") return json(res, 404, { error: "not found" });
    const body = (await readJsonBody(req, 4096)) || {};
    if (path === "/advisors/exhausted/clear") return json(res, 200, { exhausted: clearExhausted(home, body.provider) });
    const id = typeof body.id === "string" ? body.id : "";
    const base = typeof body.base === "string" ? body.base : undefined;
    if (path === "/changes/undo") return json(res, 200, undoChange(home, { id, base }));
    if (path === "/advisors/suggestions/apply") return json(res, 200, applySuggestion(home, { id, base }));
    return json(res, 200, keepChange(home, { id }));
  } catch (e) {
    const status = changeStatus(e);
    return json(res, status, { ...errorBody(e, "Request failed"), ...(e?.code === "stale" ? { base: modelsHash(home) } : {}) });
  }
}

// ---- AI analysis with Apply, applied instructions, skill reviews and provider keys ----
const ANALYSIS_POSTS = new Set([
  "/analysis/run",
  "/analysis/apply",
  "/analysis/undo",
  "/instructions/apply",
  "/instructions/undo",
  "/skills/review",
  "/skills/review/apply",
  "/skills/review/undo",
  "/providers/opencode",
  "/providers/opencode/remove-key",
]);
const ANALYSIS_GETS = new Set(["/analysis", "/instructions", "/skills/review", "/providers", "/providers/opencode/models", "/ai/trace"]);
const TRACE_KEY = /^(sessions|skill-ideas|skill-draft|skill-review:[\w-]{1,80}|projects)$/;
// Runs one traced AI job: the page can watch it live (GET /ai/trace) and look at it afterwards.
async function traced(home, opts, job) {
  if (aiBusy() || activeTrace()) throw Object.assign(new Error("Another AI request is still running. Try again in a moment."), { code: "busy" });
  const trace = startTrace({ home, ...opts });
  try {
    const out = await job(trace);
    finishTrace(trace, { result: trace.result });
    return out;
  } catch (e) {
    finishTrace(trace, { error: e, result: trace.result });
    throw e;
  }
}
const AI_STATUS = { busy: 409, timeout: 504, "missing-cli": 502, auth: 502, "bad-output": 502, disabled: 403 };
// The project folder of a session, so its rules can go to that project's CLAUDE.md / AGENTS.md.
function sessionCwd(home, session) {
  if (typeof session !== "string" || !session) return null;
  try {
    return snapshot(home, session).catalog.find((c) => c.key === session)?.cwd || null;
  } catch {
    return null;
  }
}
const adviceApplied = (home) => Object.fromEntries(Object.entries(learnedState(home)).filter(([, v]) => v.block === "advice"));
async function analysisRoutes(req, res, path, home) {
  const q = new URLSearchParams(req.url.split("?")[1] || "");
  try {
    if (req.method === "GET") {
      if (path === "/analysis") return json(res, 200, { ...publicAnalysis(home), ai: aiStatus() });
      if (path === "/instructions") return json(res, 200, { targets: ruleTargets(home, sessionCwd(home, q.get("session"))).map(({ file, ...t }) => t), applied: adviceApplied(home) });
      if (path === "/skills/review") return json(res, 200, publicSkillReview(home, q.get("id") || ""));
      if (path === "/ai/trace") {
        const key = q.get("key") || "";
        if (!TRACE_KEY.test(key)) return json(res, 400, { error: "Unknown trace", code: "invalid" });
        return json(res, 200, { trace: getTrace(home, key) });
      }
      if (path === "/providers/opencode/models") return json(res, 200, opencodeModels(home, q.get("provider")));
      return json(res, 200, providersState(home, await detectOpencode(home)));
    }
    const body = (await readJsonBody(req, 16384)) || {};
    const provider = body.provider;
    const needsAi = path === "/analysis/run" || path === "/skills/review";
    if (needsAi) {
      if (!aiStatus().enabled) return json(res, 403, { error: "AI suggestions are disabled (MISSION_AI_HINTS=0).", code: "disabled" });
      if (!isAiProvider(provider)) return json(res, 400, { error: "Pick Claude Code, Codex or OpenCode.", code: "invalid" });
    }
    if (path === "/analysis/run") {
      const days = isWindow(body.days);
      const settings = loadSettings(home);
      const out = await withPick(home, "sessions", body, () => traced(home, { key: "sessions", kind: "sessions", provider, title: `Analyze the last ${days} days` }, async (trace) => {
        traceStep(trace, `Reading the last ${days} days of session logs`, settings.readMessages ? "corrections included (Learn from my corrections is on)" : "no message text");
        const [r, installed, health] = await Promise.all([
          report(home, days, { readMessages: settings.readMessages }),
          Promise.resolve(installedSkills(home)),
          Promise.resolve().then(() => advisorHealth(home, { days })).catch(() => null),
        ]);
        return analyzeSessions(home, { provider, days, report: r, installed, health, trace });
      }));
      return json(res, 200, out);
    }
    if (path === "/analysis/apply") return json(res, 200, await applyItem(home, { id: body.id, targets: body.targets }));
    if (path === "/analysis/undo") return json(res, 200, undoItem(home, { id: body.id }));
    if (path === "/instructions/apply") {
      const line = cleanRule(body.text);
      if (!line) return json(res, 400, { error: "An instruction is one line of 4 to 300 characters.", code: "invalid" });
      const targets = ruleTargets(home, sessionCwd(home, body.session));
      const id = adviceId(String(body.target || ""), line);
      applyRule(home, { id, target: body.target, text: body.text, block: "advice", source: "analysis" }, targets);
      return json(res, 200, { id, applied: adviceApplied(home) });
    }
    if (path === "/instructions/undo") {
      undoRule(home, typeof body.id === "string" ? body.id : "");
      return json(res, 200, { applied: adviceApplied(home) });
    }
    if (path.startsWith("/skills/review")) {
      const skill = skillFile(typeof body.id === "string" ? body.id : "", home);
      if (!skill) return json(res, 404, { error: "That skill is no longer installed.", code: "missing" });
      skill.id = body.id;
      if (path === "/skills/review/apply") return json(res, 200, applySkillReview(home, body.id, skill));
      if (path === "/skills/review/undo") return json(res, 200, undoSkillReview(home, body.id, skill));
      const out = await withPick(home, "skill-review", body, () => traced(home, { key: "skill-review:" + body.id, kind: "skill-review", provider, title: `Review ${skill.name}` }, async (trace) => {
        traceStep(trace, "Counting how the skill was used");
        const usage = (await skills(home)).skills.find((x) => x.id === body.id)?.usage || {};
        return reviewSkill(home, { provider, skill, trace, usage: { invoked: usage.invoked || 0, read_as_file: usage.read || 0, advisor_calls: usage.advisor || 0, sessions: usage.sessionCount || 0 } });
      }));
      return json(res, 200, out);
    }
    // Saving asks OpenCode again rather than using the cached answer.
    if (path === "/providers/opencode") return json(res, 200, saveOpencode(home, body, await detectOpencode(home, { fresh: true })));
    if (path === "/providers/opencode/remove-key") return json(res, 200, removeOpencodeKey(home, body, await detectOpencode(home, { fresh: true })));
    return json(res, 404, { error: "not found" });
  } catch (e) {
    if (e?.code === "too-large") return json(res, 413, { error: e.message });
    const status = AI_STATUS[e?.code] || (e?.code === "stale" ? 409 : changeStatus(e));
    return json(res, status, errorBody(e, "Request failed"));
  }
}

// ---- Projects and their knowledge (projects.mjs, knowledge*.mjs) ----
const PROJECT_POSTS = new Set(["/projects/add", "/projects/remove", "/projects/preview", "/projects/apply", "/projects/undo", "/projects/ai", "/projects/dismiss"]);
const PROJECT_GETS = new Set(["/projects", "/projects/detail", "/projects/knowledge", "/projects/shared"]);
const PROJECT_STATUS = { "not-found": 404, invalid: 400, missing: 400, "not-dir": 400, duplicate: 400, exists: 400, symlink: 400, "confirm-required": 400, home: 400, "broken-block": 400, conflict: 409, edited: 409, "write-failed": 500 };
async function projectRoutes(req, res, path, home, runAi) {
  const q = new URLSearchParams(req.url.split("?")[1] || "");
  try {
    if (req.method === "GET") {
      const id = q.get("id") || "";
      if (path === "/projects") return json(res, 200, await listProjects(home));
      if (path === "/projects/detail") return json(res, 200, projectDetail(home, id));
      if (path === "/projects/knowledge") return json(res, 200, await projectKnowledge(home, id));
      return json(res, 200, shared(home, id));
    }
    const body = (await readJsonBody(req, 65536)) || {};
    if (path === "/projects/add") return json(res, 200, { project: addProject(home, body.path) });
    if (path === "/projects/remove") return json(res, 200, removeProject(home, body.id));
    if (path === "/projects/preview") return json(res, 200, previewAction(home, body));
    if (path === "/projects/apply") return json(res, 200, applyAction(home, body));
    if (path === "/projects/undo") return json(res, 200, undoAction(home, body.changeId));
    if (path === "/projects/dismiss") return json(res, 200, dismissFindings(home, body.id, body.findings, body.dismissed !== false));
    if (!aiStatus().enabled) return json(res, 403, { error: "disabled", message: "AI suggestions are disabled (MISSION_AI_HINTS=0)." });
    const provider = body.provider;
    if (!isAiProvider(provider)) return json(res, 400, { error: "invalid", message: "Pick Claude Code, Codex or OpenCode." });
    const project = getProject(home, body.id);
    const out = await withPick(home, "projects", body, () => traced(home, { key: "projects", kind: "projects", provider, title: `Review the knowledge of ${project.name}` }, async (trace) => {
      traceStep(trace, "Reading the project's instruction files", "secrets redacted; no memory or user-level files");
      return runAi({ provider, files: knowledgeInventory(home, project.path), trace });
    }));
    return json(res, 200, { ...out, findings: markDismissed(home, body.id, out?.findings) });
  } catch (e) {
    if (e?.code === "too-large") return json(res, 413, { error: "too-large", message: e.message });
    const status = PROJECT_STATUS[e?.code] || AI_STATUS[e?.code] || 500;
    // Unexpected errors can carry absolute paths: say only that it failed.
    const known = typeof e?.code === "string" && (PROJECT_STATUS[e.code] || AI_STATUS[e.code]);
    return json(res, status, { error: known ? e.code : "failed", message: known ? e.message : "Request failed", ...(e?.rel ? { rel: e.rel } : {}) });
  }
}

// ---- First-run setup (setup.mjs): CLI sign-in, install, routes, coordinator, extras ----
const SETUP_POSTS = new Set(["/setup/login", "/setup/install", "/setup/uninstall", "/setup/routes", "/setup/coordinator", "/setup/paid-key", "/setup/project", "/setup/done"]);
const SUBS = new Set(["antigravity", "claude", "codex"]);
const SETUP_MODES = new Set(["full", "dashboard"]);
async function setupRoutes(req, res, path, home) {
  const q = new URLSearchParams(req.url.split("?")[1] || "");
  try {
    if (req.method === "GET" && path === "/setup") return json(res, 200, await setupState(home, { settings: loadSettings(home) }));
    if (req.method === "GET" && path === "/setup/cli") return json(res, 200, await cliStatus(q.get("id") || "", home));
    if (req.method !== "POST") return json(res, 404, { error: "not found" });
    const body = (await readJsonBody(req, 8192)) || {};
    const flag = (v) => v === true;
    if (path === "/setup/login") return json(res, 200, startLogin(body.id, home));
    if (path === "/setup/install") return json(res, 200, await runInstall(home, { hosts: body.hosts, dryRun: flag(body.dryRun), replace: flag(body.replace) }));
    if (path === "/setup/uninstall") return json(res, 200, await runUninstall(home));
    if (path === "/setup/routes") {
      const providers = Array.isArray(body.providers) ? body.providers.filter((p) => SUBS.has(p)) : [];
      return json(res, 200, flag(body.write) ? writeRoutes(home, providers) : previewRoutes(home, providers));
    }
    if (path === "/setup/coordinator") {
      const r = await checkCoordinator(home, { coordinator: body.coordinator, live: flag(body.live) });
      saveSettings(home, { setup: { coordinator: body.coordinator } });
      return json(res, 200, r);
    }
    if (path === "/setup/paid-key") return json(res, 200, await savePaidKey(home, body.key));
    if (path === "/setup/project") return json(res, 200, await initProject(home, { path: body.path, dryRun: body.dryRun !== false, force: flag(body.force) }));
    if (path === "/setup/done") {
      const patch = { completedAt: new Date().toISOString() };
      if (SETUP_MODES.has(body.mode)) patch.mode = body.mode;
      return json(res, 200, publicSettings(saveSettings(home, { setup: patch })));
    }
    return json(res, 404, { error: "not found" });
  } catch (e) {
    if (e?.code === "too-large") return json(res, 413, { error: e.message });
    return json(res, { busy: 409, failed: 502 }[e?.code] || statusOf(e), { error: e?.message || "Setup step failed" });
  }
}

// Runs an AI page's request with the model picked there ({ provider, model, opencode_provider } in
// the body) and remembers that pick for the page. Without a usable model the CLI's default is used.
function withPick(home, page, body, fn) {
  const pick = aiPick(body);
  if (pick) {
    try {
      saveSettings(home, { ai: { [page]: pick } });
    } catch {}
  }
  return withAiModel(pick && { model: pick.model, via: pick.opencode_provider }, fn);
}

export function createHandler({ host, home, js = "", css = "", clients = null, update = () => {}, getForecastItems = () => [], runSkillDraft = runAiSkillDraft, runKnowledgeAi = runAiKnowledge, platform = null }) {
  const getHost = typeof host === "function" ? host : () => host;
  const assets = new Map([
    [
      "/",
      [
        "text/html",
        '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Agent Mission Control</title><link rel=icon href=/favicon.svg><link rel=stylesheet href=/style.css><div id=root></div><script src=/ui.js></script>',
      ],
    ],
    ["/ui.js", ["text/javascript", js]],
    ["/style.css", ["text/css", css]],
    [
      "/favicon.svg",
      [
        "image/svg+xml",
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="#61ebbc" stroke-width="2"/><circle cx="8" cy="8" r="2" fill="#61ebbc"/></svg>',
      ],
    ],
  ]);

  return (req, res) => {
    const expectedHost = getHost();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const path = req.url.split("?")[0];
    const isModelWrite =
      path === "/team/models" && (req.method === "PUT" || req.method === "DELETE");
    const isAiHints = path === "/hints/ai" && req.method === "POST";
    const isSkillCreate = path === "/skills/create" && req.method === "POST";
    const isSkillIdeas = path === "/skills/ai" && req.method === "POST";
    const isSkillDraft = path === "/skills/ai/draft" && req.method === "POST";
    const isModelFix = (path === "/models/fixes/apply" || path === "/models/fixes/undo") && req.method === "POST";
    const isReportPost = REPORT_POSTS.has(path) && req.method === "POST";
    const isSetupPost = SETUP_POSTS.has(path) && req.method === "POST";
    const isChangePost = CHANGE_POSTS.has(path) && req.method === "POST";
    const isAnalysisPost = ANALYSIS_POSTS.has(path) && req.method === "POST";
    const isProjectPost = PROJECT_POSTS.has(path) && req.method === "POST";
    const userHome = home || homedir();
    if (
      (!isModelWrite && !isAiHints && !isSkillCreate && !isSkillIdeas && !isSkillDraft && !isModelFix && !isReportPost && !isSetupPost && !isChangePost && !isAnalysisPost && !isProjectPost && req.method !== "GET") ||
      req.headers.host !== expectedHost ||
      (req.headers.origin && req.headers.origin !== "http://" + expectedHost) ||
      req.headers["sec-fetch-site"] === "cross-site" ||
      (isModelWrite &&
        req.headers.origin !== "http://" + expectedHost &&
        req.headers["sec-fetch-site"] !== "same-origin") ||
      ((isAiHints || isSkillCreate || isSkillIdeas || isSkillDraft || isModelFix || isReportPost || isSetupPost || isChangePost || isAnalysisPost || isProjectPost) && !checkJsonPost(req, expectedHost))
    ) {
      res.writeHead(403);
      return res.end();
    }
    // Platform event log (Phase 1, opt-in with MISSION_PLATFORM=1): read-only /api/v1/* routes.
    if (platform?.handle(req, res, path)) return;
    if (isProjectPost || (req.method === "GET" && PROJECT_GETS.has(path))) return projectRoutes(req, res, path, userHome, runKnowledgeAi);
    if (isSetupPost || path === "/setup" || path === "/setup/cli") return setupRoutes(req, res, path, userHome);
    if (isChangePost || CHANGE_GETS.has(path)) return changeRoutes(req, res, path, userHome);
    if (isAnalysisPost || (req.method === "GET" && ANALYSIS_GETS.has(path))) return analysisRoutes(req, res, path, userHome);
    if (isReportPost || path === "/report" || path === "/report/previous" || path === "/settings" || path === "/forecast")
      return reportRoutes(req, res, path, home || homedir(), getForecastItems);
    if (isSkillCreate) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return readJsonBody(req, 65536).then(
        async (payload) => {
          try {
            const result = await createSkill(home, payload);
            res.writeHead(201);
            res.end(JSON.stringify(result));
          } catch (e) {
            const code = e?.code || "io";
            const status = code === "invalid" ? 400 : code === "exists" ? 409 : 500;
            const body = { error: e?.message || "Could not create skill", code };
            if (e?.field) body.field = e.field;
            res.writeHead(status);
            res.end(JSON.stringify(body));
          }
        },
        (e) => {
          if (e?.code === "too-large") {
            res.writeHead(413);
            return res.end(JSON.stringify({ error: e.message, code: "too-large" }));
          }
          res.writeHead(400);
          res.end(JSON.stringify({ error: e?.message || "Invalid request", code: "invalid" }));
        },
      );
    }
    if (isSkillIdeas) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (!aiStatus().enabled) {
        res.writeHead(403);
        return res.end(JSON.stringify({ error: "AI suggestions are disabled", code: "disabled" }));
      }
      return readJsonBody(req, 4096).then(
        async (payload) => {
          const provider = payload?.provider;
          if (!isAiProvider(provider)) {
            res.writeHead(400);
            return res.end(JSON.stringify({ error: "Invalid provider" }));
          }
          try {
            const result = await withPick(userHome, "skill-ideas", payload, () => traced(userHome, { key: "skill-ideas", kind: "skill-ideas", provider, title: "New skill ideas" }, async (trace) => {
              traceStep(trace, "Finding step sequences your agents repeat");
              const [hints, installed] = await Promise.all([skillHints(home), Promise.resolve(installedSkills(home))]);
              const summary = skillIdeasSummary(hints.patterns, installed);
              traceStep(trace, "Built the summary the model sees", `${summary.patterns?.length ?? summary.steps?.length ?? 0} repeated patterns, ${installed.length} installed skills`);
              return runAiSkillIdeas({ provider, summary, installed, validate: validateSkill, trace });
            }));
            res.end(JSON.stringify(result));
          } catch (e) {
            const code = e?.code || "bad-output";
            const status = code === "busy" ? 409 : code === "timeout" ? 504 : 502;
            res.writeHead(status);
            res.end(JSON.stringify({ error: e?.message || "AI suggestions failed", code }));
          }
        },
        () => {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "Invalid request" }));
        },
      );
    }
    if (isSkillDraft) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (!aiStatus().enabled) {
        res.writeHead(403);
        return res.end(JSON.stringify({ error: "AI suggestions are disabled", code: "disabled" }));
      }
      return readJsonBody(req, 8192).then(
        async (payload) => {
          const provider = payload?.provider;
          if (!isAiProvider(provider)) {
            res.writeHead(400);
            return res.end(JSON.stringify({ error: "Invalid provider", code: "invalid" }));
          }
          const checked = validateNeed(payload.need);
          if (!checked.ok) {
            res.writeHead(400);
            return res.end(JSON.stringify({ error: checked.error, code: "invalid", field: checked.field }));
          }
          try {
            const result = await withPick(userHome, "skill-draft", payload, () => traced(userHome, { key: "skill-draft", kind: "skill-draft", provider, title: "Draft a skill" }, async (trace) => {
              const installed = installedSkills(home);
              traceStep(trace, "Built the prompt the model sees", `your description and ${installed.length} installed skills`);
              return runSkillDraft({ provider, need: checked.need, installed, validate: validateSkill, trace });
            }));
            res.end(JSON.stringify(result));
          } catch (e) {
            const code = e?.code || "bad-output";
            const status = code === "busy" ? 409 : code === "timeout" ? 504 : 502;
            res.writeHead(status);
            res.end(JSON.stringify({ error: e?.message || "AI suggestions failed", code }));
          }
        },
        () => {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "Invalid request", code: "invalid" }));
        },
      );
    }
    if (isAiHints) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (!aiStatus().enabled) {
        res.writeHead(403);
        return res.end(JSON.stringify({ error: "AI hints disabled", code: "disabled" }));
      }
      return readJsonBody(req, 4096).then(
        async (payload) => {
          const session = typeof payload?.session === "string" ? payload.session.trim() : "";
          const provider = payload?.provider;
          if (!session || !isAiProvider(provider)) {
            res.writeHead(400);
            return res.end(JSON.stringify({ error: "Invalid session or provider" }));
          }
          let snap, entry;
          try {
            snap = snapshot(home, session);
            entry = snap.catalog.find((c) => c.key === session);
          } catch {
            res.writeHead(500);
            return res.end(JSON.stringify({ error: "Session data unavailable" }));
          }
          if (!entry || !snap.details) {
            res.writeHead(404);
            return res.end(JSON.stringify({ error: "Unknown session" }));
          }
          try {
            const installed = sessionInstalledSkills(entry.cwd, home);
            const summary = summarize(snap.details, installed);
            const result = await withPick(home, "hints", payload, () => runAiHints({ provider, summary, installed, sessionKey: session }));
            res.end(JSON.stringify(result));
          } catch (e) {
            const code = e?.code || "bad-output";
            const status = code === "busy" ? 409 : code === "timeout" ? 504 : 502;
            res.writeHead(status);
            res.end(JSON.stringify({ error: e?.message || "AI hints failed", code }));
          }
        },
        (e) => {
          res.writeHead(400);
          res.end(JSON.stringify({ error: e?.message || "Invalid request" }));
        },
      );
    }
    if (isModelWrite) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      // `base` is the models_hash the editor loaded; a different file on disk is a 409.
      const refuse = (e, status, fallback) => {
        res.writeHead(e?.code === "stale" ? 409 : status);
        res.end(JSON.stringify(e?.code === "stale" ? { ...errorBody(e), base: modelsHash(userHome) } : { error: e?.message || fallback }));
      };
      if (req.method === "DELETE") {
        try {
          const base = new URLSearchParams(req.url.split("?")[1] || "").get("base") || undefined;
          return res.end(JSON.stringify(resetModels(userHome, undefined, { base })));
        } catch (e) {
          return refuse(e, 500, "Could not reset models config");
        }
      }
      return readJsonBody(req).then(
        (payload) => {
          try {
            const base = typeof payload?.base === "string" ? payload.base : undefined;
            res.end(JSON.stringify(saveModels(payload, userHome, undefined, { base })));
          } catch (e) {
            refuse(e, 400, "Invalid models config");
          }
        },
        (e) => refuse(e, 400, "Invalid request"),
      );
    }
    if (path === "/events" && clients) {
      res.key = new URLSearchParams(req.url.split("?")[1]).get("session") || "";
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      clients.add(res);
      res.on("close", () => clients.delete(res));
      update();
      return;
    }
    if (path === "/skills/hints") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return skillHints(home).then(
        (v) => res.end(JSON.stringify(v)),
        () => {
          res.writeHead(500);
          res.end(JSON.stringify({ error: "skill hints unavailable" }));
        },
      );
    }
    // Fixes for right-sizing findings: listed with GET, written only on an explicit POST for one id.
    const fixList = async (days) => {
      const built = buildFixes(await modelRightsize(userHome, days), userHome);
      backfill(userHome);
      const at = appliedAt(userHome);
      const rows = readRows(userHome);
      return built.map(({ file, ...f }) => ({ ...f, appliedAt: at[f.id] || null, changeId: f.applied ? activeRow(rows, "fix", f.id)?.id ?? null : null }));
    };
    const daysOf = (v) => ([7, 30, 90].includes(Number(v)) ? Number(v) : 30);
    if (path === "/models/fixes" && req.method === "GET") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return fixList(daysOf(new URLSearchParams(req.url.split("?")[1] || "").get("days"))).then(
        (fixes) => res.end(JSON.stringify({ fixes })),
        () => {
          res.writeHead(500);
          res.end(JSON.stringify({ error: "fixes unavailable" }));
        },
      );
    }
    if (isModelFix) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return readJsonBody(req, 4096).then(
        async (payload) => {
          const days = daysOf(payload?.days);
          const fixId = typeof payload?.id === "string" ? payload.id : "";
          try {
            const fix = buildFixes(await modelRightsize(userHome, days), userHome).find((f) => f.id === fixId);
            if (!fix) {
              res.writeHead(404);
              return res.end(JSON.stringify({ error: "That change is no longer suggested. Reload the page." }));
            }
            const done = path.endsWith("/apply") ? applyFix(userHome, fix) : undoFix(userHome, fix);
            res.end(JSON.stringify({ ok: true, changeId: done.changeId, fixes: await fixList(days) }));
          } catch (e) {
            res.writeHead(e?.code === "exists" || e?.code === "conflict" ? 409 : e?.code === "invalid" ? 400 : 500);
            res.end(JSON.stringify(errorBody(e, "Could not change the file")));
          }
        },
        () => {
          res.writeHead(400);
          res.end(JSON.stringify({ error: "Invalid request" }));
        },
      );
    }
    if (path === "/models/rightsize") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      const d = Number(new URLSearchParams(req.url.split("?")[1] || "").get("days"));
      const days = [7, 30, 90].includes(d) ? d : 30;
      return modelRightsize(home, days).then(
        (v) => res.end(JSON.stringify(v)),
        () => {
          res.writeHead(500);
          res.end(JSON.stringify({ error: "model data unavailable" }));
        },
      );
    }
    if (path === "/hints/ai/status") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(JSON.stringify(aiStatus()));
    }
    if (path === "/skills" || path === "/skill") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (path === "/skill") {
        let body;
        try {
          body = JSON.stringify(skillText(new URLSearchParams(req.url.split("?")[1] || "").get("id") || "", home));
        } catch {
          body = JSON.stringify({ error: "skill unreadable" });
        }
        return res.end(body);
      }
      return skills(home).then(
        (v) => res.end(JSON.stringify(v)),
        () => res.end(JSON.stringify({ error: "skill data unavailable" })),
      );
    }
    if (req.url === "/attention") {
      let body;
      try {
        body = JSON.stringify(attentionWith(home, getForecastItems()));
      } catch {
        body = JSON.stringify({ items: [], warnings: ["attention check failed"], checked: Date.now() });
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(body);
    }
    if (req.url === "/insights") {
      let body;
      try {
        body = JSON.stringify(insights(home));
      } catch {
        body = JSON.stringify({ error: "insights unavailable" });
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(body);
    }
    if (req.url === "/team") {
      let body;
      try {
        recordExternalModels(userHome);
        body = JSON.stringify(team(userHome));
      } catch {
        body = JSON.stringify({ error: "team data unavailable" });
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(body);
    }
    const asset = assets.get(req.url);
    if (!asset) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader("Content-Type", asset[0] + "; charset=utf-8");
    res.end(asset[1]);
  };
}

// Needs-attention items plus usage-limit forecasts (computed in the background loop).
function attentionWith(home, extra) {
  const a = attention(home);
  if (!extra?.length) return a;
  const rank = { action: 0, warn: 1, info: 2 };
  const items = [...a.items, ...extra].sort((x, y) => rank[x.severity] - rank[y.severity] || y.t - x.t);
  return { ...a, items };
}

const selfPath = fileURLToPath(import.meta.url);
const argPath = process.argv[1] ? resolve(process.argv[1]) : "";
const isMain =
  argPath &&
  (process.platform === "win32"
    ? argPath.toLowerCase() === selfPath.toLowerCase()
    : argPath === selfPath);

// Background work: usage forecast (and Needs-attention items from it), restoring advisor
// routes once a limit resets, routing around a coming limit when Auto-route is on, and
// notifications for new Needs-attention items.
export function startBackground(home = homedir(), { log = console.log } = {}) {
  let forecastItems = [];
  const loop = async () => {
    // History: changes made before it was kept, hand edits to models.json, and the session
    // figures behind each result (only when there is a change to measure).
    try {
      backfill(home);
      recordExternalModels(home);
      if (needsSessions(readRows(home))) refreshSessions(home);
    } catch {}
    try {
      const { forecasts } = await forecast(home);
      forecastItems = forecastAttention(forecasts);
      // Read-only runs never move or restore routes.
      if (readOnly()) return;
      const restored = restoreIfDue(home);
      if (restored?.restored) log("Advisor routes restored after the usage limit reset.");
      const settings = loadSettings(home);
      if (settings.autoRoute && !routeState(home)) {
        const f = forecasts.find((x) => x.hitsBeforeReset && (x.limitedNow || (x.eta && x.eta - Date.now() < 2 * 36e5)));
        if (f)
          try {
            const until = f.resetsAt || (f.eta ? f.eta + (f.window === "weekly" ? 7 * 24 : 5) * 36e5 : null);
            const r = applyRoute(home, { provider: f.provider, until, auto: true });
            log(`Auto-route: moved ${r.changed.length} advisor role(s) off ${f.provider} until ${new Date(r.until).toLocaleString()}.`);
          } catch {}
      }
    } catch {}
  };
  loop();
  const timer = setInterval(loop, 60e3);
  timer.unref?.();
  const notifier = startNotifier({
    getItems: async () => attentionWith(home, forecastItems).items,
    getSettings: () => loadSettings(home),
    log: (m) => log("Notifications: " + m),
    onSent: (item) => item.kind === "check-in" && markAnnounced(home, item),
  });
  return { getForecastItems: () => forecastItems, stop: () => (clearInterval(timer), notifier.stop()) };
}

// The dashboard bundle: built from ui.tsx in a checkout, or the prebuilt dist/ui.js
// that ships in the npm package (so installing needs no build tools).
export async function buildAssets() {
  const dir = fileURLToPath(new URL(".", import.meta.url));
  const css = readFileSync(resolve(dir, "style.css"));
  if (!existsSync(resolve(dir, "ui.tsx"))) return { js: readFileSync(resolve(dir, "dist", "ui.js")), css };
  const { build } = await import("esbuild");
  const js = (
    await build({
      entryPoints: [resolve(dir, "ui.tsx")],
      absWorkingDir: dir,
      bundle: true,
      minify: true,
      write: false,
    })
  ).outputFiles[0].contents;
  return { js, css };
}

export async function start({ port = Number(process.env.MISSION_PORT || 4178), background = process.env.MISSION_BACKGROUND !== "0", log = console.log } = {}) {
  process.chdir(fileURLToPath(new URL(".", import.meta.url)));
  const { js, css } = await buildAssets();
  const host = "127.0.0.1:" + port;
  const clients = new Set();
  function update() {
    const frames = new Map();
    for (const res of clients) {
      if (res.writableNeedDrain) continue;
      if (!frames.has(res.key))
        frames.set(
          res.key,
          "data: " +
            JSON.stringify({ ...snapshot(undefined, res.key), providers }) +
            "\n\n",
        );
      const frame = frames.get(res.key);
      res.write(frame === res.last ? ": heartbeat\n\n" : frame);
      res.last = frame;
    }
  }
  setInterval(update, 2000);
  const bg = background ? startBackground(homedir(), { log }) : { getForecastItems: () => [] };
  let platform = null;
  if (platformEnabled())
    try {
      platform = startPlatform({ home: homedir(), log });
      log("Platform event log on (MISSION_PLATFORM=1).");
      // Close the database (checkpoint, release its lock) on Ctrl+C or a stop signal.
      const shutdown = () => {
        try {
          platform.stop();
        } finally {
          process.exit(0);
        }
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    } catch (e) {
      log("Platform event log unavailable: " + (e?.message || e));
    }
  const server = createServer(createHandler({ host, js, css, clients, update, getForecastItems: bg.getForecastItems, platform }));
  await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", ok);
  });
  log("Agent Mission Control http://" + host);
  return { server, url: "http://" + host };
}

if (isMain) {
  start().catch((e) => {
    console.error(e?.code === "EADDRINUSE" ? "Port in use. Set MISSION_PORT to another port." : e?.message || e);
    process.exit(1);
  });
}
