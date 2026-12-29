#!/usr/bin/env node
/**
 * first-run for joinwestpeek.com/nye, the 2027 goal wall, in a real browser at 390px.
 *   node scripts/nye_first_run.mjs --url https://<branch>.west-peek-community.pages.dev
 * Every host: the demo's words are on the page, the wall reads, the count matches it, nothing errors.
 * Scooter's three edits (24 Dec 2026): his privacy line, the About link (followed) and the line under it.
 * The About link is underlined at rest and shows a ring on keyboard focus (25 Dec 2026).
 * Scooter's flow of 25 Dec 2026, evening: the sticky-note wall (it stands still under a pop-up), and on a
 * branch preview only: one TEST goal, the card pop-up, the two optional steps, "Who can you help" with its
 * role filter and one tap, then a reload that still knows the guest ("Welcome back").
 * His change of 27 Dec 2026: the second question, and "Offer help", the need, then "I can help" with the
 * sent line; one offer is failed on purpose (nothing leaves the browser) to see the failure line alone.
 * His second change of 27 Dec 2026: one privacy line per form, his longer line in the closed "Questions"
 * fold-outs, and the need shown to everyone, introductions box or not (preview: a TEST goal without it).
 * When today's per-address cap is already used up and this branch changes nothing a goal is saved
 * through, the TEST goal is reported NOT TESTED.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const at = process.argv.indexOf("--url");
const base = new URL(at > 0 ? process.argv[at + 1] : process.env.FIRST_RUN_URL || "").origin;
const host = new URL(base).hostname;
// A branch preview, or a local server: the only places a TEST goal is ever added.
const preview = host.endsWith(".west-peek-community.pages.dev") || host === "localhost";
const shots = process.env.NYE_SHOTS;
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
  // A preview copy reads the live wall unless asked for its own: this walk always asks, so its TEST
  // goal is read back from the preview. Registered first, so it runs after any later route's fallback.
  const testData = preview ? { "x-wp-preview-data": "preview" } : {};
  if (preview) await page.route((url) => url.origin === new URL(base).origin, (route) => route.fallback({ headers: { ...route.request().headers(), ...testData } }));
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
  for (const words of ["What do you want to accomplish in 2027?", "Learn more about West Peek"]) {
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
  if (!(await page.locator(".nye-faq").textContent()).includes("We keep your contact info private and only email you when we have something that can help you, like an invite to a West Peek event or small group built around goals like yours.")) fail("/nye is missing his privacy line");
  if ((await page.locator("#nye-need-shows").innerText()).trim() !== "Your goal and the help you need show on the public wall. Privacy") fail("the goal form is missing its one line");
  if (await page.locator(".nye-faq details[open]").count()) fail("a question is open before anyone taps it");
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

  // Sticky notes, no offer or match totals, and no filter or offer button before a goal of your own.
  if (wall.goals.length) {
    const paper = await page.locator("[data-wall-list] .nye-card__body").first().evaluate((n) => ({ tilt: getComputedStyle(n).transform, tape: getComputedStyle(n, "::before").content }));
    if (paper.tilt === "none" || paper.tape === "none") fail("the wall cards are not sticky notes");
  }
  const page1 = await page.locator("body").innerText();
  if (/offers? approved|\d+ match(es)?\b|offers? of help/i.test(page1)) fail("/nye shows offer or match totals");
  if (await page.locator("[data-filter]").isVisible() || await page.getByRole("button", { name: /^(Offer help|I can help)$/ }).count()) fail("a first visitor is offered the helping list before adding a goal");

  const running = () => page.locator("[data-wall-list]").evaluate((l) => l.getAnimations({ subtree: true }).filter((a) => a.playState === "running" && a.effect.getTiming().iterations === Infinity).length);
  const pop = page.locator("[data-pop]");
  let capped = false;
  testGoal: if (preview) {
    const stamp = Date.now().toString(36);
    const goal = `TEST goal ${stamp}: first-run check`;
    await page.fill("#nye-name", "TEST First Run");
    await page.fill("#nye-email", `first-run-nye-${stamp}@example.test`);
    await page.fill("#nye-city", "Brooklyn");
    await page.selectOption("#nye-describe", "student");
    await page.fill("#nye-goal", goal);
    await page.fill("#nye-need", `TEST need ${stamp}: help setting up AI`);
    if (shots) {
      await page.evaluate(() => window.scrollBy(0, document.querySelector('label[for="nye-goal"]').getBoundingClientRect().top - 90));
      await page.screenshot({ path: `${shots}/preview-form-390.png` });
    }
    await page.check('input[name="intro_opt_in"]');
    await page.check('input[name="offer_opt_in"]');
    const posted = () => page.waitForResponse((r) => r.url().includes("/api/nye-goal") && r.request().method() === "POST", { timeout: 60000 });
    const saves = async (answer, what) => {
      const res = await answer;
      const body = await res.json();
      if (res.status() !== 200 || body.ok !== true) fail(`the TEST ${what} was not saved: ${res.status()} ${JSON.stringify(body)}`);
      return body;
    };
    const first = posted();
    await page.getByRole("button", { name: "Add your goal to the wall" }).click();
    // A day's goals from one address are capped (workers/forms-mailer QUOTA). Repeat runs from one machine
    // can use them up; that is the guard working, so a branch that leaves the save path alone says NOT TESTED.
    const answered = await first;
    capped = answered.status() === 429 && (await answered.json()).error === "rate_limited" && !savePathChanged();
    if (capped) break testGoal;
    const saved = await saves(answered, "goal");

    await pop.getByRole("heading", { name: /(on the wall|goal is in)/ }).waitFor({ timeout: 20000 });
    if (await running()) fail("the wall kept moving behind the pop-up");
    await pop.getByRole("button", { name: "Or see who you can help" }).waitFor({ timeout: 10000 });
    // Closing the pop-up never loses the questions, and the top button now leads to helping.
    await page.keyboard.press("Escape");
    const block = page.locator("[data-added]");
    const hero = page.locator(".nye-hero");
    await block.getByRole("button", { name: "Or see who you can help" }).waitFor({ timeout: 5000 });
    if (await hero.getByRole("link", { name: "Add your goal" }).isVisible()) fail('the top button still says "Add your goal" after a goal is added');
    await hero.getByRole("button", { name: "See who you can help" }).waitFor({ timeout: 5000 });
    await block.getByRole("button", { name: "Tell us more about your goal" }).click();
    await pop.getByRole("button", { name: "Skip" }).waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await block.getByRole("button", { name: "Tell us more about your goal" }).click();
    await pop.getByRole("heading", { name: "Let’s accomplish this together, TEST." }).waitFor({ timeout: 10000 });
    if (await page.locator("#nye-topic").count()) fail("the suggest-a-topic box is still there");
    await pop.getByLabel("A workshop on it").check();
    await pop.getByLabel("Offer advice").check();
    // A preview whose Network OS side cannot save these yet skips them, and says so.
    if (wall.features.includes("help")) {
      const second = posted();
      await pop.getByRole("button", { name: "Continue" }).click();
      await saves(second, "what-would-help answers");
    } else {
      console.log("  what-would-help not sent: Network OS cannot save it yet");
      await pop.getByRole("button", { name: "Skip" }).click();
    }
    await pop.getByRole("heading", { name: "Tell us a little more." }).waitFor({ timeout: 10000 });
    await pop.getByLabel("What’s been the biggest pain point?").fill("TEST pain point");
    await pop.getByLabel("What industry are you in?").fill("TEST industry");
    await pop.getByLabel("Where do you work?").fill("TEST School");
    await pop.getByLabel("LinkedIn").fill("linkedin.com/in/test-first-run");
    await pop.getByLabel("Instagram").fill("@test_first_run");
    await pop.getByLabel("Website").fill("example.test");
    const third = posted();
    await pop.getByRole("button", { name: "Finish" }).click();
    await saves(third, "details");
    await pop.getByRole("heading", { name: "Got it, TEST. Thank you." }).waitFor({ timeout: 10000 });

    if (await block.locator("[data-tell-more]").isVisible()) fail("the questions are still offered after they were saved");
    await pop.getByRole("button", { name: "See who you can help" }).click();
    await page.getByRole("heading", { name: "Who can you help, TEST?" }).waitFor({ timeout: 10000 });
    if (await page.locator(".nye-grid", { hasText: goal }).count()) fail("the guest is offered their own goal");
    const listed = await page.locator(".nye-grid .nye-card__goal").allInnerTexts();
    // Every goal takes an offer (27 Dec 2026), so one without the introductions box is listed too.
    const closed = wall.goals.filter((g) => !g.open_to_intros && g.goal !== goal).map((g) => `“${g.goal}”`);
    if (closed.length && !listed.some((t) => closed.includes(t))) fail("no goal without the introductions box is listed");
    for (const role of ["student", "creative", "entrepreneur", "professional", "investor"]) {
      await page.selectOption("[data-filter]", role);
      const labels = await page.locator(".nye-grid .nye-card__label").allInnerTexts();
      const wanted = new RegExp(`^An? ${role} in `);
      if (labels.some((l) => !wanted.test(l))) fail(`filtered to ${role}, the list shows ${JSON.stringify(labels)}`);
      if (!labels.length && !(await page.locator("[data-browse-note]").isVisible())) fail(`filtered to ${role}, an empty list says nothing`);
    }
    await page.selectOption("[data-filter]", "");
    // One tap, on an earlier TEST goal only: no real person is ever offered help by this walk. A TEST goal
    // that already says what it needs is taken first, so the offer record carries a need.
    const tests = wall.goals.filter((g) => g.goal.startsWith("TEST goal") && g.goal !== goal);
    const pick = tests.find((g) => /^TEST need/.test(g.need || "")) || tests[0];
    if (wall.features.includes("offers") && pick) {
      const tile = page.locator(".nye-grid .nye-tile", { hasText: `“${pick.goal}”` }).first();
      await tile.getByRole("button", { name: "Offer help" }).click();
      // No need to show (a goal from before the form said it was public): the goal alone.
      const words = tile.locator(".nye-tile__words");
      const shown = (await words.count()) ? (await words.innerText()).trim() : "";
      if (shown !== pick.need) fail(`the card shows the need as ${JSON.stringify(shown)}`);
      await page.waitForTimeout(600);
      if (shots) { await tile.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${shots}/preview-wall-need-390.png` }); }
      // The failure line, on purpose: this POST is answered inside the browser and reaches no server.
      const down = (route) => route.request().method() === "POST" ? route.fulfill({ status: 503, json: { ok: false, error: "not_saved" } }) : route.fallback();
      const offerPost = (url) => url.pathname === "/api/nye-goal"; // the form posts to ?form=1
      await page.route(offerPost, down);
      await tile.getByRole("button", { name: "I can help" }).click();
      const line = page.locator("[data-offer-form] [data-form-status]");
      await line.getByText("Sorry, something went wrong.").waitFor({ timeout: 60000 });
      if ((await line.innerText()).trim() !== "Sorry, something went wrong. Please try again later.") fail(`a failed offer reads ${JSON.stringify(await line.innerText())}`);
      if (shots) await page.screenshot({ path: `${shots}/preview-failed-390.png` });
      await page.unroute(offerPost, down);
      const fourth = posted();
      await tile.getByRole("button", { name: "I can help" }).click();
      await saves(fourth, "offer");
      await pop.getByRole("heading", { name: "Your offer to help has been sent to Scooter and the West Peek team. If it's a good fit, they'll make the connection.", exact: true }).waitFor({ timeout: 10000 });
      if (shots) await page.screenshot({ path: `${shots}/preview-sent-390.png` });
      await pop.getByRole("button", { name: "Help someone else" }).click();
      await page.getByRole("button", { name: "Offer sent" }).first().waitFor({ timeout: 5000 });
      console.log(`  one-tap TEST offer saved on ${pick.goal_id}, need shown: ${shown}`);
    } else console.log("  offer not sent: no other TEST goal, or Network OS cannot save offers yet");
    await page.getByRole("button", { name: "Back to the wall" }).click();

    const after = await open();
    if (saved.wall_status === "shown" && after < before + 1) fail(`the count was not kept after a reload: ${before} then ${after}`);
    await page.getByRole("heading", { name: "Welcome back, TEST." }).waitFor({ timeout: 10000 });
    if (await page.locator("#nye-goal").isVisible()) fail("a returning guest is asked to fill the form again");
    if (await hero.getByRole("link", { name: "Add your goal" }).isVisible()) fail('a returning guest is asked to "Add your goal"');
    if (await block.locator("[data-tell-more]").isVisible()) fail("a returning guest who saved answers is asked again");
    await hero.getByRole("button", { name: "See who you can help" }).click();
    await page.getByRole("heading", { name: "Who can you help, TEST?" }).waitFor({ timeout: 10000 });
    // The wall now carries this guest's own goal: it is still not theirs to help with.
    await page.locator(".nye-grid .nye-tile").first().waitFor({ timeout: 10000 });
    if (await page.locator(".nye-grid", { hasText: goal }).count()) fail("the guest is offered their own goal after a reload");
    await page.goBack();
    await page.getByRole("button", { name: "Not you? Add your own goal" }).click();
    await page.locator("#nye-goal").waitFor({ timeout: 5000 });
    await hero.getByRole("link", { name: "Add your goal" }).waitFor({ timeout: 5000 });

    // A guest not open to helping: the questions stay reachable, no helping list, no second "Add your goal".
    await page.fill("#nye-name", "TEST Closed");
    await page.fill("#nye-email", `first-run-nye-closed-${stamp}@example.test`);
    await page.fill("#nye-city", "Brooklyn");
    await page.fill("#nye-goal", `TEST goal ${stamp}: not open to helping`);
    await page.fill("#nye-need", `TEST need ${stamp}: shown without the introductions box`);
    const shut = posted();
    await page.getByRole("button", { name: "Add your goal to the wall" }).click();
    await saves(shut, "second goal");
    await pop.getByRole("heading", { name: /(on the wall|goal is in)/ }).waitFor({ timeout: 20000 });
    await page.keyboard.press("Escape");
    const reachable = async (when) => {
      await block.getByRole("button", { name: "Tell us more about your goal" }).waitFor({ timeout: 10000 });
      if (await hero.getByRole("link", { name: "Add your goal" }).isVisible()) fail(`${when}: "Add your goal" still shows`);
      if (await page.getByRole("button", { name: /see who you can help/i }).count()) fail(`${when}: a guest not open to helping is offered the list`);
    };
    await reachable("after adding");
    await open();
    await reachable("on return");
    // Neither box ticked: the need is on the wall all the same (a held goal is not on the wall at all).
    const last = await (await page.request.get(`${base}/api/nye-goal`, { headers: testData })).json();
    const bare = last.goals.find((g) => g.goal === `TEST goal ${stamp}: not open to helping`);
    if (bare && bare.need !== `TEST need ${stamp}: shown without the introductions box`) fail(`a goal without the introductions box shows its need as ${JSON.stringify(bare.need)}`);
    console.log(`  TEST goal without the introductions box: need on the wall ${JSON.stringify(bare ? bare.need : "(goal not on the wall)")}`);
    console.log(`  TEST goal ${saved.ref} and its answers saved (${saved.wall_status}); count ${before} -> ${after} after reload`);
  }
  if (errors.length) fail(`page errors: ${errors.join(" | ")}`);
  console.log(`FIRST_RUN OK /nye on ${host}${capped ? " (read only; TEST goal NOT TESTED: today's per-address cap is used up, and this branch leaves the save path alone)" : preview ? " with a TEST goal" : " (read only)"}`);
} catch (error) {
  console.error(`FIRST_RUN FAIL /nye on ${host}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
