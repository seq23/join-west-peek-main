/**
 * The short "we received your note" email to a founder who sent one of the two founder forms on the
 * ventures site (owner, 27 Dec 2026: "can we just send those replies going forward not go back and
 * send ?"). Only a submission handled from now on: nothing here reads past submissions.
 *
 * It is mail we sign, to an address a stranger typed, so every limit is closed by default:
 *   - only founder_apply and founder_pitch, on the ventures site, after the lead was delivered;
 *   - only the checked lane (the bot check passed) with a readable daily count, never a probe;
 *   - a TEST only when it is our own (isOurTest), with TEST: in the subject;
 *   - at most one per email address in 24 hours: the forms-mailer KV (/note-claim), and Resend's own
 *     Idempotency-Key for two requests at the same instant. A store that cannot be read sends nothing;
 *   - the name and company are visitor text: anything but plain name characters is replaced, and the
 *     company is repeated only when a model (in the mailer) reads it as a name, not an advert.
 *
 * Resend only: Cloudflare email reaches just the account's verified destinations on this plan
 * (developers.cloudflare.com/email-service/platform/limits/).
 */

import { contactEmailHash } from './lead-watch.mjs';

export const NOTE_FORMS = ['founder_apply', 'founder_pitch'];
export const NOTE_SUBJECT = 'We received your note to West Peek Ventures';
export const NOTE_FROM_NAME = 'West Peek Ventures';
export const NOTE_REPLY_TO = 'info@westpeek.ventures';
// The note runs in the 30 s a Pages Function has after its answer: claim plus send stay within 20 s,
// leaving time to report a failure.
export const NOTE_WAITS_MS = { claim: 8000, send: 12000 };

/** One line: line breaks become spaces, invisible characters go, look-alike dots become dots. */
const flat = (v) => String(v ?? '').slice(0, 500).normalize('NFKC').replace(/\u3002/g, '.')
  .replace(/[\s\p{Cc}]+/gu, ' ').replace(/\p{Cf}/gu, '').trim();

/**
 * The first word of the name, or '' when it is not plainly a name. Letters, apostrophes and hyphens
 * only, so a link, a number or an initial ("J.", "Dr.") never follows "Hi".
 */
