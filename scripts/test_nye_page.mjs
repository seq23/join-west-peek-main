#!/usr/bin/env node
/**
 * test:nye-page: the built /nye page and the real forms.js in a browser at 390 and 320 px, with the goal
 * wall and the bot check faked in the page's network. Proves Scooter's changes of 27 Dec 2026:
 *   - question 1, then question 2 (required, with his placeholder) directly under it;
 *   - every card shows what that person needs before any tap, and each "Offer help" button carries his intro
 *     note under it (his changes of 29 Dec);
 *   - a goal open to introductions says "Offer help" and one tap sends (29 Dec); a goal closed to them (or saved before
 *     that answer) shows goal and need with no button and no note (his change of 28 Dec);
 *   - a goal keeps one key until it is saved, so a retry is the same goal;
 *   - each form carries one short privacy line; the rest is in closed fold-outs at the foot of the page;
 *   - one tap sends one offer, and a double tap still sends only one;
 *   - a visitor with nothing saved (from the New Year email) sees "See who you can help", and "Offer help"
 *     takes them to add their own goal first (29 Dec);
 *   - sent says his sentence, and every failure says his one line and nothing else.
 *
 *   node scripts/test_nye_page.mjs            (set NYE_SHOTS=<folder> to keep screenshots)
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'community');
const SENT = "Your offer to help has been sent to Scooter and the West Peek team. If it's a good fit, they'll make the connection.";
const FAILED = 'Sorry, something went wrong. Please try again later.';
const LINE = 'Your goal and the help you need show on the public wall. Privacy';
const FIT = "(If Scooter and the West Peek team believe it's a fit, they'll make an intro.)";
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript' };
const shots = process.env.NYE_SHOTS;

const WALL = {
  ok: true, count: 3, turnstile_site_key: 'site-key', features: ['help', 'offers'],
  goals: [
    { goal_id: 'goal_new', goal: 'Finish the record', label: 'A creative in Atlanta', role: 'creative', open_to_intros: true, matched: false, need: 'Introductions to <b>two</b> labels' },
    { goal_id: 'goal_old', goal: 'Open a second shop', label: 'An entrepreneur in Memphis', role: 'entrepreneur', matched: false, need: '' },
    { goal_id: 'goal_long', goal: 'Run a marathon', label: 'A professional in Dallas', role: 'professional', open_to_intros: false, matched: false, need: 'x'.repeat(180) }
  ]
};
// One widget per form, as the real one: execute(id) answers that form's callback and no other.
const TURNSTILE = `window.turnstile = { all: [], render(el, opts) { this.all.push(opts); return 'w' + (this.all.length - 1); },
  execute(id) { setTimeout(() => this.all[Number(id.slice(1))].callback('tok'), 20); }, reset() {}, remove() {}, getResponse() { return ''; } };`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local').pathname;
  const file = path.join(DIST, url === '/nye' ? 'nye.html' : path.normalize(url));
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();

/** A fresh visitor (or a remembered guest) on /nye. `answer` is what a POST gets back. */
async function visit({ width = 390, guest = false, wall = WALL, block = null, answer = () => ({ status: 200, body: { ok: true } }) } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 844 } });
  const page = await context.newPage();
  const posts = [];
  const errors = [];
  const handle = {}; // handle.reply, when set, answers the POSTs from then on
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route((url) => url.origin !== base, (route) => (
    route.request().url().startsWith('https://challenges.cloudflare.com/')
      ? route.fulfill({ contentType: 'text/javascript', body: TURNSTILE })
      : route.abort()));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    if (!request.url().includes('/api/nye-goal')) return route.abort();
    if (request.method() === 'GET') return route.fulfill({ json: wall });
    // forms.js sends FormData (multipart); read it the way the server would.
    const type = request.headers()['content-type'] || '';
    posts.push(type.includes('json') ? request.postDataJSON()
      : Object.fromEntries(await new Response(request.postDataBuffer(), { headers: { 'content-type': type } }).formData()));
    const reply = (handle.reply || answer)();
    if (!reply) return route.abort('failed');
    return route.fulfill({ status: reply.status, json: reply.body });
  });
  if (block) await page.route(block, (route) => route.abort());
  if (guest) {
    const me = { ref: 'sub_0123456789ab', email: 'sam@example.test', first: 'Sam', goal: 'Mine', label: 'A student in Austin', open: true, offered: [], ...(guest === true ? {} : guest) };
    await context.addInitScript((kept) => window.localStorage.setItem('wp-nye-me', kept), JSON.stringify(me));
  }
  await page.goto(`${base}/nye`);
  await page.locator('[data-wall-list] .nye-card__goal').first().waitFor();
  return Object.assign(handle, { page, context, posts, errors });
}

