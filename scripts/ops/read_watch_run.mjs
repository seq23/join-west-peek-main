#!/usr/bin/env node
// Reads the hourly lead watch's newest run from production (KV ALARMS, key watch:last_run, written by
// functions/_lib/lead-watch.mjs) and appends one line to ~/Library/Logs/wpv-watch-runs.log, the
// read-only proof that the Worker's :25 cron ran:
//   WATCH_RUN <UTC hour> stop=<reasons|none> answers=<n> ledger=<n> due=<n> found=<n> missing=<n> lost=<n|not-counted> alerts=<n> emailed=<n>
// Counts only. --wait waits (at most 70 minutes) for the next :29 UTC, so the :25 cron has run.
// Exit 0 = a run in the last 2 hours with no stop; 2 = NAMED STOP [NO_WATCH_RUN] or [WATCH_STOPPED].
// It never passes having read nothing. usage (a signed-in wrangler): node scripts/ops/read_watch_run.mjs [--wait]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LOG = path.join(os.homedir(), 'Library', 'Logs', 'wpv-watch-runs.log');
const KV_ID = 'c2d479e283de43549e1671a74d6fbfa2'; // binding ALARMS (workers/forms-mailer/wrangler.toml)
if (process.argv.includes('--wait')) {
  const now = Date.now(); const hour = Math.floor(now / 3600000) * 3600000;
  let at = hour + 29 * 60000; if (at <= now) at += 3600000;
  await new Promise((r) => setTimeout(r, Math.min(at - now, 70 * 60000)));
}
const say = (line, code) => { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`); console.log(line); process.exit(code); };
let r;
try {
  const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../workers/forms-mailer');
  const out = execFileSync('npx', ['--yes=false', 'wrangler', 'kv', 'key', 'get', 'watch:last_run', '--namespace-id', KV_ID, '--remote'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  r = JSON.parse(out);
} catch (e) { say(`NAMED STOP [NO_WATCH_RUN] could not read watch:last_run: ${String((e && e.message) || e).slice(0, 120)}`, 2); }
if (!r || Date.now() - Number(r.ran_at) > 2 * 3600000) say(`NAMED STOP [NO_WATCH_RUN] newest run ${r ? r.run_hour : 'none'}: the :25 cron has not run in 2 hours`, 2);
const c = r.census || {};
const stops = (r.stops || []).join(',') || 'none';
say(`WATCH_RUN ${r.run_hour} stop=${stops} answers=${c.answers ?? 'not-read'} ledger=${c.ledgerRead ? c.ledger : 'not-read'} due=${c.due ?? '?'} found=${c.contactsFound ?? '?'} missing=${c.contactsMissing ?? '?'} lost=${c.lost ?? 'not-counted'} alerts=${r.alerts} emailed=${r.emailed}`, stops === 'none' ? 0 : 2);
