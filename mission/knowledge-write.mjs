// The only writes into a project: marked blocks in AGENTS.md and topic files, pointer
// files, and single lines of the repository's instruction files that a finding points to. Every action is previewed, written all-or-nothing, recorded with the prior content
// (mission-project-changes.json) and undone byte for byte. The ledger gets ids only.
import fs from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { appendRow } from "./ledger.mjs";
import { learnedState } from "./rules.mjs";
import { redact } from "./sources.mjs";
import { inventory, memoryDir, tilde, tokensOf, readText, ownContent, isPointer, globalBlocks, walk } from "./knowledge.mjs";
import { getProject, writeJson, fail } from "./projects.mjs";

const statePath = (home) => join(home, ".config/agent-team/mission-project-changes.json");
const MAX_FIELD = 4096;
const TOPIC = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// Mission Control's own block markers, in AGENTS.md and in pointer files.
const MARKER = /<!--\s*mission[:-]/;
const LINE_KINDS = new Set(["instructions", "rules", "import", "topic", "skill"]);
const DEST = /^docs\/agents\/[a-z0-9]+(-[a-z0-9]+)*\.md$/;
const sha = (s) => createHash("sha256").update(s).digest("hex");

// ---- text helpers ----
// The ending most lines use, for lines that are added.
const eolOf = (text) => {
  const crlf = text.split("\r\n").length - 1;
  return crlf > text.split("\n").length - 1 - crlf ? "\r\n" : "\n";
};
// Lines with their own endings, so editing a block leaves every other byte as it was.
const segments = (text) => (text ? text.split(/(?<=\n)/) : []);
const bare = (segment) => segment.replace(/\r?\n$/, "");
const markers = (name) => [`<!-- mission:${name}:start -->`, `<!-- mission:${name}:end -->`];
// No comment markers in added text, so it can't open or close a block.
const clean = (s) => {
  let out = String(s);
  for (let prev; prev !== out; ) [prev, out] = [out, out.replace(/<!--|-->/g, "")];
  return out;
};
function field(value, what) {
  if (value == null) return "";
  if (typeof value !== "string") throw fail("invalid", `${what} must be text.`);
  if (Buffer.byteLength(value) > MAX_FIELD) throw fail("invalid", `${what} is longer than 4 KB.`);
  return clean(value).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim();
}

function findBlock(lines, name) {
  const [start, end] = markers(name);
  const s = lines.findIndex((l) => l.trim() === start);
  const e = s < 0 ? -1 : lines.findIndex((l, i) => i > s && l.trim() === end);
  return e < 0 ? null : { s, e };
}

// Every mission block must open and close, or an edit would add a second one.
function checkBlocks(text, rel) {
  const open = [];
  let broken = false;
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const m = /^\s*<!-- mission:(.+?):(start|end) -->\s*$/.exec(line);
    if (!m) continue;
    if (m[2] === "start") {
      broken ||= open.includes(m[1]);
      open.push(m[1]);
    } else broken ||= open.pop() !== m[1];
  }
  if (broken || open.length) throw fail("broken-block", `${rel} has a Mission Control marker without its pair. Fix it by hand first.`, { rel });
}

// Adds lines inside the named block, creating heading and block at the end when missing.
function appendToBlock(text, name, heading, intro, add) {
  const nl = eolOf(text);
  const parts = segments(text);
  const at = findBlock(parts.map(bare), name);
  if (at) {
    parts.splice(at.e, 0, ...add.map((l) => l + nl));
    return parts.join("");
  }
  const [start, end] = markers(name);
  const block = [`## ${heading}`, "", ...(intro ? [intro, ""] : []), start, ...add, end].join(nl) + nl;
  if (!text) return block;
  const head = text.endsWith("\n") ? text : text + nl;
  return head + (/\n[ \t]*\r?\n$/.test(head) ? "" : nl) + block;
}

// ---- the profile block ----
export const emptyProfile = () => ({ what: "", stack: "", build: "", test: "", lint: "", keyPaths: [], doNotTouch: [] });
const LABELS = [["what", "What it is"], ["stack", "Stack"], ["build", "Build"], ["test", "Test"], ["lint", "Lint"]];
const COMMANDS = new Set(["build", "test", "lint"]);
const LISTS = [["keyPaths", "Key paths"], ["doNotTouch", "Do not touch"]];

