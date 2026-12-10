// The hourly lead watch (functions/_lib/lead-watch.mjs) on the forms-mailer Worker, run under Node
// against a fake KV (list with metadata, pages and expiry), a fake Cloudflare analytics API, a fake
// Network OS check door and a recording mailer. Every outage ends as a named stop or an alert, never a
// silent pass; every alert is emailed once (a missing lead, or an outage, at most once a day).
// Run in CI by .github/workflows/entity-validation.yml ("Hourly lead watch").
import worker, { sendWatchMail } from '../workers/forms-mailer/src/index.js';
import {
  runLeadWatch, watchAlive, recordLead, contactEmailHash, WATCH_CRON, ALIVE_CRON, CONTACT_AFTER_MS
} from '../functions/_lib/lead-watch.mjs';
import { readFileSync } from 'node:fs';

let cases = 0;
const failures = [];
function check(name, cond, detail = '') { cases += 1; if (!cond) failures.push(`${name}${detail ? ` - ${String(detail).slice(0, 400)}` : ''}`); }

const H = 3600000;
const OWNER = 'owner-alerts@example.test';
const SECRET = 'intake-secret-0123456789';

/** KV with list(): prefix, cursor pages of `pageSize`, metadata and expiration, like Workers KV. */
function fakeKV({ pageSize = 1000, listDown = false, putDown = false } = {}) {
  const m = new Map();
  return {
    m,
    async get(k) { return m.has(k) ? m.get(k).value : null; },
    async put(k, value, o = {}) { if (putDown) throw new Error('KV PUT failed: 503'); m.set(k, { value, metadata: o.metadata, expiration: o.expiration ?? (o.expirationTtl ? 2e9 : undefined) }); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '', cursor } = {}) {
      if (listDown) throw new Error('KV list failed: 503');
      const names = [...m.keys()].filter((k) => k.startsWith(prefix)).sort();
      const from = cursor ? Number(cursor) : 0;
      const page = names.slice(from, from + pageSize);
      const done = from + pageSize >= names.length;
      return { keys: page.map((name) => ({ name, metadata: m.get(name).metadata, expiration: m.get(name).expiration })), list_complete: done, ...(done ? {} : { cursor: String(from + pageSize) }) };
    }
  };
}

/** Cloudflare + Network OS. cf: [{host, hour, status, count, sample}] ; contacts: Set of hashes. */
function fakeNet({ cf = [], contacts = new Set(), cfDown = false, sampled = false, doorDown = false, doorEmpty = false, zoneMissing = false } = {}) {
  const calls = { door: [], graphql: 0 };
  async function fetchFn(url, init = {}) {
    const u = String(url);
    if (u.startsWith('https://api.cloudflare.com/client/v4/zones?name=')) {
      if (cfDown) return new Response('down', { status: 503 });
      const name = new URL(u).searchParams.get('name');
      return Response.json({ success: true, result: zoneMissing ? [] : [{ id: `zone-${name}` }] });
    }
    if (u === 'https://api.cloudflare.com/client/v4/graphql') {
      calls.graphql += 1;
      const { variables } = JSON.parse(init.body);
      const host = variables.z.replace('zone-', '');
      const a = Date.parse(variables.a); const b = Date.parse(variables.b);
      const groups = cf.filter((r) => r.host === host && r.hour >= a && r.hour < b)
        .map((r) => ({ count: r.count, avg: { sampleInterval: sampled ? 10 : 1 }, dimensions: { datetimeHour: new Date(r.hour).toISOString(), edgeResponseStatus: r.status } }));
      return Response.json({ data: { viewer: { zones: [{ httpRequestsAdaptiveGroups: groups }] } } });
    }
    if (u === 'https://network.joinwestpeek.com/api/intake/site-form-check') {
      const body = JSON.parse(init.body);
      calls.door.push({ secret: init.headers['x-wp-network-os-intake-secret'], hashes: body.hashes });
      if (doorDown) return Response.json({ ok: false, error: 'Google Sheets column read failed' }, { status: 503 });
      if (doorEmpty) return Response.json({ ok: true, found: [], contacts_read: 0 });
      return Response.json({ ok: true, found: body.hashes.filter((h) => contacts.has(h)), contacts_read: 4777 });
    }
    throw new Error(`unexpected fetch ${u}`);
  }
  return { fetchFn, calls };
}

