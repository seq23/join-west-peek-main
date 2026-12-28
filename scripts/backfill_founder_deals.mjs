#!/usr/bin/env node
/**
 * One supervised step: founders who applied before the live hand-off existed become deals in West
 * Peek OS Deal flow. Every lead was emailed with its deck attached, so this reads those emails
 * (read-only), rebuilds each founder submission the way backfill_lead_contacts.mjs does, and hands it
 * to the same mailer door the live forms use (POST /founder-deal). That path emails no founder.
 *
 *   node scripts/backfill_founder_deals.mjs [--since 2026-12-24] [--until <ISO>]              dry run
 *   node scripts/backfill_founder_deals.mjs ... --apply --mailer-url <mailer workers.dev URL>
 *
 * Run under the west-peek-os vault: GSC_SERVICE_ACCOUNT_JSON, WP_FORMS_PROBE_CF_TO, and for --apply
 * WP_FORMS_MAILER_SECRET. Deploy West Peek OS and the mailer first. The submission id is
 * `sub_backfill_<gmail id>`, and West Peek OS files one deal per company, so a rerun doubles nothing.
 *
 * A mail that says its file was not attached came in unchecked (the bot check could not run): it is
 * counted and left for a person. So is one whose named deck cannot be read back.
 *
 * Prints COUNTS ONLY: never a name, an address, a company or a field value.
 * Exit 0 done · 1 a founder was not filed, or a mail was held back · 2 nothing read, or a bad
 * argument · 3 a credential is missing or refused · 75 Google unreachable.
 */
import { pathToFileURL } from 'node:url';
import { parseLeadMail, googleToken, getJson, plainText } from './backfill_lead_contacts.mjs';
import { siteForHost, isTestInquiry, looksLikeEmail, DECK_NOT_ATTACHED_LINE, DEAL_FLOW_UNCHECKED_LINE, DEAL_FLOW_SPAM_LINE } from '../functions/api/lead.js';
import { founderHandoff, FOUNDER_FORMS } from '../functions/_lib/founder-deal.mjs';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const stop = (code, exit, why) => Object.assign(new Error(`NAMED STOP [${code}] ${why}`), { exit });

/** Until 26 Dec 2026 a founder on the ventures project's bare address was emailed as TEST (lead.js isTestInquiry). */
const markedByOldRule = (parsed) => Boolean(parsed?.requestUrl)
  && new URL(parsed.requestUrl).hostname === 'west-peek-ventures.pages.dev'
  && !/\+test/i.test(parsed.fields.email || '');

/** The PDF part of a Gmail message, or null. */
export function deckPart(part) {
  if (!part) return null;
  if (part.body?.attachmentId && /\.pdf$/i.test(part.filename || '')) return part;
  for (const child of part.parts || []) { const found = deckPart(child); if (found) return found; }
  return null;
}

/** `mails`: [{ id, subject, text, deckPart }]. Every mail is counted in exactly one bucket. */
export function planFounderDeals(mails) {
  const counts = { mails: mails.length, probe: 0, test: 0, not_a_founder_form: 0, held_back_unreadable: 0, held_back_unchecked: 0, held_back_spam: 0, held_back_deck_missing: 0, to_file: 0, with_deck: 0, distinct_founders: 0 };
  const plan = [];
  const founders = new Set();
  for (const mail of mails) {
    if (/^\s*\[probe\]/i.test(mail.subject || '')) { counts.probe += 1; continue; }
    const parsed = parseLeadMail(mail.text);
    if (/^\s*TEST:/i.test(mail.subject || '') && !markedByOldRule(parsed)) { counts.test += 1; continue; }
    if (!parsed) { counts.not_a_founder_form += 1; continue; }
    if (parsed.ambiguous) { counts.held_back_unreadable += 1; continue; }
    const { fields, site, requestUrl, submittedAt } = parsed;
    const form = fields.lead_type || fields.lead_source;
    if (siteForHost(site) !== 'ventures' || !FOUNDER_FORMS.includes(form)) { counts.not_a_founder_form += 1; continue; }
    if (isTestInquiry(fields, requestUrl, {})) { counts.test += 1; continue; }
    if (!looksLikeEmail(fields.email)) { counts.held_back_unreadable += 1; continue; }
    const text = String(mail.text);
    if (text.includes(DECK_NOT_ATTACHED_LINE) || text.includes(DEAL_FLOW_UNCHECKED_LINE)) { counts.held_back_unchecked += 1; continue; }
    if (text.includes(DEAL_FLOW_SPAM_LINE)) { counts.held_back_spam += 1; continue; }
    if (fields.deck_file && !mail.deckPart) { counts.held_back_deck_missing += 1; continue; }
    counts.to_file += 1;
    if (mail.deckPart) counts.with_deck += 1;
    founders.add(String(fields.email).trim().toLowerCase());
    plan.push({ id: mail.id, host: site, form, fields, deckPart: mail.deckPart || null, filename: fields.deck_file || mail.deckPart?.filename, submittedAt });
  }
  counts.distinct_founders = founders.size;
  // Oldest first: a founder's first application is the one that opens the deal.
  plan.sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt));
  return { counts, plan };
}

