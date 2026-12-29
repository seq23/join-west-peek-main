/**
 * Lead delivery: two channels, a loud alarm, and the signed probe (daily for westpeek.ventures).
 *
 * WHY (6 Nov 2026). From 2 Nov 2026 (about 04:20 UTC) every form on these sites failed. The
 * Resend key in the Pages secret RESEND_API_KEY had been deleted from the Resend account, so
 * functions/api/lead.js got a non-OK answer, returned 502 delivery_failed, and wrote the reason
 * only to console.error. Nobody knew for four days. Sequoia: "fix it at the root and make sure
 * any more outages are loud with an email to info@ and sequoia@ and scooter@".
 *
 * So a lead now has two independent ways out, and every failure becomes an email:
 *   1. Cloudflare email (PRIMARY, her call 6 Nov 2026): the west-peek-forms-mailer Worker's
 *      send_email binding, reached from Pages by the service binding FORMS_MAILER
 *      (workers/forms-mailer/). Pages Functions cannot hold a send_email binding themselves.
 *   2. Resend (BACKUP): the Pages secret RESEND_API_KEY, the key used only by these forms.
 * Only when BOTH fail does the visitor see the error with the os@ fallback.
 *
 * Alarms (any channel failure, delivery_not_configured, bot_check_not_configured,
 * bot_check_unavailable, count_unreadable) go to the addresses in FORMS_ALARM_TO, an env var on the Worker and on
 * each Pages project, never in this public repo. The Worker keeps one record per incident code
 * in KV: first seen, how many submissions, how many still delivered. At most one alarm per code
 * per hour, and a "fixed" email once a later submission proves that code healthy again. Each alarm
 * goes out through a channel that did not fail.
 *
 * This file is plain functions with no Cloudflare globals, so scripts/test_lead_delivery.mjs can
 * run all of it under Node.
 */

import { escapeHtml } from './site-forms.mjs';

/** A mail's text part as well-formed HTML (support.google.com/a/answer/81126): the same words. */
export function noticeHtml(subject, text) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(subject)}</title></head><body style="margin:0;padding:16px;font-family:Arial,sans-serif;font-size:15px;line-height:1.5"><h1 style="font-size:18px;margin:0 0 16px">${escapeHtml(subject)}</h1><p style="margin:0;white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(text)}</p></body></html>`;
}

export const ALARM_INTERVAL_MS = 60 * 60 * 1000;
export const PROBE_HEADER = 'x-wp-forms-probe';
export const PROBE_MAX_AGE_SECONDS = 600;
/** The West Peek OS inbox (routed): where a probe lands instead of the founders' inbox. */
export const PROBE_TO = 'os@joinwestpeek.com';

