#!/usr/bin/env node
/**
 * test:nye-goal: drives functions/api/nye-goal.js (the /nye goal wall) with a fake Turnstile, a fake
 * forms mailer and a fake Network OS door. Proves:
 *   - the public wall never carries an email or a name, only named fields;
 *   - "what would help" and the one-tap "I can help" refuse bad input, act only on a goal named
 *     by reference and email, and never report a save the door did not confirm;
 *   - a crowd shares one wall read, and a failed read shows the last good wall for 15 minutes at most;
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
const GUEST = { name: 'Ada Guest', email: 'ada@gmail.com', city: 'Atlanta', describe: 'creative', goal: 'Finish the record', need: 'Introductions to two labels' };
const DETAILS = { kind: 'details', ref: 'sub_0123456789ab', email: 'ada@gmail.com', pain_point: '', industry: '', work: 'Producer', linkedin: '', instagram: '', website: '' };

const env = () => ({
  TURNSTILE_SITE_KEY: 'site-key',
  TURNSTILE_SECRET_KEY: 'secret-key',
  FORMS_MAILER_SECRET: 'mailer-secret',
  WP_NETWORK_OS_INTAKE_URL: 'https://network.joinwestpeek.com/api/intake/site-form',
  WP_NETWORK_OS_INTAKE_SECRET: 'door-secret'
});

/** One fake world: what the door received, and how each outside service behaves. */
function world({ bot = 'ok', read = 'real', quota = true, door = 'ok', wall, savedAs } = {}) {
  const posts = [];
  const gets = [];
  const postedTo = [];
  const lanes = [];
  const e = env();
  e.FORMS_MAILER = {
    async fetch(url, init) {
      const path = new URL(url).pathname;
      if (path === '/quota') {
        lanes.push(JSON.parse(init.body).lane);
        if (quota === 'down') return new Response('no', { status: 500 });
        return Response.json({ ok: true, allowed: quota });
      }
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
    if (init.method === 'POST') { posts.push(JSON.parse(init.body)); postedTo.push(u.origin); }
    else gets.push(u.pathname + u.search);
    if (door === 'down') return new Response('<html>502</html>', { status: 502 });
    // Network OS answers with the saved row's own wall_status, which on a retry is the first try's.
    if (init.method === 'POST') return Response.json({ ok: true, wall_status: savedAs ?? posts.at(-1).wall_status });
    return Response.json(wall ?? { ok: true, count: 1, goals: [{ goal_id: 'g1', goal: 'Ship it', label: 'A creative in Atlanta', email: 'leak@gmail.com', name: 'Real Name' }] });
  };
  return { env: e, posts, gets, postedTo, lanes };
}

/** A branch preview copy's settings: no live intake address, only the preview Network OS. */
function asBranchPreview(w) {
  delete w.env.WP_NETWORK_OS_INTAKE_URL;
  w.env.WP_NETWORK_OS_PREVIEW_URL = 'https://forms-preview.west-peek-network-os.pages.dev';
  return w;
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

function get(w, host = HOST, headers = {}) {
  return onRequestGet({ request: new Request(`https://${host}/api/nye-goal`, { headers }), env: w.env })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
}
// A test run of a preview copy says so; a visitor's browser never does.
const TEST_VIEW = { 'x-wp-preview-data': 'preview' };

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
  assert.deepEqual(r.body.goals, [{ goal_id: 'g1', goal: 'Ship it', label: 'A creative in Atlanta', role: 'creative', open_to_intros: false, matched: false, need: '' }]);
  assert.equal(r.body.count, 1);
  assert.equal(r.body.turnstile_site_key, 'site-key');
  assert.ok(!JSON.stringify(r.body).includes('@'));
});

