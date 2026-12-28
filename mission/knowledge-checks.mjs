// Findings about a project's knowledge files: repeated or conflicting instructions, paths
// and scripts that no longer exist, files that should only point at AGENTS.md, and gaps
// seen in the project's recent sessions.
import fs from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { createHash } from "node:crypto";
import { discoverSessions, scanLogFile } from "./hints-data.mjs";
import { actionCommands } from "./hints.mjs";
import { redact } from "./sources.mjs";
import { correctionThemes } from "./corrections.mjs";
import { loadSettings } from "./settings.mjs";
import { packageInfo } from "./project-detect.mjs";
import { isInside, posix, readText, realpath, ownContent, isPointer, walk, logCwd } from "./knowledge.mjs";

const SEVERITY = { high: 0, medium: 1, low: 2 };
const DAY = 86400e3;
const excerpt = (s) => redact(String(s).replace(/\s+/g, " ").trim(), 200);
export function finding(type, severity, title, detail, refs, extra = {}) {
  const id = createHash("sha256").update(JSON.stringify([type, title, refs.map((r) => [r.rel, r.line])])).digest("hex").slice(0, 12);
  return { id, type, severity, title, detail, refs, ...extra };
}
export const sortFindings = (list) => list.sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity]);

const TEXT_KINDS = new Set(["instructions", "rules", "import", "topic", "memory"]);
const lines = (f) => f.text.replace(/^\uFEFF/, "").split(/\r?\n/);

// A nested AGENTS.md is read for its own folder only, not alongside the root files.
const nested = (f) => f.scope === "repo" && /\/AGENTS\.md$/.test(f.rel);

// ---- duplicates ----
const normalize = (l) =>
  l
    .trim()
    .replace(/^(?:[-*+]|\d+\.)\s+/, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
function duplicates(files) {
  const seen = new Map(); // normalized line -> Map(file -> line number)
  for (const f of files) {
    if (!TEXT_KINDS.has(f.kind)) continue;
    lines(f).forEach((raw, i) => {
      if (/^\s*(#|<!--|@|```|\|[-: |]+\|)/.test(raw)) return;
      const n = normalize(raw);
      if (n.length < 30) return;
      if (!seen.has(n)) seen.set(n, new Map());
      if (!seen.get(n).has(f)) seen.get(n).set(f, i + 1);
    });
  }
  const groups = new Map(); // set of files -> repeated lines
  for (const where of seen.values()) {
    if (where.size < 2) continue;
    const key = [...where.keys()].map((f) => f.rel).join("\0");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(where);
  }
  const out = [];
  for (const list of groups.values()) {
    const involved = [...list[0].keys()];
    // Repeats among the user's own files are not this project's business.
    if (involved.every((f) => f.scope === "user")) continue;
    const together = involved.some((a, i) => involved.slice(i + 1).some((b) => !nested(a) && !nested(b) && a.agents.some((x) => b.agents.includes(x))));
    const refs = list.slice(0, 5).flatMap((where) => [...where].map(([f, line]) => ({ rel: f.rel, line, text: excerpt(lines(f)[line - 1]), raw: lines(f)[line - 1] })));
    out.push(
      finding(
        "duplicate",
        together ? "medium" : "low",
        `${list.length} repeated line${list.length > 1 ? "s" : ""} in ${involved.map((f) => f.rel).join(" and ")}`,
        together ? "The same agent loads these lines more than once." : "Different agents read separate copies: keep it once in AGENTS.md.",
        refs,
      ),
    );
  }
  return out;
}

// ---- contradictions ----
const PM = /(?:\b(?:use|uses|using|prefer)\s+|\bpackage manager(?:\s+is)?\s*[:*]*\s*)[`*]*(npm|pnpm|yarn|bun)\b(?!-|\.\w)/i;
function contradictions(files) {
  const named = []; // { pm, f, line, text }
  const always = new Map(),
    never = new Map();
  for (const f of files) {
    if (!TEXT_KINDS.has(f.kind)) continue;
    lines(f).forEach((raw, i) => {
      const m = PM.exec(raw);
      if (m && !/\b(not|never|don'?t|avoid|instead of)\b[^.]*$/i.test(raw.slice(0, m.index + m[0].length - m[1].length))) named.push({ pm: m[1].toLowerCase(), f, line: i + 1, text: raw });
      const w = /\b(always|never)\s+([^.;:!?]{4,80})/i.exec(raw);
      if (w) {
        const x = w[2].toLowerCase().replace(/[`*_"']/g, "").replace(/\s+/g, " ").trim();
        (w[1].toLowerCase() === "always" ? always : never).set(x, { f, line: i + 1, text: raw });
      }
    });
  }
  const ref = (h) => ({ rel: h.f.rel, line: h.line, text: excerpt(h.text), raw: h.text });
  const out = [];
  const pairs = named
    .filter((a) => !nested(a.f))
    .flatMap((a, i, list) => list.slice(i + 1).filter((b) => b.pm !== a.pm && b.f !== a.f).map((b) => [a, b]));
  // High only between files of the same scope; the user's default differing from the project's is low.
  const pair = pairs.find(([a, b]) => a.f.scope === b.f.scope) || pairs[0];
  if (pair) {
    const [a, b] = pair;
    const same = a.f.scope === b.f.scope;
    out.push(
      finding(
        "contradiction",
        same ? "high" : "low",
        `Different package managers: ${a.pm}, ${b.pm}`,
        same ? "Files tell agents to use different package managers. Keep one." : "Your own instructions and this project's name different package managers.",
        [ref(a), ref(b)],
      ),
    );
  }
  for (const [x, a] of always) {
    const n = never.get(x);
    if (n) out.push(finding("contradiction", "high", `"always" and "never" for: ${excerpt(x)}`, "One line says to always do this and another says never.", [ref(a), ref(n)]));
  }
  return out;
}

