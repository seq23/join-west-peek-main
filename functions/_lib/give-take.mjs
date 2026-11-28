/**
 * Give and Take (joinwestpeek.com), Scooter 27 Nov 2026:
 *   "an ask box with name and email and Submit. Submit sends the ask to us for review. It does not
 *    publish by itself. Approved asks show on the board anonymously, with no name, email or avatar.
 *    The board link reads 'See who you can help' and each ask has 'I can help with this.' An offer
 *    goes privately to the person who asked. Names and emails are shared only in an email
 *    introduction after both people say yes, and we review those by hand for now."
 *
 * How it is built:
 *   1. The ask posts through /api/lead (lead_type give_and_take_ask) with every gate the other forms
 *      have (bot check, daily caps, two email channels). It NEVER adds the person to the network list
 *      (Scooter, 27 Nov 2026, 22:38 UTC: "Submitting a Give and Take ask should not add anyone to the
 *      network list"); lead.js skips the sheet for both Give and Take forms. It is saved here as
 *      'waiting' and Scooter's email carries three signed one-tap links: Approve for the board,
 *      Decline, Take down. Each link opens a confirmation page with ONE button
 *      (functions/api/give-take/review.js), so a mail scanner opening a link changes nothing.
 *   2. The board (/api/give-take/board) returns only an approved ask's words and its approval day.
 *      Never a name, an email, a row id or an avatar.
 *   3. "I can help with this" posts through /api/lead (lead_type give_and_take_offer, ask_id = the
 *      ask's public id). Only an APPROVED ask takes an offer. The offer is saved here and never shown
 *      on the site; Scooter's email carries the ask, the offer and both people's details, and he makes
 *      the introduction by hand after both say yes. The site emails no member.
 *      His build spec (give-and-take-build-spec.pdf, DECIDED): the giver agrees, when offering, that
 *      their name and email can be shared if the offer is accepted (required box, time saved); the
 *      kind of help is optional (Introduction, Conversation, Feedback, Advice). SUGGESTED rules kept:
 *      no offer on your own ask, no second offer from one giver on one ask, the board shows asks with
 *      the fewest offers first, then newest. Every review action is logged (gt_review_log).
 *
 * Storage: D1 bound as GIVE_TAKE_DB, its own database per environment; the link-signing key is the
 * Pages secret GIVE_TAKE_SIGNING_KEY. Both are set by `npm run give-take:setup`. Without either the
 * ask and offer are REFUSED (503 give_take_unavailable): an ask that could never be approved is not
 * taken in. This file has no Cloudflare globals, so scripts/test_lead_delivery.mjs runs it under Node.
 */

export const ASK_TYPE = 'give_and_take_ask';
export const OFFER_TYPE = 'give_and_take_offer';
export const ACTIONS = { approve: 'Approve for the board', decline: 'Decline', take_down: 'Take down', introduce: 'Mark introduced' };
/** The newsletter box (Scooter, 28 Nov 2026, word for word): separate, unchecked, optional. */
export const NEWSLETTER_LABEL = 'Send me West Peek news and event invites (optional).';
/** The form name a ticked newsletter box reaches the network list under (never the ask's words). */
export const NEWSLETTER_FORM = 'give_and_take_newsletter';
/**
 * Retention (Scooter, 28 Nov 2026): "Give and Take asks: keep 12 months after an ask is introduced,
 * declined or taken down." The clock starts at that review action (reviewed_at); a waiting or
 * on-the-board ask is kept until then. Offers go with their ask. Email codes are kept one day.
 */
export const KEEP_ASK_MONTHS = 12;
const CODE_KEEP_MS = 24 * 60 * 60 * 1000;
/** The 6-digit email code (Scooter, 28 Nov 2026: "Verified email: yes, by a 6-digit email code"). */
export const CODE_TTL_MINUTES = 15;
const CODE_MAX_TRIES = 5;
const CODE_PER_EMAIL_PER_HOUR = 3;
const CODE_PER_IP_PER_HOUR = 10;
const CODE_SITE_PER_DAY = 300;
export const HELP_KINDS = ['Introduction', 'Conversation', 'Feedback', 'Advice'];
const LIMITS = { name: 120, email: 200, ask: 1000, offer: 2000 };
const PUBLIC_ID_RE = /^[A-Za-z0-9_-]{16}$/;
const BOARD_MAX = 100;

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

