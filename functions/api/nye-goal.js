/**
 * joinwestpeek.com/nye, the 2027 goal wall (Scooter's ask, 24 Dec 2026).
 *
 * GET  -> { ok, count, goals: [{ goal_id, goal, label, role, open_to_intros, matched }], features,
 *         approved_offers, matches, preview, turnstile_site_key }. A wall that could not be read is 503
 *         ok:false with NO count (never "0 goals"). The key is still sent, so the form can run its bot
 *         check. ?form=1 (what each form asks) answers the key only, without reading the wall.
 * POST -> saves one goal in Network OS (the guest becomes a community member; the goal is linked to
 *         their record). It is not /api/lead on purpose: that route emails the partners. With
 *         kind=details it adds the optional "Tell us a little more" answers to the sender's own goal;
 *         kind=wants adds what would help most and how they could help; kind=offer is the one-tap
 *         "I can help": the sender is named by their own goal's reference and email, and it
 *         lands flagged on the partner's goals sheet. Nothing here sends an introduction or any email.
 *
 * Same guards as the site's other forms (functions/api/lead.js): same origin, Turnstile, honeypot,
 * the daily caps, the model's spam read. The public wall never carries an email. A goal is public
 * only when the read says 'real' AND the bot check passed; anything else is kept 'held' for a
 * partner to show. A clear spam read of a goal is not saved and is answered like a held one.
 */

import {
  siteForHost, isLocalHost, sameOrigin, turnstileState, verifyTurnstile, looksLikeEmail,
  isTestInquiry, countSubmission, screenRead, HONEYPOT_FIELDS, TURNSTILE_FIELD, FALLBACK_EMAIL,
  previewRoute, previewReadEnv, asksPreviewData
} from './lead.js';
import { fetchGoals, goalSubmissionId, postGoal, submissionId } from '../_lib/network-os.mjs';
import { sharedRead } from '../_lib/shared-read.mjs';
import { hasWebAddress } from '../_lib/web-address.mjs';

export const FORM_NAME = 'nye_goal_2027';
// The same limits the Network OS door holds (functions/api/intake/goals-2027.ts there).
export const LIMITS = { name: 80, email: 140, city: 40, describe: 40, goal: 180, need: 180 };
// The optional "Tell us more" answers, asked after the goal is saved. Never shown on the wall.
export const DETAIL_LIMITS = { pain_point: 200, industry: 200, work: 120, linkedin: 240, instagram: 60, website: 240 };
// What the owner can tick after a goal is in, and how they could help someone else. Form field -> stored value.
export const HELP_CHOICES = { help_workshop: 'workshop', help_mastermind: 'mastermind', help_dinner: 'dinner', help_pitch: 'pitch' };
export const OFFER_CHOICES = { how_intro: 'intro', how_feedback: 'feedback', how_call: 'call', how_advice: 'advice' };
const GOAL_REF = /^sub_[\w-]{8,80}$/;
// Shown on a preview only, while Network OS cannot mark a real goal open to introductions.
const SAMPLE_CARD = { goal_id: 'sample', goal: 'Sample: open a neighborhood bakery', label: 'An entrepreneur in Atlanta', need: 'Sample: an introduction to a landlord', role: 'entrepreneur', open_to_intros: true, matched: false, sample: true };
// The describe choices and how each reads on the wall, as Network OS words it (functions/_shared/goals.ts there).
// '' and 'community member' are what a page cached from before the five roles can still send.
const DESCRIPTORS = {
  creative: 'A creative', entrepreneur: 'An entrepreneur', professional: 'A professional',
  student: 'A student', investor: 'An investor', 'community member': 'A community member'
};
const DESCRIBES = ['', ...Object.keys(DESCRIPTORS)];
// The wall's "I want to help [role]" filter. The role is already public: it opens each card's label.
const roleOf = (label) => Object.keys(DESCRIPTORS).find((k) => k !== 'community member' && label.startsWith(`${DESCRIPTORS[k]} in `)) || '';
// The wall shows goal, need, role and city, so those typed fields refuse contact details (Scooter's demo).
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

// Google allows only so many sheet reads a minute, and the wall shares them with the homepage count and
// with saving a goal: a burst on a cold wall failed them all (28 Dec 2026). So the live wall is kept at
// the edge and read by one visitor for everyone (_lib/shared-read.mjs). Under FRESH it is served as is;
// under EASY it is served while one request refreshes it; older than that it is read first, and the kept
// copy (up to LAST) stands in only when that read fails.
const FRESH_MS = 45_000;
const EASY_MS = 120_000;
const LAST_MS = 15 * 60_000;