function mailer({ down = false } = {}) {
  const sent = [];
  return { sent, send: async (m) => { if (down) throw new Error('both channels failed'); sent.push(m); } };
}
const env = (kv, extra = {}) => ({ ALARMS: kv, WATCH_ALERT_TO: OWNER, CF_ANALYTICS_TOKEN: 'cf-token', WP_NETWORK_OS_INTAKE_SECRET: SECRET, ...extra });
const quiet = () => {};
const logs = [];
const log = (l) => logs.push(l);

// A fixed clock: Thu 10 Dec 2026 15:25 UTC (09:25 CST).
const T0 = Date.parse('2026-12-10T15:25:00Z');
async function lead(kv, { at, host = 'westpeek.ventures', email = 'founder@acme.co', sheet = 'ok', delivered = true, error = null, test = false, form = 'founder_apply' }) {
  await recordLead(kv, { host, form, delivered, sheet, error, test, email_hash: await contactEmailHash(email) }, at);
}
const run = (kv, net, m, nowMs, extra) => runLeadWatch(env(kv, extra), { nowMs, fetchFn: net.fetchFn, send: m.send, log });

// 1. The hash is the one Network OS computes (pinned in west-peek-network-os tests/domain/site-form-check.mjs).
check('hash: pinned value shared with Network OS', await contactEmailHash('  Founder@Example.TEST ') === '1def60b5410b0e92a0301eef0bbae8062ce4fa207b1b5158e2424581e93ad1b0');

// 2. A healthy hour: leads found in contacts, only 2xx. No alert, a run record, leads marked found.
{
  const kv = fakeKV(); const m = mailer();
  await lead(kv, { at: T0 - 40 * 60000 });
  await lead(kv, { at: T0 - 50 * 60000, host: 'www.joinwestpeek.com', email: 'member@acme.co', form: 'community_join' });
  const net2 = fakeNet({ contacts: new Set([await contactEmailHash('founder@acme.co'), await contactEmailHash('member@acme.co')]), cf: [{ host: 'westpeek.ventures', hour: Date.parse('2026-12-10T14:00:00Z'), status: 200, count: 1 }, { host: 'joinwestpeek.com', hour: Date.parse('2026-12-10T14:00:00Z'), status: 200, count: 1 }] });
  logs.length = 0;
  const r = await run(kv, net2, m, T0);
  check('healthy: no stop, no alert, no email', r.stop === null && r.alerts === 0 && m.sent.length === 0, JSON.stringify(r));
  check('healthy: census counts what it read (2 answers, 2 leads due, 2 found)', r.census.answers === 2 && r.census.due === 2 && r.census.contactsFound === 2 && r.census.ledger === 2, JSON.stringify(r.census));
  check('healthy: the OUTPUT census line is logged', logs.some((l) => /^OUTPUT 2 POST \/api\/lead answers checked/.test(l)), logs.join('\n'));
  const last = JSON.parse(await kv.get('watch:last_run'));
  check('healthy: watch:last_run and watch:run:<hour> are written', last.ran_at === T0 && kv.m.has('watch:run:2026-12-10T15'), JSON.stringify(last));
  check('healthy: the door got hashes only, with the secret', net2.calls.door.length === 1 && net2.calls.door[0].secret === SECRET && !JSON.stringify(net2.calls.door).includes('@'));
  const again = await run(kv, net2, m, T0 + H);
  check('healthy: a found lead is not asked about again', net2.calls.door.length === 1 && again.census.due === 0, JSON.stringify(again.census));
  check('healthy: ledger holds no email address', ![...kv.m.values()].some((v) => JSON.stringify(v).includes('@')));
}

