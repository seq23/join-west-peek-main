#!/usr/bin/env node
/**
 * Lead delivery: two channels, the alarm, and the probe (functions/_lib/lead-delivery.mjs).
 *
 * Runs functions/api/lead.js and workers/forms-mailer/src/index.js together under Node, with the
 * service binding wired straight to the Worker's fetch, an in-memory KV, a stub send_email
 * binding and a stub Resend. Each case states the behaviour it pins. LEAD_HANDLER=<path> runs the
 * same cases against another copy of lead.js (how the old code was proven to fail them).
 */
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { noticeHtml, signProbe } from '../functions/_lib/lead-delivery.mjs';
import worker from '../workers/forms-mailer/src/index.js';
import { contactEmailHash } from '../functions/_lib/lead-watch.mjs';
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { removeHeldByEmail, HELD_TTL_SECONDS } from '../functions/_lib/lead-screen.mjs';
import { fakeD1 } from './lib/fake_d1.mjs';
import { GIVE_TAKE_OPEN as GT_OPEN } from '../functions/_lib/give-take.mjs';
import { MIGRATIONS as GT_MIGRATIONS, resetCodeSchemaMemo, resetCodePurgeMemo, issueCode, purgeCodes } from '../functions/_lib/email-code.mjs';
import { NEWSLETTER_LABEL, renderForm, normalizeForm, sampleForm, pageFor, readAnswers } from '../functions/_lib/site-forms.mjs';
import * as gtCode from '../functions/api/email-code.js';
import * as gtBoard from '../functions/api/give-take/board.js';
import * as memberCount from '../functions/api/member-count.js';
import * as formRoute from '../functions/f/[slug].js';
import * as updateRoute from '../functions/update.js';
import { checkMemberCount } from './live_links.mjs';

const handlerPath = resolve(process.env.LEAD_HANDLER || 'functions/api/lead.js');
const lead = await import(pathToFileURL(handlerPath).href);

const ALARM_TO = 'alarm-a@example.test, alarm-b@example.test, alarm-c@example.test';
const failures = [];
let cases = 0;
function check(name, cond, detail = '') {
  cases += 1;
  if (!cond) failures.push(`${name}${detail ? ` - ${detail}` : ''}`);
}

function memKV() {
  const m = new Map();
  const opts = new Map();
  const expires = new Map();
  const put = async (k, v, o) => {
    m.set(k, v); opts.set(k, o);
    const at = o?.expiration ?? (o?.expirationTtl ? Math.floor(Date.now() / 1000) + o.expirationTtl : null);
    if (at === null) expires.delete(k); else expires.set(k, at);
  };
  return { map: m, opts, get: async (k) => (m.has(k) ? m.get(k) : null), put, delete: async (k) => { m.delete(k); }, list: async ({ prefix = '' } = {}) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name, ...(expires.has(name) ? { expiration: expires.get(name) } : {}) })), list_complete: true }) };
}

/** West Peek OS's FounderDoor as the mailer sees it over the service binding. */
function founderDoor() {
  return {
    mode: 'filed',
    calls: [],
    async file(handoff) {
      this.calls.push(handoff);
      if (this.mode === 'down') throw new Error('Network connection lost');
      if (this.mode === 'refuses') return { ok: false, retry: false, reason: 'no_company' };
      if (this.mode === 'busy') return { ok: false, retry: true, reason: 'busy' };
      if (this.mode === 'hangs') return new Promise(() => {});
      return { ok: true, outcome: 'filed' };
    }
  };
}

/** A KV that cannot be read (or written): what an outage or the free-plan write limit looks like. */
function deadKV() {
  const boom = async () => { throw new Error('KV GET failed: 503 Service Unavailable'); };
  return { map: new Map(), get: boom, put: boom, delete: boom, list: boom };
}

/** A real-looking PDF and a fake one. Only the first five bytes decide. */
const PDF = new Uint8Array([...new TextEncoder().encode('%PDF-1.7\n'), ...new Uint8Array(64)]);
const FAKE_PDF = new TextEncoder().encode('MZ\x90 this is an exe named deck.pdf');

/** Siteverify as Cloudflare answers it. 'pass' = a real token solved on the host it was posted to. */
const TOKENS = {
  pass: (host) => ({ success: true, hostname: host }),
  'other-site': () => ({ success: true, hostname: 'evil.example' }),
  'test-key': () => ({ success: true, hostname: 'example.com', metadata: { result_with_testing_key: true } }),
  forged: () => ({ success: false, 'error-codes': ['invalid-input-response'] }),
  spent: () => ({ success: false, 'error-codes': ['timeout-or-duplicate'] })
};
let nextIp = 1;
const SITES = ['joinwestpeek.com', 'westpeek.ventures', 'westpeekproductions.com'];

/** A world: Cloudflare email up or down, Resend up or down, one shared KV and one clock. */
function world({ cloudflare = 'up', resend = 'up', kv = memKV(), unverified = [], pages = {}, siteverify = 'up', sheetDoor = 'up', mailer = 'current', ai = null, note = 'up', wpos = founderDoor(), mailerDb = null } = {}) {
  // noteCalls: every attempt at the founder's "it arrived" note, and what had already happened by then.
  const sent = { cloudflare: [], resend: [], noteCalls: [] };
  let release;
  const gate = new Promise((done) => { release = done; });
  const verify = [];
  const sheet = [];
  let saveCalls = 0;
  let releaseSave;
  const saveGate = new Promise((done) => { releaseSave = done; });
  const nos = { forms: {}, update: null, responses: [], gt: [], board: [], calls: [], down: false, members: 4712 };
  let currentHost = '';
  const workerEnv = {
    FORMS_MAILER_SECRET: 'mailer-secret',
    FORMS_ALARM_TO: ALARM_TO,
    FORMS_PROBE_SECRET: 'probe-secret',
    RESEND_API_KEY: 're_test',
    EMAIL_FROM: 'West Peek <hello@joinwestpeek.com>',
    ALARMS: kv,
    WPOS: wpos,
    SCREEN_TIMEOUT_MS: '150',
    ...(ai ? { AI: ai } : {}),
    ...(mailerDb ? { PRODUCTIONS_DB: mailerDb } : {}),
    EMAIL: {
      send: async (msg) => {
        if (cloudflare !== 'up') throw new Error('internal error sending email');
        // What the real binding says for a destination added but never verified (7 Nov 2026).
        if (unverified.includes(msg.to)) throw new Error('destination address is not a verified address');
        sent.cloudflare.push(msg);
        return { messageId: 'm1' };
      }
    }
  };
  const fetchStub = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://api.resend.com/')) {
      if (resend !== 'up') return new Response('{"name":"validation_error","message":"API key is invalid"}', { status: 401 });
      const message = JSON.parse(init.body);
      if (String(message.from).startsWith('West Peek Ventures <')) {
        sent.noteCalls.push({ ...message, key: init.headers['Idempotency-Key'], after: { leads: allLeads({ sent }).length, saveStarted: saveCalls } });
        if (note === 'down') return new Response('{"name":"validation_error","message":"refused"}', { status: 403 });
        if (note === 'throw') throw new TypeError('fetch failed');
        if (note.startsWith('409:')) return new Response(JSON.stringify({ name: note.slice(4) }), { status: 409 });
        if (note === 'hang') await gate;
      }
      sent.resend.push(message);
      return Response.json({ id: 'r1' });
    }
    if (u.startsWith('https://challenges.cloudflare.com/')) {
      const form = new URLSearchParams(init.body);
      verify.push({ secret: form.get('secret'), response: form.get('response'), remoteip: form.get('remoteip') });
      if (siteverify === 'down') throw new TypeError('fetch failed');
      if (siteverify === 'http500') return new Response('oops', { status: 500 });
      const answer = TOKENS[form.get('response')];
      return Response.json(answer ? answer(currentHost) : TOKENS.forged());
    }
    if (u.startsWith('https://intake.example.test/')) {
      const path = new URL(u).pathname;
      const hdr = (k) => (init.headers || {})[k];
      if (path === '/api/intake/site-form') {
        saveCalls += 1;
        if (sheetDoor === 'down') return Response.json({ ok: false, error_code: 'SHEETS_UNAVAILABLE' }, { status: 503 });
        if (sheetDoor === 'slow') await new Promise((done) => setTimeout(done, 40));
        // A save that takes as long as it likes (24 s and more): it ends only when the test says so.
        if (sheetDoor === 'held') await saveGate;
        sheet.push(JSON.parse(init.body));
        return Response.json({ ok: true, contact_id: 'c1', result: 'created' });
      }
      // The fake Network OS: the doors functions/_lib/network-os.mjs is written against.
      nos.calls.push({ path, method: init.method || 'GET', secret: hdr('x-wp-network-os-intake-secret'), submission: hdr('x-wp-network-os-submission-id') });
      if (nos.down) throw new TypeError('fetch failed');
      if (hdr('x-wp-network-os-intake-secret') !== 'intake-secret') return Response.json({ ok: false, error_code: 'UNAUTHORIZED' }, { status: 401 });
      if (path === '/api/intake/forms/current-update') return nos.update ? Response.json({ ok: true, form: nos.update }) : Response.json({ ok: false, error_code: 'NOT_FOUND' }, { status: 404 });
      if (path.startsWith('/api/intake/forms/')) {
        const f = nos.forms[decodeURIComponent(path.split('/').pop())];
        return f ? Response.json({ ok: true, form: f }) : Response.json({ ok: false, error_code: 'NOT_FOUND' }, { status: 404 });
      }
      if (path === '/api/intake/form-response') {
        const body = JSON.parse(init.body);
        if (nos.forms[body.form_slug]?.status === 'closed') return Response.json({ ok: false, error_code: 'FORM_CLOSED' }, { status: 410 });
        nos.responses.push(body);
        return Response.json({ ok: true, response_id: `resp_${nos.responses.length}` });
      }
      if (path === '/api/intake/give-take/board') return Response.json({ ok: true, asks: nos.board });
      if (path === '/api/intake/member-count') return nos.members === 'missing' ? Response.json({ ok: false, error_code: 'NOT_FOUND' }, { status: 404 }) : Response.json({ ok: true, count: nos.members });
      if (path === '/api/intake/give-take') {
        const body = JSON.parse(init.body);
        if (body.kind === 'offer') {
          const ask = nos.gt.find((r) => r.kind === 'ask' && r.id === body.ask_id && r.status === 'approved');
          if (!ask) return Response.json({ ok: false, error_code: 'ASK_NOT_FOUND' }, { status: 404 });
          if (ask.email === body.email) return Response.json({ ok: false, error_code: 'OWN_ASK' }, { status: 409 });
          if (nos.gt.some((r) => r.kind === 'offer' && r.ask_id === body.ask_id && r.email === body.email)) return Response.json({ ok: false, error_code: 'ALREADY_OFFERED' }, { status: 409 });
        }
        const id = `gt${String(nos.gt.length + 1).padStart(6, '0')}`;
        nos.gt.push({ ...body, id, status: 'waiting' });
        return Response.json({ ok: true, id });
      }
      return Response.json({ ok: false, error_code: 'NOT_FOUND' }, { status: 404 });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
  const pagesEnv = {
    RESEND_API_KEY: 're_test',
    EMAIL_FROM: 'West Peek <hello@joinwestpeek.com>',
    LEAD_TO: 'leads@example.test',
    FORMS_MAILER_SECRET: 'mailer-secret',
    FORMS_PROBE_SECRET: 'probe-secret',
    FORMS_ALARM_TO: ALARM_TO,
    // mailer 'old': the deployed Worker runs a copy from before this site's alarm codes (it was last
    // deployed 23 Nov 2026): /report answers ok, judges nothing it does not know, and has no `judged`.
    // 'noclaim' and 'old': a deployed Worker with no /note-claim door yet.
    FORMS_MAILER: { fetch: (u, init) => {
      const path = new URL(u).pathname;
      if ((mailer === 'old' || mailer === 'noclaim') && path === '/note-claim') return Promise.resolve(Response.json({ ok: false, error: 'not_found' }, { status: 404 }));
      // 'nodeal': a deployed Worker with no /founder-deal door yet.
      if ((mailer === 'old' || mailer === 'nodeal') && path === '/founder-deal') return Promise.resolve(Response.json({ ok: false, error: 'not found' }, { status: 404 }));
      if (mailer === 'old' && path === '/report') return Promise.resolve(Response.json({ ok: true, alarms: [], fixed: [], sent: [] }));
      return worker.fetch(new Request(u, init), workerEnv);
    } },
    TURNSTILE_SITE_KEY: '0x4AAAAAAAsite',
    TURNSTILE_SECRET_KEY: '0x4AAAAAAAsecret-real',
    WP_NETWORK_OS_INTAKE_URL: 'https://intake.example.test/api/intake/site-form',
    WP_NETWORK_OS_INTAKE_SECRET: 'intake-secret',
    ...pages
  };
  return { sent, wpos, workerEnv, pagesEnv, fetchStub: (u, i) => fetchStub(u, i), kv, verify, sheet, nos, release: () => release(), releaseSave: () => releaseSave(), setHost: (h) => { currentHost = h; } };
}

/**
 * One POST to /api/lead. By default a real visitor: same-origin, its own IP, and a token that
 * passes siteverify (the CHECKED lane). `token: null` sends none (the unchecked lane). `file`
 * makes it multipart with a deck_file part, exactly as the browser's FormData sends it.
 */
async function submit(w, { host = 'joinwestpeek.com', headers = {}, body = { email: 'founder@example.test', name: 'A Founder', lead_type: 'community_join' }, env, token = 'pass', ip, file, noWait = false } = {}) {
  const pending = [];
  const real = globalThis.fetch;
  globalThis.fetch = w.fetchStub;
  w.setHost(host);
  try {
    const fields = { ...body, ...(token !== null && !('cf-turnstile-response' in body) ? { 'cf-turnstile-response': token } : {}) };
    const baseHeaders = { origin: `https://${host}`, 'cf-connecting-ip': ip || `203.0.113.${nextIp++ % 250}`, ...headers };
    let init;
    if (file) {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.set(k, v);
      fd.set('deck_file', new File([file.bytes], file.name || 'deck.pdf', { type: file.type || 'application/pdf' }));
      init = { method: 'POST', headers: baseHeaders, body: fd };
    } else {
      init = { method: 'POST', headers: { 'content-type': 'application/json', ...baseHeaders }, body: JSON.stringify(fields) };
    }
    const request = new Request(`https://${host}/api/lead`, init);
    const res = await lead.onRequestPost({ request, env: env || w.pagesEnv, waitUntil: (p) => pending.push(p) });
    if (!noWait) await Promise.all(pending);
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text, pending };
  } finally {
    globalThis.fetch = real;
  }
}

const alarmsIn = (list) => list.filter((m) => /\[West Peek forms\]/.test(m.subject) && !/Fixed/.test(m.subject));
const fixedIn = (list) => list.filter((m) => /\[West Peek forms\] Fixed/.test(m.subject));
const leadsIn = (list) => list.filter((m) => /New (enquiry|inquiry)/.test(m.subject));
const allLeads = (w) => [...leadsIn(w.sent.cloudflare), ...leadsIn(w.sent.resend)];