/** The wall as Network OS has it now, in named fields only, or null when it could not be read. */
async function readWall(env, preview) {
  const wall = await fetchGoals(env, { includeTest: preview });
  const data = wall.state === 'ok' ? wall.data : null;
  if (!data || !Array.isArray(data.goals) || !Number.isInteger(data.count)) {
    console.error('nye wall unread', JSON.stringify({ state: wall.state }));
    return null;
  }
  // Named fields only: whatever else the door ever sends stays server-side.
  const goals = data.goals.map((g) => ({
    goal_id: String(g.goal_id), goal: String(g.goal), label: String(g.label), role: roleOf(String(g.label)),
    open_to_intros: g.open_to_intros === true, matched: g.matched === true,
    // What they need help with, on every goal. Network OS sends one only where its sender was told it shows;
    // one carrying an email, phone number or link (the form refuses those) is left off.
    need: CONTACT_IN_GOAL.test(String(g.need || '')) ? '' : String(g.need || '')
  }));
  // Network OS says `helping` only once it can save the answers and one-tap offers.
  return { count: data.count, goals, features: data.helping === true ? ['help', 'offers'] : [] };
}

const liveWall = (env, host, waitUntil) => sharedRead({
  key: `https://${host}/__edge/nye-wall-v2`,
  read: () => readWall(env, false),
  freshMs: FRESH_MS, easyMs: EASY_MS, lastMs: LAST_MS, waitUntil
});

