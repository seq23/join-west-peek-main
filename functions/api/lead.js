/**
 * Lead intake for the three West Peek sites.
 *
 * Every contact form on joinwestpeek.com, and its ventures and productions
 * siblings, POSTs here. Until now nothing answered: /api/lead responded exactly
 * as a nonexistent path did - 405 to POST, 404 to GET - so every submission
 * failed. The form does not fake success, it tells the visitor to email instead,
 * so nobody was deceived; but a form on the fund's own front door that never
 * works is a conversion leak, and README_DEPLOY.md described it as "a real
 * contact form".
 *
 * That is fixed and deployed. Measured 2026-08-27, read-only GET on all three
 * production hostnames:
 *   GET https://westpeek.ventures/api/lead         -> 405 {"ok":false,"error":"method_not_allowed",...}
 *   GET https://joinwestpeek.com/api/lead          -> 405 (same body)
 *   GET https://westpeekproductions.com/api/lead   -> 405 (same body)
 *   GET https://<each>/api/zzz-nonexistent-xyz     -> 404 + the site's 404.html
 * The endpoint now answers differently from a path that does not exist, on
 * every one of the three Pages projects. Whether RESEND_API_KEY / EMAIL_FROM
 * are populated per project is NOT MEASURED - proving that needs a POST, and a
 * POST to production would create a real record.
 *
 * Delivery is by Resend. If the key is absent the handler returns 503 rather
 * than 200, because the form shows its email fallback on a non-ok response -
 * answering 200 without delivering would turn a visible failure into a silent
 * one, which is strictly worse.
 *
 * ---------------------------------------------------------------------------
 * THE SHEET, ADDED 22 SEP 2026
 *
 * The owner's rule: "make all forms automatically default to adding names to
 * our master network sheet." Until now this handler emailed Scooter and stored
 * nothing, so the fund's master network sheet never learned about anyone who
 * filled in a form on its own front door. Every submission now ALSO posts to
 * the West Peek Network OS intake door, which appends or updates a row on the
 * contacts tab.
 *
 * FAILURE SEMANTICS, decided and stated rather than left to be discovered:
 *
 *   The EMAIL is what the visitor's success has always meant. A sheet outage
 *   must never cost somebody their submission, so if the email was delivered
 *   the visitor still gets {"ok":true} even when the sheet write failed.
 *
 *   But the failure is never silent. Every response carries a `sheet` field -
 *   "ok", "failed", "not_configured" or "skipped" - which the tests can read,
 *   and a failure is logged with the form and the host. The other half of the
 *   signal lives in Network OS: GET /api/health reports the door's readiness
 *   under `siteFormIntake`, so a door that is silently rejecting everything is
 *   visible without anyone having to make a submission to find out.
 *
 * The two calls run concurrently, so adding the sheet does not double the time
 * the visitor waits, and the sheet call is bounded by its own timeout so a slow
 * door cannot hold a submission open.
 *
 * Config, per Pages project, vendor-prefixed so it can never collide with a
 * reserved runtime name:
 *   WP_NETWORK_OS_INTAKE_URL     plain var - the door's URL
 *   WP_NETWORK_OS_INTAKE_SECRET  secret - the shared secret it requires
 *
 * Which forms are meant to reach the sheet is declared in
 * shared/forms-register.json and enforced by rule FORM-10 in
 * scripts/validate_forms.mjs. A form that goes somewhere else is a named
 * exception in that file, not an accident.
 */

import {
  PROBE_HEADER, PROBE_TO, verifyProbe, incidentsFor, alarmEmail, ALARM_INTERVAL_MS, parseAddressList, noticeHtml,
  isBranchPreview, suppressPreviewAlarm
} from '../_lib/lead-delivery.mjs';
import { sendFounderNote, noteCompany } from '../_lib/founder-note.mjs';
import { recordWebInquiry } from '../_lib/pd/deal.mjs';
import { kindOf, giveTakeOpen, giveTakeProblem, giveTakeMail, giveTakePayload, wantsNewsletter } from '../_lib/give-take.mjs';
import { codeStoreReady, checkCode, claimCode, releaseCode } from '../_lib/email-code.mjs';
import { FORM_LEAD_TYPE, SAMPLE_SLUG, validSlug, normalizeForm, readAnswers, answersMail } from '../_lib/site-forms.mjs';
import { founderDealWanted, founderHandoff, sendFounderDeal } from '../_lib/founder-deal.mjs';
import { fetchForm, postFormResponse, postGiveTake, submissionId as newSubmissionId } from '../_lib/network-os.mjs';
import { invalidateMemberCountCache } from './member-count.js';
import { contactEmailHash } from '../_lib/lead-watch.mjs';

const MAX_FIELD = 5000;
const REQUIRED = ['email'];

/** The one file field this handler accepts, and how big it may be. */
const FILE_FIELD = 'deck_file';
const MAX_FILE_BYTES = 10 * 1024 * 1024;

/**
 * Fields that exist ONLY to catch bots. Every one of these must be genuinely
 * hidden in every form that carries it - no label, display:none, tabindex="-1".
 *
 * The trap used to be named `website`. Browsers and password managers fill a
 * field by its name, so a person whose autofill knows their website had the
 * hidden trap filled for them and was dropped as a bot while being told
 * "Received" (Porch & Party lost real requests exactly this way, Dec 2026). A
 * trap is now named so nothing autofills it, and even a filled trap never
 * decides on its own: a passed Turnstile check overrides it (that is a person),
 * and without one the visitor is told plainly that nothing was sent and where
 * to write instead - never a fake success.
 *
 * scripts/validate_forms.mjs parses this array and asserts that every form in
 * the repo hides exactly these names, exposes no others, and that no name here
 * is one autofill recognises (FORM-5).
 */
export const HONEYPOT_FIELDS = ['_gotcha'];

/** Cloudflare Turnstile: the token field the widget adds, and where it is verified. */
export const TURNSTILE_FIELD = 'cf-turnstile-response';
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_TIMEOUT_MS = 4000;

/**
 * The sheet write. The Network OS door reads the whole contacts tab, and at 5 s a third of its calls
 * were cut off (30 days to 9 Dec 2026: 44 of 138 ended 499), each one emailed but never saved and
 * never alarmed. The write now gets INTAKE_TIMEOUT_MS and runs on after the reply (waitUntil); the
 * visitor waits at most SHEET_WAIT_MS for it, and its result is reported to the alarm either way.
 */
const INTAKE_TIMEOUT_MS = 25000;
const SHEET_WAIT_MS = 8000;

/**
 * Which property a request arrived on. Productions is tested FIRST so a
 * productions preview deployment can never fall through into a sheet write.
 */
const PRODUCTIONS_HOSTS = [
  'westpeekproductions.com',
  'www.westpeekproductions.com',
  'productions.joinwestpeek.com',
  'productions.westpeek.co',
  'westpeek-productions.com',
  'west-peek-productions.pages.dev'
];
const VENTURES_HOSTS = [
  'westpeek.ventures',
  'www.westpeek.ventures',
  'ventures.joinwestpeek.com',
  // A ventures custom domain on the west-peek-ventures Pages project. Without this entry it fell
  // through to the community suffix 'westpeek.co' below and skipped the ventures bot checks.
  'ventures.westpeek.co',
  'westpeekventures.com',
  'west-peek-ventures.pages.dev'
];
const COMMUNITY_HOSTS = [
  'joinwestpeek.com',
  'www.joinwestpeek.com',
  'westpeek.co',
  // The Pages project is named join-west-peek-main but its pages.dev alias is
  // west-peek-community.pages.dev (the name it had first; every preview is
  // <branch>.west-peek-community.pages.dev). The old entry named a host that
  // does not exist, so a real person submitting through the alias skipped the
  // sheet - measured 28 Sep 2026: a preview POST answered sheet:"not_applicable".
  // FORM-10 pins the real one. Preview deployments share this suffix:
  // previewRoute() sends a real person's entry to the production records, and a
  // TEST entry stays out of them.
  'west-peek-community.pages.dev'
];

/** Only these properties' visitors are West Peek's own network contacts. */
const SHEET_SITES = ['community', 'ventures'];

function hostMatches(hostname, domains) {
  return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}

/**
 * Exported so scripts/validate_forms.mjs can EXECUTE this decision against
 * every row in the forms register, in both directions, rather than pattern
 * matching the source and hoping.
 */
export function siteForHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  if (hostMatches(host, PRODUCTIONS_HOSTS)) return 'productions';
  if (hostMatches(host, VENTURES_HOSTS)) return 'ventures';
  if (hostMatches(host, COMMUNITY_HOSTS)) return 'community';
  return 'unknown';
}

/**
 * Forms whose people are never written straight onto the contacts tab, whatever the host. They go to
 * Network OS's review queue instead (registered `intake_queue` in shared/forms-register.json):
 *   - Give and Take (Scooter, 27 Nov 2026): "Submitting a Give and Take ask should not add anyone to
 *     the network list. Someone posting an ask has not signed up for updates."
 *   - every form made in Network OS, `site_form` (Scooter, 28 Nov 2026): "Answers land in the Network
 *     OS review queue, next to the people and introductions already there."
 * A ticked newsletter box travels with the record (`newsletter: "yes"`, the email confirmed by code),
 * and Network OS carries that consent onto the contact when the reviewer adds the person.
 */
