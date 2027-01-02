/**
 * The three westpeek.ventures forms (founder apply, newsletter, pitch) as a founder or LP on a phone
 * meets them. Every cell asserts what the person sees AND, locally, what was kept: one lead email at
 * the TEST inbox and one contacts row, or a plain "not sent" and nothing kept. Never a success shown
 * for something that was not delivered. Config and modes: scripts/e2e/playwright.config.mjs.
 */
import { test, expect } from '@playwright/test';

const LIVE = Boolean(process.env.E2E_BASE);
const LIVE_EMAIL = process.env.E2E_TEST_EMAIL || '';
const REAL_SENDS = (process.env.E2E_REAL_SENDS || 'iphone-safari:apply,android-chrome:newsletter,desktop-chrome:pitch,desktop-firefox:double-tap')
  .split(',').map((s) => s.trim()).filter(Boolean);

const FORMS = {
  apply: { path: '/', form: '#applyForm', fields: (who) => ({ name: who.name, email: who.email, company: who.org, city: 'Memphis', description: who.note, primary_customer: 'TEST', community_leverage: 'TEST', deck: 'https://example.com/test-deck' }) },
  newsletter: { path: '/', form: '#newsletterForm', fields: (who) => ({ email: who.email }) },
  pitch: { path: '/pitch', form: 'form[data-westpeek-form]', fields: (who) => ({ name: who.name, email: who.email, company: who.org, description: who.note, deck: 'https://example.com/test-deck' }) }
};

/** A marked TEST identity. Against a deployed site: her test inbox with +test. The live site writes it to the contacts tab; a branch preview does not. */
function identity(testInfo, label) {
  const project = testInfo.project.name;
  let email;
  if (LIVE) {
    const [local, domain] = LIVE_EMAIL.split('@');
    email = `${local}+test@${domain}`;
  } else {
    email = `owner-test+${project}-${label}@example.test`;
  }
  return { email, name: `TEST e2e ${project} ${label}`, org: 'TEST West Peek e2e', note: 'TEST submission from the forms e2e matrix. Please ignore.' };
}

async function records(request, email) {
  const res = await request.get(`/__e2e/records?email=${encodeURIComponent(email)}`);
  return res.json();
}
async function mode(request, m) {
  await request.post('/__e2e/mode', { data: m });
}

/**
 * Live mode: a cell not in E2E_REAL_SENDS runs on the real page, real widget, real token wait, and
 * its final POST is answered in the browser (never reaches the server). Returns the POSTs seen.
 */
async function guardLive(page, testInfo, cell) {
  const posts = [];
  const real = REAL_SENDS.includes(`${testInfo.project.name}:${cell}`);
  testInfo.annotations.push({ type: 'send', description: LIVE ? (real ? 'real TEST' : 'stubbed POST') : 'local handler' });
  await page.route('**/api/lead', async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.continue();
    const body = req.postData() || '';
    posts.push({ token: /cf-turnstile-response/.test(body) && !/cf-turnstile-response"\r\n\r\n\r\n/.test(body) });
    if (!LIVE || real) return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, sheet: 'ok', stubbed: true }) });
  });
  return { posts, real };
}

async function fill(page, formKey, who) {
  const spec = FORMS[formKey];
  const form = page.locator(spec.form);
  for (const [name, value] of Object.entries(spec.fields(who))) {
    await form.locator(`[name="${name}"]`).fill(value);
  }
  return form;
}

async function open(page, formKey) {
  await page.goto(FORMS[formKey].path);
  await expect(page.locator(FORMS[formKey].form)).toBeVisible();
  // Live, the bot-check widget is added to the form after GET /api/lead answers and moves the
  // button; a person taps where the button IS, so wait for the page to settle first.
  if (LIVE) await page.waitForLoadState('networkidle').catch(() => {});
}

/**
 * Press the submit button the way a person does: on a still page, where the button is. The site
 * scrolls smoothly (html { scroll-behavior: smooth }); Playwright's own Firefox click scrolls with
 * that animation and presses mid-scroll, so mouse-down lands on the button and mouse-up on the form
 * and no click happens (diagnosed live 9 Dec 2026; a real press on a still page submits).
 */
async function press(page, form, { double = false } = {}) {
  const button = form.locator('button[type="submit"]');
  await button.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  // Still = the button has not moved for 150 ms (works with JavaScript off too).
  let last = null;
  for (let i = 0; i < 50; i += 1) {
    const now = (await button.boundingBox())?.y;
    if (now !== undefined && now === last) break;
    last = now;
    await page.waitForTimeout(150);
  }
  const box = await button.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const onButton = await button.evaluate((el, [px, py]) => el.contains(document.elementFromPoint(px, py)), [x, y]);
  expect(onButton, 'the submit button is what a person would press at that spot').toBe(true);
  if (double) await page.mouse.dblclick(x, y);
  else await page.mouse.click(x, y);
}

