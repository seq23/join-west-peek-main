#!/usr/bin/env node
/**
 * Bring back website leads that were emailed but never saved to the Network OS contacts tab.
 *
 * From 10 Nov to 9 Dec 2026 the site-form door wrote its replay guard, then read every cell of
 * `contacts`; the caller gave up at 5 s and 79 of 141 submissions left no contact (fixed in
 * seq23/west-peek-network-os#22). Every lead was still emailed, and every lead email reaches the
 * forms mailbox (WP_FORMS_PROBE_CF_TO, channel 1). This reads those emails (read-only), rebuilds
 * each submission's fields from the email's own field list (lead.js leadMailLines), and finds the
 * real, sheet-bound submissions whose email address is not in `contacts`.
 *
 *   node scripts/backfill_lead_contacts.mjs [--since 2026-11-10] [--until <ISO>]           dry run
 *   node scripts/backfill_lead_contacts.mjs ... --apply                                       replay
 *
 * --replay-preview (needs --since and --until): until 29 Dec 2026 a preview copy of the community
 * site marked every person TEST and saved nothing. With this flag a `TEST:` mail whose "Submitted
 * from" is a branch preview, and whose own fields carry no test marker, is replayed, even when the
 * person is already a contact from another form (that sign-up itself was never recorded on it). It
 * is meant for mail from before the fix; a later preview mail was already saved, and replaying it
 * only adds the same tags and notes to the same contact.
 *
 * Run under the west-peek-os vault (GSC_SERVICE_ACCOUNT_JSON: Gmail read-only by delegation;
 * GOOGLE_APPROVALPREP_SERVICE_ACCOUNT_JSON: Sheets read-only; WP_NETWORK_OS_GOOGLE_SHEET_ID;
 * WP_FORMS_PROBE_CF_TO; WP_NETWORK_OS_INTAKE_SECRET for --apply). --apply sends each missing
 * submission, oldest first, through the shipping door (POST /api/intake/site-form) with
 * submission id `sub_backfill_<gmail id>`, so a rerun is answered as a duplicate and the door's
 * own email match updates instead of duplicating. The door sends no email. Then contacts is read
 * again and every replayed address must be there.
 *
 * Prints COUNTS ONLY: never a name, an address or a field value (lead data is personal).
 * Exit 0 done · 1 a replay failed, a replayed contact is not there, or contacts has no email column
 * (CONTACTS_SCHEMA) · 2 nothing read (fewer mails than --min-mails, too few contacts, a bad window) · 3 a credential is missing or refused · 75 Google or the door unreachable.
 */
import { createSign } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { networkSheetPayload, writesToSheet, isTestInquiry, previewRoute, looksLikeEmail, DECK_NOT_ATTACHED_LINE, DECK_ATTACHED_SUFFIX, DEAL_FLOW_UNCHECKED_LINE, DEAL_FLOW_SPAM_LINE } from '../functions/api/lead.js';

export const DOOR = 'https://network.joinwestpeek.com/api/intake/site-form';
const SUBJECTS = ['New enquiry from', 'New Community Viability Assessment'];

/**
 * Field names a form sent during the backfill window that its page no longer has, each with the
 * last submission time it is still read as a field (git history of sites/ since 1 Nov 2026).
 * `interest` left the community join form in ca600d7 (2026-12-07 21:58Z); a day's grace covers
 * pages left open. (`website` also left the forms, but it was the spam trap until then, and trap
 * fields are never in the email, so it is no field of any mail.)
 */
const RETIRED_FIELDS = { community_join: { interest: '2026-12-08T21:58:29Z' } };

/**
 * Each form's own field names, by its lead_type (or lead_source) value: the name="" attributes
 * inside that <form> in the site pages, plus `name` when the server builds it from first/last.
 * parseLeadMail adds the retired names above for mails sent before each one's date. Only the mail's own form's names start a field when an email is read
 * back; any other `word: x` line is part of the answer above it (a founder's "traction: 10k MRR" or
 * "ask: intros" stays inside their description, even though `ask` is a field of another form).
 */
