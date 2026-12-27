// Safe local user-skill creation: validates input, renders YAML-safe SKILL.md,
// writes ~/.agents/skills/<name>/SKILL.md atomically, links into existing host
// skill roots (junctions on Windows, dir symlinks elsewhere), rolls back on
// partial failure, and invalidates Mission Control skill caches.
import fs from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { userRoots } from "./skills.mjs";
import { invalidateSkillCaches } from "./hints-data.mjs";
import { appendRow } from "./ledger.mjs";

const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const RESERVED_WIN_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const INLINE_EXEC_RE = /!`/;
const FENCED_EXEC_RE = /```\s*!/;

const MIN_NAME_LEN = 2;
const MAX_NAME_LEN = 64;
const MIN_DESC_LEN = 10;
const MAX_DESC_LEN = 600;
const MAX_BODY_BYTES = 16 * 1024;

function skillError(code, message, field) {
  const err = new Error(message);
  err.code = code;
  if (field) err.field = field;
  return err;
}

export function validateSkill(input) {
  if (!input || typeof input !== "object") {
    return { ok: false, field: "name", error: "Invalid skill payload" };
  }

  const { name, description, body } = input;

  if (typeof name !== "string" || !name) {
    return { ok: false, field: "name", error: "Skill name is required" };
  }
  if (CONTROL_CHARS_RE.test(name)) {
    return { ok: false, field: "name", error: "Skill name cannot contain control characters" };
  }
  if (name.length < MIN_NAME_LEN || name.length > MAX_NAME_LEN) {
    return { ok: false, field: "name", error: `Skill name must be ${MIN_NAME_LEN}–${MAX_NAME_LEN} characters` };
  }
  if (!NAME_RE.test(name)) {
    return {
      ok: false,
      field: "name",
      error: "Skill name must use lowercase letters, numbers, and single hyphens (no leading, trailing, or repeated hyphens)",
    };
  }
  if (RESERVED_WIN_RE.test(name)) {
    return { ok: false, field: "name", error: "Skill name uses a reserved device name" };
  }

  if (typeof description !== "string" || !description.trim()) {
    return { ok: false, field: "description", error: "Description is required" };
  }
  if (CONTROL_CHARS_RE.test(description)) {
    return { ok: false, field: "description", error: "Description must be a single line without control characters" };
  }
  const trimmedDesc = description.trim();
  if (description.length > MAX_DESC_LEN || trimmedDesc.length > MAX_DESC_LEN) {
    return { ok: false, field: "description", error: `Description must be at most ${MAX_DESC_LEN} characters` };
  }
  if (trimmedDesc.length < MIN_DESC_LEN) {
    return { ok: false, field: "description", error: `Description must be at least ${MIN_DESC_LEN} characters` };
  }

  if (typeof body !== "string" || !body.trim()) {
    return { ok: false, field: "body", error: "Body is required" };
  }
  if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
    return { ok: false, field: "body", error: "Body must be 16 KB or smaller" };
  }
  if (INLINE_EXEC_RE.test(body) || FENCED_EXEC_RE.test(body)) {
    return { ok: false, field: "body", error: "Body cannot contain load-time command execution syntax" };
  }

  return { ok: true };
}

