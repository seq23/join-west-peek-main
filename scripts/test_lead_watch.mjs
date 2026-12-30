// The hourly lead watch (functions/_lib/lead-watch.mjs) on the forms-mailer Worker, run under Node
// against a fake KV (list with metadata, pages and expiry), a fake Cloudflare analytics API, a fake
// Network OS check door and a recording mailer. Every outage ends as a named stop or an alert, never a
// silent pass; every alert is emailed once (a missing lead, or an outage, at most once a day).
// Run in CI by .github/workflows/entity-validation.yml ("Hourly lead watch").
import worker, { sendWatchMail, sendAlarm } from '../workers/forms-mailer/src/index.js';
import {
  runLeadWatch, watchAlive, recordLead, recordProbe, contactEmailHash, WATCH_CRON, ALIVE_CRON, CONTACT_AFTER_MS, LOST_AFTER_MS
} from '../functions/_lib/lead-watch.mjs';
import { runProbe } from '../workers/forms-mailer/src/index.js';
import { readFileSync, readdirSync } from 'node:fs';
import { onRequestPost } from '../functions/api/lead.js';
import { signProbe } from '../functions/_lib/lead-delivery.mjs';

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

/**
 * Cloudflare + Network OS. cf: [{host, hour, status, count, reqHost}] (reqHost: the request's Host,
 * default host; only rows whose Host the query asked for are answered); contacts: Set of hashes.
 */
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
      const groups = cf.filter((r) => r.host === host && r.hour >= a && r.hour < b && (variables.h || []).includes(r.reqHost || r.host))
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
async function lead(kv, { at, host = 'westpeek.ventures', email = 'founder@example.com', sheet = 'ok', delivered = true, error = null, test = false, form = 'founder_apply' }) {
  await recordLead(kv, { host, form, delivered, sheet, error, test, email_hash: await contactEmailHash(email) }, at);
}
// The lost-lead compare counts hours from watch:lost_from (its first run); these cases start it long ago.
const run = (kv, net, m, nowMs, extra) => {
  if (kv && kv.m && !kv.m.has('watch:lost_from')) kv.m.set('watch:lost_from', { value: '1' });
  return runLeadWatch(env(kv, extra), { nowMs, fetchFn: net.fetchFn, send: m.send, log });
};

// 1. The hash is the one Network OS computes (pinned in west-peek-network-os tests/domain/site-form-check.mjs).
check('hash: pinned value shared with Network OS', await contactEmailHash('  Founder@Example.TEST ') === '1def60b5410b0e92a0301eef0bbae8062ce4fa207b1b5158e2424581e93ad1b0');

// 2. A healthy hour: leads found in contacts, only 2xx. No alert, a run record, leads marked found.
{
  const kv = fakeKV(); const m = mailer();
  await lead(kv, { at: T0 - 40 * 60000 });
  await lead(kv, { at: T0 - 50 * 60000, host: 'www.joinwestpeek.com', email: 'member@example.com', form: 'community_join' });
  const net2 = fakeNet({ contacts: new Set([await contactEmailHash('founder@example.com'), await contactEmailHash('member@example.com')]), cf: [{ host: 'westpeek.ventures', hour: Date.parse('2026-12-10T14:00:00Z'), status: 200, count: 1 }, { host: 'joinwestpeek.com', hour: Date.parse('2026-12-10T14:00:00Z'), status: 200, count: 1 }] });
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
  const net = fakeNet({ contacts: new Set([await contactEmailHash('founder@example.com')]) });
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
  await lead(kv, { at: T0 - CONTACT_AFTER_MS + 60000, email: 'young@example.com' });       // 29 min: not due
  await lead(kv, { at: T0 - CONTACT_AFTER_MS, email: 'exactly30@example.com' });            // 30 min: due
  await lead(kv, { at: T0 - 2 * H, email: 'lost@example.com' });                           // missing
  await lead(kv, { at: T0 - 2 * H, email: 'tester@example.com', test: true });             // TEST, missing
  const net = fakeNet({ contacts: new Set([await contactEmailHash('exactly30@example.com'), await contactEmailHash('young@example.com')]) });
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
  await lead(lateNight, { at: Date.parse('2026-12-11T04:00:00Z'), email: 'late@example.com' });
  await run(lateNight, fakeNet(), m2, Date.parse('2026-12-11T05:30:00Z'));  // 23:30 CST, 10 Dec
  await run(lateNight, fakeNet(), m2, Date.parse('2026-12-11T06:25:00Z'));  // 00:25 CST, 11 Dec
  check('nocontact: the day turns at Central midnight, not UTC', m2.sent.length === 2, m2.sent.length);
}