export function formFieldsByType(root = new URL('..', import.meta.url)) {
  const forms = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
      if (entry.isDirectory()) { walk(path); continue; }
      if (!entry.name.endsWith('.html')) continue;
      for (const [form] of readFileSync(path, 'utf8').matchAll(/<form\b[\s\S]*?<\/form>/g)) {
        const type = (form.match(/name="lead_(?:type|source)"[^>]*\bvalue="([^"]+)"/) || [])[1];
        if (!type) continue;
        const names = forms.get(type) || new Set();
        for (const m of form.matchAll(/name="([a-z][a-z0-9_]*)"/g)) names.add(m[1]);
        forms.set(type, names);
      }
    }
  };
  walk(new URL('sites/', root));
  for (const [type, names] of forms) {
    if (names.has('first_name')) names.add('name');
  }
  return forms;
}
/** Keys the door payload sets itself: a mail that would supply one is held back, never replayed. */
const RESERVED = ['host', 'form', 'submission_id'];
const FORMS = formFieldsByType();

const stop = (code, exit, why) => Object.assign(new Error(`NAMED STOP [${code}] ${why}`), { exit });

/**
 * One lead email's text back into its submission: { fields, site, requestUrl, submittedAt }, or null
 * when the text is not a raw field list (productions and Network OS form mails are not).
 * The form is the one `lead_type:` (or `lead_source:`) line; a line `key: value` whose key is one of
 * THAT form's field names starts a field; any other line continues the previous value (a multi-line
 * description). The mail's own trailing `submitted_at` is the time, not a field. A mail whose form
 * cannot be told (no form line, two, or a form no page has) is { ambiguous }, never guessed.
 */
export function parseLeadMail(text, forms = FORMS) {
  const body = String(text || '').replace(/\r\n?/g, '\n');
  const cut = body.lastIndexOf('\n\nSubmitted from: ');
  if (cut < 0) return null;
  const requestUrl = body.slice(cut + '\n\nSubmitted from: '.length).split('\n')[0].trim();
  let site;
  try { site = new URL(requestUrl).hostname.toLowerCase(); } catch { return null; }
  const lines = body.slice(0, cut).split('\n');
  const formLines = lines.filter((line) => /^lead_(?:type|source): ?/.test(line));
  if (!formLines.length) return /^[a-z][a-z0-9_]*: ?/.test(lines[0] || '') ? { ambiguous: 'unknown_form' } : null;
  // Two lead_type lines (an answer quoting one) are held back below as a repeated field; a
  // lead_type line beside a lead_source line is read with the first one's names.
  const type = formLines[0].replace(/^lead_(?:type|source): ?/, '').trim();
  const current = forms.get(type);
  if (!current) return { ambiguous: 'unknown_form' };
  const sentAt = Date.parse((lines.filter((line) => /^submitted_at: /.test(line)).pop() || '').slice('submitted_at: '.length));
  const fieldNames = new Set(current);
  for (const [name, until] of Object.entries(RETIRED_FIELDS[type] || {})) if (sentAt < Date.parse(until)) fieldNames.add(name);
  const fields = {};
  let last = null;
  for (const line of lines) {
    // Lines this site adds itself, not anything the person typed.
    if (line === DECK_NOT_ATTACHED_LINE || line === DEAL_FLOW_UNCHECKED_LINE || line === DEAL_FLOW_SPAM_LINE) { last = null; continue; }
    const m = line.match(/^([a-z][a-z0-9_]*): ?(.*)$/);
    if (m && RESERVED.includes(m[1])) return { ambiguous: `reserved:${m[1]}` };
    if (m && (fieldNames.has(m[1]) || m[1] === 'submitted_at')) {
      // A known name seen twice means an answer quoted another field's line: which line is the real
      // field cannot be told, so the mail is held back rather than guessed.
      if (m[1] in fields) return { ambiguous: `repeated:${m[1]}` };
      fields[m[1]] = m[2]; last = m[1]; continue;
    }
    if (last === null) return null;
    fields[last] += `\n${line}`;
  }
  const submittedAt = fields.submitted_at;
  delete fields.submitted_at;
  if (fields.deck_file && fields.deck_file.endsWith(DECK_ATTACHED_SUFFIX)) fields.deck_file = fields.deck_file.slice(0, -DECK_ATTACHED_SUFFIX.length);
  if (!Object.keys(fields).length || !submittedAt || Number.isNaN(Date.parse(submittedAt))) return null;
  return { fields, site, requestUrl, submittedAt };
}

/** Mails whose submission went through the door: sheet-bound field lists but probes, TEST ones included. */
export function doorMailCount(counts) {
  return counts.mails - counts.probe_subject - counts.not_a_field_list - counts.not_sheet_bound;
}

/**
 * Which mails to replay. `mails`: [{ id, subject, text }]; `contactEmails`: a Set of lowercased
 * addresses in `contacts`. Every mail is counted in exactly one bucket.
 */
