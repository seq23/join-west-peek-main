#!/usr/bin/env node
/**
 * The westpeek.ventures site as a browser meets it, run locally for the forms e2e (scripts/e2e/forms.spec.mjs).
 *
 * Serves dist/ventures and answers /api/lead with the REAL handler (functions/api/lead.js) and the
 * REAL forms-mailer Worker behind it. Only the outside world is stubbed: the Cloudflare email
 * binding, Resend, Turnstile siteverify and the Network OS contacts door. Nothing leaves the machine
 * except the browser's own load of the Turnstile widget (its always-pass TEST site key).
 *
 * The handler sees every request as https://westpeek.ventures/api/lead (the browser's own origin is
 * mapped to it), so the ventures rules run as in production: the sheet write, the caps, the TEST
 * routing. A foreign Origin stays foreign.
 *
 * Test-only doors (never in the site):
 *   POST /__e2e/mode     {"sheet":"up|down|slow","mail":"up|down","leadDelayMs":0}
 *   GET  /__e2e/records?email=<address>   how many lead emails, founder notes, sheet rows and alarms carry it
 *   POST /__e2e/reset
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
import worker from '../../workers/forms-mailer/src/index.js';
import { NOTE_SUBJECT } from '../../functions/_lib/founder-note.mjs';

const ROOT = resolve('dist/ventures');
const PORT = Number(process.env.E2E_PORT || 4317);
const SITE = 'westpeek.ventures';
const lead = await import(pathToFileURL(resolve('functions/api/lead.js')).href);

export const LOCAL_TEST_TO = 'owner-test@example.test';
const state = { mode: { sheet: 'up', mail: 'up', leadDelayMs: 0 }, emails: [], notes: [], sheet: [], alarms: [], pending: [] };

function memKV() {
  const m = new Map();
  return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } };
}
const kv = memKV();
const ALARM_TO = 'alarm@example.test';
const workerEnv = {
  FORMS_MAILER_SECRET: 'e2e-mailer-secret',
  FORMS_ALARM_TO: ALARM_TO,
  FORMS_PROBE_SECRET: 'e2e-probe-secret',
  RESEND_API_KEY: 're_e2e',
  EMAIL_FROM: 'West Peek <hello@example.test>',
  ALARMS: kv,
  EMAIL: {
    send: async (msg) => {
      if (state.mode.mail !== 'up') throw new Error('internal error sending email');
      record(msg);
      return { messageId: 'e2e' };
    }
  }
};
function record(msg) {
  const raw = JSON.stringify(msg);
  // A "Fixed" notice closes an earlier incident; it is not a new alarm.
  if (/\[West Peek forms\] Fixed/.test(raw)) return;
  if (raw.includes(ALARM_TO) || /\[West Peek forms\]/.test(raw)) state.alarms.push(raw);
  // The founder's "it arrived" note goes to the sender's own address: counted apart from the lead.
  else if (String(msg.subject).endsWith(NOTE_SUBJECT)) state.notes.push(msg);
  else state.emails.push(raw);
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.resend.com/')) {
    if (state.mode.mail !== 'up') return new Response('{"message":"down"}', { status: 500 });
    record(JSON.parse(init.body));
    return Response.json({ id: 'e2e' });
  }
  if (u.startsWith('https://challenges.cloudflare.com/turnstile/v0/siteverify')) {
    const token = new URLSearchParams(init.body).get('response');
    return Response.json(token ? { success: true, hostname: SITE } : { success: false, 'error-codes': ['missing-input-response'] });
  }
  if (u.startsWith('https://intake.e2e.test/')) {
    if (state.mode.sheet === 'down') return Response.json({ ok: false, error_code: 'SHEETS_UNAVAILABLE' }, { status: 503 });
    if (state.mode.sheet === 'slow') await new Promise((r) => setTimeout(r, 12000));
    state.sheet.push(JSON.parse(init.body));
    return Response.json({ ok: true, contact_id: 'c1', result: 'created' });
  }
  return realFetch(url, init);
};

const pagesEnv = {
  RESEND_API_KEY: 're_e2e',
  EMAIL_FROM: 'West Peek <hello@example.test>',
  LEAD_TO: 'leads@example.test',
  LEAD_TEST_TO: LOCAL_TEST_TO,
  FORMS_MAILER_SECRET: 'e2e-mailer-secret',
  FORMS_PROBE_SECRET: 'e2e-probe-secret',
  FORMS_ALARM_TO: ALARM_TO,
  FORMS_MAILER: { fetch: (u, init) => worker.fetch(new Request(u, init), workerEnv) },
  // Cloudflare's always-pass TEST site key for the widget; siteverify is stubbed above.
  TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
  TURNSTILE_SECRET_KEY: '0x4AAAAAAA-e2e-local',
  WP_NETWORK_OS_INTAKE_URL: 'https://intake.e2e.test/api/intake/site-form',
  WP_NETWORK_OS_INTAKE_SECRET: 'e2e-intake-secret'
};

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain', '.ico': 'image/x-icon' };

async function staticFile(pathname) {
  const clean = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  for (const p of [clean, `${clean}.html`, join(clean, 'index.html')]) {
    const file = join(ROOT, p);
    if (!file.startsWith(ROOT)) return null;
    try { return { body: await readFile(file), type: TYPES[extname(file)] || 'application/octet-stream' }; } catch { /* next */ }
  }
  return null;
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

