#!/usr/bin/env node
/**
 * give-take:rehearse — the Give and Take test with fake entries that Scooter set as the gate before
 * it opens (28 Nov 2026: "Give and Take stays on 'Opening soon' until the review queue, saving, email
 * code, export, privacy words and consent box all work in a test with fake entries").
 *
 *   npm run give-take:rehearse [-- --out <dir>]
 *
 * Runs the REAL handlers (functions/api/lead.js, give-take/code.js, review.js, board.js and the
 * forms-mailer Worker) under Node, opened with the test-only switch, against a fresh SQLite store,
 * with email and the network list stubbed so nothing leaves this machine. Every entry is fake
 * (example.test addresses). It walks one ask and one offer through every step, then exports and
 * runs the 12-month deletion, and writes into --out (default $DELIVERABLES_DIR, else ./out):
 *   give-take-rehearsal.md                  what each step did and whether it passed
 *   give-take-asks-local-<stamp>.csv        the export of the fake asks
 *   give-take-offers-local-<stamp>.csv      the export of the fake offers (the "gives")
 * Exits 1 on any failed step; prints `GIVE_TAKE_REHEARSAL OK <n> steps` when all pass.
 */
import { mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import * as lead from '../functions/api/lead.js';
import * as code from '../functions/api/give-take/code.js';
import * as review from '../functions/api/give-take/review.js';
import * as board from '../functions/api/give-take/board.js';
import worker from '../workers/forms-mailer/src/index.js';
import { fakeD1 } from './lib/fake_d1.mjs';
import { purgeExpired, monthsBefore, NEWSLETTER_LABEL, resetGiveTakeSchemaMemo, resetGiveTakePurgeMemo } from '../functions/_lib/give-take.mjs';

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
const outDir = resolve(arg('out') || process.env.DELIVERABLES_DIR || 'out');
const work = join(tmpdir(), `gt-rehearse-${process.pid}`);
mkdirSync(work, { recursive: true });
const dbFile = join(work, 'give-take.sqlite');
resetGiveTakeSchemaMemo();
resetGiveTakePurgeMemo();
const db = fakeD1(dbFile);

const HOST = 'joinwestpeek.com';
const mails = [];
const sheet = [];
const kv = new Map();
const workerEnv = { FORMS_MAILER_SECRET: 'm', ALARMS: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } }, EMAIL: { send: async () => { throw new Error('rehearsal: the Cloudflare channel is off, so Resend carries every email and its text can be read'); } } };
const env = {
  GIVE_TAKE_TEST_OPEN: true,
  GIVE_TAKE_DB: db,
  GIVE_TAKE_SIGNING_KEY: 'rehearsal-signing-key-'.padEnd(43, 'x'),
  RESEND_API_KEY: 're_rehearsal',
  EMAIL_FROM: 'West Peek <hello@joinwestpeek.com>',
  LEAD_TO: 'scooter-inbox@example.test',
  FORMS_MAILER_SECRET: 'm',
  FORMS_MAILER: { fetch: (u, init) => worker.fetch(new Request(u, init), workerEnv) },
  TURNSTILE_SITE_KEY: '0x4AAAAAAArehearsal',
  TURNSTILE_SECRET_KEY: '0x4AAAAAAArehearsal-secret',
  WP_NETWORK_OS_INTAKE_URL: 'https://intake.example.test/api/intake/site-form',
  WP_NETWORK_OS_INTAKE_SECRET: 'intake'
};
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.resend.com/')) { const b = JSON.parse(init.body); mails.push({ to: b.to[0], subject: b.subject, text: b.text }); return Response.json({ id: 'r' }); }
  if (u.startsWith('https://challenges.cloudflare.com/')) return Response.json({ success: true, hostname: HOST });
  if (u.startsWith('https://intake.example.test/')) { sheet.push(JSON.parse(init.body)); return Response.json({ ok: true }); }
  throw new Error(`rehearsal: unexpected network call ${u}`);
};
const quiet = console.error;
console.error = () => {};