export function planBackfill(mails, contactEmails, forms = FORMS, { replayPreview = false } = {}) {
  const env = { LEAD_TEST_TO: process.env.WP_LEAD_TEST_TO };
  const counts = { mails: mails.length, probe_subject: 0, test_subject: 0, not_a_field_list: 0, held_back_ambiguous: 0, held_back_why: {}, not_sheet_bound: 0, test_submission: 0, no_valid_email: 0, already_saved: 0, to_replay: 0 };
  const replay = [];
  for (const mail of mails) {
    // A probe never reaches the door; a TEST submission does (and is cleared afterwards). Neither is replayed.
    if (/^\s*\[probe\]/i.test(mail.subject || '')) { counts.probe_subject += 1; continue; }
    const testSubject = /^\s*TEST:/i.test(mail.subject || '');
    if (testSubject && !replayPreview) { counts.test_subject += 1; continue; }
    const parsed = parseLeadMail(mail.text, forms);
    if (!parsed) { counts.not_a_field_list += 1; continue; }
    if (parsed.ambiguous) { counts.held_back_ambiguous += 1; counts.held_back_why[parsed.ambiguous] = (counts.held_back_why[parsed.ambiguous] || 0) + 1; continue; }
    // The only TEST: mail replayed: a real person on a branch preview (no test marker of their own).
    // Only the community preview host: the site RUNBOOK's replay covers.
    const neverSaved = testSubject && previewRoute(env, parsed.fields, parsed.requestUrl).preview === 'real'
      && new URL(parsed.requestUrl).hostname.toLowerCase().endsWith('.west-peek-community.pages.dev');
    if (testSubject && !neverSaved) { counts.test_subject += 1; continue; }
    const form = parsed.fields.lead_type || parsed.fields.lead_source || 'unknown';
    if (!writesToSheet(parsed.site, form)) { counts.not_sheet_bound += 1; continue; }
    if (isTestInquiry(parsed.fields, parsed.requestUrl, env)) { counts.test_submission += 1; continue; }
    const email = String(parsed.fields.email || '').trim().toLowerCase();
    if (!looksLikeEmail(email)) { counts.no_valid_email += 1; continue; }
    // Already a contact from another form is not "this sign-up saved": a preview sign-up that never reached the door
    // is sent anyway. The door adds its tags and answers to the one contact, and ignores a repeat of the same mail.
    if (contactEmails.has(email) && !neverSaved) { counts.already_saved += 1; continue; }
    counts.to_replay += 1;
    replay.push({ id: mail.id, email, at: parsed.submittedAt, payload: networkSheetPayload(parsed.fields, parsed.site, `sub_backfill_${mail.id}`) });
  }
  replay.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  counts.people_to_replay = new Set(replay.map((r) => r.email)).size;
  return { counts, replay };
}

/** POST each planned submission through the door, oldest first. Counts by result; never throws on one. */
export async function replay(plan, { secret, door = DOOR, fetchImpl = fetch } = {}) {
  const result = { sent: 0, saved: 0, refused: 0, unreachable: 0, errors: {} };
  for (const item of plan) {
    result.sent += 1;
    let code;
    try {
      const res = await fetchImpl(door, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-wp-network-os-intake-secret': secret, 'x-wp-network-os-submission-id': item.payload.submission_id },
        body: JSON.stringify(item.payload),
        signal: AbortSignal.timeout(30_000)
      });
      const body = await res.json().catch(() => null);
      if (res.ok && body && body.ok === true) { result.saved += 1; continue; }
      code = `${res.status}:${String((body && body.error) || 'no_ok').slice(0, 40)}`;
      if (res.status >= 500) result.unreachable += 1; else result.refused += 1;
    } catch (err) {
      code = `network:${String(err && err.name || 'error')}`;
      result.unreachable += 1;
    }
    result.errors[code] = (result.errors[code] || 0) + 1;
  }
  return result;
}

/** The addresses in `plan` that are still not in contacts after the replay. */
export function stillMissing(plan, contactEmails) {
  return new Set(plan.map((r) => r.email).filter((e) => !contactEmails.has(e))).size;
}