const text = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

/**
 * THE ONE SWITCH for taking Give and Take asks and offers (Scooter, 28 Nov 2026: "For the first
 * launch, keep Give and Take submissions closed. Below the description, show 'Opening soon' and no
 * form. Nothing should collect names, emails or asks yet, and nothing should be added to any list.
 * ... keep the form built behind it so we can turn it on when we're ready").
 *
 * false: scripts/build.mjs strips every <!--GT:open-->…<!--/GT:open--> block (the ask box, the
 * board and the offer form) from the built pages and keeps the <!--GT:closed--> "Opening soon"
 * block; functions/api/lead.js refuses an ask or offer (410 give_take_closed) before the bot check,
 * any count, email, sheet or store write. Opening it is this one line set to true in a PR, then
 * `npm run give-take:setup -- --env production` before the merge (RUNBOOK, Give and Take).
 */
export const GIVE_TAKE_OPEN = false;

/**
 * Open on this request? The constant above, or — for the test suite only — `GIVE_TAKE_TEST_OPEN`
 * set to the BOOLEAN true on the env object. A Pages variable or secret is always a string, so no
 * Cloudflare setting can ever open the forms this way; only code can.
 */
export function giveTakeOpen(env) {
  return GIVE_TAKE_OPEN === true || (env != null && env.GIVE_TAKE_TEST_OPEN === true);
}

export function kindOf(fields) {
  const t = String(fields?.lead_type ?? '').trim();
  return t === ASK_TYPE ? 'ask' : t === OFFER_TYPE ? 'offer' : null;
}

/** Both halves of the store are present on this deployment. */
export function giveTakeReady(env) {
  return Boolean(env && env.GIVE_TAKE_DB && typeof env.GIVE_TAKE_DB.prepare === 'function' && String(env.GIVE_TAKE_SIGNING_KEY || '').length >= 32);
}

/** The optional kind of help: one of HELP_KINDS, or null. Anything else is refused, not guessed. */
export function helpKind(v) {
  const t = String(v ?? '').trim();
  if (!t) return null;
  return HELP_KINDS.find((k) => k.toLowerCase() === t.toLowerCase()) || undefined;
}

/** null when the fields are a complete ask/offer; otherwise the error code the visitor gets (400). */
export function giveTakeProblem(kind, fields) {
  if (!text(fields.name, LIMITS.name)) return 'missing_name';
  if (helpKind(fields.help_kind) === undefined) return 'invalid_help_kind';
  if (kind === 'ask' && !text(fields.ask, LIMITS.ask)) return 'missing_ask';
  if (kind === 'offer') {
    if (!text(fields.offer, LIMITS.offer)) return 'missing_offer';
    if (!PUBLIC_ID_RE.test(String(fields.ask_id || ''))) return 'ask_not_found';
    // DECIDED in his spec: the giver agrees, when offering, that their name and email can be shared
    // if the offer is accepted. Without that yes there is nothing an introduction could rest on.
    if (String(fields.share_consent || '').trim().toLowerCase() !== 'yes') return 'missing_consent';
  }
  return null;
}

let schemaReady = new WeakSet();
export function resetGiveTakeSchemaMemo() { schemaReady = new WeakSet(); }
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
/** A review token: <public id>.<action>.<HMAC-SHA256 over "gt-review:<id>:<action>">. */
export async function signReview(env, publicId, action) {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env), new TextEncoder().encode(`gt-review:${publicId}:${action}`));
  return `${publicId}.${action}.${b64url(sig)}`;
}
/** { publicId, action } for a genuine token; null for anything forged, altered or malformed. */
export async function verifyReview(env, token) {
  const m = /^([A-Za-z0-9_-]{16})\.(approve|decline|take_down|introduce)\.([A-Za-z0-9_-]{43})$/.exec(String(token || ''));
  if (!m || !giveTakeReady(env)) return null;
  let sig;
  try { sig = fromB64url(m[3]); } catch { return null; }
  // Only the one canonical spelling of the signature: the last character's two spare bits are ignored
  // by the decoder, so without this four different tokens would verify as one.
  if (b64url(sig) !== m[3]) return null;
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(env), sig, new TextEncoder().encode(`gt-review:${m[1]}:${m[2]}`));
  return ok ? { publicId: m[1], action: m[2] } : null;
}
export async function reviewLinks(env, origin, publicId) {
  const out = {};
  for (const action of Object.keys(ACTIONS)) out[action] = `${origin}/api/give-take/review?t=${await signReview(env, publicId, action)}`;
  return out;
}

