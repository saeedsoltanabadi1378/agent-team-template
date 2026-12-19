import { chromium } from "playwright";
import assert from "node:assert/strict";
const b = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || "chrome",
});
try {
  const p = await b.newPage();
  p.on("pageerror", (e) => console.log(e.message));
  await p.goto("http://127.0.0.1:" + (process.env.MISSION_PORT || 4178));
  await p.waitForSelector(".office button", { timeout: 6000 });
  console.log(await p.locator(".metrics").innerText());
  const sessions = p.getByLabel("Session", { exact: true });
  const initial = await sessions.inputValue();
  await p.getByLabel("Find session").fill(initial);
  assert.equal(await sessions.locator("option").count(), 1);
  await p.getByLabel("Find session").fill("");
  const other = await sessions
    .locator("option")
    .evaluateAll(
      (opts, id) =>
        opts.find((o) => o.value !== id && o.value.startsWith("T3:"))?.value,
      initial,
    );
  if (other) {
    await sessions.selectOption(other);
    await p.waitForFunction((key) => location.hash === "#" + key, other);
    await p.reload();
    await p.waitForSelector(".office .brief", { timeout: 7000 });
    assert.equal(await sessions.inputValue(), other);
    await sessions.selectOption(initial);
    await p.waitForFunction((key) => location.hash === "#" + key, initial);
    await p.reload();
    await p.waitForSelector(".office .brief", { timeout: 7000 });
    assert.equal(await sessions.inputValue(), initial);
  }
  assert.match(await p.locator(".roster .brief").first().innerText(), /MODEL/);
  if (await p.locator(".runs button").count()) {
    await p.locator(".runs button").first().click();
    assert.equal(await p.locator("dialog h3").innerText(), "Run history");
    await p.keyboard.press("Escape");
  }
  const before = await p.locator(".rows time").first().getAttribute("title");
  await p.getByText("Demo mode").click();
  assert.equal(await p.locator(".rail button").count(), 5);
  assert.match(
    await p.locator(".counts").innerText(),
    /Peak 4 runs \/ 4 agents/,
  );
  await p.locator(".rail button").first().click();
  assert.equal(await p.locator("dialog h3").innerText(), "Run history");
  await p.keyboard.press("Escape");
  await p.getByRole("button", { name: "Tools", exact: true }).click();
  await p.getByRole("button", { name: "Overlaps only" }).click();
  assert((await p.locator(".rail i.multi").count()) > 0);
  assert.equal(await p.locator(".station").count(), 5);
  assert.equal(await p.locator(".roster .current").count(), 5);
  await p.getByLabel("Expand office").click();
  assert.equal(await p.locator(".roster").count(), 0);
  await p.getByLabel("Show team panel").click();
  await p.locator(".roster button").first().hover();
  assert.equal(
    await p.locator(".floor button[data-highlight=true]").count(),
    1,
  );
  await p.locator(".office button").first().click();
  assert(await p.locator("dialog").isVisible());
  await p.keyboard.press("Escape");
  await p.getByText("Flow map").click();
  assert.equal(await p.locator("line.pulse").count(), 4);
  await p.locator("input").fill("schema");
  assert.equal(await p.locator(".rows button").count(), 1);
  await p.setViewportSize({ width: 390, height: 840 });
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= 390));
  await p.getByText("Exit demo").click();
  console.log("controls passed, waiting for real source change");
  await p.waitForFunction(
    (t) => document.querySelector(".rows time")?.title !== t,
    before,
    { timeout: 90000 },
  );
  console.log(
    "live stream changed",
    await p.locator(".rows b").first().textContent(),
  );
} finally {
  await b.close();
}