// 'nye_goal_2027' and 'nye_goal_details' (the /nye goal wall) are saved by functions/api/nye-goal.js
// through Network OS, which writes the contact itself: a second write from here would skip that door's checks.
export const NEVER_SHEET_FORMS = ['give_and_take_ask', 'give_and_take_offer', 'nye_goal_2027', 'nye_goal_details', 'nye_goal_help', 'nye_help_offer', FORM_LEAD_TYPE];

export function writesToSheet(hostname, form) {
  if (form && NEVER_SHEET_FORMS.includes(String(form).trim())) return false;
  return SHEET_SITES.includes(siteForHost(hostname));
}

/**
 * Whether /api/email-code may hand the 6-digit code back in its answer (so `npm run first-run` can
 * finish a TEST submission without reading a mailbox). BOTH must hold, because a hostname alone
 * cannot tell a preview from production: west-peek-community.pages.dev and every
 * <hash>.west-peek-community.pages.dev of a production deployment serve the live site.
 *   1. the deployment's own environment carries GIVE_TAKE_PREVIEW_LINKS="on" (the name is kept from
 *      PR #44), which `give-take:setup --env preview` sets on the PREVIEW environment only (and the
 *      production run removes if it is ever found there);
 *   2. the host is localhost or a branch preview, never a project's bare pages.dev alias.
 */
export function mayReturnTestCode(env, hostname) {
  if (String(env?.GIVE_TAKE_PREVIEW_LINKS || '').trim() !== 'on') return false;
  const host = String(hostname || '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1') return true;
  return isBranchPreview(host);
}

/**
 * Served from `wrangler pages dev` on this machine. It runs whichever site's dist/ it was given, so the
 * community-only routes (Network OS forms, Give and Take) answer there too, for first-run and
 * screenshots. A deployed site is never localhost.
 */
export function isLocalHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1';
}

/** A preview deployment or a local run: the only places Cloudflare's published test keys are accepted. */
export function isPreviewHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.pages.dev');
}

/**
 * Every form submits by same-origin fetch, and browsers always send
 * Origin on a POST. A missing or foreign Origin (Referer as the fallback) is a
 * script replaying the endpoint, not a visitor.
 */
export function sameOrigin(request, hostname) {
  const source = request.headers.get('origin') || request.headers.get('referer') || '';
  if (!source) return false;
  try {
    return new URL(source).hostname.toLowerCase() === String(hostname).toLowerCase();
  } catch {
    return false;
  }
}

/**
 * Cloudflare's published Turnstile TEST secrets (always pass / always fail / already spent). One of
 * them on a real host would turn the bot check into a rubber stamp, so there it counts as no key.
 */
const TURNSTILE_TEST_SECRET = /^[123]x0{30,}AA$/;

/**
 * 'ok' when this project has a site key and a secret it may use on this host; 'not_configured'
 * otherwise (NAMED STOP: TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY on this Pages project, from the
 * vault). Each Pages project carries its own widget's pair, so each site verifies with its own secret.
 */
export function turnstileState(env, hostname) {
  const secret = clean(env && env.TURNSTILE_SECRET_KEY);
  const site = clean(env && env.TURNSTILE_SITE_KEY);
  if (!secret || !site) return 'not_configured';
  if (TURNSTILE_TEST_SECRET.test(secret) && !isPreviewHost(hostname)) return 'not_configured';
  return 'ok';
}

/**
 * Siteverify error codes that are about OUR side (secret, request, Cloudflare itself), not the
 * visitor's token. They say nothing about whether a person sent the form, so they are 'unavailable'.
 */
const TURNSTILE_NOT_A_VERDICT = ['missing-input-secret', 'invalid-input-secret', 'bad-request', 'internal-error'];

/**
 * Returns 'ok', 'failed' (Cloudflare rejects this token, or it was minted for another site),
 * 'no_token' (the widget never produced one: blocked script, ad blocker, privacy browser) or
 * 'unavailable' (siteverify unreachable, slow, non-OK, or an error that is not about the token).
 */
export async function verifyTurnstile(token, env, request) {
  if (!token) return 'no_token';
  const host = new URL(request.url).hostname;
  try {
    const body = new URLSearchParams({ secret: clean(env.TURNSTILE_SECRET_KEY), response: token });
    const ip = request.headers.get('cf-connecting-ip');
    if (ip) body.set('remoteip', ip);
    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS)
    });
    if (!res.ok) return 'unavailable';
    const result = await res.json().catch(() => null);
    if (!result || typeof result.success !== 'boolean') return 'unavailable';
    if (result.success !== true) {
      const codes = Array.isArray(result['error-codes']) ? result['error-codes'] : [];
      return codes.some((c) => TURNSTILE_NOT_A_VERDICT.includes(c)) ? 'unavailable' : 'failed';
    }
    // A token solved on another site (or another property's widget) is not a pass here. Test keys
    // answer hostname "example.com"; turnstileState already confines those keys to previews.
    const testing = TURNSTILE_TEST_SECRET.test(clean(env.TURNSTILE_SECRET_KEY)) && isPreviewHost(host);
    if (!testing && siteForHost(result.hostname) !== siteForHost(host)) return 'failed';
    return 'ok';
  } catch {
    return 'unavailable';
  }
}

function clean(value) {
  return String(value ?? '').slice(0, MAX_FIELD).trim();
}

/**
 * ONE address, by the same rule browsers use for <input type=email> (the HTML standard's "valid
 * email address"), plus a dotted domain and the 254-character limit. It becomes the reply-to header,
 * so a list ("a@x.com, b@y.com"), a display name ("<a@x.com>") or a line break never gets through.
 */
const EMAIL_RE = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
export function looksLikeEmail(value) {
  const v = String(value ?? '');
  return v.length <= 254 && EMAIL_RE.test(v);
}

/**
 * This repo has no storage binding, so a file part is never held past this one request: it is
 * read into memory, validated on its REAL bytes (the size the bytes have, not the size the client
 * claims; a PDF header at byte 0, whatever the name or type says), and either attached to the
 * outgoing email or rejected. Read only AFTER the bot check passed: an unchecked caller's upload is
 * never read at all. Nothing is written to disk or R2.
 */
export async function readDeckFile(value) {
  if (!value || typeof value === 'string' || typeof value.arrayBuffer !== 'function') return { file: null, error: null };
  const bytes = new Uint8Array(await value.arrayBuffer());
  if (bytes.length === 0) return { file: null, error: null };
  if (bytes.length > MAX_FILE_BYTES) return { file: null, error: 'deck_file_too_large' };
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') return { file: null, error: 'deck_file_invalid' };
  const base = String(value.name || '').replace(/\.pdf$/i, '').replace(/[^A-Za-z0-9 ._-]+/g, '').replace(/^[ .]+/, '').trim().slice(0, 80);
  return { file: { filename: `${base || 'deck'}.pdf`, bytes }, error: null };
}

/** Resend wants attachment content as base64. Chunked so a 10MB file does not blow the call stack. */
function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * The body the Network OS site-form door receives for one submission: every field except the traps.
 * Shared with scripts/backfill_lead_contacts.mjs, which rebuilds lost submissions from their emails.
 */
export function networkSheetPayload(fields, site, submissionId) {
  const form = clean(fields.lead_type) || clean(fields.lead_source) || 'unknown';
  const payload = { submission_id: submissionId, host: site, form };
  for (const [key, value] of Object.entries(fields)) {
    if (HONEYPOT_FIELDS.includes(key) || key === TURNSTILE_FIELD) continue;
    payload[key] = clean(value);
  }
  return payload;
}

/**
 * The raw field list of a lead email (every site but productions): one `key: value` line per field,
 * traps left out, then `submitted_at`. scripts/backfill_lead_contacts.mjs reads it back.
 */
export function leadMailLines(fields, deck, now = new Date(), dealFlowLine = null) {
  return Object.entries(fields)
    .filter(([k]) => !HONEYPOT_FIELDS.includes(k) && k !== TURNSTILE_FIELD)
    .map(([k, v]) => (k === FILE_FIELD && v ? `${k}: ${clean(v)}${DECK_ATTACHED_SUFFIX}` : `${k}: ${clean(v)}`))
    .concat(deck === 'not_attached' ? [DECK_NOT_ATTACHED_LINE] : [])
    .concat(dealFlowLine ? [dealFlowLine] : [])
    .concat([`submitted_at: ${now.toISOString()}`])
    .join('\n');
}
export const DECK_NOT_ATTACHED_LINE = 'deck_file: a file was sent but NOT attached (the bot check could not run), so the sender was asked to email it';
export const DECK_ATTACHED_SUFFIX = ' (attached to this email)';
// A founder application kept out of Deal flow says why on its email, so a real founder is added by hand.
export const DEAL_FLOW_UNCHECKED_LINE = 'deal_flow: NOT added to Deal flow (the bot check could not run). Add this founder by hand if the application is real.';
export const DEAL_FLOW_SPAM_LINE = 'deal_flow: NOT added to Deal flow (the spam read takes this for an automated entry). Add this founder by hand if the application is real.';

