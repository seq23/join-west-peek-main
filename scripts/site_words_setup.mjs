#!/usr/bin/env node
/**
 * site-words:setup — gives one environment of the site words + photos editor its store, on BOTH Pages
 * projects (joinwestpeek.com = join-west-peek-main, westpeekproductions.com = west-peek-productions).
 *
 *   npm run site-words:setup -- --env preview|production [--addresses <file>]
 *
 * Every step is safe to repeat; nothing here prints a value:
 *   1. finds or creates the D1 database west-peek-site-words-<env> (free tier; tables are made by the
 *      editor itself on first use, additive only);
 *   2. finds or creates the private R2 bucket west-peek-site-words-photos-<env>;
 *   3. binds both to each project for that environment (SITE_WORDS_DB, SITE_WORDS_PHOTOS);
 *   4. sets the secrets: SITE_WORDS_KEY (32 random bytes, only when absent) and EDITOR_ALLOWED_EMAILS
 *      from the addresses file (default ~/.config/seq-bin/addresses.env, never this public repo):
 *        preview    → OWNER_ADDR only (TEST codes go to her inbox only, never to Scooter's);
 *        production → OWNER_ADDR and PARTNER_ADDR.
 *      Preview also gets the test identity (EDITOR_TEST_EMAIL, an .invalid address, and EDITOR_TEST_KEY,
 *      written once to ~/.config/seq-bin/site-words-preview-test-key, mode 600, for the e2e).
 *      Production never gets them, and the editor refuses them on production hosts anyway.
 * Pages reads bindings and secrets at the NEXT deployment: run this before pushing (preview) or before
 * merging (production, only after Scooter's yes). Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { webcrypto as crypto } from 'node:crypto';

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
function stop(code, line) { console.log(line); process.exit(code); }
const env = arg('env');
if (!['preview', 'production'].includes(env)) stop(2, 'NAMED STOP site-words:setup: --env must be preview or production');
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!token || !account) stop(2, 'NAMED STOP site-words:setup: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are needed');
const API = `${process.env.CLOUDFLARE_API_BASE || 'https://api.cloudflare.com/client/v4'}/accounts/${account}`;
const PROJECTS = ['join-west-peek-main', 'west-peek-productions'];
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');

async function cf(p, init = {}, { allow404 = false } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    let res; let body;
    try {
      res = await fetch(`${API}${p}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}) } });
      body = await res.json().catch(() => ({}));
    } catch (err) { if (attempt < 3) { await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; } stop(1, `NAMED STOP site-words:setup: ${init.method || 'GET'} ${p.split('?')[0]} unreachable (${String(err).slice(0, 80)})`); }
    if (allow404 && res.status === 404) return null;
    if (res.ok && body.success !== false) return body.result;
    if (res.status >= 500 && attempt < 3) { await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; }
    stop(1, `NAMED STOP site-words:setup: ${init.method || 'GET'} ${p.split('?')[0]} answered ${res.status} ${JSON.stringify(body.errors || []).slice(0, 200)}`);
  }
}

const addrFile = arg('addresses') || path.join(os.homedir(), '.config', 'seq-bin', 'addresses.env');
const addrs = Object.fromEntries(fs.readFileSync(addrFile, 'utf8').split('\n').map((l) => /^([A-Z_]+)=(.*)$/.exec(l.trim())).filter(Boolean).map((m) => [m[1], m[2].replace(/^["']|["']$/g, '').trim()]));
const allowed = (env === 'preview' ? [addrs.OWNER_ADDR] : [addrs.OWNER_ADDR, addrs.PARTNER_ADDR]).filter((a) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a || ''));
if (allowed.length !== (env === 'preview' ? 1 : 2)) stop(2, `NAMED STOP site-words:setup: ${addrFile} lacks OWNER_ADDR${env === 'production' ? ' or PARTNER_ADDR' : ''}`);

const done = [];
const dbName = `west-peek-site-words-${env}`;
let db = (await cf(`/d1/database?name=${encodeURIComponent(dbName)}`) || []).find((d) => d.name === dbName);
if (!db) { db = await cf('/d1/database', { method: 'POST', body: JSON.stringify({ name: dbName }) }); done.push('d1 created'); } else done.push('d1 present');
const bucket = `west-peek-site-words-photos-${env}`;
if (!(await cf(`/r2/buckets/${bucket}`, {}, { allow404: true }))) { await cf('/r2/buckets', { method: 'POST', body: JSON.stringify({ name: bucket }) }); done.push('r2 created'); } else done.push('r2 present');

let testKey = null;
const testKeyFile = path.join(os.homedir(), '.config', 'seq-bin', 'site-words-preview-test-key');
if (env === 'preview') {
  if (fs.existsSync(testKeyFile)) testKey = fs.readFileSync(testKeyFile, 'utf8').trim();
  if (!testKey || testKey.length < 24) { testKey = b64url(crypto.getRandomValues(new Uint8Array(24))); fs.writeFileSync(testKeyFile, `${testKey}\n`, { mode: 0o600 }); }
}

for (const name of PROJECTS) {
  const project = await cf(`/pages/projects/${name}`);
  const cfg = project?.deployment_configs?.[env] || {};
  const patch = {};
  if (cfg.d1_databases?.SITE_WORDS_DB?.id !== db.uuid) patch.d1_databases = { SITE_WORDS_DB: { id: db.uuid } };
  if (cfg.r2_buckets?.SITE_WORDS_PHOTOS?.name !== bucket) patch.r2_buckets = { SITE_WORDS_PHOTOS: { name: bucket } };
  const vars = {};
  if (!cfg.env_vars?.SITE_WORDS_KEY) vars.SITE_WORDS_KEY = { type: 'secret_text', value: b64url(crypto.getRandomValues(new Uint8Array(32))) };
  vars.EDITOR_ALLOWED_EMAILS = { type: 'secret_text', value: allowed.join(',') };
  if (env === 'preview') {
    vars.EDITOR_TEST_EMAIL = { type: 'plain_text', value: 'editor-test@preview.invalid' };
    vars.EDITOR_TEST_KEY = { type: 'secret_text', value: testKey };
    // The test sign-in and TEST-marked mail exist only where this is on (config.mjs isPreviewHost).
    vars.EDITOR_TEST_ON = { type: 'plain_text', value: 'on' };
  } else {
    // Production never carries the test identity or the preview switch; a stray one is removed.
    for (const k of ['EDITOR_TEST_ON', 'EDITOR_TEST_EMAIL', 'EDITOR_TEST_KEY']) if (cfg.env_vars?.[k]) vars[k] = null;
  }
  patch.env_vars = vars;
  await cf(`/pages/projects/${name}`, { method: 'PATCH', body: JSON.stringify({ deployment_configs: { [env]: patch } }) });
  const after = (await cf(`/pages/projects/${name}`)).deployment_configs?.[env] || {};
  const switchRight = env === 'preview' ? after.env_vars?.EDITOR_TEST_ON?.value === 'on' : !after.env_vars?.EDITOR_TEST_ON && !after.env_vars?.EDITOR_TEST_KEY;
  const ok = after.d1_databases?.SITE_WORDS_DB?.id === db.uuid && after.r2_buckets?.SITE_WORDS_PHOTOS?.name === bucket && after.env_vars?.SITE_WORDS_KEY && after.env_vars?.EDITOR_ALLOWED_EMAILS && switchRight;
  if (!ok) stop(1, `NAMED STOP site-words:setup: ${name} ${env} does not show the bindings after the update`);
  done.push(`${name}: bound (${allowed.length} allowed address${allowed.length === 1 ? '' : 'es'})`);
}
console.log(`site-words:setup ${env} OK — ${done.join('; ')}. Pages uses them from the next deployment.`);