// 3. sheet_failed and handler_crashed: alerted the same hour, once.
{
  const kv = fakeKV(); const m = mailer();
  await lead(kv, { at: T0 - 5 * 60000, sheet: 'failed' });
  await recordLead(kv, { host: 'joinwestpeek.com', form: 'unknown', delivered: false, error: 'handler_crashed', sheet: undefined }, T0 - 10 * 60000);
  const net = fakeNet({ contacts: new Set([await contactEmailHash('founder@acme.co')]) });
  const r = await run(kv, net, m, T0);
  const text = m.sent[0] && m.sent[0].text;
  check('sheet_failed + crash: one email with both, to her alert inbox', m.sent.length === 1 && m.sent[0].to === OWNER && /sheet_failed/.test(text) && /handler_crashed/.test(text), JSON.stringify(m.sent));
  check('alert email carries no email address, only ids', !/@/.test(text) && /id \d{13}:/.test(text), text);
  check('a lead 5 minutes old is not yet due for the contacts check', r.census.due === 0 && net.calls.door.length === 0, JSON.stringify(r.census));
  await run(kv, net, m, T0 + H);
  check('sheet_failed + crash: not emailed a second time', m.sent.length === 1, m.sent.length);
}

// 4. Accepted lead with no contacts row: 30-minute boundary, daily repeat while missing, TEST never alerted.
{
  const kv = fakeKV(); const m = mailer();
  await lead(kv, { at: T0 - CONTACT_AFTER_MS + 60000, email: 'young@acme.co' });       // 29 min: not due
  await lead(kv, { at: T0 - CONTACT_AFTER_MS, email: 'exactly30@acme.co' });            // 30 min: due
  await lead(kv, { at: T0 - 2 * H, email: 'lost@acme.co' });                           // missing
  await lead(kv, { at: T0 - 2 * H, email: 'tester@acme.co', test: true });             // TEST, missing
  const net = fakeNet({ contacts: new Set([await contactEmailHash('exactly30@acme.co'), await contactEmailHash('young@acme.co')]) });
  const r = await run(kv, net, m, T0);
  check('nocontact: 29 min not due, 30 min due (found), lost one missing, TEST counted not alerted',
    r.census.due === 3 && r.census.contactsFound === 1 && r.census.contactsMissing === 1 && r.census.testMissing === 1 && r.alerts === 1, JSON.stringify(r.census));
  check('nocontact: emailed with the minutes it has been missing', m.sent.length === 1 && /NO row in Network OS contacts 120 minutes/.test(m.sent[0].text), m.sent[0] && m.sent[0].text);
  await run(kv, net, m, T0 + H);
  check('nocontact: still missing the same Central day is not emailed again', m.sent.length === 1, m.sent.length);
  // Next Central day: 06:00 UTC is midnight CST. 11 Dec 06:30 UTC.
  await run(kv, net, m, Date.parse('2026-12-11T06:30:00Z'));
  check('nocontact: still missing the next Central day is emailed again (at most daily)', m.sent.length === 2 && /NO row/.test(m.sent[1].text), m.sent.length);
  const lateNight = fakeKV(); const m2 = mailer();
  await lead(lateNight, { at: Date.parse('2026-12-11T04:00:00Z'), email: 'late@acme.co' });
  await run(lateNight, fakeNet(), m2, Date.parse('2026-12-11T05:30:00Z'));  // 23:30 CST, 10 Dec
  await run(lateNight, fakeNet(), m2, Date.parse('2026-12-11T06:25:00Z'));  // 00:25 CST, 11 Dec
  check('nocontact: the day turns at Central midnight, not UTC', m2.sent.length === 2, m2.sent.length);
}