export function parseProfile(text) {
  const lines = text.split(/\r?\n/);
  const at = findBlock(lines, "profile");
  if (!at) return null;
  const out = emptyProfile();
  let list = null;
  for (const line of lines.slice(at.s + 1, at.e)) {
    const head = /^###\s+(.+?)\s*$/.exec(line);
    if (head) {
      list = LISTS.find(([, t]) => t === head[1])?.[0] || null;
      continue;
    }
    const bold = /^-\s+\*\*(.+?):?\*\*:?\s*(.*)$/.exec(line);
    const key = bold && LABELS.find(([, t]) => t === bold[1])?.[0];
    if (key && !list) out[key] = COMMANDS.has(key) ? bold[2].replace(/^`(.*)`$/, "$1") : bold[2];
    else if (list && /^-\s+/.test(line)) out[list].push(line.replace(/^-\s+/, ""));
  }
  return out;
}

function profileFields(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const out = emptyProfile();
  for (const [key, label] of LABELS) out[key] = field(r[key], label);
  for (const key of COMMANDS) out[key] = out[key].replaceAll("`", "");
  for (const [key, label] of LISTS) {
    const items = r[key] == null ? [] : r[key];
    if (!Array.isArray(items)) throw fail("invalid", `${label} must be a list.`);
    if (Buffer.byteLength(items.join("\n")) > MAX_FIELD) throw fail("invalid", `${label} is longer than 4 KB.`);
    out[key] = items.map((x) => field(x, label)).filter(Boolean);
  }
  return out;
}

function profileBlock(p) {
  const bullets = LABELS.filter(([k]) => p[k]).map(([k, label]) => `- **${label}:** ${COMMANDS.has(k) ? "`" + p[k] + "`" : p[k]}`);
  const lists = LISTS.filter(([k]) => p[k].length).flatMap(([k, title]) => ["", `### ${title}`, ...p[k].map((x) => "- " + x)]);
  if (!bullets.length && !lists.length) return null;
  const [start, end] = markers("profile");
  return [start, "## Project profile", ...(bullets.length ? ["", ...bullets] : []), ...lists, end];
}

function withProfile(text, block) {
  const nl = eolOf(text);
  const parts = segments(text);
  const lines = parts.map(bare);
  const at = findBlock(lines, "profile");
  const ending = (i) => parts[i].slice(lines[i].length);
  if (at) {
    const inner = ending(at.s) || nl;
    const next = (block || []).map((l, i) => l + (i === block.length - 1 ? ending(at.e) : inner));
    parts.splice(at.s, at.e - at.s + 1, ...next);
    if (!block && at.s > 0 && parts[at.s] !== undefined && !bare(parts[at.s - 1]).trim() && !bare(parts[at.s]).trim()) parts.splice(at.s, 1);
    return parts.join("");
  }
  if (!block) return text;
  let fence = false;
  let h = -1;
  for (let i = 0; i < lines.length && h < 0; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
    else if (!fence && /^# /.test(lines[i])) h = i;
  }
  let from = h + 1;
  while (from < parts.length && !lines[from].trim()) from++;
  let head = parts.slice(0, h + 1).join("");
  if (head && !head.endsWith("\n")) head += nl;
  const rest = parts.slice(from).join("");
  return head + (head ? nl : "") + block.join(nl) + nl + (rest ? nl + rest : "");
}

// ---- files on disk ----
// No part of the path below the project folder may be a link.
function refuseLinks(root, rel) {
  let path = root;
  for (const part of rel.split("/")) {
    path = join(path, part);
    let st;
    try {
      st = fs.lstatSync(path);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) throw fail("symlink", `${rel} is a link, so it is left as it is.`, { rel });
  }
}

// The file's text, or null when there is none. Only UTF-8 files can be restored exactly.
function current(root, rel) {
  let bytes;
  try {
    bytes = fs.readFileSync(join(root, rel));
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw fail("invalid", `${rel} can't be read.`, { rel });
  }
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw fail("invalid", `${rel} is not UTF-8 text, so it is left as it is.`, { rel });
  return text;
}
const hashOf = (text) => (text == null ? null : sha(text));

// Writes or removes one file; returns the folders it had to create, outermost first.
function put(root, rel, text) {
  const path = join(root, rel);
  if (text == null) {
    fs.rmSync(path, { force: true });
    return [];
  }
  const made = [];
  const parts = rel.split("/").slice(0, -1);
  for (let i = 1; i <= parts.length; i++) if (!fs.existsSync(join(root, ...parts.slice(0, i)))) made.push(parts.slice(0, i).join("/"));
  fs.mkdirSync(dirname(path), { recursive: true });
  let mode;
  try {
    mode = fs.statSync(path).mode;
  } catch {}
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, text, "utf8");
    if (mode !== undefined) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, path);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return made;
}
const removeEmpty = (root, dirs) => {
  for (const d of [...dirs].reverse())
    try {
      fs.rmdirSync(join(root, d));
    } catch {}
};