// 5. Any 5xx: alerted; the next hour of the same outage folded; a new outage a day later emailed.
{
  const kv = fakeKV(); const m = mailer();
  const h14 = Date.parse('2026-12-10T14:00:00Z');
  const cf = [{ host: 'westpeek.ventures', hour: h14, status: 502, count: 2 }, { host: 'westpeek.ventures', hour: h14, status: 200, count: 3 }];
  const okLeads = new Set();
  for (const i of [1, 2, 3]) { await lead(kv, { at: h14 + i * 60000, email: `ok${i}@example.com` }); okLeads.add(await contactEmailHash(`ok${i}@example.com`)); }
  const r = await run(kv, fakeNet({ cf, contacts: okLeads }), m, T0);
  check('5xx: emailed the same hour with the count and the site', m.sent.length === 1 && /westpeek\.ventures: Cloudflare answered 2 lead-form sends/.test(m.sent[0].text) && r.census.errors5xx === 2, JSON.stringify(m.sent));
  const cf2 = [...cf, { host: 'westpeek.ventures', hour: h14 + H, status: 503, count: 1 }];
  const r2 = await run(kv, fakeNet({ cf: cf2, contacts: okLeads }), m, T0 + H);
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
  await lead(kv, { at: T0 - 2 * H, email: 'lost@example.com' });
  await lead(kv, { at: T0 - 5 * 60000, sheet: 'failed', email: 'other@example.com' });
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
for (const [why, opts, extra, reason] of [['down', { cfDown: true }, {}, 'CF_UNREADABLE'], ['zone missing', { zoneMissing: true }, {}, 'CF_UNREADABLE'], ['no token', {}, { CF_ANALYTICS_TOKEN: '' }, 'MISSING_SECRET']]) {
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
  for (let i = 0; i < 5; i += 1) await lead(kv, { at: T0 - (40 + i) * 60000, email: `p${i}@example.com` });
  const r = await run(kv, fakeNet({ contacts: new Set(await Promise.all([0, 1, 2, 3, 4].map((i) => contactEmailHash(`p${i}@example.com`)))) }), mailer(), T0);
  check('pages: all 5 leads read across 3 pages', r.census.ledger === 5 && r.census.contactsFound === 5, JSON.stringify(r.census));
  const big = fakeKV({ pageSize: 1 });
  for (let i = 0; i < 21; i += 1) await lead(big, { at: T0 - 3 * H - i, email: `b${i}@example.com` });
  const r2 = await run(big, fakeNet(), mailer(), T0);
  check('pages: more than 20 pages is NAMED STOP [LEDGER_UNREADABLE], not a partial pass', r2.stop === 'LEDGER_UNREADABLE', JSON.stringify(r2));
}

// 11. recordLead checks what the caller says.
{
  const kv = fakeKV();
  check('recordLead: productions is not watched', await recordLead(kv, { host: 'westpeekproductions.com', delivered: true, sheet: 'ok', email_hash: 'a'.repeat(64) }) === 'not_watched');
  check('recordLead: a preview host is not watched', await recordLead(kv, { host: 'x.west-peek-ventures.pages.dev', delivered: true, sheet: 'ok', email_hash: 'a'.repeat(64) }) === 'not_watched');
  await recordLead(kv, { host: 'westpeek.ventures', delivered: true, sheet: 'ok', email_hash: 'founder@example.com' }, T0);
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
    const res = await worker.fetch(new Request('https://mailer/report', { method: 'POST', headers: { 'x-forms-mailer-secret': 'mailer-secret' }, body: JSON.stringify({ host: 'westpeek.ventures', form: 'founder_apply', delivered: true, sheet: 'failed', email_hash: await contactEmailHash('x@example.com'), channels: { cloudflare: 'ok' } }) }), wenv);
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
  check('sendWatchMail: the backup copy carries HTML with the same words', /^<!doctype html>.*<p [^>]*>t<\/p>/.test(resend[0].html || ''), JSON.stringify(resend[0]));
  const direct = [];
  await sendWatchMail({ EMAIL: { send: async (m) => { direct.push(m); } } }, { to: OWNER, subject: 's', text: 't <b>' }, fetchImpl);
  check('sendWatchMail: the Cloudflare copy carries HTML, with markup shown and never rendered', /^<!doctype html>.*t &lt;b&gt;<\/p>/.test(direct[0]?.html || '') && direct[0].text === 't <b>', JSON.stringify(direct[0]));
  let threw = false;
  try { await sendWatchMail({ EMAIL: null, RESEND_API_KEY: '' }, { to: OWNER, subject: 's', text: 't' }, fetchImpl); } catch { threw = true; }
  check('sendWatchMail: both channels down throws (the watch records ALERT_NOT_SENT)', threw);
  const alarms = []; const oldLog = console.log; console.log = quiet;
  try {
    await sendAlarm({ EMAIL: { send: async (m) => { alarms.push(m); } }, FORMS_ALARM_TO: 'alarm@example.test' }, { subject: 's', text: 't' }, null, fetchImpl);
    await sendAlarm({ RESEND_API_KEY: 're', EMAIL_FROM: 'West Peek <hello@joinwestpeek.com>', FORMS_ALARM_TO: 'alarm@example.test' }, { subject: 's', text: 't' }, 'cloudflare', fetchImpl);
  } finally { console.log = oldLog; }
  check('sendAlarm: the Cloudflare copy carries HTML with the same words', /^<!doctype html>.*<p [^>]*>t<\/p>/.test(alarms[0]?.html || ''), JSON.stringify(alarms[0]));
  check('sendAlarm: the backup copy carries HTML with the same words', /^<!doctype html>.*<p [^>]*>t<\/p>/.test(resend.at(-1)?.html || ''), JSON.stringify(resend.at(-1)));
}

// 15. Lost to the watch: Cloudflare's 200 answers per site and whole hour vs the ledger's accepted
//     leads plus our own probes. Only whole hours ended 10 minutes ago; never a sampled site.
{
  const h14 = Date.parse('2026-12-10T14:00:00Z');
  const wpv = (status, count, hour = h14, extra = {}) => ({ host: 'westpeek.ventures', hour, status, count, ...extra });
  const kv = fakeKV(); const m = mailer();
  await lead(kv, { at: h14 + 10 * 60000, email: 'kept@example.com' });
  await lead(kv, { at: h14 + 20 * 60000, email: 'refused@example.com', delivered: false, sheet: 'none', error: 'delivery_failed' });
  const kept = new Set([await contactEmailHash('kept@example.com')]);
  const r = await run(kv, fakeNet({ cf: [wpv(200, 2), wpv(502, 1)], contacts: kept }), m, T0);
  check('lost: two 200s, one accepted lead in the ledger (a refused one never counts) -> 1 lost, emailed', r.census.lost === 1 && m.sent.length === 1 && /1 lead-form send was accepted .* ledger holds only 1/.test(m.sent[0].text), JSON.stringify([r.census, m.sent.map((x) => x.text)]));
  check('lost: the alert carries counts and times only, no address', !/@/.test(m.sent[0].text), m.sent[0].text);
  await run(kv, fakeNet({ cf: [wpv(200, 2), wpv(502, 1)], contacts: kept }), m, T0 + H);
  check('lost: the same hour is not emailed again', m.sent.length === 1, m.sent.length);

  const kvP = fakeKV();
  await lead(kvP, { at: h14 + 10 * 60000, email: 'kept@example.com' });
  check('recordProbe: a probe on a watched site is recorded; a preview host or no host is not', await recordProbe(kvP, { host: 'westpeek.ventures' }, h14 + 60000) === 'recorded' && await recordProbe(kvP, { host: 'x.west-peek-ventures.pages.dev' }, h14) === 'not_watched' && await recordProbe(kvP, {}, h14) === 'not_watched');
  const rp = await run(kvP, fakeNet({ cf: [wpv(200, 2)], contacts: kept }), mailer(), T0);
  check('lost: a 200 that is our own probe is accounted, no alert; probes are not counted as leads', rp.census.lost === 0 && rp.alerts === 0 && rp.census.ledger === 1 && rp.census.probes === 1, JSON.stringify(rp.census));
  const exact = await run(fakeKV(), fakeNet({ cf: [wpv(202, 5)] }), mailer(), T0);
  check('lost: 202 (a dropped cross-origin post) is never a lost lead', exact.census.lost === 0 && exact.alerts === 0, JSON.stringify(exact.census));

  // The hour must have ended LOST_AFTER_MS ago: at 15:09 the 14:00 hour is not compared yet, at 15:10 it is.
  const early = await run(fakeKV(), fakeNet({ cf: [wpv(200, 1)] }), mailer(), h14 + H + LOST_AFTER_MS - 60000);
  const due = await run(fakeKV(), fakeNet({ cf: [wpv(200, 1)] }), mailer(), h14 + H + LOST_AFTER_MS);
  check('lost: an hour ended 9 minutes ago is not compared, 10 minutes ago is', early.census.lost === 0 && due.census.lost === 1, JSON.stringify([early.census.lost, due.census.lost]));
  const partial = await run(fakeKV(), fakeNet({ cf: [wpv(200, 1, h14 + H)] }), mailer(), T0);
  check('lost: the current partial hour is never compared (its reports may still be on the way)', partial.census.lost === 0, JSON.stringify(partial.census));
  const jwp = await run(fakeKV(), fakeNet({ cf: [{ host: 'joinwestpeek.com', hour: h14, status: 200, count: 1, reqHost: 'www.joinwestpeek.com' }] }), mailer(), T0);
  check('lost: joinwestpeek.com, asked for by its www. host too, is compared on its own', jwp.census.lost === 1 && jwp.census.answers === 1, JSON.stringify(jwp.census));
  const other = fakeKV(); await lead(other, { at: h14 + 5 * 60000, host: 'joinwestpeek.com', email: 'member@example.com' });
  const cross = await run(other, fakeNet({ cf: [wpv(200, 1)], contacts: new Set([await contactEmailHash('member@example.com')]) }), mailer(), T0);
  check('lost: a lead on the other site never accounts for this one', cross.census.lost === 1, JSON.stringify(cross.census));

  // The ledger's hour is the hour the request arrived (started_at from lead.js), when believable.
  const kvS = fakeKV();
  const now = h14 + H + 30000; // the report lands 30 s into the next hour
  await recordLead(kvS, { host: 'westpeek.ventures', form: 'founder_apply', delivered: true, sheet: 'ok', email_hash: 'b'.repeat(64), started_at: h14 + H - 5000 }, now);
  await recordLead(kvS, { host: 'westpeek.ventures', form: 'founder_apply', delivered: true, sheet: 'ok', email_hash: 'c'.repeat(64), started_at: now + 60000 }, now);
  await recordLead(kvS, { host: 'westpeek.ventures', form: 'founder_apply', delivered: true, sheet: 'ok', email_hash: 'd'.repeat(64), started_at: now - 16 * 60000 }, now);
  const ats = [...kvS.m.values()].map((v) => v.metadata.at).sort((a, b) => a - b);
  check('recordLead: started_at is used when 15 minutes or less before the report; a future or older one is ignored', ats[0] === h14 + H - 5000 && ats[1] === now && ats[2] === now, JSON.stringify(ats));

  // Sampled: the stop is raised, the 5xx it saw still alerted, the lost compare skipped for that site only.
  const kvSa = fakeKV(); const mS = mailer();
  await lead(kvSa, { at: T0 - 5 * 60000, sheet: 'failed' });
  const net = fakeNet({ sampled: true, cf: [wpv(500, 1), wpv(200, 4), { host: 'joinwestpeek.com', hour: h14, status: 200, count: 1 }] });
  const rs = await run(kvSa, net, mS, T0);
  check('sampled: NAMED STOP [CF_SAMPLED], the 5xx it saw and the sheet_failed alert still go', rs.stops.includes('CF_SAMPLED') && rs.census.cfRead === true && mS.sent.some((x) => /Cloudflare answered 1 lead-form send .*5xx/.test(x.text) && /sheet_failed/.test(x.text)), JSON.stringify([rs, mS.sent.map((x) => x.text)]));
  check('sampled: estimated 200s are never called lost', !mS.sent.some((x) => /accepted \(Cloudflare counted/.test(x.text)) && rs.census.lost === 0, JSON.stringify(rs.census));

  // Ledger unreadable: every 200 would look lost, so nothing is counted lost.
  const nl = await run(fakeKV({ listDown: true }), fakeNet({ cf: [wpv(200, 3)] }), mailer(), T0);
  check('lost: with the ledger unreadable nothing is called lost (the stop says why)', nl.stop === 'LEDGER_UNREADABLE' && nl.census.lost === null && !(nl.alerts > 0), JSON.stringify(nl));

  // A kept form answer whose email failed answers 200: its ledger row says answered 200, so it is accounted.
  const kvK = fakeKV();
  await recordLead(kvK, { host: 'westpeek.ventures', form: 'give_take', delivered: false, sheet: 'not_applicable', error: 'delivery_failed', answered: 200 }, h14 + 10 * 60000);
  await recordLead(kvK, { host: 'westpeek.ventures', form: 'founder_apply', delivered: false, sheet: 'none', error: 'delivery_failed', answered: 502 }, h14 + 11 * 60000);
  const rk = await run(kvK, fakeNet({ cf: [wpv(200, 1), wpv(502, 1)] }), mailer(), T0);
  check('lost: a 200 whose ledger row says answered 200 (email failed, answer kept) is accounted; a 502 row never is', rk.census.lost === 0, JSON.stringify(rk.census));
  const rk2 = await run(kvK, fakeNet({ cf: [wpv(200, 2), wpv(502, 1)] }), mailer(), T0 + 1);
  check('lost: one more 200 than answered-200 rows is still one lost', rk2.census.lost === 1, JSON.stringify(rk2.census));

  // First run of the compare (deploy): hours before it are never counted; it keeps its start in KV.
  const kvF = fakeKV(); const mF = mailer();
  const cfF = [wpv(200, 1), wpv(200, 1, h14 + H), wpv(200, 1, h14 + 2 * H)];  // 14:00, 15:00 (holds the first run), 16:00
  const f1 = await runLeadWatch(env(kvF), { nowMs: T0, fetchFn: fakeNet({ cf: cfF }).fetchFn, send: mF.send, log: quiet });
  const f2 = await runLeadWatch(env(kvF), { nowMs: T0 + 2 * H, fetchFn: fakeNet({ cf: cfF }).fetchFn, send: mF.send, log: quiet });
  check('lost: hours before the first run, and the hour it ran in, are never counted; an hour after it is', f1.census.lost === 0 && await kvF.get('watch:lost_from') === String(T0) && f2.census.lost === 1, JSON.stringify([f1.census.lost, f2.census.lost]));
  const kvU = fakeKV(); kvU.get = async () => { throw new Error('KV get 503'); };
  const fu = await runLeadWatch(env(kvU), { nowMs: T0, fetchFn: fakeNet({ cf: cfF }).fetchFn, send: mailer().send, log: quiet });
  check('lost: an unreadable start counts nothing lost ("not counted", never 0)', fu.census.lost === null, JSON.stringify(fu.census));

}

// 15b. The real path: a signed probe is recorded because the SITE that answered it says so, whoever
//      sent it. Before this only the Worker's own probe runner wrote the ledger, so a probe sent by
//      hand or after a deploy was a 200 with no row and the watch called it a lost lead (27-29 Dec).
{
  const kvR = fakeKV();
  const mailerEnv = { FORMS_MAILER_SECRET: 'mailer-secret', FORMS_ALARM_TO: OWNER, ALARMS: kvR, EMAIL: { send: async () => ({ messageId: 'm1' }) } };
  let resendUp = true;
  let mailerUp = true;
  const siteEnv = {
    FORMS_PROBE_SECRET: 'probe-secret', FORMS_MAILER_SECRET: 'mailer-secret', RESEND_API_KEY: 're_test', EMAIL_FROM: 'West Peek <hello@joinwestpeek.com>', LEAD_TO: OWNER,
    FORMS_MAILER: { fetch: (u, init) => (!mailerUp && new URL(u).pathname === '/probe-seen' ? Promise.resolve(new Response('down', { status: 503 })) : worker.fetch(new Request(u, init), mailerEnv)) }
  };
  const sentHours = [];
  const answer = async (url, init) => {
    const pending = [];
    const at = Date.now();
    const res = await onRequestPost({ request: new Request(url, init), env: siteEnv, waitUntil: (x) => pending.push(x) });
    await Promise.all(pending);
    if (res.status === 200 && new URL(url).hostname === 'westpeek.ventures') sentHours.push(Math.floor(at / H) * H);
    return res;
  };
  const byHand = async (host) => answer(`https://${host}/api/lead`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: `https://${host}`, 'x-wp-forms-probe': await signProbe('probe-secret', host) },
    body: JSON.stringify({ lead_type: 'probe', email: 'os@joinwestpeek.com' })
  });
  const probeRows = () => [...kvR.m.entries()].filter(([k, v]) => k.startsWith('watch:lead:') && v.metadata.probe === true);
  const realFetch = globalThis.fetch; const saved = { log: console.log, err: console.error };
  const errors = [];
  let outside; let own; let refused; let preview; let unrecorded; let rowsOutside; let rowsOwn; let rowsAfter;
  globalThis.fetch = async (u) => {
    if (!String(u).startsWith('https://api.resend.com/')) throw new Error(`unexpected fetch ${u}`);
    return resendUp ? Response.json({ id: 'r1' }) : new Response('{"name":"validation_error"}', { status: 401 });
  };
  console.log = quiet; console.error = (...x) => errors.push(x.join(' '));
  try {
    outside = await byHand('westpeek.ventures');
    rowsOutside = probeRows().length;
    own = await runProbe({ ALARMS: kvR, FORMS_PROBE_SECRET: 'probe-secret' }, answer, ['westpeek.ventures']);
    rowsOwn = probeRows().length;
    resendUp = false; refused = await byHand('westpeek.ventures'); resendUp = true;
    preview = await byHand('x.west-peek-ventures.pages.dev');
    rowsAfter = probeRows().length;
    mailerUp = false; unrecorded = await byHand('westpeek.ventures'); mailerUp = true;
  } finally { globalThis.fetch = realFetch; console.log = saved.log; console.error = saved.err; }
  check('probe sent by hand: answered 200 and written to the ledger once, on its own site', outside.status === 200 && rowsOutside === 1 && probeRows()[0][1].metadata.host === 'westpeek.ventures', JSON.stringify([outside.status, rowsOutside, errors]));
  check("the Worker's own probe: still exactly one row, not two", rowsOwn === 2 && JSON.stringify(own).includes('"ok":true'), JSON.stringify([rowsOwn, own, errors]));
  check('a probe answered 502, or on a preview host, writes no row', refused.status === 502 && preview.status === 200 && rowsAfter === 2, JSON.stringify([refused.status, preview.status, rowsAfter]));
  check('ledger write fails: the probe still answers 200 and a named stop is logged', unrecorded.status === 200 && probeRows().length === 2 && errors.some((e) => e.includes('NAMED_STOP=LEDGER_NOT_WRITTEN status=503')), JSON.stringify([unrecorded.status, errors]));
  const counted = (hours) => [...new Set(hours)].map((hour) => ({ host: 'westpeek.ventures', hour, status: 200, count: hours.filter((x) => x === hour).length }));
  const later = Math.max(...sentHours) + H + LOST_AFTER_MS;
  const two = await run(kvR, fakeNet({ cf: counted(sentHours.slice(0, 2)) }), mailer(), later);
  check('the watch: Cloudflare counts both probes and finds both, nothing lost', two.census.lost === 0 && two.census.probes === 2 && two.alerts === 0, JSON.stringify(two.census));
  const three = await run(kvR, fakeNet({ cf: counted(sentHours) }), mailer(), later + 1);
  check('the watch: the probe whose ledger write failed is flagged, never silently accounted', three.census.lost === 1, JSON.stringify(three.census));
  const noAlarms = await worker.fetch(new Request('https://mailer/probe-seen', { method: 'POST', headers: { 'x-forms-mailer-secret': 'mailer-secret' }, body: JSON.stringify({ host: 'westpeek.ventures' }) }), { FORMS_MAILER_SECRET: 'mailer-secret' });
  const noSecret = await worker.fetch(new Request('https://mailer/probe-seen', { method: 'POST', body: JSON.stringify({ host: 'westpeek.ventures' }) }), mailerEnv);
  check('/probe-seen: no ledger is 503, no secret is 401 and writes nothing', noAlarms.status === 503 && noSecret.status === 401 && probeRows().length === 2, JSON.stringify([noAlarms.status, noSecret.status]));
}