export async function onRequestGet({ request, env, waitUntil }) {
  const host = communityHost(request);
  if (!host) return json({ ok: false, error: 'not_found' }, 404);
  const key = turnstileState(env, host) === 'ok' ? String(env.TURNSTILE_SITE_KEY).trim() : '';
  const bot = key ? { turnstile_site_key: key } : {};
  if (new URL(request.url).searchParams.has('form')) return json({ ok: true, ...bot }, 200);
  // A preview copy shows a visitor the live wall, read fresh. A test run (and a local run) reads the
  // preview's own wall with its TEST rows, so the wall can be tried end to end; the live wall never does.
  const readEnv = previewReadEnv(env, request);
  const preview = isLocalHost(host) || asksPreviewData(request);
  const wall = preview ? await readWall(env, true)
    : readEnv !== env ? await readWall(readEnv, false)
      : await liveWall(env, host, waitUntil);
  if (!wall) return json({ ok: false, error: 'wall_unread', ...bot }, 503);
  const { count, features } = wall;
  // Screen at the response boundary so copies already at the edge get the same protection.
  // A stored goal or label with a web address has nothing safe left to show; a need alone is just blanked.
  const publicGoals = wall.goals
    .filter((goal) => !hasWebAddress(goal.goal) && !hasWebAddress(goal.label))
    .map((goal) => hasWebAddress(goal.need) ? { ...goal, need: '' } : goal);
  const goals = preview && !features.includes('offers') ? [SAMPLE_CARD, ...publicGoals] : publicGoals;
  return json({ ok: true, count, goals, features, preview, ...bot }, 200);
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

/** The six things a guest types, or { error } naming the first one that is wrong. */
export function readEntry(fields) {
  const { entry, error, field } = readLines(fields, LIMITS);
  if (error) return { error, field };
  for (const key of ['name', 'email', 'city', 'goal', 'need']) {
    if (!entry[key]) return { error: 'missing_field', field: key };
  }
  if (!looksLikeEmail(entry.email)) return { error: 'invalid_email', field: 'email' };
  // Refused here, with a message, so nobody's words are saved and then left off the wall without a word.
  if (!CITY_ALLOWED.test(entry.city) || hasWebAddress(entry.city)) return { error: 'invalid_city', field: 'city' };
  for (const key of ['goal', 'need']) {
    if (CONTACT_IN_GOAL.test(entry[key]) || hasWebAddress(entry[key])) return { error: 'contact_in_goal', field: key };
  }
  entry.describe = entry.describe.toLowerCase();
  if (!DESCRIBES.includes(entry.describe)) return { error: 'invalid', field: 'describe' };
  // The page's hidden field: its sender saw "the help you need show on the public wall".
  if (fields.need_public === 'yes') entry.need_public = true;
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

/** The sender's own goal: its reference and the email it was added with, or { error }. */
function readOwn(fields) {
  const email = String(fields.email ?? '').trim();
  if (!looksLikeEmail(email) || email.length > LIMITS.email) return { error: 'invalid_email', field: 'email' };
  const ref = String(fields.ref ?? '').trim();
  if (!GOAL_REF.test(ref)) return { error: 'missing_field', field: 'ref' };
  return { own: { ref, email } };
}

/** "What would help most with yours?" and "How could you help someone else?", or { error }. */
export function readWants(fields) {
  const wants = ticked(fields, HELP_CHOICES);
  const ways = ticked(fields, OFFER_CHOICES);
  if (!wants.length && !ways.length) return { error: 'missing_field', field: 'wants' };
  const { own, error, field } = readOwn(fields);
  if (error) return { error, field };
  return { entry: { kind: 'wants', submission_id: own.ref, email: own.email, wants, ways } };
}

/**
 * "I can help", one tap: the goal, and the helper's own goal to say who they are. Network OS
 * takes the name, email and ways from that record, so nothing a caller types is carried.
 */
export function readOffer(fields) {
  const goal_id = String(fields.goal_id ?? '').trim();
  if (!/^[\w-]{4,80}$/.test(goal_id) || goal_id === SAMPLE_CARD.goal_id) return { error: 'missing_field', field: 'goal_id' };
  const { own, error, field } = readOwn(fields);
  if (error) return { error, field };
  return { entry: { kind: 'offer', goal_id, ...own } };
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

  const kind = String(fields.kind ?? '');
  // Each of these only acts on a goal the sender can name by reference AND email.
  const onOwnGoal = kind === 'details' || kind === 'wants' || kind === 'offer';
  const reader = { details: readDetails, wants: readWants, offer: readOffer }[kind] || readEntry;
  const { entry, error, field } = reader(fields);
  if (error) return json({ ok: false, error, field }, 422);

  // Checked, these are not counted: they act only on the sender's own goal (Network OS wants its reference
  // AND email), and counting them would use up the goals one party's wifi can send.
  // A preview copy writes where lead.js would: a real person into the live records, a TEST into the
  // preview's. Previews accept test keys, so every preview write is counted against the preview's caps.
  const route = previewRoute(env, fields, request.url);
  const quota = route.preview ? await countSubmission(env, request, 'preview')
    : onOwnGoal && lane === 'checked' ? 'ok' : await countSubmission(env, request, lane);
  if (quota === 'over') return json({ ok: false, error: 'rate_limited' }, 429);
  if (quota === 'unreadable' && (lane === 'unchecked' || route.preview)) {
    return json({ ok: false, error: 'try_again', message: 'We could not add that just now. Please try again in a few minutes.' }, 503);
  }

  if (onOwnGoal) {
    const payload = kind === 'offer'
      ? { submission_id: submissionId(), host, ...entry, test: isTestInquiry(fields, request.url, env) }
      : entry;
    let sent = await postGoal(route.env, payload);
    // These carry no name, so a tester whose goal is in the preview's records (TEST in their name) is routed live.
    // When the live records hold no record of the sender, ask the preview's; a refusal writes nothing.
    const unknownSender = kind === 'offer' ? 'helper_not_found' : 'goal_not_found';
    if (route.preview === 'real' && sent.error === unknownSender) {
      const retry = await postGoal({ ...env, WP_NETWORK_OS_INTAKE_URL: '' }, payload);
      // Take that answer only when it shows the preview knows the sender; else keep the live one (preview down too).
      if (retry.state === 'ok' || (kind === 'offer' && ['not_open', 'goal_not_found'].includes(retry.error))) sent = retry;
    }
    if (kind === 'offer') {
      if (sent.error === 'helper_not_found') return json({ ok: false, error: 'helper_not_found' }, 404);
      if (sent.error === 'not_open' || sent.error === 'goal_not_found') return json({ ok: false, error: 'goal_not_open' }, 409);
    }
    if (sent.state !== 'ok' || sent.data?.ok !== true) return notSaved(sent, host);
    return json({ ok: true }, 200);
  }

  const read = await screenRead(env, { host, form: FORM_NAME, lane, fields: entry });
  const label = `${DESCRIPTORS[entry.describe] || DESCRIPTORS['community member']} in ${entry.city}`;
  // `ref` lets this guest, and nobody else, add "Tell us more" answers. A held spam read gets one too,
  // so the two replies cannot be told apart.
  // The same goal sent again keeps its id, so a retry after a slow save never adds a second one. `goal_key` is
  // the page's own random value, kept until the goal is saved, so knowing the words and the email is not enough
  // to rebuild `ref`. A page without one (cached from before) gets the id it always got.
  const key = String(fields.goal_key ?? '');
  const nonce = /^[0-9a-f]{32}$/.test(key) ? [key] : [];
  const flags = { intro_opt_in: String(fields.intro_opt_in ?? '') === 'yes', offer_help: String(fields.offer_opt_in ?? '') === 'yes' };
  // A goal that is only the word TEST, or opens with the TEST marker, is never public (Scooter, 28 Dec 2026).
  const test = isTestInquiry(fields, request.url, env) || /^\W*test\W*$/i.test(entry.goal) || /^\W*TEST(?![A-Za-z])/.test(entry.goal);
  const id = await goalSubmissionId(env, [host, entry, flags, test, ...nonce]);
  if (read?.action === 'hold') {
    console.error('nye held', JSON.stringify({ reason: 'spam_read', lane, host }));
    return json({ ok: true, card: { goal: entry.goal, label }, wall_status: 'held', ref: id }, 200);
  }
  // A preview's bot check proves nothing, so a goal from one never goes straight onto the live wall.
  const wallStatus = read?.reason === 'real' && botCheck === 'ok' && route.preview !== 'real' ? 'shown' : 'held';

  const saved = await postGoal(route.env, {
    submission_id: id,
    host,
    ...entry,
    ...flags,
    wall_status: wallStatus,
    test
  });
  if (saved.state !== 'ok' || saved.data?.ok !== true) return notSaved(saved, host);
  // A retry lands on the first row, so the answer is that row's own status, never this try's screen.
  return json({ ok: true, card: { goal: entry.goal, label }, wall_status: saved.data.wall_status === 'shown' ? 'shown' : 'held', ref: id }, 200);
}