/** Saves a new ask as 'waiting'. Returns the saved row, or null when the store failed. */
export async function saveAsk(env, fields, now = Date.now(), { verifiedAt = null } = {}) {
  try {
    const db = env.GIVE_TAKE_DB;
    await ensureSchema(db);
    await maybePurge(db, now);
    const publicId = b64url(crypto.getRandomValues(new Uint8Array(12)));
    const row = { public_id: publicId, name: text(fields.name, LIMITS.name), email: text(fields.email, LIMITS.email).toLowerCase(), ask: text(fields.ask, LIMITS.ask), help_kind: helpKind(fields.help_kind) || null, email_verified_at: verifiedAt, newsletter_at: wantsNewsletter(fields) ? now : null };
    await db.prepare("INSERT INTO gt_ask (public_id, name, email, ask, help_kind, email_verified_at, newsletter_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?)").bind(row.public_id, row.name, row.email, row.ask, row.help_kind, row.email_verified_at, row.newsletter_at, now).run();
    const back = await db.prepare('SELECT id, public_id, name, email, ask, help_kind, email_verified_at, newsletter_at, status FROM gt_ask WHERE public_id = ?').bind(publicId).first();
    return back && back.ask === row.ask ? back : null;
  } catch (err) {
    console.error('give and take: ask not saved', String(err).slice(0, 200));
    return null;
  }
}

/** The approved ask an offer names, or null (unknown, waiting, declined or taken down). */
export async function approvedAsk(env, publicId) {
  if (!PUBLIC_ID_RE.test(String(publicId || ''))) return null;
  const db = env.GIVE_TAKE_DB;
  await ensureSchema(db);
  return db.prepare("SELECT id, public_id, name, email, ask, help_kind, approved_at FROM gt_ask WHERE public_id = ? AND status = 'approved'").bind(publicId).first();
}

/**
 * Why this giver may not offer on this ask, or null. His spec's rules: no offering on your own ask,
 * no second offer from one giver on one ask.
 */
export async function offerRefusal(env, ask, fields) {
  const email = text(fields.email, LIMITS.email).toLowerCase();
  if (email && email === String(ask.email || '').toLowerCase()) return 'own_ask';
  const prior = await env.GIVE_TAKE_DB.prepare('SELECT id FROM gt_offer WHERE ask_id = ? AND email = ?').bind(ask.id, email).first();
  return prior ? 'already_offered' : null;
}

