#!/usr/bin/env node
/**
 * test:nye-goal: drives functions/api/nye-goal.js (the /nye goal wall) with a fake Turnstile, a fake
 * forms mailer and a fake Network OS door. Proves:
 *   - the public wall never carries an email or a name, only named fields;
 *   - "what would help", "I can help with that" and the owner's reply refuse bad input, carry no
 *     contact details to the owner, and never report a save the door did not confirm;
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
const GUEST = { name: 'Ada Guest', email: 'ada@gmail.com', city: 'Atlanta', describe: 'creative', goal: 'Finish the record' };
const DETAILS = { kind: 'details', ref: 'sub_0123456789ab', email: 'ada@gmail.com', work: 'Producer', linkedin: '', instagram: '', website: '' };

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

/** The door answers `reply`; the bot check still passes. */
function wrapDoor(reply) {
  const inner = globalThis.fetch;
  return async (url, init) => (new URL(url).hostname === 'challenges.cloudflare.com' ? inner(url, init) : reply());
}

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test('the wall carries named fields only, never an email or a name', async () => {
  const w = world();
  const r = await get(w);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.goals, [{ goal_id: 'g1', goal: 'Ship it', label: 'A creative in Atlanta', role: 'creative', open_to_intros: false, matched: false }]);
  assert.equal(r.body.count, 1);
  assert.equal(r.body.turnstile_site_key, 'site-key');
  assert.ok(!JSON.stringify(r.body).includes('@'));
});

const WALL = { ok: true, count: 1, goals: [{ goal_id: 'goal_1', goal: 'Ship it', label: 'A student in Memphis', open_to_intros: true, helper_email: 'leak@gmail.com' }] };
const WANTS = { kind: 'wants', ref: 'sub_0123456789ab', email: 'ada@gmail.com', help_workshop: 'yes', help_pitch: 'yes', topic: 'Funding a film' };
const OFFER = { kind: 'offer', goal_id: 'goal_1', how_intro: 'yes', how_advice: 'yes', note: 'I have done this', name: 'Sam Helper', email: 'sam@gmail.com' };
const TOKEN = 'tok_0123456789abcdef';

test('help and offers stay off until Network OS counts approved offers', async () => {
  const off = await get(world({ wall: WALL }));
  assert.deepEqual(off.body.features, []);
  assert.equal('approved_offers' in off.body, false);
  const on = await get(world({ wall: { ...WALL, approved_offers: 2, matches: 1 } }));
  assert.deepEqual(on.body.features, ['help', 'offers']);
  assert.equal(on.body.approved_offers, 2);
  assert.equal(on.body.matches, 1);
  assert.equal(on.body.goals[0].role, 'student');
  assert.ok(!JSON.stringify(on.body).includes('@'));
});

test('a number the door sent wrong is left out, never shown as 0', async () => {
  const r = await get(world({ wall: { ...WALL, approved_offers: -1, matches: 'two' } }));
  assert.equal('approved_offers' in r.body, false);
  assert.equal('matches' in r.body, false);
});

test('only a preview without the Network OS side gets the labelled sample card', async () => {
  assert.equal((await get(world({ wall: WALL }))).body.goals.some((g) => g.sample), false);
  assert.equal((await get(world({ wall: WALL }), PREVIEW)).body.goals[0].sample, true);
  assert.equal((await get(world({ wall: { ...WALL, approved_offers: 0 } }), PREVIEW)).body.goals.some((g) => g.sample), false);
});

test('?form=1 answers the bot-check key without reading the wall', async () => {
  const w = world();
  const r = await onRequestGet({ request: new Request(`https://${HOST}/api/nye-goal?form=1`), env: w.env });
  assert.deepEqual(await r.json(), { ok: true, turnstile_site_key: 'site-key' });
  assert.equal(w.gets.length, 0);
});

test('"what would help" is saved on the sender\'s own goal, and refused when empty or unaddressed', async () => {
  const w = world();
  assert.equal((await post(w, WANTS)).status, 200);
  assert.deepEqual(w.posts[0], { kind: 'wants', submission_id: WANTS.ref, email: WANTS.email, wants: ['workshop', 'pitch'], topic: 'Funding a film' });
  for (const bad of [{ help_workshop: '', help_pitch: '', topic: '' }, { ref: 'nope' }, { email: 'x' }, { topic: 'a'.repeat(301) }]) {
    const n = world();
    assert.equal((await post(n, { ...WANTS, ...bad })).status, 422);
    assert.equal(n.posts.length, 0);
  }
});