// 5. Any 5xx: alerted; the next hour of the same outage folded; a new outage a day later emailed.
{
  const kv = fakeKV(); const m = mailer();
  const h14 = Date.parse('2026-12-10T14:00:00Z');
  const cf = [{ host: 'westpeek.ventures', hour: h14, status: 502, count: 2 }, { host: 'westpeek.ventures', hour: h14, status: 200, count: 3 }];
  const r = await run(kv, fakeNet({ cf }), m, T0);
  check('5xx: emailed the same hour with the count and the site', m.sent.length === 1 && /westpeek\.ventures: Cloudflare answered 2 lead-form sends/.test(m.sent[0].text) && r.census.errors5xx === 2, JSON.stringify(m.sent));
  const cf2 = [...cf, { host: 'westpeek.ventures', hour: h14 + H, status: 503, count: 1 }];
  const r2 = await run(kv, fakeNet({ cf: cf2 }), m, T0 + H);
  check('5xx: the next hour of the same outage is folded, not emailed', m.sent.length === 1 && r2.alerts === 2, JSON.stringify(r2));
  const cf3 = [{ host: 'joinwestpeek.com', hour: h14 + H, status: 500, count: 1 }];
  await run(fakeKV(), fakeNet({ cf: cf3 }), m, T0 + H);
  check('5xx on joinwestpeek.com is watched too', m.sent.length === 2 && /joinwestpeek\.com: Cloudflare answered 1/.test(m.sent[1].text));
  const later = h14 + 30 * H;
  await run(kv, fakeNet({ cf: [{ host: 'westpeek.ventures', hour: later, status: 500, count: 1 }, { host: 'westpeek.ventures', hour: later - H, status: 500, count: 1 }] }), m, later + 25 * 60000);
  check('5xx: an outage running on past a day is emailed again', m.sent.length === 3, m.sent.length);
  const fourXX = await run(fakeKV(), fakeNet({ cf: [{ host: 'westpeek.ventures', hour: h14, status: 429, count: 4 }] }), mailer(), T0);
  check('a 429 cap answer is counted, never a 5xx alert', fourXX.alerts === 0 && fourXX.census.answers === 4, JSON.stringify(fourXX));
}

// 6. Network OS unreadable: a stop emailed once a Central day; other alerts still go; never "found".
{
  const kv = fakeKV(); const m = mailer();
  await lead(kv, { at: T0 - 2 * H, email: 'lost@acme.co' });
  await lead(kv, { at: T0 - 5 * 60000, sheet: 'failed', email: 'other@acme.co' });
  const r = await run(kv, fakeNet({ doorDown: true }), m, T0);
  check('door down: NAMED STOP [CONTACTS_UNREADABLE], contacts not claimed checked', r.stop === 'CONTACTS_UNREADABLE' && r.census.contactsRead === false && r.census.contactsMissing === 0, JSON.stringify(r));
  check('door down: the sheet_failed alert still goes, and the stop email goes', m.sent.length === 2 && m.sent.some((x) => /could not check: CONTACTS_UNREADABLE/.test(x.subject)) && m.sent.some((x) => /sheet_failed/.test(x.text)), JSON.stringify(m.sent.map((x) => x.subject)));
  await run(kv, fakeNet({ doorDown: true }), m, T0 + H);
  check('door down: the stop is not emailed twice the same Central day', m.sent.length === 2, m.sent.length);
  const kvE = fakeKV(); await lead(kvE, { at: T0 - 2 * H });
  const empty = await run(kvE, fakeNet({ doorEmpty: true }), mailer(), T0);
  check('door answers ok with 0 contacts read: a stop, never "missing" or "found"', empty.stop === 'CONTACTS_UNREADABLE' && empty.census.contactsFound === 0 && empty.census.contactsMissing === 0, JSON.stringify(empty));
  const noSecret = fakeKV(); await lead(noSecret, { at: T0 - 2 * H });
  const ns = await run(noSecret, fakeNet(), mailer(), T0, { WP_NETWORK_OS_INTAKE_SECRET: '' });
  check('no intake secret: NAMED STOP [MISSING_SECRET]', ns.stops.includes('MISSING_SECRET') && ns.census.contactsRead === false, JSON.stringify(ns));
}

// 7. Cloudflare unreadable, sampled, zone missing, or no token: a stop; the ledger is still checked.
for (const [why, opts, extra, reason] of [['down', { cfDown: true }, {}, 'CF_UNREADABLE'], ['sampled', { sampled: true }, {}, 'CF_SAMPLED'], ['zone missing', { zoneMissing: true }, {}, 'CF_UNREADABLE'], ['no token', {}, { CF_ANALYTICS_TOKEN: '' }, 'MISSING_SECRET']]) {
  const kv = fakeKV(); const m = mailer();
  await lead(kv, { at: T0 - 5 * 60000, sheet: 'failed' });
  const r = await run(kv, fakeNet({ ...opts, cf: [{ host: 'westpeek.ventures', hour: Date.parse('2026-12-10T14:00:00Z'), status: 500, count: 1 }] }), m, T0, extra);
  check(`Cloudflare ${why}: NAMED STOP [${reason}], answers "not read", ledger alert still sent`, r.stop === reason && r.census.answers === null && r.census.cfRead === false && m.sent.some((x) => /sheet_failed/.test(x.text)), JSON.stringify(r));
}