// All-or-nothing: on a failure the files already written get their old content back.
function writeAll(root, changes, then) {
  const done = [];
  const dirs = [];
  try {
    for (const c of changes) {
      try {
        dirs.push(...put(root, c.rel, c.to));
      } catch (e) {
        throw fail("write-failed", `Could not write ${c.rel} (${e.code || "error"}). Nothing was changed.`, { rel: c.rel });
      }
      done.push(c);
    }
    then(dirs);
  } catch (e) {
    for (const c of done.reverse())
      try {
        put(root, c.rel, c.from);
      } catch {}
    removeEmpty(root, dirs);
    if (e.code === "write-failed") throw e;
    throw fail("write-failed", "Could not record the change. Nothing was changed.", { rel: changes[0]?.rel });
  }
}

// ---- items that can be promoted into the shared files ----
function frontmatter(text) {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  return m ? { head: m[1], body: text.slice(m[0].length) } : { head: "", body: text };
}
const itemId = (source, origin, text) => sha(`${source}\0${origin}\0${text}`).slice(0, 12);

export function promotableItems(home, project) {
  const out = [];
  const add = (source, origin, text, personal) => {
    const t = redact(clean(text).replace(/\s+/g, " ").trim(), 1000);
    if (t) out.push({ id: itemId(source, origin, t), source, origin, text: t, personal });
  };
  const memory = memoryDir(home, project.path);
  if (memory)
    for (const path of walk(memory, (n) => n.endsWith(".md") && n !== "MEMORY.md", 1, [], 100)) {
      const got = readText(path);
      if (!got) continue;
      const { head, body } = frontmatter(got.text);
      const type = /^\s*type:\s*["']?(\w+)/m.exec(head)?.[1];
      const first = body.split(/\r?\n\s*\r?\n/).find((x) => x.trim()) || /^description:\s*(.+)$/m.exec(head)?.[1] || "";
      // Memory is the user's own unless it says it is about the project.
      add("memory", tilde(path, home), first, type !== "project" && type !== "reference");
    }
  const root = tilde(project.path, home).toLowerCase() + "/";
  for (const v of Object.values(learnedState(home))) {
    const own = v.target?.startsWith("project-");
    if (typeof v.line !== "string" || (own && !String(v.path).toLowerCase().startsWith(root))) continue;
    // A rule from all projects is the user's own.
    add("learned", v.path || "", v.line.replace(/^-\s+/, ""), !own);
  }
  return out;
}

export function shared(home, id) {
  const project = getProject(home, id);
  const files = inventory(home, project.path);
  const pointer = (rel) => {
    const f = files.find((x) => x.scope === "repo" && x.rel === rel);
    return !f ? "missing" : isPointer(f.text) ? "pointer" : "own";
  };
  const sources = files.filter((f) => f.scope === "repo" && (f.rel === "AGENTS.md" || /^docs\/agents\/[^/]+\.md$/.test(f.rel)));
  const topics = sources.filter((f) => f.rel !== "AGENTS.md").map((f) => f.rel.slice("docs/agents/".length, -3));
  return {
    sources: sources.map((f) => ({ rel: f.rel, tokens: tokensOf(f.text) })),
    pointers: { claude: pointer("CLAUDE.md"), gemini: pointer("GEMINI.md") },
    topics,
    promotable: promotableItems(home, project),
    destinations: ["AGENTS.md", ...topics.map((t) => `docs/agents/${t}.md`).filter((d) => DEST.test(d))],
  };
}

// ---- the actions ----
// Returns [{ rel, before, after }] for every file the action reads to decide, in write order.
// How many lines after a list item belong to it: its wrapped text and nested items.
function wrapped(segs, i) {
  const item = /^(\s*)(?:[-*+]|\d+[.)])\s/.exec(bare(segs[i]));
  if (!item) return 0;
  let n = 0;
  for (let j = i + 1; j < segs.length; j++) {
    const line = bare(segs[j]);
    if (!line.trim() || line.length - line.trimStart().length <= item[1].length) break;
    n++;
  }
  return n;
}