/** Every code that raises an alarm, with the plain words the alarm leads with. */
export const INCIDENTS = {
  cloudflare_failed: 'Cloudflare email (the main way form submissions reach you) is failing.',
  resend_failed: 'Resend (the backup way form submissions reach you) is failing.',
  delivery_failed: 'BOTH ways of delivering form submissions failed. Visitors saw an error and their submission did not reach you.',
  delivery_not_configured: 'Neither way of delivering form submissions is set up on this site. Visitors saw an error.',
  bot_check_not_configured: 'The bot check (Turnstile) has no keys on this site, so its form submissions are being REFUSED. Visitors saw an error and were shown the email fallback. Set TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY on its Pages project.',
  bot_check_unavailable: 'The bot check (Turnstile) could not be reached. Submissions were still delivered, but unchecked: without attachments and within the daily caps.',
  handler_crashed: 'The form handler crashed on a submission. The visitor was shown the error with the email address to write to instead; nothing was delivered or saved. The detail line has the error.',
  sheet_failed: 'A form submission reached the inbox by email but was NOT saved to the contacts tab of the master network sheet (the Network OS intake door failed or timed out). Add that person by hand from the email.',
  sheet_not_configured: 'This site has no Network OS intake address or secret, so form submissions reach the inbox by email but are NOT saved to the master network sheet.',
  count_unreadable: 'The daily submission count (forms-mailer KV) could not be read. Unchecked submissions are being REFUSED with a "try again" message; checked ones are still delivered.',
  alarm_worker_outdated: 'The alarm Worker (west-peek-forms-mailer) runs older code than the site and did not recognise this alarm, so the site sent it directly. Redeploy it: npm run mailer:deploy.',
  mailer_unreachable: 'The Cloudflare email Worker could not be reached from the site, so alarms are going out through Resend directly.',
  founder_note_failed: 'The short "we received your note" email to a founder could not be sent. Their submission is not affected: it was delivered.',
  founder_deal_unsent: 'A founder\'s application reached this site but could NOT be handed to the mailer for West Peek OS, so it is not in Deal flow. Check Deal flow for each founder email since the time below, and add any that is missing by hand.',
  founder_deal_waiting: 'A founder\'s application is being held by the mailer because West Peek OS would not take it. It is tried again every hour and kept for 30 days; nothing to do unless this keeps arriving.',
  founder_deal_refused: 'West Peek OS refused a founder\'s application, so it is not in Deal flow. Add that founder by hand from the form email received at the time below.',
  editor_code_failed: 'A sign-in code for the site words editor could not be emailed (both Cloudflare email and Resend failed). The person signing in was told a code is on its way, but none arrived, so they cannot get in to edit the site.',
  editor_code_not_configured: 'The site words editor has no way to email sign-in codes on this site (neither Cloudflare email nor Resend is set up), so nobody can sign in to edit the site.',
  cloudflare_unverified: 'Cloudflare email (the main way form submissions reach you) is waiting for its address to be verified. Submissions still reach you through Resend. Open the Cloudflare verification email sent to the address under Detail and click the link; nothing else needs changing.'
};

/** Codes that alarm less often than hourly: waiting on one person's click is not an hourly emergency. */
// A held founder application is retried by itself (once a day is enough); every refusal is its own founder.
export const ALARM_INTERVAL_FOR = { cloudflare_unverified: 24 * 60 * 60 * 1000, founder_deal_waiting: 24 * 60 * 60 * 1000, founder_deal_refused: 0 };

const PROJECT_ALIASES = ['west-peek-community.pages.dev', 'join-west-peek-main.pages.dev', 'west-peek-ventures.pages.dev', 'west-peek-productions.pages.dev'];

/**
 * <branch or hash>.<project>.pages.dev: a preview deployment, never a project's bare alias (which is
 * the live site). A preview raises no alarm and no "fixed" email (29 Dec 2026): it is logged.
 */
export function isBranchPreview(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return host.endsWith('.pages.dev') && !PROJECT_ALIASES.includes(host) && host.split('.').length >= 4;
}

/** Suppress preview alarms at both senders. Founder notes carry note_host to stay off the lead ledger. */
export function suppressPreviewAlarm(outcome) {
  const host = outcome.host || outcome.note_host;
  if (!isBranchPreview(host)) return false;
  const codes = incidentsFor(outcome);
  if (codes.length) console.log(`OUTPUT preview alarm not sent ${JSON.stringify({ host, form: outcome.form || 'unknown', codes })}`);
  return true;
}

/** What a lead submission's outcome says is broken. */
export function incidentsFor(outcome) {
  const codes = [];
  if (outcome.bot_check === 'not_configured') codes.push('bot_check_not_configured');
  if (outcome.bot_check === 'unavailable') codes.push('bot_check_unavailable');
  if (outcome.quota === 'unreadable') codes.push('count_unreadable');
  if (outcome.sheet === 'failed') codes.push('sheet_failed');
  if (outcome.sheet === 'not_configured') codes.push('sheet_not_configured');
  const ch = outcome.channels || {};
  if (ch.cloudflare === 'failed') codes.push('cloudflare_failed');
  if (ch.cloudflare === 'unverified') codes.push('cloudflare_unverified');
  if (ch.resend === 'failed') codes.push('resend_failed');
  if (outcome.error === 'delivery_failed') codes.push('delivery_failed');
  if (outcome.error === 'delivery_not_configured') codes.push('delivery_not_configured');
  if (outcome.error === 'handler_crashed') codes.push('handler_crashed');
  if (outcome.founder_note === 'failed') codes.push('founder_note_failed');
  if (outcome.founder_deal === 'failed') codes.push('founder_deal_unsent');
  if (outcome.founder_deal === 'waiting') codes.push('founder_deal_waiting');
  if (outcome.founder_deal === 'refused') codes.push('founder_deal_refused');
  if (outcome.editor_code === 'failed') codes.push('editor_code_failed');
  if (outcome.editor_code === 'not_configured') codes.push('editor_code_not_configured');
  return codes;
}

