#!/usr/bin/env node
// "Delete my info" for what the form server keeps in KV ALARMS: the spam read's held rows
// (held:<time>:<id>, functions/_lib/lead-screen.mjs) whose own email answer is this address, and founder
// applications still waiting for West Peek OS (founder:<id>, deck included, _lib/founder-deal.mjs)
// whose own email answer is it. Part of answering someone who emails asking to be removed
// (RUNBOOK.md), beside Network OS's remove_person. Run it BEFORE West Peek OS's founder-remove.mjs,
// so a waiting application cannot be filed again after that removal.
// usage (a signed-in wrangler):
//   node scripts/ops/held_remove.mjs --email person@example.com                       (look only)
//   node scripts/ops/held_remove.mjs --email person@example.com --confirm person@example.com  (delete)
// Exit 0 with one "removed N" / "found N" / "0 ..." line for each kind (scanned M, unreadable 0);
// exit 2 NAMED STOP [HELD_REMOVE_UNREADABLE] when KV cannot be listed, ANY row cannot be read, or a row
// cannot be deleted. Each line then says "could not check", and it is not finished: "nothing found" is
// never printed on a failed read.
// A held row or application that only mentions the address belongs to someone else: it is printed as
// CHECK BY HAND, never removed, and the run ends exit 2 NAMED STOP [HELD_REMOVE_CHECK_BY_HAND]. A rerun
// names it again; a person reads it and decides.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeHeldByEmail } from '../../functions/_lib/lead-screen.mjs';
import { removeFounderHandoffsByEmail } from '../../functions/_lib/founder-deal.mjs';

const KV_ID = 'c2d479e283de43549e1671a74d6fbfa2'; // binding ALARMS (workers/forms-mailer/wrangler.toml)
const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../workers/forms-mailer');
const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? String(args[args.indexOf(n) + 1] || '') : '');
const email = arg('--email').trim().toLowerCase();
const confirm = arg('--confirm').trim().toLowerCase();
const wrangler = (...a) => execFileSync('npx', ['--yes=false', 'wrangler', 'kv', 'key', ...a, '--namespace-id', KV_ID, '--remote'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
const store = {
  list: async (prefix) => JSON.parse(wrangler('list', '--prefix', prefix)).map((k) => k.name),
  get: async (k) => wrangler('get', k),
  delete: async (k) => { wrangler('delete', k); }
};

if (!email) { console.error('usage: node scripts/ops/held_remove.mjs --email <address> [--confirm <same address>]'); process.exit(1); }
const doDelete = confirm !== '';
if (doDelete && confirm !== email) { console.error('The --confirm address must be the same as --email.'); process.exit(1); }
try {
  const r = await removeHeldByEmail(store, email, { dryRun: !doDelete });
  const tail = `scanned ${r.scanned}, unreadable ${r.unreadable}`;
  const heldPart = r.unreadable ? 'could not check every held row; ' : '';
  if (doDelete) console.log(`${heldPart}removed ${r.removed.length} held row(s) for ${email} (${tail})`);
  else if (r.matched.length) console.log(`${heldPart}found ${r.matched.length} held row(s) for ${email}: ${r.matched.join(', ')} (${tail}). Add --confirm ${email} to delete.`);
  else console.log(r.unreadable ? `${heldPart}none of those read is from this address (${tail})` : `0 held rows are from this address (${tail})`);
  for (const key of r.mentions) console.log(`CHECK BY HAND: ${key} mentions this address in another person's held entry; not removed`);
  const f = await removeFounderHandoffsByEmail(store, email, { dryRun: !doDelete });
  const seen = `scanned ${f.scanned}, unreadable ${f.unreadable.length}`;
  const founderPart = f.unreadable.length ? 'could not check every waiting founder application; ' : '';
  if (doDelete) console.log(`${founderPart}removed ${f.removed.length} waiting founder application(s) for ${email} (${seen})`);
  else if (f.matched.length) console.log(`${founderPart}found ${f.matched.length} waiting founder application(s) for ${email}: ${f.matched.join(', ')} (${seen}). Add --confirm ${email} to delete.`);
  else console.log(f.unreadable.length ? `${founderPart}none of those read is from this address (${seen})` : `0 waiting founder applications are from this address (${seen})`);
  for (const key of f.mentions) console.log(`CHECK BY HAND: ${key} mentions this address in another person's application; not removed`);
  for (const key of f.unreadable) console.log(`NOT CHECKED: ${key} could not be read`);
  const unread = r.unreadable + f.unreadable.length;
  const byHand = r.mentions.length + f.mentions.length;
  if (unread) {
    console.error(`NAMED STOP [HELD_REMOVE_UNREADABLE] could not check ${unread} row(s), so this address may still be in them. Not finished: run this again, and do West Peek OS's removal only after this stop is gone.`);
    process.exitCode = 2;
  } else if (byHand) {
    console.error(`NAMED STOP [HELD_REMOVE_CHECK_BY_HAND] ${byHand} row(s) mention this address but are not from it, so they were not removed. Read each one named above by hand; a rerun names them again. Then run West Peek OS's scripts/ops/founder-remove.mjs.`);
    process.exitCode = 2;
  } else {
    console.log('Applications already filed are in West Peek OS: run its scripts/ops/founder-remove.mjs next.');
  }
} catch (e) {
  console.error(`NAMED STOP [HELD_REMOVE_UNREADABLE] could not check or delete: ${String((e && e.message) || e).slice(0, 160)}. Not finished: run this again.`);
  process.exitCode = 2;
}