const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
const card = (page, goal) => page.locator('.nye-grid .nye-tile', { hasText: goal });
async function browse(page) {
  await page.locator('.nye-hero').getByRole('button', { name: 'See who you can help' }).click();
  await card(page, 'Finish the record').waitFor();
}
/** One tap on "Offer help" sends the offer. */
async function offer(page, goal) {
  await card(page, goal).getByRole('button', { name: 'Offer help' }).click();
}
const said = (page) => page.locator('[data-offer-form] [data-form-status]');

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test('the two questions, in order, both required, with his placeholder, at 390 and 320 px', async () => {
  for (const width of [390, 320]) {
    const v = await visit({ width });
    const goal = v.page.getByLabel('What do you want to accomplish in 2027?', { exact: true });
    const need = v.page.getByLabel('What specifically do you need help with most to accomplish that goal?', { exact: true });
    assert.equal(await goal.getAttribute('id'), 'nye-goal');
    assert.equal(await need.getAttribute('id'), 'nye-need');
    assert.equal(await need.getAttribute('placeholder'), 'introductions, help setting up AI, help creating a deck, etc');
    assert.equal(await need.getAttribute('required'), '');
    assert.equal(await need.getAttribute('maxlength'), '180');
    // Nothing to fill sits between the two questions.
    const fields = await v.page.locator('#nye-goal, #nye-goal ~ *, form input, form textarea, form select').evaluateAll(() => (
      [...document.querySelector('#nye-goal').form.querySelectorAll('input:not([type=hidden]), textarea, select')].map((f) => f.id)));
    assert.equal(fields.indexOf('nye-need'), fields.indexOf('nye-goal') + 1);
    assert.equal((await v.page.locator('#nye-need-shows').innerText()).trim(), LINE);
    assert.equal(await sideways(v.page), false, `sideways at ${width}`);
    // Both questions in one picture, the first one under the header.
    await v.page.evaluate(() => window.scrollBy(0, document.querySelector('label[for="nye-goal"]').getBoundingClientRect().top - 90));
    await shot(v.page, `form-${width}`);
    assert.deepEqual(v.errors, []);
    await v.context.close();
  }
});