export function noteFirstName(name) {
  const first = flat(name).split(' ')[0];
  return /^\p{L}[\p{L}\p{M}'’-]{0,39}$/u.test(first) ? first : '';
}

/**
 * The company as written, or '' when it is not plainly a company name: too long, too many words, a
 * character a name is not written with, a web address, or a phone-sized run of digits. Shape only,
 * never a word list: whether it MEANS a company is the model's read (lead-screen.mjs isCompanyName).
 */
export function noteCompany(company) {
  const c = flat(company).replace(/[ ,]+$/, '');
  if (!c || c.length > 60 || c.split(' ').length > 6) return '';
  if (!/^[\p{L}\p{M}\p{N} .,&'’()+-]+$/u.test(c) || !/[\p{L}\p{N}]/u.test(c)) return '';
  if (/[\p{L}\p{M}\p{N}-]\.\p{L}{2}/u.test(c) || /\d\.\d+\.\d/.test(c)) return '';
  if ((c.match(/\p{N}/gu) || []).length >= 7) return '';
  return c;
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Her words, verbatim. */
export function founderNote({ name, company, test = false }) {
  const first = noteFirstName(name);
  const about = noteCompany(company) || 'your company';
  const paragraphs = [
    first ? `Hi ${first},` : 'Hi,',
    `Thank you for telling us about ${about}${about.endsWith('.') ? '' : '.'} Your submission came through and is with our team. If we need anything else, we'll write to you at this address.`,
    'West Peek Ventures'
  ];
  return {
    subject: `${test ? 'TEST: ' : ''}${NOTE_SUBJECT}`,
    text: paragraphs.join('\n\n'),
    html: `<!doctype html><html lang="en"><body>${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}</body></html>`
  };
}

/** Whether this submission gets a note at all. Every condition must hold. */
export function noteWanted({ site, leadType, lane, quota, delivered, isProbe, isTest, ourTest }) {
  return delivered === true && isProbe === false && site === 'ventures' && NOTE_FORMS.includes(leadType)
    && lane === 'checked' && quota === 'ok' && (isTest === false || ourTest === true);
}

/** The inbox a day's limit is counted for: any +tag of an address is the same inbox. */
export const noteInbox = (email) => String(email ?? '').trim().toLowerCase().replace(/\+[^@]*@/, '@');

/** The forms' own sending address (EMAIL_FROM) under the fund's name, or '' when it is not set. */
export function noteFrom(emailFrom) {
  const raw = String(emailFrom ?? '').trim();
  const address = (/<([^<>]+)>/.exec(raw)?.[1] ?? raw).trim();
  return /^[^\s<>,;"]+@[^\s<>,;"]+$/.test(address) ? `${NOTE_FROM_NAME} <${address}>` : '';
}

/**
 * state: 'ok' (claimed now) | 'taken' (already sent today) | 'unreadable' (never treated as a yes).
 * companyIsName: the model's read of the company, true only when the mailer says so.
 */
async function claimNote(env, hash, company, callMailer) {
  if (!callMailer) return { state: 'unreadable' };
  let timer;
  try {
    const res = await Promise.race([callMailer(env, '/note-claim', { hash, company }), new Promise((r) => { timer = setTimeout(() => r(null), NOTE_WAITS_MS.claim); })]);
    const body = res ? await res.json().catch(() => null) : null;
    if (res && res.ok && body && body.ok === true && typeof body.allowed === 'boolean') return { state: body.allowed ? 'ok' : 'taken', companyIsName: body.company_is_name === true };
    return { state: 'unreadable' };
  } catch {
    return { state: 'unreadable' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Send the note in the background, once our copy is delivered. Never throws. A note that should have gone and did not is
 * logged and reported as founder_note_failed, with no name or address anywhere in either.
 *   deps.callMailer  (env, path, body) -> Response, or null when the site has no mailer
 *   deps.send        lead.js sendViaResend
 *   deps.report      lead.js reportOutcome
 */
export async function sendFounderNote(env, submission, { callMailer, send, report }) {
  if (!noteWanted(submission)) return 'not_wanted';
  const { host, leadType, email, name, company, ourTest } = submission;
  let result = 'failed';
  let why = '';
  try {
    const hash = await contactEmailHash(noteInbox(email));
    const claimed = await claimNote(env, hash, noteCompany(company), callMailer);
    if (claimed.state === 'taken') return 'already_sent';
    if (claimed.state !== 'ok') why = 'the once-a-day store (mailer /note-claim) could not be read';
    else {
      const from = noteFrom(env.EMAIL_FROM);
      const sent = from
        ? await send(env, {
            ...founderNote({ name, company: claimed.companyIsName ? company : '', test: ourTest }), from, to: email, replyTo: NOTE_REPLY_TO,
            headers: { 'Auto-Submitted': 'auto-generated' }, idempotencyKey: `founder-note/${hash}`, timeoutMs: NOTE_WAITS_MS.send
          })
        : { status: 'not_configured' };
      if (sent.status === 'ok') result = 'ok';
      // Resend already holds this key: another request is sending, or has sent, today's note.
      else if (sent.httpStatus === 409 && ['invalid_idempotent_request', 'concurrent_idempotent_requests'].includes(sent.errorName)) return 'already_sent';
      else why = sent.status === 'not_configured' ? 'RESEND_API_KEY or EMAIL_FROM not set' : `resend ${sent.httpStatus || 'unreachable'} ${sent.errorName || ''}`.trim();
    }
  } catch (err) {
    why = `crashed: ${String(err && err.name ? err.name : 'Error')}`;
  }
  if (result === 'failed') console.error('founder note not sent', JSON.stringify({ count: 1, form: leadType, why }));
  // note_host, never host: this is not a lead, so it adds no row to the hourly watch's ledger.
  try { await report(env, { note_host: host, form: leadType, founder_note: result, detail: why }); } catch (err) {
    console.error('founder note report failed', JSON.stringify({ count: 1, error: String(err && err.name ? err.name : 'Error') }));
  }
  return result;
}