/** What a lead submission's outcome PROVES is working again (closes an open incident). */
export function healthyFor(outcome) {
  const codes = [];
  if (outcome.bot_check === 'ok') codes.push('bot_check_not_configured', 'bot_check_unavailable');
  if (outcome.quota === 'ok') codes.push('count_unreadable');
  if (outcome.sheet === 'ok') codes.push('sheet_failed', 'sheet_not_configured');
  const ch = outcome.channels || {};
  if (ch.cloudflare === 'ok') codes.push('cloudflare_failed', 'cloudflare_unverified', 'mailer_unreachable');
  if (ch.resend === 'ok') codes.push('resend_failed');
  if (outcome.delivered) codes.push('delivery_failed', 'delivery_not_configured', 'handler_crashed');
  if (outcome.founder_note === 'ok') codes.push('founder_note_failed');
  if (outcome.founder_deal === 'ok' || outcome.founder_deal === 'with_mailer') codes.push('founder_deal_unsent');
  if (outcome.founder_deal === 'drained') codes.push('founder_deal_waiting');
  if (outcome.editor_code === 'ok') codes.push('editor_code_failed', 'editor_code_not_configured');
  return codes;
}

/** The channel an alarm about `code` must NOT rely on. */
export function alarmAvoids(code) {
  if (code === 'cloudflare_failed' || code === 'cloudflare_unverified' || code === 'mailer_unreachable') return 'cloudflare';
  if (code === 'resend_failed') return 'resend';
  return null;
}

export function parseAddressList(value) {
  return String(value ?? '')
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(s));
}

/**
 * Update the incident records for one outcome and return the emails that must go out now.
 * `store` is KV-shaped: get(key) -> string|null, put(key, value), delete(key).
 * The alarm's last-sent time is written BEFORE the email is attempted (by the caller), so two
 * submissions in the same second cannot both send one.
 */
export async function applyOutcome(store, outcome, now = Date.now()) {
  const alarms = [];
  const fixed = [];
  // A preview neither opens nor closes an incident: the records are the live sites'.
  if (suppressPreviewAlarm(outcome)) return { alarms, fixed };
  const failing = incidentsFor(outcome);
  for (const code of failing) {
    const key = `incident:${code}`;
    const raw = await store.get(key);
    const rec = raw ? JSON.parse(raw) : { code, first_seen: new Date(now).toISOString(), count: 0, delivered: 0, lost: 0, last_alarm_at: 0 };
    rec.count += 1;
    if (outcome.delivered) rec.delivered += 1; else rec.lost += 1;
    rec.last_seen = new Date(now).toISOString();
    rec.last_detail = String(outcome.detail || '').slice(0, 300);
    rec.last_host = outcome.host || '';
    const due = now - (rec.last_alarm_at || 0) >= (ALARM_INTERVAL_FOR[code] ?? ALARM_INTERVAL_MS);
    if (due) rec.last_alarm_at = now;
    await store.put(key, JSON.stringify(rec));
    if (due) alarms.push({ code, record: { ...rec }, outcome });
  }
  for (const code of healthyFor(outcome)) {
    if (failing.includes(code)) continue;
    const key = `incident:${code}`;
    const raw = await store.get(key);
    if (!raw) continue;
    await store.delete(key);
    fixed.push({ code, record: JSON.parse(raw), outcome });
  }
  return { alarms, fixed };
}