/** Saves an offer against an approved ask. Returns the saved row, or null when the store failed. */
export async function saveOffer(env, ask, fields, now = Date.now(), { verifiedAt = null } = {}) {
  try {
    const db = env.GIVE_TAKE_DB;
    const row = { name: text(fields.name, LIMITS.name), email: text(fields.email, LIMITS.email).toLowerCase(), offer: text(fields.offer, LIMITS.offer), help_kind: helpKind(fields.help_kind) || null, consent_at: now, email_verified_at: verifiedAt, newsletter_at: wantsNewsletter(fields) ? now : null };
    const res = await db.prepare('INSERT INTO gt_offer (ask_id, name, email, offer, help_kind, consent_at, email_verified_at, newsletter_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(ask.id, row.name, row.email, row.offer, row.help_kind, row.consent_at, row.email_verified_at, row.newsletter_at, now).run();
    const id = res?.meta?.last_row_id;
    const back = id
      ? await db.prepare('SELECT id, offer FROM gt_offer WHERE id = ?').bind(id).first()
      : await db.prepare('SELECT id, offer FROM gt_offer WHERE ask_id = ? AND email = ? AND created_at = ? ORDER BY id DESC').bind(ask.id, row.email, now).first();
    return back && back.offer === row.offer ? { ...row, id: back.id } : null;
  } catch (err) {
    console.error('give and take: offer not saved', String(err).slice(0, 200));
    return null;
  }
}

/** Undo a save whose notification never left (both mail channels failed), so nothing sits unseen. */
export async function forget(env, kind, row) {
  try {
    if (kind === 'ask') await env.GIVE_TAKE_DB.prepare("DELETE FROM gt_ask WHERE public_id = ? AND status = 'waiting'").bind(row.public_id).run();
    else await env.GIVE_TAKE_DB.prepare('DELETE FROM gt_offer WHERE id = ?').bind(row.id).run();
  } catch (err) {
    console.error('give and take: could not undo an unsent save', String(err).slice(0, 200));
  }
}

/** The lines Scooter's email carries, in place of the raw field list. */
export function giveTakeMail(kind, { ask, offer, links, submittedAt }) {
  if (kind === 'ask') {
    return {
      subject: 'Give and Take: a new ask to review',
      text: [
        'A new Give and Take ask is waiting for your review. Nothing is on the board until you approve it.',
        '',
        `Ask: ${ask.ask}`,
        `Kind of help: ${ask.help_kind || 'not given'}`,
        `From: ${ask.name} <${ask.email}>`,
        verifiedLine(ask),
        listLine(ask),
        `Submitted: ${submittedAt}`,
        '',
        'Before approving, check the words carry no name, contact or identifying detail (the board shows them exactly).',
        'Each link opens a page with one button to confirm:',
        `Approve for the board (shows the ask only, never the name or email): ${links.approve}`,
        `Decline: ${links.decline}`,
        `Take down later, once it is on the board: ${links.take_down}`,
        `Mark introduced, after you have made the introduction (takes it off the board): ${links.introduce}`
      ].join('\n')
    };
  }
  return {
    subject: 'Give and Take: someone can help',
    text: [
      'Someone offered to help with an ask on the Give and Take board. Neither person has been told anything.',
      'Intros are by hand: ask each person for a yes, then send the email introduction yourself.',
      '',
      `The ask: ${ask.ask}`,
      `Asked by: ${ask.name} <${ask.email}>`,
      '',
      `The offer: ${offer.offer}`,
      `Kind of help: ${offer.help_kind || 'not given'}`,
      `Offered by: ${offer.name} <${offer.email}>`,
      verifiedLine(offer),
      listLine(offer),
      `The giver agreed their name and email can be shared if the offer is accepted (${new Date(offer.consent_at).toISOString()}).`,
      'Before passing the offer on, remove any contact or identifying detail from its words.',
      `Submitted: ${submittedAt}`,
      ...(links ? ['', `Once you have made the introduction, mark the ask introduced (takes it off the board; it is deleted ${KEEP_ASK_MONTHS} months later): ${links.introduce}`] : [])
    ].join('\n')
  };
}

/** Applies one review action. Returns { result, status, ask } for the confirmation page. */
export async function applyReview(env, publicId, action, now = Date.now()) {
  const db = env.GIVE_TAKE_DB;
  await ensureSchema(db);
  const ask = await db.prepare('SELECT public_id, ask, status FROM gt_ask WHERE public_id = ?').bind(publicId).first();
  const log = (result, from, toStatus) => db.prepare('INSERT INTO gt_review_log (ask_public_id, action, from_status, to_status, result, at) VALUES (?, ?, ?, ?, ?, ?)').bind(publicId, action, from ?? null, toStatus ?? null, result, now).run();
  if (!ask) return { result: 'not_found' };
  const from = { approve: ['waiting', 'declined', 'taken_down'], decline: ['waiting'], take_down: ['approved'], introduce: ['approved', 'taken_down'] }[action];
  const to = { approve: 'approved', decline: 'declined', take_down: 'taken_down', introduce: 'introduced' }[action];
  if (ask.status === to) return { result: 'already', status: ask.status, ask };
  if (!from.includes(ask.status)) { await log('not_allowed', ask.status, ask.status); return { result: 'not_allowed', status: ask.status, ask }; }
  const sql = action === 'approve'
    ? "UPDATE gt_ask SET status = 'approved', reviewed_at = ?, approved_at = ? WHERE public_id = ? AND status = ?"
    : `UPDATE gt_ask SET status = '${to}', reviewed_at = ? WHERE public_id = ? AND status = ?`;
  if (action === 'approve') await db.prepare(sql).bind(now, now, publicId, ask.status).run();
  else await db.prepare(sql).bind(now, publicId, ask.status).run();
  const back = await db.prepare('SELECT status FROM gt_ask WHERE public_id = ?').bind(publicId).first();
  const ok = back?.status === to;
  await log(ok ? 'done' : 'failed', ask.status, back?.status);
  return ok ? { result: 'done', status: to, ask } : { result: 'failed', status: back?.status, ask };
}

/**
 * The board: approved asks, those with the fewest offers first, then the newest approval (his spec;
 * no popularity ranking). Words, the optional kind of help, a public id and a day. Nothing else: the
 * offer count orders the list but is never sent.
 */
export async function boardAsks(env, now = Date.now()) {
  const db = env.GIVE_TAKE_DB;
  await ensureSchema(db);
  await maybePurge(db, now);
  const rows = (await db.prepare("SELECT a.public_id, a.ask, a.help_kind, a.approved_at, (SELECT COUNT(*) FROM gt_offer o WHERE o.ask_id = a.id) AS offers FROM gt_ask a WHERE a.status = 'approved' ORDER BY offers ASC, a.approved_at DESC, a.id DESC LIMIT ?").bind(BOARD_MAX).all()).results || [];
  return rows.map((r) => ({ id: r.public_id, ask: r.ask, help: r.help_kind || null, approved: new Date(Number(r.approved_at)).toISOString().slice(0, 10) }));
}

/** The newsletter box was ticked (value "yes"). Unticked, missing or anything else: no. */
export function wantsNewsletter(fields) {
  return String(fields?.newsletter ?? '').trim().toLowerCase() === 'yes';
}
const when = (ms) => new Date(Number(ms)).toISOString();
function verifiedLine(row) {
  return row.email_verified_at ? `Email confirmed with a 6-digit code at ${when(row.email_verified_at)}.` : 'Email NOT confirmed with a code.';
}
function listLine(row) {
  return row.newsletter_at ? 'Ticked "Send me West Peek news and event invites": added to the network list (name and email only).' : 'This person was NOT added to the network list (the newsletter box was not ticked).';
}

// ------------------------------------------------------------------ the 6-digit email code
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
  const addr = text(email, LIMITS.email).toLowerCase();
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
  const addr = text(email, LIMITS.email).toLowerCase();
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
      `Type it into the Give and Take form on joinwestpeek.com to confirm this email is yours. It works once, for ${CODE_TTL_MINUTES} minutes.`,
      '',
      'If you did not ask for this, ignore this email. Nothing was sent or saved in your name.',
      '',
      'West Peek'
    ].join('\n')
  };
}