// ---- stale paths and scripts (repository files only) ----
const KNOWN_EXT = /\.(?:md|mdc|mjs|cjs|jsx?|tsx?|json|ya?ml|toml|py|rs|go|cs|csproj|sln|java|kt|dart|sh|ps1|css|scss|html|sql|txt|lock|xml|gradle)$/i;
function spans(f) {
  const out = [];
  let fence = false;
  lines(f).forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) return void (fence = !fence);
    if (fence) return void out.push({ line: i + 1, code: raw.trim(), raw, block: true });
    for (const m of raw.matchAll(/`([^`\n]+)`/g)) out.push({ line: i + 1, code: m[1].trim(), raw });
    for (const m of raw.matchAll(/\]\(([^)\s]+)\)/g)) out.push({ line: i + 1, code: m[1].trim(), raw, link: true });
  });
  return out;
}

// Placeholders such as `EB-xxxx/` or `yyyyMMddHHmm_Name.cs`, not real paths.
const PLACEHOLDER = /x{3,}|X{3,}|y{4}|Y{4}|N{3,}|\bfoo\b|\bbar\b|your[-_]|<|>/;
// `.cs`, `.git/HEAD`: an extension alone, or git's own folder.
const NOT_A_PATH = /^\.[A-Za-z0-9]+$|^\.git(?:\/|$)/;
// `migrationBuilder.Sql`: code, since file extensions are written in one case.
const mixedExt = (p) => {
  const ext = /\.([A-Za-z0-9]+)$/.exec(p)?.[1];
  return !!ext && ext !== ext.toLowerCase() && ext !== ext.toUpperCase();
};

function stalePaths(root, repoFiles) {
  let tree = null;
  // Every file and folder up to 6 levels down, as lowercase paths relative to the root.
  const index = () => {
    if (tree) return tree;
    const names = new Set();
    const paths = new Set();
    for (const abs of walk(root, () => true, 6, [], 20000)) {
      const parts = posix(relative(root, abs)).split("/");
      names.add(parts[parts.length - 1].toLowerCase());
      for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join("/"));
    }
    const all = [...paths];
    return (tree = { names, all, paths: all.map((p) => p.toLowerCase()) });
  };
  const anywhere = (name) => index().names.has(name.toLowerCase());
  // In a folder of several repositories, `src/Host/` usually means one of them.
  const below = (rel) => {
    const tail = "/" + rel.toLowerCase();
    return index().paths.some((p) => p.endsWith(tail));
  };
  // Where a missing file or folder may have gone: up to 3 paths with the same name.
  const moved = (rel) => {
    const name = rel.split("/").pop().toLowerCase();
    // Not from hidden folders (.tmp-*, .git), unless the path named one itself.
    const hidden = (p) => !rel.startsWith(".") && p.split("/").some((x) => x.startsWith("."));
    return index().all.filter((p, i) => index().paths[i].split("/").pop() === name && !hidden(p)).slice(0, 3);
  };
  const out = [];
  for (const f of repoFiles) {
    const seen = new Set();
    for (const s of spans(f)) {
      if (s.block) continue;
      const p = s.code.replace(/#.*$/, "").replace(/:\d+(?:[-:]\d+)?$/, "");
      if (!p || seen.has(p) || /[\s*?{}<>[\]$%|=,;()'"]|:\/\/|^[~/@\\#-]|^[A-Za-z]:|^mailto:|\.\.\.|…/.test(p)) continue;
      if (PLACEHOLDER.test(p) || NOT_A_PATH.test(p.replace(/^\.\//, "")) || mixedExt(p)) continue;
      const slash = p.includes("/");
      const known = KNOWN_EXT.test(p);
      if (!slash && !known) continue;
      const clean = p.replace(/^\.\//, "").replace(/\/$/, "");
      const bases = [dirname(f.abs), root];
      if (bases.some((b) => fs.existsSync(join(b, clean)))) continue;
      // "and/or", branch names, "owner/repo": only flag what looks like a file or folder here.
      if (slash && !known && !p.endsWith("/") && !s.link && !bases.some((b) => fs.existsSync(join(b, clean.split("/")[0])))) continue;
      // A bare file name may live anywhere in the project.
      if (!slash && (!clean || anywhere(clean))) continue;
      if (slash && below(clean)) continue;
      seen.add(p);
      const suggest = moved(clean);
      out.push(finding("stale-path", "medium", `Missing path: ${p}`, `${f.rel} mentions a file or folder that does not exist.`, [{ rel: f.rel, line: s.line, text: excerpt(s.raw), raw: s.raw }], { path: p, ...(suggest.length ? { suggest } : {}) }));
    }
  }
  return out;
}

const PM_BUILTINS = new Set(
  "add audit bin cache ci config create dedupe deploy dlx env exec fetch global help import info init install i link list ls login logout outdated pack patch pm prune publish rebuild remove rm run setup set store unlink up update upgrade version why workspace workspaces x node self-update approve-builds licenses".split(" "),
);
function staleCommands(root, repoFiles) {
  const scripts = new Set();
  const packages = walk(root, (n) => n === "package.json", 3, [], 100);
  if (!packages.length) return [];
  for (const p of packages) for (const k of Object.keys(packageInfo(dirname(p))?.scripts || {})) scripts.add(k);
  const out = [];
  for (const f of repoFiles) {
    const seen = new Set();
    for (const s of spans(f)) {
      if (s.link) continue;
      for (const m of s.code.matchAll(/(?:^|&&|;|\|)\s*(?:\$\s+)?(npm run|pnpm run|pnpm|yarn run|yarn|bun run|bun)\s+([A-Za-z][\w:.-]*)/g)) {
        const [, tool, script] = m;
        if (!tool.includes(" ") && (PM_BUILTINS.has(script) || (tool === "bun" && (script === "test" || script === "build" || script.includes("."))))) continue;
        // `pnpm tsc` runs an installed binary.
        if (!tool.includes(" ") && fs.existsSync(join(root, "node_modules/.bin", script))) continue;
        if (scripts.has(script) || seen.has(script)) continue;
        seen.add(script);
        out.push(finding("stale-command", "high", `Missing script: ${tool} ${script}`, `No package.json here has a "${script}" script.`, [{ rel: f.rel, line: s.line, text: excerpt(s.raw), raw: s.raw }]));
      }
    }
  }
  return out;
}

function pointerFindings(files) {
  if (!files.some((f) => f.rel === "AGENTS.md" && f.scope === "repo")) return [];
  const out = [];
  for (const [agent, rel] of [["claude", "CLAUDE.md"], ["gemini", "GEMINI.md"]]) {
    const f = files.find((x) => x.rel === rel && x.scope === "repo");
    if (!f || isPointer(f.text) || !ownContent(f.text)) continue;
    out.push(
      finding("pointer", "low", `${rel} has its own instructions`, `Move them into AGENTS.md and make ${rel} point to it, so every agent reads the same text.`, [{ rel }], {
        fix: { action: "pointer", params: { agent, move: true } },
      }),
    );
  }
  return out;
}

// The checks that need no session logs.
export function staticFindings(root, files) {
  root = realpath(root);
  const repo = files.filter((f) => f.scope === "repo" && f.kind !== "mcp");
  return sortFindings([...contradictions(files), ...staleCommands(root, repo), ...stalePaths(root, repo), ...duplicates(files), ...pointerFindings(files)]);
}

// ---- gaps: what recent sessions kept having to find out ----
const READ_TOOLS = new Set(["Read", "read_file"]);
const EXPECTED_FAIL = /^(grep|rg|findstr|test|ls|diff|\[)\b/;
function normalizeCommand(cmd, root, home) {
  let c = String(cmd).replace(/\s+/g, " ").trim();
  c = c.replace(/^cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*/, "");
  for (const [path, to] of [[root, "."], [home, "~"]]) for (const p of [path, posix(path)]) c = c.replaceAll(p, to);
  return redact(c.replaceAll("`", "'"), 160);
}