function line(label, value) {
  return `${label}: ${value}`;
}

export function alarmEmail({ code, record, outcome }, { test = false } = {}) {
  const tag = test ? 'TEST - ' : '';
  if (isEditorCode(code)) return editorAlarmEmail({ code, record, outcome }, tag, test);
  if (isFounderDealCode(code)) return founderDealAlarmEmail({ code, record, outcome }, tag);
  if (outcome.founder_note) return noteAlarmEmail({ code, record, outcome }, tag);
  const delivered = outcome.delivered
    ? `Yes. This submission still reached the inbox, through ${outcome.delivered_by === 'cloudflare' ? 'Cloudflare email' : 'Resend'}.`
    : 'NO. This submission was not delivered. The visitor saw "We could not send that just now" and the email fallback.';
  const text = [
    test ? 'THIS IS A TEST of the form alarm. Nothing is broken.\n' : '',
    INCIDENTS[code] || code,
    '',
    line('What broke', code),
    line('Since', record.first_seen),
    line('Submissions affected so far', record.count),
    line('Still delivered', record.delivered),
    line('Lost (visitor saw the error)', record.lost),
    line('Was this one delivered', delivered),
    line('Site', outcome.host || 'unknown'),
    line('Form', outcome.form || 'unknown'),
    line('Detail', record.last_detail || 'none'),
    '',
    'Lost submissions are not stored anywhere else. Community and ventures forms still add the person to the Network OS sheet (contacts tab), so look there for anyone who tried.',
    `You get at most one of these ${ALARM_INTERVAL_FOR[code] ? 'a day' : 'an hour'} for this problem, and a "fixed" email when a later submission works.`,
    'Runbook: RUNBOOK.md in seq23/join-west-peek-main, section "Lead delivery and alarms".'
  ].filter((s, i) => i !== 0 || s).join('\n');
  return { subject: `${tag}[West Peek forms] ${outcome.editor_code ? 'Editor sign-in broken' : outcome.delivered ? 'Problem' : 'LEADS LOST'}: ${code} on ${outcome.host || 'a site'}`, text };
}

/** The site words editor's sign-in code incidents: about a code email, never a visitor's form. */
const isEditorCode = (code) => /^editor_code_/.test(String(code));
function editorAlarmEmail({ code, record, outcome }, tag, test) {
  const text = [
    test ? 'THIS IS A TEST of the editor sign-in alarm. Nothing is broken.\n' : '',
    INCIDENTS[code] || code,
    '',
    line('What broke', code),
    line('Since', record.first_seen),
    line('Sign-in codes not emailed so far', record.count),
    line('Site', outcome.host || 'unknown'),
    line('Detail', record.last_detail || 'none'),
    '',
    'No visitor form is affected by this; only signing in to the site words editor (/edit-7k3q) is.',
    `You get at most one of these ${ALARM_INTERVAL_FOR[code] ? 'a day' : 'an hour'} for this problem, and a "fixed" email when a later code is emailed.`,
    'Runbook: RUNBOOK.md in seq23/join-west-peek-main, section "Lead delivery and alarms".'
  ].filter((s, i) => i !== 0 || s).join('\n');
  return { subject: `${tag}[West Peek forms] Editor sign-in broken: ${code} on ${outcome.host || 'a site'}`, text };
}

/** A founder not yet in West Peek OS Deal flow (_lib/founder-deal.mjs): about the deal, never a lost lead. */
const isFounderDealCode = (code) => /^founder_deal_/.test(String(code));
function founderDealAlarmEmail({ code, record, outcome }, tag) {
  const text = [
    INCIDENTS[code] || code,
    '',
    line('What broke', code),
    line('Since', record.first_seen),
    line('Times so far', record.count),
    line('Site', outcome.host || 'unknown'),
    line('Form', outcome.form || 'unknown'),
    line('Detail', record.last_detail || 'none'),
    '',
    'The founder saw the usual answer and got no email about this.',
    'Runbook: RUNBOOK.md in seq23/join-west-peek-main, section "Founders into Deal flow".'
  ].join('\n');
  return { subject: `${tag}[West Peek forms] Founder not in Deal flow: ${code} on ${outcome.host || 'a site'}`, text };
}