const status = (form) => form.locator('[data-form-status]');

/**
 * Waits for the form to settle in `state`. Live, Cloudflare's real bot check may ask the browser to
 * tick its box (it always does under automation, seen 10 Dec 2026). We never tick it (never past a
 * CAPTCHA), so that cell proves nothing either way: it is reported as CHALLENGE_INTERACTIVE, its
 * own named state, never a pass and never a fail. Locally the always-pass key must never ask.
 */
async function settled(form, testInfo, state = 'ok') {
  const now = async () => ((await form.getAttribute('data-bot-check-state')) === 'interactive' ? 'challenge' : await status(form).getAttribute('data-state'));
  await expect.poll(now, { timeout: 60_000 }).toMatch(new RegExp(`^(${state}|challenge)$`));
  if ((await now()) === 'challenge') {
    expect(LIVE, 'the local always-pass key never asks for a tick').toBe(true);
    await expect(status(form), 'the person is told to tick the box, not left on "Sending…"').toContainText(/tick/i);
    testInfo.annotations.push({ type: 'CHALLENGE_INTERACTIVE', description: 'the real bot check asked for a tick; not ticked by automation, nothing sent' });
    test.skip(true, 'CHALLENGE_INTERACTIVE: the real bot check asked for a person to tick its box');
  }
}

/** The always-pass Turnstile test key (previews): every real send there must be on the checked lane. */
let liveTestKey = false;

test.beforeAll(async ({ request }) => {
  if (!LIVE) return;
  if (!LIVE_EMAIL.includes('@')) throw new Error('NAMED STOP [TEST_EMAIL_MISSING]: E2E_TEST_EMAIL (vault WP_LEAD_TEST_TO) is not set; no live TEST is sent.');
  const res = await request.get('/api/lead');
  const body = await res.json().catch(() => ({}));
  liveTestKey = /^[123]x0+AA$/.test(String(body.turnstile_site_key || ''));
  if (body.test_inbox !== 'configured') throw new Error(`NAMED STOP [TEST_INBOX_MISSING]: GET /api/lead test_inbox=${body.test_inbox}; a TEST here would reach the real lead inbox.`);
});

test.beforeEach(async ({ request }) => {
  if (!LIVE) await request.post('/__e2e/reset');
});

for (const formKey of Object.keys(FORMS)) {
  test(`${formKey}: sent, shown as received, emailed to the TEST inbox and saved`, async ({ page, request }, testInfo) => {
    const who = identity(testInfo, formKey);
    const live = await guardLive(page, testInfo, formKey);
    await open(page, formKey);
    const form = await fill(page, formKey, who);
    const answer = page.waitForResponse((r) => r.url().includes('/api/lead') && r.request().method() === 'POST');
    answer.catch(() => {}); // a CHALLENGE_INTERACTIVE cell ends before any POST; awaited below otherwise
    await press(page, form);
    await settled(form, testInfo);
    const res = await answer;
    expect(live.posts).toHaveLength(1);
    if (!LIVE) {
      const r = await records(request, who.email);
      // A founder form that passed the bot check also sends the sender the "it arrived" note.
      expect(r).toMatchObject({ leads: 1, leads_to_test_inbox: 1, notes: formKey === 'newsletter' ? 0 : 1, sheet: 1, alarms: [] });
    } else if (live.real) {
      const body = await res.json();
      testInfo.annotations.push({ type: 'server', description: `status=${res.status()} sheet=${body.sheet} lane=${body.lane} test_inbox=${body.test_inbox}` });
      // A branch preview never writes a TEST entry to the contacts tab ('skipped'); the live site does.
      const branchPreview = /^[^.]+\.[^.]+\.pages\.dev$/.test(new URL(LIVE).hostname);
      expect(body).toMatchObject({ ok: true, test_inbox: true, sheet: branchPreview ? 'skipped' : 'ok' });
      // A press before the widget loaded once posted with no token (preview, 9 Dec 2026).
      if (liveTestKey) expect(body.lane, 'the bot check passed (always-pass key)').toBe('checked');
    }
  });
}

test('double tap: one submission, one email, one row', async ({ page, request }, testInfo) => {
  const who = identity(testInfo, 'double');
  const live = await guardLive(page, testInfo, 'double-tap');
  await open(page, 'apply');
  const form = await fill(page, 'apply', who);
  await press(page, form, { double: true });
  await form.locator('button[type="submit"]').click({ force: true, noWaitAfter: true }).catch(() => {});
  await settled(form, testInfo);
  // A second tap that slipped through waits out the bot-check token (forms.js TOKEN_WAIT_MS, 15 s)
  // before it posts, so count only after that window.
  await page.waitForTimeout(17_000);
  expect(live.posts).toHaveLength(1);
  if (!LIVE) expect(await records(request, who.email)).toMatchObject({ leads: 1, notes: 1, sheet: 1 });
});

