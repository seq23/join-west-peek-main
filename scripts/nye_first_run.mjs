#!/usr/bin/env node
/**
 * first-run for joinwestpeek.com/nye, the 2027 goal wall, in a real browser at 390px.
 *   node scripts/nye_first_run.mjs --url https://<branch>.west-peek-community.pages.dev
 * Every host: the demo's words are on the page, the wall reads, the count matches it, nothing errors.
 * A branch preview only: adds one TEST goal, sees its card and the count go up, reloads and sees the
 * count kept. The live wall is never written to.
 */
import { chromium } from "@playwright/test";

const at = process.argv.indexOf("--url");
const base = new URL(at > 0 ? process.argv[at + 1] : process.env.FIRST_RUN_URL || "").origin;
const host = new URL(base).hostname;
const preview = host.endsWith(".west-peek-community.pages.dev");
const fail = (what) => { throw new Error(what); };

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const open = async () => {
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/nye-goal") && r.request().method() === "GET", { timeout: 30000 }),
      page.goto(`${base}/nye`)
    ]);
    const body = await res.json();
    if (res.status() !== 200 || body.ok !== true) fail(`the wall did not read: ${res.status()} ${JSON.stringify(body)}`);
    return body.count;
  };
  const shows = async (n) => {
    if (!n) return;
    await page.getByText(n === 1 ? "1 goal submitted" : `${n} goals submitted`, { exact: true }).waitFor({ timeout: 10000 });
  };

  const before = await open();
  await shows(before);
  const text = await page.locator("body").innerText();
  for (const words of ["What’s your goal", "we’ll host workshops and dinners", "Learn more about West Peek"]) {
    if (!text.includes(words)) fail(`/nye is missing "${words}"`);
  }
  if (/lorem|todo|coming soon/i.test(text)) fail("/nye shows a placeholder");
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) fail("/nye scrolls sideways at 390px");

  if (preview) {
    const stamp = Date.now().toString(36);
    const goal = `TEST goal ${stamp}: first-run check`;
    await page.fill("#nye-name", "TEST First Run");
    await page.fill("#nye-email", `first-run-nye-${stamp}@example.test`);
    await page.fill("#nye-city", "Brooklyn");
    await page.selectOption("#nye-describe", "creative");
    await page.fill("#nye-goal", goal);
    // The bot check renders on the form and mints its token on submit.
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/nye-goal") && r.request().method() === "POST", { timeout: 60000 }),
      page.getByRole("button", { name: "Add your goal to the wall" }).click()
    ]);
    const saved = await res.json();
    if (res.status() !== 200 || saved.ok !== true) fail(`the TEST goal was not saved: ${res.status()} ${JSON.stringify(saved)}`);
    await page.locator(".nye-card--mine", { hasText: goal }).waitFor({ timeout: 10000 });
    await shows(before + 1);
    const after = await open();
    if (after < before + 1) fail(`the count was not kept after a reload: ${before} then ${after}`);
    await shows(after);
    console.log(`  TEST goal saved (${saved.wall_status}); count ${before} -> ${after} after reload`);
  }
  if (errors.length) fail(`page errors: ${errors.join(" | ")}`);
  console.log(`FIRST_RUN OK /nye on ${host}${preview ? " with a TEST goal" : " (read only)"}`);
} catch (error) {
  console.error(`FIRST_RUN FAIL /nye on ${host}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