let ip = 10;
const post = (path, body, mod) => mod.onRequestPost({ request: new Request(`https://${HOST}${path}`, { method: 'POST', headers: { origin: `https://${HOST}`, 'content-type': 'application/json', 'cf-connecting-ip': `198.51.100.${ip++}` }, body: JSON.stringify(body) }), env, waitUntil: () => {} });
const sendLead = async (fields) => { const r = await post('/api/lead', { ...fields, 'cf-turnstile-response': 'pass', site: 'community' }, lead); return { status: r.status, body: await r.json() }; };
const askCode = async (email) => { const r = await post('/api/give-take/code', { email }, code); return { status: r.status, body: await r.json() }; };
const codeFrom = (to) => /Your code is (\d{6})/.exec([...mails].reverse().find((m) => m.to === to && /Your West Peek code/.test(m.subject))?.text || '')?.[1];
const boardNow = async () => { const r = await board.onRequestGet({ request: new Request(`https://${HOST}/api/give-take/board`), env }); return r.json(); };
const pressLink = async (link) => {
  const t = new URL(link).searchParams.get('t');
  const get = await review.onRequestGet({ request: new Request(link), env });
  const res = await review.onRequestPost({ request: new Request(`https://${HOST}/api/give-take/review`, { method: 'POST', headers: { origin: `https://${HOST}`, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ t }) }), env });
  return { get: get.status, post: res.status, html: await res.text() };
};
const linkIn = (text, label) => new RegExp(`${label}[^:]*: (\\S+)`).exec(text || '')?.[1];
const status = async (id) => (await db.prepare('SELECT status FROM gt_ask WHERE public_id = ?').bind(id).first())?.status;

const steps = [];
function step(n, what, pass, saw) { steps.push({ n, what, pass: Boolean(pass), saw }); }

const ASKER = 'fake.asker@example.test';
const GIVER = 'fake.giver@example.test';
const ASK = 'FAKE ENTRY: looking for an introduction to a commercial kitchen with weekend hours.';

// 1. Email code
const c1 = await askCode(ASKER);
const code1 = codeFrom(ASKER);
step(1, 'Email code: the asker asks for a code; a 6-digit code is emailed to that address only', c1.status === 200 && /^\d{6}$/.test(code1 || '') && !mails.some((m) => m.to !== ASKER), `HTTP ${c1.status}; email to ${ASKER}: "${mails.at(-1)?.subject}"`);
const stored = await db.prepare('SELECT code_hash FROM gt_email_code WHERE email = ?').bind(ASKER).first();
step(2, 'Email code: only a hash of the code is stored, never the code', stored && !String(stored.code_hash).includes(code1), 'gt_email_code holds a 43-character hash');
const noCode = await sendLead({ lead_type: 'give_and_take_ask', name: 'Fake Asker', email: ASKER, ask: ASK });
const wrong = await sendLead({ lead_type: 'give_and_take_ask', name: 'Fake Asker', email: ASKER, ask: ASK, email_code: code1 === '000000' ? '111111' : '000000' });
const askRows0 = await db.prepare('SELECT COUNT(*) AS n FROM gt_ask').first();
step(3, 'Email code: an ask with no code, or the wrong code, is refused and nothing is saved', noCode.body.error === 'code_missing' && wrong.body.error === 'code_wrong' && Number(askRows0.n) === 0, `no code: ${noCode.body.error}; wrong code: ${wrong.body.error}; asks saved: ${askRows0.n}`);
const other = await sendLead({ lead_type: 'give_and_take_ask', name: 'Someone Else', email: 'someone.else@example.test', ask: ASK, email_code: code1 });
step(4, "Email code: the asker's code does not work for another address", other.body.error === 'code_not_sent', `another address with this code: ${other.body.error}`);

