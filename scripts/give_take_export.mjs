#!/usr/bin/env node
/**
 * give-take:export — every Give and Take ask and every offer ("the gives and the asks"), as two CSV
 * files, at any time (Scooter, 28 Nov 2026: "Export: let me export the gives and the asks at any time").
 *
 *   npm run give-take:export -- --env preview|production [--out <dir>]
 *   npm run give-take:export -- --db <sqlite file> [--out <dir>]     (a local copy; the tests use it)
 *
 * Read-only: it runs two SELECTs against west-peek-community-give-take-<env> through the D1 API and
 * changes nothing. The files carry names and emails, so they are PRIVATE: they go to the requesting
 * partner's Drive as viewer-only (the runner's `deliverables` with private: true), never a public link.
 * Writes give-take-asks-<env>-<UTC stamp>.csv and give-take-offers-<env>-<UTC stamp>.csv into --out
 * (default: $DELIVERABLES_DIR, else ./out). A cell that starts with = + - @ is prefixed with ' so a
 * spreadsheet never runs it as a formula. Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID for
 * --env (NAMED STOP, exit 2, without them). Prints one line `GIVE_TAKE_EXPORT OK env=… asks=N offers=M`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exportRows, toCsv, EXPORT_ASK_COLUMNS, EXPORT_OFFER_COLUMNS, ensureSchema } from '../functions/_lib/give-take.mjs';

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
function stop(code, line) { console.log(line); console.error(line); process.exit(code); }

const env = arg('env');
const file = arg('db');
if (!file && !['preview', 'production'].includes(env)) stop(2, 'NAMED STOP give-take:export: --env preview|production (or --db <sqlite file>) is needed');
const outDir = resolve(arg('out') || process.env.DELIVERABLES_DIR || 'out');

/** A D1 database reached through the Cloudflare API, with the prepare().bind().all() surface. */
async function remoteDb(name) {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) stop(2, 'NAMED STOP give-take:export: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are needed');
  const API = `${process.env.CLOUDFLARE_API_BASE || 'https://api.cloudflare.com/client/v4'}/accounts/${account}`;
  const call = async (path, init = {}) => {
    const res = await fetch(`${API}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.success === false) stop(1, `give-take:export stopped at ${path.split('?')[0]}: ${res.status} ${(body.errors || []).map((e) => e.code).join(',')}. Nothing was changed.`);
    return body.result;
  };
  const db = ((await call(`/d1/database?name=${encodeURIComponent(name)}`)) || []).find((d) => d.name === name);
  if (!db) stop(2, `NAMED STOP give-take:export: no D1 named ${name}; run npm run give-take:setup -- --env ${env} first`);
  const stmt = (sql, params = []) => ({
    bind: (...p) => stmt(sql, p),
    all: async () => ({ results: (await call(`/d1/database/${db.uuid}/query`, { method: 'POST', body: JSON.stringify({ sql, params }) }))?.[0]?.results || [] })
  });
  return { prepare: (sql) => stmt(sql) };
}

let db;
let label;
if (file) {
  const { fakeD1 } = await import('./lib/fake_d1.mjs');
  db = fakeD1(resolve(file));
  await ensureSchema(db);
  label = 'local';
} else {
  db = await remoteDb(`west-peek-community-give-take-${env}`);
  label = env;
}

const { asks, offers } = await exportRows(db);
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, 'Z');
mkdirSync(outDir, { recursive: true });
const askFile = join(outDir, `give-take-asks-${label}-${stamp}.csv`);
const offerFile = join(outDir, `give-take-offers-${label}-${stamp}.csv`);
writeFileSync(askFile, toCsv(asks, EXPORT_ASK_COLUMNS));
writeFileSync(offerFile, toCsv(offers, EXPORT_OFFER_COLUMNS));
console.log(`GIVE_TAKE_EXPORT OK env=${label} asks=${asks.length} offers=${offers.length} files=${askFile},${offerFile} (private: names and emails)`);
