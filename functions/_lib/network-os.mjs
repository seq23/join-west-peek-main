/**
 * The joinwestpeek.com side of Network OS's doors for Forms and Give and Take (Scooter, 28 Nov 2026:
 * "I want to manage everything from Network OS (network.joinwestpeek.com), not a separate tool").
 *
 * Every call is server to server from this Pages project, with the SAME shared secret and the same
 * header the site-form door already uses (`x-wp-network-os-intake-secret`, vault
 * WP_NETWORK_OS_INTAKE_SECRET), on the SAME host as WP_NETWORK_OS_INTAKE_URL: the doors below sit
 * beside /api/intake/site-form, so the origin of that URL is the base. A preview is linked to a
 * Network OS preview by WP_NETWORK_OS_PREVIEW_URL instead (networkOsBase below).
 *
 * The doors (west-peek-network-os builds them; this file is the contract):
 *   GET  /api/intake/forms/<slug>          a published form (functions/_lib/site-forms.mjs FORM)
 *   GET  /api/intake/forms/current-update  the Update form that is open now
 *   POST /api/intake/form-response         one set of answers -> form_responses + the Intake Queue
 *        { submission_id, host, form_slug, form_updated_at, name, email, answers: [{ id, label, value }],
 *          newsletter: "yes" | "no", email_confirmed_at, test, submitted_at }        -> { ok, response_id }
 *   POST /api/intake/give-take             one ask or offer -> give_take, waiting for review
 *        { submission_id, host, kind: "ask" | "offer", ask_id, name, email, words, help_kind,
 *          share_consent_at, newsletter, email_confirmed_at, test, submitted_at }   -> { ok, id }
 *        refused 404 ask_not_found (unknown or not approved), 409 own_ask / already_offered
 *   GET  /api/intake/give-take/board        { ok, asks: [{ id, ask, help, approved }] } approved words only
 *   GET  /api/intake/member-count           { ok, count } the real members in the network list now
 *        (TEST rows not counted); the homepage Join button reads it through /api/member-count
 *   POST /api/intake/goals-2027             one 2027 goal -> the person's community record + their goal
 *        { submission_id, host, name, email, city, describe, goal, intro_opt_in, offer_help,
 *          wall_status: "shown" | "held", test }          -> { ok, card: { goal_id, goal, label }, wall_status }
 *        or { kind: "details", submission_id, email, work, linkedin, instagram, website } -> { ok }, added
 *        to that goal only when submission_id and email both match
 *   GET  /api/intake/goals-2027[?include_test=1]  { ok, count, goals: [{ goal_id, goal, label }] }: shown
 *        cards only, never an email; hidden ones not counted; TEST rows only with include_test=1
 *
 * /nye, next version (Scooter's flow of 25 Dec 2026, evening: replaces offer approval, the owner's message and
 * the wall totals; his 27 Dec tweak adds `need`). The same goals-2027 door, built in west-peek-network-os by
 * the same job. The live page shows the new steps and "Offer help" only once the wall read carries
 * `helping: true`, so neither can ship ahead of the side that saves it.
 *   POST .../goals-2027  one goal also takes  need  ("What specifically do you need help with most", 180
 *        characters). An older side ignores it.
 *   GET  .../goals-2027  adds  helping: true, and on each card open_to_intros (the owner ticked "Introduce me to
 *        people who could help"), matched, and need on open cards only. No offer or match totals.
 *   POST .../goals-2027  { kind: "wants", submission_id, email, wants: ["workshop" | "mastermind" | "dinner" |
 *        "pitch"], ways: ["intro" | "feedback" | "call" | "advice"] }  -> { ok }, on that goal only when
 *        submission_id and email match. `ways` is how this person could help someone else.
 *   POST .../goals-2027  { kind: "details", submission_id, email, next_step, pain_point, industry, work,
 *        linkedin, instagram, website } -> { ok }, same match
 *   POST .../goals-2027  { kind: "offer", submission_id (new, replay guard), host, goal_id, ref, email, test }
 *        -> { ok }. The helper is the goal whose submission id is `ref` with that `email`: their name, email and
 *        `ways` come from that record. It lands flagged on the partner's goals sheet (who offered, their email,
 *        the goal, what its owner said they need, how the helper can help); the partner makes every introduction
 *        by hand and marks it Matched.
 *        Idempotent per helper and goal. Refused 404 helper_not_found, 404 goal_not_found, 409 not_open
 *        (the owner is not open to introductions). No email is ever sent automatically, to anyone.
 *
 * Each function answers a small result object and never throws: no outcome here may crash a page.
 * `state` is 'ok', 'not_found', 'not_configured' (no URL or secret on this deployment), 'refused'
 * (the door answered no, with its error) or 'unavailable' (network, timeout, a non-JSON answer).
 */

const TIMEOUT_MS = 5000;
// Saving a goal is a chain of sheet writes (about 4 seconds on a quiet day). Giving up at 5 told people
// "not saved" about a goal that was (28 Dec 2026).
const SAVE_TIMEOUT_MS = 20_000;
const SECRET_HEADER = 'x-wp-network-os-intake-secret';
const SUBMISSION_HEADER = 'x-wp-network-os-submission-id';

const clean = (v) => String(v ?? '').trim();