const CONTACTS_DOOR = 'https://network.joinwestpeek.com/api/intake/site-form';

/**
 * Where an entry from a preview copy of any of the three sites goes (29 Dec 2026). A real person
 * who lands on a preview link is saved in the LIVE records, the same place a live entry goes; a
 * TEST entry never reaches them (the live door is taken out of its env, so the Give and Take and
 * form writes fall back to the preview Network OS). Previews accept Cloudflare's test keys, so
 * every preview entry is counted against the preview's own daily caps, never live's.
 * preview is null on any other host, else 'real' or 'test'.
 */
export function previewRoute(env, fields, requestUrl) {
  if (!isBranchPreview(new URL(requestUrl).hostname.toLowerCase())) return { env, preview: null };
  if (isTestInquiry(fields, requestUrl, env)) return { env: { ...env, WP_NETWORK_OS_INTAKE_URL: '' }, preview: 'test' };
  return { env: { ...env, WP_NETWORK_OS_INTAKE_URL: CONTACTS_DOOR }, preview: 'real' };
}

/** The header the builder's own test runs send to read a preview copy's TEST data. */
export const PREVIEW_DATA_HEADER = 'x-wp-preview-data';

/** Is this a test run asking a preview copy for its own TEST data? Never true on a live host. */
export function asksPreviewData(request) {
  return isBranchPreview(new URL(request.url).hostname.toLowerCase())
    && request.headers.get(PREVIEW_DATA_HEADER) === 'preview';
}

/**
 * What a preview copy READS (29 Dec 2026): the same live records a real person's entry goes to, so
 * what they see is what they can answer. A test run asks for the preview's own data with the header.
 * Any other host gets its env back unchanged.
 */
export function previewReadEnv(env, request) {
  if (!isBranchPreview(new URL(request.url).hostname.toLowerCase()) || asksPreviewData(request)) return env;
  return { ...env, WP_NETWORK_OS_INTAKE_URL: CONTACTS_DOOR };
}

/**
 * Post one submission to the Network OS intake door.
 *
 * Returns a short status string rather than throwing, because no outcome here
 * may change what the visitor sees. The caller records it and moves on.
 */
async function addToNetworkSheet(fields, env, request, site) {
  const url = clean(env.WP_NETWORK_OS_INTAKE_URL);
  const secret = clean(env.WP_NETWORK_OS_INTAKE_SECRET);
  const form = clean(fields.lead_type) || clean(fields.lead_source) || 'unknown';

  // The owner's rule, before anything else happens. A productions submission is
  // a client's, and it goes to Scooter's inbox only.
  if (!writesToSheet(site, form)) {
    const property = siteForHost(site);
    if (property === 'unknown') {
      console.error('lead sheet write skipped: unrecognised host', JSON.stringify({ site, form }));
    }
    return 'not_applicable';
  }

  if (!url || !secret) {
    console.error('lead sheet write not configured', JSON.stringify({ site, form, has_url: Boolean(url), has_secret: Boolean(secret) }));
    return 'not_configured';
  }

  // One id per submission, so a retry of this call cannot create a second row.
  const submissionId = `sub_${Date.now()}_${crypto.randomUUID()}`;
  const payload = networkSheetPayload(fields, site, submissionId);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-wp-network-os-intake-secret': secret,
        'x-wp-network-os-submission-id': submissionId
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(INTAKE_TIMEOUT_MS)
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.error('lead sheet write failed', JSON.stringify({ site, form, status: res.status, detail: detail.slice(0, 300) }));
      return 'failed';
    }
    const body = await res.json().catch(() => null);
    if (!body || body.ok !== true) {
      console.error('lead sheet write refused', JSON.stringify({ site, form, body: JSON.stringify(body).slice(0, 300) }));
      return 'failed';
    }
    return 'ok';
  } catch (err) {
    console.error('lead sheet write threw', JSON.stringify({ site, form, error: String(err).slice(0, 300) }));
    return 'failed';
  }
}

/**
 * Count this submission against the daily caps (forms-mailer Worker /quota, KV ALARMS).
 * 'ok' | 'over' | 'unreadable'. No mailer, a refused call, a timeout or a KV error is 'unreadable':
 * never 'ok' by default. cf-connecting-ip is set by Cloudflare's edge, not by the visitor.
 */
export async function countSubmission(env, request, lane) {
  if (!mailerReady(env)) return 'unreadable';
  try {
    const res = await callMailer(env, '/quota', { ip: request.headers.get('cf-connecting-ip') || 'unknown', lane });
    const body = await res.json().catch(() => null);
    if (res.ok && body && body.ok === true && body.allowed === true) return 'ok';
    if (res.ok && body && body.ok === true && body.allowed === false) return 'over';
    return 'unreadable';
  } catch {
    return 'unreadable';
  }
}

/**
 * True only when the mailer's /screen answers { ok: true, action: 'hold' } within SCREEN_WAIT_MS.
 * Every other outcome is false: deliver.
 */
const SCREEN_WAIT_MS = 10000;
async function screenHolds(env, entry) {
  return (await screenRead(env, entry))?.action === 'hold';
}

/**
 * The mailer's /screen answer, { ok, action, reason }, or null when there is none (no mailer, a
 * refused call, a timeout, bad JSON). The goal wall reads the reason as well: a card is public only
 * on a positive 'real', never on the absence of a hold.
 */
export async function screenRead(env, { host, form, lane, fields, noHold = false }) {
  if (!mailerReady(env)) return null;
  try {
    const res = await within(callMailer(env, '/screen', { host, form, lane, fields, skipKeys: HONEYPOT_FIELDS, ...(noHold ? { noHold: true } : {}) }), SCREEN_WAIT_MS, null);
    if (!res || !res.ok) return null;
    const body = await res.json().catch(() => null);
    return body && body.ok === true ? body : null;
  } catch {
    return null;
  }
}

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

/** `promise`, or `fallback` after `ms`; the timer never outlives the race. */
function within(promise, ms, fallback) {
  let timer;
  return Promise.race([promise, new Promise((r) => { timer = setTimeout(() => r(fallback), ms); })]).finally(() => clearTimeout(timer));
}

/**
 * An exception anywhere below used to end as Cloudflare's own 500 page with no alarm: the visitor
 * saw a failure, nobody else knew. Now it is a JSON refusal the form turns into its email fallback,
 * and an alarm (handler_crashed).
 */
export async function onRequestPost(context) {
  try {
    return asPageIfNoScript(context.request, await handlePost(context));
  } catch (err) {
    const { request, env, waitUntil } = context;
    let host = '';
    try { host = new URL(request.url).hostname; } catch { /* no url */ }
    const detail = String(err && err.stack ? err.stack : err).slice(0, 300);
    console.error('lead crashed', JSON.stringify({ host, detail }));
    const report = reportOutcome(env || {}, { host, form: 'unknown', delivered: false, delivered_by: null, channels: {}, error: 'handler_crashed', detail });
    if (typeof waitUntil === 'function') waitUntil(report);
    return asPageIfNoScript(request, json({ ok: false, error: 'server_error' }, 500));
  }
}

/**
 * A form sent before forms.js ran (a slow phone network, a blocked script) is a plain browser POST:
 * it asks for a page, not JSON, and used to be shown the raw {"ok":...} answer. It now gets a short
 * page that says plainly whether it arrived, and where to write if not. Same status code.
 */