// ------------------------------------------------------------------ retention
/** The same day and time KEEP_ASK_MONTHS calendar months before `now` (UTC). */
export function monthsBefore(now, months = KEEP_ASK_MONTHS) {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.getTime();
}
const ENDED = "status IN ('introduced', 'declined', 'taken_down') AND reviewed_at IS NOT NULL AND reviewed_at < ?";
/**
 * Deletes every ask introduced, declined or taken down more than 12 months ago, with its offers and
 * its review-log lines, and every email code older than a day. Returns the counts deleted.
 */
export async function purgeExpired(db, now = Date.now()) {
  await ensureSchema(db);
  const cut = monthsBefore(now);
  const asks = Number((await db.prepare(`SELECT COUNT(*) AS n FROM gt_ask WHERE ${ENDED}`).bind(cut).first())?.n || 0);
  if (asks) {
    await db.prepare(`DELETE FROM gt_offer WHERE ask_id IN (SELECT id FROM gt_ask WHERE ${ENDED})`).bind(cut).run();
    await db.prepare(`DELETE FROM gt_review_log WHERE ask_public_id IN (SELECT public_id FROM gt_ask WHERE ${ENDED})`).bind(cut).run();
    await db.prepare(`DELETE FROM gt_ask WHERE ${ENDED}`).bind(cut).run();
  }
  const codes = await db.prepare('DELETE FROM gt_email_code WHERE created_at < ?').bind(now - CODE_KEEP_MS).run();
  return { asks, codes: Number(codes?.meta?.changes || 0) };
}
/** Runs the purge at most once an hour per database, on the board, an ask or a code request. */
let lastPurge = new WeakMap();
export function resetGiveTakePurgeMemo() { lastPurge = new WeakMap(); }
async function maybePurge(db, now) {
  if (now - (lastPurge.get(db) || 0) < 60 * 60 * 1000) return;
  lastPurge.set(db, now);
  try { await purgeExpired(db, now); } catch (err) { console.error('give and take: purge failed', String(err).slice(0, 200)); lastPurge.delete(db); }
}