test('an offer goes to the door with its ways; contact details, no way and the sample are refused', async () => {
  const w = world();
  assert.equal((await post(w, OFFER)).status, 200);
  const sent = w.posts[0];
  assert.equal(sent.kind, 'offer');
  assert.deepEqual(sent.ways, ['intro', 'advice']);
  assert.equal(sent.goal_id, 'goal_1');
  assert.equal(sent.name, 'Sam Helper');
  assert.match(sent.submission_id, /^sub_/);
  for (const bad of [{ note: 'write me at sam@gmail.com' }, { note: 'call 404 555 0100' }, { name: 'https://sam.example' }, { how_intro: '', how_advice: '' }, { goal_id: 'sample' }, { name: '' }, { email: 'sam' }]) {
    const n = world();
    assert.equal((await post(n, { ...OFFER, ...bad })).status, 422, JSON.stringify(bad));
    assert.equal(n.posts.length, 0);
  }
});

test('a spam read only marks an offer for the partner, and it is never reported saved when the door did not save it', async () => {
  const spam = world({ read: 'spam' });
  assert.equal((await post(spam, OFFER)).status, 200);
  assert.equal(spam.posts.length, 1);
  assert.equal(spam.posts[0].suspect, true);
  const clean = world();
  await post(clean, OFFER);
  assert.equal(clean.posts[0].suspect, false);
  assert.equal((await post(world({ door: 'down' }), OFFER)).status, 503);
  assert.equal((await post(world({ bot: 'failed' }), OFFER)).status, 400);
  assert.equal((await post(world({ quota: false }), OFFER)).status, 429);
  const closed = world();
  globalThis.fetch = wrapDoor(() => Response.json({ ok: false, error: 'not_open' }, { status: 409 }));
  const r = await post(closed, OFFER);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'goal_not_open');
});