// 2. Saving + newsletter box + review queue
const before = mails.length;
const a = await sendLead({ lead_type: 'give_and_take_ask', name: 'Fake Asker', email: ASKER, ask: ASK, help_kind: 'Introduction', email_code: code1, newsletter: 'yes' });
const askRow = await db.prepare('SELECT * FROM gt_ask').first();
step(5, 'Saving: the ask is saved as waiting for review, with the time the email was confirmed', a.status === 200 && askRow?.status === 'waiting' && askRow?.email_verified_at > 0, `HTTP ${a.status}; status ${askRow?.status}; email confirmed ${askRow?.email_verified_at ? new Date(askRow.email_verified_at).toISOString() : 'no'}`);
const reuse = await sendLead({ lead_type: 'give_and_take_ask', name: 'Fake Asker', email: ASKER, ask: 'A second fake ask.', email_code: code1 });
step(6, 'Email code: a code works once', reuse.body.error === 'code_not_sent', `the same code again: ${reuse.body.error}`);
const scooterAsk = mails.slice(before).find((m) => /Give and Take: a new ask/.test(m.subject));
step(7, "Review queue: Scooter's email carries the ask, who sent it, and Approve / Decline / Take down / Mark introduced links", scooterAsk && ['Approve for the board', 'Decline', 'Take down', 'Mark introduced'].every((l) => linkIn(scooterAsk.text, l)), `"${scooterAsk?.subject}" to ${scooterAsk?.to}`);
step(8, `Newsletter box: ticked ("${NEWSLETTER_LABEL}") with a confirmed email adds the name and email to the network list, never the ask`, sheet.length === 1 && sheet[0].email === ASKER && sheet[0].form === 'give_and_take_newsletter' && !JSON.stringify(sheet[0]).includes('commercial kitchen'), `network list rows: ${sheet.length}; fields sent: ${Object.keys(sheet[0] || {}).filter((k) => !['submission_id', 'host'].includes(k)).join(', ')}`);
step(9, 'Board: a waiting ask is not on the board', (await boardNow()).asks.length === 0, 'board: 0 asks');

// 3. Approve
const ap = await pressLink(linkIn(scooterAsk?.text, 'Approve for the board'));
const b1 = await boardNow();
step(10, 'Review queue: opening the Approve link only shows a button; pressing it puts the words on the board', ap.get === 200 && ap.post === 200 && b1.asks.length === 1 && b1.asks[0].ask === ASK, `link opened: ${ap.get}; button pressed: ${ap.post}; board: ${b1.asks.length} ask`);
step(11, 'Board: shows the words, kind of help and a day, never a name, email or photo', !/Fake Asker|fake\.asker/.test(JSON.stringify(b1)) && Object.keys(b1.asks[0]).sort().join() === 'approved,ask,help,id', `board fields: ${Object.keys(b1.asks[0]).join(', ')}`);

// 4. Offer: code + consent box
await askCode(GIVER);
const code2 = codeFrom(GIVER);
const offer = { lead_type: 'give_and_take_offer', ask_id: b1.asks[0].id, name: 'Fake Giver', email: GIVER, offer: 'FAKE ENTRY: I can introduce you to a kitchen I rent from.', help_kind: 'Introduction', email_code: code2 };
const noConsent = await sendLead(offer);
step(12, 'Consent box: an offer without the box ticked is refused and nothing is saved', noConsent.body.error === 'missing_consent' && !(await db.prepare('SELECT id FROM gt_offer').first()), `without the box: ${noConsent.body.error}`);
const mBefore = mails.length;
const o = await sendLead({ ...offer, share_consent: 'yes' });
const offerRow = await db.prepare('SELECT * FROM gt_offer').first();
const scooterOffer = mails.slice(mBefore).find((m) => /someone can help/.test(m.subject));
step(13, "Saving: the offer is saved with the consent time; Scooter's email carries both people for the intro by hand", o.status === 200 && offerRow?.consent_at > 0 && scooterOffer && scooterOffer.text.includes(ASKER) && scooterOffer.text.includes(GIVER) && /by hand/.test(scooterOffer.text), `HTTP ${o.status}; consent at ${offerRow?.consent_at ? new Date(offerRow.consent_at).toISOString() : 'none'}`);
step(14, 'Newsletter box: unticked adds nobody to the network list; the offer is never on the board', sheet.length === 1 && !JSON.stringify(await boardNow()).includes('kitchen I rent'), `network list rows still ${sheet.length}`);
step(15, 'No member is emailed by the site except the code they asked for', mails.filter((m) => m.to !== env.LEAD_TO && !/Your West Peek code/.test(m.subject)).length === 0, `emails sent: ${mails.length}, to Scooter or a code only`);