// 16. Cloudflare: every status from 500 up is an error (504, 520), the current partial hour included,
//     and a site's www. host is asked for too.
{
  const h15 = Date.parse('2026-12-10T15:00:00Z');
  const m = mailer();
  const r = await run(fakeKV(), fakeNet({ cf: [
    { host: 'westpeek.ventures', hour: h15, status: 504, count: 1 },
    { host: 'joinwestpeek.com', hour: h15 - H, status: 520, count: 2, reqHost: 'www.joinwestpeek.com' }
  ] }), m, T0);
  check('5xx: a 504 in the current partial hour (15:00-15:25) is alerted', r.census.errors5xx === 3 && m.sent.length === 1 && /westpeek\.ventures: Cloudflare answered 1 lead-form send .*5xx/.test(m.sent[0].text), JSON.stringify([r.census, m.sent.map((x) => x.text)]));
  check('5xx: a 520 on the www. host is alerted for its site', /joinwestpeek\.com: Cloudflare answered 2 lead-form sends/.test(m.sent[0] && m.sent[0].text), m.sent[0] && m.sent[0].text);
}

// 17. "Could not check" stops: once a Central day, again the next Central day; the day turns at
//     Central midnight, never UTC. watchAlive the same.
{
  const kv = fakeKV(); const m = mailer();
  const at = (iso) => Date.parse(iso);
  await run(kv, fakeNet({ cfDown: true }), m, at('2026-12-10T23:25:00Z'));  // 17:25 CST, 10 Dec
  await run(kv, fakeNet({ cfDown: true }), m, at('2026-12-11T01:25:00Z'));  // 19:25 CST, still 10 Dec (UTC is 11 Dec)
  check('stop: a new UTC day inside the same Central day is not emailed again', m.sent.length === 1, m.sent.map((x) => x.subject).join(' | '));
  await run(kv, fakeNet({ cfDown: true }), m, at('2026-12-11T06:25:00Z'));  // 00:25 CST, 11 Dec
  check('stop: still broken the next Central day is emailed again', m.sent.length === 2 && /CF_UNREADABLE/.test(m.sent[1].subject), m.sent.map((x) => x.subject).join(' | '));

  const kvA = fakeKV(); const mA = mailer();
  await kvA.put('watch:last_run', JSON.stringify({ ran_at: at('2026-12-10T20:00:00Z') }));
  const a1 = await watchAlive(env(kvA), { nowMs: at('2026-12-10T23:55:00Z'), send: mA.send, log: quiet });  // 17:55 CST
  const a2 = await watchAlive(env(kvA), { nowMs: at('2026-12-11T01:55:00Z'), send: mA.send, log: quiet });  // 19:55 CST, UTC 11 Dec
  check('alive: a new UTC day inside the same Central day is not emailed again', a1.emailed === true && a2.already === true && mA.sent.length === 1, JSON.stringify([a1, a2]));
  const a3 = await watchAlive(env(kvA), { nowMs: at('2026-12-11T06:55:00Z'), send: mA.send, log: quiet });  // 00:55 CST, 11 Dec
  check('alive: the next Central day is emailed again', a3.emailed === true && mA.sent.length === 2, JSON.stringify(a3));
}