test('the need shows before any tap, his note sits under each "Offer help", and one tap sends one offer', async () => {
  for (const width of [390, 320]) {
    const v = await visit({ width, guest: true });
    await browse(v.page);
    const open = card(v.page, 'Finish the record');
    const words = open.locator('.nye-tile__words');
    assert.equal(await open.locator('.nye-tile__ask').innerText(), 'Needs help with');
    assert.equal(await words.isVisible(), true, 'the need is hidden until a tap');
    assert.equal(await words.innerText(), 'Introductions to <b>two</b> labels');
    // His words, directly under the button, smaller and lighter than the goal.
    const under = async (name) => {
      const note = open.locator('button + p');
      assert.equal(await note.innerText(), FIT);
      const button = await open.getByRole('button', { name }).boundingBox();
      const box = await note.boundingBox();
      assert.ok(box.y >= button.y + button.height + 4, `the note is not under "${name}"`);
    };
    await under('Offer help');
    const look = (node) => ({ size: parseFloat(getComputedStyle(node).fontSize), color: getComputedStyle(node).color });
    const note = await open.locator('button + p').evaluate(look);
    const goal = await open.locator('.nye-card__goal').evaluate(look);
    assert.ok(note.size < goal.size && note.color !== goal.color, `the note is not small muted text: ${JSON.stringify(note)}`);
    assert.equal(await sideways(v.page), false, `sideways at ${width}`);
    await open.scrollIntoViewIfNeeded();
    await shot(v.page, `wall-need-${width}`);
    await open.getByRole('button', { name: 'Offer help' }).click();
    await v.page.getByRole('heading', { name: SENT, exact: true }).waitFor();
    assert.equal(v.posts.length, 1);
    assert.equal(v.posts[0].goal_id, 'goal_new');
    assert.equal(await sideways(v.page), false);
    await shot(v.page, `sent-${width}`);
    assert.equal((await v.page.locator('[data-pop] [data-step="offer"]').innerText()).replace(/\s+/g, ' ').trim(), `✓ ${SENT} Help someone else`);
    await v.page.getByRole('button', { name: 'Help someone else' }).click();
    assert.equal(await card(v.page, 'Finish the record').getByRole('button').isDisabled(), true);
    assert.deepEqual(v.errors, []);
    await v.context.close();
  }
});

test('a goal not open to introductions shows the goal and its need, and no "Offer help"', async () => {
  const v = await visit({ guest: true });
  await browse(v.page);
  // goal_old was saved before the introductions answer was sent: no answer reads as closed.
  for (const goal of ['Open a second shop', 'Run a marathon']) {
    await card(v.page, goal).waitFor();
    assert.equal(await card(v.page, goal).getByRole('button').count(), 0, `${goal} offers a button`);
  }
  assert.equal(await card(v.page, 'Run a marathon').locator('.nye-tile__words').innerText(), 'x'.repeat(180));
  // One note for the one button: a card that takes no offer promises no intro.
  assert.equal(await v.page.locator('.nye-grid').getByText(FIT, { exact: true }).count(), 1);
  assert.equal(await v.page.locator('.nye-grid').getByRole('button', { name: 'Offer help' }).count(), 1);
  await shot(v.page, 'closed-goals-390');
  assert.deepEqual(v.posts, []);
  assert.deepEqual(v.errors, []);
  await v.context.close();
});

test('the FAQ says a goal with the box unticked has no "Offer help" button', async () => {
  const v = await visit();
  const item = v.page.locator('.nye-faq details', { hasText: 'Do I have to tick the introductions box?' });
  await item.locator('summary').click();
  assert.equal(await item.locator('p').innerText(), 'No. Your goal and the help you need show either way. If you leave it unticked, your goal has no \u201cOffer help\u201d button.');
  await v.context.close();
});

test('a goal keeps its key until it is saved, through a failure and a reload', async () => {
  let tries = 0;
  const v = await visit({ answer: () => ((tries += 1) === 1 ? { status: 503, body: { ok: false, error: 'try_again' } } : { status: 200, body: { ok: true, wall_status: 'held', ref: 'sub_0123456789ab' } }) });
  const send = async () => {
    await v.page.getByLabel('Name', { exact: true }).fill('TEST Person');
    await v.page.getByLabel('Email', { exact: true }).first().fill('test@example.test');
    await v.page.getByLabel('City', { exact: true }).fill('Atlanta');
    await v.page.getByLabel('What do you want to accomplish in 2027?', { exact: true }).fill('TEST goal');
    await v.page.getByLabel('What specifically do you need help with most to accomplish that goal?', { exact: true }).fill('TEST need');
    const before = v.posts.length;
    await v.page.getByRole('button', { name: 'Add your goal to the wall' }).click();
    for (let i = 0; i < 100 && v.posts.length === before; i += 1) await v.page.waitForTimeout(100);
  };
  await send();
  const first = v.posts[0]?.goal_key;
  assert.match(first || '', /^[0-9a-f]{32}$/);
  await v.page.reload();
  await v.page.locator('[data-wall-list] .nye-card__goal').first().waitFor();
  await send();
  assert.equal(v.posts[1]?.goal_key, first, 'the retry is a different goal');
  const key = v.page.locator('input[name="goal_key"]');
  for (let i = 0; i < 100 && (await key.inputValue()) === first; i += 1) await v.page.waitForTimeout(100);
  assert.notEqual(await key.inputValue(), first, 'the next goal reuses the saved key');
  await v.context.close();
});