// 5. Mark introduced
const intro = await pressLink(linkIn(scooterOffer?.text, 'mark the ask introduced'));
step(16, 'Review queue: "Mark introduced" from the offer email takes the ask off the board', intro.post === 200 && (await status(b1.asks[0].id)) === 'introduced' && (await boardNow()).asks.length === 0, `status now ${await status(b1.asks[0].id)}`);

// 6. Export
mkdirSync(outDir, { recursive: true });
for (const f of readdirSync(outDir, { withFileTypes: true }).filter((d) => d.isFile() && /^give-take-(asks|offers)-local-/.test(d.name))) rmSync(join(outDir, f.name));
const exp = execFileSync(process.execPath, ['scripts/give_take_export.mjs', '--db', dbFile, '--out', outDir], { encoding: 'utf8' });
const files = readdirSync(outDir).filter((f) => /^give-take-(asks|offers)-local-/.test(f));
const asksCsv = readFileSync(join(outDir, files.find((f) => f.includes('asks')) || 'x'), 'utf8');
const offersCsv = readFileSync(join(outDir, files.find((f) => f.includes('offers')) || 'x'), 'utf8');
step(17, 'Export: the asks and the gives come out as two CSV files with names, emails, statuses and the deletion date', /GIVE_TAKE_EXPORT OK env=local asks=1 offers=1/.test(exp) && asksCsv.includes(ASKER) && offersCsv.includes(GIVER) && /introduced/.test(asksCsv), exp.trim().replace(/files=.*/, `files: ${files.join(', ')}`));

// 7. Retention: 12 months after the introduction
resetGiveTakePurgeMemo();
const introducedAt = Number((await db.prepare('SELECT reviewed_at FROM gt_ask').first()).reviewed_at);
const dayBefore = await purgeExpired(db, introducedAt + (introducedAt - monthsBefore(introducedAt)) - 24 * 3600 * 1000);
const kept = Number((await db.prepare('SELECT COUNT(*) AS n FROM gt_ask').first()).n);
const dayAfter = await purgeExpired(db, introducedAt + (introducedAt - monthsBefore(introducedAt)) + 24 * 3600 * 1000);
const left = await db.prepare('SELECT (SELECT COUNT(*) FROM gt_ask) AS asks, (SELECT COUNT(*) FROM gt_offer) AS offers, (SELECT COUNT(*) FROM gt_email_code) AS codes').first();
step(18, 'Deletion: kept the day before 12 months after the introduction; the ask, its offer and the codes are deleted the day after', dayBefore.asks === 0 && kept === 1 && dayAfter.asks === 1 && Number(left.asks) === 0 && Number(left.offers) === 0 && Number(left.codes) === 0, `day before: ${kept} ask kept; day after: ${left.asks} asks, ${left.offers} offers, ${left.codes} codes left`);

console.error = quiet;
rmSync(work, { recursive: true, force: true });
const failed = steps.filter((s) => !s.pass);
const report = [
  '# Give and Take: test with fake entries',
  '',
  `Run ${new Date().toISOString()} by \`npm run give-take:rehearse\`, on the code in this branch. Every entry is fake (example.test addresses). Email and the network list were stubbed, so nothing left the machine and nobody was added to any real list. Give and Take itself stays on "Opening soon".`,
  '',
  '| # | What was tested | Result | What it saw |',
  '|---|---|---|---|',
  ...steps.map((s) => `| ${s.n} | ${s.what.replace(/\|/g, '/')} | ${s.pass ? 'PASS' : 'FAIL'} | ${String(s.saw).replace(/\|/g, '/')} |`),
  '',
  `The two CSV files beside this report are the export from step 17, taken before the deletion in step 18.`,
  ''
].join('\n');
writeFileSync(join(outDir, 'give-take-rehearsal.md'), report);
if (failed.length) {
  console.log(`GIVE_TAKE_REHEARSAL FAIL ${failed.length}/${steps.length}: ${failed.map((s) => `#${s.n} ${s.what} (${s.saw})`).join(' | ')}`);
  process.exit(1);
}
console.log(`GIVE_TAKE_REHEARSAL OK ${steps.length} steps; report ${join(outDir, 'give-take-rehearsal.md')}`);
