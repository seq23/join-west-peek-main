/**
 * joinwestpeek.com/nye, the 2027 goal wall (Scooter's ask, 24 Dec 2026).
 *
 * GET  -> { ok, count, goals: [{ goal_id, goal, label, role, open_to_intros, matched }], features,
 *         approved_offers, matches, preview, turnstile_site_key }. A wall that could not be read is 503
 *         ok:false with NO count (never "0 goals"). The key is still sent, so the form can run its bot
 *         check. ?form=1 (what each form asks) answers the key only, without reading the wall.
 * POST -> saves one goal in Network OS (the guest becomes a community member; the goal is linked to
 *         their record). It is not /api/lead on purpose: that route emails the partners. With
 *         kind=details it adds the optional "Tell us more" answers to the sender's own goal;
 *         kind=wants adds "What would help most with yours?"; kind=offer is "I can help with that"
 *         (it waits for a partner's approval); kind=reply is the goal owner's one-time link
 *         (/nye/reply: yes / not now). Nothing here sends an introduction or any email.
 *
 * Same guards as the site's other forms (functions/api/lead.js): same origin, Turnstile, honeypot,
 * the daily caps, the model's spam read. The public wall never carries an email. A goal is public
 * only when the read says 'real' AND the bot check passed; anything else is kept 'held' for a
 * partner to show. A clear spam read of a goal is not saved and is answered like a held one; a
 * spam read of an offer is saved marked `suspect`, because a partner reads every offer anyway.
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
// What the owner can tick after a goal is in, and how a helper can offer. Form field -> stored value.
export const HELP_CHOICES = { help_workshop: 'workshop', help_mastermind: 'mastermind', help_dinner: 'dinner', help_pitch: 'pitch' };
export const OFFER_CHOICES = { how_intro: 'intro', how_feedback: 'feedback', how_call: 'call', how_advice: 'advice' };
export const TOPIC_MAX = 300;
export const NOTE_MAX = 500;
const GOAL_REF = /^sub_[\w-]{8,80}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,200}$/;
// Shown on a preview only, while Network OS cannot mark a real goal open to introductions.
const SAMPLE_CARD = { goal_id: 'sample', goal: 'Sample: open a neighborhood bakery', label: 'An entrepreneur in Atlanta', role: 'entrepreneur', open_to_intros: true, matched: false, sample: true };
// The describe choices and how each reads on the wall, as Network OS words it (functions/_shared/goals.ts there).
// '' and 'community member' are what a page cached from before the five roles can still send.
const DESCRIPTORS = {
  creative: 'A creative', entrepreneur: 'An entrepreneur', professional: 'A professional',
  student: 'A student', investor: 'An investor', 'community member': 'A community member'
};
const DESCRIBES = ['', ...Object.keys(DESCRIPTORS)];
// The wall's "I want to help [role]" filter. The role is already public: it opens each card's label.
const roleOf = (label) => Object.keys(DESCRIPTORS).find((k) => k !== 'community member' && label.startsWith(`${DESCRIPTORS[k]} in `)) || '';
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
  if (new URL(request.url).searchParams.has('form')) return json({ ok: true, ...bot }, 200);
  const preview = isPreviewHost(host);
  const wall = await fetchGoals(env, { includeTest: preview });
  const data = wall.state === 'ok' ? wall.data : null;
  if (!data || !Array.isArray(data.goals) || !Number.isInteger(data.count)) {
    console.error('nye wall unread', JSON.stringify({ state: wall.state }));
    return json({ ok: false, error: 'wall_unread', ...bot }, 503);
  }
  // Named fields only: whatever else the door ever sends stays server-side.
  const goals = data.goals.map((g) => ({
    goal_id: String(g.goal_id), goal: String(g.goal), label: String(g.label), role: roleOf(String(g.label)),
    open_to_intros: g.open_to_intros === true, matched: g.matched === true
  }));
  // Network OS counts approved offers only once it can save answers and offers, so the number is the switch.
  const features = Number.isInteger(data.approved_offers) ? ['help', 'offers'] : [];
  if (preview && !features.includes('offers')) goals.unshift(SAMPLE_CARD);
  // A number the door did not send is left out, so the page shows none rather than a false 0.
  const numbers = {};
  for (const key of ['approved_offers', 'matches']) {
    if (Number.isInteger(data[key]) && data[key] >= 0) numbers[key] = data[key];
  }
  return json({ ok: true, count: data.count, goals, features, ...numbers, preview, ...bot }, 200);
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
  if (!GOAL_REF.test(ref)) return { error: 'missing_field', field: 'ref' };
  return { entry: { kind: 'details', submission_id: ref, email, ...entry } };
}

const ticked = (fields, choices) => Object.keys(choices).filter((k) => String(fields[k] ?? '') === 'yes').map((k) => choices[k]);

/** "What would help most with yours?" for the sender's own goal, or { error }. */
export function readWants(fields) {
  const { entry, error, field } = readLines(fields, { topic: TOPIC_MAX });
  if (error) return { error, field };
  const wants = ticked(fields, HELP_CHOICES);
  if (!wants.length && !entry.topic) return { error: 'missing_field', field: 'wants' };
  const email = String(fields.email ?? '').trim();
  if (!looksLikeEmail(email)) return { error: 'invalid_email', field: 'email' };
  const ref = String(fields.ref ?? '').trim();
  if (!GOAL_REF.test(ref)) return { error: 'missing_field', field: 'ref' };
  return { entry: { kind: 'wants', submission_id: ref, email, wants, topic: entry.topic } };
}