test('the longest need with no space in it stays on the screen at 390 and 320 px', async () => {
  for (const width of [390, 320]) {
    const v = await visit({ width, guest: true });
    await browse(v.page);
    const words = card(v.page, 'Run a marathon').locator('.nye-tile__words');
    assert.equal(await words.innerText(), 'x'.repeat(180));
    assert.equal(await words.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= el.closest('.nye-tile').getBoundingClientRect().right + 1), true, `the need runs off its card at ${width}`);
    assert.equal(await sideways(v.page), false, `sideways at ${width}`);
    await v.context.close();
  }
});

test('one privacy line per form, no longer than two lines on a phone, and the rest in closed fold-outs', async () => {
  for (const width of [390, 320]) {
    const v = await visit({ width });
    const lines = await v.page.locator('.nye-add form .nye-hint, .nye-add form .wpc-form__privacy').count();
    assert.equal(lines, 1, 'the goal form carries more than its one line');
    for (const selector of ['#nye-need-shows', '#nye-details .wpc-form__privacy']) {
      const rows = await v.page.locator(selector).evaluate((el) => {
        const shut = el.closest('[hidden], dialog:not([open])');
        const copy = el.cloneNode(true);
        copy.style.width = `${shut ? Math.min(window.innerWidth - 72, 320) : el.clientWidth}px`;
        (shut ? document.querySelector('.nye-add form') : el.parentElement).appendChild(copy);
        const n = copy.getBoundingClientRect().height / parseFloat(getComputedStyle(copy).lineHeight);
        copy.remove();
        return n;
      });
      assert.ok(rows > 0 && rows <= 2.2, `${selector} wraps to ${rows.toFixed(1)} lines at ${width}`);
    }
    const faq = v.page.locator('.nye-faq details');
    const count = await faq.count();
    assert.ok(count >= 4 && count <= 6, `${count} questions`);
    assert.equal(await v.page.locator('.nye-faq details[open]').count(), 0);
    for (let i = 0; i < count; i += 1) await faq.nth(i).locator('summary').click();
    assert.equal(await v.page.locator('.nye-faq details[open]').count(), count);
    assert.ok((await v.page.locator('.nye-faq').innerText()).includes('We keep your contact info private and only email you when'));
    assert.equal(await sideways(v.page), false, `sideways at ${width}`);
    await shot(v.page, `faq-${width}`);
    assert.deepEqual(v.errors, []);
    await v.context.close();
  }
});

test('the goal form tells Network OS its sender saw that the need is public', async () => {
  const v = await visit();
  await v.page.getByLabel('Name', { exact: true }).fill('TEST Person');
  await v.page.getByLabel('Email', { exact: true }).first().fill('test@example.test');
  await v.page.getByLabel('City', { exact: true }).fill('Atlanta');
  await v.page.getByLabel('What do you want to accomplish in 2027?', { exact: true }).fill('TEST goal');
  await v.page.getByLabel('What specifically do you need help with most to accomplish that goal?', { exact: true }).fill('TEST need');
  await v.page.getByRole('button', { name: 'Add your goal to the wall' }).click();
  for (let i = 0; i < 100 && !v.posts.length; i += 1) await v.page.waitForTimeout(100);
  assert.equal(v.posts[0]?.need_public, 'yes');
  await v.context.close();
});

