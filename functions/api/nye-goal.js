/**
 * joinwestpeek.com/nye, the 2027 goal wall (Scooter's ask, 24 Dec 2026).
 *
 * GET  -> { ok, count, goals: [{ goal_id, goal, label }], turnstile_site_key }. A wall that could not
 *         be read is 503 ok:false with NO count (never "0 goals"). The key is still sent, so the form
 *         can run its bot check.
 * POST -> saves one goal in Network OS (the guest becomes a community member; the goal is linked to
 *         their record). It is not /api/lead on purpose: that route emails the partners. With
 *         kind=details it adds the optional "Tell us more" answers to the sender's own goal.
 *
 * Same guards as the site's other forms (functions/api/lead.js): same origin, Turnstile, honeypot,
 * the daily caps, the model's spam read. The public wall never carries an email. A goal is public
 * only when the read says 'real' AND the bot check passed; anything else is kept 'held' for a
 * partner to show. A clear spam read is not saved at all and is answered like a held one.
 */

import {
  siteForHost, isLocalHost, isPreviewHost, sameOrigin, turnstileState, verifyTurnstile, looksLikeEmail,
  isTestInquiry, countSubmission, screenRead, HONEYPOT_FIELDS, TURNSTILE_FIELD, FALLBACK_EMAIL
} from './lead.js';
import { fetchGoals, postGoal, submissionId } from '../_lib/network-os.mjs';

export const FORM_NAME = 'nye_goal_2027';
// The same limits the Network OS door holds (functions/api/intake/goals-2027.ts there).
export const LIMITS = { name: 80, email: 140, city: 40, describe: 40, goal: 180 };
// The optional "Tell us more" answers, asked after the goal is saved. Never shown on the wall.
export const DETAIL_LIMITS = { work: 120, linkedin: 240, instagram: 60, website: 240 };
// The describe choices and how each reads on the wall, as Network OS words it (functions/_shared/goals.ts there).
// '' and 'community member' are what a page cached from before the five roles can still send.
const DESCRIPTORS = {
  creative: 'A creative', entrepreneur: 'An entrepreneur', professional: 'A professional',
  student: 'A student', investor: 'An investor', 'community member': 'A community member'
};
const DESCRIBES = ['', ...Object.keys(DESCRIPTORS)];
// The wall shows goal, role and city, so those two typed fields refuse contact details (Scooter's demo).
const CITY_ALLOWED = /^[\p{L}\p{M}\s.,’'()-]+$/u;
const CONTACT_IN_GOAL = /@|(?:\+?\d[\s().-]*){7,}|https?:\/\//i;
const MAX_BODY_BYTES = 16 * 1024;

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
  });
}

/** The wall lives on the community site only. Its host, or null. */
function communityHost(request) {
  const host = new URL(request.url).hostname.toLowerCase();
  return siteForHost(host) === 'community' || isLocalHost(host) ? host : null;
}

export async function onRequestGet({ request, env }) {
  const host = communityHost(request);
  if (!host) return json({ ok: false, error: 'not_found' }, 404);
  const key = turnstileState(env, host) === 'ok' ? String(env.TURNSTILE_SITE_KEY).trim() : '';
  const bot = key ? { turnstile_site_key: key } : {};
  // Previews show the TEST rows so the wall can be tried end to end; the live wall never does.
  const wall = await fetchGoals(env, { includeTest: isPreviewHost(host) });
  const data = wall.state === 'ok' ? wall.data : null;
  if (!data || !Array.isArray(data.goals) || !Number.isInteger(data.count)) {
    console.error('nye wall unread', JSON.stringify({ state: wall.state }));
    return json({ ok: false, error: 'wall_unread', ...bot }, 503);
  }
  // Named fields only: whatever else the door ever sends stays server-side.
  const goals = data.goals.map((g) => ({ goal_id: String(g.goal_id), goal: String(g.goal), label: String(g.label) }));
  return json({ ok: true, count: data.count, goals, ...bot }, 200);
}

