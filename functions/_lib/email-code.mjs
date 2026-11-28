/**
 * The 6-digit email code (Scooter, 28 Nov 2026: "Verified email: yes, by a 6-digit email code. Use it
 * for Give and Take and the newsletter box."). Used by Give and Take asks and offers, and by the
 * newsletter box on every form made in Network OS (functions/_lib/site-forms.mjs): ticked, the email
 * must be confirmed before anyone is added to the news list.
 *
 * Store: the small D1 bound as GIVE_TAKE_DB with the HMAC key GIVE_TAKE_SIGNING_KEY, both set by
 * `npm run give-take:setup` (one database per environment). Only a keyed hash of each code is kept;
 * a code lasts 15 minutes, works once, only the newest counts, five wrong tries lock it, and codes are
 * deleted after a day. Limits: 3 an hour per address, 10 per connection, 300 a day site-wide.
 *
 * Give and Take's asks and offers are no longer kept here: they go to Network OS (give_take tab), where
 * Scooter reviews them (functions/_lib/network-os.mjs). The gt_ask / gt_offer / gt_review_log tables
 * created by PR #44's migrations stay in the schema, because migrations here are additive only, and
 * nothing writes them; production never had them before this.
 */

const CODE_KEEP_MS = 24 * 60 * 60 * 1000;
export const CODE_TTL_MINUTES = 15;
const CODE_MAX_TRIES = 5;
const CODE_PER_EMAIL_PER_HOUR = 3;
const CODE_PER_IP_PER_HOUR = 10;
const CODE_SITE_PER_DAY = 300;
const EMAIL_MAX = 200;

const text = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The code store is present on this deployment. */
export function codeStoreReady(env) {
  return Boolean(env && env.GIVE_TAKE_DB && typeof env.GIVE_TAKE_DB.prepare === 'function' && String(env.GIVE_TAKE_SIGNING_KEY || '').length >= 32);
}

export const MIGRATIONS = [
  {
    version: 1,
    sql: [
      "CREATE TABLE IF NOT EXISTS gt_ask (id INTEGER PRIMARY KEY AUTOINCREMENT, public_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, email TEXT NOT NULL, ask TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', created_at INTEGER NOT NULL, reviewed_at INTEGER, approved_at INTEGER)",
      'CREATE INDEX IF NOT EXISTS gt_ask_board ON gt_ask (status, approved_at)',
      'CREATE TABLE IF NOT EXISTS gt_offer (id INTEGER PRIMARY KEY AUTOINCREMENT, ask_id INTEGER NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, offer TEXT NOT NULL, created_at INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS gt_schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)'
    ]
  },
  {
    // His build spec, 27 Nov 2026: optional kind of help, the giver's consent time, a review log.
    version: 2,
    sql: [
      'ALTER TABLE gt_ask ADD COLUMN help_kind TEXT',
      'ALTER TABLE gt_offer ADD COLUMN help_kind TEXT',
      'ALTER TABLE gt_offer ADD COLUMN consent_at INTEGER',
      'CREATE INDEX IF NOT EXISTS gt_offer_ask ON gt_offer (ask_id, email)',
      'CREATE TABLE IF NOT EXISTS gt_review_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ask_public_id TEXT NOT NULL, action TEXT NOT NULL, from_status TEXT, to_status TEXT, result TEXT NOT NULL, at INTEGER NOT NULL)'
    ]
  },
  {
    // His answers, 28 Nov 2026: the 6-digit email code, the newsletter box, retention.
    version: 3,
    sql: [
      'CREATE TABLE IF NOT EXISTS gt_email_code (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, code_hash TEXT NOT NULL, ip_hash TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, used_at INTEGER)',
      'CREATE INDEX IF NOT EXISTS gt_email_code_email ON gt_email_code (email, created_at)',
      'ALTER TABLE gt_ask ADD COLUMN email_verified_at INTEGER',
      'ALTER TABLE gt_ask ADD COLUMN newsletter_at INTEGER',
      'ALTER TABLE gt_offer ADD COLUMN email_verified_at INTEGER',
      'ALTER TABLE gt_offer ADD COLUMN newsletter_at INTEGER'
    ]
  }
];

let schemaReady = new WeakSet();
export function resetCodeSchemaMemo() { schemaReady = new WeakSet(); }
/** Applies every migration not yet recorded, in order, once per database. Additive only. */
export async function ensureSchema(db) {
  if (schemaReady.has(db)) return;
  for (const s of MIGRATIONS[0].sql) await db.prepare(s).run();
  const done = new Set(((await db.prepare('SELECT version FROM gt_schema_version').all()).results || []).map((r) => Number(r.version)));
  for (const m of MIGRATIONS) {
    if (done.has(m.version)) continue;
    if (m.version > 1) {
      for (const s of m.sql) {
        // A column an earlier half-run already added is not an error worth stopping for.
        try { await db.prepare(s).run(); } catch (err) { if (!/duplicate column/i.test(String(err))) throw err; }
      }
    }
    await db.prepare('INSERT OR IGNORE INTO gt_schema_version (version, applied_at) VALUES (?, ?)').bind(m.version, Date.now()).run();
  }
  schemaReady.add(db);
}