test('a double tap on "Offer help" sends one offer, not two', async () => {
  const v = await visit({ guest: true });
  await browse(v.page);
  await card(v.page, 'Finish the record').getByRole('button', { name: 'Offer help' }).dblclick();
  await v.page.getByRole('heading', { name: SENT, exact: true }).waitFor();
  await v.page.waitForTimeout(500);
  assert.equal(v.posts.length, 1);
  await v.context.close();
});

test('a visitor with nothing saved can see who to help, and "Offer help" leads to adding their goal first', async () => {
  for (const width of [390, 320]) {
    const v = await visit({ width });
    await browse(v.page);
    const open = card(v.page, 'Finish the record');
    assert.equal(await open.locator('.nye-tile__words').innerText(), 'Introductions to <b>two</b> labels');
    assert.equal(await v.page.locator('[data-browse-title]').innerText(), 'Who can you help?');
    assert.equal(await sideways(v.page), false, `sideways at ${width}`);
    await shot(v.page, `browse-new-visitor-${width}`);
    await open.getByRole('button', { name: 'Offer help' }).click();
    await v.page.locator('[data-add-first]').waitFor();
    assert.equal(await v.page.locator('[data-browse]').isHidden(), true);
    await v.page.waitForFunction(() => document.activeElement && document.activeElement.id === 'nye-name');
    // The form is on screen, not only focused somewhere below.
    assert.equal(await v.page.evaluate(() => { const r = document.getElementById('nye-name').getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }), true, `the form is off screen at ${width}`);
    assert.equal(await v.page.locator('[data-add-first]').isVisible(), true);
    assert.equal(v.posts.length, 0, 'an offer went out with no goal behind it');
    await shot(v.page, `add-first-${width}`);
    assert.equal(await v.page.getByLabel('I\u2019m open to helping someone with theirs.').isChecked(), true, 'the helping box is not ticked');
    assert.equal(await v.page.getByLabel('Introduce me to people who could help with my goal.').isChecked(), false);
    // Their goal saves, and the next step leads straight to helping.
    await v.page.getByLabel('Email', { exact: true }).first().fill('test@example.test');
    await v.page.getByLabel('Name', { exact: true }).fill('TEST Person');
    await v.page.getByLabel('City', { exact: true }).fill('Atlanta');
    await v.page.getByLabel('What do you want to accomplish in 2027?', { exact: true }).fill('TEST goal');
    await v.page.getByLabel('What specifically do you need help with most to accomplish that goal?', { exact: true }).fill('TEST need');
    v.reply = saved;
    await v.page.getByRole('button', { name: 'Add your goal to the wall' }).click();
    await v.page.locator('[data-step="card"]').waitFor();
    assert.equal(v.posts.length, 1);
    assert.equal(v.posts[0]?.offer_opt_in, 'yes');
    await v.page.locator('[data-step="card"]').getByRole('button', { name: /see who you can help/i }).waitFor();
    assert.equal(await v.page.locator('[data-add-first]').isHidden(), true);
    // The goal they tapped is one tap away, and that tap sends the offer to it.
    const again = v.page.locator('[data-step="card"]').getByRole('button', { name: 'Send your offer', exact: true });
    assert.equal(await v.page.locator('[data-wanted-goal]').innerText(), 'Want to help with \u201cFinish the record\u201d? One tap sends your offer.');
    await again.click();
    await v.page.getByRole('heading', { name: SENT, exact: true }).waitFor();
    assert.equal(v.posts.length, 2);
    assert.equal(v.posts[1].goal_id, 'goal_new');
    assert.equal(v.posts[1].ref, 'sub_0123456789ab');
    await shot(v.page, `sent-after-add-${width}`);
    // A long goal keeps the button to two lines at most.
    const long = { ...WALL, goals: [{ ...WALL.goals[0], goal: 'Finish the record and take it on a twelve city tour with a full band and a documentary crew' }] };
    const w = await visit({ width, wall: long });
    await w.page.locator('.nye-hero').getByRole('button', { name: 'See who you can help' }).click();
    await w.page.locator('.nye-grid .nye-tile').first().getByRole('button', { name: 'Offer help' }).click();
    await w.page.locator('[data-add-first]').waitFor();
    w.reply = saved;
    await addGoal(w.page);
    const button = w.page.locator('[data-offer-wanted]');
    await button.waitFor();
    assert.ok((await w.page.locator('[data-wanted-goal]').innerText()).includes('documentary crew'), 'the goal is not said in full');
    assert.ok(await button.evaluate((el) => el.getBoundingClientRect().height <= 56), `the button wraps at ${width}`);
    assert.equal(await sideways(w.page), false);
    await shot(w.page, `wanted-long-${width}`);
    await w.context.close();
    assert.deepEqual(v.errors, []);
    await v.context.close();
  }
});

