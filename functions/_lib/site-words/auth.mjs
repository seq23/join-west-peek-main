/**
 * Site words + photos: sign-in by an emailed code only (no password, no Google).
 *
 * - Who may sign in: EDITOR_ALLOWED_EMAILS (a Pages secret, comma-separated; never in this public repo).
 *   Missing or empty → nobody (fail closed).
 * - A code is 6 digits, lasts 10 minutes, works once, 5 wrong tries lock it. A code belongs to the
 *   browser that asked for it (the __Host-wpsw-dev cookie, a random token): it can only be typed there,
 *   and only that browser's newer code retires it. So a stranger who knows an editor's address can
 *   neither retire the editor's code nor burn its tries; their own codes go to the editor's inbox,
 *   where they are useless to them.
 * - The reply to "send me a code" is the same for every address, allowed or not, comes back before any
 *   mail is sent (the mail goes in waitUntil, so the time taken says nothing either), and every address
 *   is counted against the same limits: 5 codes an hour per address and browser, 10 an hour per
 *   connection, 30 a day per address and 200 a day per site. The two daily caps (which bound guessing)
 *   do not count, and do not apply to, a browser that has signed in to that address before: a stranger
 *   who uses them up cannot lock out an editor on their own phone or laptop.
 * - A code email that fails is an alarm (lead-delivery incidents editor_code_failed /
 *   editor_code_not_configured, the same alarm path as the forms), never only a log line.
 * - Only keyed hashes (SITE_WORDS_KEY) of the address, the code, the browser token and the connection
 *   are stored for codes.
 * - Sessions are D1 rows (only the cookie's hash is kept), tied to the host they were made on, revocable,
 *   cookie __Host-wpsw: HttpOnly, Secure, SameSite=Lax. Every write carries the session's CSRF token and
 *   a same-origin Origin header.
 * - Preview only: EDITOR_TEST_EMAIL signs in with a code that is never emailed; the e2e reads it with
 *   EDITOR_TEST_KEY. Only where isPreviewHost() holds: localhost, or a pages.dev preview whose
 *   environment carries EDITOR_TEST_ON="on" (set on the preview environment only).
 */
import { sendViaCloudflare, sendViaResend, reportOutcome } from '../../api/lead.js';
import { dbOf, ensureSchema } from './store.mjs';
import { isPreviewHost } from './config.mjs';

export const COOKIE = '__Host-wpsw';
/** The browser token a code is bound to (random; only its keyed hash is stored). */
export const DEVICE_COOKIE = '__Host-wpsw-dev';
const DEVICE_DAYS = 400;
export const CODE_MINUTES = 10;
export const CODE_MAX_TRIES = 5;
export const SESSION_DAYS = 7;
const PER_EMAIL_DEVICE_HOUR = 5;
const PER_EMAIL_DAY = 30;
const PER_IP_HOUR = 10;
const PER_SITE_DAY = 200;
const SIGNIN_TRIES_PER_IP_HOUR = 20;
const HOUR = 3600000;
const enc = new TextEncoder();

