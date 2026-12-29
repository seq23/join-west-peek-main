/**
 * A founder's application on the ventures site also becomes a new deal in West Peek OS Deal flow
 * (owner, 27 Dec 2026: "do they go int odeal flow in westpeek OS? they should").
 *
 *   site (lead.js)  -> POST /founder-deal on the forms-mailer (service binding + its secret)
 *   forms-mailer    -> keeps the hand-off in KV, then calls West Peek OS `FounderDoor.file()` over
 *                      the service binding WPOS (no public address; developers.cloudflare.com/
 *                      workers/runtime-apis/bindings/service-bindings/rpc/)
 *   not taken       -> it stays in KV and the :25 cron tries again (drainFounderDeals)
 *
 * Only a submission this server itself verified: founder_apply or founder_pitch, ventures site, bot
 * check passed, never a probe, never a TEST. West Peek OS files one deal per company however often a
 * hand-off arrives, so trying twice is safe. Nothing here emails a founder, and no alarm, log or
 * report carries a name, an address or a company.
 */
import { applyOutcome, alarmEmail, fixedEmail, isBranchPreview } from './lead-delivery.mjs';
import { removalAddress, wholeAddress } from './lead-screen.mjs';

export const FOUNDER_FORMS = ['founder_apply', 'founder_pitch'];
/** The answers West Peek OS reads. Nothing else a form sends leaves this site for it. */
export const FOUNDER_FIELDS = ['name', 'email', 'company_website', 'company', 'city', 'description', 'primary_customer', 'community_leverage', 'deck'];
export const HELD_PREFIX = 'founder:';
export const HELD_TTL_SECONDS = 30 * 24 * 3600;
/** The site waits this long for the mailer, twice: inside the 30 s a Pages Function has. */
export const SITE_WAIT_MS = 8000;
/** The mailer answers before the site gives up; the :25 cron waits longer. */
export const DOOR_WAIT_MS = 6000;
export const DRAIN_WAIT_MS = 20000;
export const DRAIN_LIMIT = 10;

/**
 * Who goes to Deal flow (owner, 28 Dec 2026: "real description, deck optional"; joinwestpeek.com people never do). A deck is
 * not asked for. Whether the words are real is the spam read's call (lead-screen.mjs), made in lead.js beside this: an
 * entry it holds never gets here, and one with a deck (never held) that it reads as spam is emailed but not handed over.
 */
export function founderDealWanted({ site, leadType, lane, isProbe, isTest, description }) {
  return site === 'ventures' && FOUNDER_FORMS.includes(leadType) && lane === 'checked' && isProbe === false && isTest === false && Boolean(String(description ?? '').trim());
}

export function founderHandoff({ submissionId, host, form, fields, deck, delivered, receivedAt }) {
  const answers = {};
  for (const key of FOUNDER_FIELDS) {
    const value = String(fields?.[key] ?? '').trim();
    if (value) answers[key] = value;
  }
  return { submission_id: submissionId, form, host, lane: 'checked', test: false, received_at: receivedAt, delivered, fields: answers, deck: deck || null };
}

