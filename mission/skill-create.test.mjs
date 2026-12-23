import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateSkill, renderSkillMd, createSkill } from "./skill-create.mjs";
import { frontmatter } from "./skills.mjs";
import { installedSkills, invalidateSkillCaches, skillHints } from "./hints-data.mjs";
import { createHandler } from "./server.mjs";

function withIsolatedHome(fn) {
  return async () => {
    const home = fs.mkdtempSync(join(tmpdir(), "mission-skill-create-"));
    const prevClaude = process.env.CLAUDE_CONFIG_DIR;
    const prevCodex = process.env.CODEX_HOME;
    delete process.env.CLAUDE_CONFIG_DIR;
    delete process.env.CODEX_HOME;
    invalidateSkillCaches();
    try {
      await fn(home);
    } finally {
      if (prevClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = prevClaude;
      if (prevCodex === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = prevCodex;
      invalidateSkillCaches();
      fs.rmSync(home, { recursive: true, force: true });
    }
  };
}

const VALID_INPUT = {
  name: "git-add-commit-push",
  description: "Run the git add, git commit, git push workflow only when asked.",
  body: "Run the repeated workflow.\n\n## Steps\n1. Run `git add <fill in arguments>`\n",
};

test("validateSkill accepts valid input and rejects invalid names, descriptions, and bodies", () => {
  assert.deepEqual(validateSkill(VALID_INPUT), { ok: true });

  // Invalid names
  for (const badName of [
    "",
    "a",
    "a".repeat(65),
    "../x",
    "a/b",
    "a\\b",
    "A B",
    "UpperCase",
    "con",
    "com1",
    "lpt9",
    "nul",
    "aux",
    "prn",
    "a--b",
    "-a",
    "a-",
    "bad\nname",
    "bad\u0000name",
  ]) {
    const res = validateSkill({ ...VALID_INPUT, name: badName });
    assert.equal(res.ok, false, `expected invalid name: ${JSON.stringify(badName)}`);
    assert.equal(res.field, "name");
  }

  // Invalid descriptions
  for (const badDesc of [
    "",
    "short",
    "a".repeat(601),
    "Line one\nLine two is not allowed",
    "Line one\rLine two is not allowed",
    "Has null\u0000control char here",
    "Has C1\u0085control char here",
    "Has line sep\u2028in description",
    "Has para sep\u2029in description",
  ]) {
    const res = validateSkill({ ...VALID_INPUT, description: badDesc });
    assert.equal(res.ok, false, `expected invalid description: ${JSON.stringify(badDesc)}`);
    assert.equal(res.field, "description");
  }

  // 600-char description is accepted
  assert.deepEqual(validateSkill({ ...VALID_INPUT, description: "d".repeat(600) }), { ok: true });

  // Invalid bodies: empty, oversize > 16 KB, load-time command execution syntax anywhere
  for (const badBody of [
    "",
    "   \n  ",
    "x".repeat(16 * 1024 + 1),
    "Run !`rm -rf /` now",
    "x !`id`",
    "```!\necho pwned\n```",
    "Intro\n  ```!bash\nid\n```",
    "- ```!",
    "> ```!",
    "run ```! id ```",
  ]) {
    const res = validateSkill({ ...VALID_INPUT, body: badBody });
    assert.equal(res.ok, false, `expected invalid body: ${badBody.slice(0, 40)}`);
    assert.equal(res.field, "body");
  }
});

test("renderSkillMd round-trips through skills.mjs frontmatter() with quotes, colons, and apostrophes", () => {
  const input = {
    name: "quote-colon-test",
    description: `Use "double quotes", 'apostrophes', and: colons: safely`,
    body: "## Steps\n1. Check things\n",
  };
  const md = renderSkillMd(input);
  const fm = frontmatter(md);
  assert.equal(fm.name, input.name);
  assert.equal(fm.description, input.description);
  assert.match(md, /## Steps/);
});

test(
  "createSkill writes SKILL.md, links existing host roots, skips missing hosts, and invalidates caches",
  withIsolatedHome(async (home) => {
    // Only .claude exists (without skills/ subdir yet); .codex does NOT exist
    fs.mkdirSync(join(home, ".claude"), { recursive: true });

    // Prime installedSkills cache before creation
    const before = installedSkills(home);
    assert.equal(before.some((s) => s.name === VALID_INPUT.name), false);

    const res = await createSkill(home, VALID_INPUT);
    assert.equal(res.name, VALID_INPUT.name);
    assert.equal(res.path, `~/.agents/skills/${VALID_INPUT.name}/SKILL.md`);
    assert.deepEqual(res.linked, ["claude"]);

    const canonicalFile = join(home, ".agents", "skills", VALID_INPUT.name, "SKILL.md");
    assert.equal(fs.existsSync(canonicalFile), true);
    const fm = frontmatter(fs.readFileSync(canonicalFile, "utf8"));
    assert.equal(fm.name, VALID_INPUT.name);
    assert.equal(fm.description, VALID_INPUT.description);

    // Claude link exists and resolves to canonical dir; .codex was NOT created
    const claudeLink = join(home, ".claude", "skills", VALID_INPUT.name);
    assert.equal(fs.lstatSync(claudeLink).isSymbolicLink(), true);
    assert.equal(fs.existsSync(join(claudeLink, "SKILL.md")), true);
    assert.equal(fs.existsSync(join(home, ".codex")), false);

    // Cache was invalidated so installedSkills immediately sees the new skill
    const after = installedSkills(home);
    assert.equal(after.some((s) => s.name === VALID_INPUT.name), true);
  }),
);

test(
  "createSkill links both claude and codex when both host folders exist and honours env overrides",
  withIsolatedHome(async (home) => {
    const customClaude = join(home, "custom-claude");
    const customCodex = join(home, "custom-codex");
    fs.mkdirSync(join(customClaude, "skills"), { recursive: true });
    fs.mkdirSync(join(customCodex, "skills"), { recursive: true });
    process.env.CLAUDE_CONFIG_DIR = customClaude;
    process.env.CODEX_HOME = customCodex;

    const res = await createSkill(home, VALID_INPUT);
    assert.deepEqual(res.linked, ["claude", "codex"]);
    assert.equal(fs.lstatSync(join(customClaude, "skills", VALID_INPUT.name)).isSymbolicLink(), true);
    assert.equal(fs.lstatSync(join(customCodex, "skills", VALID_INPUT.name)).isSymbolicLink(), true);
  }),
);

test(
  "createSkill refuses existing name in any root, .codex/skills/.system, or broken junction (409, nothing written)",
  withIsolatedHome(async (home) => {
    fs.mkdirSync(join(home, ".claude", "skills"), { recursive: true });
    fs.mkdirSync(join(home, ".codex", "skills", ".system", "sys-skill"), { recursive: true });

    // 1. Existing in .codex/skills/.system
    await assert.rejects(
      () => createSkill(home, { ...VALID_INPUT, name: "sys-skill" }),
      (err) => err?.code === "exists",
    );
    assert.equal(fs.existsSync(join(home, ".agents", "skills", "sys-skill")), false);

    // 2. Existing directory in .claude/skills
    fs.mkdirSync(join(home, ".claude", "skills", "taken-in-claude"), { recursive: true });
    await assert.rejects(
      () => createSkill(home, { ...VALID_INPUT, name: "taken-in-claude" }),
      (err) => err?.code === "exists",
    );
    assert.equal(fs.existsSync(join(home, ".agents", "skills", "taken-in-claude")), false);

    // 3. Broken junction/symlink in .claude/skills
    const ghostTarget = join(home, "does-not-exist-target");
    fs.mkdirSync(ghostTarget, { recursive: true });
    const brokenLink = join(home, ".claude", "skills", "broken-link-skill");
    fs.symlinkSync(ghostTarget, brokenLink, process.platform === "win32" ? "junction" : "dir");
    fs.rmdirSync(ghostTarget);
    assert.equal(fs.existsSync(brokenLink), false);
    assert.equal(fs.lstatSync(brokenLink).isSymbolicLink(), true);

    await assert.rejects(
      () => createSkill(home, { ...VALID_INPUT, name: "broken-link-skill" }),
      (err) => err?.code === "exists",
    );
    assert.equal(fs.existsSync(join(home, ".agents", "skills", "broken-link-skill")), false);
  }),
);

test(
  "createSkill rolls back all created files and links when a subsequent link fails",
  withIsolatedHome(async (home) => {
    fs.mkdirSync(join(home, ".claude"), { recursive: true });
    fs.mkdirSync(join(home, ".codex"), { recursive: true });

    let calls = 0;
    const failingSymlink = async (target, linkPath, type) => {
      calls++;
      if (calls === 1) {
        return fs.promises.symlink(target, linkPath, type);
      }
      const err = new Error("Simulated link failure");
      err.code = "EPERM";
      throw err;
    };

    await assert.rejects(
      () => createSkill(home, VALID_INPUT, { symlinkFn: failingSymlink }),
      (err) => err?.code === "io",
    );

    assert.equal(calls, 2);
    // Nothing left behind in .agents, .claude, or .codex
    assert.equal(fs.existsSync(join(home, ".agents", "skills", VALID_INPUT.name)), false);
    assert.equal(fs.existsSync(join(home, ".claude", "skills", VALID_INPUT.name)), false);
    assert.equal(fs.existsSync(join(home, ".claude", "skills")), false);
    assert.equal(fs.existsSync(join(home, ".codex", "skills", VALID_INPUT.name)), false);
    assert.equal(fs.existsSync(join(home, ".codex", "skills")), false);
  }),
);

test(
  "createSkill handles host skills root symlinked to agents/another root and skips broken host skills junction",
  withIsolatedHome(async (home) => {
    const linkType = process.platform === "win32" ? "junction" : "dir";

    // Case A: ~/.claude/skills -> ~/.agents/skills and ~/.codex/skills -> ~/.claude/skills
    const agentsSkills = join(home, ".agents", "skills");
    fs.mkdirSync(agentsSkills, { recursive: true });
    fs.mkdirSync(join(home, ".claude"), { recursive: true });
    fs.mkdirSync(join(home, ".codex"), { recursive: true });
    fs.symlinkSync(agentsSkills, join(home, ".claude", "skills"), linkType);
    fs.symlinkSync(join(home, ".claude", "skills"), join(home, ".codex", "skills"), linkType);

    const res = await createSkill(home, VALID_INPUT);
    assert.equal(res.name, VALID_INPUT.name);
    assert.deepEqual(res.linked, ["claude", "codex"]);
    assert.equal(fs.existsSync(join(agentsSkills, VALID_INPUT.name, "SKILL.md")), true);

    // Case B: broken host skills junction (lstat ok, realpath fails) -> skipped, not failed
    const home2 = fs.mkdtempSync(join(tmpdir(), "mission-skill-broken-host-"));
    try {
      fs.mkdirSync(join(home2, ".claude"), { recursive: true });
      fs.mkdirSync(join(home2, ".codex"), { recursive: true });
      const ghost = join(home2, "ghost-skills-dir");
      fs.mkdirSync(ghost, { recursive: true });
      fs.symlinkSync(ghost, join(home2, ".claude", "skills"), linkType);
      fs.rmdirSync(ghost);
      assert.equal(fs.lstatSync(join(home2, ".claude", "skills")).isSymbolicLink(), true);

      const res2 = await createSkill(home2, VALID_INPUT);
      assert.deepEqual(res2.linked, ["codex"]);
      assert.equal(fs.existsSync(join(home2, ".agents", "skills", VALID_INPUT.name, "SKILL.md")), true);
    } finally {
      fs.rmSync(home2, { recursive: true, force: true });
    }
  }),
);

test(
  "skillHints marks candidates with installed: true once the draft skill exists",
  withIsolatedHome(async (home) => {
    const projDir = join(home, ".claude", "projects", "demo");
    fs.mkdirSync(projDir, { recursive: true });
    const now = new Date().toISOString();
    const mkSession = (idx) => {
      const lines = [
        { timestamp: now, type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Bash", input: { command: "docker build ." } }] } },
        { timestamp: now, type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: "ok" }] } },
        { timestamp: now, type: "assistant", message: { content: [{ type: "tool_use", id: "2", name: "Bash", input: { command: "npm test" } }] } },
        { timestamp: now, type: "user", message: { content: [{ type: "tool_result", tool_use_id: "2", content: "ok" }] } },
        { timestamp: now, type: "assistant", message: { content: [{ type: "tool_use", id: "3", name: "Bash", input: { command: "git commit -m ok" } }] } },
        { timestamp: now, type: "user", message: { content: [{ type: "tool_result", tool_use_id: "3", content: "ok" }] } },
      ];
      fs.writeFileSync(join(projDir, `s${idx}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    };
    mkSession(1);
    mkSession(2);
    mkSession(3);

    const before = await skillHints(home, 30);
    const candBefore = before.candidates.find((c) => c.name === "docker-build-npm-test-git-commit");
    assert.ok(candBefore);
    assert.equal(candBefore.installed, undefined);

    await createSkill(home, { ...VALID_INPUT, name: "docker-build-npm-test-git-commit" });

    const after = await skillHints(home, 30);
    const candAfter = after.candidates.find((c) => c.name === "docker-build-npm-test-git-commit");
    assert.ok(candAfter);
    assert.equal(candAfter.installed, true);
  }),
);

test(
  "POST /skills/create through real HTTP server handler enforces 403, 413 (5 MB), 201, and 409",
  withIsolatedHome(async (home) => {
    fs.mkdirSync(join(home, ".claude"), { recursive: true });
    let boundHost = "";
    const server = http.createServer(createHandler({ host: () => boundHost, home }));
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    boundHost = `127.0.0.1:${port}`;
    const baseUrl = `http://${boundHost}`;

    const post = (body, headers = {}) =>
      new Promise((resolvePromise, reject) => {
        const req = http.request(
          `${baseUrl}/skills/create`,
          { method: "POST", headers },
          (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => {
              const text = Buffer.concat(chunks).toString("utf8");
              let json = null;
              try {
                json = JSON.parse(text);
              } catch {}
              resolvePromise({ status: res.statusCode, text, json });
            });
          },
        );
        req.on("error", reject);
        req.end(body);
      });

    try {
      const payload = JSON.stringify(VALID_INPUT);

      // 1. Cross-origin -> 403
      const rCross = await post(payload, {
        Host: boundHost,
        Origin: "http://evil.example",
        "Content-Type": "application/json",
      });
      assert.equal(rCross.status, 403);

      // 2. Missing Origin without sec-fetch-site: same-origin -> 403
      const rNoOrigin = await post(payload, {
        Host: boundHost,
        "Content-Type": "application/json",
      });
      assert.equal(rNoOrigin.status, 403);

      // 3. Oversize (5 MB) -> 413 JSON without ECONNRESET
      const huge = JSON.stringify({ ...VALID_INPUT, body: "x".repeat(5 * 1024 * 1024) });
      const rHuge = await post(huge, {
        Host: boundHost,
        Origin: baseUrl,
        "Content-Type": "application/json",
      });
      assert.equal(rHuge.status, 413);
      assert.equal(rHuge.json?.code, "too-large");

      // 4. Valid -> 201
      const rOk = await post(payload, {
        Host: boundHost,
        Origin: baseUrl,
        "Content-Type": "application/json",
      });
      assert.equal(rOk.status, 201);
      assert.equal(rOk.json?.name, VALID_INPUT.name);
      assert.deepEqual(rOk.json?.linked, ["claude"]);

      // 5. Repeat -> 409
      const rDup = await post(payload, {
        Host: boundHost,
        Origin: baseUrl,
        "Content-Type": "application/json",
      });
      assert.equal(rDup.status, 409);
      assert.equal(rDup.json?.code, "exists");
    } finally {
      await new Promise((r) => server.close(r));
    }
  }),
);