function yamlSingleQuote(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

export function renderSkillMd({ name, description, body }) {
  const cleanDesc = String(description).trim();
  const cleanBody = String(body).replace(/\r\n/g, "\n").trimEnd();
  return `---\nname: ${yamlSingleQuote(name)}\ndescription: ${yamlSingleQuote(cleanDesc)}\n---\n\n${cleanBody}\n`;
}

function assertContained(rootDir, name, platform) {
  const resolvedRoot = resolve(rootDir);
  const resolvedTarget = resolve(rootDir, name);
  const norm = (p) => (platform === "win32" ? p.toLowerCase() : p);
  if (
    !norm(resolvedTarget).startsWith(norm(resolvedRoot) + sep) ||
    norm(dirname(resolvedTarget)) !== norm(resolvedRoot)
  ) {
    throw skillError("invalid", "Skill path escapes root directory", "name");
  }
  return resolvedTarget;
}

async function existsViaLstat(targetPath) {
  try {
    await fs.promises.lstat(targetPath);
    return true;
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return false;
    throw skillError("io", `Could not inspect ${targetPath}: ${err?.message || "I/O error"}`);
  }
}

async function isExistingDir(dirPath) {
  try {
    const st = await fs.promises.stat(dirPath);
    return st.isDirectory();
  } catch {
    return false;
  }
}

async function realPathKey(targetPath, platform) {
  try {
    const rp = await fs.promises.realpath(targetPath);
    return platform === "win32" ? rp.toLowerCase() : rp;
  } catch {
    return null;
  }
}

async function removeLinkNonRecursive(linkPath, platform) {
  try {
    await fs.promises.unlink(linkPath);
  } catch (err) {
    if (platform === "win32") {
      try {
        await fs.promises.rmdir(linkPath);
      } catch {}
    }
  }
}

export async function createSkill(home = homedir(), input = {}, opts = {}) {
  const platform = opts.platform || process.platform;
  const symlinkImpl = opts.symlinkFn || fs.promises.symlink;

  const v = validateSkill(input);
  if (!v.ok) {
    throw skillError("invalid", v.error, v.field);
  }

  const name = input.name;
  const roots = userRoots(home);
  const agentsRoot = roots.find((r) => r.id === "agents")?.dir || join(home, ".agents", "skills");
  const claudeRoot = roots.find((r) => r.id === "claude") || null;
  const codexRoot = roots.find((r) => r.id === "codex") || null;

  // Check every user root plus .codex/skills/.system via lstat (catches broken junctions too)
  const checkDirs = roots.map((r) => r.dir);
  if (codexRoot) {
    checkDirs.push(join(codexRoot.dir, ".system"));
  }
  for (const dir of checkDirs) {
    const target = assertContained(dir, name, platform);
    if (await existsViaLstat(target)) {
      throw skillError("exists", `Skill "${name}" already exists`);
    }
  }

  const skillDir = assertContained(agentsRoot, name, platform);
  const skillFile = join(skillDir, "SKILL.md");
  const content = renderSkillMd({ name, description: input.description, body: input.body });

  const createdLinks = [];
  const createdHostSkillsDirs = [];
  let createdSkillFile = null;
  let createdSkillDir = null;
  const linked = [];

  try {
    await fs.promises.mkdir(agentsRoot, { recursive: true });
    try {
      await fs.promises.mkdir(skillDir);
    } catch (err) {
      if (err?.code === "EEXIST") {
        throw skillError("exists", `Skill "${name}" already exists`);
      }
      throw skillError("io", `Could not create skill directory: ${err?.message || "I/O error"}`);
    }
    createdSkillDir = skillDir;

    try {
      await fs.promises.writeFile(skillFile, content, { encoding: "utf8", flag: "wx" });
    } catch (err) {
      if (err?.code === "EEXIST") {
        throw skillError("exists", `Skill "${name}" already exists`);
      }
      throw skillError("io", `Could not write SKILL.md: ${err?.message || "I/O error"}`);
    }
    createdSkillFile = skillFile;

    const hostRoots = [claudeRoot, codexRoot].filter(Boolean);
    const linkType = platform === "win32" ? "junction" : "dir";
    const seenRealRoots = new Set();
    const agentsReal = await realPathKey(agentsRoot, platform);
    if (agentsReal) seenRealRoots.add(agentsReal);

    for (const root of hostRoots) {
      const hostFolder = dirname(root.dir);
      if (!(await isExistingDir(hostFolder))) continue;

      let rootExists = false;
      try {
        await fs.promises.lstat(root.dir);
        rootExists = true;
      } catch (err) {
        if (err?.code !== "ENOENT" && err?.code !== "ENOTDIR") {
          throw skillError("io", `Could not inspect ${root.dir}: ${err?.message || "I/O error"}`);
        }
      }

      if (rootExists) {
        const rootReal = await realPathKey(root.dir, platform);
        if (!rootReal || !(await isExistingDir(root.dir))) {
          // Broken host skills junction/symlink or non-directory: skip this host.
          continue;
        }
        if (seenRealRoots.has(rootReal)) {
          // Host skills root resolves to an already-populated root (e.g. ~/.agents/skills).
          linked.push(root.id);
          continue;
        }
        seenRealRoots.add(rootReal);
      } else {
        await fs.promises.mkdir(root.dir);
        createdHostSkillsDirs.push(root.dir);
        const rootReal = await realPathKey(root.dir, platform);
        if (rootReal) seenRealRoots.add(rootReal);
      }

      const linkPath = assertContained(root.dir, name, platform);
      await symlinkImpl(skillDir, linkPath, linkType);
      createdLinks.push(linkPath);
      linked.push(root.id);
    }
  } catch (err) {
    // Roll back only what this call created; never recurse through links/junctions
    for (const lp of createdLinks.reverse()) {
      await removeLinkNonRecursive(lp, platform);
    }
    for (const hd of createdHostSkillsDirs.reverse()) {
      try {
        await fs.promises.rmdir(hd);
      } catch {}
    }
    if (createdSkillFile) {
      try {
        await fs.promises.unlink(createdSkillFile);
      } catch {}
    }
    if (createdSkillDir) {
      try {
        await fs.promises.rmdir(createdSkillDir);
      } catch {}
    }

    if (err?.code === "invalid" || err?.code === "exists" || err?.code === "io") {
      throw err;
    }
    if (err?.code === "EEXIST") {
      throw skillError("exists", `Skill "${name}" already exists`);
    }
    throw skillError("io", `Failed to create skill: ${err?.message || "I/O error"}`);
  }

  invalidateSkillCaches();
  const row = appendRow(home, { kind: "skill", action: "create", source: "mission", ref: name, skill: name, hosts: linked });

  return {
    name,
    path: `~/.agents/skills/${name}/SKILL.md`,
    linked,
    changeId: row?.id ?? null,
  };
}
