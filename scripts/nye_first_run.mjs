#!/usr/bin/env node
/**
 * first-run for joinwestpeek.com/nye, the 2027 goal wall, in a real browser at 390px.
 *   node scripts/nye_first_run.mjs --url https://<branch>.west-peek-community.pages.dev
 * Every host: the demo's words are on the page, the wall reads, the count matches it, nothing errors.
 * Scooter's three edits (24 Dec 2026): his privacy line, the About link (followed) and the line under it.
 * The About link is underlined at rest and shows a ring on keyboard focus (25 Dec 2026).
 * A branch preview only: adds one TEST goal as a student with both introduction boxes ticked, sees the
 * form close, the guest's own card and the count go up, sends the "Tell us more" answers, reloads and
 * sees the count kept. The live wall is never written to. When today's per-address cap is already used up
 * and this branch changes nothing a goal is saved through, the TEST goal is reported NOT TESTED.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const at = process.argv.indexOf("--url");
const base = new URL(at > 0 ? process.argv[at + 1] : process.env.FIRST_RUN_URL || "").origin;
const host = new URL(base).hostname;
const preview = host.endsWith(".west-peek-community.pages.dev");
const fail = (what) => { throw new Error(what); };
// Whether this branch changes anything a goal is saved through. A git that cannot answer throws.
const savePathChanged = () => {
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  return git("diff", "--name-only", git("merge-base", "origin/main", "HEAD"))
    .split("\n").some((f) => /^(functions\/|workers\/|shared\/assets\/js\/|sites\/community\/nye\.(html|js)$|wrangler)/.test(f));
};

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
  for (const words of ["What’s your goal", "Learn more about West Peek"]) {
    if (!text.includes(words)) fail(`/nye is missing "${words}"`);
  }
  // Scooter's letter under "How this works" (his email of 25 Dec 2026), word for word, "West Peek" in bold.
  const letter = await page.locator(".nye-story").evaluate((s) => [...s.querySelectorAll("p")].map((p) => p.innerText.trim()));
  const written = [
    "In 2027, I want to help more talented people accomplish their goals through the community I’ve been building called West Peek.",
    "Share one goal you want help with. It goes up anonymously next to everyone else’s, and if you’re open to helping someone else with theirs, tell me that too.",
    "Throughout the year I’ll host workshops and dinners, and even make introductions when there’s a fit where people can help you.",
    "- scooter"
  ];
  if (JSON.stringify(letter) !== JSON.stringify(written)) fail(`the "How this works" letter reads ${JSON.stringify(letter)}`);
  if ((await page.getByRole("heading", { name: "How this works" }).count()) !== 1) fail('/nye lost the heading "How this works"');
  const bold = page.locator(".nye-story p").first().locator("strong");
  if ((await bold.count()) !== 1 || (await bold.innerText()) !== "West Peek" || Number(await bold.evaluate((el) => getComputedStyle(el).fontWeight)) < 600) fail('"West Peek" is not bold in the first paragraph');
  if (!text.includes("We keep your contact info private and only email you when we have something that can help you, like an invite to a West Peek event or small group built around goals like yours.")) fail("/nye is missing the new privacy line");
  if (/sell what you share/i.test(await page.locator("body").textContent())) fail("/nye still says the old privacy line");
  const about = page.getByRole("link", { name: "Learn more about West Peek" });
  if ((await about.getAttribute("href")) !== "/about") fail('"Learn more about West Peek" does not point to /about');
  // Scooter, 25 Dec 2026: the link must look clickable on a phone and show keyboard focus.
  const look = () => about.evaluate((a) => {
    const s = getComputedStyle(a);
    return { line: s.textDecorationLine, outline: s.outlineStyle, width: parseFloat(s.outlineWidth), ring: s.outlineColor, ink: s.color, focus: a.matches(":focus-visible") };
  });
  if (!(await look()).line.includes("underline")) fail('"Learn more about West Peek" is not underlined without hover');
  // Reach it from the keyboard: step back one control, then Tab onto it.
  await about.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  const focused = await look();
  if (!focused.focus || focused.outline !== "solid" || focused.width < 3 || focused.ring !== focused.ink) fail(`"Learn more about West Peek" shows no keyboard focus ring: ${JSON.stringify(focused)}`);
  if (!focused.line.includes("underline")) fail('"Learn more about West Peek" loses its underline on keyboard focus');
  const under = await page.locator(".nye-more:has(a) + p").innerText();
  if (under !== "West Peek is a community for the world’s top creatives, entrepreneurs and professionals to learn, partner and connect.") fail(`the line under the About link reads "${under}"`);
  const [history] = await Promise.all([page.waitForNavigation(), about.click()]);
  if (history.status() !== 200 || new URL(page.url()).pathname.replace(/\/$/, "") !== "/about") fail(`the About link landed on ${page.url()} (${history.status()})`);
  await open();
  if (/lorem|todo|coming soon/i.test(text)) fail("/nye shows a placeholder");
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) fail("/nye scrolls sideways at 390px");

  let capped = false;
  let saved;
  const stamp = Date.now().toString(36);
  const goal = `TEST goal ${stamp}: first-run check`;
  if (preview) {
    await page.fill("#nye-name", "TEST First Run");
    await page.fill("#nye-email", `first-run-nye-${stamp}@example.test`);
    await page.fill("#nye-city", "Brooklyn");
    await page.selectOption("#nye-describe", "student");
    await page.fill("#nye-goal", goal);
    await page.check('input[name="intro_opt_in"]');
    await page.check('input[name="offer_opt_in"]');
    // The bot check renders on the form and mints its token on submit.
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/nye-goal") && r.request().method() === "POST", { timeout: 60000 }),
      page.getByRole("button", { name: "Add your goal to the wall" }).click()
    ]);
    saved = await res.json();
    // Ten goals a day from one address (workers/forms-mailer QUOTA). Repeat runs from one machine use
    // them up; that is the guard working, so a branch that leaves the save path alone says NOT TESTED.
    capped = res.status() === 429 && saved.error === "rate_limited" && !savePathChanged();
    if (!capped && (res.status() !== 200 || saved.ok !== true)) fail(`the TEST goal was not saved: ${res.status()} ${JSON.stringify(saved)}`);
  }
  if (preview && !capped) {
    await page.locator(".nye-card--mine", { hasText: goal }).filter({ hasText: "A student in Brooklyn" }).waitFor({ timeout: 10000 });
    await shows(before + 1);
    await page.getByText("Your goal joined the wall. You opted in to receiving help. You opted in to offering help.").waitFor({ timeout: 10000 });
    await page.locator("[data-added]").waitFor({ timeout: 10000 });
    if (await page.locator("#nye-goal").isVisible()) fail("the goal form stayed open after the goal was added");

    // "Tell us more" is offered a few seconds later.
    await page.getByRole("button", { name: "Tell us more" }).click({ timeout: 20000 });
    if ((await page.locator("[data-work-label]").innerText()) !== "School") fail('a student is not asked for "School"');
    await page.fill("#nye-work", "TEST School");
    await page.fill("#nye-linkedin", "linkedin.com/in/test-first-run");
    await page.fill("#nye-instagram", "@test_first_run");
    await page.fill("#nye-website", "example.test");
    const [more] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/nye-goal") && r.request().method() === "POST", { timeout: 60000 }),
      page.getByRole("button", { name: "Finish" }).click()
    ]);
    const added = await more.json();
    if (more.status() !== 200 || added.ok !== true) fail(`the TEST details were not saved: ${more.status()} ${JSON.stringify(added)}`);
    await page.getByText("Thanks for telling us more. Your goal is on the wall.").waitFor({ timeout: 10000 });
    const after = await open();
    if (after < before + 1) fail(`the count was not kept after a reload: ${before} then ${after}`);
    await shows(after);
    console.log(`  TEST goal ${saved.ref} and its details saved (${saved.wall_status}); count ${before} -> ${after} after reload`);
  }
  if (errors.length) fail(`page errors: ${errors.join(" | ")}`);
  console.log(`FIRST_RUN OK /nye on ${host}${capped ? " (read only; TEST goal NOT TESTED: today's per-address cap is used up, and this branch leaves the save path alone)" : preview ? " with a TEST goal" : " (read only)"}`);
} catch (error) {
  console.error(`FIRST_RUN FAIL /nye on ${host}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