test('no "See who you can help" with offers off, or for a guest who said they are not open to helping', async () => {
  for (const [what, options] of [
    ['offers off, nothing saved', { wall: { ...WALL, features: ['help'] } }],
    ['offers off, a guest', { wall: { ...WALL, features: ['help'] }, guest: true }],
    ['a guest not open to helping', { guest: { open: false } }]
  ]) {
    const v = await visit(options);
    await v.page.waitForTimeout(300);
    assert.equal(await v.page.getByRole('button', { name: /see who you can help/i }).filter({ visible: true }).count(), 0, what);
    assert.deepEqual(v.errors, [], what);
    await v.context.close();
  }
});

test('after a reload on "Who can you help", back to the wall and "Offer help" still work', async () => {
  const v = await visit();
  await browse(v.page);
  await v.page.reload();
  await v.page.locator('[data-wall-list] .nye-card__goal').first().waitFor();
  await browse(v.page);
  await v.page.getByRole('button', { name: 'Back to the wall' }).click();
  await v.page.locator('[data-browse]').waitFor({ state: 'hidden' });
  await browse(v.page);
  await card(v.page, 'Finish the record').getByRole('button', { name: 'Offer help' }).click();
  await v.page.locator('[data-add-first]').waitFor();
  assert.equal(await v.page.locator('[data-browse]').isHidden(), true);
  assert.deepEqual(v.errors, []);
  await v.context.close();
});

test('every failed offer says the one line and nothing else', async () => {
  const failures = {
    'the door is down': () => ({ status: 503, body: { ok: false, error: 'not_saved' } }),
    'a goal that takes no offer': () => ({ status: 409, body: { ok: false, error: 'goal_not_open' } }),
    'a helper whose goal is gone': () => ({ status: 404, body: { ok: false, error: 'helper_not_found' } }),
    'a failed bot check': () => ({ status: 400, body: { ok: false, error: 'bot_check' } }),
    'the daily cap': () => ({ status: 429, body: { ok: false, error: 'daily_limit' } }),
    'an answer that is not ours': () => ({ status: 502, body: {} }),
    'no network': () => null
  };
  for (const [what, answer] of Object.entries(failures)) {
    const v = await visit({ guest: true, answer });
    await browse(v.page);
    await offer(v.page, 'Finish the record');
    await said(v.page).getByText(FAILED).waitFor({ timeout: 10000 }).catch(async () => {
      const seen = await v.page.locator('[data-offer-form]').evaluateAll((els) => els.map((el) => `${el.hidden ? 'hidden ' : ''}${el.textContent.trim().replace(/\s+/g, ' ')}`));
      assert.fail(`${what}: the line is not on screen (${v.posts.length} posts; offer form: ${seen.join(' | ')})`);
    });
    assert.equal((await said(v.page).innerText()).trim(), FAILED, what);
    assert.equal(await said(v.page).locator('a').count(), 0, what);
    const all = await v.page.locator('body').innerText();
    assert.ok(!all.includes('os@joinwestpeek.com') && !all.includes(SENT), what);
    if (what === 'the door is down') {
      // The line is on screen where the thumb is, and the offer can be tried again.
      assert.equal(await said(v.page).evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }), true);
      assert.equal(await card(v.page, 'Finish the record').getByRole('button', { name: 'Offer help' }).isEnabled(), true);
      await shot(v.page, 'failed-390');
    }
    assert.deepEqual(v.errors, [], what);
    await v.context.close();
  }
});