// The repository's own instruction files, which the "lines" action may edit.
const lineFiles = (home, root) => new Set(inventory(home, root).filter((f) => f.scope === "repo" && !f.personal && LINE_KINDS.has(f.kind)).map((f) => f.rel));

function build(home, project, action, params) {
  const root = project.path;
  const p = params && typeof params === "object" ? params : {};
  const edits = [];
  const open = (rel) => {
    let e = edits.find((x) => x.rel === rel);
    if (e) return e;
    refuseLinks(root, rel);
    const before = current(root, rel);
    if (before != null) checkBlocks(before, rel);
    e = { rel, before, after: before };
    edits.push(e);
    return e;
  };
  const title = `# ${project.name}\n`;
  // Block edits work on the text without its BOM, which is put back afterwards.
  const change = (rel, fn, fallback = title) => {
    const e = open(rel);
    const text = e.after ?? fallback;
    const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
    const next = fn(text.slice(bom.length));
    if (next !== text.slice(bom.length)) e.after = bom + next;
  };
  const addLine = (rel, line) => change(rel, (t) => (t.split(/\r?\n/).includes(line) ? t : appendToBlock(t, "notes", "Notes", "", [line])));

  if (action === "profile") {
    const block = profileBlock(profileFields(p.fields));
    const e = open("AGENTS.md");
    if (block || e.before != null) change("AGENTS.md", (t) => withProfile(t, block));
  } else if (action === "pointer") {
    const file = p.agent === "claude" ? "CLAUDE.md" : p.agent === "gemini" ? "GEMINI.md" : null;
    if (!file) throw fail("invalid", "Pick Claude Code or Gemini.");
    const agents = open("AGENTS.md");
    const own = open(file);
    const old = own.before ?? "";
    const moved = p.move === true ? ownContent(old) : "";
    if (moved) {
      change("AGENTS.md", (t) => {
        const add = moved.split(/\r?\n/);
        return appendToBlock(t, `moved:${file}`, `Moved from ${file}`, "", add);
      });
    } else if (agents.before == null) agents.after = title;
    if (own.before == null || !isPointer(old)) {
      const nl = eolOf(old);
      const keep = globalBlocks(old).map((b) => nl + b + nl);
      own.after = `@AGENTS.md${nl}${keep.join("")}`;
    }
  } else if (action === "topic" || action === "link") {
    const topic = typeof p.topic === "string" ? p.topic : "";
    if (!TOPIC.test(topic) || topic.length > 60) throw fail("invalid", "A topic name is lowercase words joined by dashes.");
    const rel = `docs/agents/${topic}.md`;
    const link = `- [${topic}](${rel})`;
    // "link" lists a topic file that already exists, so agents know to read it.
    if (action === "link" && current(root, rel) == null) throw fail("invalid", `${rel} does not exist.`, { rel });
    change("AGENTS.md", (t) => (t.split(/\r?\n/).includes(link) ? t : appendToBlock(t, "topics", "Shared knowledge", "Read the topic file that matches your task.", [link])));
    if (action === "link") return edits;
    const file = open(rel);
    if (file.before != null) throw fail("exists", `${rel} already exists.`, { rel });
    if (p.text != null && typeof p.text !== "string") throw fail("invalid", "Text must be text.");
    if (Buffer.byteLength(p.text || "") > MAX_FIELD) throw fail("invalid", "The text is longer than 4 KB.");
    const name = topic.charAt(0).toUpperCase() + topic.slice(1).replaceAll("-", " ");
    const body = clean(p.text || "").replace(/\r\n/g, "\n").trim();
    file.after = `# ${name}\n${body ? "\n" + body + "\n" : ""}`;
  } else if (action === "promote" || action === "note") {
    const text = field(p.text, "The text");
    if (!text) throw fail("invalid", "Enter the text to add.");
    let dest = p.dest ?? (action === "note" ? "AGENTS.md" : null);
    if (action === "promote") {
      const item = promotableItems(home, project).find((x) => x.id === p.itemId);
      if (!item) throw fail("invalid", "That item is no longer there. Reload the page.");
    }
    if (dest !== "AGENTS.md" && !(typeof dest === "string" && DEST.test(dest))) throw fail("invalid", "Pick where the text goes.");
    if (dest !== "AGENTS.md" && open(dest).before == null) throw fail("invalid", `${dest} does not exist. Create the topic first.`);
    addLine(dest, "- " + text);
  } else if (action === "lines") {
    // Change or remove lines a finding points to. Each names the text it expects, so a file
    // that moved on since the page was read is refused, not edited in the wrong place.
    const list = Array.isArray(p.lines) ? p.lines : [];
    if (!list.length || list.length > 20) throw fail("invalid", "Name the lines to change.");
    const editable = lineFiles(home, root);
    const byFile = new Map();
    for (const it of list) {
      const ok = it && typeof it.rel === "string" && Number.isInteger(it.line) && it.line > 0 && typeof it.from === "string" && (it.to === null || typeof it.to === "string");
      if (!ok) throw fail("invalid", "Name each line by file, number and text.");
      if (!editable.has(it.rel)) throw fail("invalid", `${it.rel} can't be edited here.`, { rel: it.rel });
      if (it.to !== null && (/[\r\n]/.test(it.to) || Buffer.byteLength(it.to) > MAX_FIELD)) throw fail("invalid", "A line can't hold line breaks or more than 4 KB.");
      if (MARKER.test(it.from) || (it.to !== null && /<!--|-->/.test(it.to))) throw fail("invalid", "Lines with Mission Control markers can't be edited here.");
      const items = byFile.get(it.rel) || byFile.set(it.rel, []).get(it.rel);
      if (items.some((x) => x.line === it.line)) throw fail("invalid", "Each line can be changed once.");
      items.push(it);
    }
    for (const [rel, items] of byFile)
      change(rel, (t) => {
        const segs = segments(t);
        // Check every line against the file as it is, before changing any of them.
        const spans = items.map((it) => {
          const seg = segs[it.line - 1];
          if (seg === undefined || bare(seg) !== it.from) throw fail("conflict", `${rel} line ${it.line} changed since this page was read. Reload it.`, { rel });
          const n = it.to === null ? 1 + wrapped(segs, it.line - 1) : 1;
          if (segs.slice(it.line - 1, it.line - 1 + n).some((x) => MARKER.test(x))) throw fail("invalid", "Lines with Mission Control markers can't be edited here.");
          return { it, n };
        });
        for (const { it, n } of spans) if (items.some((o) => o !== it && o.line > it.line && o.line < it.line + n)) throw fail("invalid", `Line ${it.line} of ${rel} is removed with the lines under it, so they can't be changed too.`);
        // From the bottom up, so removing a line leaves the numbers above it as they were.
        for (const { it, n } of spans.sort((a, b) => b.it.line - a.it.line)) {
          const seg = segs[it.line - 1];
          if (it.to === null) segs.splice(it.line - 1, n);
          else segs[it.line - 1] = it.to + seg.slice(bare(seg).length);
        }
        return segs.join("");
      });
  } else throw fail("invalid", "Unknown action.");
  return edits;
}

