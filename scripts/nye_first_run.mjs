#!/usr/bin/env node
/**
 * first-run for joinwestpeek.com/nye, the 2027 goal wall, in a real browser at 390px.
 *   node scripts/nye_first_run.mjs --url https://<branch>.west-peek-community.pages.dev
 * Every host: the demo's words are on the page, the wall reads, the count matches it, nothing errors.
 * Scooter's three edits (24 Dec 2026): his privacy line, the About link (followed) and the line under it.
 * The About link is underlined at rest and shows a ring on keyboard focus (25 Dec 2026).
 * Scooter's next version (25 Dec 2026): the role filter, "I can help with that", the wall standing still
 * for both, /nye/reply, and on a preview "What would help most with yours?" before the LinkedIn step.
 * A branch preview only: adds one TEST goal as a student with both introduction boxes ticked, sees the
 * form close, the guest's own card and the count go up, sends the "Tell us more" answers, reloads and
 * sees the count kept. The live wall is never written to.
 */
import { chromium } from "@playwright/test";

const at = process.argv.indexOf("--url");
const base = new URL(at > 0 ? process.argv[at + 1] : process.env.FIRST_RUN_URL || "").origin;
const host = new URL(base).hostname;
// A branch preview, or a local server: the only places a TEST goal is ever added.
const preview = host.endsWith(".west-peek-community.pages.dev") || host === "localhost";
const fail = (what) => { throw new Error(what); };

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let wall;
  const open = async () => {
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/nye-goal") && r.request().method() === "GET", { timeout: 30000 }),
      page.goto(`${base}/nye`)
    ]);
    const body = await res.json();
    if (res.status() !== 200 || body.ok !== true) fail(`the wall did not read: ${res.status()} ${JSON.stringify(body)}`);
    wall = body;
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

  // The wall filter shows only the role picked, and nothing moves while it is filtered.
  for (const role of ["student", "creative", "entrepreneur", "professional", "investor"]) {
    await page.selectOption("[data-wall-filter]", role);
    const labels = await page.locator(".nye-card__label").allInnerTexts();
    const wanted = new RegExp(`^An? ${role} in `);
    if (labels.some((l) => !wanted.test(l))) fail(`filtered to ${role}, the wall shows ${JSON.stringify(labels)}`);
    if (!labels.length && !(await page.locator("[data-wall-note]").isVisible())) fail(`filtered to ${role}, an empty wall says nothing`);
    const running = await page.locator("[data-wall-list]").evaluate((l) => l.getAnimations({ subtree: true }).filter((a) => a.playState === "running" && a.effect.getTiming().iterations === Infinity).length);
    if (running) fail(`filtered to ${role}, ${running} cards are still moving`);
  }
  await page.selectOption("[data-wall-filter]", "");
  await page.locator("[data-wall-filter]").blur();
  // "I can help with that": opens, holds the wall still, asks for a way to help. Nothing is sent.
  const offerButton = page.getByRole("button", { name: "I can help with that" }).first();
  if (await offerButton.count()) {
    await offerButton.dispatchEvent("click");
    await page.getByRole("heading", { name: "How do you want to help?" }).waitFor({ timeout: 5000 });
    const moving = await page.locator("[data-wall-list]").evaluate((l) => l.getAnimations({ subtree: true }).filter((a) => a.playState === "running" && a.effect.getTiming().iterations === Infinity).length);
    if (moving) fail("the wall kept moving while someone was responding to a goal");
    await page.fill("#nye-offer-name", "TEST Helper");
    await page.fill("#nye-offer-email", "first-run-offer@example.test");
    await page.getByRole("button", { name: "Send my offer" }).click();
    await page.getByText("Pick at least one way you can help.").waitFor({ timeout: 5000 });
    await page.getByRole("button", { name: "Cancel" }).click();
    if (await page.locator("[data-offer]").isVisible()) fail("the offer form did not close");
    // What was typed for one goal is not carried to another (needs a second open goal on the wall).
    const offers = page.getByRole("button", { name: "I can help with that" });
    const goalOf = () => page.locator("[data-offer-goal]").textContent();
    const first = await goalOf();
    for (let i = 1; i < await offers.count(); i++) {
      await offers.nth(0).dispatchEvent("click");
      await page.check('[data-offer] input[type="checkbox"] >> nth=0');
      await page.fill("#nye-offer-note", "TEST note for one goal");
      await page.getByRole("button", { name: "Cancel" }).click();
      await offers.nth(i).dispatchEvent("click");
      const other = (await goalOf()) !== first;
      const carried = (await page.inputValue("#nye-offer-note")) || (await page.locator('[data-offer] input[type="checkbox"]:checked').count());
      await page.getByRole("button", { name: "Cancel" }).click();
      if (!other) continue;
      if (carried) fail("an offer's ticks or note carried over to another goal");
      break;
    }
  }
  // The goal owner's page with no token says so, in words, and offers no button.
  const bare = await page.goto(`${base}/nye/reply`);
  if (bare.status() !== 200) fail(`/nye/reply answered ${bare.status()}`);
  await page.getByText("This link is not complete or is no longer open.").waitFor({ timeout: 10000 });
  if (await page.getByRole("button", { name: "Not now" }).isVisible()) fail("/nye/reply offers an answer with no token");
  // A link with a token (nothing is pressed, so nothing is answered) still works after a reload.
  await page.goto(`${base}/nye/reply?token=first-run-token-not-real&answer=yes`);
  await page.getByRole("button", { name: "Not now" }).waitFor({ timeout: 10000 });
  if (page.url().includes("token=")) fail("/nye/reply leaves the token in the address bar");
  await page.reload();
  await page.getByRole("button", { name: "Not now" }).waitFor({ timeout: 10000 })
    .catch(() => fail("/nye/reply loses the email link after a reload"));
  await open();

  // His item 1: the greeting and the questions are on screen as soon as the goal is in, not below the fold.
  const seesQuestions = async (p, size) => {
    await p.getByRole("heading", { name: "Let’s accomplish this together, TEST." }).waitFor({ timeout: 20000 });
    await p.waitForFunction(() => {
      const inside = (el) => { const r = el && el.getBoundingClientRect(); return !!r && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight; };
      return inside(document.querySelector("[data-follow-title]")) && inside(document.querySelector('input[name="help_workshop"]')?.closest("label"));
    }, null, { timeout: 8000 }).catch(() => fail(`at ${size}, "Let’s accomplish this together" and the first choice are not on screen after a goal is added`));
  };
  const addGoal = async (p, goal, stamp) => {
    await p.fill("#nye-name", "TEST First Run");
    await p.fill("#nye-email", `first-run-nye-${stamp}@example.test`);
    await p.fill("#nye-city", "Brooklyn");
    await p.selectOption("#nye-describe", "student");
    await p.fill("#nye-goal", goal);
    await p.check('input[name="intro_opt_in"]');
    await p.check('input[name="offer_opt_in"]');
    await p.getByRole("button", { name: "Add your goal to the wall" }).click();
  };

  if (preview) {
    // A laptop screen. The save is answered here, so this second walk writes nothing anywhere.
    const laptop = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    laptop.on("pageerror", (e) => errors.push(e.message));
    await laptop.route("**/api/nye-goal*", (route) => route.request().method() === "POST"
      ? route.fulfill({ json: { ok: true, ref: "sub_firstrunlaptop0000", wall_status: "held" } })
      : route.continue());
    await laptop.goto(`${base}/nye`);
    await addGoal(laptop, "TEST goal: laptop screen check", "laptop");
    await seesQuestions(laptop, "1280x800");
    await laptop.close();

    const stamp = Date.now().toString(36);
    const goal = `TEST goal ${stamp}: first-run check`;
    // The bot check renders on the form and mints its token on submit.
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().includes("/api/nye-goal") && r.request().method() === "POST", { timeout: 60000 }),
      addGoal(page, goal, stamp)
    ]);
    const saved = await res.json();
    if (res.status() !== 200 || saved.ok !== true) fail(`the TEST goal was not saved: ${res.status()} ${JSON.stringify(saved)}`);
    await page.locator(".nye-card--mine", { hasText: goal }).filter({ hasText: "A student in Brooklyn" }).waitFor({ timeout: 10000 });
    await shows(before + 1);
    await page.getByText("Your goal joined the wall. You opted in to receiving help. You opted in to offering help.").waitFor({ timeout: 10000 });
    await page.locator("[data-added]").waitFor({ timeout: 10000 });
    if (await page.locator("#nye-goal").isVisible()) fail("the goal form stayed open after the goal was added");

    // "What would help most" is on screen at once, then the LinkedIn step.
    await seesQuestions(page, "390x844");
    await page.getByText("What would help most with yours?").waitFor({ timeout: 10000 });
    await page.getByLabel("A workshop on it").check();
    await page.getByLabel("Pitching it at a competition").check();
    await page.fill("#nye-topic", "TEST topic");
    const helpSaves = wall.features.includes("help");
    const helped = helpSaves ? page.waitForResponse((r) => r.url().includes("/api/nye-goal") && r.request().method() === "POST", { timeout: 60000 }) : null;
    await page.getByRole("button", { name: "Continue" }).click();
    if (helped) {
      const res2 = await helped;
      if (res2.status() !== 200 || (await res2.json()).ok !== true) fail(`the TEST "what would help" answers were not saved: ${res2.status()}`);
    }
    await page.locator("[data-work-label]").waitFor({ timeout: 10000 });
    if ((await page.locator("[data-work-label]").innerText()) !== "School") fail('a student is not asked for "School"');
    await page.fill("#nye-work", "TEST School");
    await page.fill("#nye-linkedin", "linkedin.com/in/test-first-run");
    await page.fill("#nye-instagram", "@test_first_run");
    await page.fill("#nye-website", "example.test");
    const [more] = await Promise.all([
      page.waitForResponse((r) => r.url().includes("/api/nye-goal") && r.request().method() === "POST", { timeout: 60000 }),
      page.getByRole("button", { name: "Finish" }).click()
    ]);
    const added = await more.json();
    if (more.status() !== 200 || added.ok !== true) fail(`the TEST details were not saved: ${more.status()} ${JSON.stringify(added)}`);
    await page.getByText("Thanks for telling us more. Your goal is on the wall. Now see who you can help.").waitFor({ timeout: 10000 });
    const after = await open();
    if (after < before + 1) fail(`the count was not kept after a reload: ${before} then ${after}`);
    await shows(after);
    // Once Network OS saves offers: one TEST offer on this run's own TEST goal, and the card says it went.
    if (wall.features.includes("offers") && saved.wall_status === "shown") {
      await page.selectOption("[data-wall-filter]", "student");
      const mineCard = page.locator(".nye-card", { hasText: goal });
      await mineCard.getByRole("button", { name: "I can help with that" }).click();
      await page.getByLabel("Offer advice").check();
      await page.fill("#nye-offer-name", "TEST Helper");
      await page.fill("#nye-offer-email", `first-run-offer-${stamp}@example.test`);
      const [offered] = await Promise.all([
        page.waitForResponse((r) => r.url().includes("/api/nye-goal") && r.request().method() === "POST", { timeout: 60000 }),
        page.getByRole("button", { name: "Send my offer" }).click()
      ]);
      if (offered.status() !== 200 || (await offered.json()).ok !== true) fail(`the TEST offer was not saved: ${offered.status()}`);
      await page.getByRole("button", { name: "Back to the wall" }).click();
      await mineCard.getByText("Your offer was sent").waitFor({ timeout: 5000 });
    }
    console.log(`  TEST goal ${saved.ref} and its details saved (${saved.wall_status}); count ${before} -> ${after} after reload`);
  }
  if (errors.length) fail(`page errors: ${errors.join(" | ")}`);
  console.log(`FIRST_RUN OK /nye on ${host}${preview ? " with a TEST goal" : " (read only)"}`);
} catch (error) {
  console.error(`FIRST_RUN FAIL /nye on ${host}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