// Analytics (Scooter, 28 Dec 2026): one event for each confirmed save, its name and the page path only.
// The page's own click events are left out; everything else the page pushed is compared whole.
const events = (page) => page.evaluate(() => (window.dataLayer || []).map((a) => Array.from(a))
  .filter((a) => a[0] === 'event' && !a[1].startsWith('cta_')).map((a) => a.slice(1)));
const sent = (...names) => names.map((name) => [name, { page_path: '/nye' }]);
async function addGoal(page, beforeSend) {
  await page.getByLabel('Name', { exact: true }).fill('TEST Person');
  await page.getByLabel('Email', { exact: true }).first().fill('test@example.test');
  await page.getByLabel('City', { exact: true }).fill('Atlanta');
  await page.getByLabel('What do you want to accomplish in 2027?', { exact: true }).fill('TEST goal');
  await page.getByLabel('What specifically do you need help with most to accomplish that goal?', { exact: true }).fill('TEST need');
  if (beforeSend) await beforeSend();
  await page.getByRole('button', { name: 'Add your goal to the wall' }).click();
}
const saved = () => ({ status: 200, body: { ok: true, ref: 'sub_0123456789ab', wall_status: 'shown' } });

test('a new goal, what would help and tell us more each send one event, name and page path only', async () => {
  const v = await visit({ answer: saved });
  await addGoal(v.page);
  await v.page.locator('[data-step="card"] [data-tell-more]').click();
  assert.deepEqual(await events(v.page), sent('form_submit_goal'));
  await v.page.getByLabel('A workshop on it').check();
  await v.page.getByRole('button', { name: 'Continue', exact: true }).click();
  await v.page.locator('#nye-details').waitFor();
  assert.deepEqual(await events(v.page), sent('form_submit_goal', 'form_submit_what_would_help'));
  await v.page.getByLabel('Where do you work?').fill('TEST Works');
  await v.page.getByRole('button', { name: 'Finish', exact: true }).click();
  await v.page.locator('[data-step="done"]').waitFor();
  assert.deepEqual(await events(v.page), sent('form_submit_goal', 'form_submit_what_would_help', 'form_submit_tell_us_more'));
  assert.equal(v.posts.length, 3);
  assert.deepEqual(v.errors, []);
  await v.context.close();
});

test('a name typed with a comma is greeted without it', async () => {
  const v = await visit({ answer: saved });
  await addGoal(v.page, () => v.page.getByLabel('Name', { exact: true }).fill('Test, Person'));
  await v.page.locator('[data-card-title]').filter({ hasText: /\S/ }).waitFor();
  assert.equal(await v.page.locator('[data-card-title]').textContent(), 'You\u2019re on the wall, Test.');
  await v.context.close();
});

test('skipping both follow-ups sends no event for them', async () => {
  const v = await visit({ answer: saved });
  await addGoal(v.page);
  await v.page.locator('[data-step="card"] [data-tell-more]').click();
  await v.page.getByRole('button', { name: 'Continue', exact: true }).click(); // nothing ticked: a skip
  await v.page.locator('#nye-details').getByRole('button', { name: 'Skip' }).click();
  await v.page.locator('[data-step="done"]').waitFor();
  assert.deepEqual(await events(v.page), sent('form_submit_goal'));
  assert.equal(v.posts.length, 1);
  await v.context.close();
});

test('a failed goal save sends no event; the retry that saves sends one', async () => {
  let tries = 0;
  const v = await visit({ answer: () => ((tries += 1) === 1 ? { status: 503, body: { ok: false, error: 'not_saved' } } : saved()) });
  await addGoal(v.page);
  await v.page.locator('form', { has: v.page.getByRole('button', { name: 'Add your goal to the wall' }) })
    .locator('[data-form-status]').filter({ hasText: /\S/ }).waitFor();
  await v.page.waitForTimeout(300);
  assert.deepEqual(await events(v.page), []);
  await v.page.getByRole('button', { name: 'Add your goal to the wall' }).click();
  await v.page.locator('[data-step="card"]').waitFor();
  assert.deepEqual(await events(v.page), sent('form_submit_goal'));
  assert.equal(v.posts.length, 2);
  await v.context.close();
});