test('browser autofill fills the hidden trap: still delivered, never a fake success', async ({ page, request }, testInfo) => {
  const who = identity(testInfo, 'autofill');
  const live = await guardLive(page, testInfo, 'autofill');
  await open(page, 'apply');
  const form = await fill(page, 'apply', who);
  await form.locator('[name="_gotcha"]').evaluate((el, v) => { el.value = v; }, who.name);
  await press(page, form);
  await settled(form, testInfo);
  expect(live.posts).toHaveLength(1);
  if (!LIVE) expect(await records(request, who.email)).toMatchObject({ leads: 1, notes: 1, sheet: 1 });
});

test('bot-check widget blocked (ad blocker): still delivered', async ({ page, request }, testInfo) => {
  const who = identity(testInfo, 'blocked');
  const live = await guardLive(page, testInfo, 'widget-blocked');
  await page.route('https://challenges.cloudflare.com/**', (route) => route.abort());
  await open(page, 'apply');
  const form = await fill(page, 'apply', who);
  await press(page, form);
  await settled(form, testInfo);
  expect(live.posts).toHaveLength(1);
  if (!LIVE) expect(await records(request, who.email)).toMatchObject({ leads: 1, notes: 0, sheet: 1 });
});

test('slow network: "Sending…" while it waits, then received', async ({ page, request }, testInfo) => {
  const who = identity(testInfo, 'slow');
  const live = await guardLive(page, testInfo, 'slow');
  if (!LIVE) await mode(request, { leadDelayMs: 6000 });
  else await page.route('**/api/lead', async (route) => { await new Promise((r) => setTimeout(r, 6000)); return route.fallback(); });
  await open(page, 'apply');
  const form = await fill(page, 'apply', who);
  await press(page, form);
  await expect(status(form)).toHaveAttribute('data-state', 'pending');
  await expect(form.locator('button[type="submit"]')).toBeDisabled();
  await settled(form, testInfo);
  expect(live.posts).toHaveLength(1);
  if (!LIVE) expect(await records(request, who.email)).toMatchObject({ leads: 1, notes: 1, sheet: 1 });
});

test('offline: told plainly nothing was sent, nothing kept', async ({ page, context, request }, testInfo) => {
  const who = identity(testInfo, 'offline');
  const live = await guardLive(page, testInfo, 'offline');
  await open(page, 'apply');
  const form = await fill(page, 'apply', who);
  await context.setOffline(true);
  await press(page, form);
  await expect(status(form)).toHaveAttribute('data-state', 'error');
  await expect(status(form)).toContainText(/offline/i);
  await expect(status(form)).toContainText('@');
  await context.setOffline(false);
  expect(live.posts).toHaveLength(0);
  if (!LIVE) expect(await records(request, who.email)).toMatchObject({ leads: 0, notes: 0, sheet: 0 });
});

test('page left open 30 minutes: a fresh check, still delivered', async ({ page, request }, testInfo) => {
  const who = identity(testInfo, 'longopen');
  const live = await guardLive(page, testInfo, 'long-open');
  await page.clock.install();
  await open(page, 'apply');
  const form = await fill(page, 'apply', who);
  await page.clock.fastForward('30:00');
  await page.clock.resume();
  await press(page, form);
  await settled(form, testInfo);
  expect(live.posts).toHaveLength(1);
  if (!LIVE) expect(await records(request, who.email)).toMatchObject({ leads: 1, notes: 1, sheet: 1 });
});

