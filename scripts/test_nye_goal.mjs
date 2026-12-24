#!/usr/bin/env node
/**
 * test:nye-goal: drives functions/api/nye-goal.js (the /nye goal wall) with a fake Turnstile, a fake
 * forms mailer and a fake Network OS door. Proves:
 *   - the public wall never carries an email, only goal_id, goal and label;
 *   - a wall that cannot be read says so (503, no count), never "0 goals";
 *   - a goal is public only when the spam read says 'real' AND the bot check passed; no model, a
 *     failed model or an unreachable bot check all keep it held;
 *   - a clear spam read, a failed bot check, a foreign origin, a filled trap, a bad entry or the daily
 *     cap saves nothing; a door that is down is a failure, never a success;
 *   - previews and TEST entries are marked test, so they stay off the live wall;
 *   - /api/lead never writes this form to the contacts tab a second time.
 */
import assert from 'node:assert/strict';
import { onRequestGet, onRequestPost } from '../functions/api/nye-goal.js';
import { writesToSheet } from '../functions/api/lead.js';

const HOST = 'joinwestpeek.com';
const PREVIEW = 'nye-2027-goals.west-peek-community.pages.dev';
const GUEST = { name: 'Ada Guest', email: 'ada@gmail.com', city: 'Atlanta', describe: 'creative', goal: 'Finish the record', wall_name: '' };

const env = () => ({
  TURNSTILE_SITE_KEY: 'site-key',
  TURNSTILE_SECRET_KEY: 'secret-key',
  FORMS_MAILER_SECRET: 'mailer-secret',
  WP_NETWORK_OS_INTAKE_URL: 'https://network.joinwestpeek.com/api/intake/site-form',
  WP_NETWORK_OS_INTAKE_SECRET: 'door-secret'
});

/** One fake world: what the door received, and how each outside service behaves. */
function world({ bot = 'ok', read = 'real', quota = true, door = 'ok', wall } = {}) {
  const posts = [];
  const gets = [];
  const e = env();
  e.FORMS_MAILER = {
    async fetch(url) {
      const path = new URL(url).pathname;
      if (path === '/quota') return Response.json({ ok: true, allowed: quota });
      if (read === 'down') return new Response('no', { status: 500 });
      if (read === 'spam') return Response.json({ ok: true, action: 'hold', reason: 'spam' });
      return Response.json({ ok: true, action: 'deliver', reason: read });
    }
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'challenges.cloudflare.com') {
      if (bot === 'unreachable') throw new Error('siteverify down');
      const host = init.body.get('response').split('|')[1];
      return Response.json(bot === 'ok' ? { success: true, hostname: host } : { success: false, 'error-codes': ['invalid-input-response'] });
    }
    if (init.method === 'POST') posts.push(JSON.parse(init.body));
    else gets.push(u.pathname + u.search);
    if (door === 'down') return new Response('<html>502</html>', { status: 502 });
    if (init.method === 'POST') return Response.json({ ok: true });
    return Response.json(wall ?? { ok: true, count: 1, goals: [{ goal_id: 'g1', goal: 'Ship it', label: 'A creative in Atlanta', email: 'leak@gmail.com', name: 'Real Name' }] });
  };
  return { env: e, posts, gets };
}

function post(w, fields = {}, { host = HOST, origin, token = `tok|${host}` } = {}) {
  const body = { ...GUEST, lead_type: 'nye_goal_2027', ...fields };
  if (token) body['cf-turnstile-response'] = token;
  const request = new Request(`https://${host}/api/nye-goal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: origin ?? `https://${host}` },
    body: JSON.stringify(body)
  });
  return onRequestPost({ request, env: w.env }).then(async (r) => ({ status: r.status, body: await r.json() }));
}

function get(w, host = HOST) {
  return onRequestGet({ request: new Request(`https://${host}/api/nye-goal`), env: w.env })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
}

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test('the wall carries goal_id, goal and label only, never an email or a name', async () => {
  const w = world();
  const r = await get(w);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.goals, [{ goal_id: 'g1', goal: 'Ship it', label: 'A creative in Atlanta' }]);
  assert.equal(r.body.count, 1);
  assert.equal(r.body.turnstile_site_key, 'site-key');
  assert.ok(!JSON.stringify(r.body).includes('@'));
});

// The site keeps no copy of a form answer: the handler has no store to write one to.
test('a submission touches no store binding on this site', async () => {
  const w = world();
  const read = new Set();
  w.env = new Proxy(w.env, { get: (target, key) => { read.add(String(key)); return target[key]; } });
  assert.equal((await post(w)).status, 200);
  const allowed = /^(TURNSTILE_|FORMS_MAILER|WP_NETWORK_OS_)/;
  assert.deepEqual([...read].filter((key) => !allowed.test(key)), []);
});

test('the live wall never asks for TEST rows; a preview does', async () => {
  const live = world();
  await get(live);
  assert.deepEqual(live.gets, ['/api/intake/goals-2027']);
  const preview = world();
  await get(preview, PREVIEW);
  assert.deepEqual(preview.gets, ['/api/intake/goals-2027?include_test=1']);
});

test('a wall that cannot be read is 503 with no count', async () => {
  for (const w of [world({ door: 'down' }), world({ wall: { ok: true } }), world({ wall: { ok: false, error: 'no' } })]) {
    const r = await get(w);
    assert.equal(r.status, 503);
    assert.equal(r.body.ok, false);
    assert.equal('count' in r.body, false);
    assert.equal(r.body.turnstile_site_key, 'site-key');
  }
  const unset = world();
  delete unset.env.WP_NETWORK_OS_INTAKE_SECRET;
  assert.equal((await get(unset)).status, 503);
});

