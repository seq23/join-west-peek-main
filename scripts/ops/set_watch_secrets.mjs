#!/usr/bin/env node
// Sets the hourly lead watch's three secrets on the west-peek-forms-mailer Worker from the vault, never
// printing a value (functions/_lib/lead-watch.mjs). Run from west-peek-os:
//   npm run -s vault:run -- node ~/GitHub/join-west-peek-main/scripts/ops/set_watch_secrets.mjs
//   WATCH_ALERT_TO              <- vault WPV_WATCH_ALERT_TO, else PNP_WATCH_ALERT_TO (her alert inbox,
//                                  the same one the P&P request watch emails; porch-and-party brain)
//   CF_ANALYTICS_TOKEN          <- vault CLOUDFLARE_ANALYTICS_READ_TOKEN (zone analytics read, both sites)
//   WP_NETWORK_OS_INTAKE_SECRET <- vault WP_NETWORK_OS_INTAKE_SECRET
// Exit 3 = NAMED STOP [VAULT_KEY_MISSING]: a value only she can supply is absent; nothing is set.
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const want = {
  WATCH_ALERT_TO: process.env.WPV_WATCH_ALERT_TO || process.env.PNP_WATCH_ALERT_TO,
  CF_ANALYTICS_TOKEN: process.env.CLOUDFLARE_ANALYTICS_READ_TOKEN,
  WP_NETWORK_OS_INTAKE_SECRET: process.env.WP_NETWORK_OS_INTAKE_SECRET
};
const missing = Object.entries(want).filter(([, v]) => !String(v || '').trim()).map(([k]) => k);
if (missing.length) { console.error(`NAMED STOP [VAULT_KEY_MISSING] ${missing.join(', ')}: run this under the west-peek-os vault (npm run -s vault:run -- node ...)`); process.exit(3); }
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(want.WATCH_ALERT_TO.trim())) { console.error('NAMED STOP [VAULT_KEY_MISSING] the alert inbox in the vault is not one email address'); process.exit(3); }
const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '../../workers/forms-mailer');
let set = 0;
for (const [name, value] of Object.entries(want)) {
  try {
    execFileSync('npx', ['--yes=false', 'wrangler', 'secret', 'put', name], { cwd, input: String(value).trim(), stdio: ['pipe', 'ignore', 'pipe'] });
    set += 1;
    console.log(`set ${name}`);
  } catch (e) { console.error(`NAMED STOP [SECRET_NOT_SET] ${name}: ${String(e.stderr || e.message).slice(0, 200)}`); process.exit(9); }
}
console.log(`OUTPUT ${set} watch secrets set on west-peek-forms-mailer`);