// ---- Google (read-only) ----
const b64url = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export async function googleToken(credsJson, scope, sub) {
  let creds;
  try { creds = JSON.parse(credsJson || ''); } catch { throw stop('CREDENTIAL_MISSING', 3, 'a Google service account JSON is missing; run under the west-peek-os vault'); }
  const now = Math.floor(Date.now() / 1000);
  const claim = { iss: creds.client_email, scope, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600, ...(sub ? { sub } : {}) };
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify(claim))}`;
  const signer = createSign('RSA-SHA256'); signer.update(unsigned);
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64url(signer.sign(creds.private_key))}` }) });
  const body = await res.json().catch(() => ({}));
  if (!body.access_token) throw stop(res.status >= 500 ? 'GOOGLE_UNREACHABLE' : 'CREDENTIAL_REFUSED', res.status >= 500 ? 75 : 3, `Google refused a token for ${scope.split('/').pop()} (${res.status})`);
  return body.access_token;
}
export async function getJson(url, token, what) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw stop(res.status >= 500 ? 'GOOGLE_UNREACHABLE' : 'GOOGLE_READ_REFUSED', res.status >= 500 ? 75 : 3, `${what} read answered ${res.status}`);
  return res.json();
}
export function plainText(part) {
  if (!part) return '';
  if (part.mimeType === 'text/plain' && part.body && part.body.data) return Buffer.from(part.body.data, 'base64url').toString('utf8');
  for (const p of part.parts || []) { const t = plainText(p); if (t) return t; }
  return '';
}
async function readMails(since, until) {
  // The forms mailbox by default; BACKFILL_MAILBOX names another westpeek.ventures mailbox the same
  // read-only grant covers (the lead recipient's, which received every lead the forms mailbox missed).
  const mailbox = String(process.env.BACKFILL_MAILBOX || process.env.WP_FORMS_PROBE_CF_TO || '').split(',')[0].trim();
  if (!mailbox) throw stop('CREDENTIAL_MISSING', 3, 'WP_FORMS_PROBE_CF_TO is not set; run under the west-peek-os vault');
  if (!/@westpeek\.ventures$/i.test(mailbox)) throw stop('NOT_DOMAIN_MAILBOX', 2, 'the mailbox to read is not a westpeek.ventures mailbox; the read-only grant covers only that domain');
  const token = await googleToken(process.env.GSC_SERVICE_ACCOUNT_JSON, 'https://www.googleapis.com/auth/gmail.readonly', mailbox);
  const q = `after:${Math.floor(since / 1000)} before:${Math.ceil(until / 1000)} (${SUBJECTS.map((s) => `subject:"${s}"`).join(' OR ')})`;
  const ids = [];
  let pageToken = '';
  do {
    const page = await getJson(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=500&includeSpamTrash=true&q=${encodeURIComponent(q)}${pageToken ? `&pageToken=${pageToken}` : ''}`, token, 'Gmail list');
    ids.push(...(page.messages || []).map((m) => m.id));
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  const mails = [];
  for (const id of ids) {
    const m = await getJson(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, token, 'Gmail message');
    const subject = ((m.payload && m.payload.headers) || []).find((h) => h.name.toLowerCase() === 'subject')?.value || '';
    if (!SUBJECTS.some((s) => subject.includes(s))) continue;
    mails.push({ id, subject, text: plainText(m.payload) });
  }
  return mails;
}
export async function readContactEmails() {
  const sheet = process.env.WP_NETWORK_OS_GOOGLE_SHEET_ID;
  if (!sheet) throw stop('CREDENTIAL_MISSING', 3, 'WP_NETWORK_OS_GOOGLE_SHEET_ID is not set; run under the west-peek-os vault');
  const token = await googleToken(process.env.GOOGLE_APPROVALPREP_SERVICE_ACCOUNT_JSON, 'https://www.googleapis.com/auth/spreadsheets.readonly');
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${sheet}/values/`;
  const header = (await getJson(`${base}${encodeURIComponent('contacts!1:1')}`, token, 'contacts header')).values?.[0] || [];
  const index = header.indexOf('email');
  if (index < 0) throw stop('CONTACTS_SCHEMA', 1, 'contacts has no email column');
  let n = index + 1; let letter = '';
  while (n > 0) { n -= 1; letter = String.fromCharCode(65 + (n % 26)) + letter; n = Math.floor(n / 26); }
  const column = (await getJson(`${base}${encodeURIComponent(`contacts!${letter}2:${letter}`)}?majorDimension=COLUMNS`, token, 'contacts emails')).values?.[0] || [];
  const emails = new Set(column.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean));
  if (emails.size < 100) throw stop('CONTACTS_TOO_FEW', 2, `contacts gave ${emails.size} addresses (expected thousands); nothing compared`);
  return emails;
}

/** Site-form replay-guard rows (real, not proof) created in the window: one per submission the door saw. */
async function readGuardCount(since, until) {
  const token = await googleToken(process.env.GOOGLE_APPROVALPREP_SERVICE_ACCOUNT_JSON, 'https://www.googleapis.com/auth/spreadsheets.readonly');
  const range = encodeURIComponent('provider_replay_guard!A:ZZ');
  const [header = [], ...rows] = (await getJson(`https://sheets.googleapis.com/v4/spreadsheets/${process.env.WP_NETWORK_OS_GOOGLE_SHEET_ID}/values/${range}`, token, 'replay guard')).values || [];
  const col = (name) => header.indexOf(name);
  if ([col('provider'), col('created_at'), col('proof_fixture')].some((i) => i < 0)) return 'not read: replay guard columns missing';
  return rows.filter((r) => r[col('provider')] === 'site_form' && r[col('proof_fixture')] !== 'true' && Date.parse(r[col('created_at')]) >= since && Date.parse(r[col('created_at')]) < until).length;
}

async function main(argv) {
  const arg = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : fallback; };
  const since = Date.parse(arg('since', '2026-11-10T06:00:00Z'));
  const until = Date.parse(arg('until', new Date().toISOString()));
  const minMails = Number(arg('min-mails', '10'));
  const apply = argv.includes('--apply');
  if (Number.isNaN(since) || Number.isNaN(until) || until <= since) throw stop('BAD_WINDOW', 2, '--since and --until must be dates, since before until');
  const replayPreview = argv.includes('--replay-preview');
  if (replayPreview && !(arg('since') && arg('until'))) throw stop('BAD_WINDOW', 2, '--replay-preview needs both --since and --until');
  const mails = await readMails(since, until);
  if (mails.length < minMails) throw stop('TOO_FEW_MAILS', 2, `read ${mails.length} lead emails (< ${minMails}) from ${new Date(since).toISOString()} to ${new Date(until).toISOString()}; nothing compared. Check the mailbox and the window.`);
  const before = await readContactEmails();
  const { counts, replay: plan } = planBackfill(mails, before, FORMS, { replayPreview });
  // Coverage: the door saw one guard row per submission; mails fewer than that are submissions this
  // mailbox never received (only the lead recipient's inbox has them), so they cannot be rebuilt here.
  const guardRows = await readGuardCount(since, until).catch((err) => `not read: ${String(err.message || err).slice(0, 80)}`);
  const realMails = counts.mails - counts.probe_subject - counts.test_subject - counts.test_submission;
  const doorMails = doorMailCount(counts);
  console.log(`BACKFILL PLAN ${JSON.stringify({ ...counts, contacts_before: before.size, door_submissions_in_window: guardRows, real_lead_mails: realMails, door_mails: doorMails })}`);
  if (typeof guardRows === 'number' && guardRows > doorMails) console.log(`NOTE about ${guardRows - doorMails} submission(s) the door saw have no email in this mailbox (TEST ones included); they are not rebuilt from it. Another mailbox: BACKFILL_MAILBOX`);
  if (!apply) { console.log(`OUTPUT dry run: ${counts.to_replay} submission(s) from ${counts.people_to_replay} person(s) to replay; add --apply to send them`); return 0; }
  if (!plan.length) { console.log('OUTPUT 0 to replay: every real lead email in the window has its contact'); return 0; }
  const secret = process.env.WP_NETWORK_OS_INTAKE_SECRET;
  if (!secret) throw stop('CREDENTIAL_MISSING', 3, 'WP_NETWORK_OS_INTAKE_SECRET is not set; run under the west-peek-os vault');
  const sent = await replay(plan, { secret, door: arg('door', DOOR) });
  const after = await readContactEmails();
  const missing = stillMissing(plan, after);
  console.log(`BACKFILL RESULT ${JSON.stringify({ ...sent, people: counts.people_to_replay, still_missing: missing, contacts_after: after.size })}`);
  if (sent.unreachable && !sent.saved) throw stop('DOOR_UNREACHABLE', 75, `the door answered none of ${sent.sent}; rerun later (a rerun is safe)`);
  if (missing || sent.refused || sent.unreachable) throw stop('BACKFILL_INCOMPLETE', 1, `${missing} person(s) still missing after the replay; ${sent.refused} refused, ${sent.unreachable} unreachable. A rerun is safe.`);
  console.log(`OUTPUT ${sent.saved} submission(s) replayed; all ${counts.people_to_replay} person(s) now in contacts`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err) => { console.error(err.message || String(err)); process.exit(err.exit ?? 1); });
}

