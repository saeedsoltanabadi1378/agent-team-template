// Browser smoke check for the dashboard. Start the server first, with
// MISSION_READONLY=1 (or a temporary home) so nothing is written, then run: node verify.mjs  (BROWSER_CHANNEL=msedge to use Edge).
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// The API contract's example bodies double as mock responses.
const fixture = (name) => JSON.parse(readFileSync(new URL("./fixtures/" + name + ".json", import.meta.url), "utf8"));
const port = process.env.MISSION_PORT || 4178;
const base = "http://127.0.0.1:" + port;
const b = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || "chrome",
});
try {
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(base);
  // The Report is the home page.
  await p.waitForFunction(() => location.hash === "#report");
  const nav = p.locator(".sidebar-nav"); // "Set up", the brand and the footer sit outside it
  assert.deepEqual((await nav.locator("button").allInnerTexts()).map((t) => t.trim()), ["Report", "Sessions", "Projects", "Skills", "Models"]);
  await p.locator(".report-page h1").waitFor({ timeout: 8000 });
  await p.locator('.report-page [aria-label="Report summary"], .report-page .onboarding').first().waitFor({ timeout: 120000 });
  // AI analysis sits on the Report when the AI CLIs are enabled (it only runs on request).
  if (await p.locator('.report-page [aria-label="Report summary"]').count())
    assert((await p.getByRole("region", { name: "AI analysis" }).count()) <= 1);
  if (await p.locator(".report-page .report-table, .report-page .outcome-bar").count()) {
    await p.getByRole("button", { name: "Kind of task" }).click();
    assert.equal(await p.locator(".report-table thead th").first().innerText(), "Kind of task");
  }
  // Settings opens, shows its sections, and closes.
  await p.locator(".sidebar").getByRole("button", { name: "Settings" }).click();
  await p.locator("dialog.settings h3").first().waitFor({ timeout: 8000 });
  assert.deepEqual((await p.locator("dialog.settings h3").allInnerTexts()).map((t) => t.trim()), ["Notifications", "Providers & keys", "Privacy", "Usage limits", "Setup"]);
  await p.keyboard.press("Escape");
  await nav.getByRole("button", { name: "Sessions" }).click();
  const sessions = p.locator(".session-list");
  await sessions.locator("button").first().waitFor({ timeout: 8000 });
  await p.locator(".tabbar").waitFor({ timeout: 8000 });
  assert.deepEqual((await p.locator(".tabbar [role=tab]").allInnerTexts()).map((t) => t.trim()), ["Overview", "Plan & decisions", "Activity"]);
  // Search filters the session list.
  const initial = await sessions.locator('[aria-current="page"]').getAttribute("data-session");
  await p.getByLabel("Find session").fill(initial);
  assert.equal(await sessions.locator("button").count(), 1);
  await p.getByLabel("Find session").fill("");
  // Run details open and close.
  if (await p.locator(".runs button").count()) {
    await p.locator(".runs button").first().click();
    assert.equal(await p.locator("dialog h3").innerText(), "Run history");
    await p.keyboard.press("Escape");
  }
  await p.getByRole("tab", { name: "Plan & decisions" }).click();
  await p.locator(".plan-panel, .tabpanel .empty-line").first().waitFor({ timeout: 10000 });
  await p.getByRole("tab", { name: "Activity" }).click();
  await p.locator(".rows").waitFor();
  // Skills: approving a suggestion posts it (mocked here so no files are written).
  await nav.getByRole("button", { name: "Skills" }).click();
  await p.waitForFunction(() => location.hash === "#skills");
  await p.getByRole("heading", { name: "Skills", exact: true }).waitFor();
  await p.locator(".skill-rows .skill-row").first().waitFor({ timeout: 90000 }); // first scan after a restart can be slow
  // Existing-skill tips are listed with copyable instructions.
  await p.getByRole("region", { name: "Tips for your skills" }).waitFor();
  const tips = p.locator('[aria-label="Tips for your skills"] .tip');
  if (await tips.count()) {
    assert(await tips.first().getByRole("button", { name: "Copy instruction" }).count());
    // Apply… opens an editable instruction with a target file; Cancel closes it (nothing is written).
    await tips.first().getByRole("button", { name: "Apply…" }).click();
    await tips.first().locator(".apply-box select option").first().waitFor({ state: "attached", timeout: 8000 });
    await tips.first().locator(".apply-box").getByRole("button", { name: "Cancel" }).click();
    assert.equal(await tips.first().locator(".apply-box").count(), 0);
  }
  const approve = p.getByRole("button", { name: "Approve & add" }).first();
  if (await approve.count()) {
    let posted = null;
    await p.route("**/skills/create", (route) => {
      posted = route.request().postDataJSON();
      route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ name: posted.name, linked: ["claude"] }) });
    });
    await approve.click();
    await p.locator(".notice.ok").waitFor();
    assert.match((await p.locator(".notice.ok").textContent()).replace(/\s+/g, " "), new RegExp("Added " + posted.name));
    await p.unroute("**/skills/create");
  }
  // New skill: write one by hand, then draft one with AI. Both endpoints are mocked, so nothing is written or run.
  const newSkill = p.getByRole("button", { name: "New skill" });
  const panel = p.getByRole("region", { name: "New skill" });
  await newSkill.click();
  const writeMode = panel.getByRole("radio", { name: "Write it yourself" });
  await panel.locator(".suggestion").first().waitFor({ state: "attached" });
  if (await writeMode.count()) await writeMode.click();
  await panel.getByLabel("Name", { exact: true }).fill("verify-manual");
  await panel.getByLabel("Description", { exact: true }).fill("A hand written skill for the browser check.");
  await panel.getByLabel("Instructions (SKILL.md)").fill("## Steps\n1. Do it");
  let saved = null;
  await p.route("**/skills/create", (route) => {
    saved = route.request().postDataJSON();
    route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ name: saved.name, linked: ["claude"] }) });
  });
  await panel.getByRole("button", { name: "Save skill" }).click();
  await p.locator(".notice.ok", { hasText: "verify-manual" }).waitFor();
  assert.equal(saved.name, "verify-manual");
  await panel.waitFor({ state: "detached" });
  await p.unroute("**/skills/create");
  // The AI choice only shows when AI is enabled and a CLI is installed.
  const aiStatus = await (await p.request.get(base + "/hints/ai/status")).json();
  if (aiStatus.enabled && aiStatus.providers.some((x) => x.available)) {
    let release = null; // set to hold the next draft response
    let held = Promise.resolve();
    await p.route("**/skills/ai/draft", async (route) => {
      await held;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ provider: "claude", model: "mock", why: "mock reason", draft: { name: "verify-draft", description: "A mocked draft for the browser check.", body: "## Steps\n1. Do it" } }),
      });
    });
    await newSkill.click();
    await panel.getByLabel("What should the skill help with?").fill("Check the drafted skill flow in the browser.");
    await panel.getByRole("button", { name: "Draft with AI" }).click();
    const card = panel.locator(".new-skill-describe .suggestion");
    await card.waitFor();
    const name = card.getByLabel("Name", { exact: true });
    assert.equal(await name.inputValue(), "verify-draft");
    // An edited draft is only replaced after confirming, and Save waits for the running request.
    await name.fill("verify-edited");
    await panel.getByRole("button", { name: "Draft again" }).click();
    await panel.getByRole("button", { name: "Keep editing" }).click();
    assert.equal(await name.inputValue(), "verify-edited");
    held = new Promise((resolve) => (release = resolve));
    await panel.getByRole("button", { name: "Draft again" }).click();
    await panel.getByRole("button", { name: "Replace" }).click();
    await panel.getByRole("button", { name: /Drafting/ }).waitFor();
    assert(await card.getByRole("button", { name: "Save skill" }).isDisabled());
    release();
    await panel.getByRole("button", { name: "Draft again" }).waitFor();
    assert.equal(await name.inputValue(), "verify-draft");
    await panel.getByRole("button", { name: "Cancel" }).click();
    await p.unroute("**/skills/ai/draft");
  }
  // AI ideas: the button posts to /skills/ai (mocked here, so no CLI runs) and renders approvable ideas.
  const aiButton = p.getByRole("button", { name: "Suggest with AI" });
  if ((await aiButton.count()) && (await aiButton.isEnabled())) {
    await p.route("**/skills/ai", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          provider: "claude",
          model: "mock",
          ideas: [{ id: "ai:verify-idea", name: "verify-idea", why: "mock pattern", draft: { name: "verify-idea", description: "A mocked idea for the browser check.", body: "## Steps\n1. Do it" } }],
        }),
      }),
    );
    await aiButton.click();
    await p.getByText("verify-idea").first().waitFor();
    assert.equal(await p.locator(".ai-ideas .suggestion").count(), 1);
    await p.unroute("**/skills/ai");
  }
  // Skill detail: a row opens the full view with rendered instructions, and Back returns.
  await p.locator(".skill-rows .skill-row button").first().click();
  await p.waitForFunction(() => location.hash.startsWith("#skill:"));
  await p.getByRole("region", { name: "Instructions" }).waitFor();
  await p.locator(".skill-instructions .markdown, .skill-instructions .notice").first().waitFor({ timeout: 10000 });
  await p.getByRole("button", { name: "All skills" }).click();
  await p.waitForFunction(() => location.hash === "#skills");
  // Models: right-sizing summary loads.
  await nav.getByRole("button", { name: "Models" }).click();
  await p.waitForFunction(() => location.hash === "#models");
  await p.getByRole("region", { name: "Right-sizing summary" }).waitFor({ timeout: 180000 }); // first log pass can be slow
  // Recommended changes: Apply asks to confirm; Cancel writes nothing; a (mocked) apply shows Applied + Undo.
  const fixes = p.getByRole("region", { name: "Recommended changes" });
  await fixes.waitFor({ timeout: 180000 });
  const applyBtn = fixes.getByRole("button", { name: "Apply…" }).first();
  if (await applyBtn.count()) {
    await applyBtn.click();
    await fixes.getByRole("button", { name: "Yes, apply" }).waitFor();
    await fixes.getByRole("button", { name: "Cancel" }).click();
    const list = await (await p.request.get(base + "/models/fixes?days=30")).json();
    const first = list.fixes.find((f) => !f.applied && !f.blocked);
    await p.route("**/models/fixes/apply", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, fixes: list.fixes.map((f) => (f.id === first.id ? { ...f, applied: true, appliedAt: Date.now() } : f)) }) }),
    );
    await applyBtn.click();
    await fixes.getByRole("button", { name: "Yes, apply" }).click();
    await fixes.getByRole("button", { name: "Undo" }).first().waitFor();
    await p.unroute("**/models/fixes/apply");
  }
  // Routing: a tab of Models. Editing a model enables Save; Discard restores it (nothing is saved here).
  const tab = (name) => p.getByRole("tab", { name });
  await tab("Routing").click();
  await p.waitForFunction(() => location.hash === "#models/routing");
  await p.locator(".route-card .route-edit").first().click();
  const model = p.locator(".route-card .model-input").first();
  await model.waitFor({ timeout: 20000 });
  const before = await model.inputValue();
  await model.fill("verify-model");
  assert(await p.getByRole("button", { name: "Save" }).isEnabled());
  const edited = await p.locator(".route-card .route-role small").first().innerText();
  assert.equal(await p.locator(".routes-save > span").innerText(), "1 unsaved change in " + edited);
  await p.getByRole("button", { name: "Discard" }).click();
  assert.equal(await p.getByRole("button", { name: "Save" }).count(), 0);
  // The draft survives switching tabs.
  await p.locator(".route-card .route-edit").first().click();
  assert.equal(await model.inputValue(), before);
  await model.fill("verify-model");
  await tab("Recommendations").click();
  await p.waitForFunction(() => location.hash === "#models");
  await fixes.waitFor();
  await tab("Routing").click();
  const firstEdit = p.locator(".route-card .route-edit").first();
  if ((await firstEdit.getAttribute("aria-expanded")) !== "true") await firstEdit.click();
  await model.waitFor({ state: "visible" });
  assert.equal(await model.inputValue(), "verify-model");
  assert(await p.getByRole("button", { name: "Save" }).isEnabled());
  await p.getByRole("button", { name: "Discard" }).click();
  await p.locator(".route-card .route-edit").first().click();
  // Small tasks: each role has a mode; picking models for small tasks makes the draft dirty.
  const small = p.locator(".route-card .route-small select").first();
  await small.waitFor();
  await small.selectOption((await small.inputValue()) === "always" ? "never" : "always");
  assert(await p.getByRole("button", { name: "Save" }).isEnabled());
  // Adding a skill to the advisor team adds a role card to the draft (Discard drops it).
  await p.getByRole("button", { name: "Add a skill to the advisor team" }).click();
  const addRole = p.getByRole("region", { name: "Add advisor role" });
  await addRole.locator("select option").nth(1).waitFor({ state: "attached", timeout: 20000 });
  const cards = await p.locator(".route-card").count();
  await addRole.locator("select").selectOption({ index: 1 });
  await addRole.getByLabel("Role name").fill("verify-role");
  await addRole.getByRole("button", { name: "Add role" }).click();
  assert.equal(await p.locator(".route-card").count(), cards);
  await p.getByRole("region", { name: "verify-role" }).or(p.locator('.route-card:has(small:text-is("verify-role"))')).first().waitFor();
  await p.getByRole("button", { name: "Discard" }).click();
  assert.equal(await p.locator('.route-card:has(small:text-is("verify-role"))').count(), 0);
  // The old Advisors link lands on the Routing tab.
  await p.evaluate(() => (location.hash = "report"));
  await p.locator(".report-page h1").waitFor();
  await p.evaluate(() => (location.hash = "advisors"));
  await p.waitForFunction(() => location.hash === "#models/routing");
  await p.locator(".route-card .route-edit").first().click();
  await model.waitFor({ timeout: 20000 });
  assert(await model.isVisible());

  // From here the history, health and check-ins are mocked, and every other write is aborted.
  const posted = {};
  const unexpected = [];
  const reply = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await p.route("**/*", (route) => {
    const request = route.request();
    // The Set up page previews routes with a POST that writes nothing.
    const preview = request.url().endsWith("/setup/routes") && !request.postDataJSON()?.write;
    if (request.method() === "GET" || preview) return route.fallback();
    unexpected.push(request.url());
    return route.abort();
  });
  const history = fixture("changes");
  await p.route(/\/changes(\?scan=0)?$/, (route) => route.fulfill(reply(history)));
  for (const what of ["keep", "undo"])
    await p.route("**/changes/" + what, (route) => {
      posted[what] = route.request().postDataJSON();
      route.fulfill(reply(fixture("changes-" + what).success.body));
    });
  await p.route("**/advisors/health*", (route) => route.fulfill(reply(fixture("advisors-health"))));
  await p.route("**/attention", (route) =>
    route.fulfill(
      reply({
        checked: Date.now(),
        warnings: [],
        items: [fixture("attention-check-in")],
      }),
    ),
  );
  await p.evaluate(() => (location.hash = "models"));
  await p.reload();
  // Routing suggestions: Apply asks first.
  const suggestions = p.getByRole("region", { name: "Routing suggestions" });
  await suggestions.getByRole("button", { name: "Apply…" }).first().click({ timeout: 180000 });
  await suggestions.getByRole("button", { name: "Yes, apply" }).waitFor();
  await suggestions.getByRole("button", { name: "Cancel" }).click();
  await tab("Routing").click();
  await p.locator(".route-health").first().waitFor({ timeout: 20000 });
  // Changes: verdicts, the confirm before Undo, Keep and Undo post the id.
  await tab("Changes").click();
  await p.waitForFunction(() => location.hash === "#models/changes");
  const changes = p.getByRole("region", { name: "Changes", exact: true });
  await changes.locator(".change").first().waitFor();
  assert.equal(await changes.locator(".change").count(), history.changes.length);
  for (const verdict of ["Helping", "Hurting", "No clear change yet"]) assert(await changes.getByText(verdict, { exact: true }).count(), "no badge " + verdict);
  await p.evaluate(() => (location.hash = "models/changes/c_fix_hurting"));
  await p.waitForFunction(() => document.activeElement?.id === "change-head-c_fix_hurting");
  const hurting = changes.locator("#change-body-c_fix_hurting");
  await hurting.getByRole("button", { name: "Undo…" }).click();
  await hurting.getByRole("button", { name: "Cancel" }).click();
  assert.equal(posted.undo, undefined);
  await hurting.getByRole("button", { name: "Keep" }).click();
  await p.waitForFunction(() => document.querySelector(".changes [role=status]")?.textContent === "Change kept");
  assert.deepEqual(posted.keep, { id: "c_fix_hurting" });
  await changes.locator("#change-head-c_route_suggestion").click();
  const route = changes.locator("#change-body-c_route_suggestion");
  await route.getByRole("button", { name: "Undo…" }).click();
  await route.getByRole("button", { name: "Yes, undo" }).click();
  await p.waitForFunction(() => document.querySelector(".changes [role=status]")?.textContent === "Change undone");
  assert.equal(posted.undo.id, "c_route_suggestion");
  await changes.getByRole("button", { name: /^Routes \d/ }).click();
  assert.equal(await changes.locator(".change").count(), history.changes.filter((c) => c.kind === "route").length);
  // The Report lists at most three of the latest results.
  await p.evaluate(() => (location.hash = "report"));
  const strip = p.getByRole("region", { name: "Since your last changes" });
  await strip.waitFor({ timeout: 120000 });
  const links = await strip.locator("li a").count();
  assert(links >= 1 && links <= 3, "strip has " + links + " links");
  // A check-in in the drawer opens its change.
  await p.locator(".sidebar").getByRole("button", { name: "Needs attention" }).click();
  const drawer = p.locator(".attention-drawer");
  await drawer.getByText("Result", { exact: true }).waitFor({ timeout: 20000 });
  await drawer.getByRole("button", { name: /^Review:/ }).click();
  await p.waitForFunction(() => location.hash === "#models/changes/c_fix_hurting");
  await drawer.waitFor({ state: "detached" });
  // Projects: every endpoint is mocked, so no project files are read or written.
  const edits = fixture("projects-apply");
  for (const [what, name] of [[/\/projects$/, "projects-list"], [/\/projects\/detail\?/, "projects-detail"], [/\/projects\/knowledge\?/, "projects-knowledge"], [/\/projects\/shared\?/, "projects-shared"]])
    await p.route(what, (route) => route.fulfill(reply(fixture(name))));
  for (const step of ["preview", "apply", "undo"])
    await p.route("**/projects/" + step, (route) => {
      posted["project " + step] = route.request().postDataJSON();
      route.fulfill(reply(edits[step]));
    });
  await nav.getByRole("button", { name: "Projects" }).click();
  await p.waitForFunction(() => location.hash === "#projects");
  await p.getByRole("region", { name: "Your projects" }).getByText("3 findings").waitFor();
  await p.getByRole("region", { name: "Folders your sessions worked in" }).getByRole("button", { name: /^Add / }).first().waitFor();
  await p.getByText("From T3, no recent sessions").waitFor();
  await p.getByRole("region", { name: "Your projects" }).locator("li button").click();
  const projectHash = "#project:" + fixture("projects-detail").id;
  await p.waitForFunction((h) => location.hash === h, projectHash);
  await p.getByRole("tablist", { name: "Project sections" }).waitFor();
  assert.deepEqual((await p.locator(".projects-page [role=tab]").allInnerTexts()).map((t) => t.trim()), ["Profile", "Knowledge", "Shared knowledge"]);
  assert.equal(await p.locator(".session-list").count(), 0);
  // Preview, Cancel (focus returns), then Apply and Undo.
  const previewButton = p.getByRole("button", { name: "Preview changes" });
  await previewButton.click();
  await p.getByRole("heading", { name: "Preview: project profile" }).waitFor();
  await p.getByRole("button", { name: "Cancel" }).click();
  await p.waitForFunction(() => document.activeElement?.textContent === "Preview changes");
  assert.equal(posted["project apply"], undefined);
  await previewButton.click();
  await p.getByRole("button", { name: "Apply: project profile" }).click();
  await p.locator(".projects-written", { hasText: "Written to AGENTS.md" }).waitFor();
  assert.deepEqual(posted["project apply"].base, edits.preview.base);
  await p.getByRole("button", { name: "Undo: project profile" }).click();
  await p.locator(".projects-written", { hasText: "Undone: project profile" }).waitFor();
  assert.equal(posted["project undo"].changeId, edits.apply.changeId);
  await p.getByRole("tab", { name: "Profile" }).press("ArrowRight");
  await p.waitForFunction((h) => location.hash === h + "/knowledge", projectHash);
  await p.getByRole("region", { name: "Tokens per session" }).getByText("≈ 4.5k").waitFor();
  await p.locator('.projects-page [title="Not sent to AI"]').waitFor();
  await p.getByRole("button", { name: "Preview fix" }).waitFor();
  await p.getByRole("button", { name: "Copy path: CLAUDE.md" }).waitFor();
  await p.getByRole("tab", { name: "Shared knowledge" }).click();
  // A personal memory entry can't be applied until it has been read.
  const promote = p.getByRole("region", { name: "Promote to the repository" });
  await promote.getByRole("button", { name: "Preview", exact: true }).click();
  const applyNote = promote.getByRole("button", { name: /^Apply: / });
  await applyNote.waitFor();
  assert(await applyNote.isDisabled());
  await promote.getByRole("checkbox").check();
  edits.apply = { ...edits.apply, changeId: "c_project_verify_note" };
  await applyNote.click();
  await p.locator(".projects-written", { hasText: "Written to AGENTS.md" }).waitFor();
  assert.equal(posted["project apply"].params.confirm, true);

  // No horizontal scroll on a phone, on any page or overlay.
  await p.setViewportSize({ width: 390, height: 840 });
  const noOverflow = async (where) => {
    await p.waitForTimeout(300); // let panels finish sliding
    const wide = await p.evaluate(() => {
      // Content inside its own scroll box, or cut short with an ellipsis, doesn't widen the page.
      // overflow: hidden alone is not an excuse: it would hide content the user can't reach.
      const clipped = (el) => {
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
          const s = getComputedStyle(a);
          if (s.overflowX === "auto" || s.overflowX === "scroll" || (s.textOverflow === "ellipsis" && s.overflowX !== "visible")) return true;
        }
        return false;
      };
      return {
        page: document.documentElement.scrollWidth,
        outside: [...document.querySelectorAll("body *")].filter((el) => el.getBoundingClientRect().right > 391 && !clipped(el)).slice(0, 5).map((el) => el.tagName + "." + el.className),
        // These scroll vertically; they must not scroll sideways too.
        panels: [...document.querySelectorAll(".modal-body, .session-list, .rows")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className),
      };
    });
    assert(wide.page <= 390 && !wide.outside.length && !wide.panels.length, "horizontal scroll on a phone at " + where + ": " + JSON.stringify(wide));
  };
  const visit = async (hash, ready, timeout = 120000) => {
    await p.evaluate((h) => (location.hash = h), hash);
    await p.locator(ready).first().waitFor({ timeout });
    await noOverflow("#" + hash);
  };
  await visit("models/routing", ".route-card .route-health");
  await p.locator(".route-card .route-edit").first().click();
  await noOverflow("#models/routing with route editor open");
  await visit("report", '.report-page [aria-label="Report summary"], .report-page .onboarding');
  await visit(initial, ".tabbar");
  await p.getByRole("tab", { name: "Overview" }).click();
  await noOverflow("session overview");
  // The run dialog sits outside the page, so check its event messages still get room.
  if (await p.locator(".runs button").count()) {
    await p.locator(".runs button").first().click();
    await p.locator("dialog.run-dialog h3").waitFor();
    await noOverflow("run dialog");
    const message = p.locator("dialog.run-dialog .rows button > span").first();
    if (await message.count()) {
      const wide = (await message.boundingBox()).width;
      assert(wide >= 120, "run dialog message is only " + Math.round(wide) + "px wide");
    }
    await p.keyboard.press("Escape");
  }
  await p.getByRole("tab", { name: "Activity" }).click();
  await p.locator(".rows").waitFor();
  await noOverflow("session activity");
  await visit("skills", ".skill-rows .skill-row");
  await p.locator(".skill-rows .skill-row button").first().click();
  await p.locator(".skill-instructions .markdown, .skill-instructions .notice").first().waitFor({ timeout: 10000 });
  await noOverflow("skill detail");
  await visit("models", '[aria-label="Recommended changes"]', 180000);
  await visit("models/changes", '[aria-label="Changes"] .change');
  await visit("setup", ".setup-steps");
  await visit("projects", ".projects-list li");
  const projectId = projectHash.slice(1);
  await visit(projectId, ".projects-field");
  await p.getByRole("button", { name: "Preview changes" }).click();
  await p.locator(".projects-diff").waitFor();
  await noOverflow("project preview");
  await visit(projectId + "/knowledge", ".projects-finding");
  await visit(projectId + "/shared", ".projects-pointers li");
  await p.locator(".sidebar").getByRole("button", { name: "Settings" }).click();
  await p.locator("dialog.settings h3").first().waitFor({ timeout: 8000 });
  await noOverflow("settings dialog");
  await p.keyboard.press("Escape");
  await p.locator(".sidebar").getByRole("button", { name: "Needs attention" }).click();
  await p.locator(".attention-drawer .attention-list, .attention-drawer .calm-line").first().waitFor({ state: "attached", timeout: 15000 });
  await noOverflow("attention drawer");
  await p.keyboard.press("Escape");
  await p.locator(".attention-drawer").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  console.log("verify passed");
} finally {
  await b.close();
}
