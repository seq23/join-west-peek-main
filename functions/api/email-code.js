/**
 * POST /api/email-code  { email, purpose: "give_take" | "form" }: emails a 6-digit code to the
 * address typed (Scooter, 28 Nov 2026: "Verified email: yes, by a 6-digit email code. Use it for Give
 * and Take and the newsletter box."). /api/lead refuses a Give and Take ask or offer, and a form
 * answer with the newsletter box ticked, without the right code, so nobody can post, or join the
 * list, with someone else's address. No password, no account, nothing paid: it is sent through the
 * site's existing mail channels (Cloudflare email first, Resend as backup).
 *
 * Gates, in order: joinwestpeek.com only; purpose give_take is CLOSED while Give and Take is closed
 * (410, before anything is counted, stored or sent); same-origin only; one valid address; the SAME
 * Turnstile check /api/lead runs, and here it must PASS (no token, a forged or spent token, or a
 * token from another site is 400; the bot check not set up or siteverify unreachable is 503), before
 * anything is counted, stored or sent, so a script cannot make us email codes to strangers or use up
 * the daily cap real people need (review, 28 Nov 2026); the code store set up; at most 3 codes an
 * hour per address, 10 per connection, 300 a day site-wide (429).
 * Only a keyed hash of the code is kept (functions/_lib/email-code.mjs). A code that could not be
 * emailed is deleted. On a PREVIEW deployment only (mayReturnTestCode: the preview environment's own
 * flag AND a branch host), and only for a TEST address (isTestInquiry: a real person's code is never
 * handed back), the code also comes back in the answer, so `npm run first-run` can finish
 * a TEST submission.
 */
import { siteForHost, isLocalHost, sameOrigin, looksLikeEmail, sendViaResend, mayReturnTestCode, isTestInquiry, turnstileState, verifyTurnstile } from './lead.js';
import { giveTakeOpen } from '../_lib/give-take.mjs';
import { codeStoreReady, issueCode, dropCode, codeMail, CODE_TTL_MINUTES } from '../_lib/email-code.mjs';

function json(body, status) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

export async function onRequestPost({ request, env }) {
  const host = new URL(request.url).hostname;
  if (siteForHost(host) !== 'community' && !isLocalHost(host)) return json({ ok: false, error: 'not_found' }, 404);
  let body = {};
  try { body = await request.json(); } catch { body = {}; }
  const purpose = String(body?.purpose ?? '').trim();
  if (purpose !== 'give_take' && purpose !== 'form') return json({ ok: false, error: 'bad_purpose' }, 400);
  if (purpose === 'give_take' && !giveTakeOpen(env)) return json({ ok: false, error: 'give_take_closed', message: 'Give & Take is opening soon. Nothing was sent or kept.' }, 410);
  if (!sameOrigin(request, host)) return json({ ok: false, error: 'forbidden' }, 403);
  const email = String(body?.email ?? '').trim();
  if (!looksLikeEmail(email)) return json({ ok: false, error: 'invalid_email' }, 400);
  // Unlike /api/lead (which delivers a tokenless lead on its capped unchecked lane), a code is only
  // ever sent on a PASS: an unchecked code email is exactly the abuse this gate exists to stop.
  if (turnstileState(env, host) !== 'ok') {
    console.error('email code refused NAMED_STOP=TURNSTILE_KEYS_MISSING', JSON.stringify({ host }));
    return json({ ok: false, error: 'bot_check_not_configured' }, 503);
  }
  const bot = await verifyTurnstile(String(body?.['cf-turnstile-response'] ?? '').slice(0, 4096).trim(), env, request);
  if (bot === 'unavailable') return json({ ok: false, error: 'bot_check_unavailable' }, 503);
  if (bot !== 'ok') return json({ ok: false, error: 'bot_check_failed' }, 400);
  if (!codeStoreReady(env)) {
    console.error('email code NAMED_STOP=EMAIL_CODE_STORE_NOT_SET_UP: run npm run give-take:setup for this environment');
    return json({ ok: false, error: 'code_unavailable' }, 503);
  }
  let issued;
  try { issued = await issueCode(env, email, request.headers.get('cf-connecting-ip') || ''); } catch (err) {
    console.error('email code: store failed', String(err).slice(0, 200));
    return json({ ok: false, error: 'code_unavailable' }, 503);
  }
  if (issued.result === 'too_many') return json({ ok: false, error: 'code_rate_limited' }, 429);
  const mail = codeMail(issued.code);
  const sent = await sendViaResend(env, { to: email, replyTo: 'os@joinwestpeek.com', subject: mail.subject, text: mail.text });
  if (sent.status !== 'ok') {
    console.error('email code: not emailed', JSON.stringify({ status: sent.status, detail: String(sent.detail || '').slice(0, 200) }));
    await dropCode(env, issued.id);
    return json({ ok: false, error: 'code_not_emailed' }, 503);
  }
  // A preview writes real people to the live lists, so it hands a code back only for a TEST address:
  // otherwise a script could confirm, and sign up, an address that is someone else's.
  const testCode = mayReturnTestCode(env, host) && isTestInquiry({ email }, request.url, env);
  return json({ ok: true, sent: true, minutes: CODE_TTL_MINUTES, ...(testCode ? { test_code: issued.code } : {}) }, 200);
}

export function onRequestGet() {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