// 8. No alert inbox, or the email fails: ALERT_NOT_SENT, alerts not marked sent, sent next run.
{
  const kv = fakeKV();
  await lead(kv, { at: T0 - 5 * 60000, sheet: 'failed' });
  const dead = mailer({ down: true });
  const r = await run(kv, fakeNet(), dead, T0);
  check('email fails: NAMED STOP [ALERT_NOT_SENT]', r.stops.includes('ALERT_NOT_SENT') && r.emailed === 0, JSON.stringify(r));
  const m = mailer();
  await run(kv, fakeNet(), m, T0 + H);
  check('email fails: the alert goes out on the next run', m.sent.length === 1 && /sheet_failed/.test(m.sent[0].text), m.sent.length);
  const kv2 = fakeKV(); await lead(kv2, { at: T0 - 5 * 60000, sheet: 'failed' });
  const m2 = mailer();
  const r2 = await run(kv2, fakeNet(), m2, T0, { WATCH_ALERT_TO: '' });
  check('no WATCH_ALERT_TO: MISSING_SECRET and ALERT_NOT_SENT, nothing emailed anywhere', r2.stops.includes('MISSING_SECRET') && r2.stops.includes('ALERT_NOT_SENT') && m2.sent.length === 0, JSON.stringify(r2));
  check('the watch never sends to the FORMS_ALARM_TO list or any hard-coded address', !readFileSync(new URL('../functions/_lib/lead-watch.mjs', import.meta.url), 'utf8').match(/[a-z0-9._-]+@[a-z0-9-]+\.[a-z]/i));
}

// 9. KV unreadable: LEDGER_UNREADABLE, never a pass; KV refusing writes: RUN_NOT_RECORDED logged.
{
  const m = mailer();
  const r = await run(fakeKV({ listDown: true }), fakeNet(), m, T0);
  check('KV list down: NAMED STOP [LEDGER_UNREADABLE], ledger "not read"', r.stop === 'LEDGER_UNREADABLE' && r.census.ledgerRead === false, JSON.stringify(r));
  check('KV list down: the stop is emailed', m.sent.some((x) => /LEDGER_UNREADABLE/.test(x.subject)));
  logs.length = 0;
  await run(fakeKV({ putDown: true }), fakeNet(), mailer(), T0);
  check('KV writes down: RUN_NOT_RECORDED is logged', logs.some((l) => /RUN_NOT_RECORDED/.test(l)), logs.join('\n'));
  const r3 = await runLeadWatch({ WATCH_ALERT_TO: OWNER }, { nowMs: T0, fetchFn: fakeNet().fetchFn, send: mailer().send, log: quiet });
  check('no KV binding: LEDGER_UNREADABLE', r3.stop === 'LEDGER_UNREADABLE');
}

// 10. Pages: a ledger over one page is read whole; past the page cap is a stop.
{
  const kv = fakeKV({ pageSize: 2 });
  for (let i = 0; i < 5; i += 1) await lead(kv, { at: T0 - (40 + i) * 60000, email: `p${i}@acme.co` });
  const r = await run(kv, fakeNet({ contacts: new Set(await Promise.all([0, 1, 2, 3, 4].map((i) => contactEmailHash(`p${i}@acme.co`)))) }), mailer(), T0);
  check('pages: all 5 leads read across 3 pages', r.census.ledger === 5 && r.census.contactsFound === 5, JSON.stringify(r.census));
  const big = fakeKV({ pageSize: 1 });
  for (let i = 0; i < 21; i += 1) await lead(big, { at: T0 - 3 * H - i, email: `b${i}@acme.co` });
  const r2 = await run(big, fakeNet(), mailer(), T0);
  check('pages: more than 20 pages is NAMED STOP [LEDGER_UNREADABLE], not a partial pass', r2.stop === 'LEDGER_UNREADABLE', JSON.stringify(r2));
}

