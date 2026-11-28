/**
 * Give and Take (joinwestpeek.com), the site half. Scooter, 28 Nov 2026: "Add "Give and Take" to the
 * left menu in Network OS. It shows each ask, who reviews it, and whether it is waiting, approved, or
 * introduced. A person reviews every ask before it appears anywhere. Asks stay anonymous and business
 * only. Names are shared only after both people say yes. Offers stay private." And his answers:
 * "Introductions: by hand for launch. No automatic anonymous relay." "Export: let me export the gives
 * and the asks at any time."
 *
 * How it is built (replacing PR #44's own D1 store and its emailed review links):
 *   1. The ask posts through /api/lead (lead_type give_and_take_ask) with every gate the other forms
 *      have (bot check, daily caps, two email channels) plus the 6-digit email code
 *      (functions/_lib/email-code.mjs). It is sent to Network OS's door POST /api/intake/give-take
 *      (functions/_lib/network-os.mjs) and kept there as WAITING. Review (approve, decline, take
 *      down, introduced), the reviewer, export and the 12-month deletion are Network OS screens.
 *      Scooter's email says a new ask is waiting in Network OS; it carries no action links.
 *   2. The board (/api/give-take/board) is Network OS's approved words only, passed through with
 *      nothing added: never a name, an email or an avatar.
 *   3. "I can help with this" posts an offer (lead_type give_and_take_offer, ask_id = the ask's public
 *      id) to the same door. Network OS refuses one on an ask that is not approved, the asker's own,
 *      or a second from one giver. The offer is never shown on the site. Intros are by hand.
 *   4. Neither form adds anyone to the network list (Scooter, 27 Nov 2026). Only the ticked newsletter
 *      box does, with the email confirmed by the code: name and email, never the ask or offer.
 */

import { NEWSLETTER_LABEL } from './site-forms.mjs';

export { NEWSLETTER_LABEL };
export const ASK_TYPE = 'give_and_take_ask';
export const OFFER_TYPE = 'give_and_take_offer';
/** Retention, decided by Scooter 28 Nov 2026 and carried out in Network OS. Said on the privacy draft. */
export const KEEP_ASK_MONTHS = 12;
export const HELP_KINDS = ['Introduction', 'Conversation', 'Feedback', 'Advice'];
const LIMITS = { name: 120, email: 200, ask: 1000, offer: 2000 };
const PUBLIC_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

const text = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);

/**
 * THE ONE SWITCH for taking Give and Take asks and offers (Scooter, 28 Nov 2026: "Give and Take stays
 * on "Opening soon" until the review queue, saving, email code, export, privacy words and consent box
 * all work in a test with fake entries, and I've seen the privacy words. Then I'll tell you to open
 * it.").
 *
 * false: scripts/build.mjs strips every <!--GT:open-->…<!--/GT:open--> block (the ask box, the
 * board and the offer form) from the built pages and keeps the <!--GT:closed--> "Opening soon"
 * block; functions/api/lead.js refuses an ask or offer (410 give_take_closed) before the bot check,
 * any count, email or Network OS write. Opening it is this one line set to true in a PR.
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
    // His spec: the giver agrees, when offering, that their name and email can be shared if the
    // offer is accepted. Without that yes there is nothing an introduction could rest on.
    if (String(fields.share_consent || '').trim().toLowerCase() !== 'yes') return 'missing_consent';
  }
  return null;
}

/** The newsletter box was ticked (value "yes"). Unticked, missing or anything else: no. */
export function wantsNewsletter(fields) {
  return String(fields?.newsletter ?? '').trim().toLowerCase() === 'yes';
}

/** What Network OS's give_take door receives for one ask or offer. */
export function giveTakePayload(kind, fields, { submissionId, host, confirmedAt, test }) {
  return {
    submission_id: submissionId,
    host,
    kind,
    ask_id: kind === 'offer' ? String(fields.ask_id) : '',
    name: text(fields.name, LIMITS.name),
    email: text(fields.email, LIMITS.email).toLowerCase(),
    words: kind === 'ask' ? text(fields.ask, LIMITS.ask) : text(fields.offer, LIMITS.offer),
    help_kind: helpKind(fields.help_kind) || '',
    share_consent_at: kind === 'offer' ? new Date(confirmedAt).toISOString() : '',
    newsletter: wantsNewsletter(fields) ? 'yes' : 'no',
    email_confirmed_at: new Date(confirmedAt).toISOString(),
    test: Boolean(test),
    submitted_at: new Date(confirmedAt).toISOString()
  };
}

/** Scooter's email: what came in, and that it waits for him in Network OS. No action links. */
export function giveTakeMail(kind, payload) {
  const where = 'Review it in Network OS (network.joinwestpeek.com), under Give and Take.';
  if (kind === 'ask') {
    return {
      subject: 'Give and Take: a new ask to review',
      text: [
        'A new Give and Take ask is waiting for review. Nothing is on the board until it is approved.',
        where,
        '',
        `Ask: ${payload.words}`,
        `Kind of help: ${payload.help_kind || 'not given'}`,
        `From: ${payload.name} <${payload.email}>`,
        `Email confirmed with a 6-digit code at ${payload.email_confirmed_at}.`,
        listLine(payload),
        `Submitted: ${payload.submitted_at}`
      ].join('\n')
    };
  }
  return {
    subject: 'Give and Take: someone can help',
    text: [
      'Someone offered to help with an ask on the Give and Take board. Neither person has been told anything.',
      'Intros are by hand: ask each person for a yes, then send the email introduction yourself.',
      where,
      '',
      `The offer: ${payload.words}`,
      `On ask: ${payload.ask_id}`,
      `Kind of help: ${payload.help_kind || 'not given'}`,
      `Offered by: ${payload.name} <${payload.email}>`,
      `Email confirmed with a 6-digit code at ${payload.email_confirmed_at}.`,
      listLine(payload),
      `The giver agreed their name and email can be shared if the offer is accepted (${payload.share_consent_at}).`,
      `Submitted: ${payload.submitted_at}`
    ].join('\n')
  };
}
function listLine(p) {
  return p.newsletter === 'yes' ? `Ticked "${NEWSLETTER_LABEL.replace(/ \(optional\)\.$/, '')}": added to the network list (name and email only).` : 'This person was NOT added to the network list (the newsletter box was not ticked).';
}
