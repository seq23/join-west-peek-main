#!/usr/bin/env node
/**
 * The one supervised founders-to-Deal-flow step (backfill_founder_deals.mjs):
 *   - every mail lands in exactly one bucket; only ventures founder forms are handed over;
 *   - probe, TEST and preview mails never enter the pipeline;
 *   - an unchecked file, or a named deck that cannot be found, holds the mail for a person;
 *   - the hand-off goes to the mailer door only, with the deck, and only 'filed' counts as filed;
 *   - the output is counts: no name, address or company.
 * Invented founders only.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { leadMailLines, DEAL_FLOW_UNCHECKED_LINE, DEAL_FLOW_SPAM_LINE } from '../functions/api/lead.js';
import { planFounderDeals, applyPlan, deckPart } from './backfill_founder_deals.mjs';

let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks += 1; };
const ok = (c, m) => { assert.ok(c, m); checks += 1; };

const URL_V = 'https://westpeek.ventures/api/lead';
const founder = (over = {}) => ({ lead_type: 'founder_apply', name: 'Ada Founder', email: 'ada@startup.example.co', company: 'Ada Co', description: 'We sell X.', ...over });
const PDF = { filename: 'ada-deck.pdf', body: { attachmentId: 'att1' } };
const mail = (id, fields, { url = URL_V, subject = 'New enquiry from westpeek.ventures', deck, dealFlow = null, pdf = null, at = '2026-12-25T15:00:00Z' } = {}) =>
  ({ id, subject, text: `${leadMailLines(fields, deck, new Date(at), dealFlow)}\n\nSubmitted from: ${url}`, deckPart: pdf });

// 1. Buckets.
{
  const mails = [
    mail('1', founder({ deck_file: 'ada-deck.pdf' }), { pdf: PDF, at: '2026-12-26T10:00:00Z' }),
    mail('2', founder(), { at: '2026-12-25T10:00:00Z' }),
    mail('3', founder({ email: 'bo@other.example.co', lead_type: 'founder_pitch' }), { url: 'https://www.westpeek.ventures/api/lead' }),
    mail('4', founder(), { subject: '[probe] New enquiry from westpeek.ventures' }),
    mail('5', founder(), { subject: 'TEST: New enquiry from westpeek.ventures' }),
    mail('6', founder({ name: 'TEST person' })),
    mail('7', founder(), { url: 'https://some-branch.west-peek-ventures.pages.dev/api/lead' }),
    mail('8', founder(), { url: 'https://joinwestpeek.com/api/lead' }),
    mail('9', founder({ lead_type: 'newsletter_signup' })),
    mail('10', founder({ deck_file: 'x.pdf' }), { deck: 'not_attached' }),
    mail('11', founder({ deck_file: 'gone.pdf' })),
    mail('12', founder({ email: 'not-an-address' })),
    mail('13', founder({ description: 'quoting\ncompany: another' })),
    { id: '14', subject: 'New enquiry from westpeek.ventures', text: 'hello there', deckPart: null },
    mail('15', founder(), { dealFlow: DEAL_FLOW_UNCHECKED_LINE }),
    mail('16', founder({ deck_file: 'junk.pdf' }), { dealFlow: DEAL_FLOW_SPAM_LINE, pdf: PDF }),
    mail('17', founder(), { url: 'https://some-branch.west-peek-ventures.pages.dev/api/lead', subject: 'TEST: New enquiry from some-branch.west-peek-ventures.pages.dev' }),
  ];
  const { counts, plan } = planFounderDeals(mails);
  eq(plan.map((r) => r.id), ['2', '3', '7', '1'], 'only checked founder mails are handed over, oldest first; a preview host alone makes nobody a TEST');
  eq(counts.mails, 17, 'every mail is counted');
  eq([counts.probe, counts.test], [1, 3], 'a probe, a TEST subject, a TEST name and a TEST-subject preview mail never enter the pipeline');
  eq(counts.held_back_unchecked, 2, 'an entry or a file the bot check never cleared waits for a person');
  eq(counts.held_back_spam, 1, 'an entry the spam read kept out of Deal flow is never handed over by the backfill');
  eq(counts.held_back_deck_missing, 1, 'a named deck that is not there holds the mail: it is never filed without its deck');
  eq([counts.to_file, counts.with_deck, counts.distinct_founders], [4, 1, 2], 'two applications from one address are one founder');
  eq(counts.probe + counts.test + counts.not_a_founder_form + counts.held_back_unreadable + counts.held_back_unchecked + counts.held_back_spam + counts.held_back_deck_missing + counts.to_file, counts.mails, 'each mail is in exactly one bucket');
  ok(!/@|Ada|example/.test(JSON.stringify(counts)), 'the counts name nobody');
}

// The 26 Dec 2026 case: a real founder on the bare project address got a TEST subject. Today's rules read it as real.
{
  const alias = { url: 'https://west-peek-ventures.pages.dev/api/lead', subject: 'TEST: New enquiry from west-peek-ventures.pages.dev' };
  const { counts, plan } = planFounderDeals([
    mail('r', founder(), alias),
    mail('s', founder({ email: 'ada+test@startup.example.co' }), alias),
    mail('t', founder({ name: 'TEST person' }), alias),
    mail('u', founder(), { subject: 'TEST: New enquiry from westpeek.ventures' }),
  ]);
  eq(plan.map((r) => [r.id, r.host]), [['r', 'west-peek-ventures.pages.dev']], 'only the founder the old rule mislabelled is handed over');
  eq(counts.test, 3, 'our own tagged or named tests on that address stay out, and so does a TEST subject anywhere else');
}

// 2. The deck is found however deep the message nests it; anything that is not a PDF file part is not a deck.
{
  eq(deckPart({ parts: [{ mimeType: 'text/plain', body: { data: 'eA' } }, { parts: [PDF] }] }), PDF, 'a nested PDF is found');
  eq(deckPart({ parts: [{ filename: 'logo.png', body: { attachmentId: 'a' } }] }), null, 'an image is not a deck');
}

// 3. The hand-off: the mailer door only, with the deck; only 'filed' counts as filed.
{
  const { plan } = planFounderDeals([
    mail('a', founder({ deck_file: 'ada-deck.pdf' }), { pdf: PDF }),
    mail('b', founder({ email: 'b@other.example.co' })),
    mail('c', founder({ email: 'c@other.example.co' })),
    mail('d', founder({ email: 'd@other.example.co' })),
    mail('e', founder({ email: 'e@other.example.co' })),
  ]);
  const answers = [
    () => Response.json({ ok: true, status: 'filed' }),
    () => Response.json({ ok: true, status: 'queued' }),
    () => Response.json({ ok: true, status: 'refused' }),
    () => new Response('nope', { status: 401 }),
    () => { throw new Error('down'); },
  ];
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url: String(url), init }); return answers[calls.length - 1](); };
  const result = await applyPlan(plan, { mailerUrl: 'https://west-peek-forms-mailer.x.workers.dev', secret: 's', readDeck: async () => 'JVBERi0=', fetchImpl });
  eq(result, { filed: 1, queued: 1, refused: 1, failed: 2 }, 'a queued, refused, unauthorised or unreachable hand-off is never counted as filed');
  ok(calls.every((c) => new URL(c.url).pathname === '/founder-deal' && c.init.headers['x-forms-mailer-secret'] === 's'), 'the mailer door and nothing else: no form post, no email');
  const sent = JSON.parse(calls[0].init.body);
  eq([sent.submission_id, sent.form, sent.host, sent.lane, sent.test, sent.delivered, sent.received_at], ['sub_backfill_a', 'founder_apply', 'westpeek.ventures', 'checked', false, true, '2026-12-25T15:00:00.000Z'], 'the same hand-off shape the live form sends, with a repeatable id');
  eq(sent.deck, { filename: 'ada-deck.pdf', content: 'JVBERi0=' }, 'the deck goes with it');
  eq(sent.fields.email, 'ada@startup.example.co', 'the answers go with it');
  ok(!('deck_file' in sent.fields), 'only the answers West Peek OS reads are sent');
  eq(JSON.parse(calls[1].init.body).deck, null, 'no deck, none sent');
}
{
  const { plan } = planFounderDeals([mail('a', founder({ deck_file: 'ada-deck.pdf' }), { pdf: PDF })]);
  let sent = 0;
  const result = await applyPlan(plan, { mailerUrl: 'https://west-peek-forms-mailer.x.workers.dev', secret: 's', readDeck: async () => { throw new Error('unreadable'); }, fetchImpl: async () => { sent += 1; return Response.json({ ok: true, status: 'filed' }); } });
  eq([result.failed, sent], [1, 0], 'a deck that cannot be read is a failure, never a filing without it');
}

// 4. The command: a bad address, a missing key and a bad window stop by name, before any read.
{
  const script = fileURLToPath(new URL('./backfill_founder_deals.mjs', import.meta.url));
  const run = (args, env = {}) => spawnSync(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  const noKey = run([]);
  eq(noKey.status, 3, 'no mailbox: a named stop, never "nothing to do"');
  ok(/CREDENTIAL_MISSING/.test(noKey.stderr) && !/OUTPUT/.test(noKey.stdout), 'and no counts are printed for a mailbox that was not read');
  const elsewhere = run(['--apply', '--mailer-url', 'https://collector.example.co'], { WP_FORMS_MAILER_SECRET: 's' });
  eq(elsewhere.status, 2, 'the secret is only ever sent to the forms mailer');
  ok(/BAD_MAILER_URL/.test(elsewhere.stderr), 'named');
  eq(run(['--apply', '--mailer-url', 'https://west-peek-forms-mailer.x.workers.dev']).status, 3, '--apply without the secret stops');
  eq(run(['--since', 'never']).status, 2, 'a bad date stops');
}

console.log(`test_backfill_founder_deals PASS (${checks} checks)`);