// 11. recordLead checks what the caller says.
{
  const kv = fakeKV();
  check('recordLead: productions is not watched', await recordLead(kv, { host: 'westpeekproductions.com', delivered: true, sheet: 'ok', email_hash: 'a'.repeat(64) }) === 'not_watched');
  check('recordLead: a preview host is not watched', await recordLead(kv, { host: 'x.west-peek-ventures.pages.dev', delivered: true, sheet: 'ok', email_hash: 'a'.repeat(64) }) === 'not_watched');
  await recordLead(kv, { host: 'westpeek.ventures', delivered: true, sheet: 'ok', email_hash: 'founder@acme.co' }, T0);
  await recordLead(kv, { host: 'westpeek.ventures', delivered: 'yes', sheet: 'ok', email_hash: 'a'.repeat(64) }, T0 + 1);
  await recordLead(kv, { host: 'westpeek.ventures', delivered: true, sheet: 'not_applicable', email_hash: 'a'.repeat(64) }, T0 + 2);
  const metas = [...kv.m.values()].map((v) => v.metadata);
  check('recordLead: a forged hash, a non-true delivered or a not_applicable form expects no row', metas.length === 3 && metas.every((x) => !x.h), JSON.stringify(metas));
  check('recordLead: a forged hash never stores what was sent', !JSON.stringify(metas).includes('@'));
}

// 12. watchAlive: "hasn't run in 2 hours" once per Central day; a never-run watch counts from first sight.
{
  const kv = fakeKV(); const m = mailer();
  const a0 = await watchAlive(env(kv), { nowMs: T0, send: m.send, log: quiet });
  check('alive: never run, first sight is a wait (counted from now)', a0.waiting === true && m.sent.length === 0);
  const a1 = await watchAlive(env(kv), { nowMs: T0 + 2 * H + 60000, send: m.send, log: quiet });
  check('alive: still never run 2 hours later is emailed', a1.emailed === true && m.sent.length === 1 && /WATCH_NOT_RUNNING/.test(m.sent[0].subject), JSON.stringify(a1));
  await kv.put('watch:last_run', JSON.stringify({ ran_at: T0 + 2 * H }));
  const ok = await watchAlive(env(kv), { nowMs: T0 + 3 * H, send: m.send, log: quiet });
  check('alive: a run 1 hour ago is ok', ok.ok === true);
  const edge = await watchAlive(env(kv), { nowMs: T0 + 4 * H - 1, send: m.send, log: quiet });
  check('alive: 1 ms under 2 hours is still ok', edge.ok === true);
  const late = await watchAlive(env(kv), { nowMs: T0 + 4 * H + 60000, send: m.send, log: quiet });
  check('alive: the same Central day it is not emailed twice', late.already === true && m.sent.length === 1, JSON.stringify(late));
  const next = await watchAlive(env(kv), { nowMs: Date.parse('2026-12-11T07:00:00Z'), send: m.send, log: quiet });
  check('alive: the next Central day it is emailed again', next.emailed === true && m.sent.length === 2);
}

