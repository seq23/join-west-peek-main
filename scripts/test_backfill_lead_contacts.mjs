/**
 * scripts/backfill_lead_contacts.mjs, proven without Google or the door (10 Dec 2026):
 *   - a lead email built by lead.js's own leadMailLines parses back to the exact door payload
 *     lead.js would have sent (multi-line answers, colons, deck name, traps left out);
 *   - every mail lands in exactly one bucket: probe/TEST subjects, TEST submissions and previews,
 *     non-sheet sites, people already in contacts (any case) are never replayed;
 *   - replays go oldest first with a fixed submission id per email, so a rerun is a duplicate;
 *   - the door's refusals, 5xx and network errors are counted as failures, never as saved;
 *   - run with no credentials it stops with exit 3, never a dry-run "0 to replay".
 * Run in CI by .github/workflows/entity-validation.yml.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { leadMailLines, networkSheetPayload, DEAL_FLOW_UNCHECKED_LINE, DEAL_FLOW_SPAM_LINE } from '../functions/api/lead.js';
import { doorMailCount, parseLeadMail, planBackfill, replay, stillMissing } from './backfill_lead_contacts.mjs';

let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks += 1; };
const ok = (c, m) => { assert.ok(c, m); checks += 1; };

const URL_V = 'https://westpeek.ventures/api/lead';
const mailText = (fields, { deck, url = URL_V, at = new Date('2026-11-20T15:00:00Z') } = {}) => `${leadMailLines(fields, deck, at)}\n\nSubmitted from: ${url}`;
const founder = (over = {}) => ({ lead_type: 'founder_apply', name: 'Ada Founder', email: 'ada@startup.example.co', company: 'Ada Co', description: 'We sell X.\nSecond line: with a colon.\n\nThird paragraph', deck: 'https://deck.example.co/a', _gotcha: '', 'cf-turnstile-response': 'tok', ...over });

// 1. Round trip: the parsed mail gives the door the same payload lead.js sends.
{
  const fields = founder({ deck_file: 'ada-deck.pdf' });
  const parsed = parseLeadMail(mailText(fields));
  ok(parsed, 'a lead mail parses');
  eq(parsed.site, 'westpeek.ventures', 'the site is the host the form posted to');
  eq(parsed.submittedAt, '2026-11-20T15:00:00.000Z', 'the mail time is kept, and not sent as a field');
  eq(networkSheetPayload(parsed.fields, parsed.site, 'sub_x'), networkSheetPayload(fields, 'westpeek.ventures', 'sub_x'), 'the rebuilt door payload equals the one lead.js builds (multi-line answer, colon, deck name, no traps)');
  ok(!('_gotcha' in parsed.fields) && !('cf-turnstile-response' in parsed.fields), 'traps are not in the mail, so not rebuilt');
}
{
  const parsed = parseLeadMail(mailText(founder({ deck_file: 'x.pdf' }), { deck: 'not_attached' }));
  ok(!Object.values(parsed.fields).some((v) => /NOT attached/.test(v)), 'the "not attached" notice is not read as an answer');
  const crlf = parseLeadMail(mailText(founder()).replace(/\n/g, '\r\n'));
  eq(crlf.fields.description, founder().description, 'CRLF mail text reads the same');
  eq(parseLeadMail('New inquiry: Someone\nEvent date: May 2\nGuests: 40'), null, 'a mail with no field list (productions layout) is not read as one');
  eq(parseLeadMail(''), null, 'an empty body is nothing');
}

// The lines the site adds about Deal flow are not answers either.
for (const line of [DEAL_FLOW_UNCHECKED_LINE, DEAL_FLOW_SPAM_LINE]) {
  const fields = founder();
  const parsed = parseLeadMail(`${leadMailLines(fields, undefined, new Date('2026-11-20T15:00:00Z'), line)}\n\nSubmitted from: ${URL_V}`);
  ok(parsed && !JSON.stringify(parsed.fields).includes('Deal flow'), 'a Deal flow notice is not read as an answer');
}

// 1b. A line inside an answer that looks like a field (reviewer finding, 10 Dec 2026).
{
  const fields = founder({ description: 'We sell X.\ntraction: 10k MRR\nnext_step: raise a seed' });
  const parsed = parseLeadMail(mailText(fields));
  eq(parsed.fields.description, fields.description, 'a lowercase "word: x" line that is no form field stays inside the answer');
  ok(!('traction' in parsed.fields) && !('next_step' in parsed.fields), 'and never becomes a field of its own');
  eq(networkSheetPayload(parsed.fields, parsed.site, 'sub_x'), networkSheetPayload(fields, 'westpeek.ventures', 'sub_x'), 'so the door payload is still exactly what lead.js sent');
  ok(parseLeadMail(mailText(founder({ description: 'Market\nform: B2B SaaS' }))).ambiguous, 'an answer line naming a key the door sets (form) holds the mail back');
  ok(parseLeadMail(mailText(founder({ description: 'Where\ncity: Memphis', city: 'Nashville' }))).ambiguous, 'an answer quoting another real field holds the mail back, never guesses');
  const held = planBackfill([{ id: 'h1', subject: 'New enquiry from westpeek.ventures', text: mailText(founder({ email: 'h@x.example.co', description: 'a\nsubmission_id: sub_evil' })) }], new Set());
  eq([held.counts.held_back_ambiguous, held.counts.to_replay], [1, 0], 'a held-back mail is counted and never replayed');
}

// 1c. Only the mail's OWN form's field names start a field (reviewer follow-up on #55, 10 Dec 2026).
{
  const fields = founder({ description: 'We sell X.\nask: warm intros to seed funds\noffer: our data' });
  const parsed = parseLeadMail(mailText(fields));
  eq(parsed.fields.description, fields.description, 'a founder answer line naming another form\'s field (ask, offer) stays inside the answer');
  ok(!('ask' in parsed.fields) && !('offer' in parsed.fields), 'and never becomes a field of the founder form');
  eq(networkSheetPayload(parsed.fields, parsed.site, 'sub_x'), networkSheetPayload(fields, 'westpeek.ventures', 'sub_x'), 'so the door payload is still exactly what lead.js sent');
  const trap = founder({ description: 'We sell X.\nwebsite: co.example' });
  eq(parseLeadMail(mailText(trap)).fields.description, trap.description, 'a "website:" line (the old spam trap, never in a mail) stays inside the answer');
  const join = (at) => parseLeadMail(mailText({ lead_type: 'community_join', name: 'Jo', email: 'jo@x.example.co', company: 'Jo Co', interest: 'dinners', city: 'Memphis' }, { url: 'https://joinwestpeek.com/api/lead', at: new Date(at) })).fields;
  eq([join('2026-11-20T15:00:00Z').interest, join('2026-11-20T15:00:00Z').company], ['dinners', 'Jo Co'], 'a join mail from before `interest` left the form reads it as its own field, not glued onto company');
  ok(!('interest' in join('2026-12-09T15:00:00Z')) && /interest: dinners/.test(join('2026-12-09T15:00:00Z').company), 'after it left (and a day of grace) an "interest:" line is answer text, never a field');
  ok(parseLeadMail(mailText(founder({ lead_type: 'no_such_form' })))?.ambiguous, 'a mail from a form no page has is held back, never read with another form\'s names');
  const { lead_type, ...noType } = founder();
  ok(parseLeadMail(mailText(noType))?.ambiguous, 'a field list with no form line is held back');
  ok(parseLeadMail(mailText(founder({ description: 'a\nlead_type: newsletter_signup' }))).ambiguous, 'an answer quoting a form line (two form lines) is held back');
  const plan = planBackfill([
    { id: 'u1', subject: 'New enquiry from westpeek.ventures', text: mailText(founder({ lead_type: 'no_such_form', email: 'u@x.example.co' })) },
    { id: 'u2', subject: 'New enquiry from westpeek.ventures', text: mailText(founder({ email: 'v@x.example.co', description: 'a\ncity: Memphis', city: 'Nashville' })) }
  ], new Set());
  eq(plan.counts.held_back_why, { unknown_form: 1, 'repeated:city': 1 }, 'each held-back mail is counted under its reason (field names only, no answers)');
  eq(plan.counts.to_replay, 0, 'and none is replayed');
}

// 2. Buckets and the plan.
{
  const mails = [
    { id: 'm1', subject: 'New enquiry from westpeek.ventures', text: mailText(founder({ email: 'late@startup.example.co' }), { at: new Date('2026-11-25T10:00:00Z') }) },
    { id: 'm2', subject: 'New enquiry from westpeek.ventures', text: mailText(founder({ email: 'Early@Startup.example.co' }), { at: new Date('2026-11-12T10:00:00Z') }) },
    { id: 'm3', subject: 'New enquiry from westpeek.ventures', text: mailText(founder({ email: 'early@startup.example.co', company: 'Second visit' }), { at: new Date('2026-11-30T10:00:00Z') }) },
    { id: 'm4', subject: 'New enquiry from westpeek.ventures', text: mailText(founder({ email: 'Saved@Known.example.co' })) },
    { id: 'm5', subject: '[probe] New enquiry from westpeek.ventures', text: mailText(founder({ email: 'probe@x.example.co' })) },
    { id: 'm6', subject: 'TEST: New enquiry from westpeek.ventures', text: mailText(founder({ email: 'tester@x.example.co' })) },
    { id: 'm7', subject: 'New enquiry from westpeek.ventures', text: mailText(founder({ name: 'TEST person', email: 'someone@x.example.co' })) },
    { id: 'm8', subject: 'New enquiry from westpeek.ventures', text: mailText(founder({ email: 'pv@x.example.co' }), { url: 'https://abc123.west-peek-ventures.pages.dev/api/lead', at: new Date('2026-12-01T10:00:00Z') }) },
    { id: 'm9', subject: 'New enquiry from westpeekproductions.com', text: mailText(founder({ email: 'client@x.example.co' }), { url: 'https://westpeekproductions.com/api/lead' }) },
    { id: 'm10', subject: 'New enquiry from westpeek.ventures', text: mailText(founder({ email: 'not-an-email' })) },
    { id: 'm11', subject: 'New enquiry from westpeek.ventures', text: 'no field list here' }
  ];
  const { counts, replay: plan } = planBackfill(mails, new Set(['saved@known.example.co']));
  eq(counts, { mails: 11, probe_subject: 1, test_subject: 1, not_a_field_list: 1, held_back_ambiguous: 0, held_back_why: {}, not_sheet_bound: 1, test_submission: 1, no_valid_email: 1, already_saved: 1, to_replay: 4, people_to_replay: 3 }, 'every mail is in exactly one bucket');
  eq(plan.map((r) => r.id), ['m2', 'm1', 'm3', 'm8'], 'replays go oldest first; a preview host alone (m8) no longer makes a person a test');
  {
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('./backfill_lead_contacts.mjs', import.meta.url)), '--replay-preview', '--since', '2026-12-29T06:00Z'], { env: {}, encoding: 'utf8' });
    eq([run.status, /BAD_WINDOW/.test(run.stderr)], [2, true], '--replay-preview without both ends of a window stops before reading anything');
  }
  {
    // --replay-preview: a TEST: mail is replayed only when a branch preview sent it and its own fields carry no marker.
    const BRANCH = 'https://work-abc12345.west-peek-community.pages.dev/api/lead';
    const held = (id, over, url) => ({ id, subject: 'TEST: New join request', text: mailText(founder(over), { url }) });
    const previewMails = [
      held('p1', { email: 'real@visitor.example.co' }, BRANCH),
      held('p2', { email: 'b@visitor.example.co', name: 'TEST person' }, BRANCH),
      held('p3', { email: 'c@visitor.example.co' }, 'https://westpeek.ventures/api/lead'),
      held('p4', { email: 'd@example.com' }, BRANCH)
    ];
    const off = planBackfill(previewMails, new Set());
    eq([off.counts.test_subject, off.replay.length], [4, 0], 'without the flag every TEST: mail is left alone');
    const on = planBackfill(previewMails, new Set(), undefined, { replayPreview: true });
    eq(on.replay.map((r) => r.id), ['p1'], 'with the flag only the real person on a branch preview is replayed');
    const known = planBackfill(previewMails.slice(0, 1), new Set(['real@visitor.example.co']), undefined, { replayPreview: true });
    eq([known.replay.map((r) => r.id), known.counts.already_saved], [['p1'], 0], 'a preview sign-up that never reached the door is replayed even when the person is already a contact');
    const sent = planBackfill([{ ...previewMails[0], id: 'p5', subject: 'New join request' }], new Set(['real@visitor.example.co']), undefined, { replayPreview: true });
    eq([sent.replay.length, sent.counts.already_saved], [0, 1], 'a mail that was never marked TEST keeps the already-a-contact rule');
    eq([on.counts.test_subject, on.counts.to_replay], [3, 1], 'marked, reserved and real-domain TEST: mails stay counted as test');
  }
  eq(doorMailCount(counts), 8, 'mails that went through the door: all but the probe, the non-field-list and the off-sheet (productions) one; TEST ones did');
  eq(plan.map((r) => r.payload.submission_id), ['sub_backfill_m2', 'sub_backfill_m1', 'sub_backfill_m3', 'sub_backfill_m8'], 'each replay has a fixed id from its email, so a rerun is a duplicate');
  eq(plan[0].payload.host, 'westpeek.ventures', 'the host is the real site');
  eq(plan[0].payload.form, 'founder_apply', 'the form is the lead type');
  eq(stillMissing(plan, new Set(['early@startup.example.co', 'pv@x.example.co'])), 1, 'a person not in contacts after the replay is counted');
  eq(stillMissing(plan, new Set(['early@startup.example.co', 'late@startup.example.co', 'pv@x.example.co'])), 0, 'and none when all are there');
}

// 3. Replay: only an ok answer counts as saved.
{
  const plan = ['a', 'b', 'c', 'd'].map((id) => ({ id, email: `${id}@x.example.co`, payload: { submission_id: `sub_backfill_${id}`, email: `${id}@x.example.co` } }));
  const seen = [];
  const answers = { a: [200, { ok: true }], b: [400, { ok: false, error: 'invalid' }], c: [503, { ok: false, error: 'sheets_unavailable' }], d: 'throw' };
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push({ url, secret: init.headers['x-wp-network-os-intake-secret'], id: init.headers['x-wp-network-os-submission-id'], body });
    const id = body.submission_id.replace('sub_backfill_', '');
    if (answers[id] === 'throw') throw new TypeError('fetch failed');
    const [status, json] = answers[id];
    return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  };
  const result = await replay(plan, { secret: 's3cret', door: 'https://door.example.co/api/intake/site-form', fetchImpl });
  eq({ sent: result.sent, saved: result.saved, refused: result.refused, unreachable: result.unreachable }, { sent: 4, saved: 1, refused: 1, unreachable: 2 }, 'a 400 is refused, a 503 and a network error are unreachable, only ok is saved');
  ok(seen.every((c) => c.secret === 's3cret' && c.id === c.body.submission_id && c.url === 'https://door.example.co/api/intake/site-form'), 'each call carries the secret and its submission id to the door');
  const okButNoFlag = await replay(plan.slice(0, 1), { secret: 's', fetchImpl: async () => new Response('{}', { status: 200 }) });
  eq(okButNoFlag.saved, 0, 'a 200 without ok:true is not saved');
}

// 4. No credentials: a named stop with exit 3, never a plan.
{
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('./backfill_lead_contacts.mjs', import.meta.url))], { env, encoding: 'utf8' });
  eq(run.status, 3, 'no credentials exits 3');
  ok(/NAMED STOP \[CREDENTIAL_MISSING\]/.test(run.stderr) && !/BACKFILL PLAN|OUTPUT/.test(run.stdout), 'and says so, with no plan printed');
}

// 5. Another mailbox is read only when it is on the westpeek.ventures domain the grant covers.
{
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, BACKFILL_MAILBOX: 'someone@gmail.example.com' };
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('./backfill_lead_contacts.mjs', import.meta.url))], { env, encoding: 'utf8' });
  eq(run.status, 2, 'a mailbox off the domain exits 2');
  ok(/NAMED STOP \[NOT_DOMAIN_MAILBOX\]/.test(run.stderr) && !/BACKFILL PLAN|OUTPUT/.test(run.stdout), 'and is never read, with no plan printed');
}

// 6. A replay writes to the contacts door only: it never posts to the form, sends mail or claims a
// founder's "we received your note" email (owner, 27 Dec 2026: going forward only).
{
  const plan = ['a', 'b'].map((id) => ({ id, email: `${id}@x.example.co`, payload: { submission_id: `sub_backfill_${id}`, email: `${id}@x.example.co`, form: 'founder_apply', host: 'westpeek.ventures' } }));
  const urls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => { urls.push(String(url)); return new Response('{"ok":true}', { status: 200 }); };
  try { await replay(plan, { secret: 's' }); } finally { globalThis.fetch = real; }
  ok(urls.length === 2 && urls.every((u) => new URL(u).pathname === '/api/intake/site-form'), `a replay calls the contacts door and nothing else: ${urls.join(' ')}`);
}

console.log(`test_backfill_lead_contacts PASS (${checks} checks)`);
