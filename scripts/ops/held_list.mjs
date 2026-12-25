#!/usr/bin/env node
// Lists the form entries the spam read HELD (functions/_lib/lead-screen.mjs): KV ALARMS, keys
// held:<time>:<id>. Read-only: it never deletes, releases or edits a held row. A person wrongly held
// is answered by hand from the email address shown here.
// usage (a signed-in wrangler): node scripts/ops/held_list.mjs [--since YYYY-MM-DD] [--json]
// Exit 0 with the rows (or "0 held"); exit 2 NAMED STOP [HELD_LIST_UNREADABLE] when KV cannot be
// read, so "nothing held" is never printed on a failed read.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KV_ID = 'c2d479e283de43549e1671a74d6fbfa2'; // binding ALARMS (workers/forms-mailer/wrangler.toml)
const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../workers/forms-mailer');
const args = process.argv.slice(2);
const since = args.includes('--since') ? args[args.indexOf('--since') + 1] : '';
const asJson = args.includes('--json');
const wrangler = (...a) => execFileSync('npx', ['--yes=false', 'wrangler', 'kv', 'key', ...a, '--namespace-id', KV_ID, '--remote'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });

let rows;
try {
  const keys = JSON.parse(wrangler('list', '--prefix', 'held:')).map((k) => k.name).filter((n) => !since || n.slice(5) >= since).sort();
  rows = keys.map((k) => ({ key: k, ...JSON.parse(wrangler('get', k)) }));
} catch (e) {
  console.error(`NAMED STOP [HELD_LIST_UNREADABLE] ${String((e && e.message) || e).slice(0, 160)}`);
  process.exit(2);
}
if (asJson) { console.log(JSON.stringify(rows, null, 2)); process.exit(0); }
console.log(`${rows.length} held${since ? ` since ${since}` : ''}`);
for (const r of rows) {
  console.log(`\n${r.held_at}  ${r.host}  ${r.form}  lane=${r.lane}  confidence=${r.confidence}\n  why: ${r.reason}\n  ${Object.entries(r.fields || {}).map(([k, v]) => `${k}=${v}`).join(' | ')}`);
}
