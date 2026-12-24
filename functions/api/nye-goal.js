/**
 * joinwestpeek.com/nye, the 2027 goal wall (Scooter's ask, 24 Dec 2026).
 *
 * GET  -> { ok, count, goals: [{ goal_id, goal, label }], turnstile_site_key }. A wall that could not
 *         be read is 503 ok:false with NO count (never "0 goals"). The key is still sent, so the form
 *         can run its bot check.
 * POST -> saves one goal in Network OS (the guest becomes a community member; the goal is linked to
 *         their record). It is not /api/lead on purpose: that route emails the partners.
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
export const LIMITS = { name: 80, email: 140, city: 40, describe: 40, goal: 180, wall_name: 40 };
// The describe choices and how each reads on the wall, as Network OS words it (functions/_shared/goals.ts there).
const DESCRIPTORS = { creative: 'A creative', entrepreneur: 'An entrepreneur', professional: 'A professional', 'community member': 'A community member' };
const DESCRIBES = ['', ...Object.keys(DESCRIPTORS)];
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
    const type = request.headers.get('content-type') || '';
    const raw = type.includes('application/json')
      ? Object.entries((await request.json()) || {})
      : [...(await request.formData()).entries()];
    return Object.fromEntries(raw.filter(([, v]) => typeof v === 'string'));
  } catch {
    return null;
  }
}

/** The six things a guest types, on one line each, or { error } naming the first one that is wrong. */
export function readEntry(fields) {
  const entry = {};
  for (const [key, max] of Object.entries(LIMITS)) {
    const value = String(fields[key] ?? '').replace(/\s+/g, ' ').trim();
    if (value.length > max) return { error: 'too_long', field: key };
    entry[key] = value;
  }
  for (const key of ['name', 'email', 'city', 'goal']) {
    if (!entry[key]) return { error: 'missing_field', field: key };
  }
  if (!looksLikeEmail(entry.email)) return { error: 'invalid_email', field: 'email' };
  entry.describe = entry.describe.toLowerCase();
  if (!DESCRIBES.includes(entry.describe)) return { error: 'invalid', field: 'describe' };
  return { entry };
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

  const { entry, error, field } = readEntry(fields);
  if (error) return json({ ok: false, error, field }, 422);

  const quota = await countSubmission(env, request, lane);
  if (quota === 'over') return json({ ok: false, error: 'rate_limited' }, 429);
  if (quota === 'unreadable' && lane === 'unchecked') {
    return json({ ok: false, error: 'try_again', message: 'We could not add that just now. Please try again in a few minutes.' }, 503);
  }

  const read = await screenRead(env, { host, form: FORM_NAME, lane, fields: entry });
  const label = entry.wall_name || `${DESCRIPTORS[entry.describe] || DESCRIPTORS['community member']} in ${entry.city}`;
  if (read?.action === 'hold') {
    console.error('nye held', JSON.stringify({ reason: 'spam_read', lane, host }));
    return json({ ok: true, card: { goal: entry.goal, label }, wall_status: 'held' }, 200);
  }
  const wallStatus = read?.reason === 'real' && botCheck === 'ok' ? 'shown' : 'held';

  const id = submissionId();
  const saved = await postGoal(env, {
    submission_id: id,
    host,
    ...entry,
    intro_opt_in: String(fields.intro_opt_in ?? '') === 'yes',
    wall_status: wallStatus,
    test: isTestInquiry(fields, request.url, env)
  });
  if (saved.state !== 'ok' || saved.data?.ok !== true) {
    console.error('nye not saved', JSON.stringify({ state: saved.state, status: saved.status, reason: saved.error, host }));
    return json({ ok: false, error: 'not_saved', fallback_email: FALLBACK_EMAIL.community }, 503);
  }
  return json({ ok: true, card: { goal: entry.goal, label }, wall_status: wallStatus }, 200);
}