test('no JavaScript: the browser posts the form and gets a plain received page', async ({ browser, request }, testInfo) => {
  test.skip(LIVE, 'live: a no-JS POST carries no bot token, so it is the capped unchecked lane; proven locally');
  const who = identity(testInfo, 'nojs');
  testInfo.annotations.push({ type: 'send', description: 'local handler' });
  const context = await browser.newContext({ ...testInfo.project.use, javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(FORMS.apply.path);
  const form = await fill(page, 'apply', who);
  await press(page, form);
  await expect(page.locator('[data-lead-result]')).toHaveAttribute('data-lead-result', 'ok');
  await testInfo.attach('no-js-result', { body: await page.screenshot(), contentType: 'image/png' });
  await context.close();
  expect(await records(request, who.email)).toMatchObject({ leads: 1, notes: 0, sheet: 1 });
});

test('contacts sheet down: the person is still received by email, and the loss alarms', async ({ page, request }, testInfo) => {
  test.skip(LIVE, 'live: the sheet cannot be broken on purpose; proven locally');
  const who = identity(testInfo, 'sheetdown');
  testInfo.annotations.push({ type: 'send', description: 'local handler' });
  await mode(request, { sheet: 'down' });
  await open(page, 'apply');
  const form = await fill(page, 'apply', who);
  await press(page, form);
  await settled(form, testInfo);
  const r = await records(request, who.email);
  expect(r.leads).toBe(1);
  expect(r.notes).toBe(1); // the contacts save failing does not hold the note back
  expect(r.sheet).toBe(0);
  expect(r.alarms.join(' ')).toMatch(/sheet_failed/);
});

test('email down on every channel: told plainly it was not sent, never a success', async ({ page, request }, testInfo) => {
  test.skip(LIVE, 'live: email cannot be broken on purpose; proven locally');
  const who = identity(testInfo, 'maildown');
  testInfo.annotations.push({ type: 'send', description: 'local handler' });
  await mode(request, { mail: 'down' });
  await open(page, 'apply');
  const form = await fill(page, 'apply', who);
  await press(page, form);
  await expect(status(form)).toHaveAttribute('data-state', 'error', { timeout: 60_000 });
  await expect(status(form)).toContainText('@');
  expect(await records(request, who.email)).toMatchObject({ leads: 0, notes: 0 });
});

test('bot check asks for a tick: the person is told so, never shown sent, nothing posted', async ({ page }, testInfo) => {
  test.skip(LIVE, 'live: the real key decides by itself when to ask; forced here with the always-ask TEST key');
  testInfo.annotations.push({ type: 'send', description: 'local handler' });
  const posts = [];
  await page.route('**/api/lead', async (route) => {
    const req = route.request();
    if (req.method() === 'POST') { posts.push(1); return route.continue(); }
    // Cloudflare's TEST site key that always shows the interactive checkbox.
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'method_not_allowed', turnstile_site_key: '3x00000000000000000000FF' }) });
  });
  await open(page, 'apply');
  const form = await fill(page, 'apply', identity(testInfo, 'challenge'));
  await press(page, form);
  await expect(form).toHaveAttribute('data-bot-check-state', 'interactive', { timeout: 30_000 });
  await expect(status(form)).toHaveAttribute('data-state', 'pending');
  await expect(status(form)).toContainText(/tick/i);
  await expect(form.locator('button[type="submit"]')).toBeDisabled();
  await expect(form.locator('[data-turnstile-holder]'), 'the box is on screen').toBeInViewport();
  await testInfo.attach('challenge', { body: await page.screenshot(), contentType: 'image/png' });
  // Past TOKEN_WAIT_MS (15 s) it is still waiting for the person, not sent without the check.
  await page.waitForTimeout(17_000);
  await expect(status(form)).toContainText(/tick/i);
  expect(posts).toHaveLength(0);
});

// A founder's deck, through the real handler and mailer. Local only: a live TEST with a file is sent by hand after review.
const testDeck = { name: 'TEST-deck.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% TEST deck from the forms e2e matrix\n') };

test('pitch deck attached: the file arrives with the lead email', async ({ page, request }, testInfo) => {
  test.skip(LIVE, 'live: the TEST deck is submitted by hand');
  const who = identity(testInfo, 'deck');
  await open(page, 'pitch');
  const form = await fill(page, 'pitch', who);
  await form.locator('input[type="file"]').setInputFiles(testDeck);
  await press(page, form);
  await settled(form, testInfo);
  await expect(page.getByText(/did not come through/i)).toHaveCount(0);
  expect(await records(request, who.email)).toMatchObject({ leads: 1, decks: 1, notes: 1, sheet: 1 });
});

test('pitch deck with the bot check blocked: nothing goes until the sender is told', async ({ page, request }, testInfo) => {
  test.skip(LIVE, 'live: the check cannot be broken on the live page for a real send');
  const who = identity(testInfo, 'deckblocked');
  await page.route('https://challenges.cloudflare.com/**', (route) => route.abort());
  await open(page, 'pitch');
  const form = await fill(page, 'pitch', who);
  await form.locator('input[type="file"]').setInputFiles(testDeck);
  await press(page, form);
  await expect(status(form)).toContainText('Nothing was sent yet');
  await expect(status(form)).toBeInViewport();
  expect(await records(request, who.email)).toMatchObject({ leads: 0, sheet: 0 });
  await press(page, form);
  await settled(form, testInfo);
  await expect(page.locator('[data-deck-note]:visible').first()).toContainText('did not come through');
  expect(await records(request, who.email)).toMatchObject({ leads: 1, decks: 0, sheet: 1 });
});

for (const path of ['/', '/pitch']) {
  test(`${path} at 320 px: no sideways scroll`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(path);
    const size = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, screen: document.documentElement.clientWidth }));
    expect(size.content).toBeLessThanOrEqual(size.screen);
  });
}