async function hmacKey(env) {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(String(env.GIVE_TAKE_SIGNING_KEY)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function hashWith(env, label, value) {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env), new TextEncoder().encode(`${label}:${value}`));
  return b64url(sig);
}
/** Six random digits, without modulo bias. */
function sixDigits() {
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < 4294000000) return String(buf[0] % 1000000).padStart(6, '0');
  }
}
/**
 * A new code for this address. { result: 'ok', code, id } or { result: 'too_many' } (3 an hour per
 * address, 10 an hour per connection, 300 a day site-wide: nobody can flood an inbox through us).
 * Only a hash of the code is stored; the code itself goes only into the email.
 */
export async function issueCode(env, email, ip, now = Date.now()) {
  const db = env.GIVE_TAKE_DB;
  await ensureSchema(db);
  await maybePurge(db, now);
  const addr = text(email, EMAIL_MAX).toLowerCase();
  const ipHash = ip ? (await hashWith(env, 'gt-ip', ip)).slice(0, 16) : null;
  const hour = now - 60 * 60 * 1000;
  const counts = await db.prepare('SELECT (SELECT COUNT(*) FROM gt_email_code WHERE email = ? AND created_at > ?) AS mine, (SELECT COUNT(*) FROM gt_email_code WHERE ip_hash = ? AND created_at > ?) AS conn, (SELECT COUNT(*) FROM gt_email_code WHERE created_at > ?) AS site').bind(addr, hour, ipHash, hour, now - CODE_KEEP_MS).first();
  if (Number(counts?.mine) >= CODE_PER_EMAIL_PER_HOUR || Number(counts?.conn) >= CODE_PER_IP_PER_HOUR || Number(counts?.site) >= CODE_SITE_PER_DAY) return { result: 'too_many' };
  const code = sixDigits();
  // Only the newest code works: asking again retires the earlier ones.
  await db.prepare('UPDATE gt_email_code SET used_at = ? WHERE email = ? AND used_at IS NULL').bind(now, addr).run();
  await db.prepare('INSERT INTO gt_email_code (email, code_hash, ip_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)').bind(addr, await hashWith(env, `gt-code:${addr}`, code), ipHash, now, now + CODE_TTL_MINUTES * 60 * 1000).run();
  const row = await db.prepare('SELECT id FROM gt_email_code WHERE email = ? AND created_at = ? ORDER BY id DESC').bind(addr, now).first();
  return { result: 'ok', code, id: row?.id };
}
export async function dropCode(env, id) {
  try { await env.GIVE_TAKE_DB.prepare('DELETE FROM gt_email_code WHERE id = ?').bind(id).run(); } catch { /* the code expires anyway */ }
}
/**
 * Checks the code typed into the form against the newest unused code sent to this address.
 * { ok: true, id } or { ok: false, error } with code_missing / code_not_sent / code_expired /
 * code_locked (5 wrong tries) / code_wrong. A wrong try is counted.
 */
export async function checkCode(env, email, code, now = Date.now()) {
  const typed = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(typed)) return { ok: false, error: 'code_missing' };
  const db = env.GIVE_TAKE_DB;
  await ensureSchema(db);
  const addr = text(email, EMAIL_MAX).toLowerCase();
  const row = await db.prepare('SELECT id, code_hash, expires_at, tries FROM gt_email_code WHERE email = ? AND used_at IS NULL ORDER BY id DESC').bind(addr).first();
  if (!row) return { ok: false, error: 'code_not_sent' };
  if (Number(row.expires_at) < now) return { ok: false, error: 'code_expired' };
  if (Number(row.tries) >= CODE_MAX_TRIES) return { ok: false, error: 'code_locked' };
  if ((await hashWith(env, `gt-code:${addr}`, typed)) !== row.code_hash) {
    await db.prepare('UPDATE gt_email_code SET tries = tries + 1 WHERE id = ?').bind(row.id).run();
    return { ok: false, error: Number(row.tries) + 1 >= CODE_MAX_TRIES ? 'code_locked' : 'code_wrong' };
  }
  return { ok: true, id: row.id };
}
/** A code works once. Spent only when the ask or offer it confirmed was saved. */
export async function spendCode(env, id, now = Date.now()) {
  await env.GIVE_TAKE_DB.prepare('UPDATE gt_email_code SET used_at = ? WHERE id = ? AND used_at IS NULL').bind(now, id).run();
}
export function codeMail(code) {
  return {
    subject: `Your West Peek code: ${code}`,
    text: [
      `Your code is ${code}`,
      '',
      `Type it into the form on joinwestpeek.com to confirm this email is yours. It works once, for ${CODE_TTL_MINUTES} minutes.`,
      '',
      'If you did not ask for this, ignore this email. Nothing was sent or saved in your name.',
      '',
      'West Peek'
    ].join('\n')
  };
}

/** Deletes every email code older than a day. Returns the count deleted. */
export async function purgeCodes(db, now = Date.now()) {
  await ensureSchema(db);
  const res = await db.prepare('DELETE FROM gt_email_code WHERE created_at < ?').bind(now - CODE_KEEP_MS).run();
  return Number(res?.meta?.changes || 0);
}
/** Runs the purge at most once an hour per database, whenever a code is asked for. */
let lastPurge = new WeakMap();
export function resetCodePurgeMemo() { lastPurge = new WeakMap(); }
async function maybePurge(db, now) {
  if (now - (lastPurge.get(db) || 0) < 60 * 60 * 1000) return;
  lastPurge.set(db, now);
  try { await purgeCodes(db, now); } catch (err) { console.error('email code: purge failed', String(err).slice(0, 200)); lastPurge.delete(db); }
}