async function within(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((r) => { timer = setTimeout(() => r(null), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The site's side. 'ok' (filed) | 'with_mailer' (the mailer holds it, or has alarmed about it) |
 * 'failed' (nobody has it: lead.js reports it, and the founder is added by hand). Never throws.
 */
export async function sendFounderDeal(env, handoff, { callMailer, waitMs = SITE_WAIT_MS } = {}) {
  if (!callMailer) return 'failed';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await within(callMailer(env, '/founder-deal', handoff), waitMs);
      const body = res ? await res.json().catch(() => null) : null;
      if (res && res.ok && body && body.ok === true) return body.status === 'filed' ? 'ok' : 'with_mailer';
    } catch { /* tried again below */ }
  }
  console.error('founder deal not handed over', JSON.stringify({ count: 1, form: handoff.form }));
  return 'failed';
}

// ---- forms-mailer side -------------------------------------------------------------------------

/** { state: 'filed' | 'refused' | 'waiting', reason }. Only West Peek OS saying so ends a hand-off. */
async function knock(env, handoff, waitMs) {
  if (!env.WPOS) return { state: 'waiting', reason: 'no_binding' };
  try {
    const answer = await within(env.WPOS.file(handoff), waitMs);
    if (answer && answer.ok === true) return { state: 'filed', reason: answer.outcome };
    if (answer && answer.ok === false && answer.retry === false) return { state: 'refused', reason: String(answer.reason).slice(0, 40) };
    return { state: 'waiting', reason: answer ? String(answer.reason || 'unreadable_answer').slice(0, 40) : 'no_answer_in_time' };
  } catch (err) {
    return { state: 'waiting', reason: `threw_${String(err?.name || 'Error').slice(0, 40)}` };
  }
}

/** False when an alarm that was due reached nobody: a refused hand-off is then kept, not dropped. */
async function alarm(env, outcome, send, now) {
  try {
    const { alarms, fixed } = await applyOutcome(env.ALARMS, outcome, now);
    let told = true;
    for (const a of alarms) if ((await send(alarmEmail(a)))?.sent === 0) told = false;
    for (const f of fixed) await send(fixedEmail(f));
    return told;
  } catch (err) {
    console.error(`NAMED STOP [FOUNDER_DEAL_ALARM_NOT_SENT] ${String(err?.message || err).slice(0, 200)}`);
    return false;
  }
}

const about = (handoff, reason) => ({ host: handoff.host, form: handoff.form, detail: `received ${handoff.received_at}; ${reason}` });

/** One hand-off from the site. Kept first, so a West Peek OS outage cannot lose it. */
export async function fileFounderDeal(env, handoff, { send, waitMs = DOOR_WAIT_MS, now = Date.now() } = {}) {
  if (!handoff || !/^[A-Za-z0-9_-]{8,80}$/.test(String(handoff.submission_id || '')) || !FOUNDER_FORMS.includes(handoff.form)) {
    return { ok: false, error: 'malformed', status: 400 };
  }
  const key = `${HELD_PREFIX}${handoff.submission_id}`;
  let held = false;
  try {
    await env.ALARMS.put(key, JSON.stringify(handoff), { expirationTtl: HELD_TTL_SECONDS });
    held = true;
  } catch (err) {
    console.error(`OUTPUT founder-deal NAMED_STOP=NOT_HELD ${String(err?.message || err).slice(0, 200)}`);
  }
  const result = await knock(env, handoff, waitMs);
  console.log(`OUTPUT founder-deal state=${result.state} reason=${result.reason} held=${held}`);
  if (result.state === 'waiting') return held ? { ok: true, status: 'queued' } : { ok: false, error: 'not_held', status: 503 };
  let told = true;
  if (result.state === 'refused') {
    // Kept nowhere: the site reports it instead, so a person still hears of it.
    if (!held) return { ok: false, error: 'not_held', status: 503 };
    told = await alarm(env, { ...about(handoff, `reason ${result.reason}`), founder_deal: 'refused' }, send, now);
  }
  if (held && told) {
    // Left behind, it is filed again by the cron and answered "duplicate": nothing is doubled.
    try { await env.ALARMS.delete(key); } catch { /* the cron removes it */ }
  }
  return { ok: true, status: result.state };
}

/** The :25 cron: everything still held is tried again. Alarms while any is stuck; says when clear. */
export async function drainFounderDeals(env, { send, waitMs = DRAIN_WAIT_MS, now = Date.now() } = {}) {
  const count = { filed: 0, refused: 0, waiting: 0, unread: 0 };
  let liveStuck = null;
  let previewStuck = null;
  const keys = [];
  let listed;
  try {
    do {
      listed = await env.ALARMS.list({ prefix: HELD_PREFIX, ...(listed?.cursor ? { cursor: listed.cursor } : {}) });
      keys.push(...(listed.keys || []));
    } while (listed.list_complete === false && listed.cursor);
  } catch (err) {
    console.error(`NAMED STOP [FOUNDER_QUEUE_UNREADABLE] ${String(err?.message || err).slice(0, 200)}`);
    return { ...count, stop: 'FOUNDER_QUEUE_UNREADABLE' };
  }
  // Oldest first (a row expires HELD_TTL_SECONDS after it was written; KV itself lists by name). With more than
  // DRAIN_LIMIT waiting, each hour starts where the last one stopped and wraps round, so rows that stay stuck never
  // keep the others from a try.
  const names = keys.sort((a, b) => (a.expiration || 0) - (b.expiration || 0) || a.name.localeCompare(b.name)).map((k) => k.name);
  const start = names.length > DRAIN_LIMIT ? (Math.floor(now / 3600000) * DRAIN_LIMIT) % names.length : 0;
  for (const key of [...names.slice(start), ...names.slice(0, start)].slice(0, DRAIN_LIMIT)) {
    let handoff;
    try {
      const raw = await env.ALARMS.get(key);
      if (raw === null) continue;
      handoff = JSON.parse(raw);
    } catch (err) {
      count.unread += 1;
      console.error(`NAMED STOP [FOUNDER_HELD_UNREADABLE] ${String(err?.message || err).slice(0, 200)}`);
      continue;
    }
    const result = await knock(env, handoff, waitMs);
    count[result.state] += 1;
    if (result.state === 'waiting') {
      const waiting = about(handoff, `reason ${result.reason}`);
      if (isBranchPreview(handoff.host)) previewStuck = waiting;
      else liveStuck = waiting;
      continue;
    }
    if (result.state === 'refused' && !(await alarm(env, { ...about(handoff, `reason ${result.reason}`), founder_deal: 'refused' }, send, now))) continue;
    try { await env.ALARMS.delete(key); } catch { /* answered "duplicate" next hour */ }
  }
  if (previewStuck) await alarm(env, { ...previewStuck, founder_deal: 'waiting' }, send, now);
  if (liveStuck) await alarm(env, { ...liveStuck, founder_deal: 'waiting' }, send, now);
  else if (!count.unread && names.length <= DRAIN_LIMIT && listed.list_complete !== false) await alarm(env, { founder_deal: 'drained' }, send, now);
  if (names.length) console.log(`OUTPUT founder-deal drain ${JSON.stringify({ held: names.length, ...count })}`);
  return count;
}

/**
 * "Delete my info": the waiting hand-offs (kept 30 days, deck included) of ONE person, meaning the rows whose own email
 * answer is that address. A row that only mentions it is somebody else's: listed for a person to look at, never
 * removed. `store` is removeHeldByEmail's. A row that cannot be read is listed in `unreadable`; a failed list or delete
 * throws, so "nothing found" is never said on a failed read.
 */
export async function removeFounderHandoffsByEmail(store, email, { dryRun = false } = {}) {
  const want = removalAddress(email);
  const whole = wholeAddress(want);
  const keys = await store.list(HELD_PREFIX);
  const matched = [];
  const removed = [];
  const mentions = [];
  const unreadable = [];
  for (const key of keys) {
    let fields = null;
    try { fields = JSON.parse(await store.get(key)).fields; } catch { fields = null; }
    if (!fields || typeof fields !== 'object') { unreadable.push(key); continue; }
    if (String(fields.email || '').trim().toLowerCase() !== want) {
      if (Object.values(fields).some((v) => whole.test(String(v).toLowerCase()))) mentions.push(key);
      continue;
    }
    matched.push(key);
    if (!dryRun) { await store.delete(key); removed.push(key); }
  }
  return { matched, removed, mentions, unreadable, scanned: keys.length };
}
