import test from "node:test";
import assert from "node:assert/strict";
import { actionSteps, stepProgram, refineCandidates, coveringSkill, candidates, skillDraft } from "./hints.mjs";
import { skillIdeasSummary, buildSkillIdeasPrompt, parseSkillIdeas } from "./ai-hints.mjs";
import { validateSkill } from "./skill-create.mjs";

const cand = (steps, sessions = 3, occurrences = sessions) => ({
  id: "cand:" + steps.join("->"),
  steps,
  sessions,
  occurrences,
  examples: [],
  name: steps.join("-").replace(/[^a-z0-9]+/gi, "-").toLowerCase(),
  draft: skillDraft({ steps }),
});

test("actionSteps reads shell commands, skills, subagents and connectors without arguments", () => {
  assert.deepEqual(actionSteps({ tool: "Bash", input: { command: "git commit -m 'secret msg' && dotnet test x.sln" } }), ["git commit", "dotnet test"]);
  assert.deepEqual(actionSteps({ tool: "Skill", input: { skill: "anthropic-skills:docx", args: "private" } }), ["skill docx"]);
  assert.deepEqual(actionSteps({ tool: "Agent", input: { subagent_type: "Explore", prompt: "secret" } }), ["agent Explore"]);
  assert.deepEqual(actionSteps({ tool: "mcp__claude_ai_Atlassian__getJiraIssue", input: { issueIdOrKey: "EB-1" } }), ["mcp atlassian/getJiraIssue"]);
  assert.deepEqual(actionSteps({ tool: "mcp__t3-code__send_to_user", input: {} }), []);
  assert.deepEqual(actionSteps({ tool: "mcp__ccd-turn__update_plan", input: {} }), []);
  assert.deepEqual(actionSteps({ tool: "mcp__a8b900c2-8d77-45a9-97c3-720c3ea81ddb__addCommentToJiraIssue" }), ["mcp connector/addCommentToJiraIssue"]);
  assert.deepEqual(actionSteps({ tool: "Read", input: { file_path: "/x" } }), []);
  assert.deepEqual(actionSteps({ tool: "Skill", input: { skill: "bad name; rm -rf" } }), []);
});

test("stepProgram groups by tool", () => {
  assert.equal(stepProgram("git add"), "git");
  assert.equal(stepProgram("npx tsc"), "node");
  assert.equal(stepProgram("npm test"), "node");
  assert.equal(stepProgram("skill ebinaa-ticket"), "skill:ebinaa-ticket");
  assert.equal(stepProgram("mcp atlassian/getJiraIssue"), "mcp:atlassian");
});

test("refineCandidates drops git-only and single-tool, merges near-duplicates, and reports counts", () => {
  const r = refineCandidates([
    cand(["git add", "git commit", "git push"], 10),
    cand(["dotnet restore", "dotnet build", "dotnet test"], 8),
    cand(["dotnet build", "dotnet test", "git commit"], 7), // one tool plus git
    cand(["docker build", "npm test", "git add"], 6),
    cand(["docker build", "npm test", "git push"], 5), // 2 of 3 shared -> merged
    cand(["skill ebinaa-ticket", "git worktree", "gh pr"], 4),
    cand(["mcp claude-browser/find", "mcp claude-browser/computer", "git add"], 4), // browser clicks plus git
    cand(["git commit", "git push", "mcp connector/addCommentToJiraIssue"], 3), // git plus a connector: kept
  ]);
  assert.deepEqual(
    r.candidates.map((c) => c.steps),
    [
      ["docker build", "npm test", "git add"],
      ["skill ebinaa-ticket", "git worktree", "gh pr"],
      ["git commit", "git push", "mcp connector/addCommentToJiraIssue"],
    ],
  );
  assert.equal(r.candidates[0].variants, 1);
  assert.deepEqual(r.hidden, { versionControl: 1, singleTool: 3, merged: 1 });
  assert.deepEqual(r.covered, []);
});

test("refineCandidates hides suggestions an installed skill already describes, but not exact-name installs", () => {
  const installed = [
    { name: "ebinaa-build", description: "Build, test, or add an EF migration. Use before running dotnet restore/build/test." },
    { name: "docker-build-npm-test-git-commit", description: "Unrelated text" },
  ];
  const r = refineCandidates([cand(["dotnet build", "skill ebinaa-build", "dotnet test"], 5), cand(["docker build", "npm test", "git commit"], 4)], installed);
  assert.equal(r.covered.length, 1);
  assert.equal(r.covered[0].coveredBy, "ebinaa-build");
  assert.equal(r.candidates.length, 1);
  assert.equal(r.candidates[0].draft.name, "docker-build-npm-test-git-commit");
});

test("coveringSkill needs most steps to match", () => {
  const skills = [{ name: "jira-flow", description: "Read the Jira issue and open a worktree" }];
  assert.equal(coveringSkill(["mcp atlassian/getJiraIssue", "git worktree", "dotnet build"], skills), null);
  assert.equal(coveringSkill(["mcp atlassian/getJiraIssue", "git worktree"], skills), "jira-flow");
});

test("candidates mines mixed steps, and drafts readable instructions", () => {
  const steps = ["mcp atlassian/getJiraIssue", "skill ebinaa-ticket", "dotnet build"];
  const res = candidates(["a", "b", "c"].map((key) => ({ key, verbs: steps })));
  assert.equal(res.length, 1);
  const d = res[0].draft;
  assert.match(d.body, /Call `getJiraIssue` from the `atlassian` connector/);
  assert.match(d.body, /Use the `ebinaa-ticket` skill/);
  assert.match(d.body, /Run `dotnet build <fill in arguments>`/);
  assert.ok(validateSkill(d).ok);
});

test("AI skill ideas: summary keeps only safe step names; prompt fences data; parser validates and drops installed", () => {
  const summary = skillIdeasSummary(
    [
      { steps: ["git add", "dotnet test"], sessions: 3, occurrences: 9, examples: [{ title: "SECRET TITLE" }] },
      { steps: ["git add", "rm -rf /home/me; echo $TOKEN"], sessions: 3, occurrences: 3 },
    ],
    [{ name: "ebinaa-build", description: "Build things" }],
  );
  assert.deepEqual(summary.patterns, [{ steps: ["git add", "dotnet test"], sessions: 3, occurrences: 9 }]);
  assert.doesNotMatch(JSON.stringify(summary), /SECRET|TOKEN/);
  assert.match(buildSkillIdeasPrompt(summary), /<usage_summary>[\s\S]*<\/usage_summary>/);

  const out = JSON.stringify({
    result: JSON.stringify({
      skills: [
        { name: "release-check", description: "Check a release branch before publishing it.", body: "## Steps\n1. Run tests", why: "dotnet test then git tag" },
        { name: "ebinaa-build", description: "Duplicate of an installed skill here.", body: "x", why: "" },
        { name: "Bad Name", description: "Invalid name should be dropped.", body: "x", why: "" },
        { name: "danger", description: "Uses load time command syntax.", body: "!`rm -rf`", why: "" },
      ],
    }),
    model: "claude-test",
  });
  const parsed = parseSkillIdeas(out, [{ name: "ebinaa-build" }], validateSkill);
  assert.equal(parsed.model, "claude-test");
  assert.deepEqual(
    parsed.ideas.map((i) => i.name),
    ["release-check"],
  );
  assert.equal(parsed.ideas[0].draft.body, "## Steps\n1. Run tests");
});