const quiet = console.error;
console.error = () => {};
const loud = console.log;
console.log = () => {};
try {
  // 1. Primary channel (Cloudflare) down: the lead goes out by Resend, and the alarm fires ONCE for
  //    two failing submissions, through Resend (the channel that did not fail), to all three.
  {
    const w = world({ cloudflare: 'down', resend: 'up' });
    const a = await submit(w);
    const b = await submit(w);
    check('primary down: visitor succeeds', a.status === 200 && a.body.ok === true, JSON.stringify(a.body));
    check('primary down: delivered by resend', a.body.delivered_by === 'resend', JSON.stringify(a.body));
    check('primary down: second visitor succeeds too', b.status === 200 && b.body.ok === true);
    check('primary down: both leads reached the inbox', leadsIn(w.sent.resend).length === 2, `${leadsIn(w.sent.resend).length}`);
    const alarms = alarmsIn(w.sent.resend);
    check('primary down: one alarm per address, not two', alarms.length === 3, `${alarms.length} alarm emails`);
    check('primary down: alarm names the code and says the lead was delivered', alarms.every((m) => /cloudflare_failed/.test(m.subject) && /still reached the inbox/.test(m.text)));
    check('primary down: every alarm carries an HTML copy', alarms.length > 0 && alarms.every((m) => String(m.html || '').startsWith('<!doctype html>')), JSON.stringify(alarms.map((m) => String(m.html || '').slice(0, 40))));
    const rec = JSON.parse((await w.kv.get('incident:cloudflare_failed')) || '{}');
    check('primary down: incident counts both submissions', rec.count === 2 && rec.delivered === 2 && rec.lost === 0, JSON.stringify(rec));

    // Recovery: Cloudflare comes back, the next submission closes the incident with a "fixed" email.
    const healed = world({ cloudflare: 'up', resend: 'up', kv: w.kv });
    const c = await submit(healed);
    check('recovery: delivered by cloudflare', c.body.delivered_by === 'cloudflare', JSON.stringify(c.body));
    check('recovery: a fixed email goes out', fixedIn(healed.sent.cloudflare).length === 3, `${fixedIn(healed.sent.cloudflare).length}`);
    check('recovery: incident closed', (await w.kv.get('incident:cloudflare_failed')) === null);
  }

  // 1b. The 2 Nov 2026 outage itself: the Resend key is dead. The lead still arrives (Cloudflare).
  {
    const w = world({ cloudflare: 'up', resend: 'down' });
    const r = await submit(w);
    check('resend dead (the 2 Nov outage): visitor succeeds', r.status === 200 && r.body.ok === true, JSON.stringify(r.body));
    check('resend dead: lead delivered by cloudflare', leadsIn(w.sent.cloudflare).length === 1);
  }

  // 2. Both channels down: the visitor sees the error (non-ok, so the form shows the fallback), and
  //    the incident is still RECORDED with the lost submission even though no alarm could be mailed.
  {
    const w = world({ cloudflare: 'down', resend: 'down' });
    const r = await submit(w);
    check('both down: visitor sees an error', r.status === 502 && r.body.ok === false && r.body.error === 'delivery_failed', JSON.stringify(r.body));
    const rec = JSON.parse((await w.kv.get('incident:delivery_failed')) || 'null');
    check('both down: incident recorded as a lost lead', rec && rec.count === 1 && rec.lost === 1, JSON.stringify(rec));
    check('both down: nothing claims to have been delivered', w.sent.cloudflare.length === 0 && w.sent.resend.length === 0);
  }

  // 3. Hourly dedupe: the same problem an hour later alarms again.
  {
    const kv = memKV();
    const outcome = { host: 'joinwestpeek.com', form: 'x', delivered: true, delivered_by: 'resend', channels: { cloudflare: 'failed', resend: 'ok' } };
    const w = world({ cloudflare: 'down', kv });
    const realFetch = globalThis.fetch;
    globalThis.fetch = w.fetchStub;
    const t0 = Date.UTC(2026, 10, 9, 15);
    const { handleReport } = await import('../workers/forms-mailer/src/index.js');
    const first = await handleReport(w.workerEnv, outcome, w.fetchStub, t0);
    const soon = await handleReport(w.workerEnv, outcome, w.fetchStub, t0 + 10 * 60 * 1000);
    const later = await handleReport(w.workerEnv, outcome, w.fetchStub, t0 + 61 * 60 * 1000);
    globalThis.fetch = realFetch;
    check('dedupe: first alarm sent', first.alarms.length === 1);
    check('dedupe: none ten minutes later', soon.alarms.length === 0);
    check('dedupe: again after an hour', later.alarms.length === 1);
  }

  // 4. Option B (her 15 Nov ruling kept, 23 Nov 2026): no token or siteverify down is DELIVERED on
  //    the unchecked lane (no attachment, tighter caps) and the broken check alarms; missing keys,
  //    a forged token or another site's token are REFUSED with nothing sent and no sheet row.
  {
    const ventures = { email: 'f@example.test', lead_type: 'founder_apply' };

    const nokeys = world({ pages: { TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: '' } });
    const r = await submit(nokeys, { host: 'westpeek.ventures', body: ventures });
    check('keys missing: refused 503', r.status === 503 && r.body.error === 'bot_check_not_configured', JSON.stringify(r.body));
    check('keys missing: no lead sent, no sheet row', allLeads(nokeys).length === 0 && nokeys.sheet.length === 0);
    check('keys missing: alarm sent', alarmsIn(nokeys.sent.cloudflare).some((m) => /bot_check_not_configured/.test(m.subject)));

    const down = world({ siteverify: 'down' });
    const d = await submit(down, { host: 'westpeek.ventures', body: ventures });
    check('siteverify unreachable: delivered unchecked', d.status === 200 && d.body.ok === true && d.body.bot_check === 'unavailable' && d.body.lane === 'unchecked', JSON.stringify(d.body));
    check('siteverify unreachable: lead reached the inbox', allLeads(down).length >= 1);
    check('siteverify unreachable: alarm sent', alarmsIn(down.sent.cloudflare).some((m) => /bot_check_unavailable/.test(m.subject)));

    const h500 = world({ siteverify: 'http500' });
    const e = await submit(h500, { host: 'westpeek.ventures', body: ventures });
    check('siteverify 500: delivered unchecked', e.status === 200 && e.body.lane === 'unchecked', JSON.stringify(e.body));

    const nt = world();
    const n = await submit(nt, { host: 'westpeek.ventures', body: ventures, token: null });
    check('no token: delivered unchecked', n.status === 200 && n.body.ok === true && n.body.bot_check === 'no_token' && n.body.lane === 'unchecked', JSON.stringify(n.body));
    check('no token: siteverify not called', nt.verify.length === 0);

    const spent = world();
    const sp = await submit(spent, { host: 'westpeek.ventures', body: ventures, token: 'spent' });
    check('spent token: refused 400', sp.status === 400 && sp.body.error === 'bot_check_failed', JSON.stringify(sp.body));
  }

  // 10. Every host verifies with ITS project's secret, and refuses a forged token or another site's
  //     token: nothing sent, no sheet row. A passing token is the checked lane.
  for (const host of SITES) {
    const secret = `0x4AAAAAAA-secret-for-${host}`;
    const w = world({ pages: { TURNSTILE_SECRET_KEY: secret } });
    const forged = await submit(w, { host, token: 'forged' });
    check(`${host} forged token: refused 400`, forged.status === 400 && forged.body.error === 'bot_check_failed', JSON.stringify(forged.body));
    const other = await submit(w, { host, token: 'other-site' });
    check(`${host} another site's token: refused 400`, other.status === 400 && other.body.error === 'bot_check_failed', JSON.stringify(other.body));
    check(`${host} refused: no lead sent, no sheet row`, allLeads(w).length === 0 && w.sheet.length === 0, `${allLeads(w).length} leads, ${w.sheet.length} rows`);
    const ok = await submit(w, { host, token: 'pass' });
    check(`${host} valid token: delivered on the checked lane`, ok.status === 200 && ok.body.ok === true && ok.body.lane === 'checked', JSON.stringify(ok.body));
    check(`${host} siteverify was called with this site's own secret`, w.verify.length === 3 && w.verify.every((v) => v.secret === secret), JSON.stringify(w.verify.map((v) => v.secret)));
    const nt = await submit(w, { host, token: null });
    check(`${host} no token: delivered on the unchecked lane`, nt.status === 200 && nt.body.lane === 'unchecked', JSON.stringify(nt.body));
    const noOrigin = await submit(w, { host, headers: { origin: '' } });
    check(`${host} no Origin: dropped, nothing more sent`, noOrigin.status === 202 && noOrigin.body.ok === true && noOrigin.body.sheet === 'skipped' && allLeads(w).length === 2, JSON.stringify(noOrigin.body));
  }

  // 11. Cloudflare's published TEST secret is a rubber stamp: refused as "no key" on a real host,
  //     accepted only on a preview (where its fixed hostname "example.com" is expected).
  {
    const testKeys = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };
    const w = world({ pages: testKeys });
    const prod = await submit(w, { host: 'westpeek.ventures', token: 'test-key' });
    check('test secret on a real host: refused 503', prod.status === 503 && prod.body.error === 'bot_check_not_configured' && allLeads(w).length === 0, JSON.stringify(prod.body));
    const prev = await submit(w, { host: 'jwp-lead-lock.west-peek-ventures.pages.dev', token: 'test-key' });
    check('test secret on a preview: checked lane', prev.status === 200 && prev.body.lane === 'checked', JSON.stringify(prev.body));
    check('a preview lead is TEST in the subject', allLeads(w).some((m) => /^TEST: New enquiry/.test(m.subject)), allLeads(w).map((m) => m.subject).join(' | '));
    const real = world();
    const notPreview = await submit(real, { host: 'westpeek.ventures', token: 'test-key' });
    check('a test-key token on a real secret: refused (wrong hostname)', notPreview.status === 400, JSON.stringify(notPreview.body));
    const { onRequestGet } = lead;
    const g = await onRequestGet({ request: new Request('https://westpeekproductions.com/api/lead'), env: w.pagesEnv }).json();
    check('GET on a real host with the test key: no site key handed out', g.bot_check === 'not_configured' && !g.turnstile_site_key, JSON.stringify(g));
    for (const host of SITES) {
      const gr = await onRequestGet({ request: new Request(`https://${host}/api/lead`), env: real.pagesEnv }).json();
      check(`GET ${host}: hands out the site key`, gr.bot_check === 'ok' && gr.turnstile_site_key === '0x4AAAAAAAsite', JSON.stringify(gr));
    }
  }

  // 12. Daily caps. Unchecked: 3 per IP, then refused 429 with nothing sent. Any lane: 150 per IP, so a party
  //     on one wifi gets through (26 Dec 2026).
  //     Site-wide unchecked: 25. A refused submission is not counted.
  {
    const w = world();
    const ip = '198.51.100.7';
    const got = [];
    for (let i = 0; i < 4; i += 1) got.push((await submit(w, { token: null, ip })).status);
    check('unchecked per-IP cap: 3 delivered, the 4th refused 429', got.join(',') === '200,200,200,429', got.join(','));
    check('unchecked per-IP cap: only 3 leads sent', allLeads(w).length === 3, `${allLeads(w).length}`);
    const checked = await submit(w, { ip });
    check('a checked lead from the same IP still gets through', checked.status === 200 && checked.body.lane === 'checked', JSON.stringify(checked.body));
    const room = [];
    for (let i = 0; i < 100; i += 1) room.push((await submit(w, { ip })).status);
    check('a party on one wifi: 100 more checked guests from one IP all get through', room.every((x) => x === 200), room.join(','));
    const atCap = (suffix, count, kv) => kv.map.set([...kv.map.keys()].find((k) => k.startsWith('quota:') && k.includes(suffix)), String(count));
    atCap(':ip:', 149, w.kv);
    const last = await submit(w, { ip });
    const past = await submit(w, { ip });
    check('any-lane per-IP cap: the 150th from one IP sent, the 151st refused 429', last.status === 200 && past.status === 429 && past.body.error === 'rate_limited', `${last.status} ${JSON.stringify(past.body)}`);

    const g = world();
    const statuses = [];
    for (let i = 0; i < 26; i += 1) statuses.push((await submit(g, { token: null, ip: `192.0.2.${i}` })).status);
    check('site-wide unchecked cap: 25 delivered, the 26th refused', statuses.slice(0, 25).every((x) => x === 200) && statuses[25] === 429, statuses.join(','));
    const stillChecked = await submit(g, { ip: '192.0.2.200' });
    check('site-wide unchecked cap: a checked lead still gets through', stillChecked.status === 200, JSON.stringify(stillChecked.body));
    check('caps never store a raw IP', [...g.kv.map.keys()].every((k) => !k.includes('192.0.2.')), [...g.kv.map.keys()].slice(0, 3).join(','));

    const c = world();
    await submit(c, { ip: '100.64.0.1' });
    atCap(':all:checked', 499, c.kv);
    const lastAll = await submit(c, { ip: '100.64.0.2' });
    const over = await submit(c, { ip: '100.64.1.1' });
    check('site-wide checked cap: the 500th sent, the 501st refused', lastAll.status === 200 && over.status === 429, `${lastAll.status} ${JSON.stringify(over.body)}`);
    // What the visitor reads (forms.js errorLead, run as written). That 501st sender did nothing wrong,
    // so the line must not say their connection sent too much.
    const source = readFileSync('shared/assets/js/forms.js', 'utf8').match(/\n  function errorLead\(body\) \{[\s\S]*?\n  \}\n/);
    const said = source ? new Function(`${source[0]}; return errorLead;`)()(over.body) : '';
    check('site-wide cap: the visitor is told nothing was sent, and is not blamed for it', /nothing was sent/.test(said) && !/connection/i.test(said), said || 'errorLead not found');
  }

  // 13. The count cannot be read (KV down): unchecked REFUSED 503 try_again with nothing sent;
  //     checked still delivered, and it alarms. Siteverify down AND KV down: refused, retry message.
  {
    const w = world({ kv: deadKV(), siteverify: 'down' });
    const r = await submit(w);
    check('verify down + count unreadable: refused 503 try_again', r.status === 503 && r.body.error === 'try_again' && /try again/i.test(r.body.message || ''), JSON.stringify(r.body));
    check('verify down + count unreadable: nothing sent, no sheet row', allLeads(w).length === 0 && w.sheet.length === 0);
    const c = world({ kv: deadKV() });
    const ok = await submit(c);
    check('checked + count unreadable: delivered', ok.status === 200 && ok.body.lane === 'checked', JSON.stringify(ok.body));
    check('count unreadable: alarm sent', alarmsIn([...c.sent.cloudflare, ...c.sent.resend]).some((m) => /count_unreadable/.test(m.subject)), [...c.sent.cloudflare, ...c.sent.resend].map((m) => m.subject).join(' | '));
    const junk = memKV();
    const realGet = junk.get;
    junk.get = async (k) => (k.startsWith('quota:') ? 'garbage' : realGet(k));
    const jw = world({ kv: junk });
    const j = await submit(jw, { token: null });
    check('a corrupt count is unreadable, never a free pass', j.status === 503 && j.body.error === 'try_again', JSON.stringify(j.body));
    const noMailer = world({ pages: { FORMS_MAILER: undefined } });
    const nm = await submit(noMailer, { token: null });
    check('no mailer binding (count unreadable): unchecked refused', nm.status === 503 && nm.body.error === 'try_again', JSON.stringify(nm.body));
  }

  // 14. The deck. Checked lane: a real PDF is attached on BOTH channels and one sheet row is
  //     written. A fake PDF (wrong magic bytes, right name and type) or an oversize file is refused
  //     with nothing sent. Unchecked lane: the file is never read or attached, and the response
  //     says so. A hostile filename is cleaned.
  {
    const w = world({ pages: { FORMS_PROBE_CF_TO: 'verified@example.test' } });
    const body = { email: 'founder@acme.example.test', name: 'Ada Founder', lead_type: 'founder_apply' };
    const ok = await submit(w, { host: 'westpeek.ventures', body, file: { bytes: PDF, name: '../../Acme <Seed>.pdf' } });
    check('valid lead + deck: delivered, deck attached', ok.status === 200 && ok.body.deck === 'attached' && ok.body.sheet === 'ok', JSON.stringify(ok.body));
    const cf = leadsIn(w.sent.cloudflare)[0];
    const rs = leadsIn(w.sent.resend)[0];
    check('valid lead + deck: Cloudflare email carries the PDF', cf && cf.attachments && cf.attachments.length === 1 && cf.attachments[0].type === 'application/pdf', JSON.stringify(cf && cf.attachments && cf.attachments.map((a) => a.filename)));
    check('valid lead + deck: Resend email carries the PDF', rs && rs.attachments && rs.attachments.length === 1 && Buffer.from(rs.attachments[0].content, 'base64').subarray(0, 5).toString() === '%PDF-', JSON.stringify(rs && rs.attachments && rs.attachments.map((a) => a.filename)));
    check('valid lead + deck: filename cleaned', rs && rs.attachments[0].filename === 'Acme Seed.pdf', rs && rs.attachments[0].filename);
    check('valid lead + deck: exactly one sheet row', w.sheet.length === 1 && w.sheet[0].email === body.email, `${w.sheet.length}`);

    const fake = world();
    const f = await submit(fake, { host: 'westpeek.ventures', body, file: { bytes: FAKE_PDF, name: 'deck.pdf', type: 'application/pdf' } });
    check('fake PDF: refused 400 deck_file_invalid', f.status === 400 && f.body.error === 'deck_file_invalid', JSON.stringify(f.body));
    check('fake PDF: nothing sent, no sheet row', allLeads(fake).length === 0 && fake.sheet.length === 0);

    const big = world();
    const huge = new Uint8Array(10 * 1024 * 1024 + 1);
    huge.set(new TextEncoder().encode('%PDF-'));
    const o = await submit(big, { host: 'westpeek.ventures', body, file: { bytes: huge } });
    check('oversize PDF: refused 400 deck_file_too_large', o.status === 400 && o.body.error === 'deck_file_too_large', JSON.stringify(o.body));
    check('oversize PDF: nothing sent', allLeads(big).length === 0 && big.sheet.length === 0);
    const edge = world();
    const exact = new Uint8Array(10 * 1024 * 1024);
    exact.set(new TextEncoder().encode('%PDF-'));
    const x = await submit(edge, { host: 'westpeek.ventures', body, file: { bytes: exact } });
    check('exactly 10 MB: accepted', x.status === 200 && x.body.deck === 'attached', JSON.stringify(x.body));

    const un = world();
    const u = await submit(un, { host: 'westpeek.ventures', body, token: null, file: { bytes: FAKE_PDF } });
    check('unchecked + file: delivered without it, response says not_attached', u.status === 200 && u.body.deck === 'not_attached', JSON.stringify(u.body));
    check('unchecked + file: no attachment on any channel', [...un.sent.cloudflare, ...un.sent.resend].every((m) => !m.attachments), '');
    check('unchecked + file: the email says a file was sent but not attached', allLeads(un).every((m) => /NOT attached/.test(m.text)));
  }

  // 15. replyTo is one validated address. A list, a display name or a line break is refused.
  {
    const w = world();
    for (const bad of ['a@x.test, b@y.test', 'Ann <a@x.test>', 'a@x.test\r\nBcc: v@y.test', 'a@x.test b@y.test', 'a@localhost', `${'a'.repeat(250)}@x.test`]) {
      const r = await submit(w, { body: { email: bad, lead_type: 'community_join' } });
      check(`replyTo ${JSON.stringify(bad).slice(0, 30)}: refused invalid_email`, r.status === 400 && r.body.error === 'invalid_email', JSON.stringify(r.body));
    }
    check('replyTo: nothing sent for any of them', allLeads(w).length === 0);
    const good = await submit(w, { body: { email: "o'neil+deals@sub.example.test", lead_type: 'community_join' } });
    check('replyTo: a plus-tagged, apostrophe address is fine', good.status === 200, JSON.stringify(good.body));
    check('replyTo: it is the reply-to, exactly', leadsIn(w.sent.cloudflare)[0]?.replyTo === "o'neil+deals@sub.example.test");
  }

  // 5. The probe: a wrong, stale or missing-secret signature is refused and sends nothing; a right
  //    one skips the bot check, mails the OS inbox (never LEAD_TO) through BOTH channels.
  {
    const w = world();
    const bad = await submit(w, { host: 'westpeek.ventures', headers: { 'x-wp-forms-probe': await signProbe('wrong-secret', 'westpeek.ventures') } });
    check('probe: wrong signature refused', bad.status === 401 && bad.body.error === 'probe_refused', JSON.stringify(bad.body));
    const stale = await submit(w, { host: 'westpeek.ventures', headers: { 'x-wp-forms-probe': await signProbe('probe-secret', 'westpeek.ventures', Math.floor(Date.now() / 1000) - 3600) } });
    check('probe: stale signature refused', stale.status === 401, JSON.stringify(stale.body));
    const otherHost = await submit(w, { host: 'westpeek.ventures', headers: { 'x-wp-forms-probe': await signProbe('probe-secret', 'joinwestpeek.com') } });
    check('probe: signature for another host refused', otherHost.status === 401, JSON.stringify(otherHost.body));
    check('probe: refusals sent nothing', w.sent.cloudflare.length === 0 && w.sent.resend.length === 0);

    const good = await submit(w, { host: 'westpeek.ventures', headers: { 'x-wp-forms-probe': await signProbe('probe-secret', 'westpeek.ventures') }, body: { email: 'os@joinwestpeek.com', lead_type: 'probe' } });
    check('probe: valid signature passes without Turnstile keys', good.status === 200 && good.body.probe === true, JSON.stringify(good.body));
    const all = [...w.sent.cloudflare.map((m) => m.to), ...w.sent.resend.flatMap((m) => m.to)];
    check('probe: both channels used', w.sent.cloudflare.length === 1 && w.sent.resend.length === 1, JSON.stringify(all));
    check('probe: only the OS inbox', all.every((to) => to === 'os@joinwestpeek.com'), JSON.stringify(all));

    const dead = world({ resend: 'down' });
    const p = await submit(dead, { host: 'joinwestpeek.com', headers: { 'x-wp-forms-probe': await signProbe('probe-secret', 'joinwestpeek.com') }, body: { email: 'os@joinwestpeek.com', lead_type: 'probe' } });
    check('probe: a dead backup fails the probe', p.status === 502 && p.body.channels?.resend === 'failed', JSON.stringify(p.body));
  }

  // 6. The 7 Nov 2026 incident: LEAD_TO was added as an Email Routing destination but never
  //    verified. Channel 1 must answer "unverified" (not a 502 failure), Resend carries the lead,
  //    and the alarm is cloudflare_unverified, names the address, and comes at most once a day.
  {
    const w = world({ unverified: ['leads@example.test'] });
    const a = await submit(w);
    const b = await submit(w);
    check('unverified: visitor succeeds', a.status === 200 && a.body.ok === true, JSON.stringify(a.body));
    check('unverified: channel 1 reports unverified, not failed', a.body.channels?.cloudflare === 'unverified', JSON.stringify(a.body.channels));
    check('unverified: lead delivered by resend to LEAD_TO', a.body.delivered_by === 'resend' && leadsIn(w.sent.resend).length === 2 && leadsIn(w.sent.resend).every((m) => m.to.includes('leads@example.test')));
    check('unverified: never raised as cloudflare_failed', (await w.kv.get('incident:cloudflare_failed')) === null);
    const alarms = alarmsIn([...w.sent.resend, ...w.sent.cloudflare]).filter((m) => /cloudflare_unverified/.test(m.subject));
    check('unverified: one alarm per address for two submissions', alarms.length === 3, `${alarms.length}`);
    check('unverified: alarm names the unverified address', alarms.every((m) => m.text.includes('leads@example.test') && /verif/i.test(m.text)));
  }

  // 7. Channel 1 goes to the verified FORMS_PROBE_CF_TO; LEAD_TO still gets every lead by Resend.
  {
    const w = world({ unverified: ['leads@example.test'], pages: { FORMS_PROBE_CF_TO: 'verified@example.test' } });
    const r = await submit(w);
    check('verified cf address: delivered by cloudflare', r.status === 200 && r.body.delivered_by === 'cloudflare', JSON.stringify(r.body));
    check('verified cf address: cloudflare leg went to the verified address only', leadsIn(w.sent.cloudflare).length === 1 && leadsIn(w.sent.cloudflare)[0].to === 'verified@example.test');
    check('verified cf address: LEAD_TO still got it by resend', leadsIn(w.sent.resend).length === 1 && leadsIn(w.sent.resend)[0].to.includes('leads@example.test'));
    check('verified cf address: no alarm', alarmsIn([...w.sent.resend, ...w.sent.cloudflare]).length === 0);
  }

  // 8. The schedule: 8 AM Chicago only, westpeek.ventures daily, all three on Mondays, both DST states.
  {
    const { probeSitesFor, runProbe } = await import('../workers/forms-mailer/src/index.js');
    const tueCst8 = probeSitesFor(new Date(Date.UTC(2026, 10, 10, 14)));
    const tueCst7 = probeSitesFor(new Date(Date.UTC(2026, 10, 10, 13)));
    const monCst8 = probeSitesFor(new Date(Date.UTC(2026, 10, 9, 14)));
    const tueCdt8 = probeSitesFor(new Date(Date.UTC(2026, 6, 14, 13)));
    const tueCdt9 = probeSitesFor(new Date(Date.UTC(2026, 6, 14, 14)));
    check('schedule: Tuesday 8 AM CST probes ventures only', JSON.stringify(tueCst8) === '["westpeek.ventures"]', JSON.stringify(tueCst8));
    check('schedule: 7 AM CST probes nothing', tueCst7.length === 0);
    check('schedule: Monday 8 AM probes all three', monCst8.length === 3);
    check('schedule: Tuesday 8 AM CDT probes ventures', JSON.stringify(tueCdt8) === '["westpeek.ventures"]');
    check('schedule: 9 AM CDT probes nothing', tueCdt9.length === 0);

    // The daily probe while the channel-1 address awaits verification: a note, not an alarm.
    const w = world({ unverified: ['verified@example.test'], pages: { FORMS_PROBE_CF_TO: 'verified@example.test' } });
    w.pagesEnv.TURNSTILE_SITE_KEY = '';
    const siteFetch = async (url, init) => {
      if (String(url).endsWith('/api/lead')) {
        const host = new URL(String(url)).host;
        const real = globalThis.fetch;
        globalThis.fetch = w.fetchStub;
        try {
          return await lead.onRequestPost({ request: new Request(String(url), { ...init, headers: { ...init.headers, origin: `https://${host}` } }), env: w.pagesEnv, waitUntil: () => {} });
        } finally { globalThis.fetch = real; }
      }
      return w.fetchStub(url, init);
    };
    const res = await runProbe(w.workerEnv, siteFetch, ['westpeek.ventures']);
    check('daily probe: unverified channel-1 address is ok with a note', res.ok === true && res.notes.length === 1 && res.notes[0].includes('verified@example.test'), JSON.stringify(res));
    check('daily probe: no alarm for an unverified address', alarmsIn([...w.sent.resend, ...w.sent.cloudflare]).length === 0);
    const none = await runProbe(w.workerEnv, siteFetch, []);
    check('probe: zero sites is a named stop', none.ok === false && none.stop === 'NO_SITES_SELECTED');
  }

  // 9. A productions inquiry reads on a phone in Scooter's layout (15 Nov 2026): his subject, his
  //    order, no empty or tracking lines, Reply-To the submitter, a link to Inquiries, TEST flagged.
  {
    const body = {
      lead_type: 'productions_start_a_project', site: 'westpeekproductions.com', source_page: '/start', landing_page: '/what-we-do',
      utm_source: 'linkedin', utm_medium: 'social', utm_campaign: 'fall', referrer_host: 'www.linkedin.com',
      need_type: 'Build community', need_other: '', initiative: 'A spring alumni series.', timing: '1 to 3 months',
      name: 'Dana Reyes', email: 'dana@harborfund.org', organization: 'Harbor Fund', heard_about: 'LinkedIn', website: ''
    };
    const w = world({ cloudflare: 'down' });
    const r = await submit(w, { host: 'westpeekproductions.com', body });
    const m = w.sent.resend.find((x) => /New inquiry/.test(x.subject)) || {};
    check('inquiry: delivered', r.status === 200 && r.body.ok === true, JSON.stringify(r.body));
    check('inquiry: subject is New inquiry: Organization - Name', m.subject === 'New inquiry: Harbor Fund - Dana Reyes', m.subject);
    check('inquiry: Reply-To is the submitter', m.reply_to === 'dana@harborfund.org', m.reply_to);
    const order = ['Name: Dana Reyes', 'Email: dana@harborfund.org', 'Organization: Harbor Fund', 'Needs: Build community — A spring alumni series.', 'Timing: 1 to 3 months', 'Heard about us: LinkedIn', 'Submitted: '];
    const at = order.map((l) => (m.text || '').indexOf(l));
    check('inquiry: fields in his order', at.every((i, n) => i >= 0 && (n === 0 || i > at[n - 1])), JSON.stringify(at));
    check('inquiry: Submitted is a readable Eastern time', /Submitted: \w+day, \w+ \d+, \d{4} at \d+:\d\d [AP]M E[SD]T/.test(m.text || ''), (m.text || '').match(/Submitted: .*/)?.[0]);
    check('inquiry: no tracking labels or raw field names', !/utm_|source_page|landing_page|referrer_host|lead_type|submitted_at|site:|website:|\/api\/lead/.test(`${m.text}${m.html}`));
    check('inquiry: links to Inquiries on the same site', (m.text || '').includes('https://westpeekproductions.com/dashboard/inquiries') && /href="https:\/\/westpeekproductions\.com\/dashboard\/inquiries"/.test(m.html || ''));
    check('inquiry: the email is a clickable link in the html part', /href="mailto:dana@harborfund\.org"/.test(m.html || ''));
    check('inquiry: a real one is not marked TEST', !/TEST/.test(`${m.subject}${m.text}`));

    const t = world({ cloudflare: 'down' });
    await submit(t, { host: 'work-wpc.west-peek-productions.pages.dev', body: { ...body, organization: '', need_type: 'Other', need_other: 'A gala film', initiative: '' } });
    const tm = t.sent.resend.find((x) => /New inquiry/.test(x.subject)) || {};
    // 29 Dec 2026: a preview host never makes a real person TEST.
    check('inquiry: a real person on a preview is not TEST and gets the live dashboard', tm.subject === 'New inquiry: Dana Reyes' && (tm.text || '').includes('https://westpeekproductions.com/dashboard/inquiries') && !(tm.text || '').includes('pages.dev/dashboard'), tm.subject);
    check('inquiry: an empty field is left out, not shown blank', !/Organization:/.test(tm.text || '') && /Needs: Something else: A gala film\n/.test(tm.text || ''), tm.text);
    const tt = world({ cloudflare: 'down' });
    await submit(tt, { host: 'work-wpc.west-peek-productions.pages.dev', body: { ...body, name: 'TEST Preview', organization: '' } });
    const ttm = tt.sent.resend.find((x) => /New inquiry/.test(x.subject)) || {};
    check('inquiry: a marked test on a preview is TEST and opens that preview\'s Inquiries', ttm.subject === 'TEST: New inquiry: TEST Preview' && (ttm.text || '').includes('https://work-wpc.west-peek-productions.pages.dev/dashboard/inquiries'), ttm.subject);
    // Scooter, 19 Nov 2026: "confirm new inquiry emails link to the live dashboard, not the preview address".
    const live = 'https://westpeekproductions.com/dashboard/inquiries';
    const hosts = ['westpeekproductions.com', 'www.westpeekproductions.com', 'productions.joinwestpeek.com', 'productions.westpeek.co', 'westpeek-productions.com', 'west-peek-productions.pages.dev'];
    const linked = hosts.map((h) => lead.productionsInquiryMail({ name: 'Dana Reyes', email: 'dana@harborfund.org' }, `https://${h}/api/lead`));
    check('inquiry: every production host links to the live dashboard, never its own host', linked.every((x) => x.dashboard === live && x.text.includes(live) && x.html.includes(`href="${live}"`)), linked.map((x) => x.dashboard).join(' '));
    const pvUrl = 'https://work-wpc.west-peek-productions.pages.dev/api/lead';
    const pv = lead.productionsInquiryMail({ name: 'TEST Dana', email: 'dana@harborfund.org' }, pvUrl);
    const pvReal = lead.productionsInquiryMail({ name: 'Dana Reyes', email: 'dana@harborfund.org' }, pvUrl);
    check('inquiry: only a marked test on a branch preview links to the preview, and it is marked TEST', pv.dashboard === 'https://work-wpc.west-peek-productions.pages.dev/dashboard/inquiries' && pv.test === true && /^TEST: /.test(pv.subject)
      && pvReal.dashboard === live && pvReal.test === false && !/^TEST/.test(pvReal.subject));
    const note = 'Sent from a preview copy of the site';
    check('inquiry: a real one from a preview says it is not in the live list; production and tests do not', pvReal.text.includes(note) && pvReal.html.includes(note)
      && !pv.text.includes(note) && linked.every((x) => !x.text.includes(note) && !x.html.includes(note)));
    {
      // TEST only in capitals (name or organization), a reserved domain, or localhost: never a real
      // person whose name or address merely contains "test" (the hourly watch never alerts a TEST lead).
      const prod = 'https://westpeek.ventures/api/lead';
      const real = [
        { name: 'Celeste Moore', email: 'celeste@gmail.com' }, { name: 'Ana Testa', email: 'ana@testa.vc' },
        { name: 'Jane test', email: 'jane@acmefund.vc' }, { name: 'Jane Doe', email: 'jane.test@gmail.com' },
        { name: 'Jane Doe', email: 'test@janedoe.vc' }, { name: 'Sam Lee', organization: 'Test Kitchen Labs', email: 'sam@tk.vc' },
        { name: 'Sam Lee', organization: 'Testing Ground', email: 'sam@tg.vc' }, { name: 'TESTA ROSSI', email: 'tr@tr.vc' },
        { name: 'Jo Lee', organization: 'TESTarossa Ventures', email: 'jo@tv.vc' }
      ];
      const marked = [
        { name: 'TEST post-land-check', email: 'ops@ourfund.vc' }, { name: 'Jane Doe', organization: 'TEST', email: 'jane@ourfund.vc' },
        { name: 'Sam (TEST)', email: 'sam@ourfund.vc' }, { name: 'Sam', email: 'sam@x.example.com' }
      ];
      const wrongReal = real.filter((f) => lead.isTestInquiry(f, prod)).map((f) => f.name);
      const wrongMarked = marked.filter((f) => !lead.isTestInquiry(f, prod)).map((f) => f.name);
      check('inquiry: a real name or address containing "test" is a real lead; TEST in capitals or a reserved domain is TEST', !wrongReal.length && !wrongMarked.length, JSON.stringify({ wrongReal, wrongMarked }));
      const ours = { LEAD_TEST_TO: 'owner@ourfund.vc' };
      check('inquiry: our own test inbox with a +test tag is TEST (email-only newsletter); a stranger\'s +test, or ours untagged, is real',
        lead.isTestInquiry({ email: 'Owner+test@ourfund.vc' }, prod, ours) && lead.isTestInquiry({ email: 'owner+test-nl@ourfund.vc' }, prod, ours)
        && !lead.isTestInquiry({ email: 'jane+test@gmail.com' }, prod, ours) && !lead.isTestInquiry({ email: 'owner@ourfund.vc' }, prod, ours)
        && !lead.isTestInquiry({ email: 'owner+test@ourfund.vc' }, prod, {}) && !lead.isTestInquiry({ email: 'owner+testament@ourfund.vc' }, prod, ours));
      const pm = lead.productionsInquiryMail({ name: 'Owner', email: 'owner+test@ourfund.vc' }, 'https://westpeekproductions.com/api/lead', new Date(), ours);
      check('inquiry: the productions email reads our +test inbox as TEST too (subject TEST:)', pm.test === true && /^TEST: /.test(pm.subject), pm.subject);
      check('inquiry: a real person on a project\'s bare pages.dev alias (the live site) is never TEST; a name marked TEST there still is',
        ['west-peek-ventures', 'west-peek-community', 'west-peek-productions', 'join-west-peek-main'].every((h) =>
          !lead.isTestInquiry({ name: 'Celeste Moore', email: 'celeste@gmail.com' }, `https://${h}.pages.dev/api/lead`)
          && lead.isTestInquiry({ name: 'TEST Claude', email: 'celeste@gmail.com' }, `https://${h}.pages.dev/api/lead`)));
      const celeste = { name: 'Celeste Moore', email: 'celeste@gmail.com' };
      check('inquiry: a preview host never makes a real person TEST; a marked name there, and localhost, are TEST',
        !lead.isTestInquiry(celeste, 'https://abc.west-peek-ventures.pages.dev/api/lead')
        && !lead.isTestInquiry(celeste, 'https://work-old.west-peek-community.pages.dev/api/lead')
        && lead.isTestInquiry({ ...celeste, name: 'TEST Celeste' }, 'https://abc.west-peek-ventures.pages.dev/api/lead')
        && lead.isTestInquiry(celeste, 'http://localhost:8788/api/lead'));
    }
    {
      // 29 Dec 2026: a real visitor signed up on a stale preview, which carries no contacts door
      // address, and was never written to the sheet.
      const door = 'https://network.joinwestpeek.com/api/intake/site-form';
      const on = async (name, { host = 'work-old.west-peek-community.pages.dev', pages = { WP_NETWORK_OS_INTAKE_URL: '' } } = {}) => {
        const w = world({ pages });
        const inner = w.fetchStub;
        const hits = [];
        w.fetchStub = (u, i) => {
          if (!String(u).startsWith('https://network.joinwestpeek.com/')) return inner(u, i);
          hits.push(String(u));
          return inner('https://intake.example.test/api/intake/site-form', i);
        };
        const r = await submit(w, { host, body: { email: 'visitor@gmail.com', name, lead_type: 'community_join' } });
        return { r, hits, w };
      };
      const realOne = await on('Real Visitor');
      check('preview: a real person with no intake address is saved through the production door', realOne.r.status === 200 && realOne.hits.length === 1 && realOne.hits[0] === door && realOne.w.sheet.length === 1, JSON.stringify({ status: realOne.r.status, hits: realOne.hits, saved: realOne.w.sheet.length }));
      const testOne = await on('TEST Preview Visitor');
      check('preview: a marked test never reaches the production door', testOne.hits.length === 0 && testOne.w.sheet.length === 0, JSON.stringify(testOne.hits));
      // Its own intake address is the preview Network OS, so a real person goes live all the same.
      const own = await on('Real Visitor', { pages: {} });
      check('preview: a real person goes live even when the preview has its own intake address', own.r.status === 200 && own.hits.length === 1 && own.hits[0] === door, JSON.stringify(own.hits));
      for (const other of ['work-old.west-peek-ventures.pages.dev']) {
        const there = await on('Real Visitor', { host: other, pages: {} });
        check(`preview: a real person on ${other} is saved live`, there.r.status === 200 && there.hits.length === 1 && there.hits[0] === door, JSON.stringify({ status: there.r.status, hits: there.hits }));
      }
      check('preview test: nothing is saved and no "not saved" alert goes out', alarmsIn([...testOne.w.sent.cloudflare, ...testOne.w.sent.resend]).length === 0, JSON.stringify(alarmsIn([...testOne.w.sent.cloudflare, ...testOne.w.sent.resend]).map((m) => m.subject)));

      const elsewhere = ['https://joinwestpeek.com/api/lead', 'https://west-peek-community.pages.dev/api/lead', 'https://work-old.west-peek-community.pages.dev.evil.test/api/lead', 'http://localhost:8788/api/lead'];
      const person = { name: 'Real Visitor', email: 'visitor@gmail.com' };
      const moved = elsewhere.filter((u) => lead.previewRoute({}, person, u).preview !== null);
      check('preview: only a branch preview of this project is routed', moved.length === 0, moved.join(','));
      const host = 'work-old.west-peek-community.pages.dev';
      const join = (w, ip, extra = {}) => submit(w, { host, ip, body: { email: 'visitor@gmail.com', name: 'Real Visitor', lead_type: 'community_join' }, ...extra });
      const through = (w) => {
        const inner = w.fetchStub;
        w.fetchStub = (u, i) => inner(String(u) === door ? 'https://intake.example.test/api/intake/site-form' : u, i);
        return w;
      };
      // Previews have their own daily count: using it all up takes nothing from the live site.
      const capped = through(world({ pages: {} }));
      const got = [];
      for (let i = 0; i < 21; i += 1) got.push((await join(capped, '198.51.100.9')).status);
      check('preview: 20 from one connection, the 21st is refused', got.slice(0, 20).every((s) => s === 200) && got[20] === 429 && capped.sheet.length === 20, `${got.join(',')} rows=${capped.sheet.length}`);
      const live = await join(capped, '198.51.100.9', { host: 'joinwestpeek.com', token: null });
      check('preview: its count never uses up the live unchecked allowance', live.status === 200 && capped.sheet.length === 21, `${live.status} rows=${capped.sheet.length}`);
      const blind = through(world({ pages: { WP_NETWORK_OS_INTAKE_URL: '' }, kv: deadKV() }));
      const unread = await join(blind, '198.51.100.9');
      check('preview: count unreadable is refused, nothing written live', unread.status === 503 && allLeads(blind).length === 0 && blind.sheet.length === 0, `${unread.status} mails=${allLeads(blind).length} rows=${blind.sheet.length}`);

      // What a preview reads: live records, unless a test run asks for the preview's own.
      const at = (u, headers = {}) => new Request(u, { headers });
      const own_env = { WP_NETWORK_OS_INTAKE_URL: 'https://intake.example.test/api/intake/site-form' };
      const asked = { [lead.PREVIEW_DATA_HEADER]: 'preview' };
      check('preview read: a visitor sees the live records', lead.previewReadEnv(own_env, at(`https://${host}/update`)).WP_NETWORK_OS_INTAKE_URL === door);
      check('preview read: a test run sees the preview\'s own', lead.previewReadEnv(own_env, at(`https://${host}/update`, asked)) === own_env);
      check('preview read: the live host is untouched, header or not', lead.previewReadEnv(own_env, at('https://joinwestpeek.com/update', asked)) === own_env && !lead.asksPreviewData(at('https://joinwestpeek.com/update', asked)));

      // A Productions inquiry from a preview: a real one is listed in the live dashboard.
      const inquiry = async (name, mailerDb) => {
        const w = through(world({ pages: {}, mailerDb, cloudflare: 'down' }));
        const r = await submit(w, { host: 'work-old.west-peek-productions.pages.dev', body: { lead_type: 'productions_start_a_project', name, email: 'dana@harborfund.org', organization: 'Harbor Fund', need_type: 'Build community' } });
        const mail = w.sent.resend.find((x) => /New inquiry/.test(x.subject)) || {};
        return { r, mail };
      };
      const rowsIn = (db) => { try { return db.sqlite.prepare('SELECT name FROM web_inquiry').all().length; } catch { return 0; } };
      const listedDb = fakeD1();
      const listed = await inquiry('Dana Reyes', listedDb);
      check('preview inquiry: a real one is kept in the live dashboard database', listed.r.status === 200 && rowsIn(listedDb) === 1 && !/not in the live dashboard list/.test(listed.mail.text || ''), `${listed.r.status} rows=${rowsIn(listedDb)}`);
      const lost = await inquiry('Dana Reyes', null);
      check('preview inquiry: not kept live, and the email says so', lost.r.status === 200 && /not in the live dashboard list/.test(lost.mail.text || ''), `${lost.r.status} ${lost.mail.subject}`);
      const testDb = fakeD1();
      await inquiry('TEST Dana Reyes', testDb);
      check('preview inquiry: a TEST one never reaches the live dashboard', rowsIn(testDb) === 0, `rows=${rowsIn(testDb)}`);
    }
    check('inquiry: a test address on production is TEST too', lead.isTestInquiry({ email: 'scooter+x@example.test', name: 'Scooter' }, 'https://westpeekproductions.com/api/lead') && !lead.isTestInquiry({ email: 'a@testament.org', name: 'Testament Fund' }, 'https://westpeekproductions.com/api/lead'));

    // Each preview read, through its real route: a visitor on an old preview link gets the live record,
    // a test runner that asks for test data gets the preview's own.
    {
      const live = 'network.joinwestpeek.com';
      const own = 'intake.example.test';
      const env = world().pagesEnv;
      const asked = { [lead.PREVIEW_DATA_HEADER]: 'preview' };
      const hostsAsked = async (run) => {
        const seen = [];
        const real = globalThis.fetch;
        globalThis.fetch = async (u) => {
          seen.push(new URL(String(u)).hostname);
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        };
        try { await run(); } catch { /* only where it asked is checked here */ } finally { globalThis.fetch = real; }
        return seen;
      };
      const reads = [
        ['board', '/api/give-take/board', (request) => gtBoard.onRequestGet({ request, env, params: {} })],
        ['member count', '/api/member-count', (request) => memberCount.onRequestGet({ request, env, params: {} })],
        ['event form', '/f/spring-signup', (request) => formRoute.onRequestGet({ request, env, params: { slug: 'spring-signup' } })],
        ['update page', '/update', (request) => updateRoute.onRequestGet({ request, env, params: {} })],
      ];
      let n = 0;
      for (const [name, path, call] of reads) {
        for (const [who, headers, want] of [['a visitor', {}, live], ['a test run', asked, own]]) {
          n += 1;
          const request = new Request(`https://read-${n}.west-peek-community.pages.dev${path}`, { headers });
          const seen = await hostsAsked(() => call(request));
          check(`preview ${name}: ${who} reads from ${want}`, seen.length > 0 && seen.every((h) => h === want), seen.join(',') || 'nothing asked');
        }
      }
    }
    // A TEST entry on a preview never knocks on the live contacts door.
    {
      const w = world();
      const inner = w.fetchStub;
      const urls = [];
      w.fetchStub = (u, i) => { urls.push(String(u)); return inner(u, i); };
      const got = await submit(w, { host: 'work-x.west-peek-community.pages.dev', body: { email: 'founder@example.test', name: 'TEST Founder', lead_type: 'community_join' } });
      const liveCalls = urls.filter((u) => u.includes('network.joinwestpeek.com'));
      check('preview: a TEST sign-up is never posted to the live contacts door', got.status === 200 && liveCalls.length === 0 && w.sheet.length === 0, `${got.status} live=${liveCalls.length} rows=${w.sheet.length}`);
    }

    const c = world({ cloudflare: 'down' });
    await submit(c);
    check('inquiry: other sites keep their own email', leadsIn(c.sent.resend).length === 1 && !c.sent.resend.some((x) => /New inquiry/.test(x.subject)));

    // The Get in touch form (Scooter, 15 Nov 2026): first and last name, title, the service, and for
    // Virtual / hybrid event production the event dates, in his email in that order.
    const g = world({ cloudflare: 'down' });
    const gt = await submit(g, { host: 'westpeekproductions.com', body: { lead_type: 'productions_start_a_project', site: 'westpeekproductions.com', source_page: '/get-in-touch', first_name: 'Dana', last_name: 'Reyes', job_title: 'Director of Programs', organization: 'Harbor Fund', email: 'dana@harborfund.org', initiative: 'A two-day member summit.', service: 'Virtual / hybrid event production', event_start: '2027-04-08', event_end: '2027-04-09', heard_about: 'Search', website: '' } });
    const gm = g.sent.resend.find((x) => /New inquiry/.test(x.subject)) || {};
    check('get in touch: first and last name make one name in the subject', gt.status === 200 && gm.subject === 'New inquiry: Harbor Fund - Dana Reyes', gm.subject);
    const gOrder = ['Name: Dana Reyes', 'Email: dana@harborfund.org', 'Organization: Harbor Fund', 'Title: Director of Programs', 'Service: Virtual / hybrid event production', 'Event dates: Thu, Apr 8, 2027 to Fri, Apr 9, 2027', 'Needs: A two-day member summit.', 'Heard about us: Search', 'Submitted: '];
    const gAt = gOrder.map((l) => (gm.text || '').indexOf(l));
    check('get in touch: title, service and event dates in his order', gAt.every((i, n) => i >= 0 && (n === 0 || i > gAt[n - 1])), JSON.stringify(gAt) + (gm.text || ''));
    check('get in touch: no raw field names in his email', !/first_name|last_name|job_title|event_start|event_end/.test(`${gm.text}${gm.html}`));
  }
  // ======================================================================================
  // Give and Take, the 6-digit email code, and forms made in Network OS (Scooter, 28 Nov 2026).
  // Network OS is the store and the review queue: functions/_lib/network-os.mjs, faked in world().
  // ======================================================================================
  const testKeys = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };
  const store = (extra = {}) => ({ GIVE_TAKE_DB: fakeD1(), GIVE_TAKE_SIGNING_KEY: 'k'.repeat(43), ...extra });
  const allMail = (x) => [...x.sent.cloudflare, ...x.sent.resend];
  // A fresh code for this address, the way /api/email-code makes one (earlier codes for it retired).
  const codeFor = async (env, email) => {
    await env.GIVE_TAKE_DB.prepare('DELETE FROM gt_email_code WHERE email = ?').bind(email).run().catch(() => {});
    return (await issueCode(env, email, '198.51.100.9')).code;
  };
  const codeReq = async (w, email, { host = 'joinwestpeek.com', origin, env, purpose = 'give_take', ip = '198.51.100.7', token = 'pass' } = {}) => {
    const real = globalThis.fetch;
    globalThis.fetch = w.fetchStub;
    w.setHost(host);
    try {
      const body = { email, purpose, ...(token === null ? {} : { 'cf-turnstile-response': token }) };
      const r = await gtCode.onRequestPost({ request: new Request(`https://${host}/api/email-code`, { method: 'POST', headers: { origin: origin || `https://${host}`, 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify(body) }), env: env || w.pagesEnv });
      return { status: r.status, body: await r.json() };
    } finally { globalThis.fetch = real; }
  };

  // ---- the email code
  {
    resetCodeSchemaMemo();
    const C = store({ GIVE_TAKE_TEST_OPEN: true });
    const cw = world({ pages: C });
    const r1 = await codeReq(cw, 'coder@example.test');
    const c1 = (/Your code is (\d{6})/.exec(String(cw.sent.resend.at(-1)?.text || '')) || [])[1];
    check('email code: a 6-digit code is emailed to the address typed, and only there', r1.status === 200 && /^\d{6}$/.test(c1 || '') && cw.sent.resend.every((m) => m.to[0] === 'coder@example.test') && !r1.body.test_code, JSON.stringify(r1.body));
    const kept = await C.GIVE_TAKE_DB.prepare('SELECT code_hash FROM gt_email_code').first();
    check('email code: only a hash is stored', kept && !String(kept.code_hash).includes(c1));
    // The bot check (review, 28 Nov 2026): a script must not make us email codes to strangers or use
    // up the daily cap. Every refusal here is before anything is counted, stored or sent.
    {
      const B = store({ GIVE_TAKE_TEST_OPEN: true });
      const bw = world({ pages: B });
      const noTok = await codeReq(bw, 'bot1@example.test', { purpose: 'form', token: null });
      const forged = await codeReq(bw, 'bot2@example.test', { purpose: 'form', token: 'forged' });
      const spent = await codeReq(bw, 'bot3@example.test', { purpose: 'form', token: 'spent' });
      const other = await codeReq(bw, 'bot4@example.test', { purpose: 'form', token: 'other-site' });
      const rows = await B.GIVE_TAKE_DB.prepare('SELECT COUNT(*) AS n FROM gt_email_code').first().catch(() => ({ n: 0 }));
      check('email code: no token, a forged, spent or other-site token is refused 400, nothing stored or emailed', [noTok, forged, spent, other].every((x) => x.status === 400 && x.body.error === 'bot_check_failed') && Number(rows?.n || 0) === 0 && allMail(bw).length === 0, JSON.stringify([noTok.body, forged.body, spent.body, other.body, rows]));
      const sd = world({ siteverify: 'down', pages: B });
      const sdr = await codeReq(sd, 'bot5@example.test', { purpose: 'form' });
      check('email code: siteverify unreachable is refused 503, never a code sent unchecked', sdr.status === 503 && sdr.body.error === 'bot_check_unavailable' && allMail(sd).length === 0, JSON.stringify(sdr.body));
      const nk = world({ pages: { ...B, TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: '' } });
      const nkr = await codeReq(nk, 'bot6@example.test', { purpose: 'form' });
      check('email code: no bot-check keys is refused 503, nothing sent', nkr.status === 503 && nkr.body.error === 'bot_check_not_configured' && allMail(nk).length === 0, JSON.stringify(nkr.body));
      const real = await codeReq(world({ pages: { ...B, TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA', TURNSTILE_SITE_KEY: '1x00000000000000000000AA' } }), 'bot7@example.test', { purpose: 'form', token: 'test-key' });
      check("email code: Cloudflare's always-pass test key is no pass on the live site", real.status === 503 && real.body.error === 'bot_check_not_configured', JSON.stringify(real.body));
    }
    check('email code: a cross-site request is refused', (await codeReq(cw, 'coder@example.test', { origin: 'https://evil.example' })).status === 403);
    const bad = await codeReq(cw, 'a@example.test, b@example.test');
    check('email code: a list or a bad address is refused', bad.status === 400 && bad.body.error === 'invalid_email');
    check('email code: an unknown purpose is refused', (await codeReq(cw, 'coder@example.test', { purpose: 'x' })).status === 400);
    await codeReq(cw, 'flood@example.test'); await codeReq(cw, 'flood@example.test'); await codeReq(cw, 'flood@example.test');
    const fourth = await codeReq(cw, 'flood@example.test');
    check('email code: at most 3 codes an hour per address (nobody floods an inbox through us)', fourth.status === 429 && fourth.body.error === 'code_rate_limited', JSON.stringify(fourth.body));
    const onPreview = await codeReq(cw, 'preview@example.test', { host: 'work-x.west-peek-community.pages.dev', env: { ...cw.pagesEnv, ...testKeys, GIVE_TAKE_PREVIEW_LINKS: 'on' } });
    const onAlias = await codeReq(cw, 'alias@example.test', { host: 'west-peek-community.pages.dev', env: { ...cw.pagesEnv, ...testKeys, GIVE_TAKE_PREVIEW_LINKS: 'on' } });
    const noFlag = await codeReq(cw, 'noflag@example.test', { host: 'work-x.west-peek-community.pages.dev', env: { ...cw.pagesEnv, ...testKeys } });
    check('email code: only a flagged branch preview returns the code to the browser (first-run), never the live site', /^\d{6}$/.test(onPreview.body.test_code || '') && onAlias.status === 200 && !onAlias.body.test_code && noFlag.status === 200 && !noFlag.body.test_code, JSON.stringify([onPreview.body, onAlias.body, noFlag.body]));
    {
      const real = await codeReq(cw, 'dana.reyes@gmail.com', { host: 'work-x.west-peek-community.pages.dev', env: { ...cw.pagesEnv, ...testKeys, GIVE_TAKE_PREVIEW_LINKS: 'on' } });
      check('email code: a real-looking address on a flagged preview is never handed its code', real.status === 200 && !('test_code' in real.body), JSON.stringify(real.body));
    }
    const mailDown = world({ resend: 'down', pages: C });
    const md = await codeReq(mailDown, 'nomail@example.test');
    check('email code: a code that could not be emailed is refused and not kept', md.status === 503 && !(await C.GIVE_TAKE_DB.prepare("SELECT id FROM gt_email_code WHERE email = 'nomail@example.test'").first()));
    const nostore = await codeReq(world(), 'x@example.test', { purpose: 'form' });
    check('email code: no code store means refused 503, never a code that cannot be checked', nostore.status === 503 && nostore.body.error === 'code_unavailable');
    const shutEnv = store();
    const shut = await codeReq(world({ pages: shutEnv }), 'x@example.test');
    const formCode = await codeReq(world({ pages: shutEnv }), 'x@example.test', { purpose: 'form' });
    const t = await shutEnv.GIVE_TAKE_DB.prepare("SELECT COUNT(*) AS n FROM gt_email_code WHERE email = 'x@example.test'").first();
    check('email code: while Give and Take is closed no Give and Take code is sent; a form newsletter code still is', shut.status === 410 && formCode.status === 200 && Number(t.n) === 1, JSON.stringify([shut.body, formCode.body, t]));
    resetCodePurgeMemo();
    const purged = await purgeCodes(C.GIVE_TAKE_DB, Date.now() + 25 * 3600 * 1000);
    check('email code: codes are deleted after a day', purged > 0 && !(await C.GIVE_TAKE_DB.prepare('SELECT id FROM gt_email_code').first()));
  }

  // ---- Give and Take, open (GIVE_TAKE_TEST_OPEN, the test-only boolean; the shipped switch is proven closed below)
  {
    resetCodeSchemaMemo();
    const GT = store({ GIVE_TAKE_TEST_OPEN: true });
    const w = world({ pages: GT });
    const gtMails = () => allMail(w).filter((m) => /^(TEST: )?Give and Take/.test(m.subject));
    const ask = { lead_type: 'give_and_take_ask', site: 'community', name: 'Asker Person', email: 'asker@example.test', ask: 'Looking for a warm intro to a food-safety consultant.', help_kind: 'Introduction' };
    const none = await submit(w, { body: ask });
    const wrong = await submit(w, { body: { ...ask, email_code: '000000' } });
    check('give and take: an ask with no code or a wrong code is refused, nothing kept in Network OS or emailed', none.status === 400 && none.body.error === 'code_missing' && ['code_not_sent', 'code_wrong'].includes(wrong.body.error) && w.nos.gt.length === 0 && gtMails().length === 0, JSON.stringify([none.body, wrong.body]));
    const code = await codeFor(GT, 'asker@example.test');
    const a = await submit(w, { body: { ...ask, email_code: code } });
    const kept = w.nos.gt[0] || {};
    check('give and take: the ask is kept in Network OS as waiting, with the confirmed time', a.status === 200 && a.body.give_take === 'saved' && a.body.kept === 'network_os' && kept.kind === 'ask' && kept.words === ask.ask && kept.help_kind === 'Introduction' && /^\d{4}-/.test(kept.email_confirmed_at) && kept.newsletter === 'no', JSON.stringify([a.body, kept]));
    const call = w.nos.calls.find((c) => c.path === '/api/intake/give-take');
    check('give and take: the door is called with the shared secret and one submission id', call?.secret === 'intake-secret' && call?.submission === kept.submission_id && /^sub_/.test(kept.submission_id || ''));
    check('give and take: an ask never reaches the contacts tab', w.sheet.length === 0 && a.body.sheet === 'not_applicable');
    const mailText = String(gtMails()[0]?.text || '');
    check('give and take: Scooter is told it waits in Network OS, with no action links', /Review it in Network OS/.test(mailText) && !/\/api\/give-take\/review|\?t=/.test(mailText) && /The newsletter box was not ticked\./.test(mailText) && !/added to the network list/.test(mailText), mailText.slice(0, 400));
    check('give and take: the browser gets no review links and no name back', !a.body.review && !JSON.stringify(a.body).includes('Asker'));
    const again = await submit(w, { body: { ...ask, ask: 'Second try with the same code.', email_code: code } });
    check('give and take: a code works once', again.status === 400 && again.body.error === 'code_not_sent' && w.nos.gt.length === 1, JSON.stringify(again.body));
    const nc = await codeFor(GT, 'news@example.test');
    const nr = await submit(w, { body: { ...ask, email: 'news@example.test', newsletter: 'yes', email_code: nc } });
    check('give and take newsletter: ticked, the consent travels with the record to review; nothing is written to contacts directly', nr.status === 200 && w.nos.gt.at(-1).newsletter === 'yes' && w.sheet.length === 0, JSON.stringify(nr.body));
    check("give and take newsletter: Scooter's email says the box was ticked", /\(email confirmed by code\)\. They join the network list only when you add them in Network OS\./.test(String(gtMails().at(-1)?.text || '')));

    // Network OS down / not configured: refused, nothing emailed, and the code is NOT spent (the visitor retries).
    const dc = await codeFor(GT, 'down@example.test');
    w.nos.down = true;
    const down = await submit(w, { body: { ...ask, email: 'down@example.test', email_code: dc } });
    w.nos.down = false;
    const retry = await submit(w, { body: { ...ask, email: 'down@example.test', email_code: dc } });
    check('give and take: Network OS down means refused 503, nothing emailed, and the same code works on retry', down.status === 503 && down.body.error === 'give_take_unavailable' && retry.status === 200, JSON.stringify([down.body, retry.body]));
    // A TEST ask on a preview copy gets no door at all, so it can never reach the live records.
    const tw = world({ pages: GT });
    const twInner = tw.fetchStub;
    const twUrls = [];
    tw.fetchStub = (url, init) => { twUrls.push(String(url)); return twInner(url, init); };
    const tcode = await codeFor(GT, 'tester@example.test');
    const t = await submit(tw, { host: 'work-x.west-peek-community.pages.dev', body: { ...ask, name: 'TEST Asker', email: 'tester@example.test', email_code: tcode } });
    check('preview: a TEST give and take ask with a good code is never posted to the live records', t.body.error === 'give_take_unavailable' && !twUrls.some((url) => url.includes('network.joinwestpeek.com')), `${t.status} ${JSON.stringify(t.body)} ${twUrls.join(' ')}`);
    const unc = world({ pages: { ...GT, WP_NETWORK_OS_INTAKE_URL: '' } });
    const ucode = await codeFor(GT, 'unc@example.test');
    const u = await submit(unc, { body: { ...ask, email: 'unc@example.test', email_code: ucode } });
    check('give and take: no Network OS configured means refused 503, nothing emailed', u.status === 503 && allMail(unc).length === 0);

    // Offers.
    w.nos.gt[0].status = 'approved';
    const approvedId = w.nos.gt[0].id;
    const offer = { lead_type: 'give_and_take_offer', site: 'community', ask_id: approvedId, name: 'Giver Person', email: 'giver@example.test', offer: 'I know two consultants and can introduce you.', help_kind: 'Introduction', share_consent: 'yes' };
    const noConsent = await submit(w, { body: { ...offer, share_consent: '' } });
    check("give and take: an offer without the giver's consent is refused", noConsent.status === 400 && noConsent.body.error === 'missing_consent');
    const badKind = await submit(w, { body: { ...offer, help_kind: 'Money' } });
    check('give and take: an unknown kind of help is refused, not guessed', badKind.status === 400 && badKind.body.error === 'invalid_help_kind');
    const waiting = await submit(w, { body: { ...offer, ask_id: w.nos.gt[1].id, email_code: await codeFor(GT, 'giver@example.test') } });
    check('give and take: an ask that is not approved takes no offer (Network OS says so)', waiting.status === 404 && waiting.body.error === 'ask_not_found', JSON.stringify(waiting.body));
    const own = await submit(w, { body: { ...offer, email: 'asker@example.test', email_code: await codeFor(GT, 'asker@example.test') } });
    check('give and take: nobody offers on their own ask', own.status === 409 && own.body.error === 'own_ask', JSON.stringify(own.body));
    const o = await submit(w, { body: { ...offer, email_code: await codeFor(GT, 'giver@example.test') } });
    const orow = w.nos.gt.at(-1);
    check('give and take: an offer is kept in Network OS with the consent time, never on the contacts tab', o.status === 200 && orow.kind === 'offer' && orow.ask_id === approvedId && /^\d{4}-/.test(orow.share_consent_at) && w.sheet.length === 0, JSON.stringify(orow));
    check('give and take: the offer email says intros are by hand', /by hand/.test(String(gtMails().at(-1)?.text || '')));
    const twice = await submit(w, { body: { ...offer, offer: 'Again', email_code: await codeFor(GT, 'giver@example.test') } });
    check('give and take: one offer per giver per ask', twice.status === 409 && twice.body.error === 'already_offered');

    // Email down on both channels: the ask is already kept in Network OS, so the visitor is not told to resend, and the alarm fires.
    const both = world({ cloudflare: 'down', resend: 'down', pages: GT });
    const bc = await codeFor(GT, 'both@example.test');
    const br = await submit(both, { body: { ...ask, email: 'both@example.test', email_code: bc } });
    check('give and take: both mail channels down, the ask is still kept in Network OS and the visitor is not asked to send twice', br.status === 200 && br.body.kept === 'network_os' && both.nos.gt.length === 1, JSON.stringify(br.body));

    // The board: four fields only, whatever Network OS sends.
    const bw = world({ pages: GT });
    bw.nos.board = [
      { id: 'gt000001', ask: 'Need a pitch deck review.', help: 'Feedback', approved: '2026-11-28', name: 'Leak Name', email: 'leak@example.test', row_number: 7 },
      { id: 'bad id!', ask: 'Bad id row' },
      { id: 'gt000002', ask: '' }
    ];
    const boardRead = async (wd) => { const real = globalThis.fetch; globalThis.fetch = wd.fetchStub; try { const r = await gtBoard.onRequestGet({ request: new Request('https://joinwestpeek.com/api/give-take/board'), env: wd.pagesEnv }); return { status: r.status, text: await r.text() }; } finally { globalThis.fetch = real; } };
    const br1 = await boardRead(bw);
    const asks = JSON.parse(br1.text).asks;
    check('give and take board: only id, ask, help and approved day reach the page; never a name or email', br1.status === 200 && asks.length === 1 && Object.keys(asks[0]).sort().join() === 'approved,ask,help,id' && !/Leak|leak@|row_number/.test(br1.text), br1.text);
    bw.nos.down = true;
    const br2 = await boardRead(bw);
    check('give and take board: Network OS down answers 503 with no asks (the page says so)', br2.status === 503 && JSON.parse(br2.text).asks.length === 0);
    const v = await submit(world({ pages: GT }), { host: 'westpeek.ventures', body: { ...ask, email_code: '123456' } });
    check('give and take: only joinwestpeek.com takes an ask', v.status === 404);
    const missing = await submit(w, { body: { ...ask, ask: '' } });
    check('give and take: an empty ask is refused', missing.status === 400 && missing.body.error === 'missing_ask');
    // Five wrong tries lock the code; an old code is refused.
    const lc = await codeFor(GT, 'lock@example.test');
    let lastErr = '';
    for (let i = 0; i < 5; i += 1) lastErr = (await submit(w, { body: { ...ask, email: 'lock@example.test', email_code: lc === '111111' ? '222222' : '111111' } })).body.error;
    const afterLock = await submit(w, { body: { ...ask, email: 'lock@example.test', email_code: lc } });
    check('give and take code: five wrong tries lock the code, even the right one after', lastErr === 'code_locked' && afterLock.body.error === 'code_locked', `${lastErr} ${afterLock.body.error}`);
    const ec = await codeFor(GT, 'late@example.test');
    await GT.GIVE_TAKE_DB.prepare("UPDATE gt_email_code SET expires_at = ? WHERE email = 'late@example.test'").bind(Date.now() - 1000).run();
    check('give and take code: a code older than 15 minutes is refused', (await submit(w, { body: { ...ask, email: 'late@example.test', email_code: ec } })).body.error === 'code_expired');
  }

  // ---- migrations mirror (the code store's schema, additive only)
  {
    const fileSql = readdirSync('migrations/give-take').sort().map((f) => readFileSync(`migrations/give-take/${f}`, 'utf8').split('\n').filter((l) => !l.startsWith('--')).join('\n')).join('\n');
    const norm = (x) => x.replace(/\s+/g, ' ').replace(/;\s*/g, ';').trim();
    check('email code store: migrations/ and MIGRATIONS match', norm(fileSql) === norm(GT_MIGRATIONS.flatMap((m) => m.sql).map((q) => `${q};`).join('\n')), norm(fileSql).slice(0, 120));
  }

  // ---- Give and Take CLOSED (the shipped switch; Scooter, 28 Nov 2026: "Give and Take stays on
  // "Opening soon" until ... Then I'll tell you to open it."). Refused 410 before anything is
  // checked, counted, sent or kept; a Pages variable (always a string) cannot open it.
  {
    check('give and take: the shipped switch is closed', GT_OPEN === false);
    const ask = { lead_type: 'give_and_take_ask', site: 'community', name: 'Asker Person', email: 'asker@example.test', ask: 'Closed check.' };
    for (const [label, flag] of [['the shipped switch', undefined], ['a Pages variable "true"', 'true'], ['a Pages variable "on"', 'on']]) {
      const shut = world({ pages: store(flag === undefined ? {} : { GIVE_TAKE_TEST_OPEN: flag }) });
      const ca = await submit(shut, { body: ask });
      const co = await submit(shut, { body: { lead_type: 'give_and_take_offer', site: 'community', ask_id: 'gt000001', name: 'Giver Person', email: 'giver@example.test', offer: 'I can help.', share_consent: 'yes' } });
      check(`give and take closed (${label}): an ask and an offer are refused, nothing emailed, listed or sent to Network OS`,
        ca.status === 410 && ca.body.error === 'give_take_closed' && co.status === 410 && allMail(shut).length === 0 && shut.sheet.length === 0 && shut.nos.calls.length === 0,
        JSON.stringify({ ca: ca.body, co: co.body, calls: shut.nos.calls.length }));
    }
    const shut = world();
    const j = await submit(shut, { body: { lead_type: 'community_join', site: 'community', name: 'Join Person', email: 'join@example.test' } });
    check('give and take closed: other community forms still deliver to contacts as before', j.status === 200 && j.body.ok === true && shut.sheet.length === 1, JSON.stringify(j.body));
  }

  // ---- forms made in Network OS
  {
    const FORM = {
      slug: 'founder-check-in', status: 'open', kind: 'standard', updated_at: '2026-11-28T12:00:00Z', title: 'Founder check-in', intro: 'Two minutes.',
      questions: [
        { id: 'company', type: 'short', label: 'Company', required: true },
        { id: 'stage', type: 'choice', label: 'Stage', required: true, options: ['Idea', 'Revenue'] },
        { id: 'needs', type: 'checkboxes', label: 'What would help?', required: false, options: ['Intros', 'Feedback', 'Events'] },
        { id: 'work_email', type: 'email', label: 'Work email', required: false },
        { id: 'note', type: 'long', label: 'Anything else?', required: false }
      ]
    };
    // The record is read strictly: anything this site cannot draw is refused whole.
    const bads = [
      ['an unknown question type', { ...FORM, questions: [{ id: 'x', type: 'file', label: 'X' }] }],
      ['a reserved id', { ...FORM, questions: [{ id: 'email', type: 'short', label: 'X' }] }],
      ['two questions with one id', { ...FORM, questions: [{ id: 'a', type: 'short', label: 'A' }, { id: 'a', type: 'short', label: 'B' }] }],
      ['a choice with no options', { ...FORM, questions: [{ id: 'a', type: 'choice', label: 'A', options: [] }] }],
      ['no questions', { ...FORM, questions: [] }],
      ['a bad slug', { ...FORM, slug: '../admin' }],
      ['an unknown status', { ...FORM, status: 'draft' }]
    ];
    for (const [label, f] of bads) check(`forms: a record with ${label} is refused, not guessed`, Boolean(normalizeForm(f).error), JSON.stringify(normalizeForm(f)));
    const nf = normalizeForm(FORM).form;
    const html = renderForm(nf);
    const box = html.match(/<input[^>]*name="newsletter"[^>]*>/g) || [];
    check('forms: every form carries ONE newsletter box, unticked, optional, in his words', box.length === 1 && !/\bchecked\b|\brequired\b/.test(box[0]) && html.includes(NEWSLETTER_LABEL) && html.split(NEWSLETTER_LABEL).length === 2, box.join(' '));
    check('forms: the drawn form posts to /api/lead with the bot check, its slug and the OS-inbox fallback', /data-westpeek-form data-bot-check="turnstile" action="\/api\/lead"/.test(html) && /name="lead_type" value="site_form"/.test(html) && /name="form_slug" value="founder-check-in"/.test(html) && /data-fallback-email="os@joinwestpeek.com"/.test(html));
    check('forms: each question type is drawn (text, choice radios, checkboxes, email, long)', /name="q_company"[^>]*required/.test(html) && (html.match(/type="radio" [^>]*name="q_stage"/g) || []).length === 2 && (html.match(/type="checkbox" [^>]*name="q_needs"/g) || []).length === 3 && /name="q_work_email" type="email"/.test(html) && /<textarea[^>]*name="q_note"/.test(html));
    const evil = renderForm(normalizeForm({ ...FORM, title: '<script>alert(1)</script>', questions: [{ id: 'a', type: 'choice', label: '<img src=x onerror=1>', options: ['"><b>x'] }] }).form);
    check('forms: titles, labels and options are escaped', !/<script>|<img src=x|"><b>/.test(evil));
    const closedHtml = renderForm({ ...nf, status: 'closed' });
    check('forms: a closed form draws no fields and says it is closed', !/<form|name="email"/.test(closedHtml) && /This form is closed/.test(closedHtml));
    const sample = renderForm(sampleForm(), { sample: true });
    check('forms: the preview sample is labelled and its button cannot send', /Preview only: a sample form/.test(sample) && /<button type="submit"[^>]*disabled/.test(sample));
    const ra = readAnswers(nf, { q_company: 'Acme', q_stage: 'Idea', q_needs: ['Intros', 'Events'], q_extra: 'forged', q_note: '' });
    check('forms: answers come back in the form order, checkboxes as a list, unknown fields dropped', !ra.error && ra.answers.map((x) => x.id).join() === 'company,stage,needs,work_email,note' && ra.answers[2].value.join() === 'Intros,Events' && !JSON.stringify(ra).includes('forged'), JSON.stringify(ra));

    const fw = world();
    fw.nos.forms[FORM.slug] = FORM;
    const body = { lead_type: 'site_form', site: 'community', form_slug: FORM.slug, form_updated_at: FORM.updated_at, name: 'Form Person', email: 'former@example.test', q_company: 'Acme', q_stage: 'Revenue', q_needs: ['Intros', 'Feedback'], q_note: 'Hello' };
    const ok = await submit(fw, { body });
    const resp = fw.nos.responses[0] || {};
    check('forms: an answer set is kept in Network OS (form_responses + review queue) with every question, in order', ok.status === 200 && ok.body.form === 'saved' && ok.body.kept === 'network_os' && resp.form_slug === FORM.slug && resp.answers?.length === 5 && resp.answers[0].label === 'Company' && resp.answers[2].value.join() === 'Intros,Feedback' && resp.newsletter === 'no' && resp.email === 'former@example.test', JSON.stringify([ok.body, resp]));
    check('forms: answers never write the contacts tab directly (review first)', fw.sheet.length === 0 && ok.body.sheet === 'not_applicable');
    const fm = allMail(fw).find((m) => /Form answers: Founder check-in/.test(m.subject));
    check("forms: Scooter's email lists each question and answer, and says they are in the review queue", Boolean(fm) && /Company\n  Acme/.test(fm.text) && /What would help\?\n  Intros, Feedback/.test(fm.text) && /review queue/.test(fm.text) && /Email: former@example\.test/.test(fm.text), fm ? fm.text.slice(0, 300) : 'no mail');
    const forged = await submit(fw, { body: { ...body, q_stage: 'Unicorn' } });
    const miss = await submit(fw, { body: { ...body, q_company: '' } });
    check('forms: a choice not on the list, or a missing required answer, is refused and nothing kept', forged.status === 400 && forged.body.error === 'invalid_answer' && forged.body.question === 'stage' && miss.status === 400 && miss.body.error === 'missing_answer' && fw.nos.responses.length === 1, JSON.stringify([forged.body, miss.body]));
    const nf404 = await submit(fw, { body: { ...body, form_slug: 'no-such-form' } });
    check('forms: an unpublished form is refused 404', nf404.status === 404 && nf404.body.error === 'form_not_found');
    const smp = await submit(fw, { body: { ...body, form_slug: 'preview-sample' } });
    check('forms: the preview sample never sends', smp.status === 400 && smp.body.error === 'sample_form' && fw.nos.responses.length === 1);
    fw.nos.forms[FORM.slug] = { ...FORM, status: 'closed' };
    const mailsBefore = allMail(fw).length;
    const postsBefore = fw.nos.calls.filter((c) => c.path === '/api/intake/form-response').length;
    const cl = await submit(fw, { body });
    check('forms: a closed form takes nothing in (410), and its earlier answers stay', cl.status === 410 && cl.body.error === 'form_closed' && fw.nos.responses.length === 1 && allMail(fw).length === mailsBefore);
    check('forms: this site refuses a closed form itself, before posting anything to Network OS', fw.nos.calls.filter((c) => c.path === '/api/intake/form-response').length === postsBefore);
    fw.nos.forms[FORM.slug] = FORM;
    fw.nos.down = true;
    const dn = await submit(fw, { body });
    fw.nos.down = false;
    check('forms: Network OS down means refused 503 in plain words, nothing emailed', dn.status === 503 && dn.body.error === 'forms_unavailable' && allMail(fw).length === mailsBefore);
    const vent = await submit(fw, { host: 'westpeek.ventures', body });
    check('forms: only joinwestpeek.com serves Network OS forms', vent.status === 404);
    // The newsletter box: unticked needs no code; ticked needs the code, and the consent travels with the answers.
    const CS = store();
    const nw = world({ pages: CS });
    nw.nos.forms[FORM.slug] = FORM;
    const tickedNoCode = await submit(nw, { body: { ...body, newsletter: 'yes' } });
    check('forms newsletter: ticked without the email code is refused, nothing kept', tickedNoCode.status === 400 && tickedNoCode.body.error === 'code_missing' && nw.nos.responses.length === 0);
    const fc = await codeFor(CS, 'former@example.test');
    const ticked = await submit(nw, { body: { ...body, newsletter: 'yes', email_code: fc } });
    check('forms newsletter: ticked with the code, the consent and the confirmed time travel with the answers', ticked.status === 200 && nw.nos.responses[0]?.newsletter === 'yes' && /^\d{4}-/.test(nw.nos.responses[0]?.email_confirmed_at || ''), JSON.stringify(ticked.body));
    const again = await submit(nw, { body: { ...body, newsletter: 'yes', email_code: fc } });
    check('forms newsletter: a code works once (the same code again is refused, nothing kept)', again.status === 400 && again.body.error === 'code_not_sent' && nw.nos.responses.length === 1, JSON.stringify(again.body));
    // Two submissions racing with one code: only one is kept (the code is claimed before the write).
    const rc = await codeFor(CS, 'race@example.test');
    const [r1, r2] = await Promise.all([1, 2].map(() => submit(nw, { body: { ...body, email: 'race@example.test', newsletter: 'yes', email_code: rc } })));
    check('forms newsletter: two submissions racing with one code keep only one', [r1.status, r2.status].sort().join() === '200,400' && nw.nos.responses.filter((x) => x.email === 'race@example.test').length === 1, JSON.stringify([r1.status, r1.body.error, r2.status, r2.body.error]));
    // Network OS down: the claimed code is released, so the person's retry with the same code works.
    const oc = await codeFor(CS, 'outage@example.test');
    nw.nos.down = true;
    const od = await submit(nw, { body: { ...body, email: 'outage@example.test', newsletter: 'yes', email_code: oc } });
    nw.nos.down = false;
    const or2 = await submit(nw, { body: { ...body, email: 'outage@example.test', newsletter: 'yes', email_code: oc } });
    check('forms newsletter: a Network OS outage never burns the code (refused 503, then the same code works)', od.status === 503 && or2.status === 200 && nw.nos.responses.filter((x) => x.email === 'outage@example.test').length === 1, JSON.stringify([od.status, or2.status, or2.body.error]));
    const noStore = world();
    noStore.nos.forms[FORM.slug] = FORM;
    const unticked = await submit(noStore, { body: { ...body } });
    check('forms newsletter: unticked, no code is asked for and no code store is needed', unticked.status === 200 && noStore.nos.responses.length === 1, JSON.stringify(unticked.body));
    // Multipart, the way the browser sends it: two ticked boxes arrive as two values of one name.
    {
      const real = globalThis.fetch;
      globalThis.fetch = fw.fetchStub;
      fw.setHost('joinwestpeek.com');
      try {
        const fd = new FormData();
        for (const [k, val] of Object.entries({ ...body, q_needs: undefined, 'cf-turnstile-response': 'pass' })) if (val !== undefined) fd.append(k, val);
        fd.append('q_needs', 'Intros'); fd.append('q_needs', 'Events');
        const res = await lead.onRequestPost({ request: new Request('https://joinwestpeek.com/api/lead', { method: 'POST', headers: { origin: 'https://joinwestpeek.com', 'cf-connecting-ip': '203.0.113.201' }, body: fd }), env: fw.pagesEnv, waitUntil: () => {} });
        check('forms: two ticked boxes sent as a browser form both arrive', res.status === 200 && fw.nos.responses.at(-1).answers[2].value.join() === 'Intros,Events', JSON.stringify(fw.nos.responses.at(-1)?.answers?.[2]));
      } finally { globalThis.fetch = real; }
    }

    // The page: /f/<slug> and /update, drawn into the built shell.
    const shell = readFileSync('dist/community/form-page.html', 'utf8');
    const assets = { fetch: async (u) => { const p = new URL(typeof u === 'string' ? u : u.url).pathname.replace(/\.html$/, ''); if (p === '/form-page') return new Response(shell, { headers: { 'content-type': 'text/html' } }); if (p === '/update') return new Response('<html>BUILT UPDATE PAGE</html>', { headers: { 'content-type': 'text/html' } }); return new Response('nf', { status: 404 }); } };
    const page = async (wd, path, host = 'joinwestpeek.com', route = formRoute) => {
      const real = globalThis.fetch; globalThis.fetch = wd.fetchStub;
      try { const r = await route.onRequestGet({ request: new Request(`https://${host}${path}`), env: { ...wd.pagesEnv, ASSETS: assets }, params: { slug: path.split('/').pop() } }); return { status: r.status, text: await r.text(), robots: r.headers.get('x-robots-tag') }; } finally { globalThis.fetch = real; }
    };
    const pg = await page(fw, '/f/founder-check-in');
    check('forms page: a published form is drawn in the community page (nav, footer privacy link, GA4), noindex', pg.status === 200 && /<title>Founder check-in \| West Peek<\/title>/.test(pg.text) && /name="q_company"/.test(pg.text) && /href="\/privacy"/.test(pg.text) && /googletagmanager\.com\/gtag\/js\?id=G-X0CDKY3DXT/.test(pg.text) && pg.robots === 'noindex' && !/Loading the form/.test(pg.text), pg.text.slice(0, 200));
    fw.nos.forms[FORM.slug] = { ...FORM, status: 'closed' };
    const pc = await page(fw, '/f/founder-check-in');
    check('forms page: a closed form says so and draws no fields', pc.status === 200 && /This form is closed/.test(pc.text) && !/name="q_company"/.test(pc.text));
    fw.nos.forms[FORM.slug] = FORM;
    const p404 = await page(fw, '/f/nothing-here');
    check('forms page: an unknown form is a 404 in plain words', p404.status === 404 && /We can't find that form/.test(p404.text));
    fw.nos.down = true;
    const pdn = await page(fw, '/f/founder-check-in');
    fw.nos.down = false;
    check('forms page: Network OS down is a 503 that says what to do', pdn.status === 503 && /can't load right now/.test(pdn.text) && /os@joinwestpeek\.com/.test(pdn.text));
    const psPrev = await page(fw, '/f/preview-sample', 'work-x.west-peek-community.pages.dev');
    const psProd = await page(fw, '/f/preview-sample');
    check('forms page: the labelled sample shows on a preview only, never on joinwestpeek.com', psPrev.status === 200 && /Preview only: a sample form/.test(psPrev.text) && psProd.status === 404);
    const upNone = await page(fw, '/update', 'joinwestpeek.com', updateRoute);
    fw.nos.update = { ...FORM, slug: 'update-q1-2027', kind: 'update', title: 'The Update, Q1 2027' };
    const upOpen = await page(fw, '/update', 'joinwestpeek.com', updateRoute);
    check('forms page: /update serves the open Update form made in Network OS, else the built page as before', /BUILT UPDATE PAGE/.test(upNone.text) && upOpen.status === 200 && /The Update, Q1 2027/.test(upOpen.text) && /name="form_slug" value="update-q1-2027"/.test(upOpen.text), upOpen.text.slice(0, 200));
    const nosBefore = fw.nos.calls.length;
    const upVent = await page(fw, '/update', 'westpeek.ventures', updateRoute);
    const upProd = await page(fw, '/update', 'westpeekproductions.com', updateRoute);
    check('forms page: /update on the ventures and productions hosts is their own static answer, with no Network OS call', /BUILT UPDATE PAGE/.test(upVent.text) && /BUILT UPDATE PAGE/.test(upProd.text) && !/The Update, Q1 2027/.test(upVent.text + upProd.text) && fw.nos.calls.length === nosBefore, `${upVent.status} ${upVent.text.slice(0, 80)} calls+${fw.nos.calls.length - nosBefore}`);
    void pageFor;
  }

  // The homepage Join button's live count (Scooter, 1 Dec 2026: "Join the other X community members
  // ... Use the real number."): only Network OS's whole number passes; anything else is 503 and the
  // button keeps "Join West Peek".
  {
    const count = async (wd, host = 'joinwestpeek.com') => {
      const real = globalThis.fetch;
      globalThis.fetch = wd.fetchStub;
      try { const r = await memberCount.onRequestGet({ request: new Request(`https://${host}/api/member-count`), env: wd.pagesEnv }); return { status: r.status, body: await r.json(), cache: r.headers.get('cache-control') }; } finally { globalThis.fetch = real; }
    };
    const mw = world();
    const c1 = await count(mw);
    const sent = mw.nos.calls.at(-1);
    check('member count: Network OS\'s number reaches the button, read with the door secret, cached a minute', c1.status === 200 && c1.body.ok === true && c1.body.count === 4712 && sent?.path === '/api/intake/member-count' && sent?.secret === 'intake-secret' && /max-age=60/.test(c1.cache || ''), JSON.stringify(c1));
    mw.nos.members = 4713;
    const c2 = await count(mw);
    check('member count: a new member shows on the next read (it goes up)', c2.body.count === 4713, JSON.stringify(c2.body));
    for (const bad of [0, -3, 2.5, 'lots', null, 99999999]) {
      mw.nos.members = bad;
      const c = await count(mw);
      check(`member count: Network OS answering ${JSON.stringify(bad)} is not shown (503)`, c.status === 503 && c.body.ok === false && c.body.count === undefined && /no-store/.test(c.cache || ''), JSON.stringify(c));
    }
    mw.nos.members = 'missing';
    const cMissing = await count(mw);
    check('member count: a Network OS without the count door is 503, never a number', cMissing.status === 503 && cMissing.body.count === undefined);
    mw.nos.members = 4712;
    mw.nos.down = true;
    const cDown = await count(mw);
    check('member count: Network OS down is 503, never a number', cDown.status === 503 && cDown.body.count === undefined);
    const cOff = await count(world({ pages: { WP_NETWORK_OS_INTAKE_URL: '', WP_NETWORK_OS_INTAKE_SECRET: '' } }));
    check('member count: no Network OS configured is 503', cOff.status === 503);
    const cVent = await count(world(), 'westpeek.ventures');
    check('member count: only joinwestpeek.com answers it', cVent.status === 404);
    // Edge cache: scoped per host and invalidated immediately when a community join writes to the
    // sheet, so the very next load sees the incremented count instead of waiting 60 seconds.
    {
      const entries = new Map();
      const fakeCache = {
        match: async (k) => { const v = entries.get(String(k)); return v ? v.clone() : undefined; },
        put: async (k, r) => { entries.set(String(k), r.clone()); },
        delete: async (k) => entries.delete(String(k))
      };
      const prevCaches = globalThis.caches;
      globalThis.caches = { default: fakeCache };
      try {
        const cw = world();
        // A preview reads the live records, so the live door answers it here too.
        const direct = cw.fetchStub;
        cw.fetchStub = (u, i) => direct(String(u).replace('https://network.joinwestpeek.com/', 'https://intake.example.test/'), i);
        const first = await count(cw, 'joinwestpeek.com');
        const callsAfterFirst = cw.nos.calls.length;
        cw.nos.members = 4713;
        const cached = await count(cw, 'joinwestpeek.com');
        const otherHost = await count(cw, 'work-branch.west-peek-community.pages.dev');
        check('member count: edge cache serves within TTL and keys per host', first.body.count === 4712 && cached.body.count === 4712 && cw.nos.calls.length === callsAfterFirst + 1 && otherHost.body.count === 4713, JSON.stringify({ first: first.body, cached: cached.body, otherHost: otherHost.body }));
        // A refused read: the last good count stands in, for 15 minutes and no longer.
        const realNow = Date.now;
        let ahead = 0;
        Date.now = () => realNow() + ahead;
        try {
          cw.nos.down = true;
          ahead = 2 * 60_000;
          const stands = await count(cw, 'joinwestpeek.com');
          const calls = cw.nos.calls.length;
          const again = await count(cw, 'joinwestpeek.com');
          check('member count: a refused read shows the last good count, and the next visitor does not read again', stands.status === 200 && stands.body.count === 4712 && again.body.count === 4712 && cw.nos.calls.length === calls, JSON.stringify({ stands, again, more: cw.nos.calls.length - calls }));
          ahead = 20 * 60_000;
          const gone = await count(cw, 'joinwestpeek.com');
          check('member count: after 15 minutes the old count is not shown', gone.status === 503 && gone.body.count === undefined, JSON.stringify(gone));
          cw.nos.down = false;
          ahead = 21 * 60_000;
          const back = await count(cw, 'joinwestpeek.com');
          check('member count: the new count shows once Network OS answers again', back.body.count === 4713, JSON.stringify(back));
          // A cold burst makes one read.
          entries.clear();
          const before = cw.nos.calls.length;
          const crowd = await Promise.all(Array.from({ length: 50 }, () => count(cw, 'joinwestpeek.com')));
          check('member count: 50 visitors on a cold copy make one read', cw.nos.calls.length === before + 1 && crowd.every((c) => c.body.count === 4713), JSON.stringify({ reads: cw.nos.calls.length - before }));
        } finally { Date.now = realNow; }
        entries.clear();
        cw.nos.members = 4712;
        await count(cw, 'joinwestpeek.com');
        cw.nos.members = 4713;
        const joined = await submit(cw, { host: 'joinwestpeek.com', body: { lead_type: 'community_join_home', site: 'community', name: 'New Member', email: 'new-member@example.test', role: 'Founder' } });
        const afterJoin = await count(cw, 'joinwestpeek.com');
        check('member count: a successful community join invalidates the edge cache so the next load sees the incremented count', joined.status === 200 && joined.body.sheet === 'ok' && afterJoin.body.count === 4713, JSON.stringify({ joined: joined.body, afterJoin: afterJoin.body }));
        // A test run on a preview reads the preview's own count and leaves no copy behind for visitors.
        const previewHost = 'work-x.west-peek-community.pages.dev';
        entries.clear();
        cw.nos.members = 11;
        const realFetch = globalThis.fetch;
        globalThis.fetch = cw.fetchStub;
        const testRun = await memberCount.onRequestGet({ request: new Request(`https://${previewHost}/api/member-count`, { headers: { [lead.PREVIEW_DATA_HEADER]: 'preview' } }), env: cw.pagesEnv });
        globalThis.fetch = realFetch;
        const testBody = await testRun.json();
        cw.nos.members = 4713;
        const visitor = await count(cw, previewHost);
        check('member count: a test run on a preview is never kept, and the next visitor there gets the real number', testBody.count === 11 && testRun.headers.get('cache-control') === 'no-store' && visitor.body.count === 4713, JSON.stringify({ testBody, visitor: visitor.body }));
      } finally {
        if (prevCaches === undefined) delete globalThis.caches; else globalThis.caches = prevCaches;
      }
    }
    // LAND's live-links run must see the real number on the live homepage, or it fails.
    check('live-links: a real count on joinwestpeek.com passes and is printed', checkMemberCount('joinwestpeek.com', 200, { ok: true, count: 4712 }).errs.length === 0 && /4712/.test(checkMemberCount('joinwestpeek.com', 200, { ok: true, count: 4712 }).note));
    for (const [st, body] of [[503, { ok: false, error: 'count_unavailable' }], [200, { ok: true, count: 0 }], [200, { ok: true, count: '4712' }], [200, { ok: false }], [404, null], [0, null]]) {
      check(`live-links: joinwestpeek.com answering ${st} ${JSON.stringify(body)} fails`, checkMemberCount('joinwestpeek.com', st, body).errs.length === 1);
    }
    check('live-links: www.joinwestpeek.com is held to the same rule', checkMemberCount('www.joinwestpeek.com', 503, { ok: false }).errs.length === 1);
    check('live-links: an unlinked preview (503) is reported, not failed', checkMemberCount('work-x.west-peek-community.pages.dev', 503, { ok: false }).errs.length === 0);
    check('live-links: a preview answering a bad count still fails', checkMemberCount('work-x.west-peek-community.pages.dev', 200, { ok: true, count: -1 }).errs.length === 1);
  }

  // Form answers are kept 24 months after a form closes, then deleted (Scooter, 28 Nov 2026). That
  // clock runs where the answers are kept: Scooter's inbox and Network OS. This site must keep NO
  // copy of a form answer, so it never holds one past the 24 months. Every community form the
  // register sends to the sheet is submitted with a real store and KV bound; the answer must be
  // delivered (email + Network OS) and nothing written to any store on this site may carry it.
  {
    const register = JSON.parse(readFileSync('shared/forms-register.json', 'utf8'));
    const sheet = register.forms.filter((r) => r.repo === 'join-west-peek-main' && r.site === 'community' && r.destination === 'sheet' && r.form);
    // This check drives /api/lead, so it covers the forms /api/lead serves. A form with its own
    // handler is named here with the test that proves the same "no copy kept" promise for it.
    const OWN_HANDLER = { nye_goal_2027: 'scripts/test_nye_goal.mjs', nye_goal_details: 'scripts/test_nye_goal.mjs', nye_goal_help: 'scripts/test_nye_goal.mjs' };
    const forms = sheet.filter((r) => !OWN_HANDLER[r.form]);
    check('form answers: a community sheet form skipped here is not served by /api/lead',
      sheet.filter((r) => OWN_HANDLER[r.form]).every((r) => !String(r.via).startsWith('functions/api/lead.js')),
      JSON.stringify(sheet.map((r) => [r.form, r.via])));
    check('form answers: the register names the community sheet forms this check covers', forms.length >= 3, JSON.stringify(forms.map((f) => f.form)));
    for (const f of forms) {
      const marker = `answer-${f.form}-${nextIp}`;
      const db = fakeD1();
      const kv = memKV();
      const w = world({ kv, pages: { GIVE_TAKE_DB: db, GIVE_TAKE_SIGNING_KEY: 'k'.repeat(43) } });
      const r = await submit(w, { body: { lead_type: f.form, site: 'community', name: `Keep Nothing ${marker}`, first_name: 'Keep', last_name: 'Nothing', company: marker, city: marker, email: `${marker}@example.test`, message: marker, wins: marker, asks: marker } });
      const writes = db.statements.filter((s) => /^\s*(insert|update|replace)/i.test(s));
      const tables = (db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() || []).map((t) => t.name);
      const heldInDb = tables.some((t) => JSON.stringify(db.sqlite.prepare(`SELECT * FROM "${t}"`).all()).includes(marker));
      const heldInKv = [...kv.map.entries()].some(([k, v]) => `${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`.includes(marker));
      const delivered = allLeads(w).some((m) => JSON.stringify(m).includes(marker)) && w.sheet.some((s) => JSON.stringify(s).includes(marker));
      check(`form answers (${f.form}): delivered to Scooter and Network OS, and no copy kept on this site`,
        r.status === 200 && delivered && writes.length === 0 && !heldInDb && !heldInKv,
        JSON.stringify({ status: r.status, body: r.body, delivered, writes, heldInDb, heldInKv }));
    }
  }

  // ---- wpv-form-proof (9 Dec 2026): westpeek.ventures form failure modes -------------------------
  {
    const V = 'westpeek.ventures';
    const founder = (extra = {}) => ({ email: 'founder@example.test', name: 'A Founder', lead_type: 'founder_apply', site: 'ventures', company: 'Acme', description: 'We build things.', ...extra });

    // Autofill filled the hidden trap, Turnstile passed: a person. Delivered and saved, never dropped.
    const a = world();
    const ra = await submit(a, { host: V, body: founder({ _gotcha: 'https://acme.example' }) });
    check('trap filled + check passed: delivered and saved (autofill never drops a person)',
      ra.status === 200 && ra.body.ok === true && allLeads(a).length > 0 && a.sheet.length === 1, JSON.stringify(ra));

    // Trap filled and no Turnstile pass: refused visibly (422 not_sent), never a fake "Received".
    const b = world();
    const rb = await submit(b, { host: V, body: founder({ _gotcha: 'spam' }), token: null });
    check('trap filled + no check: refused 422 not_sent, nothing sent or saved',
      rb.status === 422 && rb.body.ok === false && rb.body.error === 'not_sent' && allLeads(b).length === 0 && b.sheet.length === 0, JSON.stringify(rb));

    // A page loaded before the rename still sends `website`. It is no longer a trap: autofill there loses nobody.
    const c = world();
    const rc = await submit(c, { host: V, body: founder({ website: 'https://acme.example' }), token: null });
    check('old `website` field filled: delivered, not dropped', rc.status === 200 && rc.body.ok === true && allLeads(c).length > 0, JSON.stringify(rc));

    // The sheet door fails: the visitor still succeeds (the email arrived) and the alarm names sheet_failed.
    const d = world({ sheetDoor: 'down' });
    const rd = await submit(d, { host: V, body: founder() });
    const sheetAlarm = alarmsIn([...d.sent.cloudflare, ...d.sent.resend]).filter((m) => /sheet_failed/.test(m.subject));
    check('sheet door down: visitor ok, alarm sheet_failed sent', rd.status === 200 && rd.body.ok === true && rd.body.sheet === 'failed' && sheetAlarm.length > 0, JSON.stringify({ rd, subjects: [...d.sent.cloudflare, ...d.sent.resend].map((m) => m.subject) }));

    // The alarm Worker runs older code (deployed by hand): the site alarms the codes it did not judge
    // itself, so a lost save is never silent; with the current Worker nothing is sent twice.
    const dOld = world({ sheetDoor: 'down', mailer: 'old' });
    const rdOld = await submit(dOld, { host: V, body: founder() });
    const oldAlarm = alarmsIn(dOld.sent.resend).filter((m) => /sheet_failed/.test(m.subject));
    check('sheet door down + outdated alarm Worker: sheet_failed alarmed from the site', rdOld.body.ok === true && oldAlarm.length > 0, JSON.stringify({ subjects: dOld.sent.resend.map((m) => m.subject) }));
    check('sheet door down + outdated alarm Worker: the alarm from the site carries an HTML copy', oldAlarm.length > 0 && oldAlarm.every((m) => String(m.html || '').startsWith('<!doctype html>')), JSON.stringify(oldAlarm.map((m) => String(m.html || '').slice(0, 40))));
    const direct = alarmsIn(d.sent.resend).filter((m) => /older code/.test(m.text || ''));
    check('sheet door down + current alarm Worker: no second alarm from the site', direct.length === 0, JSON.stringify({ subjects: d.sent.resend.map((m) => m.subject) }));

    // A crash inside the handler: JSON 500 server_error (the form shows its email fallback) and an alarm.
    const e = world();
    const boomEnv = new Proxy(e.pagesEnv, { get(t, k) { if (k === 'LEAD_TO') throw new Error('boom'); return t[k]; } });
    const re = await submit(e, { host: V, body: founder(), env: boomEnv });
    const crashAlarm = alarmsIn([...e.sent.cloudflare, ...e.sent.resend]).filter((m) => /handler_crashed/.test(m.subject));
    check('handler crash: 500 server_error JSON and alarm handler_crashed', re.status === 500 && re.body.error === 'server_error' && crashAlarm.length > 0, JSON.stringify({ re, subjects: [...e.sent.cloudflare, ...e.sent.resend].map((m) => m.subject) }));

    // Our own TEST: her address (+tag) and TEST in the name -> her inbox only, never LEAD_TO.
    const her = 'owner@example.test';
    const f = world({ pages: { LEAD_TEST_TO: her } });
    const rf = await submit(f, { host: V, body: founder({ email: 'owner+wpvtest@example.test', name: 'TEST wpv form proof' }) });
    const resendTo = [...f.sent.resend, ...f.sent.cloudflare].flatMap((m) => [].concat(m.to));
    check('our TEST: mailed to LEAD_TEST_TO only, never LEAD_TO', rf.status === 200 && rf.body.test_inbox === true && resendTo.includes(her) && !resendTo.includes('leads@example.test'), JSON.stringify({ rf, resendTo }));
    // Our inbox with a +test tag and no TEST name (the email-only newsletter): still our TEST, end to end.
    const ourInbox = 'owner@ourfund.vc';
    const tg = world({ pages: { LEAD_TEST_TO: ourInbox } });
    const rt = await submit(tg, { host: V, body: founder({ email: 'owner+test@ourfund.vc', name: 'Owner' }) });
    const tgMail = [...tg.sent.resend, ...tg.sent.cloudflare];
    const tgLedger = [...tg.workerEnv.ALARMS.map.keys()].filter((k) => k.startsWith('watch:lead:')).map((k) => tg.workerEnv.ALARMS.opts.get(k).metadata);
    check('our +test inbox, no TEST name: her inbox only, subject TEST:, ledger marked test', rt.status === 200 && rt.body.test_inbox === true && tgMail.some((m) => [].concat(m.to).includes(ourInbox) && /^TEST: /.test(m.subject)) && !tgMail.some((m) => [].concat(m.to).includes('leads@example.test')) && tgLedger.length === 1 && tgLedger[0].test === true, JSON.stringify({ rt, subjects: tgMail.map((m) => m.subject), tgLedger }));
    const pw = world({ pages: { LEAD_TEST_TO: ourInbox } });
    await submit(pw, { host: 'westpeekproductions.com', body: { email: 'owner+test@ourfund.vc', name: 'Owner', lead_type: 'productions_inquiry', message: 'TEST' } });
    const pwSubjects = [...pw.sent.resend, ...pw.sent.cloudflare].map((m) => m.subject);
    check('our +test inbox on productions: the inquiry email is marked TEST:', pwSubjects.length > 0 && pwSubjects.every((x) => /^TEST: /.test(x)), JSON.stringify(pwSubjects));
    // A real person who happens to write "Test" is never rerouted: the address has to be ours.
    const g = world({ pages: { LEAD_TEST_TO: her } });
    const rg = await submit(g, { host: V, body: founder({ email: 'pat@realco.example', name: 'Pat Test' }) });
    const gTo = [...g.sent.resend, ...g.sent.cloudflare].flatMap((m) => [].concat(m.to));
    check('a real "Test" name with another address: still goes to LEAD_TO', rg.status === 200 && !rg.body.test_inbox && gTo.includes('leads@example.test') && !gTo.includes(her), JSON.stringify({ rg, gTo }));

    // GET says whether the TEST inbox is set (state only, no address).
    const getOn = await lead.onRequestGet({ request: new Request(`https://${V}/api/lead`), env: { ...f.pagesEnv } }).json();
    const getOff = await lead.onRequestGet({ request: new Request(`https://${V}/api/lead`), env: { ...a.pagesEnv } }).json();
    check('GET reports test_inbox configured/missing, never the address', getOn.test_inbox === 'configured' && getOff.test_inbox === 'missing' && !JSON.stringify(getOn).includes(her), JSON.stringify({ getOn, getOff }));

    // A form sent before forms.js ran (Accept: text/html) gets a page, not raw JSON; a refusal names the address.
    const h = world();
    const real = globalThis.fetch; globalThis.fetch = h.fetchStub; h.setHost(V);
    try {
      const page = async (fields) => {
        const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.set(k, v);
        const res = await lead.onRequestPost({ request: new Request(`https://${V}/api/lead`, { method: 'POST', headers: { origin: `https://${V}`, accept: 'text/html,application/xhtml+xml', 'cf-connecting-ip': `203.0.113.${nextIp++ % 250}` }, body: fd }), env: h.pagesEnv, waitUntil: () => {} });
        return { status: res.status, type: res.headers.get('content-type') || '', text: await res.text() };
      };
      const okPage = await page(founder());
      const badPage = await page(founder({ email: 'not-an-email' }));
      check('no-JS POST: success is an HTML page that says Received', okPage.status === 200 && /text\/html/.test(okPage.type) && /data-lead-result="ok"/.test(okPage.text), okPage.text.slice(0, 200));
      check('no-JS POST: a refusal is an HTML page with the fallback address', badPage.status === 400 && /text\/html/.test(badPage.type) && /data-lead-result="error"/.test(badPage.text) && /info@westpeek\.ventures/.test(badPage.text), badPage.text.slice(0, 200));
    } finally { globalThis.fetch = real; }
  }
  // ---- the hourly watch's ledger (10 Dec 2026): the real lead.js -> /report path ---------------------
  {
    const ledgerOf = (w) => [...w.workerEnv.ALARMS.map.keys()].filter((k) => k.startsWith('watch:lead:')).map((k) => ({ key: k, ...w.workerEnv.ALARMS.opts.get(k) }));
    const v = world();
    await submit(v, { host: 'westpeek.ventures', body: { email: ' Founder@Acme.co', name: 'A Founder', lead_type: 'founder_apply', company: 'Acme', description: 'We build things.' } });
    const [e] = ledgerOf(v);
    check('watch ledger: an accepted ventures lead is recorded with the hash of its email (contacts row expected)',
      ledgerOf(v).length === 1 && e.metadata.h === await contactEmailHash('founder@acme.co') && e.metadata.host === 'westpeek.ventures' && e.metadata.sheet === 'ok' && e.metadata.delivered === true && e.metadata.test === false && e.expirationTtl > 0, JSON.stringify(ledgerOf(v)));
    check('watch ledger: no email address is stored, only the hash', !JSON.stringify(ledgerOf(v)).includes('@'), JSON.stringify(ledgerOf(v)));
    const down = world({ sheetDoor: 'down' });
    await submit(down, { host: 'joinwestpeek.com' });
    const [d] = ledgerOf(down);
    check('watch ledger: a failed contacts write is recorded as sheet failed, row still expected', d && d.metadata.sheet === 'failed' && d.metadata.h && d.metadata.host === 'joinwestpeek.com', JSON.stringify(ledgerOf(down)));
    const t = world();
    await submit(t, { host: 'joinwestpeek.com', body: { email: 'founder@example.test', name: 'TEST Founder', lead_type: 'community_join' } });
    check('watch ledger: a TEST submission is marked test', ledgerOf(t).length === 1 && ledgerOf(t)[0].metadata.test === true, JSON.stringify(ledgerOf(t)));
    const st = world(); const reports = []; const realMailer = st.pagesEnv.FORMS_MAILER.fetch;
    st.pagesEnv.FORMS_MAILER.fetch = (u, init) => { if (new URL(u).pathname === '/report') reports.push(JSON.parse(init.body)); return realMailer(u, init); };
    const before = Date.now();
    await submit(st, { host: 'westpeek.ventures' });
    check('watch ledger: lead.js reports when the request started (the hour Cloudflare counts it in)', reports.length === 1 && Number.isFinite(reports[0].started_at) && reports[0].started_at >= before && reports[0].started_at <= Date.now(), JSON.stringify(reports.map((r) => r.started_at)));
    check('watch ledger: lead.js reports the status it answered (200 accepted)', reports[0].answered === 200, JSON.stringify(reports[0].answered));
    const dn = world({ cloudflare: 'down', resend: 'down' }); const dnReports = []; const dnMailer = dn.pagesEnv.FORMS_MAILER.fetch;
    dn.pagesEnv.FORMS_MAILER.fetch = (u, init) => { if (new URL(u).pathname === '/report') dnReports.push(JSON.parse(init.body)); return dnMailer(u, init); };
    const dr = await submit(dn, { host: 'westpeek.ventures' });
    check('watch ledger: a refused send reports the error status it answered (502), never 200', dr.status === 502 && dnReports.length === 1 && dnReports[0].answered === 502, JSON.stringify({ status: dr.status, answered: dnReports.map((r) => r.answered) }));
    const p = world();
    await submit(p, { host: 'westpeekproductions.com', body: { email: 'client@example.test', name: 'A Client', lead_type: 'productions_inquiry', message: 'hi' } });
    check('watch ledger: productions is not watched (no entry)', ledgerOf(p).length === 0, JSON.stringify(ledgerOf(p)));
  }

  // ======================================================================================
  // The spam read (23 Dec 2026): functions/_lib/lead-screen.mjs behind the mailer's /screen. The
  // model is a stub that answers by a marker in the entry; what a real model says about the real
  // spam is the replay table in the PR. Everything here is about what the CODE does with an answer.
  // ======================================================================================
  {
    const SPAM = { email: 'thomas@bot.example.test', name: 'Thomasarors', company: 'google', city: 'Warsaw', message: 'I wanted to know your price', lead_type: 'founder_apply' };
    const REAL = { email: 'founder@example.test', name: 'A Founder', company: 'Harbor Labs', city: 'Memphis', message: 'We are a seed-stage company and would like to pitch.', lead_type: 'founder_apply' };
    const verdictFor = (args) => (args.messages[1].content.includes('your price')
      ? { response: { verdict: 'spam', confidence: 0.97, reason: 'template' } }
      : { response: { verdict: 'real', confidence: 0.95, reason: 'a founder' } });
    const aiOf = (answer = verdictFor) => { const calls = []; return { calls, run: async (model, args) => { calls.push({ model, args }); return typeof answer === 'function' ? answer(args) : answer; } }; };
    const heldIn = (w) => [...w.kv.map.keys()].filter((k) => k.startsWith('held:'));
    const mailCount = (w) => allLeads(w).length;
    const reportsOf = (w) => { const seen = []; const real = w.pagesEnv.FORMS_MAILER.fetch; w.pagesEnv.FORMS_MAILER.fetch = (u, init) => { if (new URL(u).pathname === '/report') seen.push(1); return real(u, init); }; return seen; };

    // 1. Spam with no bot-check result (the lane the real spam used) is held: not emailed, not in the sheet, kept.
    const a = world({ ai: aiOf() }); const aReports = reportsOf(a);
    const ra = await submit(a, { host: 'westpeek.ventures', token: null, body: SPAM });
    const heldA = heldIn(a);
    check('spam read: unchecked spam is answered 202 ok, like a dropped replay', ra.status === 202 && ra.body.ok === true, JSON.stringify(ra));
    check('spam read: unchecked spam sends no email on either channel', mailCount(a) === 0 && a.sent.cloudflare.length === 0 && a.sent.resend.length === 0);
    check('spam read: unchecked spam writes no sheet row', a.sheet.length === 0, JSON.stringify(a.sheet));
    check('spam read: unchecked spam is not reported as an accepted lead (the hourly watch would call it lost)', aReports.length === 0);
    const rowA = heldA.length === 1 ? JSON.parse(a.kv.map.get(heldA[0])) : {};
    check('spam read: it is kept on the held list with its fields, host and lane', rowA.fields && rowA.fields.message === 'I wanted to know your price' && rowA.host === 'westpeek.ventures' && rowA.lane === 'unchecked', JSON.stringify(rowA));
    check('spam read: the held row expires in 365 days', heldA.length === 1 && HELD_TTL_SECONDS === 31536000 && a.kv.opts.get(heldA[0]) && a.kv.opts.get(heldA[0]).expirationTtl === 365 * 24 * 60 * 60, JSON.stringify(a.kv.opts.get(heldA[0])));
    const msgA = a.workerEnv.AI.calls[0] ? a.workerEnv.AI.calls[0].args.messages[1].content : '';
    check('spam read: the model sees the typed fields, not the bot-check token', msgA.includes('Thomasarors') && !/cf-turnstile|bot_token|0x4AAAA/.test(msgA) && !msgA.includes('pass'), msgA.slice(0, 200));

    // 2. Spam that passed Turnstile is held as well.
    const b = world({ ai: aiOf() });
    const rb = await submit(b, { host: 'joinwestpeek.com', token: 'pass', body: SPAM });
    check('spam read: spam that passed Turnstile is held too', rb.status === 202 && mailCount(b) === 0 && heldIn(b).length === 1 && JSON.parse(b.kv.map.get(heldIn(b)[0])).lane === 'checked', JSON.stringify(rb));

    // 2b. A hold keeps no file, so an entry with an attached deck is delivered, whatever the model would say.
    const d = world({ ai: aiOf() });
    const rd = await submit(d, { host: 'westpeek.ventures', body: SPAM, file: { bytes: PDF } });
    const dMail = allLeads(d)[0];
    check('spam read: an entry with a deck is never held: it is delivered with the PDF', rd.status === 200 && rd.body.deck === 'attached' && heldIn(d).length === 0 && dMail && dMail.attachments && dMail.attachments.length === 1, JSON.stringify(rd));

    // 2c. The model reads a trimmed view; the held row keeps the whole entry.
    const long = world({ ai: aiOf() });
    const pitch = `I wanted to know your price\n${'a long description. '.repeat(100)}THE END`;
    const extra = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`q_${i}`, `answer ${i}`]));
    await submit(long, { host: 'westpeek.ventures', token: null, body: { ...SPAM, message: pitch, ...extra } });
    const longRow = heldIn(long).length === 1 ? JSON.parse(long.kv.map.get(heldIn(long)[0])).fields : {};
    check('spam read: a held row keeps a long field whole', longRow.message === pitch, `${String(longRow.message).length} of ${pitch.length}`);
    check('spam read: a held row keeps every field, past the model\'s 14', longRow.q_19 === 'answer 19', Object.keys(longRow).join());
    const seen = long.workerEnv.AI.calls[0] ? long.workerEnv.AI.calls[0].args.messages[1].content : '';
    check('spam read: the model still gets the trimmed view', !seen.includes('THE END') && !seen.includes('q_19'), `${seen.length}`);

    // 3. A real person is delivered, on both lanes, with the model asked once.
    const c = world({ ai: aiOf() });
    const rc = await submit(c, { host: 'westpeek.ventures', token: null, body: REAL });
    const rc2 = await submit(c, { host: 'westpeek.ventures', token: 'pass', body: REAL });
    check('spam read: a real person with no bot-check result is delivered', rc.status === 200 && rc.body.ok === true && rc.body.lane === 'unchecked' && mailCount(c) === 2, JSON.stringify(rc));
    check('spam read: a real person who passed Turnstile is delivered and reaches the sheet', rc2.status === 200 && rc2.body.lane === 'checked' && c.sheet.length === 2 && heldIn(c).length === 0, JSON.stringify(rc2));

    // 4. Every failure of the screen delivers.
    const failures = {
      'the model throws': aiOf(() => { throw new Error('AiError: 3040: capacity temporarily exceeded'); }),
      'the model never answers': aiOf(() => new Promise(() => {})),
      'the model answers prose': aiOf({ response: 'I think this is spam.' }),
      'the model answers an unknown verdict': aiOf({ response: { verdict: 'maybe', confidence: 1, reason: '' } }),
      'the model is unsure': aiOf({ response: { verdict: 'unsure', confidence: 0.99, reason: 'odd' } }),
      'the model says spam below the bar': aiOf({ response: { verdict: 'spam', confidence: 0.6, reason: 'maybe' } }),
      'the model answers nothing': aiOf(() => null)
    };
    for (const [what, ai] of Object.entries(failures)) {
      const w = world({ ai });
      const r = await submit(w, { host: 'westpeek.ventures', token: null, body: SPAM });
      check(`spam read fails open: ${what}: the entry is delivered`, r.status === 200 && mailCount(w) === 1 && w.sheet.length === 1 && heldIn(w).length === 0, JSON.stringify(r));
    }
    const noAi = world();
    const rn = await submit(noAi, { host: 'westpeek.ventures', token: null, body: SPAM });
    check('spam read fails open: no AI binding on the mailer: delivered', rn.status === 200 && mailCount(noAi) === 1, JSON.stringify(rn));
    const oldMailer = world({ ai: aiOf() }); const oldFetch = oldMailer.pagesEnv.FORMS_MAILER.fetch;
    oldMailer.pagesEnv.FORMS_MAILER.fetch = (u, init) => (new URL(u).pathname === '/screen' ? Promise.resolve(Response.json({ ok: false, error: 'not found' }, { status: 404 })) : oldFetch(u, init));
    const ro = await submit(oldMailer, { host: 'westpeek.ventures', token: null, body: SPAM });
    check('spam read fails open: a mailer with no /screen route (not yet deployed): delivered', ro.status === 200 && mailCount(oldMailer) === 1, JSON.stringify(ro));
    const crashed = world({ ai: aiOf() }); const crashFetch = crashed.pagesEnv.FORMS_MAILER.fetch;
    crashed.pagesEnv.FORMS_MAILER.fetch = (u, init) => { if (new URL(u).pathname === '/screen') throw new Error('service binding down'); return crashFetch(u, init); };
    const rcr = await submit(crashed, { host: 'westpeek.ventures', token: null, body: SPAM });
    check('spam read fails open: the mailer call itself fails: delivered', rcr.status === 200 && mailCount(crashed) === 1, JSON.stringify(rcr));
    const slow = world({ ai: aiOf() }); const slowFetch = slow.pagesEnv.FORMS_MAILER.fetch;
    slow.pagesEnv.FORMS_MAILER.fetch = (u, init) => (new URL(u).pathname === '/screen' ? new Promise(() => {}) : slowFetch(u, init));
    const kvPutsBefore = Date.now();
    const rsl = await submit(slow, { host: 'westpeek.ventures', token: null, body: SPAM });
    check('spam read fails open: the mailer never answers: delivered after the wait', rsl.status === 200 && mailCount(slow) === 1 && Date.now() - kvPutsBefore < 15000, JSON.stringify(rsl));
    const junk = world({ ai: aiOf() }); const junkFetch = junk.pagesEnv.FORMS_MAILER.fetch;
    junk.pagesEnv.FORMS_MAILER.fetch = (u, init) => (new URL(u).pathname === '/screen' ? Promise.resolve(Response.json({ ok: true })) : junkFetch(u, init));
    const rj = await submit(junk, { host: 'westpeek.ventures', token: null, body: SPAM });
    check('spam read fails open: a mailer answer that is not a clear hold (no action) delivers', rj.status === 200 && mailCount(junk) === 1, JSON.stringify(rj));
    const noHold = memKV(); const realPut = noHold.put;
    noHold.put = async (k, v, o) => { if (k.startsWith('held:')) throw new Error('KV PUT failed: 429 Too Many Requests'); return realPut(k, v, o); };
    const nh = world({ ai: aiOf(), kv: noHold });
    const rnh = await submit(nh, { host: 'westpeek.ventures', token: null, body: SPAM });
    check('spam read fails open: a hold that cannot be written is delivered, never dropped', rnh.status === 200 && mailCount(nh) === 1 && heldIn(nh).length === 0, JSON.stringify(rnh));

    // 5. A model that answers spam as a JSON string (the other shape Workers AI uses) still holds.
    const s = world({ ai: aiOf({ response: '{"verdict":"spam","confidence":0.95,"reason":"template"}' }) });
    const rs = await submit(s, { host: 'westpeek.ventures', token: null, body: SPAM });
    check('spam read: a verdict returned as a JSON string is read and held', rs.status === 202 && heldIn(s).length === 1 && mailCount(s) === 0, JSON.stringify(rs));

    // 6. A signed probe is never read; a flood cannot run up model calls past the daily caps.
    const pr = world({ ai: aiOf() });
    const rp = await submit(pr, { host: 'westpeek.ventures', headers: { 'x-wp-forms-probe': await signProbe('probe-secret', 'westpeek.ventures') }, body: { email: 'os@joinwestpeek.com', lead_type: 'probe', message: 'I wanted to know your price' } });
    check('spam read: a signed probe is delivered and never read by the model', rp.status === 200 && pr.workerEnv.AI.calls.length === 0, JSON.stringify(rp));
    const fl = world({ ai: aiOf() }); const flStatus = [];
    for (let i = 0; i < 5; i += 1) flStatus.push((await submit(fl, { host: 'westpeek.ventures', token: null, ip: '198.51.100.99', body: SPAM })).status);
    check('spam read: held spam still counts toward the daily caps, so the model is not called past them', flStatus.join() === '202,202,202,429,429' && fl.workerEnv.AI.calls.length === 3, `${flStatus} ${fl.workerEnv.AI.calls.length}`);

    // 7. "Delete my info": a person who asks to be removed has their held rows found and deleted.
    const dk = memKV();
    const seed = { 'held:2026-12-23T01:00:00.000Z:aa000001': { fields: { email: 'thomas@bot.example.test', name: 'T' } },
      'held:2026-12-23T02:00:00.000Z:aa000002': { fields: { email: ' THOMAS@Bot.Example.test ' } },
      'held:2026-12-23T03:00:00.000Z:aa000003': { fields: { email: 'x@y.test', message: 'write me at thomas@bot.example.test please' } },
      'held:2026-12-23T04:00:00.000Z:aa000004': { fields: { email: 'othomas@bot.example.test' } },
      'held:2026-12-23T05:00:00.000Z:aa000005': { fields: { email: 'thomas@bot.example.test.au' } },
      'held:2026-12-23T06:00:00.000Z:aa000006': { fields: { email: 'someone@else.test' } } };
    for (const [k, v] of Object.entries(seed)) await dk.put(k, JSON.stringify(v));
    await dk.put('held:2026-12-23T07:00:00.000Z:aa000007', 'not json at all');
    await dk.put('watch:lead:keep-me', JSON.stringify({ fields: { email: 'thomas@bot.example.test' } }));
    const storeOf = (kv) => ({ list: async (p) => [...kv.map.keys()].filter((k) => k.startsWith(p)).sort(), get: async (k) => kv.map.get(k), delete: async (k) => { kv.map.delete(k); } });
    const look = await removeHeldByEmail(storeOf(dk), 'thomas@bot.example.test', { dryRun: true });
    check('delete my info: a look finds the rows from the address (any case, padded), names the one that only mentions it, and deletes nothing', look.matched.length === 2 && look.mentions.join() === 'held:2026-12-23T03:00:00.000Z:aa000003' && look.removed.length === 0 && dk.map.size === 8, JSON.stringify(look));
    const del = await removeHeldByEmail(storeOf(dk), 'Thomas@Bot.Example.test');
    const left = [...dk.map.keys()];
    check('delete my info: the two rows from that address are removed', del.removed.length === 2 && !left.includes('held:2026-12-23T01:00:00.000Z:aa000001') && !left.includes('held:2026-12-23T02:00:00.000Z:aa000002'), JSON.stringify(del));
    check('delete my info: another person\'s held row that only mentions the address is kept and named to check by hand', left.includes('held:2026-12-23T03:00:00.000Z:aa000003') && del.mentions.join() === 'held:2026-12-23T03:00:00.000Z:aa000003' && !del.matched.includes('held:2026-12-23T03:00:00.000Z:aa000003'), JSON.stringify(del));
    check('delete my info: a different address that only contains it (othomas@, .au) and other people stay', left.includes('held:2026-12-23T04:00:00.000Z:aa000004') && left.includes('held:2026-12-23T05:00:00.000Z:aa000005') && left.includes('held:2026-12-23T06:00:00.000Z:aa000006'), left.join());
    check('delete my info: only held: rows are touched, and an unreadable row is counted and kept, never skipped quietly', left.includes('watch:lead:keep-me') && left.includes('held:2026-12-23T07:00:00.000Z:aa000007') && del.unreadable === 1 && del.scanned === 7, JSON.stringify(del));
    const failList = await removeHeldByEmail({ list: async () => { throw new Error('KV list 500'); }, get: async () => null, delete: async () => {} }, 'thomas@bot.example.test').then(() => 'ok', (e) => `threw ${e.message}`);
    check('delete my info: a failed list throws, so "nothing found" is never reported on a failed read', failList === 'threw KV list 500', failList);
    const failDel = await removeHeldByEmail({ list: async () => ['held:1'], get: async () => JSON.stringify({ fields: { email: 'thomas@bot.example.test' } }), delete: async () => { throw new Error('KV delete 500'); } }, 'thomas@bot.example.test').then(() => 'ok', (e) => `threw ${e.message}`);
    check('delete my info: a delete that fails throws, never reports removed', failDel === 'threw KV delete 500', failDel);
    const notEmail = await removeHeldByEmail(storeOf(dk), 'a').then(() => 'ok', (e) => 'threw');
    const emptyEmail = await removeHeldByEmail(storeOf(dk), '').then(() => 'ok', (e) => 'threw');
    check('delete my info: a part of an address, or none, deletes nothing (it cannot clear the list)', notEmail === 'threw' && emptyEmail === 'threw' && dk.map.size === 6,`${notEmail} ${emptyEmail} ${dk.map.size}`);
    const cli = (...a) => spawnSync(process.execPath, ['scripts/ops/held_remove.mjs', ...a], { encoding: 'utf8', timeout: 20000 });
    const cliNone = cli(); const cliMismatch = cli('--email', 'thomas@bot.example.test', '--confirm', 'other@bot.example.test');
    check('delete my info: the script refuses no address, and a --confirm that is not the same address, before touching KV', cliNone.status === 1 && cliMismatch.status === 1 && /same as --email/.test(cliMismatch.stderr), `${cliNone.status} ${cliMismatch.status} ${cliMismatch.stderr}`);
    // The script itself against a stand-in wrangler: a row it cannot read is never "nothing found".
    const fakeBin = mkdtempSync(resolve(tmpdir(), 'held-remove-'));
    writeFileSync(resolve(fakeBin, 'npx'), `#!/usr/bin/env node
const a = process.argv.slice(2);
const rows = JSON.parse(process.env.FAKE_KV);
const verb = a[a.indexOf('key') + 1];
const at = a[a.indexOf('key') + 2];
if (verb === 'list') {
  const prefix = a[a.indexOf('--prefix') + 1];
  console.log(JSON.stringify(Object.keys(rows).filter((k) => k.startsWith(prefix)).map((name) => ({ name }))));
} else if (verb === 'get') {
  if (rows[at] === null) process.exit(1);
  process.stdout.write(rows[at]);
} else if (verb === 'delete') {
  require('fs').appendFileSync(process.env.FAKE_DELETED, at + ',');
}
`);
    chmodSync(resolve(fakeBin, 'npx'), 0o755);
    const deletedLog = resolve(fakeBin, 'deleted');
    const run = (rows, ...extra) => spawnSync(process.execPath, ['scripts/ops/held_remove.mjs', '--email', 'gone@invented.test', ...extra], { encoding: 'utf8', timeout: 20000, env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_KV: JSON.stringify(rows), FAKE_DELETED: deletedLog } });
    const other = JSON.stringify({ fields: { email: 'stays@invented.test' } });
    const clean = run({ 'held:1': other, 'founder:sub_1': other });
    check('delete my info, the script: every row read and none theirs is exit 0 and points at West Peek OS next', clean.status === 0 && /0 held rows are from this address/.test(clean.stdout) && /0 waiting founder applications/.test(clean.stdout) && /founder-remove\.mjs next/.test(clean.stdout), `${clean.status} ${clean.stdout} ${clean.stderr}`);
    // Two people: the one asking, and another whose own entry names them.
    const theirs = JSON.stringify({ fields: { email: 'gone@invented.test' } });
    const names = JSON.stringify({ fields: { email: 'stays@invented.test', message: 'My co-founder is gone@invented.test' } });
    for (const [kind, mine, mention] of [['held', 'held:1', 'held:2'], ['founder', 'founder:sub_1', 'founder:sub_2']]) {
      writeFileSync(deletedLog, '');
      const two = run({ [mine]: theirs, [mention]: names }, '--confirm', 'gone@invented.test');
      const gone = readFileSync(deletedLog, 'utf8');
      check(`delete my info, the script, two people (${kind}): only the asker's row is deleted; the other's is CHECK BY HAND and exit 2`, gone === `${mine},` && two.status === 2 && two.stdout.includes(`CHECK BY HAND: ${mention} `) && /NAMED STOP \[HELD_REMOVE_CHECK_BY_HAND\] 1 row/.test(two.stderr) && !/founder-remove\.mjs next/.test(two.stdout), `${two.status} [${gone}] ${two.stdout} ${two.stderr}`);
    }
    for (const [kind, rows] of [['founder', { 'held:1': other, 'founder:sub_1': null }], ['held', { 'held:1': null, 'founder:sub_1': other }]]) {
      for (const extra of [[], ['--confirm', 'gone@invented.test']]) {
        const bad = run(rows, ...extra);
        check(`delete my info, the script: an unreadable ${kind} row (${extra.length ? 'delete' : 'look'}) is exit 2, "could not check", and no "run next"`, bad.status === 2 && /could not check every/.test(bad.stdout) && /NAMED STOP \[HELD_REMOVE_UNREADABLE\] could not check 1 row/.test(bad.stderr) && !/founder-remove\.mjs next/.test(bad.stdout + bad.stderr) && !(kind === 'founder' ? /0 waiting founder applications/ : /0 held rows/).test(bad.stdout), `${bad.status} ${bad.stdout} ${bad.stderr}`);
      }
    }
  }
  // ---- the founder's "we received your note" email (owner, 27 Dec 2026): from now on only ----------
  {
    const V = 'westpeek.ventures';
    const { founderNote, noteFirstName, noteCompany, noteWanted, noteFrom, NOTE_WAITS_MS } = await import('../functions/_lib/founder-note.mjs');
    const ada = (extra = {}) => ({ email: 'ada@acme.co', name: 'Ada Lovelace', company: 'Acme', description: 'We build things.', lead_type: 'founder_apply', ...extra });
    // The mailer's model: every entry is a real person, every company entry a name, unless a test says.
    const noteAi = (company = async () => ({ response: { verdict: 'company' } })) => ({
      asked: [],
      async run(model, args) {
        if (!/"company" box/.test(args.messages[0].content)) return { response: { verdict: 'real', confidence: 1, reason: 'test' } };
        this.asked.push(args.messages[1].content);
        return company();
      }
    });
    const nw = (o = {}) => world({ ai: noteAi(), ...o });
    const go = (w, body = ada(), opts = {}) => submit(w, { host: V, body, ...opts });
    const notes = (w) => w.sent.noteCalls;
    const mailOf = (w) => [...w.sent.cloudflare, ...w.sent.resend];
    const noteAlarms = (w) => alarmsIn(mailOf(w)).filter((m) => /founder_note_failed/.test(m.subject));
    /** Several requests at once, or one left running: hold the stub in place around all of them. */
    const holding = async (w, fn) => { const real = globalThis.fetch; globalThis.fetch = w.fetchStub; try { return await fn(); } finally { globalThis.fetch = real; } };
    const hers = "Hi Ada,\n\nThank you for telling us about Acme. Your submission came through and is with our team. If we need anything else, we'll write to you at this address.\n\nWest Peek Ventures";

    const w = nw({ sheetDoor: 'slow' });
    const r = await go(w);
    const [n] = notes(w);
    check('founder note: founder_apply sends exactly one', r.status === 200 && notes(w).length === 1, `${r.status} ${notes(w).length}`);
    check('founder note: her words, verbatim', n?.subject === 'We received your note to West Peek Ventures' && n.text === hers, JSON.stringify([n?.subject, n?.text]));
    check('founder note: the HTML says the same', n?.html.includes('<p>Hi Ada,</p>') && n.html.includes('about Acme. Your submission') && n.html.includes('<p>West Peek Ventures</p>'), n?.html);
    check('founder note: from West Peek Ventures at the forms address, replies to info@, to that one address',
      n?.from === 'West Peek Ventures <hello@joinwestpeek.com>' && n.reply_to === 'info@westpeek.ventures' && JSON.stringify(n.to) === '["ada@acme.co"]' && !n.cc && !n.bcc && !n.attachments, JSON.stringify(n && [n.from, n.reply_to, n.to]));
    check('founder note: marked auto-generated and keyed to the address', n?.headers?.['Auto-Submitted'] === 'auto-generated' && n.key === `founder-note/${await contactEmailHash('ada@acme.co')}`, JSON.stringify([n?.headers, n?.key]));
    check('founder note: leaves only after our copy, with the contacts save already started', n?.after.leads === 1 && n.after.saveStarted === 1, JSON.stringify(n?.after));
    const late = nw({ sheetDoor: 'held' });
    await holding(late, async () => {
      const running = go(late, ada(), { noWait: true });
      for (let i = 0; i < 80 && !notes(late).length; i += 1) await new Promise((done) => setTimeout(done, 50));
      check('founder note: a contacts save that takes 24 s does not delay the note', notes(late).length === 1 && late.sheet.length === 0, `${notes(late).length} ${late.sheet.length}`);
      late.releaseSave();
      await Promise.all((await running).pending);
    });
    check('founder note: its two waits leave the 30 s background limit time to report', NOTE_WAITS_MS.claim + NOTE_WAITS_MS.send <= 20000, JSON.stringify(NOTE_WAITS_MS));

    const wp = nw();
    const rp = await go(wp, ada({ lead_type: 'founder_pitch' }), { file: { bytes: PDF } });
    check('founder note: founder_pitch with a deck sends one', rp.status === 200 && notes(wp).length === 1, `${rp.status} ${notes(wp).length}`);

    // The answer never waits for it, never changes, never fails.
    const h = nw({ note: 'hang' });
    await holding(h, async () => {
      const running = go(h, ada(), { noWait: true });
      const first = await Promise.race([running, new Promise((done) => setTimeout(() => done(null), 3000))]);
      check('founder note: the visitor is answered while the note is still sending', first?.status === 200 && first.body.ok === true, JSON.stringify(first?.body));
      h.release();
      await Promise.all((await running).pending);
    });
    const answers = {};
    for (const [label, setup] of [['sent', {}], ['refused', { note: 'down' }], ['threw', { note: 'throw' }], ['no store', { mailer: 'noclaim' }]]) {
      const x = world(setup);
      const a = await go(x);
      answers[label] = `${a.status} ${a.text}`;
    }
    check('founder note: the answer is byte-identical whether the note goes, is refused, throws or has no store',
      new Set(Object.values(answers)).size === 1 && answers.sent.startsWith('200 '), JSON.stringify(answers));

    // Once per address per 24 hours.
    const d = nw();
    await go(d); await go(d);
    check('founder note: a second submission sends nothing more', notes(d).length === 1, `${notes(d).length}`);
    await go(d, ada({ email: 'Ada+two@Acme.co' }));
    check('founder note: a +tag or capitals is the same inbox', notes(d).length === 1, `${notes(d).length}`);
    await go(d, ada({ email: 'bo@acme.co' }));
    check('founder note: another address gets its own', notes(d).length === 2, `${notes(d).length}`);
    check('founder note: the claim lasts exactly 24 hours', d.kv.opts.get(`note:${await contactEmailHash('ada@acme.co')}`)?.expirationTtl === 86400);
    const c = nw();
    await holding(c, () => Promise.all([go(c), go(c)]));
    check('founder note: two requests at the same instant carry one Idempotency-Key, so Resend sends one',
      notes(c).length >= 1 && new Set(notes(c).map((m) => m.key)).size === 1 && notes(c)[0].key?.length > 20, JSON.stringify(notes(c).map((m) => m.key)));
    for (const name of ['concurrent_idempotent_requests', 'invalid_idempotent_request']) {
      const x = nw({ note: `409:${name}` });
      await go(x);
      check(`founder note: Resend 409 ${name} means already sent, no alarm`, notes(x).length === 1 && noteAlarms(x).length === 0, `${notes(x).length} ${noteAlarms(x).length}`);
    }
    const odd = nw({ note: '409:something_else' });
    await go(odd);
    check('founder note: any other 409 is a failure', noteAlarms(odd).length > 0);

    // A store that cannot be read or written sends nothing, and says so.
    const failingNoteKeys = (op) => {
      const k = memKV();
      const real = k[op];
      k[op] = async (key, ...rest) => { if (key.startsWith('note:')) throw new Error('KV 503'); return real(key, ...rest); };
      return k;
    };
    for (const [label, setup] of [['a read of the store fails', { kv: failingNoteKeys('get') }], ['a write to the store fails', { kv: failingNoteKeys('put') }], ['the mailer has no /note-claim', { mailer: 'noclaim' }], ['the mailer is the old one', { mailer: 'old' }]]) {
      const x = world(setup);
      const a = await go(x);
      check(`founder note: ${label}: no note, the submission still succeeds, the alarm fires`, a.status === 200 && a.body.ok === true && notes(x).length === 0 && noteAlarms(x).length > 0, `${a.status} ${notes(x).length} ${noteAlarms(x).length}`);
    }
    const dk = nw({ kv: deadKV() });
    const rk = await go(dk);
    check('founder note: with no readable daily count at all, nothing is sent', rk.status === 200 && notes(dk).length === 0, `${rk.status} ${notes(dk).length}`);
    const nofrom = nw({ pages: { EMAIL_FROM: '' } });
    const rn = await go(nofrom);
    check('founder note: no sending address: nothing sent, the alarm fires', rn.status === 200 && notes(nofrom).length === 0 && noteAlarms(nofrom).length > 0, `${rn.status} ${notes(nofrom).length}`);

    // A failed send: counted and alarmed with no name or address, never a lost lead, never retried.
    const f = nw({ note: 'down' });
    const logged = [];
    const before = console.error;
    console.error = (...args) => logged.push(args.join(' '));
    try { await go(f); } finally { console.error = before; }
    const lines = logged.filter((l) => /founder note not sent/.test(l));
    check('founder note failed: one log line with a count and no name or address', lines.length === 1 && /"count":1/.test(lines[0]) && !/ada|lovelace|acme|@/i.test(lines[0]), JSON.stringify(lines));
    const [alarm] = noteAlarms(f);
    check('founder note failed: its own alarm, with no name or address', alarm && !/\bada\b|lovelace|acme|ada@/i.test(`${alarm.subject}\n${alarm.text}`), alarm?.text);
    check('founder note failed: the alarm never calls the lead lost', alarm && !/LOST|NOT delivered|was not delivered|could not send that/i.test(`${alarm.subject}\n${alarm.text}`) && /Founder note not sent/.test(alarm.subject), alarm?.text);
    await go(f);
    check('founder note failed: not retried the same day', notes(f).length === 1, `${notes(f).length}`);
    check('founder note failed: adds no row to the hourly watch', [...f.kv.map.keys()].filter((k) => k.startsWith('watch:lead:')).length === 2, JSON.stringify([...f.kv.map.keys()]));
    const healed = nw({ kv: f.kv });
    await go(healed, ada({ email: 'bo@acme.co' }));
    check('founder note: the next good one closes the alarm', fixedIn(mailOf(healed)).some((m) => /founder_note_failed/.test(m.subject)));

    // Only the checked lane, only the two forms, only the ventures site, never a probe.
    for (const [label, opts, setup] of [['no bot-check token', { token: null }, {}], ['bot check down', {}, { siteverify: 'down' }]]) {
      const x = world(setup);
      const a = await go(x, ada(), opts);
      check(`founder note: ${label}: delivered unchecked, no note`, a.status === 200 && a.body.lane === 'unchecked' && notes(x).length === 0 && ![...x.kv.map.keys()].some((k) => k.startsWith('note:')), `${a.status} ${a.body.lane} ${notes(x).length}`);
    }
    for (const [label, host, body] of [['the community site', 'joinwestpeek.com', ada()], ['the productions site', 'westpeekproductions.com', ada()], ['another form on the ventures site', V, ada({ lead_type: 'community_join' })]]) {
      const x = nw();
      const a = await submit(x, { host, body });
      check(`founder note: ${label} gets none`, a.status === 200 && notes(x).length === 0, `${a.status} ${JSON.stringify(a.body)} ${notes(x).length}`);
    }
    const pr = nw();
    const ra = await go(pr, ada(), { headers: { 'x-wp-forms-probe': await signProbe('probe-secret', V) } });
    check('founder note: a probe gets none', ra.status === 200 && notes(pr).length === 0, `${ra.status} ${notes(pr).length}`);

    // TEST: only our own test inbox, marked TEST. Previews mail nobody else.
    const ours = { pages: { LEAD_TEST_TO: 'ops@acme.co' } };
    const t1 = world(ours);
    await go(t1, ada({ name: 'TEST Founder', email: 'ops+test1@acme.co' }));
    check('founder note: our own TEST goes to our test inbox with TEST: in the subject',
      notes(t1).length === 1 && notes(t1)[0].subject === 'TEST: We received your note to West Peek Ventures' && JSON.stringify(notes(t1)[0].to) === '["ops+test1@acme.co"]', JSON.stringify(notes(t1)));
    for (const [label, host, body] of [['a TEST from anyone else', V, ada({ name: 'TEST Founder' })], ['a reserved test domain', V, ada({ email: 'founder@example.test' })], ['a preview deployment with a real address', 'abc123.west-peek-ventures.pages.dev', ada()]]) {
      const x = world(ours);
      const a = await submit(x, { host, body });
      check(`founder note: ${label} sends nothing`, a.status === 200 && a.body.lane === 'checked' && notes(x).length === 0, `${a.status} ${a.body.lane} ${notes(x).length}`);
    }

    // A hostile name and company, through the real route.
    const e = nw();
    const re = await go(e, ada({ name: 'http://evil.example/claim\r\nBcc: v@x.co', company: 'Claim your prize at www.evil-prizes.co', email: 'eve@acme.co' }));
    const [bad] = notes(e);
    check('founder note: a hostile name and company are replaced, not repeated',
      re.status === 200 && bad?.text.startsWith('Hi,\n\nThank you for telling us about your company. ') && !/evil|bcc|prize|http/i.test(bad.text + bad.html + bad.subject) && JSON.stringify(bad.to) === '["eve@acme.co"]', JSON.stringify(bad));

    // Advert text with no link and no odd character: only its meaning gives it away.
    const ad = nw({ ai: noteAi(async () => ({ response: '{"verdict":"other"}' })) });
    await go(ad, ada({ company: 'Cheap meds delivered to you today' }));
    check('founder note: advert text read by the model becomes "your company"',
      notes(ad)[0]?.text.includes('about your company. ') && !/cheap|meds/i.test(notes(ad)[0].text + notes(ad)[0].html) && ad.workerEnv.AI.asked.some((m) => m.includes('Cheap meds')), JSON.stringify([notes(ad)[0]?.text, ad.workerEnv.AI.asked]));
    for (const [label, setup] of [
      ['throws', { ai: noteAi(async () => { throw new Error('model down'); }) }],
      ['answers junk', { ai: noteAi(async () => ({ response: 'sure!' })) }],
      ['never answers', { ai: noteAi(() => new Promise(() => {})) }],
      ['is not bound', { ai: null }]
    ]) {
      const m = nw(setup);
      await go(m);
      check(`founder note: the model ${label}: the note goes, without repeating the company`, notes(m).length === 1 && notes(m)[0].text.includes('about your company. ') && !notes(m)[0].text.includes('Acme'), JSON.stringify(notes(m)[0]?.text));
    }

    // Names and companies at their edges.
    for (const [input, want] of [['Ada Lovelace', 'Ada'], ["O'Brien", "O'Brien"], ['Mary-Jane K', 'Mary-Jane'], ['José', 'José'], ['', ''], [undefined, ''], ['Dr. Smith', ''], ['J.', ''], ['http://a.co', ''], ['www.evil.co', ''], ['<b>x</b>', ''], ['12345', ''], ['A'.repeat(40), 'A'.repeat(40)], ['A'.repeat(41), ''], ['Ada\r\nBcc: x', 'Ada']]) {
      check(`first name: ${JSON.stringify(input)}`, noteFirstName(input) === want, JSON.stringify(noteFirstName(input)));
    }
    for (const kept of ['Acme', 'Acme, Inc.', 'Ben & Jerry’s', 'Zoë (Labs)', 'Acme 360', 'a'.repeat(60), 'One Two Three Four Five Six']) {
      check(`company kept: ${kept}`, noteCompany(kept) === kept, JSON.stringify(noteCompany(kept)));
    }
    check('company: a line break becomes a space', noteCompany('Acme\nLabs') === 'Acme Labs', JSON.stringify(noteCompany('Acme\nLabs')));
    for (const dropped of ['', undefined, 'evil.co', 'Visit evil.co', 'www.evil.co', 'http://x', 'evil。co', 'evil​.co', 'ｅｖｉｌ．ｃｏ', '192.168.0.1', 'Call 901 555 0100', '<script>alert(1)</script>', 'Acme\r\nSubject: hi', 'me@evil', 'WIN $$$ NOW!!!', 'a'.repeat(61), 'One Two Three Four Five Six Seven', '...']) {
      check(`company dropped: ${JSON.stringify(dropped)}`, noteCompany(dropped) === '', JSON.stringify(noteCompany(dropped)));
    }
    const blank = founderNote({});
    check('founder note: blank name and company read "Hi," and "your company"', blank.text.startsWith('Hi,\n\nThank you for telling us about your company. Your submission'), blank.text);
    check('founder note: no double full stop after "Inc."', founderNote({ company: 'Acme, Inc.' }).text.includes('about Acme, Inc. Your submission'));
    const escaped = founderNote({ name: "O'Brien", company: 'Ben & Jerry' }).html;
    check('founder note: HTML is escaped', escaped.includes('Hi O&#39;Brien,') && escaped.includes('about Ben &amp; Jerry.'), escaped);
    check('sending address: the forms address under the fund name, or nothing', noteFrom('West Peek <hello@joinwestpeek.com>') === 'West Peek Ventures <hello@joinwestpeek.com>' && noteFrom('hello@joinwestpeek.com') === 'West Peek Ventures <hello@joinwestpeek.com>' && noteFrom('') === '' && noteFrom('a@b.co, c@d.co') === '');
    const yes = { site: 'ventures', leadType: 'founder_apply', lane: 'checked', quota: 'ok', delivered: true, isProbe: false, isTest: false, ourTest: false };
    check('who gets one: a delivered, checked founder submission', noteWanted(yes) && noteWanted({ ...yes, isTest: true, ourTest: true }));
    for (const [key, value] of [['site', 'community'], ['leadType', 'community_join'], ['lane', 'unchecked'], ['quota', 'unreadable'], ['delivered', false], ['isProbe', true], ['isTest', true]]) {
      check(`who gets one: not when ${key} is ${value}`, noteWanted({ ...yes, [key]: value }) === false);
    }
  }

  // ---- A founder's application becomes a new deal in West Peek OS (owner, 27 Dec 2026) ----
  {
    const V = 'westpeek.ventures';
    const { founderDealWanted, founderHandoff, sendFounderDeal, fileFounderDeal, drainFounderDeals, removeFounderHandoffsByEmail, HELD_TTL_SECONDS, SITE_WAIT_MS, DOOR_WAIT_MS, DRAIN_LIMIT } = await import('../functions/_lib/founder-deal.mjs');
    const { WATCH_CRON } = await import('../functions/_lib/lead-watch.mjs');
    // Invented founder. Not a .test or example address: those are marked TEST and never filed.
    const ada = (extra = {}) => ({ email: 'ada@quillfern.co', name: 'Ada Lovelace', company: 'Quillfern', company_website: 'quillfern.co', city: 'Austin', description: 'We build things.', primary_customer: 'Bakeries', community_leverage: 'A bakers circle', lead_type: 'founder_apply', utm_source: 'x', ...extra });
    const go = (w, body = ada(), opts = {}) => submit(w, { host: V, body, ...opts });
    const mailOf = (w) => [...w.sent.cloudflare, ...w.sent.resend];
    const dealAlarms = (w) => alarmsIn(mailOf(w)).filter((m) => /founder_deal_/.test(m.subject) && String(m.to).includes('alarm-a@'));
    const held = (w) => [...w.kv.map.keys()].filter((k) => k.startsWith('founder:'));
    // Every alarm goes to each of the three alarm inboxes: count the first one's copy.
    const codesOf = (w) => dealAlarms(w).map((m) => /(founder_deal_[a-z]+)/.exec(m.subject)[1]);
    const PII = /Ada|Lovelace|Quillfern|quillfern|ada@/;
    // The :25 cron itself, as Cloudflare runs it: the drain sits beside the lead watch.
    const cron = async (w, at) => {
      const pending = [];
      const real = globalThis.fetch;
      globalThis.fetch = w.fetchStub;
      try {
        await worker.scheduled({ cron: WATCH_CRON, scheduledTime: at }, w.workerEnv, { waitUntil: (p) => pending.push(p) });
        await Promise.allSettled(pending);
      } finally { globalThis.fetch = real; }
    };
    const HOUR = 3600 * 1000;

    const w = world();
    const r = await go(w, ada({ lead_type: 'founder_pitch' }), { file: { bytes: PDF, name: 'Quillfern deck.pdf' } });
    const sent = w.wpos.calls[0];
    check('founder deal: a checked founder submission reaches West Peek OS once', r.status === 200 && w.wpos.calls.length === 1, `${r.status} ${w.wpos.calls.length}`);
    check('founder deal: what the door is told', sent?.form === 'founder_pitch' && sent.host === V && sent.lane === 'checked' && sent.test === false && /^[A-Za-z0-9_-]{8,80}$/.test(sent.submission_id) && !Number.isNaN(Date.parse(sent.received_at)), JSON.stringify({ ...sent, deck: undefined }));
    check('founder deal: only the answers the door reads leave the site', JSON.stringify(Object.keys(sent?.fields || {}).sort()) === JSON.stringify(['city', 'community_leverage', 'company', 'company_website', 'description', 'email', 'name', 'primary_customer']), Object.keys(sent?.fields || {}).join());
    check('founder deal: the deck goes with it, byte for byte', sent?.deck?.filename === 'Quillfern deck.pdf' && Buffer.from(sent.deck.content, 'base64').equals(Buffer.from(PDF)), sent?.deck?.filename);
    check('founder deal: nothing stays held once filed, and nothing alarms', held(w).length === 0 && dealAlarms(w).length === 0, `${held(w)} ${codesOf(w)}`);

    // Who is never filed. Each of these still answers as before.
    const no = [
      ['a TEST', world(), ada({ name: 'TEST Founder' }), {}],
      ['an example address', world(), ada({ email: 'founder@example.com' }), {}],
      ['the community site', world(), ada(), { host: 'joinwestpeek.com' }],
      ['another form', world(), ada({ lead_type: 'community_join' }), {}],
      ['an application that says nothing about the company', world(), ada({ description: '' }), {}],
      ['the unchecked lane (bot check down)', world({ siteverify: 'down' }), ada(), {}]
    ];
    for (const [what, world_, body, opts] of no) {
      const res = await submit(world_, { host: V, body, ...opts });
      check(`founder deal: never for ${what}`, res.status === 200 && world_.wpos.calls.length === 0 && held(world_).length === 0, `${res.status} ${world_.wpos.calls.length}`);
    }
    const yes = { site: 'ventures', leadType: 'founder_apply', lane: 'checked', isProbe: false, isTest: false, description: 'We sell X.' };
    check('founder deal: who is filed', founderDealWanted(yes) && founderDealWanted({ ...yes, leadType: 'founder_pitch' }));
    for (const [key, value] of [['site', 'productions'], ['leadType', 'lp_interest'], ['lane', 'unchecked'], ['lane', 'probe'], ['isProbe', true], ['isTest', true], ['site', 'community'], ['description', ''], ['description', '  '], ['description', undefined]]) {
      check(`founder deal: not when ${key} is ${value}`, founderDealWanted({ ...yes, [key]: value }) === false);
    }

    // The email failing does not lose the deal.
    const nomail = world({ cloudflare: 'down', resend: 'down' });
    const nm = await go(nomail);
    check('founder deal: filed even when both email channels fail', nm.status === 502 && nomail.wpos.calls.length === 1 && nomail.wpos.calls[0].delivered === false, `${nm.status} ${nomail.wpos.calls.length}`);

    // A hand-off that never answers: the page is answered long before the mailer gives up on West Peek OS
    // (DOOR_WAIT_MS), and the application is then held for the hourly retry.
    const slow = world();
    slow.wpos.mode = 'hangs';
    let tooLong;
    const s = await Promise.race([go(slow, ada(), { noWait: true }), new Promise((done) => { tooLong = setTimeout(() => done(null), DOOR_WAIT_MS / 2); })]);
    clearTimeout(tooLong);
    check('founder deal: the visitor is answered while West Peek OS never answers', s?.status === 200 && s.body.ok === true, s ? JSON.stringify(s.body) : 'the page waited on the hand-off');
    await Promise.all(s?.pending || []);
    check('founder deal: and the unanswered hand-off is held for the retry', held(slow).length === 1, `${held(slow)}`);
    const plain = await go(world({ mailer: 'nodeal' }));
    check('founder deal: the answer is the same whether or not it was handed over', plain.text === s.text && s.text === (await go(world())).text, plain.text);

    // West Peek OS down: kept, tried again every hour, one alarm a day, "fixed" when it gets through.
    const down = world();
    down.wpos.mode = 'down';
    const dr = await go(down, ada(), { file: { bytes: PDF } });
    check('founder deal: West Peek OS down, the visitor is not told', dr.status === 200 && dr.body.ok === true, `${dr.status}`);
    check('founder deal: and the hand-off is held, deck and all, for 30 days', held(down).length === 1 && JSON.parse(down.kv.map.get(held(down)[0])).deck?.content?.length > 0 && down.kv.opts.get(held(down)[0])?.expirationTtl === HELD_TTL_SECONDS && HELD_TTL_SECONDS === 30 * 86400, `${held(down)}`);
    check('founder deal: held is not yet an alarm', dealAlarms(down).length === 0, codesOf(down).join());
    const t0 = Date.now() + HOUR;
    await cron(down, t0);
    check('founder deal: still down an hour later, one alarm', codesOf(down).join() === 'founder_deal_waiting' && held(down).length === 1, `${codesOf(down)} ${held(down)}`);
    check('founder deal: the alarm names nobody', !PII.test(dealAlarms(down)[0]?.subject + dealAlarms(down)[0]?.text), dealAlarms(down)[0]?.text);
    await cron(down, t0 + HOUR);
    check('founder deal: not again within the day', dealAlarms(down).length === 1, `${dealAlarms(down).length}`);
    down.wpos.mode = 'filed';
    const before = down.wpos.calls.length;
    await cron(down, t0 + 2 * HOUR);
    check('founder deal: the next cron files the same hand-off', down.wpos.calls.length === before + 1 && down.wpos.calls.at(-1).submission_id === down.wpos.calls[0].submission_id && held(down).length === 0, `${down.wpos.calls.length - before} ${held(down)}`);
    check('founder deal: and says it is fixed', fixedIn(mailOf(down)).some((m) => /founder_deal_waiting/.test(m.subject)), fixedIn(mailOf(down)).map((m) => m.subject).join());
    const b = world();
    b.wpos.mode = 'busy';
    await go(b);
    check('founder deal: "busy, try later" keeps it held', held(b).length === 1 && dealAlarms(b).length === 0, `${held(b)}`);

    // Refused for good: somebody has to add it by hand, every time.
    const bad = world();
    bad.wpos.mode = 'refuses';
    await go(bad);
    await go(bad, ada({ email: 'bo@quillfern.co' }));
    check('founder deal: each refusal alarms, and nothing is left to retry', codesOf(bad).join() === 'founder_deal_refused,founder_deal_refused' && held(bad).length === 0, `${codesOf(bad)} ${held(bad)}`);
    check('founder deal: a refusal says why and when, never who', /reason no_company/.test(dealAlarms(bad)[0]?.text || '') && /received 2\d{3}-/.test(dealAlarms(bad)[0]?.text || '') && !PII.test(dealAlarms(bad).map((m) => m.subject + m.text).join()), dealAlarms(bad)[0]?.text);
    const later = world();
    later.wpos.mode = 'down';
    await go(later);
    later.wpos.mode = 'refuses';
    await cron(later, Date.now() + HOUR);
    check('founder deal: a refusal found by the cron alarms too', codesOf(later).join() === 'founder_deal_refused' && held(later).length === 0, `${codesOf(later)} ${held(later)}`);

    // A refusal is only dropped once somebody has been told.
    const mute = world();
    mute.wpos.mode = 'refuses';
    const row = founderHandoff({ submissionId: 'sub_1_refused0', host: V, form: 'founder_apply', fields: ada(), deck: null, delivered: true, receivedAt: '2026-12-28T00:00:00.000Z' });
    await fileFounderDeal(mute.workerEnv, row, { send: async () => ({ sent: 0 }) });
    check('founder deal: a refusal no alarm reached anyone about stays held', held(mute).length === 1, `${held(mute)}`);
    await drainFounderDeals(mute.workerEnv, { send: async () => ({ sent: 0 }) });
    check('founder deal: and stays held through a cron that could not tell anyone either', held(mute).length === 1, `${held(mute)}`);
    const told = [];
    await drainFounderDeals(mute.workerEnv, { send: async (m) => { told.push(m); return { sent: 1 }; } });
    check('founder deal: and goes once the alarm gets through', held(mute).length === 0 && told.some((m) => /founder_deal_refused/.test(m.subject)), `${held(mute)} ${told.map((m) => m.subject)}`);
    const nowhere = world({ kv: deadKV() });
    nowhere.wpos.mode = 'refuses';
    await go(nowhere);
    check('founder deal: refused with nowhere to keep it, the site alarms', codesOf(nowhere).includes('founder_deal_unsent'), codesOf(nowhere).join());

    // Nobody took it: the deployed Worker is old, or unreachable, or cannot keep it.
    for (const mailer of ['nodeal', 'old']) {
      const u = world({ mailer });
      const res = await go(u);
      check(`founder deal: mailer '${mailer}' cannot take it: the visitor is unaffected and it is alarmed`, res.status === 200 && codesOf(u).includes('founder_deal_unsent') && u.wpos.calls.length === 0, `${res.status} ${codesOf(u)}`);
    }
    const noBinding = world({ wpos: null });
    await go(noBinding);
    check('founder deal: no binding yet, it waits', held(noBinding).length === 1, `${held(noBinding)}`);
    const nokv = world({ kv: deadKV() });
    nokv.wpos.mode = 'down';
    await go(nokv);
    check('founder deal: cannot be held and cannot be filed is never "handed over"', codesOf(nokv).includes('founder_deal_unsent'), codesOf(nokv).join());
    const nokvUp = world({ kv: deadKV() });
    await go(nokvUp);
    check('founder deal: KV down but West Peek OS up still files', nokvUp.wpos.calls.length === 1 && !codesOf(nokvUp).includes('founder_deal_unsent'), `${nokvUp.wpos.calls.length} ${codesOf(nokvUp)}`);

    // The waits.
    const handoff = founderHandoff({ submissionId: 'sub_1_abcdefgh', host: V, form: 'founder_apply', fields: ada(), deck: null, delivered: true, receivedAt: '2026-12-28T00:00:00.000Z' });
    let asked = 0;
    const flaky = async () => { asked += 1; if (asked === 1) throw new TypeError('fetch failed'); return Response.json({ ok: true, status: 'filed' }); };
    check('founder deal: the site tries a second time', (await sendFounderDeal({}, handoff, { callMailer: flaky })) === 'ok' && asked === 2, `${asked}`);
    check('founder deal: a mailer that never answers is a failure', (await sendFounderDeal({}, handoff, { callMailer: () => new Promise(() => {}), waitMs: 10 })) === 'failed');
    check('founder deal: an answer that is not "ok" is a failure', (await sendFounderDeal({}, handoff, { callMailer: async () => Response.json({ ok: false, error: 'not_held' }, { status: 503 }) })) === 'failed');
    const hang = world();
    hang.wpos.mode = 'hangs';
    const hr = await fileFounderDeal(hang.workerEnv, handoff, { send: async () => {}, waitMs: 10 });
    check('founder deal: a West Peek OS that never answers is held', hr.ok === true && hr.status === 'queued' && held(hang).length === 1, JSON.stringify(hr));
    check('founder deal: two waits of the site, and the mailer under one of them, inside 30 s', SITE_WAIT_MS * 2 < 30000 && DOOR_WAIT_MS < SITE_WAIT_MS, `${SITE_WAIT_MS} ${DOOR_WAIT_MS}`);
    for (const wrong of [null, {}, { ...handoff, submission_id: 'x y' }, { ...handoff, form: 'community_join' }]) {
      const m = world();
      const res = await fileFounderDeal(m.workerEnv, wrong, { send: async () => {} });
      check(`founder deal: the mailer refuses a malformed hand-off (${JSON.stringify(wrong)?.slice(0, 40)})`, res.ok === false && res.status === 400 && m.wpos.calls.length === 0 && held(m).length === 0, JSON.stringify(res));
    }
    const stranger = await worker.fetch(new Request('https://forms-mailer.internal/founder-deal', { method: 'POST', body: JSON.stringify(handoff) }), world().workerEnv);
    check('founder deal: the mailer door needs the mailer secret', stranger.status === 401, `${stranger.status}`);

    // The queue: unreadable is never "clear", and a long queue is not "clear" after one pass.
    const sends = [];
    const send = async (m) => sends.push(m);
    const open = async () => { const q = world(); await q.kv.put('incident:founder_deal_waiting', JSON.stringify({ code: 'founder_deal_waiting', first_seen: 'x', count: 1, delivered: 0, lost: 1, last_alarm_at: 0 })); return q; };
    const unlisted = await open();
    unlisted.kv.list = async () => { throw new Error('KV list failed'); };
    const ur = await drainFounderDeals(unlisted.workerEnv, { send });
    check('founder deal: a queue that cannot be listed is a named stop, never "fixed"', ur.stop === 'FOUNDER_QUEUE_UNREADABLE' && sends.length === 0 && unlisted.kv.map.has('incident:founder_deal_waiting'), JSON.stringify(ur));
    const garbled = await open();
    await garbled.kv.put('founder:sub_1_garbled', '{not json');
    const gr = await drainFounderDeals(garbled.workerEnv, { send });
    check('founder deal: a held row that cannot be read is never "fixed"', gr.unread === 1 && sends.length === 0 && garbled.kv.map.has('incident:founder_deal_waiting'), JSON.stringify(gr));
    const long = await open();
    for (let i = 0; i < DRAIN_LIMIT + 1; i += 1) await long.kv.put(`founder:sub_1_long${String(i).padStart(3, '0')}`, JSON.stringify(handoff));
    const lr = await drainFounderDeals(long.workerEnv, { send });
    check('founder deal: one pass takes ten and does not say "fixed" with one left', lr.filed === DRAIN_LIMIT && held(long).length === 1 && sends.length === 0, `${JSON.stringify(lr)} ${sends.length}`);
    await drainFounderDeals(long.workerEnv, { send });
    check('founder deal: the next pass clears it and says so', held(long).length === 0 && sends.length === 1 && /Fixed: founder_deal_waiting/.test(sends[0].subject), sends.map((m) => m.subject).join());

    // A preview's hand-off raises no alarm, so one waiting behind a live one must not silence the live one.
    const mixed = world();
    mixed.wpos.mode = 'busy';
    await mixed.kv.put('founder:sub_1_livewait', JSON.stringify({ ...handoff, submission_id: 'sub_1_livewait', host: V }), { expiration: 1000 });
    await mixed.kv.put('founder:sub_1_prevwait', JSON.stringify({ ...handoff, submission_id: 'sub_1_prevwait', host: 'fix-x.west-peek-ventures.pages.dev.' }), { expiration: 2000 });
    const mixedSends = [];
    await drainFounderDeals(mixed.workerEnv, { send: async (m) => { mixedSends.push(m); return { sent: 1 }; } });
    check('founder deal: a preview waiting behind a live one leaves the live alarm in place', mixedSends.length === 1 && /founder_deal_waiting on westpeek\.ventures/.test(mixedSends[0].subject), mixedSends.map((m) => m.subject).join());
    mixed.wpos.file = async (row) => row.submission_id === 'sub_1_prevwait'
      ? { ok: false, retry: true, reason: 'busy' }
      : { ok: true, outcome: 'filed' };
    await drainFounderDeals(mixed.workerEnv, { send: async (m) => { mixedSends.push(m); return { sent: 1 }; } });
    check('founder deal: live recovery is reported while the preview is still waiting', held(mixed).length === 1 && mixedSends.length === 2 && /Fixed: founder_deal_waiting/.test(mixedSends[1].subject), mixedSends.map((m) => m.subject).join());

    // Stuck rows never keep the others from a try: oldest first, then on from where the last hour stopped.
    // Ten old rows stay busy and sort LAST by name; a newer one sorts first. The list comes four keys at a time.
    const many = world();
    const tried = [];
    many.wpos.file = async (h) => { tried.push(h.submission_id); return h.submission_id.startsWith('zz_stuck') ? { ok: false, retry: true, reason: 'busy' } : { ok: true, outcome: 'filed' }; };
    for (let i = 0; i < DRAIN_LIMIT; i += 1) await many.kv.put(`founder:zz_stuck_${i}`, JSON.stringify({ ...handoff, submission_id: `zz_stuck_${i}` }), { expiration: 1000 + i });
    await many.kv.put('founder:aa_newer_one', JSON.stringify({ ...handoff, submission_id: 'aa_newer_one' }), { expiration: 5000 });
    const listAll = many.kv.list;
    many.kv.list = async ({ prefix, cursor }) => {
      const all = (await listAll({ prefix })).keys;
      if (prefix !== 'founder:') return { keys: all, list_complete: true };
      const from = Number(cursor || 0);
      return from + 4 < all.length ? { keys: all.slice(from, from + 4), list_complete: false, cursor: String(from + 4) } : { keys: all.slice(from), list_complete: true };
    };
    const eleventh = Math.ceil(Date.now() / (HOUR * 11)) * HOUR * 11; // an hour whose pass starts at the oldest
    await drainFounderDeals(many.workerEnv, { send: async () => {}, now: eleventh });
    check('founder deal: a pass takes the oldest ten first, over every page of the list', tried.length === DRAIN_LIMIT && tried.every((id, i) => id === `zz_stuck_${i}`), tried.join());
    await drainFounderDeals(many.workerEnv, { send: async () => {}, now: eleventh + HOUR });
    check('founder deal: ten stuck rows do not starve the next one', tried.includes('aa_newer_one') && !many.kv.map.has('founder:aa_newer_one'), tried.join());

    // An entry with a deck is never held, but one the spam read calls spam stays out of Deal flow: still emailed,
    // the email saying so. A reader that is down, throws or is not there never counts as spam.
    const reads = (verdict) => ({ run: async () => { if (verdict instanceof Error) throw verdict; return { response: { verdict, confidence: 0.97, reason: 'r' } }; } });
    const spamRows = (w) => [...w.kv.map.keys()].filter((k) => k.startsWith('held:'));
    const leadText = (w) => String(allLeads(w)[0]?.text || '');
    const deck = { file: { bytes: PDF } };
    const junk = world({ ai: reads('spam') });
    const jr = await go(junk, ada(), deck);
    check('spam deck: emailed with its PDF, never held', jr.status === 200 && jr.body.deck === 'attached' && allLeads(junk)[0]?.attachments?.length === 1 && spamRows(junk).length === 0, `${jr.status} ${spamRows(junk)}`);
    check('spam deck: not handed to Deal flow, and the email says so', junk.wpos.calls.length === 0 && held(junk).length === 0 && leadText(junk).includes('NOT added to Deal flow (the spam read'), `${junk.wpos.calls.length} ${leadText(junk).slice(-300)}`);
    for (const [what, ai] of [['a reader that calls it real', reads('real')], ['a reader that throws', reads(new Error('AI 503'))], ['no reader at all', null]]) {
      const good = world({ ai });
      const gr2 = await go(good, ada(), deck);
      check(`deck with ${what}: emailed and handed to Deal flow, with no warning line`, gr2.status === 200 && allLeads(good).length >= 1 && good.wpos.calls.length === 1 && !leadText(good).includes('NOT added to Deal flow'), `${gr2.status} ${good.wpos.calls.length}`);
    }
    for (const [what, answer] of [['the spam read unreachable', () => { throw new Error('service binding down'); }], ['a mailer with no spam read', async () => Response.json({ ok: false, error: 'not found' }, { status: 404 })]]) {
      const down = world({ ai: reads('spam') });
      const passOn = down.pagesEnv.FORMS_MAILER.fetch;
      down.pagesEnv.FORMS_MAILER.fetch = (u, init) => (new URL(u).pathname === '/screen' ? answer() : passOn(u, init));
      const dr = await go(down, ada(), deck);
      check(`deck with ${what}: emailed and handed to Deal flow, never counted as spam`, dr.status === 200 && allLeads(down).length >= 1 && down.wpos.calls.length === 1 && !leadText(down).includes('NOT added to Deal flow'), `${dr.status} ${down.wpos.calls.length}`);
    }
    // Bot check down: a founder's email says it is not in Deal flow; other entries and TEST say nothing.
    const blocked = world({ siteverify: 'down' });
    await go(blocked, ada());
    check('unchecked founder: the email says it is NOT in Deal flow', blocked.wpos.calls.length === 0 && leadText(blocked).includes('NOT added to Deal flow (the bot check could not run)'), leadText(blocked).slice(-300));
    for (const [what, body, host] of [['a TEST', ada({ name: 'TEST Founder' }), V], ['another form', ada({ lead_type: 'community_join' }), V], ['the community site', ada(), 'joinwestpeek.com']]) {
      const other = world({ siteverify: 'down' });
      const res = await submit(other, { host, body });
      check(`unchecked ${what}: no Deal flow line`, res.status === 200 && allLeads(other).length >= 1 && !leadText(other).includes('Deal flow'), `${res.status} ${leadText(other).slice(-200)}`);
    }

    // "Delete my info": an application still waiting here, deck and all, goes too.
    const queue = world();
    const put = (id, fields) => queue.kv.put(`founder:${id}`, JSON.stringify({ submission_id: id, fields, deck: { filename: 'd.pdf', content: 'eA==' } }));
    await put('sub_mine_one', { email: 'Ada@Quillfern.co', name: 'Ada' });
    await put('sub_mine_two', { email: 'ada@quillfern.co', name: 'Ada' });
    await put('sub_longer', { email: 'nada@quillfern.co', description: 'x' });
    await put('sub_mentions', { email: 'bo@other.co', community_leverage: 'Ask ada@quillfern.co about us.' });
    await queue.kv.put('founder:sub_garbled', '{not json');
    await queue.kv.put('watch:lead:ada@quillfern.co', 'keep');
    const storeFor = (kv) => ({ list: async (p) => [...kv.map.keys()].filter((k) => k.startsWith(p)).sort(), get: async (k) => kv.map.get(k), delete: async (k) => { kv.map.delete(k); } });
    const looked = await removeFounderHandoffsByEmail(storeFor(queue.kv), 'ada@quillfern.co', { dryRun: true });
    check('delete my info: a dry run names the waiting applications and removes none', looked.matched.length === 2 && looked.removed.length === 0 && held(queue).length === 5, JSON.stringify(looked));
    const gone = await removeFounderHandoffsByEmail(storeFor(queue.kv), 'ADA@quillfern.co');
    check('delete my info: that person\'s waiting applications go, deck and all', gone.removed.join() === 'founder:sub_mine_one,founder:sub_mine_two', JSON.stringify(gone));
    check('delete my info: another address and another person\'s application that mentions it stay, the mention named', held(queue).join() === 'founder:sub_longer,founder:sub_mentions,founder:sub_garbled' && gone.mentions.join() === 'founder:sub_mentions' && queue.kv.map.has('watch:lead:ada@quillfern.co'), `${held(queue)} ${gone.mentions}`);
    check('delete my info: a row that cannot be read is named, never skipped quietly', gone.unreadable.join() === 'founder:sub_garbled' && gone.scanned === 5, JSON.stringify(gone));
    const said = (p) => p.then(() => 'ok', (e) => `threw ${e.message}`);
    const noList = await said(removeFounderHandoffsByEmail({ list: async () => { throw new Error('KV list 500'); } }, 'ada@quillfern.co'));
    const noDelete = await said(removeFounderHandoffsByEmail({ list: async () => ['founder:x'], get: async () => JSON.stringify({ fields: { email: 'ada@quillfern.co' } }), delete: async () => { throw new Error('KV delete 500'); } }, 'ada@quillfern.co'));
    const part = await said(removeFounderHandoffsByEmail(storeFor(queue.kv), 'ada'));
    check('delete my info: a failed list or delete throws, and part of an address removes nothing', noList === 'threw KV list 500' && noDelete === 'threw KV delete 500' && part.startsWith('threw') && held(queue).length === 3, `${noList} | ${noDelete} | ${part}`);
  }
  // 40. A notice Gmail will not take for bot mail (29 Dec 2026: real ones sat in Spam with SPF, DKIM
  //     and DMARC passing): the subject says who it is from, and the same words go as HTML too.
  {
    const unescaped = (h) => String(h || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    const notice = async (body, opts = {}) => {
      const w = world(opts.world);
      const r = await submit(w, { host: opts.host || 'joinwestpeek.com', headers: opts.headers || {}, body: { email: 'dana@harborfund.invalid', lead_type: 'community_join', ...body } });
      return { w, r, m: allLeads(w)[0] || {} };
    };

    for (const [lane, down] of [['cloudflare', {}], ['resend', { cloudflare: 'down' }]]) {
      const { m } = await notice({ name: "Dana O'Reyes", organization: 'Harbor & Fund', message: 'We build <b>tools</b>.' }, { world: down });
      check(`notice (${lane}): subject says who it is from`, m.subject === "New enquiry from joinwestpeek.com: Dana O'Reyes, Harbor & Fund", m.subject);
      check(`notice (${lane}): goes as HTML too, with the same words`, /^<!doctype html>/.test(m.html || '') && unescaped(m.html).includes(m.text) && unescaped(m.html).includes(m.subject), String(m.html).slice(0, 200));
      check(`notice (${lane}): visitor markup is shown, never rendered`, (m.html || '').includes('We build &lt;b&gt;tools&lt;/b&gt;.') && !(m.html || '').includes('<b>tools'), m.html);
      check(`notice (${lane}): fits a phone and stays readable in dark mode`, /<meta name="viewport" content="width=device-width/.test(m.html || '') && /<meta name="color-scheme" content="light dark">/.test(m.html || ''), String(m.html).slice(0, 300));
      check(`notice (${lane}): text part still ends where the backfill cuts it`, /\n\nSubmitted from: https:\/\/joinwestpeek\.com\/api\/lead$/.test(m.text || ''), m.text);
    }

    // The subject carries a visitor's name and company into <title> and <h1>: both escape it.
    const hostile = noticeHtml('A </title><script>x</script> B', 'body');
    check('notice: markup in the subject is shown, never rendered', !hostile.includes('<script>') && hostile.split('A &lt;/title&gt;&lt;script&gt;x&lt;/script&gt; B').length === 3, hostile);

    const links = await notice({ name: 'Win at https://spam.example', company: 'spam.example' });
    check('notice: a link is never put in the subject', links.m.subject === 'New enquiry from joinwestpeek.com', links.m.subject);
    const same = await notice({ name: 'Acme', company: 'Acme' });
    check('notice: the same word twice is said once', same.m.subject === 'New enquiry from joinwestpeek.com: Acme', same.m.subject);
    for (const word of ['probe', 'Ignore', 'New inquiry', 'tests']) {
      const sorted = await notice({ name: `Dana ${word}`, organization: 'Harbor Fund' });
      check(`notice: "${word}" never reaches the subject the inbox filters read`, sorted.m.subject === 'New enquiry from joinwestpeek.com: Harbor Fund', sorted.m.subject);
    }
    const marked = await notice({ name: 'TEST Dana', organization: 'West Peek' });
    check('notice: a marked test is TEST once, then the company', marked.m.subject === 'TEST: New enquiry from joinwestpeek.com: West Peek', marked.m.subject);
    const probe = await notice({ email: 'os@joinwestpeek.com', name: 'Dana Reyes', lead_type: 'probe' }, { headers: { 'x-wp-forms-probe': await signProbe('probe-secret', 'joinwestpeek.com') } });
    check('notice: a probe keeps its own exact subject', probe.m.subject === '[probe] New enquiry from joinwestpeek.com', probe.m.subject);
  }


  // 41. Previews raise no alarm and no "fixed" email (29 Dec 2026); the live hosts are unchanged.
  {
    const DOTTED_PREVIEW = 'fix-x.west-peek-ventures.pages.dev.';
    const PREVIEWS = ['work-wpc.west-peek-community.pages.dev', 'fix-x.west-peek-ventures.pages.dev', 'abc123.west-peek-productions.pages.dev', 'fix-x.join-west-peek-main.pages.dev', DOTTED_PREVIEW];
    const LIVE = ['joinwestpeek.com', 'westpeek.ventures', 'westpeekproductions.com', 'west-peek-community.pages.dev'];
    const mails = (w) => [...alarmsIn(w.sent.cloudflare), ...alarmsIn(w.sent.resend), ...fixedIn(w.sent.cloudflare), ...fixedIn(w.sent.resend)];
    const noDoor = { WP_NETWORK_OS_INTAKE_URL: '' };
    const realFetch = globalThis.fetch;
    // Straight to the Worker's /report, as a preview copy built before this change does.
    const report = async (w, outcome) => {
      globalThis.fetch = w.fetchStub;
      try { await worker.fetch(new Request('https://mailer.test/report', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forms-mailer-secret': 'mailer-secret' }, body: JSON.stringify(outcome) }), w.workerEnv); } finally { globalThis.fetch = realFetch; }
    };
    const broken = (host) => ({ host, form: 'community_join', delivered: true, delivered_by: 'resend', channels: { cloudflare: 'failed' }, sheet: 'not_configured' });
    const works = (host) => ({ host, form: 'community_join', delivered: true, delivered_by: 'cloudflare', channels: { cloudflare: 'ok' }, sheet: 'ok' });
    for (const host of PREVIEWS) {
      const w = world({ cloudflare: 'down', pages: noDoor });
      const r = await submit(w, { host, body: { email: 'founder@example.test', name: 'TEST Founder', lead_type: 'community_join' } });
      await report(w, broken(host));
      check(`preview ${host}: the entry is still delivered, with no alarm and no incident`, r.status === 200 && mails(w).length === 0 && ![...w.kv.map.keys()].some((k) => k.startsWith('incident:')), `${r.status} ${mails(w).length}`);
      // A live incident is open; a preview working does not close it.
      await report(w, broken('joinwestpeek.com'));
      const before = mails(w).length;
      await report(w, works(host));
      check(`preview ${host}: sends no "fixed" and leaves the live incident open`, mails(w).length === before && w.kv.map.has('incident:sheet_not_configured'));
    }
    for (const host of LIVE) {
      const w = world({ cloudflare: 'up' });
      await report(w, broken(host));
      const alarmed = mails(w).length;
      await report(w, works(host));
      check(`live ${host}: alarms and then says fixed, to all three`, alarmed === 6 && mails(w).length === 12, `${alarmed} ${mails(w).length}`);
    }
    // The direct Resend path, used when the Worker cannot be reached.
    for (const [host, want] of [[PREVIEWS[0], 0], [DOTTED_PREVIEW, 0], ['joinwestpeek.com', 9]]) {
      const w = world();
      globalThis.fetch = w.fetchStub;
      try { await lead.reportOutcome({ ...w.pagesEnv, FORMS_MAILER: undefined }, broken(host)); } finally { globalThis.fetch = realFetch; }
      // cloudflare_failed, sheet_not_configured and mailer_unreachable, three addresses each.
      check(`mailer unreachable, ${host}: ${want ? 'alarms directly' : 'sends nothing'}`, mails(w).length === want, `${mails(w).length}`);
    }

    // Founder notes deliberately use note_host to avoid adding a lead-watch ledger row.
    const note = (note_host, founder_note) => ({ note_host, form: 'founder_apply', founder_note });
    const noteKey = 'incident:founder_note_failed';
    const notes = world();
    await report(notes, note(PREVIEWS[1], 'failed'));
    check('preview founder note failure opens no incident and sends no alarm', !notes.kv.map.has(noteKey) && mails(notes).length === 0);
    await report(notes, note(DOTTED_PREVIEW, 'failed'));
    check('preview founder note failure with a trailing dot opens no incident and sends no alarm', !notes.kv.map.has(noteKey) && mails(notes).length === 0);
    await report(notes, note('westpeek.ventures', 'failed'));
    check('live founder note failure sends an alarm to all three', notes.kv.map.has(noteKey) && mails(notes).length === 3);
    await report(notes, note(DOTTED_PREVIEW, 'ok'));
    check('preview founder note success leaves the live incident open and sends no Fixed', notes.kv.map.has(noteKey) && mails(notes).length === 3);
    await report(notes, note('westpeek.ventures', 'ok'));
    check('live founder note success clears the incident and sends Fixed to all three', !notes.kv.map.has(noteKey) && mails(notes).length === 6);
    check('founder note outcomes never add a lead-watch ledger row', ![...notes.kv.map.keys()].some((key) => key.startsWith('watch:lead:')));

    const directNotes = world();
    globalThis.fetch = directNotes.fetchStub;
    try {
      const noMailer = { ...directNotes.pagesEnv, FORMS_MAILER: undefined };
      const preview = await lead.reportOutcome(noMailer, note(PREVIEWS[1], 'failed'));
      check('preview founder note failure stops before direct Resend fallback', preview === 'preview_logged' && mails(directNotes).length === 0);
      const live = await lead.reportOutcome(noMailer, note('westpeek.ventures', 'failed'));
      check('live founder note failure uses direct Resend fallback', live === 'alarmed_direct' && mails(directNotes).length === 6, `${live} ${mails(directNotes).length}`);
    } finally { globalThis.fetch = realFetch; }
  }
} finally {
  console.error = quiet;
  console.log = loud;
}

if (cases === 0) {
  console.error('test_lead_delivery: NAMED_STOP=ZERO_CASES');
  process.exit(1);
}
if (failures.length) {
  console.error(`test_lead_delivery FAIL (${failures.length}/${cases}) against ${handlerPath}`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`test_lead_delivery PASS (${cases} checks)`);