// Whether all that is left unread is a last line that is still being written.
function unfinishedLine(path, offset, size) {
  const length = size - offset;
  if (length <= 0 || length > 4 * 1024 * 1024) return false;
  let fd;
  try {
    fd = fs.openSync(path, "r");
    const buf = Buffer.alloc(length);
    return !buf.subarray(0, fs.readSync(fd, buf, 0, length, offset)).includes(10);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export async function gapFindings(home, root, files, { days = 30, now = Date.now(), maxBytes = 64 * 1024 * 1024 } = {}) {
  root = realpath(root);
  const since = now - days * DAY;
  const settings = loadSettings(home);
  const budget = { remaining: maxBytes };
  const reads = new Map(); // rel -> Set(session)
  const fails = new Map(); // command -> Set(session)
  const messages = [];
  let sessions = 0;
  let complete = true;
  const mine = (cwd) => !!cwd && isInside(root, realpath(cwd));
  const put = (map, key, value) => (map.get(key) || map.set(key, new Set()).get(key)).add(value);

  for (const s of discoverSessions(home, since)) {
    // Logs name their folder at the top: skip other projects without reading on.
    const head = logCwd(s);
    if (head && !mine(head)) continue;
    let main;
    try {
      main = await scanLogFile(s.path, s.size, budget);
    } catch {
      continue;
    }
    if (main.truncated && !unfinishedLine(s.path, main.offset, s.size)) complete = false;
    const cwd = main.cwd || head;
    if (!mine(cwd)) continue;
    sessions++;
    for (const a of main.actions.slice(0, 10)) {
      const path = a.input?.file_path || a.input?.path;
      if (!READ_TOOLS.has(a.tool) || typeof path !== "string") continue;
      const abs = realpath(resolve(cwd, path));
      if (isInside(root, abs) && readText(abs, 4 * 1024 * 1024)) put(reads, posix(relative(root, abs)), s.key);
    }
    for (const a of main.actions) {
      if (a.ok !== false) continue;
      const cmd = actionCommands(a)[0];
      if (!cmd) continue;
      const c = normalizeCommand(cmd, root, home);
      if (c && !EXPECTED_FAIL.test(c)) put(fails, c, s.key);
    }
    if (settings.readMessages) for (const m of main.corrections) messages.push({ session: s.key, cwd, host: s.source, t: m.t, text: m.text });
    await new Promise((r) => setImmediate(r));
  }

  const all = files.map((f) => f.text).join("\n");
  const note = (text) => ({ fix: { action: "note", params: { text } } });
  const out = [];
  const known = new Set(files.map((f) => f.rel));
  const ranked = (map, min) => [...map].filter(([, set]) => set.size >= min).sort((a, b) => b[1].size - a[1].size);
  for (const [rel, set] of ranked(reads, 3).filter(([rel]) => !known.has(rel) && !all.includes(rel) && !all.includes(rel.split("/").pop())).slice(0, 5))
    out.push(
      finding("gap", "low", `${rel} is read early in ${set.size} sessions`, "No knowledge file mentions it, so agents have to find it again each time.", [{ rel }], {
        sessions: set.size,
        ...note(`Key file: \`${rel}\` (read early in most sessions).`),
      }),
    );
  for (const [cmd, set] of ranked(fails, 2).filter(([cmd]) => !all.includes(cmd)).slice(0, 5))
    out.push(
      finding("gap", "medium", `Command fails in ${set.size} sessions: ${cmd}`, "Add what to run instead, so agents stop repeating it.", [], {
        sessions: set.size,
        ...note(`Known failing command: \`${cmd}\` (failed in ${set.size} sessions).`),
      }),
    );
  for (const t of correctionThemes(messages, { limit: 5 })) {
    const rule = redact(t.rule, 300);
    if (!rule || all.includes(rule)) continue;
    out.push(
      finding("gap", "medium", `Repeated correction: ${rule}`, "You corrected agents about this in more than one session, and no knowledge file says it.", t.quotes.slice(0, 2).map((q) => ({ rel: "session", text: excerpt(q.text) })), {
        sessions: t.sessions,
        ...note(rule),
      }),
    );
  }
  return { findings: sortFindings(out), scan: { complete, sessions } };
}