const WALL = { ok: true, count: 1, goals: [{ goal_id: 'goal_1', goal: 'Ship it', label: 'A student in Memphis', open_to_intros: true, helper_email: 'leak@gmail.com' }] };
const WANTS = { kind: 'wants', ref: 'sub_0123456789ab', email: 'ada@gmail.com', help_workshop: 'yes', help_pitch: 'yes', how_call: 'yes' };
const OFFER = { kind: 'offer', goal_id: 'goal_1', ref: 'sub_0123456789ab', email: 'ada@gmail.com' };

test('the new steps and offers stay off until Network OS says it can save them; no totals reach the page', async () => {
  const off = await get(world({ wall: WALL }));
  assert.deepEqual(off.body.features, []);
  const on = await get(world({ wall: { ...WALL, helping: true, approved_offers: 2, matches: 1 } }));
  assert.deepEqual(on.body.features, ['help', 'offers']);
  assert.equal('approved_offers' in on.body || 'matches' in on.body, false);
  assert.equal(on.body.goals[0].role, 'student');
  assert.ok(!JSON.stringify(on.body).includes('@'));
});

test('only a preview without the Network OS side gets the labelled sample card', async () => {
  assert.equal((await get(world({ wall: WALL }))).body.goals.some((g) => g.sample), false);
  assert.equal((await get(world({ wall: WALL }), PREVIEW, TEST_VIEW)).body.goals[0].sample, true);
  assert.equal((await get(world({ wall: { ...WALL, helping: true } }), PREVIEW, TEST_VIEW)).body.goals.some((g) => g.sample), false);
});

test('?form=1 answers the bot-check key without reading the wall', async () => {
  const w = world();
  const r = await onRequestGet({ request: new Request(`https://${HOST}/api/nye-goal?form=1`), env: w.env });
  assert.deepEqual(await r.json(), { ok: true, turnstile_site_key: 'site-key' });
  assert.equal(w.gets.length, 0);
});

test('"what would help" and "how could you help" are saved on the sender\'s own goal, and refused when empty or unaddressed', async () => {
  const w = world();
  assert.equal((await post(w, WANTS)).status, 200);
  assert.deepEqual(w.posts[0], { kind: 'wants', submission_id: WANTS.ref, email: WANTS.email, wants: ['workshop', 'pitch'], ways: ['call'] });
  const helperOnly = world();
  assert.equal((await post(helperOnly, { ...WANTS, help_workshop: '', help_pitch: '' })).status, 200);
  for (const bad of [{ help_workshop: '', help_pitch: '', how_call: '' }, { ref: 'nope' }, { email: 'x' }]) {
    const n = world();
    assert.equal((await post(n, { ...WANTS, ...bad })).status, 422, JSON.stringify(bad));
    assert.equal(n.posts.length, 0);
  }
});

test('one tap sends only the goal and who the sender is; nothing a caller types rides along', async () => {
  const w = world();
  assert.equal((await post(w, { ...OFFER, name: 'Forged Name', note: 'free text', how_intro: 'yes' })).status, 200);
  const { submission_id, ...sent } = w.posts[0];
  assert.match(submission_id, /^sub_/);
  assert.notEqual(submission_id, OFFER.ref);
  assert.deepEqual(sent, { kind: 'offer', host: HOST, goal_id: 'goal_1', ref: OFFER.ref, email: OFFER.email, test: false });
  for (const bad of [{ ref: '' }, { ref: 'sub_1' }, { email: 'sam' }, { goal_id: '' }, { goal_id: 'sample' }, { goal_id: '../x' }]) {
    const n = world();
    assert.equal((await post(n, { ...OFFER, ...bad })).status, 422, JSON.stringify(bad));
    assert.equal(n.posts.length, 0);
  }
});