function projectFor(home, id) {
  const project = getProject(home, id);
  let dir = false;
  try {
    dir = fs.statSync(project.path).isDirectory();
  } catch {}
  if (!dir) throw fail("not-dir", "The project folder is not there any more.");
  return project;
}

export function previewAction(home, { id, action, params } = {}) {
  const edits = build(home, projectFor(home, id), action, params);
  const files = edits.filter((e) => e.after !== e.before).map((e) => ({ rel: e.rel, created: e.before == null, before: e.before, after: e.after }));
  return { noop: !files.length, files, base: Object.fromEntries(edits.map((e) => [e.rel, hashOf(e.before)])) };
}

function loadChanges(home) {
  let text;
  try {
    text = fs.readFileSync(statePath(home), "utf8");
  } catch {
    return {};
  }
  try {
    return JSON.parse(text).changes || {};
  } catch {
    throw fail("invalid", "mission-project-changes.json can't be read.");
  }
}
const saveChanges = (home, changes) => writeJson(statePath(home), { v: 1, changes });

export function applyAction(home, { id, action, params, base } = {}) {
  const project = projectFor(home, id);
  // A personal item only goes into a shared file when the user says so.
  if (action === "promote" && params?.confirm !== true) {
    const item = promotableItems(home, project).find((x) => x.id === params?.itemId);
    if (item?.personal) throw fail("confirm-required", "This is from your personal memory. Confirm that it may go into a shared file.");
  }
  const given = base && typeof base === "object" ? base : {};
  // Compare before building: a changed file would otherwise show up as a different error.
  const lines = action === "lines" ? lineFiles(home, project.path) : new Set();
  for (const [rel, hash] of Object.entries(given)) {
    if (rel !== "AGENTS.md" && rel !== "CLAUDE.md" && rel !== "GEMINI.md" && !DEST.test(rel) && !lines.has(rel)) throw fail("conflict", "The files changed. Preview again.", { rel });
    refuseLinks(project.path, rel);
    if (hashOf(current(project.path, rel)) !== hash) throw fail("conflict", `${rel} changed since the preview.`, { rel });
  }
  const edits = build(home, project, action, params);
  const missing = edits.find((e) => !Object.hasOwn(given, e.rel));
  if (missing) throw fail("conflict", "The files changed. Preview again.", { rel: missing.rel });
  const changed = edits.filter((e) => e.after !== e.before);
  if (!changed.length) return { changeId: null, files: [] };

  const changes = loadChanges(home);
  const changeId = "c_" + randomBytes(8).toString("hex");
  writeAll(
    project.path,
    changed.map((e) => ({ rel: e.rel, from: e.before, to: e.after })),
    (dirs) => {
      changes[changeId] = { id: changeId, projectId: project.id, action, at: Date.now(), path: project.path, dirs, files: changed.map((e) => ({ rel: e.rel, before: e.before, afterHash: sha(e.after) })) };
      saveChanges(home, changes);
    },
  );
  appendRow(home, { id: changeId, kind: "project", action: "apply", source: "mission", ref: changeId, projectId: project.id, what: action });
  return { changeId, files: changed.map((e) => e.rel) };
}