// 13. The Worker's real scheduled() and /report routes.
{
  const kv = fakeKV();
  const sentCf = [];
  const wenv = { ...env(kv), FORMS_MAILER_SECRET: 'mailer-secret', EMAIL: { send: async (x) => { sentCf.push(x); } }, FORMS_ALARM_TO: 'alarm@example.test' };
  const real = globalThis.fetch;
  const net = fakeNet();
  globalThis.fetch = net.fetchFn;
  const waits = [];
  const ctx = { waitUntil: (p) => waits.push(p) };
  const oldLog = console.log; const oldErr = console.error; console.log = quiet; console.error = quiet;
  try {
    const res = await worker.fetch(new Request('https://mailer/report', { method: 'POST', headers: { 'x-forms-mailer-secret': 'mailer-secret' }, body: JSON.stringify({ host: 'westpeek.ventures', form: 'founder_apply', delivered: true, sheet: 'failed', email_hash: await contactEmailHash('x@acme.co'), channels: { cloudflare: 'ok' } }) }), wenv);
    const body = await res.json();
    check('worker /report: records the ledger and still raises the sheet_failed alarm', body.ledger === 'recorded' && body.alarms.includes('sheet_failed'), JSON.stringify(body));
    const forged = await worker.fetch(new Request('https://mailer/report', { method: 'POST', headers: { 'x-forms-mailer-secret': 'wrong' }, body: '{}' }), wenv);
    check('worker /report: a wrong secret writes nothing', forged.status === 401 && [...kv.m.keys()].filter((k) => k.startsWith('watch:lead:')).length === 1);
    const deadKv = { ...wenv, ALARMS: { ...fakeKV(), put: async () => { throw new Error('KV write limit'); }, get: async () => null, list: async () => ({ keys: [], list_complete: true }) } };
    const r2 = await (await worker.fetch(new Request('https://mailer/report', { method: 'POST', headers: { 'x-forms-mailer-secret': 'mailer-secret' }, body: JSON.stringify({ host: 'westpeek.ventures', delivered: true, sheet: 'ok', email_hash: 'a'.repeat(64) }) }), deadKv)).json().catch(() => null);
    check('worker /report: a KV refusal of the ledger is "not_written", the route still answers', r2 && r2.ledger === 'not_written', JSON.stringify(r2));
    // The ledger entry is now 40 minutes old; the :25 cron runs the watch.
    await worker.scheduled({ cron: WATCH_CRON, scheduledTime: Date.now() + 40 * 60000 }, wenv, ctx);
    await Promise.all(waits.splice(0));
    const last = JSON.parse(await kv.get('watch:last_run') || 'null');
    check('worker cron :25 runs the watch (run recorded, door asked)', last && net.calls.door.length === 1, JSON.stringify(last));
    check('worker cron :25 emails her alert inbox through Cloudflare email', sentCf.some((x) => x.to === OWNER && /Hourly watch/.test(x.subject)), JSON.stringify(sentCf.map((x) => [x.to, x.subject])));
    const before = net.calls.graphql;
    await worker.scheduled({ cron: ALIVE_CRON, scheduledTime: Date.now() + 50 * 60000 }, wenv, ctx);
    await Promise.all(waits.splice(0));
    check('worker cron :55 runs only the alive check (no watch, no probe)', net.calls.graphql === before && waits.length === 0);
    const kvNever = fakeKV();
    await worker.scheduled({ cron: ALIVE_CRON, scheduledTime: Date.now() }, { ...wenv, ALARMS: kvNever }, ctx);
    await Promise.all(waits.splice(0));
    check('worker cron :55 starts the never-run clock', Boolean(await kvNever.get('watch:alive_since')));
  } finally { globalThis.fetch = real; console.log = oldLog; console.error = oldErr; }
  const toml = readFileSync(new URL('../workers/forms-mailer/wrangler.toml', import.meta.url), 'utf8');
  check('wrangler.toml schedules the :25 watch and the :55 alive check', toml.includes(`"${WATCH_CRON}"`) && toml.includes(`"${ALIVE_CRON}"`));
}

// 14. sendWatchMail: Cloudflare first, Resend when Cloudflare fails, an error when both fail.
{
  const resend = [];
  const fetchImpl = async (u, init) => { resend.push(JSON.parse(init.body)); return Response.json({ id: 'r' }); };
  const via = await sendWatchMail({ EMAIL: { send: async () => { throw new Error('destination address is not a verified address'); } }, RESEND_API_KEY: 're', EMAIL_FROM: 'West Peek <hello@joinwestpeek.com>' }, { to: OWNER, subject: 's', text: 't' }, fetchImpl);
  check('sendWatchMail: an unverified Cloudflare address falls back to Resend', via === 'resend' && resend.length === 1 && resend[0].to[0] === OWNER);
  let threw = false;
  try { await sendWatchMail({ EMAIL: null, RESEND_API_KEY: '' }, { to: OWNER, subject: 's', text: 't' }, fetchImpl); } catch { threw = true; }
  check('sendWatchMail: both channels down throws (the watch records ALERT_NOT_SENT)', threw);
}

if (cases === 0) { console.error('test_lead_watch: NAMED STOP [ZERO_CASES]'); process.exit(1); }
if (failures.length) {
  console.error(`test_lead_watch FAIL (${failures.length}/${cases})`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`test_lead_watch PASS (${cases} checks)`);