test('an offer is never reported saved when the door refused it or did not save it', async () => {
  assert.equal((await post(world({ door: 'down' }), OFFER)).status, 503);
  assert.equal((await post(world({ bot: 'failed' }), OFFER)).status, 400);
  // Checked, it is not counted; unchecked, the daily cap holds.
  assert.equal((await post(world({ quota: false }), OFFER)).status, 200);
  assert.equal((await post(world({ quota: false }), OFFER, { token: '' })).status, 429);
  for (const [code, status, error] of [['not_open', 409, 'goal_not_open'], ['goal_not_found', 404, 'goal_not_open'], ['helper_not_found', 404, 'helper_not_found']]) {
    const n = world();
    globalThis.fetch = wrapDoor(() => Response.json({ ok: false, error: code }, { status }));
    const r = await post(n, OFFER);
    assert.equal(r.body.error, error, code);
    assert.equal(r.body.ok, false);
  }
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
  await get(preview, PREVIEW, TEST_VIEW);
  assert.deepEqual(preview.gets, ['/api/intake/goals-2027?include_test=1']);
});

/** Cloudflare's edge cache and a clock, both ours for the length of one test. */
async function atTheEdge(run) {
  const store = new Map();
  const real = Date.now;
  let clock = real();
  Date.now = () => clock;
  globalThis.caches = { default: {
    match: async (k) => store.get(String(k.url || k))?.clone(),
    put: async (k, r) => { store.set(String(k.url || k), r); }
  } };
  try { await run({ later: (ms) => { clock += ms; } }); } finally { delete globalThis.caches; Date.now = real; }
}

test('a crowd shares one wall read, and the kept copy never holds an email', () => atTheEdge(async () => {
  const w = world();
  await get(w);
  const crowd = await Promise.all(Array.from({ length: 50 }, () => get(w)));
  assert.ok(crowd.every((r) => r.status === 200 && r.body.count === 1 && r.body.turnstile_site_key === 'site-key'));
  assert.equal(w.gets.length, 1);
  assert.doesNotMatch(JSON.stringify(crowd), /leak@gmail|Real Name/);
}));

test('the wall refreshes: a new count shows after the kept copy is past its time', () => atTheEdge(async ({ later }) => {
  await get(world());
  const now = world({ wall: { ok: true, count: 9, goals: [] } });
  later(46_000);
  await get(now);
  assert.equal((await get(now)).body.count, 9);
  // Nobody came for a while: the next visitor waits for a real read, never an old wall.
  later(121_000);
  assert.equal((await get(world({ wall: { ok: true, count: 12, goals: [] } }))).body.count, 12);
}));

test('a failed read shows the last good wall for 15 minutes, then says so', () => atTheEdge(async ({ later }) => {
  await get(world());
  const down = world({ door: 'down' });
  later(5 * 60_000);
  assert.deepEqual([(await get(down)).body.count, (await get(down)).status], [1, 200]);
  assert.equal(down.gets.length, 1, 'a refused read is not repeated by the next visitor');
  later(11 * 60_000);
  const r = await get(down);
  assert.equal(r.status, 503);
  assert.ok(!('count' in r.body));
}));

test('a cold burst of 50 visitors makes one wall read', () => atTheEdge(async () => {
  const w = world();
  const crowd = await Promise.all(Array.from({ length: 50 }, () => get(w)));
  assert.equal(w.gets.length, 1);
  assert.ok(crowd.every((r) => r.status === 200 && r.body.count === 1), `${crowd.filter((r) => r.status !== 200).length} got no wall`);
}));

test('a burst just past the kept copy\'s time refreshes it once', () => atTheEdge(async ({ later }) => {
  await get(world());
  later(60_000);
  const w = world();
  await Promise.all(Array.from({ length: 50 }, () => get(w)));
  assert.equal(w.gets.length, 1);
}));

test('a cold burst on a refusing sheet reads once, says unread, and leaves the sheet alone for 5 s', () => atTheEdge(async ({ later }) => {
  const down = world({ door: 'down' });
  const crowd = await Promise.all(Array.from({ length: 50 }, () => get(down)));
  assert.ok(crowd.every((r) => r.status === 503 && !('count' in r.body)));
  assert.equal(down.gets.length, 1);
  await get(down);
  assert.equal(down.gets.length, 1, 'the marker holds the next visitor back');
  later(6_000);
  const up = world();
  assert.equal((await get(up)).status, 200, 'and it is gone after 5 s');
  assert.equal(up.gets.length, 1);
}));

