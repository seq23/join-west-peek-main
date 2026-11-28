/**
 * POST /api/give-take/code  { email }: emails a 6-digit code to the address typed into a Give and
 * Take form (Scooter, 28 Nov 2026: "Verified email: yes, by a 6-digit email code. Use it for Give and
 * Take and the newsletter box"). /api/lead refuses an ask or offer without the right code, so nobody
 * can post, or join the list, with someone else's address. No password, no account, nothing paid:
 * it is sent through the site's existing Resend key.
 *
 * Gates, in order: joinwestpeek.com only; CLOSED while Give and Take is closed (410, before anything
 * is counted, stored or sent); same-origin only; one valid address; the store set up; at most 3 codes
 * an hour per address, 10 per connection, 300 a day site-wide (429). Only a hash of the code is kept,
 * for 15 minutes of use and a day of record. A code that could not be emailed is deleted.
 * On a PREVIEW deployment only (mayReturnReviewLinks: the preview environment's own flag AND a branch
 * host) the code also comes back in the response, so `npm run first-run` can finish its TEST ask.
 */
import { siteForHost, sameOrigin, looksLikeEmail, sendViaResend, mayReturnReviewLinks } from '../lead.js';
import { giveTakeOpen, giveTakeReady, issueCode, dropCode, codeMail, CODE_TTL_MINUTES } from '../../_lib/give-take.mjs';

function json(body, status) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

export async function onRequestPost({ request, env }) {
  const host = new URL(request.url).hostname;
  if (siteForHost(host) !== 'community') return json({ ok: false, error: 'not_found' }, 404);
  if (!giveTakeOpen(env)) return json({ ok: false, error: 'give_take_closed', message: 'Give and Take is opening soon. Nothing was sent or kept.' }, 410);
  if (!sameOrigin(request, host)) return json({ ok: false, error: 'forbidden' }, 403);
  let body = {};
  try { body = await request.json(); } catch { body = {}; }
  const email = String(body?.email ?? '').trim();
  if (!looksLikeEmail(email)) return json({ ok: false, error: 'invalid_email' }, 400);
  if (!giveTakeReady(env)) {
    console.error('give and take code NAMED_STOP=GIVE_TAKE_NOT_SET_UP: run npm run give-take:setup for this environment');
    return json({ ok: false, error: 'give_take_unavailable' }, 503);
  }
  let issued;
  try { issued = await issueCode(env, email, request.headers.get('cf-connecting-ip') || ''); } catch (err) {
    console.error('give and take code: store failed', String(err).slice(0, 200));
    return json({ ok: false, error: 'give_take_unavailable' }, 503);
  }
  if (issued.result === 'too_many') return json({ ok: false, error: 'code_rate_limited' }, 429);
  const mail = codeMail(issued.code);
  const sent = await sendViaResend(env, { to: email, replyTo: 'os@joinwestpeek.com', subject: mail.subject, text: mail.text });
  if (sent.status !== 'ok') {
    console.error('give and take code: not emailed', JSON.stringify({ status: sent.status, detail: String(sent.detail || '').slice(0, 200) }));
    await dropCode(env, issued.id);
    return json({ ok: false, error: 'code_not_emailed' }, 503);
  }
  return json({ ok: true, sent: true, minutes: CODE_TTL_MINUTES, ...(mayReturnReviewLinks(env, host) ? { test_code: issued.code } : {}) }, 200);
}

export function onRequestGet() {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