/** The body as strings, or null when it cannot be read or is far too big for this form. */
async function readFields(request) {
  if (Number(request.headers.get('content-length') || 0) > MAX_BODY_BYTES) return null;
  try {
    if (!request.body) return null;
    const reader = request.body.getReader();
    const bytes = new Uint8Array(MAX_BODY_BYTES);
    let length = 0;
    try {
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        if (length + chunk.value.byteLength > MAX_BODY_BYTES) {
          void reader.cancel().catch(() => {});
          return null;
        }
        bytes.set(chunk.value, length);
        length += chunk.value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    const type = request.headers.get('content-type') || '';
    const body = new Response(bytes.subarray(0, length), { headers: { 'content-type': type } });
    const raw = type.includes('application/json')
      ? Object.entries((await body.json()) || {})
      : [...(await body.formData()).entries()];
    return Object.fromEntries(raw.filter(([, v]) => typeof v === 'string'));
  } catch {
    return null;
  }
}

/** Each named field on one line, or { error } naming the first one that is too long. */
function readLines(fields, limits) {
  const entry = {};
  for (const [key, max] of Object.entries(limits)) {
    const value = String(fields[key] ?? '').replace(/\s+/g, ' ').trim();
    if (value.length > max) return { error: 'too_long', field: key };
    entry[key] = value;
  }
  return { entry };
}

/** The five things a guest types, or { error } naming the first one that is wrong. */
export function readEntry(fields) {
  const { entry, error, field } = readLines(fields, LIMITS);
  if (error) return { error, field };
  for (const key of ['name', 'email', 'city', 'goal']) {
    if (!entry[key]) return { error: 'missing_field', field: key };
  }
  if (!looksLikeEmail(entry.email)) return { error: 'invalid_email', field: 'email' };
  if (!CITY_ALLOWED.test(entry.city)) return { error: 'invalid_city', field: 'city' };
  if (CONTACT_IN_GOAL.test(entry.goal)) return { error: 'contact_in_goal', field: 'goal' };
  entry.describe = entry.describe.toLowerCase();
  if (!DESCRIBES.includes(entry.describe)) return { error: 'invalid', field: 'describe' };
  return { entry };
}

/** The "Tell us more" answers with the goal they belong to, or { error }. */
export function readDetails(fields) {
  const { entry, error, field } = readLines(fields, DETAIL_LIMITS);
  if (error) return { error, field };
  if (!Object.values(entry).some(Boolean)) return { error: 'missing_field', field: 'work' };
  const email = String(fields.email ?? '').trim();
  if (!looksLikeEmail(email)) return { error: 'invalid_email', field: 'email' };
  const ref = String(fields.ref ?? '').trim();
  if (!/^sub_[\w-]{8,80}$/.test(ref)) return { error: 'missing_field', field: 'ref' };
  return { entry: { kind: 'details', submission_id: ref, email, ...entry } };
}

function notSaved(saved, host) {
  console.error('nye not saved', JSON.stringify({ state: saved.state, status: saved.status, reason: saved.error, host }));
  return json({ ok: false, error: 'not_saved', fallback_email: FALLBACK_EMAIL.community }, 503);
}

export async function onRequestPost({ request, env }) {
  const host = communityHost(request);
  if (!host) return json({ ok: false, error: 'not_found' }, 404);
  const fields = await readFields(request);
  if (!fields) return json({ ok: false, error: 'bad_request' }, 400);

  if (!sameOrigin(request, host)) {
    console.error('nye dropped', JSON.stringify({ reason: 'origin', host }));
    // What lead.js answers a replayed post: nothing saved, and 202 so it is not counted as a lead.
    return json({ ok: true }, 202);
  }
  if (turnstileState(env, host) !== 'ok') return json({ ok: false, error: 'bot_check_not_configured' }, 503);
  const botCheck = await verifyTurnstile(String(fields[TURNSTILE_FIELD] ?? '').trim(), env, request);
  if (botCheck === 'failed') return json({ ok: false, error: 'bot_check_failed' }, 400);
  const lane = botCheck === 'ok' ? 'checked' : 'unchecked';
  if (botCheck !== 'ok' && HONEYPOT_FIELDS.some((f) => String(fields[f] ?? '').trim())) {
    console.error('nye refused', JSON.stringify({ reason: 'trap_filled', host }));
    return json({ ok: false, error: 'not_sent' }, 422);
  }

  const details = String(fields.kind ?? '') === 'details';
  const { entry, error, field } = details ? readDetails(fields) : readEntry(fields);
  if (error) return json({ ok: false, error, field }, 422);

  // A checked "Tell us more" is not counted: it can only add to the sender's own goal (Network OS
  // wants its reference AND email), and counting it would halve the goals one party's wifi can send.
  const quota = details && lane === 'checked' ? 'ok' : await countSubmission(env, request, lane);
  if (quota === 'over') return json({ ok: false, error: 'rate_limited' }, 429);
  if (quota === 'unreadable' && lane === 'unchecked') {
    return json({ ok: false, error: 'try_again', message: 'We could not add that just now. Please try again in a few minutes.' }, 503);
  }

  if (details) {
    const added = await postGoal(env, entry);
    if (added.state !== 'ok' || added.data?.ok !== true) return notSaved(added, host);
    return json({ ok: true }, 200);
  }

  const read = await screenRead(env, { host, form: FORM_NAME, lane, fields: entry });
  const label = `${DESCRIPTORS[entry.describe] || DESCRIPTORS['community member']} in ${entry.city}`;
  // `ref` lets this guest, and nobody else, add "Tell us more" answers. A held spam read gets one too,
  // so the two replies cannot be told apart.
  const id = submissionId();
  if (read?.action === 'hold') {
    console.error('nye held', JSON.stringify({ reason: 'spam_read', lane, host }));
    return json({ ok: true, card: { goal: entry.goal, label }, wall_status: 'held', ref: id }, 200);
  }
  const wallStatus = read?.reason === 'real' && botCheck === 'ok' ? 'shown' : 'held';

  const saved = await postGoal(env, {
    submission_id: id,
    host,
    ...entry,
    intro_opt_in: String(fields.intro_opt_in ?? '') === 'yes',
    offer_help: String(fields.offer_opt_in ?? '') === 'yes',
    wall_status: wallStatus,
    test: isTestInquiry(fields, request.url, env)
  });
  if (saved.state !== 'ok' || saved.data?.ok !== true) return notSaved(saved, host);
  return json({ ok: true, card: { goal: entry.goal, label }, wall_status: wallStatus, ref: id }, 200);
}
