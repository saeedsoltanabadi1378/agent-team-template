// The projects the user introduced to Mission Control (registry in
// ~/.config/agent-team/mission-projects.json), suggestions from recent sessions, and the
// read-only views of one project.
import fs from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { discoverSessions } from "./hints-data.mjs";
import { gather } from "./context.mjs";
import { projectRoot } from "./rules.mjs";
import { detectProject } from "./project-detect.mjs";
import { inventory, publicFile, realpath, tilde, totalsOf, readText, isInside, logCwd } from "./knowledge.mjs";
import { gapFindings, sortFindings, staticFindings } from "./knowledge-checks.mjs";
import { parseProfile, emptyProfile } from "./knowledge-write.mjs";

export const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const registryPath = (home) => join(home, ".config/agent-team/mission-projects.json");
export const projectId = (path) => createHash("sha256").update(path).digest("hex").slice(0, 12);

export function writeJson(path, value) {
  fs.mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, path);
}

export function loadProjects(home) {
  let text;
  try {
    text = fs.readFileSync(registryPath(home), "utf8");
  } catch {
    return [];
  }
  try {
    const list = JSON.parse(text).projects;
    return (Array.isArray(list) ? list : []).filter((p) => p && typeof p.id === "string" && typeof p.path === "string");
  } catch {
    // Saving over a file that can't be read would lose the list.
    throw fail("invalid", "mission-projects.json can't be read.");
  }
}

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const publicProject = (p, home) => ({ id: p.id, name: p.name, path: tilde(p.path, home), addedAt: p.addedAt });

export function addProject(home, input) {
  let path = typeof input === "string" ? input.trim() : "";
  if (!path || path.length > 1024) throw fail("missing", "Enter the folder of the project.");
  if (path === "~" || /^~[\\/]/.test(path)) path = join(home, path.slice(1));
  if (!isAbsolute(path)) throw fail("missing", "Enter the full path of the folder (or start with ~).");
  if (!fs.existsSync(path)) throw fail("missing", "That folder does not exist.");
  if (!isDir(path)) throw fail("not-dir", "That is a file, not a folder.");
  path = realpath(path);
  // The home folder (or anything above it) would take in every agent's private files.
  if (isInside(path, realpath(home))) throw fail("home", "Pick a project folder, not your home folder or one above it.");
  const list = loadProjects(home);
  const id = projectId(path);
  if (list.some((p) => p.id === id)) throw fail("duplicate", "That project is already in the list.");
  const project = { id, path, name: basename(path) || path, addedAt: Date.now() };
  writeJson(registryPath(home), { v: 1, projects: [...list, project] });
  return publicProject(project, home);
}

export function getProject(home, id) {
  const project = loadProjects(home).find((p) => p.id === id);
  if (!project) throw fail("not-found", "That project is not in the list.");
  return project;
}

export function removeProject(home, id) {
  getProject(home, id);
  writeJson(registryPath(home), { v: 1, projects: loadProjects(home).filter((p) => p.id !== id) });
  return { ok: true };
}

function branchOf(path) {
  for (let dir = path; ; dir = dirname(dir)) {
    const dot = join(dir, ".git");
    if (fs.existsSync(dot)) {
      let gitDir = dot;
      const link = /^gitdir:\s*(.+)$/m.exec(readText(dot)?.text || "");
      if (link) gitDir = resolve(dir, link[1].trim());
      const ref = /^ref: refs\/heads\/(.+)$/m.exec(readText(join(gitDir, "HEAD"))?.text || "");
      return { git: true, branch: ref ? ref[1].trim() : null };
    }
    if (dirname(dir) === dir) return { git: false, branch: null };
  }
}

// Project folders of the sessions of the last 90 days: realpath -> { sessions, lastActivity }.
// Only each log's header and modification time are read, so no session is left out. T3 Code's
// project folders are added too, with no sessions of their own.
async function sessionFolders(home) {
  const out = new Map();
  const roots = new Map();
  const folder = (cwd) => {
    if (!roots.has(cwd)) roots.set(cwd, isDir(cwd) ? realpath(projectRoot(cwd) || cwd) : null);
    const root = roots.get(cwd);
    return root && (out.get(root) || out.set(root, { sessions: 0, lastActivity: null }).get(root));
  };
  for (const s of discoverSessions(home, Date.now() - 90 * 86400e3, Infinity)) {
    const cwd = logCwd(s);
    const hit = cwd && folder(cwd);
    if (hit) {
      hit.sessions++;
      hit.lastActivity = Math.max(hit.lastActivity || 0, Math.round(s.mtimeMs));
    }
    await new Promise((r) => setImmediate(r));
  }
  try {
    for (const root of gather(home).t3.roots) folder(root);
  } catch {}
  return out;
}

export async function listProjects(home = homedir()) {
  const folders = await sessionFolders(home);
  const projects = loadProjects(home).map((p) => {
    const exists = fs.existsSync(p.path);
    const dir = exists && isDir(p.path);
    let findings = null;
    if (dir)
      try {
        findings = staticFindings(p.path, inventory(home, p.path)).length;
      } catch {}
    return { id: p.id, name: p.name, path: tilde(p.path, home), exists, isDir: dir, ...(dir ? branchOf(p.path) : { git: false, branch: null }), lastActivity: folders.get(p.path)?.lastActivity ?? null, findings };
  });
  const known = new Set(loadProjects(home).map((p) => p.id));
  const userHome = realpath(home);
  const suggestions = [...folders]
    .filter(([path]) => !isInside(path, userHome) && !known.has(projectId(path)))
    .sort((a, b) => b[1].lastActivity - a[1].lastActivity)
    .slice(0, 20)
    .map(([path, v]) => ({ path: tilde(path, home), ...v }));
  return { projects, suggestions };
}

export function projectDetail(home, id) {
  const p = getProject(home, id);
  const exists = isDir(p.path);
  const agents = exists ? readText(join(p.path, "AGENTS.md"))?.text : null;
  const saved = agents != null ? parseProfile(agents) : null;
  const detected = exists ? detectProject(p.path) : {};
  const profile = emptyProfile();
  for (const k of Object.keys(profile)) profile[k] = saved ? saved[k] : (detected[k]?.value ?? profile[k]);
  return { id: p.id, name: p.name, path: tilde(p.path, home), exists, ...(exists ? branchOf(p.path) : { git: false, branch: null }), hasAgents: agents != null, profile, saved: !!saved, detected };
}

export async function projectKnowledge(home, id) {
  const p = getProject(home, id);
  const files = inventory(home, p.path);
  const gaps = await gapFindings(home, p.path, files);
  return {
    files: files.map(publicFile),
    totals: totalsOf(files),
    findings: sortFindings([...staticFindings(p.path, files), ...gaps.findings]),
    scan: gaps.scan,
  };
}