// ------------------------------------------------------------------ export
export const EXPORT_ASK_COLUMNS = ['ask_id', 'status', 'ask', 'kind_of_help', 'name', 'email', 'email_confirmed', 'newsletter', 'offers', 'submitted', 'reviewed', 'approved', 'deleted_after'];
export const EXPORT_OFFER_COLUMNS = ['ask_id', 'ask', 'ask_status', 'offer', 'kind_of_help', 'name', 'email', 'email_confirmed', 'newsletter', 'share_consent', 'submitted'];
const iso = (ms) => (ms == null || ms === '' ? '' : new Date(Number(ms)).toISOString());
function deleteAfter(r) {
  if (!['introduced', 'declined', 'taken_down'].includes(r.status) || r.reviewed_at == null) return 'kept until introduced, declined or taken down';
  const d = new Date(Number(r.reviewed_at));
  d.setUTCMonth(d.getUTCMonth() + KEEP_ASK_MONTHS);
  return d.toISOString().slice(0, 10);
}
/**
 * Every ask (the "asks") and every offer (the "gives"), for Scooter's export (28 Nov 2026: "let me
 * export the gives and the asks at any time"). `db` is anything with D1's prepare().all().
 */
export async function exportRows(db) {
  const asks = ((await db.prepare('SELECT a.*, (SELECT COUNT(*) FROM gt_offer o WHERE o.ask_id = a.id) AS offers FROM gt_ask a ORDER BY a.created_at, a.id').all()).results || []).map((r) => ({
    ask_id: r.public_id, status: r.status, ask: r.ask, kind_of_help: r.help_kind || '', name: r.name, email: r.email,
    email_confirmed: iso(r.email_verified_at), newsletter: r.newsletter_at ? 'yes' : 'no', offers: Number(r.offers || 0),
    submitted: iso(r.created_at), reviewed: iso(r.reviewed_at), approved: iso(r.approved_at), deleted_after: deleteAfter(r)
  }));
  const offers = ((await db.prepare('SELECT o.*, a.public_id AS ask_public_id, a.ask AS ask_text, a.status AS ask_status FROM gt_offer o JOIN gt_ask a ON a.id = o.ask_id ORDER BY o.created_at, o.id').all()).results || []).map((r) => ({
    ask_id: r.ask_public_id, ask: r.ask_text, ask_status: r.ask_status, offer: r.offer, kind_of_help: r.help_kind || '', name: r.name, email: r.email,
    email_confirmed: iso(r.email_verified_at), newsletter: r.newsletter_at ? 'yes' : 'no', share_consent: iso(r.consent_at), submitted: iso(r.created_at)
  }));
  return { asks, offers };
}
/** RFC 4180 CSV. A cell starting with = + - @ (or a tab/return) is prefixed with ' so a spreadsheet never runs it. */
export function toCsv(rows, columns) {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';
}