// 18. No KV binding at all: nothing can be read or deduped, so the stop is emailed every run.
{
  const m = mailer();
  const r = await runLeadWatch({ WATCH_ALERT_TO: OWNER }, { nowMs: T0, fetchFn: fakeNet().fetchFn, send: m.send, log: quiet });
  check('no KV binding: LEDGER_UNREADABLE is emailed to her alert inbox', r.stop === 'LEDGER_UNREADABLE' && m.sent.length === 1 && m.sent[0].to === OWNER && /LEDGER_UNREADABLE/.test(m.sent[0].subject), JSON.stringify([r, m.sent]));
}

// One wrangler: every deploy and ops script runs the installed one (package.json), never a second
// version fetched by number, so a dependency bump reaches what actually runs.
{
  const root = new URL('../', import.meta.url);
  const scripts = readdirSync(new URL('scripts/', root), { recursive: true }).filter((f) => f.endsWith('.mjs')).map((f) => `scripts/${f}`);
  const pinned = ['package.json', ...scripts].filter((f) => /wrangler@\d/.test(readFileSync(new URL(f, root), 'utf8')));
  check('no script names its own wrangler version', scripts.length > 0 && pinned.length === 0, pinned.join(', '));
}

if (cases === 0) { console.error('test_lead_watch: NAMED STOP [ZERO_CASES]'); process.exit(1); }
if (failures.length) {
  console.error(`test_lead_watch FAIL (${failures.length}/${cases})`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`test_lead_watch PASS (${cases} checks)`);