test('the wall is the community site only', async () => {
  const w = world();
  assert.equal((await get(w, 'westpeek.ventures')).status, 404);
  assert.equal((await post(w, {}, { host: 'westpeek.ventures' })).status, 404);
  assert.equal(w.posts.length, 0);
});

test('real read and a passed bot check: shown, saved, and no email in the answer', async () => {
  const w = world();
  const r = await post(w, { intro_opt_in: 'yes' });
  assert.equal(r.status, 200);
  assert.equal(r.body.wall_status, 'shown');
  assert.deepEqual(r.body.card, { goal: 'Finish the record', label: 'A creative in Atlanta' });
  assert.ok(!JSON.stringify(r.body).includes('ada@'));
  assert.equal(w.posts.length, 1);
  assert.equal(w.posts[0].wall_status, 'shown');
  assert.equal(w.posts[0].email, 'ada@gmail.com');
  assert.equal(w.posts[0].intro_opt_in, true);
  assert.equal(w.posts[0].test, false);
});

test('the chosen wall name is the label, and intro opt-in is off unless ticked', async () => {
  const w = world();
  const r = await post(w, { wall_name: 'Ada G.' });
  assert.equal(r.body.card.label, 'Ada G.');
  assert.equal(w.posts[0].intro_opt_in, false);
});

test('anything short of a real read is saved held', async () => {
  for (const read of ['unsure', 'not_sure_enough', 'no_model', 'model_failed', 'down']) {
    const w = world({ read });
    const r = await post(w);
    assert.equal(r.body.wall_status, 'held', read);
    assert.equal(w.posts[0].wall_status, 'held', read);
  }
  const none = world();
  delete none.env.FORMS_MAILER;
  assert.equal((await post(none)).body.wall_status, 'held');
});

test('no bot verdict is saved held, even with a real read', async () => {
  for (const [opts, sent] of [[{ bot: 'unreachable' }, {}], [{}, { token: '' }]]) {
    const w = world(opts);
    const r = await post(w, {}, sent);
    assert.equal(r.status, 200);
    assert.equal(r.body.wall_status, 'held');
    assert.equal(w.posts[0].wall_status, 'held');
  }
});

test('a clear spam read is not saved', async () => {
  const w = world({ read: 'spam' });
  const r = await post(w);
  assert.equal(r.body.wall_status, 'held');
  assert.equal(w.posts.length, 0);
});

test('a failed bot check, missing keys, a foreign origin or a filled trap saves nothing', async () => {
  const failed = world({ bot: 'failed' });
  assert.equal((await post(failed)).status, 400);
  const unkeyed = world();
  delete unkeyed.env.TURNSTILE_SECRET_KEY;
  assert.equal((await post(unkeyed)).status, 503);
  const foreign = world();
  const f = await post(foreign, {}, { origin: 'https://evil.example' });
  assert.equal(f.status, 202);
  assert.equal('card' in f.body, false);
  const trap = world();
  assert.equal((await post(trap, { _gotcha: 'bot' }, { token: '' })).status, 422);
  for (const w of [failed, unkeyed, foreign, trap]) assert.equal(w.posts.length, 0);
});

test('the daily cap, and an unreadable cap on an unchecked send, save nothing', async () => {
  const over = world({ quota: false });
  assert.equal((await post(over)).status, 429);
  const blind = world();
  delete blind.env.FORMS_MAILER;
  assert.equal((await post(blind, {}, { token: '' })).status, 503);
  assert.equal(over.posts.length + blind.posts.length, 0);
});

test('bad entries are refused; the limits are inclusive', async () => {
  const w = world();
  for (const fields of [{ name: ' ' }, { email: 'not-an-email' }, { city: '' }, { goal: '' }, { goal: 'x'.repeat(181) }, { describe: 'astronaut' }]) {
    assert.equal((await post(w, fields)).status, 422, JSON.stringify(fields).slice(0, 40));
  }
  assert.equal(w.posts.length, 0);
  assert.equal((await post(w, { goal: 'x'.repeat(180) })).status, 200);
  assert.equal((await post(w, { describe: '' })).body.card.label, 'A community member in Atlanta');
});

test('an oversized body is refused before it is read', async () => {
  const w = world();
  const request = new Request(`https://${HOST}/api/nye-goal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: `https://${HOST}`, 'content-length': '999999' },
    body: JSON.stringify(GUEST)
  });
  assert.equal((await onRequestPost({ request, env: w.env })).status, 400);
  assert.equal(w.posts.length, 0);
});

test('a door that is down or unset is a failure, never a success', async () => {
  // world() swaps the global fetch, so each one is built right before its own post.
  for (const down of [true, false]) {
    const w = world({ door: down ? 'down' : 'ok' });
    if (!down) delete w.env.WP_NETWORK_OS_INTAKE_SECRET;
    const r = await post(w);
    assert.equal(r.status, 503);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.fallback_email, 'os@joinwestpeek.com');
  }
});

test('TEST entries and preview entries are marked test', async () => {
  const named = world();
  await post(named, { name: 'TEST Guest' });
  assert.equal(named.posts[0].test, true);
  const preview = world();
  await post(preview, {}, { host: PREVIEW });
  assert.equal(preview.posts[0].test, true);
});

test('/api/lead never writes a goal-wall guest to the contacts tab', async () => {
  assert.equal(writesToSheet(HOST, 'nye_goal_2027'), false);
});

const realFetch = globalThis.fetch;
const quiet = console.error;
console.error = () => {};
let failed = 0;
for (const [name, fn] of cases) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL ${name}: ${err.message.split('\n')[0]}`);
  }
}
globalThis.fetch = realFetch;
console.error = quiet;
console.log(`test:nye-goal ${cases.length - failed}/${cases.length} passed`);
process.exit(failed || cases.length === 0 ? 1 : 0);
