/**
 * Site words + photos: sign-in by an emailed code only (no password, no Google).
 *
 * - Who may sign in: EDITOR_ALLOWED_EMAILS (a Pages secret, comma-separated; never in this public repo).
 *   Missing or empty → nobody (fail closed).
 * - A code is 6 digits, lasts 10 minutes, works once, only the newest counts, 5 wrong tries lock it.
 * - The reply to "send me a code" is the same for every address, allowed or not, and every address is
 *   counted against the same limits: 5 codes an hour per address, 10 per connection, 200 a day per site.
 * - Only keyed hashes (SITE_WORDS_KEY) of the address, the code and the connection are stored for codes.
 * - Sessions are D1 rows (only the cookie's hash is kept), tied to the host they were made on, revocable,
 *   cookie __Host-wpsw: HttpOnly, Secure, SameSite=Lax. Every write carries the session's CSRF token and
 *   a same-origin Origin header.
 * - Preview only: EDITOR_TEST_EMAIL signs in with a code that is never emailed; the e2e reads it with
 *   EDITOR_TEST_KEY. Refused on every production host whatever the environment says.
 */
import { sendViaCloudflare, sendViaResend } from '../../api/lead.js';
import { dbOf, ensureSchema } from './store.mjs';
import { isPreviewHost } from './config.mjs';

export const COOKIE = '__Host-wpsw';
export const CODE_MINUTES = 10;
export const CODE_MAX_TRIES = 5;
export const SESSION_DAYS = 7;
const PER_EMAIL_HOUR = 5;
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
  if (!isPreviewHost(hostname)) return null;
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

/**
 * "Send me a code". Always resolves to { reply: 'sent' } or { reply: 'too_many' } — the same for an
 * address that may edit and one that may not (counted the same way, so the limit says nothing either).
 * `delivered` ('cloudflare' | 'resend' | 'failed' | 'not_configured' | 'test' | 'not_allowed') is for
 * logs and tests only and never reaches the page.
 */
export async function requestCode(env, request, { email, site }, now = Date.now()) {
  const db = dbOf(env);
  await ensureSchema(db);
  const url = new URL(request.url);
  const addr = normalEmail(email);
  const emailHash = await keyed(env, 'sw-email', addr);
  const ipHash = (await keyed(env, 'sw-ip', ipOf(request) || 'none')).slice(0, 22);
  await db.prepare('DELETE FROM sw_code WHERE created_at < ?').bind(now - 2 * 86400000).run();
  const c = await db.prepare('SELECT (SELECT COUNT(*) FROM sw_code WHERE email_hash = ? AND created_at > ?) AS mine, (SELECT COUNT(*) FROM sw_code WHERE ip_hash = ? AND created_at > ?) AS conn, (SELECT COUNT(*) FROM sw_code WHERE site = ? AND created_at > ?) AS daily')
    .bind(emailHash, now - HOUR, ipHash, now - HOUR, site, now - 86400000).first();
  if (Number(c?.mine) >= PER_EMAIL_HOUR || Number(c?.conn) >= PER_IP_HOUR || Number(c?.daily) >= PER_SITE_DAY) return { reply: 'too_many', delivered: 'limited' };
  const allowed = mayEdit(env, url.hostname, addr);
  // An address that may not edit gets a row too (a code nobody is ever sent), so it is limited the same.
  const code = sixDigits();
  await db.prepare('UPDATE sw_code SET used_at = ? WHERE email_hash = ? AND used_at IS NULL').bind(now, emailHash).run();
  await db.prepare('INSERT INTO sw_code (email_hash, site, code_hash, ip_hash, created_at, expires_at) VALUES (?,?,?,?,?,?)')
    .bind(emailHash, site, await keyed(env, `sw-code:${emailHash}`, code), ipHash, now, now + CODE_MINUTES * 60000).run();
  if (!allowed) return { reply: 'sent', delivered: 'not_allowed' };
  if (addr === testEmail(env, url.hostname)) {
    await db.prepare('INSERT OR REPLACE INTO sw_test_code (email_hash, code, at) VALUES (?,?,?)').bind(emailHash, code, now).run();
    return { reply: 'sent', delivered: 'test' };
  }
  const mail = codeMail(code, { site, preview: isPreviewHost(url.hostname) });
  let delivered;
  const cf = await sendViaCloudflare(env, { to: addr, subject: mail.subject, text: mail.text });
  if (cf.status === 'ok') delivered = 'cloudflare';
  else {
    const rs = await sendViaResend(env, { to: addr, subject: mail.subject, text: mail.text });
    delivered = rs.status === 'ok' ? 'resend' : (cf.status === 'not_configured' && rs.status === 'not_configured' ? 'not_configured' : 'failed');
  }
  console.log(`OUTPUT site-words code site=${site} by=${delivered}`);
  return { reply: 'sent', delivered };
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
  const row = await db.prepare('SELECT id, code_hash, expires_at, tries, site FROM sw_code WHERE email_hash = ? AND used_at IS NULL ORDER BY id DESC').bind(emailHash).first();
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
  const token = randomToken(32);
  await db.prepare('INSERT INTO sw_session (id_hash, email, site, host, csrf, created_at, expires_at) VALUES (?,?,?,?,?,?,?)')
    .bind(await sha256b64(token), addr, site, url.hostname.toLowerCase(), randomToken(24), now, now + SESSION_DAYS * 86400000).run();
  return { ok: true, cookie: `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}` };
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