let ip = 1;
async function handleLead(req, res, local) {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  // The browser's own origin is the site's origin; anything else stays as it came.
  for (const h of ['origin', 'referer']) {
    const v = headers.get(h);
    if (v && v.startsWith(local)) headers.set(h, `https://${SITE}${v.slice(local.length)}`);
  }
  headers.set('cf-connecting-ip', `198.51.100.${(ip++ % 250) + 1}`);
  const body = req.method === 'POST' ? await readBody(req) : undefined;
  const request = new Request(`https://${SITE}/api/lead`, { method: req.method, headers, body });
  if (state.mode.leadDelayMs) await new Promise((r) => setTimeout(r, state.mode.leadDelayMs));
  const handler = req.method === 'POST' ? lead.onRequestPost : lead.onRequestGet;
  const response = await handler({ request, env: pagesEnv, waitUntil: (p) => state.pending.push(p) });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

const server = createServer(async (req, res) => {
  try {
    const local = `http://${req.headers.host}`;
    const url = new URL(req.url, local);
    if (url.pathname === '/__e2e/mode' && req.method === 'POST') {
      Object.assign(state.mode, JSON.parse(String(await readBody(req)) || '{}'));
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(state.mode));
    }
    if (url.pathname === '/__e2e/reset' && req.method === 'POST') {
      await Promise.allSettled(state.pending.splice(0));
      workerEnv.ALARMS = memKV(); // each case starts with no open incident
      Object.assign(state, { mode: { sheet: 'up', mail: 'up', leadDelayMs: 0 }, emails: [], notes: [], sheet: [], alarms: [] });
      res.writeHead(200);
      return res.end('{}');
    }
    if (url.pathname === '/__e2e/records') {
      await Promise.allSettled(state.pending.splice(0));
      const email = String(url.searchParams.get('email') || '').toLowerCase();
      const has = (raw) => raw.toLowerCase().includes(email);
      const out = {
        leads: state.emails.filter(has).length,
        leads_to_test_inbox: state.emails.filter((r) => has(r) && r.includes(LOCAL_TEST_TO) && !r.includes('leads@example.test')).length,
        // Every note here is to one of our own TEST addresses, so its subject says TEST.
        notes: state.notes.filter((m) => [].concat(m.to).join(',').toLowerCase() === email && m.subject === `TEST: ${NOTE_SUBJECT}`).length,
        sheet: state.sheet.filter((r) => String(r.email || '').toLowerCase() === email).length,
        decks: state.emails.filter((r) => has(r) && r.includes('TEST-deck.pdf')).length,
        // An alarm never carries the person's address, so every alarm since the last reset counts.
        alarms: state.alarms.map((r) => (r.match(/sheet_failed|sheet_not_configured|handler_crashed|[a-z_]+_failed/) || ['alarm'])[0])
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(out));
    }
    if (url.pathname === '/api/lead') return await handleLead(req, res, local);
    const file = await staticFile(url.pathname);
    if (!file) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': file.type });
    res.end(file.body);
  } catch (err) {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end(`e2e server error: ${err && err.message}`);
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`e2e ventures site on http://127.0.0.1:${PORT}`));