/** Hand each one to the mailer. `readDeck(row)` returns base64. Returns counts only. */
export async function applyPlan(plan, { mailerUrl, secret, readDeck, fetchImpl = fetch }) {
  const result = { filed: 0, queued: 0, refused: 0, failed: 0 };
  for (const row of plan) {
    try {
      const deck = row.deckPart ? { filename: row.filename, content: await readDeck(row) } : null;
      const handoff = founderHandoff({ submissionId: `sub_backfill_${row.id}`, host: row.host, form: row.form, fields: row.fields, deck, delivered: true, receivedAt: row.submittedAt });
      const res = await fetchImpl(new URL('/founder-deal', mailerUrl), { method: 'POST', headers: { 'content-type': 'application/json', 'x-forms-mailer-secret': secret }, body: JSON.stringify(handoff) });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.ok === true && Object.hasOwn(result, body.status)) result[body.status] += 1;
      else result.failed += 1;
    } catch {
      result.failed += 1;
    }
  }
  return result;
}

async function readFounderMails(since, until) {
  const mailbox = String(process.env.BACKFILL_MAILBOX || process.env.WP_FORMS_PROBE_CF_TO || '').split(',')[0].trim();
  if (!mailbox) throw stop('CREDENTIAL_MISSING', 3, 'WP_FORMS_PROBE_CF_TO is not set; run under the west-peek-os vault');
  if (!/@westpeek\.ventures$/i.test(mailbox)) throw stop('NOT_DOMAIN_MAILBOX', 2, 'the read-only grant covers only westpeek.ventures mailboxes');
  const token = await googleToken(process.env.GSC_SERVICE_ACCOUNT_JSON, 'https://www.googleapis.com/auth/gmail.readonly', mailbox);
  const q = `after:${Math.floor(since / 1000)} before:${Math.ceil(until / 1000)} subject:"New enquiry from"`;
  const ids = [];
  let pageToken = '';
  do {
    const url = `${GMAIL}?q=${encodeURIComponent(q)}&maxResults=500&includeSpamTrash=true${pageToken ? `&pageToken=${pageToken}` : ''}`;
    const page = await getJson(url, token, 'the mail list');
    ids.push(...(page.messages || []).map((m) => m.id));
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  const mails = [];
  for (const id of ids) {
    const m = await getJson(`${GMAIL}/${id}?format=full`, token, 'a mail');
    const subject = (m.payload?.headers || []).find((h) => h.name.toLowerCase() === 'subject')?.value || '';
    mails.push({ id, subject, text: plainText(m.payload), deckPart: deckPart(m.payload) });
  }
  const readDeck = async (row) => {
    const attachment = await getJson(`${GMAIL}/${row.id}/attachments/${row.deckPart.body.attachmentId}`, token, 'a deck');
    if (!attachment.data) throw stop('DECK_EMPTY', 1, 'a deck came back empty');
    return Buffer.from(attachment.data, 'base64url').toString('base64');
  };
  return { mails, readDeck };
}

async function main(argv) {
  const arg = (name) => { const at = argv.indexOf(name); return at < 0 ? null : argv[at + 1]; };
  const since = Date.parse(arg('--since') || '2026-12-24');
  const until = arg('--until') ? Date.parse(arg('--until')) : Date.now();
  if (Number.isNaN(since) || Number.isNaN(until) || since >= until) throw stop('BAD_WINDOW', 2, '--since must be a date before --until');
  const apply = argv.includes('--apply');
  const mailerUrl = arg('--mailer-url');
  const secret = process.env.WP_FORMS_MAILER_SECRET;
  if (apply && !/^https:\/\/west-peek-forms-mailer\.[a-z0-9-]+\.workers\.dev\/?$/.test(mailerUrl || '')) throw stop('BAD_MAILER_URL', 2, '--mailer-url must be the forms mailer workers.dev URL');
  if (apply && !secret) throw stop('CREDENTIAL_MISSING', 3, 'WP_FORMS_MAILER_SECRET is not set; run under the west-peek-os vault');

  const { mails, readDeck } = await readFounderMails(since, until);
  const { counts, plan } = planFounderDeals(mails);
  console.log(`OUTPUT founder-backfill ${apply ? 'apply' : 'dry-run'} since=${new Date(since).toISOString()} ${JSON.stringify(counts)}`);
  if (!mails.length) throw stop('NOTHING_READ', 2, 'no lead mail in that window');
  const held = counts.held_back_unreadable + counts.held_back_unchecked + counts.held_back_spam + counts.held_back_deck_missing;
  if (!apply) return held ? 1 : 0;
  const result = await applyPlan(plan, { mailerUrl, secret, readDeck });
  console.log(`OUTPUT founder-backfill applied ${JSON.stringify(result)}`);
  return held || result.filed !== plan.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    console.error(err.exit ? err.message : `NAMED STOP [FOUNDER_BACKFILL] ${String(err?.name || 'Error')}`);
    process.exit(err.exit || 75);
  });
}