export const FALLBACK_EMAIL = { ventures: 'info@westpeek.ventures', community: 'os@joinwestpeek.com', productions: 'os@joinwestpeek.com' };
async function asPageIfNoScript(request, response) {
  const accept = (request && request.headers && request.headers.get('accept')) || '';
  if (accept.includes('application/json') || !accept.includes('text/html')) return response;
  const body = await response.clone().json().catch(() => null);
  if (!body) return response;
  let host = '';
  try { host = new URL(request.url).hostname; } catch { /* no url */ }
  const address = FALLBACK_EMAIL[siteForHost(host)] || FALLBACK_EMAIL.ventures;
  const ok = response.ok && body.ok === true;
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const title = ok ? 'Received' : 'Not sent';
  const text = ok
    ? 'Received. We read every submission and reply to the ones we can help.'
    : `Nothing was sent. Please go back and try again, or email <a href="mailto:${esc(address)}">${esc(address)}</a> and we will pick it up from there.`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1.25rem;line-height:1.5"><h1>${title}</h1><p data-lead-result="${ok ? 'ok' : 'error'}">${text}</p><p><a href="/">Back to the site</a></p></body></html>`;
  return new Response(html, { status: response.status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

async function handlePost({ request, env, waitUntil }) {
  const startedAt = Date.now();
  const later = typeof waitUntil === 'function' ? waitUntil : () => {};
  // The signed probe (workers/forms-mailer runProbe; daily on ventures, Mondays elsewhere). A header that is present but wrong,
  // stale, or unverifiable is refused outright: it never falls through to a normal submission.
  const probe = await verifyProbe(request.headers.get(PROBE_HEADER), clean(env.FORMS_PROBE_SECRET), new URL(request.url).hostname);
  if (probe === 'refused') {
    console.error('lead refused', JSON.stringify({ reason: 'probe_signature', host: new URL(request.url).hostname }));
    return json({ ok: false, error: 'probe_refused' }, 401);
  }
  const isProbe = probe === 'ok';
  let fields = {};
  let upload = null;
  try {
    const type = request.headers.get('content-type') || '';
    if (type.includes('application/json')) {
      const parsed = await request.json();
      fields = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      delete fields[FILE_FIELD];
    } else {
      const form = await request.formData();
      for (const [k, v] of form.entries()) {
        if (typeof v === 'string') {
          // A checkboxes question sends one value per ticked box; keep them all (site-forms.mjs).
          if (k.startsWith('q_') && k in fields) fields[k] = [].concat(fields[k], v);
          else fields[k] = v;
          continue;
        }
        // The file is kept UNREAD here. Its bytes are read only once the bot check has passed.
        if (k === FILE_FIELD && !upload) upload = v;
        fields[k] = '';
      }
    }
  } catch {
    return json({ ok: false, error: 'unreadable_body' }, 400);
  }

  const host = new URL(request.url).hostname;
  const formName = clean(fields.lead_type) || clean(fields.lead_source) || 'unknown';
  // A filled trap is judged after the bot check below, never alone (HONEYPOT_FIELDS above).
  const trapFilled = HONEYPOT_FIELDS.some((key) => clean(fields[key]));

  // Give and Take is closed for the first launch (Scooter, 28 Nov 2026: "Nothing should collect
  // names, emails or asks yet, and nothing should be added to any list"). A closed ask or offer is
  // refused here, before the bot check, any count, email, sheet or store write: nothing is kept.
  if (!isProbe && kindOf(fields) && !giveTakeOpen(env)) {
    console.error('lead refused', JSON.stringify({ reason: 'give_take_closed', form: formName, host }));
    return json({ ok: false, error: 'give_take_closed', message: 'Give & Take is opening soon. Nothing was sent or kept.' }, 410);
  }

  // Bot checks, every site, before any email, sheet write or file read (jwp-lead-lock, 23 Nov 2026;
  // her words: "anyone can trigger them and use up your quota").
  //
  // THE RULE (her 15 Nov 2026 ruling kept, Option B chosen 23 Nov 2026):
  //   - Origin/Referer missing or foreign: a script replaying the endpoint. Dropped (200, skipped).
  //   - Keys missing (or a test key on a real host): REFUSED 503 bot_check_not_configured + alarm.
  //   - Siteverify rejects the token, or it was solved for another site: REFUSED 400.
  //   - Siteverify passes: the CHECKED lane. The deck is read and attached.
  //   - No token (widget blocked) or siteverify down: the UNCHECKED lane. Still delivered, so a real
  //     person behind an ad blocker is not lost, but WITHOUT the attachment and under tighter caps.
  //   - Either lane is counted against the daily caps in the forms-mailer KV (/quota). Over a cap:
  //     REFUSED 429. Count unreadable: the unchecked lane is REFUSED 503 try_again (nothing proved
  //     it is a person, and nothing can bound it); the checked lane is delivered and alarmed.
  // Pinned by scripts/test_lead_delivery.mjs (cases 4 and 10-18).
  let botCheck = 'probe';
  let lane = 'probe';
  if (!isProbe) {
    if (!sameOrigin(request, host)) {
      console.error('lead dropped', JSON.stringify({ reason: 'origin', form: formName, host }));
      // 202, not 200: the hourly watch matches every 200 to an accepted lead in its ledger
      // (functions/_lib/lead-watch.mjs, "lost to the watch"). The browser code reads response.ok.
      return json({ ok: true, sheet: 'skipped' }, 202);
    }
    if (turnstileState(env, host) !== 'ok') {
      console.error('lead refused NAMED_STOP=TURNSTILE_KEYS_MISSING', JSON.stringify({ form: formName, host }));
      later(reportOutcome(env, { host, form: formName, delivered: false, delivered_by: null, channels: {}, bot_check: 'not_configured', error: 'bot_check_not_configured' }));
      return json({ ok: false, error: 'bot_check_not_configured' }, 503);
    }
    botCheck = await verifyTurnstile(clean(fields[TURNSTILE_FIELD]), env, request);
    if (botCheck === 'failed') {
      console.error('lead refused', JSON.stringify({ reason: 'turnstile', form: formName, host }));
      return json({ ok: false, error: 'bot_check_failed' }, 400);
    }
    lane = botCheck === 'ok' ? 'checked' : 'unchecked';
  }
  if (trapFilled) {
    if (botCheck === 'ok' || isProbe) {
      // Turnstile passed: a person whose browser filled the trap. Delivered as normal.
      console.error('lead trap overridden', JSON.stringify({ reason: 'trap_filled_check_passed', form: formName, host }));
    } else {
      // Counted (this log line and the 422 in the zone's analytics), never the answers.
      console.error('lead refused', JSON.stringify({ reason: 'trap_filled', bot_check: botCheck, form: formName, host }));
      return json({ ok: false, error: 'not_sent' }, 422);
    }
  }

  // The Get in touch form asks first and last name apart (Scooter, 15 Nov 2026); everything
  // downstream (his email, the dashboard, the test flag) reads one name.
  if (!clean(fields.name) && (clean(fields.first_name) || clean(fields.last_name))) {
    fields.name = [clean(fields.first_name), clean(fields.last_name)].filter(Boolean).join(' ');
  }
  const email = clean(fields.email);
  for (const key of REQUIRED) {
    if (!clean(fields[key])) return json({ ok: false, error: `missing_${key}` }, 400);
  }
  if (!looksLikeEmail(email)) return json({ ok: false, error: 'invalid_email' }, 400);

  // Give and Take and the forms made in Network OS (joinwestpeek.com only). Checked before any count,
  // email or Network OS write, so nothing half-happens: an incomplete ask, a form that is not
  // published (or closed), an answer that does not fit the form as Network OS has it now, or a
  // missing or wrong email code is refused here.
  const gtKind = isProbe ? null : kindOf(fields);
  const isSiteForm = !isProbe && clean(fields.lead_type) === FORM_LEAD_TYPE;
  let siteForm = null;
  let formAnswers = null;
  if ((gtKind || isSiteForm) && siteForHost(host) !== 'community' && !isLocalHost(host)) return json({ ok: false, error: 'not_found' }, 404);
  if (gtKind) {
    const problem = giveTakeProblem(gtKind, fields);
    if (problem) return json({ ok: false, error: problem }, 400);
  }
  // A preview copy's entry is pointed at the live records, or kept out of them if it is a test.
  const route = previewRoute(env, fields, request.url);
  if (isSiteForm) {
    const slug = clean(fields.form_slug).toLowerCase();
    if (!validSlug(slug)) return json({ ok: false, error: 'form_not_found' }, 404);
    if (slug === SAMPLE_SLUG) return json({ ok: false, error: 'sample_form', message: 'This is a preview sample. Nothing was sent.' }, 400);
    const got = await fetchForm(route.env, slug);
    if (got.state === 'not_found') return json({ ok: false, error: 'form_not_found' }, 404);
    const norm = got.state === 'ok' ? normalizeForm(got.data.form) : null;
    if (!norm || !norm.form) {
      console.error(`lead refused${got.state === 'not_configured' ? ' NAMED_STOP=NETWORK_OS_INTAKE_NOT_CONFIGURED' : ''}`, JSON.stringify({ reason: 'form_read', state: got.state, record: norm?.error, form: slug, host }));
      return json({ ok: false, error: 'forms_unavailable', message: 'We could not take that just now. Please try again in a few minutes.' }, 503);
    }
    siteForm = norm.form;
    const read = readAnswers(siteForm, fields);
    if (read.error === 'form_closed') return json({ ok: false, error: 'form_closed', message: 'This form is closed. Nothing was sent.' }, 410);
    if (read.error) return json({ ok: false, error: read.error, question: read.id }, 400);
    formAnswers = read.answers;
  }
  // The 6-digit email code (Scooter, 28 Nov 2026: "Verified email: yes, by a 6-digit email code.
  // Use it for Give and Take and the newsletter box"). Every Give and Take ask and offer, and every
  // form answer with the newsletter box ticked, needs the newest code sent to that address by
  // /api/email-code. Spent only once the record is kept in Network OS.
  let codeId = null;
  let codeClaimedAt = null;
  let confirmedAt = null;
  if (gtKind || (isSiteForm && wantsNewsletter(fields))) {
    if (!codeStoreReady(env)) {
      console.error('lead refused NAMED_STOP=EMAIL_CODE_STORE_NOT_SET_UP', JSON.stringify({ form: formName, host }));
      return json({ ok: false, error: 'code_unavailable', message: gtKind ? 'We could not take that just now. Please try again in a few minutes.' : 'We could not confirm your email just now. Untick the news box to send without it, or try again in a few minutes.' }, 503);
    }
    let verdict;
    try { verdict = await checkCode(env, email, fields.email_code); } catch (err) {
      console.error('lead refused', JSON.stringify({ reason: 'email_code_read', form: formName, host, error: String(err).slice(0, 200) }));
      return json({ ok: false, error: 'code_unavailable', message: 'We could not take that just now. Please try again in a few minutes.' }, 503);
    }
    if (!verdict.ok) return json({ ok: false, error: verdict.error }, 400);
    codeId = verdict.id;
    confirmedAt = Date.now();
  }

  // The deck: checked lane only. An unchecked caller's file is never read; the email says one was
  // sent and the visitor is asked to email it instead.
  let deckFile = null;
  let deck = upload && upload.size !== 0 ? 'not_attached' : 'none';
  if (upload && lane === 'checked') {
    const { file, error: deckError } = await readDeckFile(upload);
    if (deckError) return json({ ok: false, error: deckError }, 400);
    deckFile = file;
    deck = file ? 'attached' : 'none';
  }
  if (deckFile) fields[FILE_FIELD] = deckFile.filename;
  else delete fields[FILE_FIELD];

  // The daily caps. A probe is signed, so it is never counted.
  let quota = 'probe';
  if (!isProbe) {
    // A preview has its own caps (its test keys let any bot pass), and is refused without a count.
    quota = await countSubmission(env, request, route.preview ? 'preview' : lane);
    if (quota === 'over') {
      console.error('lead refused', JSON.stringify({ reason: 'daily_cap', lane, form: formName, host }));
      return json({ ok: false, error: 'rate_limited' }, 429);
    }
    if (quota === 'unreadable' && (route.preview || lane === 'unchecked')) {
      console.error('lead refused', JSON.stringify({ reason: 'count_unreadable', lane, form: formName, host }));
      // A refused TEST loses no lead, so it raises no alert.
      if (route.preview !== 'test') later(reportOutcome(env, { host, form: formName, delivered: false, delivered_by: null, channels: {}, bot_check: botCheck, quota, error: 'count_unreadable' }));
      return json({ ok: false, error: 'try_again', message: 'We could not send that just now. Please try again in a few minutes.' }, 503);
    }
  }

  // The spam read (23 Dec 2026): after the bot checks and the caps (so a flood cannot run up model
  // calls), before any email or sheet write. A model reads the entry; clear spam is HELD in the
  // mailer's KV (never emailed, never in the sheet, never deleted) and the sender gets the same 202 a
  // dropped replay gets, so a bot learns nothing. Anything else, and EVERY failure of the screen
  // (no mailer, an old mailer, no model, a timeout, bad JSON, a hold that could not be written),
  // delivers as before: a real person is never lost to this check. A signed probe is never read.
  // Nor is an entry with an attached deck ever HELD: a held row keeps no file, so a hold would lose it.
  if (!isProbe && !deckFile && (await screenHolds(env, { host, form: formName, lane, fields }))) {
    console.error('lead held', JSON.stringify({ reason: 'spam_read', lane, form: formName, host }));
    return json({ ok: true, sheet: 'skipped' }, 202);
  }
  // A founder application that would become a deal if the bot check passed (_lib/founder-deal.mjs).
  const founder = { site: siteForHost(host), leadType: clean(fields.lead_type), isProbe, isTest: isTestInquiry(fields, request.url, env), description: fields.description };
  const founderEntry = founderDealWanted({ ...founder, lane: 'checked' });
  // One with a deck is still read, so junk with a PDF is emailed but kept out of Deal flow. It is read, never
  // held (noHold); no answer from the reader changes nothing.
  const deckReadAsSpam = Boolean(deckFile) && founderEntry && (await screenRead(env, { host, form: formName, lane, fields, noHold: true }))?.action === 'hold';
  const toDealFlow = founderDealWanted({ ...founder, lane }) && !deckReadAsSpam;
  const keptOutLine = founderEntry && !toDealFlow ? (lane === 'unchecked' ? DEAL_FLOW_UNCHECKED_LINE : DEAL_FLOW_SPAM_LINE) : null;

  const leadSource = clean(fields.lead_source);
  const isCommunityViabilityAssessment = leadSource === 'community_viability_assessment';
  // Our own TEST submissions reach only her inbox, never the lead recipient (Scooter).
  const ourTest = !isProbe && isOurTest(fields, env, request.url);
  const to = isProbe
    ? PROBE_TO
    : isCommunityViabilityAssessment
      ? clean(env.COMMUNITY_ASSESSMENT_TO) || 'scooter@westpeek.ventures'
      : ourTest
        ? clean(env.LEAD_TEST_TO)
        : clean(env.LEAD_TO) || 'scooter@westpeek.ventures';
  const site = host;

  // Give and Take and Network OS forms: KEPT in Network OS before anything is sent, so the review
  // queue always has what Scooter's email announces. A door that will not take it refuses the
  // submission (nothing emailed); Network OS's own refusals (an offer on an ask that is not on the
  // board, the asker's own, a second offer) come back to the visitor as they are.
  let nosMail = null;
  let nosId = null;
  if (gtKind || isSiteForm) {
    const test = isTestInquiry(fields, request.url, env);
    const sid = newSubmissionId();
    const at = confirmedAt || Date.now();
    const payload = gtKind
      ? giveTakePayload(gtKind, fields, { submissionId: sid, host, confirmedAt: at, test })
      : {
          submission_id: sid, host, form_slug: siteForm.slug, form_updated_at: siteForm.updated_at, form_title: siteForm.title,
          name: clean(fields.name), email: email.toLowerCase(), answers: formAnswers,
          newsletter: wantsNewsletter(fields) ? 'yes' : 'no', email_confirmed_at: confirmedAt ? new Date(confirmedAt).toISOString() : '',
          test, submitted_at: new Date(at).toISOString()
        };
    if (codeId) {
      // Claimed before the write, so two submissions racing with one code cannot both be kept.
      codeClaimedAt = Date.now();
      let claimed = false;
      try { claimed = await claimCode(env, codeId, codeClaimedAt); } catch (err) {
        console.error('lead refused', JSON.stringify({ reason: 'email_code_claim', form: formName, host, error: String(err).slice(0, 200) }));
        return json({ ok: false, error: 'code_unavailable', message: 'We could not take that just now. Please try again in a few minutes.' }, 503);
      }
      if (!claimed) return json({ ok: false, error: 'code_not_sent' }, 400);
    }
    const kept = gtKind ? await postGiveTake(route.env, payload) : await postFormResponse(route.env, payload);
    if (kept.state !== 'ok' && codeId) await releaseCode(env, codeId, codeClaimedAt);
    if (kept.state === 'refused' && ['ask_not_found', 'own_ask', 'already_offered', 'form_closed', 'form_not_found'].includes(kept.error)) {
      return json({ ok: false, error: kept.error }, kept.error === 'form_closed' ? 410 : kept.error.endsWith('not_found') ? 404 : 409);
    }
    if (kept.state !== 'ok') {
      console.error(`lead refused${kept.state === 'not_configured' ? ' NAMED_STOP=NETWORK_OS_INTAKE_NOT_CONFIGURED' : ''}`, JSON.stringify({ reason: 'network_os_keep', state: kept.state, status: kept.status, error: kept.error, form: formName, host }));
      return json({ ok: false, error: gtKind ? 'give_take_unavailable' : 'forms_unavailable', message: 'We could not take that just now. Please try again in a few minutes.' }, 503);
    }
    nosId = String(kept.data.id || kept.data.response_id || '');
    nosMail = gtKind
      ? giveTakeMail(gtKind, payload)
      : answersMail(siteForm, formAnswers, { name: payload.name, email: payload.email, newsletter: payload.newsletter === 'yes', submittedAt: payload.submitted_at });
  }

  // The sheet write starts now and is awaited at the end, so it runs alongside
  // the email rather than after it. It is started even when delivery is
  // unconfigured: the person still belongs in the network sheet, and losing
  // them because a mail key is missing would be a second failure caused by the
  // first. A probe never writes.
  // Give and Take and Network OS forms never write the contacts tab from here (NEVER_SHEET_FORMS):
  // they are already in Network OS's review queue, newsletter consent included.
  // A preview's TEST entry is 'skipped', which raises no "not saved" alert.
  const sheetWrite = isProbe || route.preview === 'test' ? Promise.resolve('skipped') : nosMail ? Promise.resolve('not_applicable') : addToNetworkSheet(fields, route.env, request, site);
  // A productions inquiry also lands in Scooter's own dashboard (his private database on this same
  // Pages project), beside his form's responses (Scooter, 14 Nov 2026: "Wire the forms on my live
  // sites to feed this same flow"). Never a network sheet; it never changes what the visitor sees.
  // A preview's database is its own, so a real person's inquiry there is kept by the mailer Worker,
  // which holds the live one.
  const dashboardKept = !isProbe && siteForHost(host) === 'productions'
    ? (route.preview === 'real' ? keepInquiryLive(env, fields) : recordWebInquiry(env, fields))
    : Promise.resolve('not_applicable');
  const savedLive = route.preview === 'real' && (await dashboardKept) === 'ok';

  // Only the traps are stripped from the notification. company_website is real
  // founder-supplied data the fund wants, so it stays in the email body.
  const lines = leadMailLines(fields, deck, new Date(), keptOutLine);
  // A productions inquiry is read on Scooter's phone (Scooter, 15 Nov 2026): his own layout, no
  // empty or tracking lines, a link to Inquiries. Every other site keeps its raw field list.
  const inquiry = siteForHost(host) === 'productions' ? productionsInquiryMail(fields, request.url, new Date(), env, savedLive) : null;
  // A notice says who it is from and carries the same words as HTML. This is NOT a proven Spam fix:
  // why Gmail filed notices as Spam is not established. SPF, DKIM and DMARC pass, and a preview TEST
  // in this shape still went to Spam (29 Dec 2026).
  // The subject is one line, always: no visitor text can add a header. A TEST submission says so up front.
  const subject = `${isProbe ? '[probe] ' : ''}${!inquiry && !isProbe && isTestInquiry(fields, request.url, env) ? 'TEST: ' : ''}${inquiry ? inquiry.subject : nosMail ? nosMail.subject : isCommunityViabilityAssessment
      ? `New Community Viability Assessment — ${clean(fields.organization) || email}`
      : `New enquiry from ${site}${isProbe ? '' : subjectWho(fields)}`}`.replace(/[\r\n]+/g, ' ');
  const text = inquiry ? inquiry.text : nosMail ? `${nosMail.text}\n\nSubmitted from: ${request.url}` : `${lines}\n\nSubmitted from: ${request.url}`;
  const mail = {
    to,
    replyTo: email,
    subject,
    text,
    html: inquiry ? inquiry.html : noticeHtml(subject, text),
    deckFile
  };

  // Two independent channels: Cloudflare email first (Sequoia, 6 Nov 2026), Resend only if it
  // did not deliver. A probe exercises BOTH so a dead backup is found on a quiet week.
  const delivery = await deliver(env, mail, { both: isProbe });

  if (isProbe) {
    // A channel-1 address still waiting for its verification click is a NOTE, not a failure
    // (Sequoia, 7 Nov 2026): the lead path is Resend meanwhile, and it starts working by itself
    // once the address is verified.
    const cfOk = delivery.channels.cloudflare === 'ok' || delivery.channels.cloudflare === 'unverified';
    const ok = cfOk && delivery.channels.resend === 'ok';
    console.log('lead probe', JSON.stringify({ host, channels: delivery.channels, detail: delivery.detail }));
    if (ok) later(reportProbe(env, { host, started_at: startedAt }));
    return json({ ok, probe: true, channels: delivery.channels, ...(delivery.unverified ? { unverified: delivery.unverified } : {}), ...(ok ? {} : { error: 'probe_failed', detail: delivery.detail }) }, ok ? 200 : 502);
  }

  const delivered = Boolean(delivery.deliveredBy);
  const bothUnconfigured = delivery.channels.cloudflare === 'not_configured' && delivery.channels.resend === 'not_configured';
  const error = delivered ? null : bothUnconfigured ? 'delivery_not_configured' : 'delivery_failed';
  // For the alarm, an unconfigured channel is a broken channel: the lead has one way out, not two.
  const alarmChannels = {};
  for (const [ch, v] of Object.entries(delivery.channels)) alarmChannels[ch] = !bothUnconfigured && v === 'not_configured' ? 'failed' : v;
  // Reported once the sheet write has finished, so a lost save alarms like a lost email.
  // email_hash and test feed the hourly watch's ledger (functions/_lib/lead-watch.mjs): the hash lets
  // it ask Network OS whether this lead owns a contacts row, without the address leaving this site.
  // The status this submission is answered with (below): the hourly watch matches Cloudflare's 200s
  // to ledger rows that say 200. A kept Give & Take or form answer is 200 even when no email went out.
  const answered = !delivered && !nosMail ? (bothUnconfigured ? 503 : 502) : 200;
  // A founder's application also becomes a new deal in West Peek OS (_lib/founder-deal.mjs), whether
  // or not the email went out. In the background: it never changes or delays this answer.
  const founderDeal = toDealFlow
    ? sendFounderDeal(env, founderHandoff({
        submissionId: newSubmissionId(), host, form: clean(fields.lead_type), fields, delivered,
        receivedAt: new Date(startedAt).toISOString(),
        deck: deckFile ? { filename: deckFile.filename, content: bytesToBase64(deckFile.bytes) } : null
      }), { callMailer: mailerReady(env) ? callMailer : null })
    : Promise.resolve(null);
  later(Promise.all([sheetWrite, founderDeal]).then(async ([sheet, dealResult]) => reportOutcome(env, {
    ...(dealResult ? { founder_deal: dealResult } : {}),
    host, form: formName, delivered, delivered_by: delivery.deliveredBy, channels: alarmChannels,
    bot_check: botCheck, quota, error, detail: delivery.detail, sheet,
    email_hash: await contactEmailHash(email), test: isTestInquiry(fields, request.url, env), started_at: startedAt, answered
  })));
  const sheetSoFar = () => within(sheetWrite, SHEET_WAIT_MS, 'pending');

  // A Give and Take ask or a form answer is already KEPT in Network OS's review queue, so a failed
  // email (alarmed above) does not lose it and the visitor is not asked to send it twice.
  if (!delivered && !nosMail) {
    console.error('lead delivery failed on every channel', JSON.stringify({ host, form: formName, channels: delivery.channels, detail: delivery.detail }));
    await dashboardKept;
    return json({ ok: false, error, sheet: await sheetSoFar(), bot_check: botCheck, lane, deck, channels: delivery.channels }, bothUnconfigured ? 503 : 502);
  }

  // The email is delivered, so the visitor succeeded. The sheet result is
  // reported, never allowed to overturn that.
  await dashboardKept;
  const nosOut = nosMail ? { kept: 'network_os', ...(gtKind ? { give_take: 'saved' } : { form: 'saved' }), ...(nosId ? { id: nosId } : {}) } : {};
  // The founder's "it arrived" note: after our copy, started beside the contacts save and never
  // chained on it, so a slow save cannot push the note past the background limit. Never awaited here,
  // so it cannot slow, change or fail this answer. _lib/founder-note.mjs decides who gets one.
  later(sendFounderNote(env, {
    host, site: siteForHost(host), leadType: clean(fields.lead_type), email, name: clean(fields.name), company: clean(fields.company),
    // A preview's bot check is Cloudflare's always-pass test key, so it mails no address a stranger typed.
    lane, quota, delivered, isProbe, ourTest, isTest: isTestInquiry(fields, request.url, env) || isBranchPreview(host)
  }, { callMailer: mailerReady(env) ? callMailer : null, send: sendViaResend, report: reportOutcome }));
  const sheet = await sheetSoFar();
  if (sheet === 'ok' && (formName === 'community_join' || formName === 'community_join_home')) {
    await invalidateMemberCountCache(host);
  }
  return json({ ok: true, ...(ourTest ? { test_inbox: true } : {}), sheet, bot_check: botCheck, lane, deck, delivered_by: delivery.deliveredBy, channels: delivery.channels, ...nosOut }, 200);
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * A TEST submission we made ourselves: marked TEST (isTestInquiry) AND sent from an address in
 * LEAD_TEST_TO (a +tag allowed). Its email goes to LEAD_TEST_TO only. A keyword alone never reroutes
 * a real person's lead: the address has to be ours.
 */
export function isOurTest(fields, env, requestUrl) {
  const ours = parseAddressList(env && env.LEAD_TEST_TO).map((a) => a.toLowerCase());
  if (!ours.length) return false;
  const email = clean(fields.email).toLowerCase().replace(/\+[^@]*@/, '@');
  return ours.includes(email) && isTestInquiry(fields, requestUrl, env);
}

/**
 * A submission is a TEST when it came from a local run (localhost), its email
 * is at a domain no person can own (.test, example.com/.org/.net, RFC 2606; resend.dev), its name or
 * organization is marked with the word TEST in capitals, or it comes from our own test inbox
 * (env.LEAD_TEST_TO) with a +test tag (the email-only newsletter form has no name to mark). Never a
 * word in lower or mixed case: a real founder named "Celeste Testa", "Test Kitchen LLC" or
 * "jane.test@gmail.com" is a real lead, and a TEST lead is never alerted by the hourly watch.
 */
export function isTestInquiry(fields, requestUrl, env = {}) {
  const host = new URL(requestUrl).hostname.toLowerCase();
  // The host never makes a deployed entry a TEST: real people reach the site's pages.dev addresses too,
  // the alias (a founder, 26 Dec 2026) and a preview (a sign-up, 29 Dec 2026). Test runs mark themselves.
  if (isLocalHost(host)) return true;
  const email = clean(fields.email).toLowerCase();
  if (/\.test$/.test(email) || /@(?:[^@]+\.)?(?:example\.(?:com|org|net)|resend\.dev)$/.test(email)) return true;
  const tagged = email.match(/^([^@+]+)\+test(?:[-_.][^@]*)?@(.+)$/);
  if (tagged && parseAddressList(env && env.LEAD_TEST_TO).includes(`${tagged[1]}@${tagged[2]}`)) return true;
  return [fields.name, fields.organization].some((v) => /(^|[^A-Za-z])TEST([^A-Za-z]|$)/.test(clean(v)));
}

/** "Saturday, November 15, 2026 at 3:42 PM EST": the moment it arrived, in Eastern time. */
export function easternTime(date = new Date()) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
  }).format(date);
}

/**
 * Scooter's inquiry email (15 Nov 2026), in his order: Name, Email (a link), Organization, Title,
 * Service, Event dates (virtual / hybrid only), Needs
 * (the choice and their own words), Timing, Heard about us, Submitted (Eastern), then Open in the
 * dashboard (Inquiries on the same site the form was sent from). Empty fields and the hidden
 * tracking fields are left out; a test submission says TEST in the subject.
 */
/**
 * Event dates from the Get in touch form, asked only when Virtual / hybrid event production is the
 * service (Scooter, 15 Nov 2026: "ask for event start and end dates and carry them into the deal").
 * Plain YYYY-MM-DD only; an end before the start is kept as typed but never reordered.
 */
export function eventDatesFrom(fields) {
  const day = (k) => (/^\d{4}-\d{2}-\d{2}$/.test(clean(fields[k])) ? clean(fields[k]) : '');
  const start = day('event_start');
  const end = day('event_end');
  if (!start && !end) return null;
  const say = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return { start, end, words: start && end && start !== end ? `${say(start)} to ${say(end)}` : say(start || end) };
}

/**
 * Who sent it, for the end of a notice's subject: the name, then the company. Visitor text, so only
 * what is plainly a name (founder-note.mjs: no link, no phone number, no odd characters, capped), and
 * never a part holding a word the inboxes' own filters and West Peek OS sort on, or a real person
 * would be filed as a test.
 */
export function subjectWho(fields) {
  const parts = [fields.name, clean(fields.organization) || fields.company]
    .map((v) => noteCompany(v))
    .filter((v) => v && !/\b(test|probe|ignore)s?\b|new inquiry/i.test(v));
  return parts.length ? `: ${[...new Set(parts)].join(', ')}` : '';
}

/**
 * Where an inquiry email's "Open in the dashboard" goes (Scooter, 19 Nov 2026: "Please confirm new
 * inquiry emails link to the live dashboard, not the preview address"). Every production host (the
 * apex, www, the aliases, the project's own pages.dev name) links to the live dashboard; only a
 * Pages preview of a branch, or a local run, links to itself, and those emails are marked TEST.
 */
export const LIVE_DASHBOARD_ORIGIN = 'https://westpeekproductions.com';
export function inquiryDashboardOrigin(requestUrl) {
  const u = new URL(requestUrl);
  const host = u.hostname.toLowerCase();
  const preview = host.endsWith('.west-peek-productions.pages.dev') || host === 'localhost' || host === '127.0.0.1';
  return preview ? u.origin : LIVE_DASHBOARD_ORIGIN;
}

export function productionsInquiryMail(fields, requestUrl, now = new Date(), env = {}, savedLive = false) {
  const v = (k) => clean(fields[k]);
  const name = v('name');
  const org = v('organization') || v('company');
  const email = v('email');
  const choice = v('need_type') === 'Other' ? (v('need_other') ? `Something else: ${v('need_other')}` : 'Something else') : v('need_type');
  const needs = [choice, v('initiative') || v('message')].filter(Boolean).join(' — ');
  const heard = [v('heard_about'), v('heard_about_detail')].filter(Boolean).join(' · ');
  const test = isTestInquiry(fields, requestUrl, env);
  // A real inquiry is worked in the live dashboard even when it was sent from a preview.
  const dashboard = `${test ? inquiryDashboardOrigin(requestUrl) : LIVE_DASHBOARD_ORIGIN}/dashboard/inquiries`;
  const events = eventDatesFrom(fields);
  const rows = [
    ['Name', name], ['Email', email], ['Organization', org], ['Title', v('job_title')], ['Service', v('service')],
    ['Event dates', events ? events.words : ''], ['Needs', needs],
    ['Timing', v('timing')], ['Heard about us', heard], ['Submitted', easternTime(now)]
  ].filter(([, val]) => val);
  const who = [org, name].filter(Boolean).join(' - ') || email;
  const notListed = !test && !savedLive && inquiryDashboardOrigin(requestUrl) !== LIVE_DASHBOARD_ORIGIN
    ? 'Sent from a preview copy of the site, so it is not in the live dashboard list. The details are all in this email.'
    : '';
  const subject = `${test ? 'TEST: ' : ''}New inquiry: ${who}`;
  const text = `${test ? 'TEST SUBMISSION\n\n' : ''}${rows.map(([k, val]) => `${k}: ${val}`).join('\n')}\n\nOpen in the dashboard: ${dashboard}${notListed ? `\n${notListed}` : ''}\n\nReply to this email to answer ${name || email} directly.`;
  const cell = (k, val) => {
    const shown = k === 'Email' ? `<a href="mailto:${escapeHtml(val)}" style="color:#c25e00">${escapeHtml(val)}</a>` : escapeHtml(val).replace(/\n/g, '<br>');
    return `<tr><td style="padding:10px 0 2px;font-size:13px;color:#6b6b6b">${k}</td></tr><tr><td style="padding:0 0 10px;font-size:17px;line-height:1.45;color:#111;border-bottom:1px solid #eee;word-break:break-word;overflow-wrap:anywhere">${shown}</td></tr>`;
  };
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:#fff"><div style="max-width:560px;margin:0 auto;padding:20px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">`
    + (test ? '<p style="margin:0 0 12px;padding:8px 12px;background:#fff3e0;color:#8a3c00;font-weight:700;font-size:14px;border-radius:6px">TEST SUBMISSION</p>' : '')
    + `<h1 style="margin:0 0 8px;font-size:20px;line-height:1.3;color:#111">New inquiry: ${escapeHtml(who)}</h1>`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed">${rows.map(([k, val]) => cell(k, val)).join('')}</table>`
    + `<p style="margin:20px 0 8px"><a href="${escapeHtml(dashboard)}" style="display:inline-block;padding:14px 20px;background:#ff8500;color:#111;font-weight:700;font-size:16px;text-decoration:none;border-radius:8px">Open in the dashboard</a></p>`
    + (notListed ? `<p style="margin:0 0 8px;font-size:13px;color:#6b6b6b">${notListed}</p>` : '')
    + `<p style="margin:12px 0 0;font-size:13px;color:#6b6b6b">Reply to this email to answer ${escapeHtml(name || email)} directly.</p></div></body></html>`;
  return { subject, text, html, test, dashboard };
}

const MAILER_URL = 'https://forms-mailer.internal';

function mailerReady(env) {
  return Boolean(env.FORMS_MAILER && typeof env.FORMS_MAILER.fetch === 'function' && clean(env.FORMS_MAILER_SECRET));
}

async function callMailer(env, path, payload) {
  return env.FORMS_MAILER.fetch(`${MAILER_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forms-mailer-secret': clean(env.FORMS_MAILER_SECRET) },
    body: JSON.stringify(payload)
  });
}

/**
 * Tell the hourly watch about a signed probe this site answered 200, whoever sent it: the watch counts
 * every 200 on /api/lead against its ledger. A ledger write only, never an alarm; if it fails, the watch
 * flags that hour, which is the safe direction.
 */
async function reportProbe(env, seen) {
  if (!mailerReady(env)) return console.error('OUTPUT probe ledger NAMED_STOP=MAILER_NOT_BOUND');
  try {
    const res = await callMailer(env, '/probe-seen', seen);
    if (!res.ok) console.error(`OUTPUT probe ledger NAMED_STOP=LEDGER_NOT_WRITTEN status=${res.status}`);
  } catch (err) {
    console.error(`OUTPUT probe ledger NAMED_STOP=LEDGER_NOT_WRITTEN ${String(err).slice(0, 160)}`);
  }
}

/** A preview's real productions inquiry, kept in the LIVE dashboard database by the mailer Worker. */
async function keepInquiryLive(env, fields) {
  if (!mailerReady(env)) return 'failed';
  try {
    const res = await callMailer(env, '/web-inquiry', { fields });
    if (res.ok) return 'ok';
    console.error('web inquiry not kept live', JSON.stringify({ status: res.status }));
  } catch (err) {
    console.error('web inquiry not kept live', String(err).slice(0, 200));
  }
  return 'failed';
}

/**
 * Channel 1: the forms-mailer Worker's send_email binding.
 * 'ok' | 'failed' | 'unverified' | 'not_configured'. 'unverified' means Email Routing refused the
 * recipient because it is not (yet) a verified destination address: the Worker answers 422
 * recipient_unverified and names it, and Resend carries the lead instead.
 */
export async function sendViaCloudflare(env, mail) {
  if (!mailerReady(env)) return { status: 'not_configured', detail: 'cloudflare: FORMS_MAILER binding or FORMS_MAILER_SECRET not set' };
  try {
    const res = await callMailer(env, '/send', {
      to: mail.to, replyTo: mail.replyTo, subject: mail.subject, text: mail.text, ...(mail.html ? { html: mail.html } : {}),
      ...(mail.deckFile ? { attachments: [{ filename: mail.deckFile.filename, contentBase64: bytesToBase64(mail.deckFile.bytes), type: 'application/pdf' }] } : {})
    });
    if (res.ok) return { status: 'ok' };
    const raw = await res.text().catch(() => '');
    let body = null;
    try { body = JSON.parse(raw); } catch { /* not JSON */ }
    if (res.status === 422 && body && body.error === 'recipient_unverified') {
      return { status: 'unverified', address: body.address || mail.to, detail: `cloudflare: ${body.address || mail.to} is not a verified Email Routing destination address yet` };
    }
    return { status: 'failed', detail: `cloudflare: ${res.status} ${raw.slice(0, 200)}` };
  } catch (err) {
    return { status: 'failed', detail: `cloudflare: ${String(err).slice(0, 200)}` };
  }
}

/** Channel 2: Resend. 'ok' | 'failed' | 'not_configured'. */
export async function sendViaResend(env, mail) {
  const apiKey = clean(env.RESEND_API_KEY);
  const from = mail.from || clean(env.EMAIL_FROM);
  if (!apiKey || !from) return { status: 'not_configured', detail: 'resend: RESEND_API_KEY or EMAIL_FROM not set' };
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', ...(mail.idempotencyKey ? { 'Idempotency-Key': mail.idempotencyKey } : {}) },
      ...(mail.timeoutMs ? { signal: AbortSignal.timeout(mail.timeoutMs) } : {}),
      body: JSON.stringify({
        from,
        to: [mail.to],
        ...(mail.headers ? { headers: mail.headers } : {}),
        reply_to: mail.replyTo,
        subject: mail.subject,
        text: mail.text,
        ...(mail.html ? { html: mail.html } : {}),
        ...(mail.deckFile ? { attachments: [{ filename: mail.deckFile.filename, content: bytesToBase64(mail.deckFile.bytes) }] } : {})
      })
    });
    if (res.ok) return { status: 'ok' };
    const raw = await res.text().catch(() => '');
    let errorName = '';
    try { errorName = /^[a-z_]{1,60}$/.exec(JSON.parse(raw).name)?.[0] || ''; } catch { /* no error name */ }
    return { status: 'failed', httpStatus: res.status, errorName, detail: `resend: ${res.status} ${raw.slice(0, 200)}` };
  } catch (err) {
    return { status: 'failed', detail: `resend: ${String(err).slice(0, 200)}` };
  }
}

/**
 * Channel 1 sends to FORMS_PROBE_CF_TO, the one address that is a verified Email Routing
 * destination (vault WP_FORMS_PROBE_CF_TO; never committed), because Cloudflare email reaches
 * nothing else (7 Nov 2026: LEAD_TO had been added as a destination on 6 Nov but never verified,
 * so every submission's Cloudflare leg failed with "destination address is not a verified
 * address"; Sequoia: send channel 1 to that verified address instead). When that address is not
 * LEAD_TO, Resend ALSO sends to LEAD_TO, so the lead recipient gets every lead unchanged.
 * Without FORMS_PROBE_CF_TO, channel 1 tries LEAD_TO itself.
 */
export async function deliver(env, mail, { both = false } = {}) {
  const channels = { cloudflare: 'not_configured', resend: 'skipped' };
  const details = [];
  let deliveredBy = null;
  const cfTo = parseAddressList(env.FORMS_PROBE_CF_TO)[0] || mail.to;
  const cf = await sendViaCloudflare(env, { ...mail, to: cfTo });
  channels.cloudflare = cf.status;
  if (cf.detail) details.push(cf.detail);
  if (cf.status === 'ok') deliveredBy = 'cloudflare';
  const alsoResend = both || cfTo.toLowerCase() !== String(mail.to).toLowerCase();
  if (!deliveredBy || alsoResend) {
    const rs = await sendViaResend(env, mail);
    channels.resend = rs.status;
    if (rs.detail) details.push(rs.detail);
    if (rs.status === 'ok' && !deliveredBy) deliveredBy = 'resend';
  }
  return { channels, deliveredBy, detail: details.join(' | '), ...(cf.address ? { unverified: cf.address } : {}) };
}

/**
 * Hand one outcome to the forms-mailer Worker, which keeps the incident records and sends the
 * alarm / "fixed" emails. If the Worker cannot be reached and something is wrong, the alarm goes
 * out from here through Resend instead (deduped per code per hour, per data centre).
 */
export async function reportOutcome(env, outcome) {
  // Stopped here as well as in the Worker: the Worker deploys by hand, and the direct Resend path below
  // does not go through it.
  if (suppressPreviewAlarm(outcome)) return 'preview_logged';
  const incidents = incidentsFor(outcome);
  if (mailerReady(env)) {
    try {
      const res = await callMailer(env, '/report', outcome);
      if (res.ok) {
        // The Worker is deployed by hand and can run older code than this site. Every incident it
        // did not judge (an older copy answers with no `judged` list) is alarmed from here.
        const body = await res.json().catch(() => null);
        const judged = Array.isArray(body && body.judged) ? body.judged : [];
        const unknown = incidents.filter((code) => !judged.includes(code));
        if (!unknown.length) return 'reported';
        outcome = { ...outcome, detail: `${outcome.detail || ''} | the alarm Worker does not know: ${unknown.join(', ')}` };
        return alarmDirect(env, outcome, unknown, 'alarm_worker_outdated');
      }
      outcome = { ...outcome, detail: `${outcome.detail || ''} | report: ${res.status}` };
    } catch (err) {
      outcome = { ...outcome, detail: `${outcome.detail || ''} | report: ${String(err).slice(0, 120)}` };
    }
  }
  if (!incidents.length) return 'nothing_to_report';
  return alarmDirect(env, outcome, incidents, 'mailer_unreachable');
}

/** Alarm each code straight to FORMS_ALARM_TO through Resend (deduped per code per hour). */
async function alarmDirect(env, outcome, incidents, why) {
  const codes = [...incidents, why];
  let sent = 0;
  for (const code of codes) {
    if (!(await claimDirectAlarm(code))) continue;
    const mail = alarmEmail({ code, record: { first_seen: why === 'mailer_unreachable' ? 'unknown (the alarm Worker could not be reached, so no history)' : 'unknown (the alarm Worker runs older code that does not know this alarm)', count: 'at least 1', delivered: outcome.delivered ? 'at least 1' : 0, lost: outcome.delivered ? 0 : 'at least 1', last_detail: outcome.detail }, outcome });
    for (const to of parseAddressList(env.FORMS_ALARM_TO)) {
      const r = await sendViaResend(env, { to, subject: mail.subject, text: mail.text, html: noticeHtml(mail.subject, mail.text) });
      if (r.status === 'ok') sent += 1;
      else console.error('lead alarm could not be sent', JSON.stringify({ code, detail: r.detail }));
    }
  }
  if (!parseAddressList(env.FORMS_ALARM_TO).length) console.error('lead alarm NAMED_STOP=FORMS_ALARM_TO_MISSING', JSON.stringify({ incidents }));
  return sent ? 'alarmed_direct' : 'alarm_not_sent';
}

/** At most one direct alarm per code per hour (Cache API, per data centre; no cache = send). */
async function claimDirectAlarm(code) {
  const cache = globalThis.caches?.default;
  if (!cache) return true;
  const slot = Math.floor(Date.now() / ALARM_INTERVAL_MS);
  const key = new Request(`https://lead-alarm.invalid/${code}/${slot}`);
  try {
    if (await cache.match(key)) return false;
    await cache.put(key, new Response('1', { headers: { 'cache-control': `max-age=${ALARM_INTERVAL_MS / 1000}` } }));
  } catch { /* a failing cache never silences an alarm */ }
  return true;
}

// A GET should say what this endpoint is rather than 404, so the next person
// checking whether it exists gets an answer.
export function onRequestGet({ request, env } = {}) {
  const body = { ok: false, error: 'method_not_allowed', hint: 'POST a contact form here' };
  let host = '';
  try { host = new URL(request.url).hostname; } catch { /* no request: bare probe */ }
  if (host) {
    const state = turnstileState(env || {}, host);
    body.bot_check = state;
    // The site key is public by design; the page needs it to render the widget.
    if (state === 'ok') body.turnstile_site_key = clean(env.TURNSTILE_SITE_KEY);
    // Whether our TEST submissions have their own inbox (the e2e refuses to send on production without it).
    body.test_inbox = parseAddressList(env && env.LEAD_TEST_TO).length ? 'configured' : 'missing';
  }
  return json(body, 405);
}