test('a help offer sends one event when saved, and none when refused or unreachable', async () => {
  for (const [what, answer, want] of [
    ['saved', () => ({ status: 200, body: { ok: true } }), sent('form_submit_help_offer')],
    ['refused', () => ({ status: 409, body: { ok: false, error: 'goal_not_open' } }), []],
    ['no network', () => null, []]
  ]) {
    const v = await visit({ guest: true, answer });
    await browse(v.page);
    await offer(v.page, 'Finish the record');
    if (want.length) await v.page.getByRole('heading', { name: SENT, exact: true }).waitFor();
    else await said(v.page).getByText(FAILED).waitFor({ timeout: 10000 });
    assert.deepEqual(await events(v.page), want, what);
    await v.context.close();
  }
});

test('a name, email or goal in the page address never reaches Analytics', async () => {
  const v = await visit();
  await v.page.goto(`${base}/nye?email=sam%40example.test&goal=Mine&utm_source=sam%40example.test#Sam`);
  const set = await v.page.evaluate(() => (window.dataLayer || []).map((a) => Array.from(a)).find((a) => a[0] === 'set')[1]);
  assert.equal(set.page_location, `${base}/nye`);
  assert.equal(set.page_referrer, '');
  await v.context.close();
});

test('with the Analytics script blocked, a goal still saves and the card still shows', async () => {
  const w = await visit({ answer: saved, block: /\/assets\/js\/wp-analytics\.js(\?|$)/ });
  await addGoal(w.page);
  await w.page.locator('[data-step="card"]').waitFor();
  assert.equal(await w.page.evaluate(() => !!window.WestPeekAnalytics), false, 'the script was not blocked');
  assert.deepEqual(await events(w.page), []);
  assert.deepEqual(w.errors, []);
  await w.context.close();
});

test('a goal refused at the bottom of a phone screen brings the reason into view, at 390 and 320 px', async () => {
  // Each refusal also says what to change when a two-sentence line or "St.Cloud" was read as a web address.
  const refusals = [
    { error: 'contact_in_goal', field: 'goal', says: 'add a space after the period' },
    { error: 'invalid_city', field: 'city', says: 'like St. Cloud' }
  ];
  for (const width of [390, 320]) {
    for (const { error, field, says } of refusals) {
      const v = await visit({ width, answer: () => ({ status: 422, body: { ok: false, error, field } }) });
      const button = v.page.getByRole('button', { name: 'Add your goal to the wall' });
      await addGoal(v.page, () => button.evaluate((el) => el.scrollIntoView({ block: 'end', behavior: 'instant' })));
      const reason = v.page.locator('[data-form-status]').first();
      await reason.getByText(says).waitFor({ timeout: 5000 });
      await v.page.waitForFunction(() => {
        const box = document.querySelector('[data-form-status]').getBoundingClientRect();
        return box.top >= 0 && box.bottom <= window.innerHeight + 2; // scroll positions are whole pixels
      }, null, { timeout: 3000 }).catch(() => assert.fail(`the ${field} reason is off the screen at ${width}`));
      await shot(v.page, `refused-${field}-${width}`);
      assert.deepEqual(v.errors, []);
      await v.context.close();
    }
  }
});

let failed = 0;
for (const [name, fn] of cases) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.message.split('\n').slice(0, 4).join('\n     ')}`);
  }
}
await browser.close();
server.close();
console.log(failed ? `nye-page: ${failed} of ${cases.length} failed` : `nye-page: ${cases.length} of ${cases.length} passed`);
process.exitCode = failed ? 1 : 0;
