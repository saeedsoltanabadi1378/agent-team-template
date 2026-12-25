// Browser smoke check for the dashboard. Start the server first (npm start),
// then run: node verify.mjs  (BROWSER_CHANNEL=msedge to use Edge).
import { chromium } from "playwright";
import assert from "node:assert/strict";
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
  assert.deepEqual((await nav.locator("button").allInnerTexts()).map((t) => t.trim()), ["Report", "Sessions", "Tickets", "Skills", "Models", "Advisors"]);
  await p.locator(".report-page h1").waitFor({ timeout: 8000 });
  await p.locator('.report-page [aria-label="Report summary"], .report-page .onboarding').first().waitFor({ timeout: 120000 });
  if (await p.locator(".report-page .report-table, .report-page .outcome-bar").count()) {
    await p.getByRole("button", { name: "Kind of task" }).click();
    assert.equal(await p.locator(".report-table thead th").first().innerText(), "Kind of task");
  }
  // Settings opens, shows its sections, and closes.
  await p.locator(".sidebar").getByRole("button", { name: "Settings" }).click();
  await p.locator("dialog.settings h3").first().waitFor({ timeout: 8000 });
  assert.deepEqual((await p.locator("dialog.settings h3").allInnerTexts()).map((t) => t.trim()), ["Notifications", "Privacy", "Usage limits", "Setup"]);
  await p.keyboard.press("Escape");
  await nav.getByRole("button", { name: "Sessions" }).click();
  const sessions = p.locator(".session-list");
  await sessions.locator("button").first().waitFor({ timeout: 8000 });
  await p.locator(".tabbar").waitFor({ timeout: 8000 });
  assert.deepEqual((await p.locator(".tabbar [role=tab]").allInnerTexts()).map((t) => t.trim()), ["Overview", "Activity"]);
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
  await p.getByRole("tab", { name: "Activity" }).click();
  await p.locator(".rows").waitFor();
  await nav.getByRole("button", { name: "Tickets" }).click();
  await p.waitForFunction(() => location.hash.startsWith("#ticket"));
  // Skills: approving a suggestion posts it (mocked here so no files are written).
  await nav.getByRole("button", { name: "Skills" }).click();
  await p.waitForFunction(() => location.hash === "#skills");
  await p.getByRole("heading", { name: "Skills", exact: true }).waitFor();
  await p.locator(".skill-rows .skill-row").first().waitFor({ timeout: 90000 }); // first scan after a restart can be slow
  // Existing-skill tips are listed with copyable instructions.
  await p.getByRole("region", { name: "Tips for your skills" }).waitFor();
  const tips = p.locator('[aria-label="Tips for your skills"] .tip');
  if (await tips.count()) assert(await tips.first().getByRole("button", { name: "Copy instruction" }).count());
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
  // Advisors: editing a model enables Save; Discard restores it (nothing is saved here).
  await nav.getByRole("button", { name: "Advisors" }).click();
  await p.waitForFunction(() => location.hash === "#advisors");
  const model = p.locator(".route-card .model-input").first();
  await model.waitFor({ timeout: 20000 });
  const before = await model.inputValue();
  await model.fill("verify-model");
  assert(await p.getByRole("button", { name: "Save" }).isEnabled());
  await p.getByRole("button", { name: "Discard" }).click();
  assert.equal(await model.inputValue(), before);
  assert(!(await p.getByRole("button", { name: "Save" }).isEnabled()));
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
        panels: [...document.querySelectorAll(".modal-body, .session-list, .list-pane .ticket-list, .rows")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className),
      };
    });
    assert(wide.page <= 390 && !wide.outside.length && !wide.panels.length, "horizontal scroll on a phone at " + where + ": " + JSON.stringify(wide));
  };
  const visit = async (hash, ready, timeout = 120000) => {
    await p.evaluate((h) => (location.hash = h), hash);
    await p.locator(ready).first().waitFor({ timeout });
    await noOverflow("#" + hash);
  };
  await visit("advisors", ".route-card .model-input");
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
  await visit("tickets", ".ticket-list button, .ticket-list .empty");
  const tickets = (await (await p.request.get(base + "/tickets")).json()).tickets || [];
  if (tickets.length) await visit("ticket:" + tickets[0].key, ".ticket-grid");
  await visit("skills", ".skill-rows .skill-row");
  await p.locator(".skill-rows .skill-row button").first().click();
  await p.locator(".skill-instructions .markdown, .skill-instructions .notice").first().waitFor({ timeout: 10000 });
  await noOverflow("skill detail");
  await visit("models", '[aria-label="Recommended changes"]', 180000);
  await visit("setup", ".setup-steps");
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
  console.log("verify passed");
} finally {
  await b.close();
}