test('a preview always reads fresh and never touches the live copy', () => atTheEdge(async () => {
  const w = world();
  await get(w, PREVIEW, TEST_VIEW);
  await get(w, PREVIEW, TEST_VIEW);
  await get(w);
  assert.deepEqual(w.gets, ['/api/intake/goals-2027?include_test=1', '/api/intake/goals-2027?include_test=1', '/api/intake/goals-2027']);
}));

test('the same goal sent again keeps its id; any change, or another person, gets a new one', async () => {
  const w = world();
  const first = await post(w);
  const again = await post(w);
  await post(w, { goal: 'Finish the second record' });
  await post(w, { email: 'grace@gmail.com' });
  await post(w, { intro_opt_in: 'yes' });
  const ids = w.posts.map((p) => p.submission_id);
  assert.equal(ids[0], ids[1]);
  assert.equal(first.body.ref, again.body.ref);
  assert.equal(new Set(ids).size, 4);
  assert.ok(ids.every((id) => /^sub_[0-9a-f]{40}$/.test(id)));
  // Without the door's secret the id cannot be worked out.
  const other = world();
  other.env.WP_NETWORK_OS_INTAKE_SECRET = 'another-secret';
  await post(other);
  assert.notEqual(other.posts[0].submission_id, ids[0]);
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

test('the second question is required, capped at 180 and free of contact details, and travels with the goal', async () => {
  for (const [need, error] of [
    ['', 'missing_field'],
    ['   ', 'missing_field'],
    ['x'.repeat(181), 'too_long'],
    ['Email me at ada@gmail.com', 'contact_in_goal'],
    ['Call 404 555 0100', 'contact_in_goal'],
    ['See https://ada.example', 'contact_in_goal'],
    ['DM @adaguest', 'contact_in_goal']
  ]) {
    const w = world();
    const r = await post(w, { need });
    assert.deepEqual([r.status, r.body.error, r.body.field], [422, error, 'need'], need.slice(0, 40));
    assert.equal(w.posts.length, 0);
  }
  const w = world();
  assert.equal((await post(w, { need: 'x'.repeat(180) })).status, 200);
  assert.equal(w.posts[0].need, 'x'.repeat(180));
});

test('what somebody needs reaches the wall on every goal Network OS sends it for, and nothing else private does', async () => {
  const card = { label: 'A creative in Atlanta', need: 'A lawyer', email: 'leak@gmail.com', pain_point: 'private', work: 'private' };
  const w = world({ wall: { ok: true, count: 3, goals: [
    { ...card, goal_id: 'open', goal: 'One', open_to_intros: true },
    { ...card, goal_id: 'closed', goal: 'Two', open_to_intros: false },
    { ...card, goal_id: 'old', goal: 'Three', open_to_intros: false, need: undefined }
  ] } });
  const { goals } = (await get(w)).body;
  assert.deepEqual(goals.map((g) => g.need), ['A lawyer', 'A lawyer', '']);
  assert.ok(!JSON.stringify(goals).includes('private') && !JSON.stringify(goals).includes('@'));
});

test('a stored need holding an email, phone number or web address never reaches the wall; its goal still does', async () => {
  const needs = ['write me at ada@gmail.com', 'call 404 555 0199', 'see https://example.com', 'A lawyer'];
  const w = world({ wall: { ok: true, count: 4, goals: needs.map((need, i) => ({ goal_id: `g${i}`, goal: 'Ship it', label: 'A creative in Atlanta', open_to_intros: true, need })) } });
  const { goals } = (await get(w)).body;
  assert.deepEqual(goals.map((g) => g.need), ['', '', '', 'A lawyer']);
});

test('bare web addresses stay off both fresh and cached walls', () => atTheEdge(async () => {
  const needs = ['See example.com', 'Try (www.example.co.uk/path).', 'Use version 2.1', 'Find a designer.'];
  const w = world({ wall: {
    ok: true, count: needs.length,
    goals: needs.map((need, i) => ({ goal_id: `g${i}`, goal: 'Ship it', label: 'A creative in Atlanta', need }))
  } });
  for (const response of [await get(w), await get(w)]) {
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.goals.map((g) => g.need), ['', '', 'Use version 2.1', 'Find a designer.']);
    assert.ok(response.body.goals.every((g) => g.goal === 'Ship it'));
  }
  assert.equal(w.gets.length, 1);
}));

// Ordinary words with a period inside them, or two sentences typed without a space.
const NOT_LINKS = [
  "Intro to someone at St.Louis Children's", 'A Node.js mentor', 'Vue.js and D3.js help', 'I need a designer.Thanks',
  'Money first.I can trade', 'No budget.It is urgent', 'Call me.In May', 'Meet by 5p.m. e.g. Tuesday', 'A U.S.A. tour, Ph.D. or I.T. intro', 'A Dr.Smith type in Mt.Vernon', 'Raise $2.5M', 'We met . it was great', 'Say hi to the founders . me too'
];
const LINKS = ['See example.com', 'Find me at joes-plumbing.co', 'My work is on jane.design', 'bit.ly/abc', 'WWW.ADA.ORG', 'EXAMPLE.COM', 'Example.Com', 'https://ada.example', 'see example.com.It is great',
  // A real web ending typed with capitals is an address, not the start of a next sentence.
  'JaneDoe.Org', 'JoesPlumbing.Co', 'Sam.Ai', 'OpenBakery.Shop', 'jane.Art', 'see JaneDoe.Org.It is great',
  'WestPeek.Ventures', 'JaneDoe.Photography', 'JaneDoe.Agency', 'Find JaneDoe . Org today', 'jane . com'
];

test('words with a period in them are accepted and shown on the wall, not read as web addresses', async () => {
  for (const words of NOT_LINKS) {
    for (const field of ['goal', 'need']) {
      const w = world();
      assert.equal((await post(w, { [field]: words })).status, 200, `${field}: ${words}`);
      assert.equal(w.posts[0][field], words);
    }
  }
  const stored = NOT_LINKS.map((words, i) => ({ goal_id: `g${i}`, goal: words, label: 'A creative in St. Louis', need: words }));
  const { goals } = (await get(world({ wall: { ok: true, count: stored.length, goals: stored } }))).body;
  assert.deepEqual(goals.map((g) => [g.goal, g.need]), NOT_LINKS.map((words) => [words, words]));
});

test('a web address in the goal, need or city is refused when the member submits, and nothing is saved', async () => {
  const w = world();
  for (const words of LINKS) {
    for (const field of ['goal', 'need']) {
      const r = await post(w, { [field]: words });
      assert.deepEqual([r.status, r.body.error, r.body.field], [422, 'contact_in_goal', field], `${field}: ${words}`);
    }
  }
  for (const city of ['ada.com', 'Atlanta www.ada.org', 'joes-plumbing.co']) {
    const r = await post(w, { city });
    assert.deepEqual([r.status, r.body.error, r.body.field], [422, 'invalid_city', 'city'], city);
  }
  assert.equal(w.posts.length, 0);
});

test('a stored goal or label holding a web address is left off the wall', async () => {
  const card = { label: 'A creative in Atlanta', need: 'A lawyer' };
  const w = world({ wall: { ok: true, count: 3, goals: [
    { ...card, goal_id: 'link-goal', goal: 'Grow joes-plumbing.co' },
    { ...card, goal_id: 'link-city', goal: 'Ship it', label: 'A creative in ada.com' },
    { ...card, goal_id: 'clean', goal: 'Ship it' }
  ] } });
  const { goals, count } = (await get(w)).body;
  assert.deepEqual([goals.map((g) => g.goal_id), count], [['clean'], 3]);
});

test('Network OS is told the sender saw that the need is public only when the page sent that field', async () => {
  const w = world();
  await post(w, { need_public: 'yes' });
  await post(w);
  assert.equal(w.posts[0].need_public, true);
  assert.equal('need_public' in w.posts[1], false);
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
  assert.deepEqual(w.posts, [{ kind: 'details', submission_id: 'sub_0123456789ab', email: 'ada@gmail.com', pain_point: '', industry: '', work: 'Producer', linkedin: 'linkedin.com/in/ada', instagram: '@ada', website: 'ada.example' }]);
});

test('"Tell us more" with nothing filled, no reference, a bad email or a long answer is never posted', async () => {
  const w = world();
  for (const [fields, error] of [
    [{ work: '' }, 'missing_field'],
    [{ ref: '' }, 'missing_field'],
    [{ ref: 'sub_1' }, 'missing_field'],
    [{ email: 'nope' }, 'invalid_email'],
    [{ pain_point: 'x'.repeat(201) }, 'too_long'],
    [{ industry: 'x'.repeat(201) }, 'too_long'],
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

test('a goal that is only the word TEST, or opens with the TEST marker, is marked test; a goal about a test is not', async () => {
  for (const [goal, expected] of [['TEST', true], [' test. ', true], ['TEST please ignore', true], ['[TEST] run a marathon', true],
    ['Pass the TEST in June', false], ['Test my recipes on strangers', false], ['Contest the parking ticket', false]]) {
    const w = world();
    await post(w, { goal });
    assert.equal(w.posts[0].test, expected, goal);
  }
});

test('the page\'s own key goes into the id: a retry keeps it, and the typed words alone cannot rebuild it', async () => {
  const w = world();
  await post(w, { goal_key: 'a'.repeat(32) });
  await post(w, { goal_key: 'a'.repeat(32) });
  await post(w, { goal_key: 'b'.repeat(32) });
  await post(w);
  await post(w, { goal_key: 'not a key' });
  const ids = w.posts.map((p) => p.submission_id);
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[0], ids[2]);
  assert.notEqual(ids[0], ids[3]);
  // No key, or one the page never made, is the id it always was.
  assert.equal(ids[3], ids[4]);
  assert.ok(w.posts.every((p) => !('goal_key' in p)));
});

test('a retry answers with the saved goal\'s own wall_status, not this try\'s', async () => {
  assert.equal((await post(world({ savedAs: 'held' }))).body.wall_status, 'held');
  assert.equal((await post(world({ read: 'none', savedAs: 'shown' }))).body.wall_status, 'shown');
});

test('TEST entries are marked test; a preview host alone makes nobody a TEST', async () => {
  const named = world();
  await post(named, { name: 'TEST Guest' });
  assert.equal(named.posts[0].test, true);
  const preview = world();
  await post(preview, {}, { host: PREVIEW });
  assert.equal(preview.posts[0].test, false);
  const previewNamed = asBranchPreview(world());
  await post(previewNamed, { name: 'TEST Guest' }, { host: PREVIEW });
  assert.equal(previewNamed.posts[0].test, true);
});

test('a real goal from a branch preview goes to the live records, held, inside the preview cap', async () => {
  const real = asBranchPreview(world());
  const sent = await post(real, {}, { host: PREVIEW });
  assert.equal(sent.body.wall_status, 'held');
  assert.deepEqual(real.postedTo, ['https://network.joinwestpeek.com']);
  assert.deepEqual(real.lanes, ['preview']);
  const typed = asBranchPreview(world());
  await post(typed, { name: 'TEST Guest' }, { host: PREVIEW });
  assert.deepEqual(typed.postedTo, ['https://forms-preview.west-peek-network-os.pages.dev']);
  assert.deepEqual(typed.lanes, ['preview']);
});

const LIVE = 'https://network.joinwestpeek.com';
const STORE = 'https://forms-preview.west-peek-network-os.pages.dev';

/** A branch preview whose two goal stores answer differently: { origin: [status, body] }. */
function doorsByStore(replies) {
  const w = asBranchPreview(world());
  const inner = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const { origin, hostname } = new URL(url);
    if (hostname === 'challenges.cloudflare.com' || init?.method !== 'POST' || !replies[origin]) return inner(url, init);
    w.postedTo.push(origin);
    w.posts.push(JSON.parse(init.body));
    const [status, body] = replies[origin];
    return new Response(JSON.stringify(body), { status });
  };
  return w;
}
const refusal = (status, code) => [status, { ok: false, error: code }];
const SAVED = [200, { ok: true }];

test('a preview TEST guest named only on the goal can still add details and offer help', async () => {
  for (const [sent, code] of [[DETAILS, 'goal_not_found'], [OFFER, 'helper_not_found']]) {
    const w = doorsByStore({ [LIVE]: refusal(404, code), [STORE]: SAVED });
    const res = await post(w, sent, { host: PREVIEW });
    assert.equal(res.status, 200, code);
    assert.deepEqual(w.postedTo, [LIVE, STORE], code);
    assert.deepEqual(w.posts[0], w.posts[1], 'the same row, never a second id');
  }
});

test('a preview offer the preview store knows keeps that store\'s reason', async () => {
  const w = doorsByStore({ [LIVE]: refusal(404, 'helper_not_found'), [STORE]: refusal(409, 'not_open') });
  const res = await post(w, OFFER, { host: PREVIEW });
  assert.deepEqual([res.status, res.body.error], [409, 'goal_not_open']);
});

test('the preview store is asked only when the live records do not know the sender', async () => {
  for (const [sent, live] of [[DETAILS, SAVED], [OFFER, SAVED], [OFFER, refusal(404, 'goal_not_found')], [OFFER, refusal(409, 'not_open')]]) {
    const w = doorsByStore({ [LIVE]: live, [STORE]: SAVED });
    await post(w, sent, { host: PREVIEW });
    assert.deepEqual(w.postedTo, [LIVE], JSON.stringify(live));
  }
  const production = doorsByStore({ [LIVE]: refusal(404, 'goal_not_found'), [STORE]: SAVED });
  production.env.WP_NETWORK_OS_INTAKE_URL = `${LIVE}/api/intake/site-form`;
  assert.equal((await post(production, DETAILS)).status, 503);
  assert.deepEqual(production.postedTo, [LIVE]);
});

test('when the preview store does not know the sender either, or is down, the live answer stands', async () => {
  for (const other of [refusal(404, 'helper_not_found'), [502, {}]]) {
    const w = doorsByStore({ [LIVE]: refusal(404, 'helper_not_found'), [STORE]: other });
    const res = await post(w, OFFER, { host: PREVIEW });
    assert.deepEqual([res.status, res.body.error], [404, 'helper_not_found']);
  }
  const w = doorsByStore({ [LIVE]: refusal(404, 'goal_not_found'), [STORE]: refusal(404, 'goal_not_found') });
  assert.equal((await post(w, DETAILS, { host: PREVIEW })).status, 503);
});

test('a preview goal is refused when its cap cannot be read or is used up', async () => {
  for (const [quota, status] of [['down', 503], [false, 429]]) {
    const w = asBranchPreview(world({ quota }));
    assert.equal((await post(w, {}, { host: PREVIEW })).status, status);
    assert.equal(w.posts.length, 0);
  }
});

test('a visitor to a branch preview reads the live wall, with no sample card and no TEST rows', async () => {
  const w = asBranchPreview(world());
  const res = await get(w, PREVIEW);
  assert.deepEqual(w.gets, ['/api/intake/goals-2027']);
  assert.equal(res.body.preview, false);
  assert.equal(res.body.goals.some((g) => g.sample), false);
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