// The files of a change as they are now, or the reason it can't be undone.
function undoPlan(change) {
  return change.files.map((f) => {
    refuseLinks(change.path, f.rel);
    const now = current(change.path, f.rel);
    if (hashOf(now) !== f.afterHash) throw fail("edited", `${f.rel} was edited since, so nothing was undone.`, { rel: f.rel });
    return { rel: f.rel, from: now, to: f.before };
  });
}

export function canUndoChange(home, changeId) {
  try {
    const change = loadChanges(home)[changeId];
    if (!change || change.undoneAt) return { canUndo: false, why: "Nothing recorded to undo." };
    undoPlan(change);
    return { canUndo: true, why: null };
  } catch (e) {
    return { canUndo: false, why: e.code === "edited" ? "Edited since." : e.message };
  }
}

export function undoAction(home = homedir(), changeId) {
  const changes = loadChanges(home);
  const change = typeof changeId === "string" && Object.hasOwn(changes, changeId) ? changes[changeId] : null;
  if (!change) throw fail("not-found", "That change is not recorded.");
  if (change.undoneAt) throw fail("not-found", "That change was already undone.");
  writeAll(change.path, undoPlan(change).reverse(), () => {
    change.undoneAt = Date.now();
    // Nothing left to restore: drop the stored content.
    for (const f of change.files) f.before = null;
    saveChanges(home, changes);
  });
  removeEmpty(change.path, change.dirs || []);
  appendRow(home, { kind: "project", action: "undo", source: "mission", ref: changeId, undoOf: changeId, projectId: change.projectId, what: change.action });
  return { ok: true };
}