/** About the founder's "it arrived" note (_lib/founder-note.mjs), never about a lead: none is lost. */
function noteAlarmEmail({ code, record, outcome }, tag) {
  const text = [
    INCIDENTS[code] || code,
    '',
    line('What broke', code),
    line('Since', record.first_seen),
    line('Times so far', record.count),
    line('Site', outcome.note_host || 'unknown'),
    line('Form', outcome.form || 'unknown'),
    line('Detail', record.last_detail || outcome.detail || 'none'),
    '',
    'The submission itself reached you and the visitor saw the thank-you answer. A missed note is not sent again.',
    'Runbook: RUNBOOK.md in seq23/join-west-peek-main, section "Lead delivery and alarms".'
  ].join('\n');
  return { subject: `${tag}[West Peek forms] Founder note not sent: ${code} on ${outcome.note_host || 'a site'}`, text };
}

export function fixedEmail({ code, record, outcome }) {
  if (isFounderDealCode(code)) {
    return {
      subject: `[West Peek forms] Fixed: ${code}`,
      text: `${code === 'founder_deal_waiting' ? 'Nothing is being held: every waiting founder application has been answered by West Peek OS.' : 'Founder applications are reaching the mailer again.'}\nBroken since ${record.first_seen}; times affected: ${record.count}.\n`
    };
  }
  if (outcome.founder_note === 'ok') {
    return {
      subject: `[West Peek forms] Fixed: ${code}`,
      text: [`Fixed: ${code}. A founder's "we received your note" email just went out again.`, '', line('Broken since', record.first_seen), line('Last failure', record.last_seen), line('Times it failed', record.count)].join('\n')
    };
  }
  if (isEditorCode(code)) {
    return {
      subject: `[West Peek forms] Fixed: ${code}`,
      text: [`Fixed: ${code}. A sign-in code for the site words editor on ${outcome.host || 'a site'} was just emailed again.`, '', line('Broken since', record.first_seen), line('Last failure', record.last_seen), line('Sign-in codes not emailed', record.count)].join('\n')
    };
  }
  const text = [
    `Fixed: ${code}. A form submission on ${outcome.host || 'a site'} just worked again.`,
    '',
    line('Broken since', record.first_seen),
    line('Last failure', record.last_seen),
    line('Submissions affected', record.count),
    line('Still delivered', record.delivered),
    line('Lost (visitor saw the error)', record.lost),
    '',
    record.lost ? 'Look in the Network OS sheet (contacts tab) for people who tried while it was broken and follow up.' : 'No submission was lost.'
  ].join('\n');
  return { subject: `[West Peek forms] Fixed: ${code}`, text };
}

// ---------------------------------------------------------------------------------------------
// The signed probe. Header: x-wp-forms-probe: t=<unix seconds>,sig=<hex HMAC-SHA256(secret, "t.host")>.
// A valid one skips the rate limit and the bot checks and mails PROBE_TO instead of the founders.

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function signProbe(secret, host, t = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${String(host).toLowerCase()}`)));
  return `t=${t},sig=${sig}`;
}

/** 'none' (no header), 'ok', or 'refused' (header present but wrong, stale, or no secret set). */
export async function verifyProbe(headerValue, secret, host, now = Date.now()) {
  if (!headerValue) return 'none';
  if (!secret) return 'refused';
  const m = /^t=(\d{9,12}),sig=([0-9a-f]{64})$/.exec(String(headerValue).trim());
  if (!m) return 'refused';
  const t = Number(m[1]);
  if (Math.abs(now / 1000 - t) > PROBE_MAX_AGE_SECONDS) return 'refused';
  const expected = (await signProbe(secret, host, t)).split('sig=')[1];
  let diff = 0;
  for (let i = 0; i < 64; i += 1) diff |= expected.charCodeAt(i) ^ m[2].charCodeAt(i);
  return diff === 0 ? 'ok' : 'refused';
}