/**
 * "I can help with that", or { error }. The goal owner is shown the helper's first name and note, with
 * no email address in them, so neither field may carry contact details.
 */
export function readOffer(fields) {
  const { entry, error, field } = readLines(fields, { name: LIMITS.name, email: LIMITS.email, note: NOTE_MAX });
  if (error) return { error, field };
  const goal_id = String(fields.goal_id ?? '').trim();
  if (!/^[\w-]{4,80}$/.test(goal_id) || goal_id === SAMPLE_CARD.goal_id) return { error: 'missing_field', field: 'goal_id' };
  const ways = ticked(fields, OFFER_CHOICES);
  if (!ways.length) return { error: 'missing_field', field: 'ways' };
  for (const key of ['name', 'email']) if (!entry[key]) return { error: 'missing_field', field: key };
  if (!looksLikeEmail(entry.email)) return { error: 'invalid_email', field: 'email' };
  for (const key of ['name', 'note']) if (CONTACT_IN_GOAL.test(entry[key])) return { error: 'contact_in_offer', field: key };
  return { entry: { kind: 'offer', goal_id, ways, ...entry } };
}

/** The goal owner's one-time link: yes, or not now. The token is the only key. */
async function ownerReply(env, fields) {
  const token = String(fields.token ?? '').trim();
  if (!TOKEN.test(token)) return json({ ok: false, error: 'offer_not_found' }, 404);
  const answer = String(fields.answer ?? '');
  if (answer !== 'yes' && answer !== 'not_now') return json({ ok: false, error: 'invalid', field: 'answer' }, 422);
  const got = await postGoal(env, { kind: 'reply', submission_id: submissionId(), token, answer });
  if (got.state === 'not_found' || got.status === 404) return json({ ok: false, error: 'offer_not_found' }, 404);
  if (got.error === 'already_answered') return json({ ok: false, error: 'already_answered' }, 409);
  if (got.state !== 'ok') return json({ ok: false, error: 'try_again' }, 503);
  return json({ ok: true, answer }, 200);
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
  // No bot check here: only the person holding the one-time token can read or answer an offer.
  if (fields.kind === 'reply') {
    // Capped like any unchecked send, so guessed tokens cannot run the door without end.
    if (await countSubmission(env, request, 'unchecked') === 'over') return json({ ok: false, error: 'rate_limited' }, 429);
    return ownerReply(env, fields);
  }
  if (turnstileState(env, host) !== 'ok') return json({ ok: false, error: 'bot_check_not_configured' }, 503);
  const botCheck = await verifyTurnstile(String(fields[TURNSTILE_FIELD] ?? '').trim(), env, request);
  if (botCheck === 'failed') return json({ ok: false, error: 'bot_check_failed' }, 400);
  const lane = botCheck === 'ok' ? 'checked' : 'unchecked';
  if (botCheck !== 'ok' && HONEYPOT_FIELDS.some((f) => String(fields[f] ?? '').trim())) {
    console.error('nye refused', JSON.stringify({ reason: 'trap_filled', host }));
    return json({ ok: false, error: 'not_sent' }, 422);
  }

  const kind = String(fields.kind ?? '');
  const details = kind === 'details' || kind === 'wants';
  const reader = { details: readDetails, wants: readWants, offer: readOffer }[kind] || readEntry;
  const { entry, error, field } = reader(fields);
  if (error) return json({ ok: false, error, field }, 422);

  // A checked "Tell us more" or "what would help" is not counted: it can only add to the sender's own goal (Network OS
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

  if (kind === 'offer') {
    const spam = await screenRead(env, { host, form: 'nye_help_offer', lane, fields: entry });
    // A partner reads every offer before it goes anywhere, so a spam read only marks it: a wrong call
    // would otherwise lose a real offer the helper was told is in.
    const sent = await postGoal(env, { submission_id: submissionId(), host, ...entry, suspect: spam?.action === 'hold', test: isTestInquiry(fields, request.url, env) });
    if (sent.error === 'not_open' || sent.error === 'goal_not_found') return json({ ok: false, error: 'goal_not_open' }, 409);
    if (sent.state !== 'ok') return notSaved(sent, host);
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