export const normalEmail = (e) => String(e ?? '').trim().toLowerCase().slice(0, 200);
const b64url = (bytes) => { let s = ''; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
export const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export async function sha256b64(text) { return b64url(await crypto.subtle.digest('SHA-256', enc.encode(String(text)))); }
export function sameText(a, b) {
  const x = enc.encode(String(a)); const y = enc.encode(String(b));
  if (x.length !== y.length) return false;
  let d = 0; for (let i = 0; i < x.length; i += 1) d |= x[i] ^ y[i];
  return d === 0;
}

/** The store and the key are present (else the editor answers "not set up", never signs anyone in). */
export function authReady(env) {
  return Boolean(dbOf(env) && String(env?.SITE_WORDS_KEY || '').length >= 32);
}
export function allowedEmails(env) {
  return String(env?.EDITOR_ALLOWED_EMAILS || '').split(/[,\s]+/).map(normalEmail).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
}
/** The preview-only test identity, or null on a production host or when unset. */
export function testEmail(env, hostname) {
  if (!isPreviewHost(hostname, env)) return null;
  const e = normalEmail(env?.EDITOR_TEST_EMAIL);
  return e && String(env?.EDITOR_TEST_KEY || '').length >= 24 ? e : null;
}
export function mayEdit(env, hostname, email) {
  const e = normalEmail(email);
  if (!e) return false;
  return allowedEmails(env).includes(e) || (testEmail(env, hostname) === e);
}

async function keyed(env, label, value) {
  const key = await crypto.subtle.importKey('raw', enc.encode(String(env.SITE_WORDS_KEY)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(`${label}:${value}`)));
}
function sixDigits() {
  const buf = new Uint32Array(1);
  for (;;) { crypto.getRandomValues(buf); if (buf[0] < 4294000000) return String(buf[0] % 1000000).padStart(6, '0'); }
}
const ipOf = (request) => request.headers.get('cf-connecting-ip') || '';

export function codeMail(code, { site, preview }) {
  const where = site === 'productions' ? 'westpeekproductions.com' : 'joinwestpeek.com';
  return {
    subject: `${preview ? 'TEST — ' : ''}Your code to edit ${where}: ${code}`,
    text: [
      ...(preview ? ['TEST: this code is for a preview of the editor, not the live site.', ''] : []),
      `Your code is ${code}`, '',
      `Type it on the sign-in screen to edit the words and photos on ${where}. It works once, for ${CODE_MINUTES} minutes.`, '',
      'If you did not ask for this, ignore this email. Nobody can sign in without the code.', '',
      'West Peek'
    ].join('\n')
  };
}

/** The browser token from the request, or a new one (then `cookie` must be set on the reply). */
function deviceOf(request) {
  const have = cookieValue(request, DEVICE_COOKIE);
  if (/^[A-Za-z0-9_-]{32,64}$/.test(have)) return { token: have, cookie: null };
  const token = randomToken(32);
  return { token, cookie: `${DEVICE_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DEVICE_DAYS * 86400}` };
}

/**
 * "Send me a code". Resolves to { reply: 'sent' | 'too_many', cookie, done } — the same for an address
 * that may edit and one that may not (counted the same way, so the limit says nothing either), and
 * before any mail is sent. `cookie` (the browser token, when the browser had none) goes on the reply.
 * `done` is the mail task: the caller hands it to waitUntil. It resolves to 'cloudflare' | 'resend' |
 * 'failed' | 'not_configured' | 'test' | 'not_allowed' | 'limited', for logs and tests only.
 */
export async function requestCode(env, request, { email, site }, now = Date.now()) {
  const db = dbOf(env);
  await ensureSchema(db);
  const url = new URL(request.url);
  const addr = normalEmail(email);
  const device = deviceOf(request);
  const emailHash = await keyed(env, 'sw-email', addr);
  const devHash = (await keyed(env, 'sw-dev', device.token)).slice(0, 22);
  const ipHash = (await keyed(env, 'sw-ip', ipOf(request) || 'none')).slice(0, 22);
  await db.prepare('DELETE FROM sw_code WHERE created_at < ?').bind(now - 2 * 86400000).run();
  await db.prepare('DELETE FROM sw_trusted WHERE at < ?').bind(now - DEVICE_DAYS * 86400000).run();
  const c = await db.prepare(`SELECT
      (SELECT COUNT(*) FROM sw_code WHERE email_hash = ? AND dev_hash = ? AND created_at > ?) AS mine,
      (SELECT COUNT(*) FROM sw_code WHERE ip_hash = ? AND created_at > ?) AS conn,
      (SELECT COUNT(*) FROM sw_code WHERE email_hash = ? AND created_at > ? AND trusted = 0) AS addr_day,
      (SELECT COUNT(*) FROM sw_code WHERE site = ? AND created_at > ? AND trusted = 0) AS daily,
      (SELECT COUNT(*) FROM sw_trusted WHERE email_hash = ? AND dev_hash = ?) AS known`)
    .bind(emailHash, devHash, now - HOUR, ipHash, now - HOUR, emailHash, now - 86400000, site, now - 86400000, emailHash, devHash).first();
  const known = Number(c?.known) > 0;
  const over = Number(c?.mine) >= PER_EMAIL_DEVICE_HOUR || Number(c?.conn) >= PER_IP_HOUR
    || (!known && (Number(c?.addr_day) >= PER_EMAIL_DAY || Number(c?.daily) >= PER_SITE_DAY));
  if (over) return { reply: 'too_many', cookie: device.cookie, done: Promise.resolve('limited') };
  const allowed = mayEdit(env, url.hostname, addr);
  // An address that may not edit gets a row too (a code nobody is ever sent), so it is limited the same.
  const code = sixDigits();
  // Only this browser's own older code for this address is retired; other browsers' codes are untouched.
  await db.prepare('UPDATE sw_code SET used_at = ? WHERE email_hash = ? AND dev_hash = ? AND used_at IS NULL').bind(now, emailHash, devHash).run();
  await db.prepare('INSERT INTO sw_code (email_hash, site, code_hash, ip_hash, dev_hash, trusted, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(emailHash, site, await keyed(env, `sw-code:${emailHash}`, code), ipHash, devHash, known ? 1 : 0, now, now + CODE_MINUTES * 60000).run();
  const reply = (done) => ({ reply: 'sent', cookie: device.cookie, done });
  if (!allowed) return reply(Promise.resolve('not_allowed'));
  if (addr === testEmail(env, url.hostname)) {
    await db.prepare('INSERT OR REPLACE INTO sw_test_code (email_hash, code, at) VALUES (?,?,?)').bind(emailHash, code, now).run();
    return reply(Promise.resolve('test'));
  }
  return reply(sendCode(env, { to: addr, code, site, host: url.hostname, preview: isPreviewHost(url.hostname, env) }));
}

/** Emails one code (Cloudflare, then Resend). A failure on production raises the forms alarm. */
export async function sendCode(env, { to, code, site, host = '', preview }) {
  const mail = codeMail(code, { site, preview });
  let delivered;
  let detail = '';
  try {
    const cf = await sendViaCloudflare(env, { to, subject: mail.subject, text: mail.text });
    if (cf.status === 'ok') delivered = 'cloudflare';
    else {
      const rs = await sendViaResend(env, { to, subject: mail.subject, text: mail.text });
      delivered = rs.status === 'ok' ? 'resend' : (cf.status === 'not_configured' && rs.status === 'not_configured' ? 'not_configured' : 'failed');
      detail = [cf.detail, rs.detail].filter(Boolean).join(' | ').slice(0, 300);
    }
  } catch (err) { delivered = 'failed'; detail = String(err).slice(0, 200); }
  console.log(`OUTPUT site-words code site=${site} by=${delivered}`);
  if (!preview) {
    try {
      await reportOutcome(env, { host, form: 'site words editor sign-in code', editor_code: delivered === 'failed' || delivered === 'not_configured' ? delivered : 'ok', detail: detail || `code email by ${delivered}` });
    } catch (err) { console.error(`site-words: code alarm could not be raised site=${site}`, String(err).slice(0, 160)); }
  }
  return delivered;
}

/** Preview only: the newest code for the test identity (the e2e reads it; production → null). */
export async function testCode(env, request) {
  const url = new URL(request.url);
  const e = testEmail(env, url.hostname);
  if (!e || !sameText(request.headers.get('x-editor-test-key') || '', env.EDITOR_TEST_KEY)) return null;
  const db = dbOf(env);
  await ensureSchema(db);
  const row = await db.prepare('SELECT code FROM sw_test_code WHERE email_hash = ?').bind(await keyed(env, 'sw-email', e)).first();
  return row?.code || null;
}

async function signInTriesOver(env, db, request, now) {
  const ipHash = (await keyed(env, 'sw-ip', ipOf(request) || 'none')).slice(0, 22);
  await db.prepare('DELETE FROM sw_signin_try WHERE at < ?').bind(now - HOUR).run();
  const row = await db.prepare('SELECT COUNT(*) AS n FROM sw_signin_try WHERE ip_hash = ? AND at > ?').bind(ipHash, now - HOUR).first();
  return { over: Number(row?.n) >= SIGNIN_TRIES_PER_IP_HOUR, ipHash };
}

/**
 * "Sign in" with the code. { ok: true, cookie } or { ok: false, error } with
 * code_wrong | code_expired | code_locked | too_many | not_allowed (the page shows one sentence for all
 * but locked/expired/too_many, so an address nobody may use reads exactly like a wrong code).
 */
export async function signIn(env, request, { email, code, site }, now = Date.now()) {
  const db = dbOf(env);
  await ensureSchema(db);
  const url = new URL(request.url);
  const addr = normalEmail(email);
  const typed = String(code ?? '').replace(/\s+/g, '');
  const tries = await signInTriesOver(env, db, request, now);
  if (tries.over) return { ok: false, error: 'too_many' };
  const fail = async (error) => {
    await db.prepare('INSERT INTO sw_signin_try (ip_hash, at) VALUES (?, ?)').bind(tries.ipHash, now).run();
    return { ok: false, error };
  };
  const emailHash = await keyed(env, 'sw-email', addr);
  // Only a code this browser asked for (a browser with no token can have none).
  const token = cookieValue(request, DEVICE_COOKIE);
  const devHash = /^[A-Za-z0-9_-]{32,64}$/.test(token) ? (await keyed(env, 'sw-dev', token)).slice(0, 22) : '';
  const row = devHash ? await db.prepare('SELECT id, code_hash, expires_at, tries, site FROM sw_code WHERE email_hash = ? AND dev_hash = ? AND used_at IS NULL ORDER BY id DESC').bind(emailHash, devHash).first() : null;
  if (!/^\d{6}$/.test(typed) || !row) return fail('code_wrong');
  if (row.site !== site) return fail('code_wrong');
  if (Number(row.expires_at) < now) return fail('code_expired');
  if (Number(row.tries) >= CODE_MAX_TRIES) return fail('code_locked');
  if ((await keyed(env, `sw-code:${emailHash}`, typed)) !== row.code_hash) {
    await db.prepare('UPDATE sw_code SET tries = tries + 1 WHERE id = ?').bind(row.id).run();
    return fail(Number(row.tries) + 1 >= CODE_MAX_TRIES ? 'code_locked' : 'code_wrong');
  }
  // Allowed is checked AFTER the code: the allowlist may have changed since the code was sent.
  if (!mayEdit(env, url.hostname, addr)) return fail('code_wrong');
  const claimed = await db.prepare('UPDATE sw_code SET used_at = ? WHERE id = ? AND used_at IS NULL').bind(now, row.id).run();
  if (Number(claimed?.meta?.changes) !== 1) return fail('code_wrong');
  await db.prepare('INSERT OR REPLACE INTO sw_trusted (email_hash, dev_hash, at) VALUES (?,?,?)').bind(emailHash, devHash, now).run();
  const session = randomToken(32);
  await db.prepare('INSERT INTO sw_session (id_hash, email, site, host, csrf, created_at, expires_at) VALUES (?,?,?,?,?,?,?)')
    .bind(await sha256b64(session), addr, site, url.hostname.toLowerCase(), randomToken(24), now, now + SESSION_DAYS * 86400000).run();
  return { ok: true, cookie: `${COOKIE}=${session}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}` };
}

function cookieValue(request, name) {
  const header = request.headers.get('cookie') || '';
  const m = header.split(/;\s*/).find((c) => c.startsWith(`${name}=`));
  return m ? m.slice(name.length + 1) : '';
}
/**
 * { email, site, csrf, idHash } or null. Null for: no cookie, unknown, revoked or expired row, a row made
 * on another host (a preview cookie never opens production, nor one site the other), an address no
 * longer allowed.
 */
export async function sessionOf(env, request, site, now = Date.now()) {
  const db = dbOf(env);
  const token = cookieValue(request, COOKIE);
  if (!db || !token || token.length > 100) return null;
  await ensureSchema(db);
  const idHash = await sha256b64(token);
  const s = await db.prepare('SELECT * FROM sw_session WHERE id_hash = ?').bind(idHash).first();
  const host = new URL(request.url).hostname.toLowerCase();
  if (!s || s.revoked_at || Number(s.expires_at) < now || s.host !== host || s.site !== site) return null;
  if (!mayEdit(env, host, s.email)) return null;
  return { email: s.email, site: s.site, csrf: s.csrf, idHash };
}
export async function signOut(env, request, now = Date.now()) {
  const db = dbOf(env);
  const token = cookieValue(request, COOKIE);
  if (db && token) await db.prepare('UPDATE sw_session SET revoked_at = ? WHERE id_hash = ?').bind(now, await sha256b64(token)).run();
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

/** Every POST: Origin must be this very origin (a missing Origin is refused). */
export function sameOrigin(request) {
  const origin = request.headers.get('origin');
  return Boolean(origin) && origin === new URL(request.url).origin;
}
/** Every write: same origin AND the session's CSRF token. */
export function csrfOk(request, session, sent) {
  return sameOrigin(request) && Boolean(session?.csrf) && sameText(String(sent || ''), session.csrf);
}