/**
 * A Network OS BRANCH PREVIEW origin (https://<branch>.west-peek-network-os.pages.dev), or ''. The bare
 * project alias west-peek-network-os.pages.dev serves production; it has no branch label, so the
 * suffix test (which needs one) already refuses it.
 */
export function networkOsPreviewOrigin(value) {
  let u;
  try { u = new URL(clean(value)); } catch { return ''; }
  const host = u.hostname.toLowerCase();
  const suffix = '.west-peek-network-os.pages.dev';
  if (u.protocol !== 'https:' || !host.endsWith(suffix) || host.slice(0, -suffix.length).includes('.')) return '';
  return u.origin;
}

/**
 * The Network OS origin this deployment talks to, or '' when it is not configured.
 *   - WP_NETWORK_OS_INTAKE_URL: production's door (set on production only).
 *   - WP_NETWORK_OS_PREVIEW_URL: a Network OS branch preview, set on THIS project's preview environment
 *     only by `npm run network-os:link-preview`, so the two previews can run the end-to-end test with
 *     TEST entries. Its own name on purpose: the older site-form path (addToNetworkSheet in
 *     functions/api/lead.js) reads only WP_NETWORK_OS_INTAKE_URL, so linking the previews never turns on
 *     direct contacts writes from a preview. Anything that is not a branch preview is ignored.
 */
export function networkOsBase(env) {
  const url = clean(env && env.WP_NETWORK_OS_INTAKE_URL);
  if (url) { try { return new URL(url).origin; } catch { return ''; } }
  return networkOsPreviewOrigin(env && env.WP_NETWORK_OS_PREVIEW_URL);
}

export function networkOsReady(env) {
  return Boolean(networkOsBase(env) && clean(env && env.WP_NETWORK_OS_INTAKE_SECRET));
}

async function call(env, method, path, body, submissionId, timeout = TIMEOUT_MS) {
  if (!networkOsReady(env)) return { state: 'not_configured' };
  const headers = { accept: 'application/json', [SECRET_HEADER]: clean(env.WP_NETWORK_OS_INTAKE_SECRET) };
  if (body) headers['content-type'] = 'application/json';
  if (submissionId) headers[SUBMISSION_HEADER] = submissionId;
  let res;
  try {
    res = await fetch(networkOsBase(env) + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout) });
  } catch (err) {
    console.error('network os call failed', JSON.stringify({ path, error: String(err).slice(0, 200) }));
    return { state: 'unavailable' };
  }
  const data = await res.json().catch(() => null);
  const code = String(data?.error_code || data?.error || '').toLowerCase();
  // A plain 404 (no such form, no open Update form) is 'not_found'; a 404 naming a reason of its own
  // (ask_not_found) is a refusal the visitor is told about.
  if (res.status === 404 && (!data || data.ok !== true) && (!code || code === 'not_found')) return { state: 'not_found', error: 'not_found' };
  if (!data || typeof data !== 'object') return { state: 'unavailable', status: res.status };
  if (res.ok && data.ok === true) return { state: 'ok', data };
  if (res.status >= 500) return { state: 'unavailable', status: res.status };
  return { state: 'refused', status: res.status, error: code || 'refused' };
}

/** A published form by its slug. */
export function fetchForm(env, slug) {
  return call(env, 'GET', `/api/intake/forms/${encodeURIComponent(slug)}`);
}
/** The Update form that is open now (served at joinwestpeek.com/update). */
export function fetchCurrentUpdate(env) {
  return call(env, 'GET', '/api/intake/forms/current-update');
}
export function postFormResponse(env, payload) {
  return call(env, 'POST', '/api/intake/form-response', payload, payload.submission_id);
}
export function postGiveTake(env, payload) {
  return call(env, 'POST', '/api/intake/give-take', payload, payload.submission_id);
}
export function fetchBoard(env) {
  return call(env, 'GET', '/api/intake/give-take/board');
}
/**
 * GET /api/intake/member-count -> { ok, count }: how many people are in the network list now
 * (Scooter, 1 Dec 2026: "Join the other X community members ... with a live count that goes up every
 * time someone joins. Use the real number."). A number only; never a name, address or row.
 */
export function fetchMemberCount(env) {
  return call(env, 'GET', '/api/intake/member-count');
}
/** The 2027 goal wall's public cards and count. `includeTest` is for previews only: never a live page. */
export function fetchGoals(env, { includeTest = false } = {}) {
  return call(env, 'GET', `/api/intake/goals-2027${includeTest ? '?include_test=1' : ''}`);
}
export function postGoal(env, payload) {
  return call(env, 'POST', '/api/intake/goals-2027', payload, payload.submission_id, SAVE_TIMEOUT_MS);
}
/** One id per submission, so Network OS's replay guard turns a retry into the same record. */
export function submissionId() {
  return `sub_${Date.now()}_${crypto.randomUUID()}`;
}
/**
 * The id for one goal, the same each time the same person sends the same goal, so pressing the button again after
 * a slow or failed save lands on the first row instead of adding a second. Keyed with the door's secret: the id is
 * also the sender's own reference, and nobody can work it out from a goal on the wall and an email.
 */
export async function goalSubmissionId(env, parts) {
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', text.encode(`nye-goal:${clean(env && env.WP_NETWORK_OS_INTAKE_SECRET)}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sum = await crypto.subtle.sign('HMAC', key, text.encode(JSON.stringify(parts)));
  return `sub_${[...new Uint8Array(sum)].slice(0, 20).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