test('the owner\'s reply needs the token and a real answer, with no bot check, and tells the truth', async () => {
  const w = world();
  const yes = await post(w, { kind: 'reply', token: TOKEN, answer: 'yes' }, { token: '' });
  assert.deepEqual([yes.status, yes.body], [200, { ok: true, answer: 'yes' }]);
  const { submission_id, ...sent } = w.posts[0];
  assert.match(String(submission_id), /\S{8,}/); // the Network OS door refuses a POST without one
  assert.deepEqual(sent, { kind: 'reply', token: TOKEN, answer: 'yes' });
  for (const [fields, status] of [[{ token: 'short', answer: 'yes' }, 404], [{ token: TOKEN, answer: 'maybe' }, 422]]) {
    const n = world();
    assert.equal((await post(n, { kind: 'reply', ...fields })).status, status);
    assert.equal(n.posts.length, 0);
  }
  assert.equal((await post(world({ door: 'down' }), { kind: 'reply', token: TOKEN, answer: 'yes' })).status, 503);
  for (const [code, status, error] of [['offer_not_found', 404, 'offer_not_found'], ['already_answered', 409, 'already_answered']]) {
    const n = world();
    globalThis.fetch = wrapDoor(() => Response.json({ ok: false, error: code }, { status }));
    const r = await post(n, { kind: 'reply', token: TOKEN, answer: 'not_now' });
    assert.deepEqual([r.status, r.body.error], [status, error]);
  }
  assert.equal((await post(world(), { kind: 'reply', token: TOKEN, answer: 'yes' }, { origin: 'https://evil.example' })).status, 202);
  const capped = world({ quota: false });
  assert.equal((await post(capped, { kind: 'reply', token: TOKEN, answer: 'yes' })).status, 429);
  assert.equal(capped.posts.length, 0);
  for (const form of ['nye_goal_help', 'nye_help_offer']) assert.equal(writesToSheet(HOST, form), false, form);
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

test('each introduction box is off unless ticked, and each is stored by its own name', async () => {
  const none = world();
  await post(none);
  assert.deepEqual([none.posts[0].intro_opt_in, none.posts[0].offer_help], [false, false]);
  const meet = world();
  await post(meet, { intro_opt_in: 'yes' });
  assert.deepEqual([meet.posts[0].intro_opt_in, meet.posts[0].offer_help], [true, false]);
  const help = world();
  await post(help, { offer_opt_in: 'yes' });
  assert.deepEqual([help.posts[0].intro_opt_in, help.posts[0].offer_help], [false, true]);
});

test('a wall name sent by an old page is dropped: the label is always role and city', async () => {
  const w = world();
  const r = await post(w, { wall_name: 'Ada G.' });
  assert.equal(r.body.card.label, 'A creative in Atlanta');
  assert.equal('wall_name' in w.posts[0], false);
});

test('all five roles are taken and read as the wall words them', async () => {
  const roles = [['creative', 'A creative'], ['entrepreneur', 'An entrepreneur'], ['professional', 'A professional'], ['student', 'A student'], ['investor', 'An investor']];
  for (const [describe, words] of roles) {
    const w = world();
    const r = await post(w, { describe });
    assert.equal(r.status, 200, describe);
    assert.equal(r.body.card.label, `${words} in Atlanta`);
    assert.equal(w.posts[0].describe, describe);
  }
});

test('contact details cannot reach the wall through the city or the goal', async () => {
  const w = world();
  for (const city of ['ada@gmail.com', 'Atlanta 404-555-0100', 'http://ada.example', 'Atlanta @adaguest']) {
    const r = await post(w, { city });
    assert.deepEqual([r.status, r.body.error, r.body.field], [422, 'invalid_city', 'city'], city);
  }
  for (const goal of ['Email me at ada@gmail.com', 'Text 404 555 0100', 'See https://ada.example', 'Follow @adaguest']) {
    const r = await post(w, { goal });
    assert.deepEqual([r.status, r.body.error, r.body.field], [422, 'contact_in_goal', 'goal'], goal);
  }
  assert.equal(w.posts.length, 0);
  for (const city of ['St. Louis', 'Washington, D.C.', 'São Paulo', "Coeur d'Alene", 'Winston-Salem']) {
    assert.equal((await post(world(), { city })).status, 200, city);
  }
  assert.equal((await post(world(), { goal: 'Run 1000 miles by 2027' })).status, 200);
});

test('a saved goal answers with its own reference, and a held spam read looks the same', async () => {
  const saved = world();
  const a = await post(saved);
  assert.match(a.body.ref, /^sub_[\w-]{8,80}$/);
  assert.equal(a.body.ref, saved.posts[0].submission_id);
  const b = await post(world({ read: 'spam' }));
  assert.match(b.body.ref, /^sub_[\w-]{8,80}$/);
  assert.deepEqual(Object.keys(a.body).sort(), Object.keys(b.body).sort());
});

test('"Tell us more" sends only the answers, the reference and the email to the door', async () => {
  const w = world();
  const r = await post(w, { ...DETAILS, linkedin: 'linkedin.com/in/ada', instagram: '@ada', website: 'ada.example' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true });
  assert.deepEqual(w.posts, [{ kind: 'details', submission_id: 'sub_0123456789ab', email: 'ada@gmail.com', work: 'Producer', linkedin: 'linkedin.com/in/ada', instagram: '@ada', website: 'ada.example' }]);
});

test('"Tell us more" with nothing filled, no reference, a bad email or a long answer is never posted', async () => {
  const w = world();
  for (const [fields, error] of [
    [{ work: '' }, 'missing_field'],
    [{ ref: '' }, 'missing_field'],
    [{ ref: 'sub_1' }, 'missing_field'],
    [{ email: 'nope' }, 'invalid_email'],
    [{ work: 'x'.repeat(121) }, 'too_long'],
    [{ linkedin: 'x'.repeat(241) }, 'too_long'],
    [{ instagram: 'x'.repeat(61) }, 'too_long'],
    [{ website: 'x'.repeat(241) }, 'too_long']
  ]) {
    const r = await post(w, { ...DETAILS, ...fields });
    assert.deepEqual([r.status, r.body.error], [422, error], JSON.stringify(fields).slice(0, 40));
  }
  assert.equal(w.posts.length, 0);
  assert.equal((await post(w, { ...DETAILS, work: 'x'.repeat(120) })).status, 200);
});

test('a checked "Tell us more" is not counted against the daily cap; an unchecked one is', async () => {
  const checked = world({ quota: false });
  assert.equal((await post(checked, DETAILS)).status, 200);
  const unchecked = world({ quota: false });
  assert.equal((await post(unchecked, DETAILS, { token: '' })).status, 429);
  assert.equal(unchecked.posts.length, 0);
});

test('"Tell us more" that the door did not add is a failure, never a success', async () => {
  for (const down of [true, false]) {
    const w = world({ door: down ? 'down' : 'ok' });
    if (!down) delete w.env.WP_NETWORK_OS_INTAKE_SECRET;
    const r = await post(w, DETAILS);
    assert.deepEqual([r.status, r.body.ok, r.body.error], [503, false, 'not_saved']);
  }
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
  assert.equal(writesToSheet(HOST, 'nye_goal_details'), false);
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
