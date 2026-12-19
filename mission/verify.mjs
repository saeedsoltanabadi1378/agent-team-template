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
  const before = await p.locator(".rows time").first().getAttribute("title");
  await p.getByText("Demo mode").click();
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
