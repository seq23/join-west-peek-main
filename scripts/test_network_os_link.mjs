#!/usr/bin/env node
/**
 * test:network-os-link: runs scripts/network_os_link_preview.mjs against a fake Cloudflare API and a
 * fake Network OS preview door. Proves:
 *   - production, a missing --branch, network.joinwestpeek.com, the bare west-peek-network-os.pages.dev
 *     alias (it serves production), http and other hosts are refused with nothing changed;
 *   - a Network OS preview that refuses the secret is a NAMED STOP with nothing changed;
 *   - a link sets WP_NETWORK_OS_PREVIEW_URL + WP_NETWORK_OS_INTAKE_SECRET on PREVIEW only, never
 *     WP_NETWORK_OS_INTAKE_URL, removes a preview URL planted on production, redeploys only this
 *     branch's preview, and a second run keeps the URL; --unlink removes the URL and keeps the secret;
 *   - networkOsBase reads the preview URL only for a branch preview, and the older direct contacts
 *     write (lead.js addToNetworkSheet) stays not_configured on a linked preview.
 * Prints `NETWORK_OS_LINK_TEST OK`.
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { networkOsBase, networkOsReady } from '../functions/_lib/network-os.mjs';

const LINK = fileURLToPath(new URL('./network_os_link_preview.mjs', import.meta.url));
const fails = [];
const check = (name, cond, detail = '') => { if (!cond) fails.push(`${name}${detail ? ` — ${String(detail).slice(0, 300)}` : ''}`); };

// networkOsBase: which origins a deployment may talk to.
const SECRET = 's3cret-for-test';
check('production URL wins', networkOsBase({ WP_NETWORK_OS_INTAKE_URL: 'https://network.joinwestpeek.com/api/intake/site-form', WP_NETWORK_OS_PREVIEW_URL: 'https://work-x.west-peek-network-os.pages.dev' }) === 'https://network.joinwestpeek.com');
check('a branch preview URL is read', networkOsBase({ WP_NETWORK_OS_PREVIEW_URL: 'https://work-wpc-e1d13d5c.west-peek-network-os.pages.dev/' }) === 'https://work-wpc-e1d13d5c.west-peek-network-os.pages.dev');
for (const bad of ['https://network.joinwestpeek.com', 'https://west-peek-network-os.pages.dev', 'http://work-x.west-peek-network-os.pages.dev', 'https://a.b.west-peek-network-os.pages.dev', 'https://work-x.west-peek-network-os.pages.dev.evil.com', 'https://evil-west-peek-network-os.pages.dev', 'not a url']) {
  check(`preview URL ${bad} is ignored`, networkOsBase({ WP_NETWORK_OS_PREVIEW_URL: bad, WP_NETWORK_OS_INTAKE_SECRET: SECRET }) === '');
}
check('a linked preview is ready', networkOsReady({ WP_NETWORK_OS_PREVIEW_URL: 'https://work-x.west-peek-network-os.pages.dev', WP_NETWORK_OS_INTAKE_SECRET: SECRET }));

// The older direct contacts write stays off on a linked preview.
{
  const { onRequestPost } = await import('../functions/api/lead.js');
  const realFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push(String(url)); return new Response(JSON.stringify({ success: true, id: 'x' }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const fd = new FormData();
  for (const [k, v] of Object.entries({ site: 'community', lead_type: 'community_newsletter', name: 'TEST Linked', email: 'linked@example.test', website: '', 'cf-turnstile-response': 'XXXX.DUMMY.TOKEN.XXXX' })) fd.append(k, v);
  const url = 'https://work-wpc-e1d13d5c.west-peek-community.pages.dev/api/lead';
  const req = new Request(url, { method: 'POST', body: fd, headers: { origin: new URL(url).origin, referer: new URL(url).origin + '/' } });
  const kv = new Map();
  const KV = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } };
  const mailer = { fetch: async () => Response.json({ ok: true, allowed: true }) };
  const envLinked = { FORMS_MAILER: mailer, FORMS_MAILER_SECRET: 'mailer-secret', WP_NETWORK_OS_PREVIEW_URL: 'https://work-x.west-peek-network-os.pages.dev', WP_NETWORK_OS_INTAKE_SECRET: SECRET, TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA', RESEND_API_KEY: 're_test', EMAIL_FROM: 'test@example.test', LEAD_COUNTS: KV, RATE_LIMIT: KV, LEADS_KV: KV };
  let body = {};
  try { const res = await onRequestPost({ request: req, env: envLinked, waitUntil: () => {} }); body = await res.json().catch(() => ({})); } catch (e) { body = { thrown: String(e) }; }
  globalThis.fetch = realFetch;
  check('a linked preview never posts to a Network OS site-form door', !sent.some((u) => /network-os|site-form/.test(u)), sent.join(' '));
  check('a linked preview answers sheet skipped for a TEST newsletter sign-up', body.ok === true && body.sheet === 'skipped', JSON.stringify(body));
}

// The script, against fakes.
const projects = Array.from({ length: 12 }, (_, i) => ({ name: `other-${i}`, domains: [`other-${i}.pages.dev`] }));
const proj = { name: 'join-west-peek-main', domains: ['joinwestpeek.com'], deployment_configs: { preview: { env_vars: {} }, production: { env_vars: { WP_NETWORK_OS_INTAKE_URL: { type: 'plain_text', value: 'https://network.joinwestpeek.com/api/intake/site-form' } } } } };
projects.splice(10, 0, proj);
const retried = [];
let patches = 0;
let doorStatus = 404;
let doorMissing = false;
const doorSecrets = [];
const server = http.createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {};
  const u = new URL(req.url, 'http://x');
  const send = (status, result, errors = []) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: status < 400, errors, result })); };
  if (u.pathname === '/api/intake/forms/current-update') {
    doorSecrets.push(req.headers['x-wp-network-os-intake-secret']);
    res.writeHead(doorStatus, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(doorStatus === 200 ? { ok: true, form: {} } : doorStatus === 503 ? { ok: false, error_code: doorMissing ? 'SHARED_SECRET_MISSING' : 'UPSTREAM' } : { ok: false, error: doorStatus === 404 ? 'not_found' : 'unauthorized' }));
  }
  const p = u.pathname.replace(/^\/cf\/accounts\/acct/, '');
  if (req.method === 'GET' && p === '/pages/projects') {
    const per = Number(u.searchParams.get('per_page') || 10);
    const page = Number(u.searchParams.get('page') || 1);
    if (per > 10) return send(400, null, [{ code: 8000024 }]);
    return send(200, projects.slice((page - 1) * per, page * per).map(({ name, domains }) => ({ name, domains })));
  }
  if (p === `/pages/projects/${proj.name}`) {
    if (req.method === 'PATCH') {
      patches += 1;
      for (const [env, patch] of Object.entries(body.deployment_configs || {})) {
        const cfg = proj.deployment_configs[env];
        cfg.env_vars = { ...cfg.env_vars };
        for (const [k, v] of Object.entries(patch.env_vars || {})) {
          if (v === null) delete cfg.env_vars[k];
          else cfg.env_vars[k] = v.type === 'plain_text' ? { type: v.type, value: v.value } : { type: v.type, _value: v.value };
        }
      }
    }
    // Like the real API, a secret's value is never read back.
    const view = JSON.parse(JSON.stringify(proj, (k, v) => (k === '_value' ? undefined : v)));
    return send(200, view);
  }
  if (/\/deployments$/.test(p) && req.method === 'GET') return send(200, [
    { id: 'other-branch-dep', deployment_trigger: { metadata: { branch: 'work/other' } }, latest_stage: { name: 'deploy', status: 'success' } },
    { id: 'our-branch-dep', deployment_trigger: { metadata: { branch: 'work/ours' } }, latest_stage: { name: 'deploy', status: 'success' } }
  ]);
  const retry = p.match(/\/deployments\/([^/]+)\/retry$/);
  if (retry && req.method === 'POST') { retried.push(retry[1]); return send(200, { id: `re-${retry[1]}` }); }
  const one = p.match(/\/deployments\/(re-[^/]+)$/);
  if (one) return send(200, { id: one[1], latest_stage: { name: 'deploy', status: 'success' } });
  return send(404, null, [{ code: 404 }]);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const NOS = 'https://work-wpc-e1d13d5c.west-peek-network-os.pages.dev';
const run = (args, extra = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, [LINK, ...args], { env: { ...process.env, CLOUDFLARE_API_TOKEN: 't', CLOUDFLARE_ACCOUNT_ID: 'acct', CLOUDFLARE_API_BASE: `${base}/cf`, NETWORK_OS_LINK_FETCH_BASE: base, GIVE_TAKE_SETUP_FAST: '1', WP_NETWORK_OS_INTAKE_SECRET: SECRET, ...extra } });
  let out = '';
  c.stdout.on('data', (b) => { out += b; });
  c.stderr.on('data', (b) => { out += b; });
  c.on('close', (code) => resolve({ code, out: out.trim() }));
});

for (const [why, args, extra] of [
  ['production', ['--env', 'production', '--url', NOS, '--branch', 'work/ours']],
  ['no env', ['--url', NOS, '--branch', 'work/ours']],
  ['no branch', ['--env', 'preview', '--url', NOS]],
  ['the live Network OS', ['--env', 'preview', '--url', 'https://network.joinwestpeek.com', '--branch', 'work/ours']],
  ['the bare alias', ['--env', 'preview', '--url', 'https://west-peek-network-os.pages.dev', '--branch', 'work/ours']],
  ['http', ['--env', 'preview', '--url', 'http://work-x.west-peek-network-os.pages.dev', '--branch', 'work/ours']],
  ['another host', ['--env', 'preview', '--url', 'https://work-x.evil.pages.dev', '--branch', 'work/ours']],
  ['no secret injected', ['--env', 'preview', '--url', NOS, '--branch', 'work/ours'], { WP_NETWORK_OS_INTAKE_SECRET: '' }]
]) {
  const r = await run(args, extra);
  check(`${why} is refused (exit 2, NAMED STOP)`, r.code === 2 && /NAMED STOP/.test(r.out), `${r.code} ${r.out}`);
}
doorStatus = 401;
const refused = await run(['--env', 'preview', '--url', NOS, '--branch', 'work/ours']);
check('a preview that refuses the secret is a NAMED STOP', refused.code === 2 && /refused the shared secret/.test(refused.out), refused.out);
doorStatus = 503; doorMissing = true;
const noSecret = await run(['--env', 'preview', '--url', NOS, '--branch', 'work/ours']);
check('a preview with no shared secret is a NAMED STOP that says so (not "doors not there")', noSecret.code === 2 && /holds no WP_NETWORK_OS_INTAKE_SECRET/.test(noSecret.out) && !/not on that preview yet/.test(noSecret.out), noSecret.out);
doorMissing = false;
const down = await run(['--env', 'preview', '--url', NOS, '--branch', 'work/ours']);
check('any other 503 is still "doors not there"', down.code === 2 && /not on that preview yet/.test(down.out), down.out);
check('nothing was changed by any refused run', patches === 0 && retried.length === 0, `${patches} patches, ${retried.join()}`);
check('the door was sent the shared secret', doorSecrets.at(-1) === SECRET);

doorStatus = 404;
proj.deployment_configs.production.env_vars.WP_NETWORK_OS_PREVIEW_URL = { type: 'plain_text', value: NOS };
const linked = await run(['--env', 'preview', '--url', `${NOS}/`, '--branch', 'work/ours']);
const pv = proj.deployment_configs.preview.env_vars;
const pd = proj.deployment_configs.production.env_vars;
check('link run prints NETWORK_OS_LINK OK', linked.code === 0 && /^NETWORK_OS_LINK OK env=preview linked=https:\/\/work-wpc-e1d13d5c\.west-peek-network-os\.pages\.dev /m.test(linked.out), linked.out);
check('preview has the URL and the secret', pv.WP_NETWORK_OS_PREVIEW_URL?.value === NOS && pv.WP_NETWORK_OS_INTAKE_SECRET?._value === SECRET && pv.WP_NETWORK_OS_INTAKE_SECRET.type === 'secret_text');
check('preview never gets WP_NETWORK_OS_INTAKE_URL', !pv.WP_NETWORK_OS_INTAKE_URL);
check('a preview URL planted on production is removed; production keeps its own door', !pd.WP_NETWORK_OS_PREVIEW_URL && pd.WP_NETWORK_OS_INTAKE_URL && !pd.WP_NETWORK_OS_INTAKE_SECRET, JSON.stringify(pd));
check('only this branch\'s preview is redeployed', retried.join() === 'our-branch-dep', retried.join());
check('the secret is never printed', !linked.out.includes(SECRET));
const again = await run(['--env', 'preview', '--url', NOS, '--branch', 'work/ours']);
check('a second run keeps the URL', again.code === 0 && /preview url present/.test(again.out), again.out);
const un = await run(['--env', 'preview', '--unlink', '--branch', 'work/ours'], { WP_NETWORK_OS_INTAKE_SECRET: '' });
check('--unlink removes the URL and keeps the secret preview sign-ups need', un.code === 0 && /preview link removed/.test(un.out) && !proj.deployment_configs.preview.env_vars.WP_NETWORK_OS_PREVIEW_URL && !!proj.deployment_configs.preview.env_vars.WP_NETWORK_OS_INTAKE_SECRET, un.out);
server.close();

if (fails.length) { for (const f of fails) console.error(`FAIL ${f}`); process.exit(1); }
console.log('NETWORK_OS_LINK_TEST OK production and non-preview origins refused; a refused secret stops; preview linked (URL + secret, never the contacts door), production cleaned, this branch redeployed; second run keeps it; unlink removes the URL and keeps the secret; a linked preview makes no direct contacts write');
