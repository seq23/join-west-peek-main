#!/usr/bin/env node
/**
 * network-os:link-preview: point joinwestpeek.com's PREVIEW environment at a Network OS branch preview,
 * so the two previews can run the end-to-end test with TEST entries (Scooter, 28 Nov 2026: Give and
 * Take stays on "Opening soon" "until the review queue, saving, email code, export, privacy words and
 * consent box all work in a test with fake entries").
 *
 *   npm run network-os:link-preview -- --env preview --url https://<branch>.west-peek-network-os.pages.dev --branch <this PR's branch>
 *   npm run network-os:link-preview -- --env preview --unlink --branch <this PR's branch>
 *
 * 1. refuses anything but --env preview, and any --url that is not a Network OS BRANCH preview
 *    (network.joinwestpeek.com, the bare west-peek-network-os.pages.dev alias, http, other hosts);
 * 2. checks the Network OS preview answers its forms door with the shared secret (GET
 *    /api/intake/forms/current-update: 200 or a plain 404 means the door is there and the secret was
 *    taken; 401/403 means the preview does not hold the same WP_NETWORK_OS_INTAKE_SECRET);
 * 3. on this repo's Pages project (the one serving joinwestpeek.com), PREVIEW environment only, sets
 *    WP_NETWORK_OS_PREVIEW_URL (plain) and WP_NETWORK_OS_INTAKE_SECRET (secret, from the runner's
 *    injected value; never printed). It never sets WP_NETWORK_OS_INTAKE_URL, so the older direct
 *    contacts write in functions/api/lead.js stays off on every preview;
 * 4. removes WP_NETWORK_OS_PREVIEW_URL from PRODUCTION if it is ever found there;
 * 5. redeploys --branch's own newest preview so the link is live when it exits.
 * --unlink removes WP_NETWORK_OS_PREVIEW_URL from the preview environment again (after the test). It
 * keeps the secret: a real person's entry on a preview copy needs it to reach the live list.
 * Safe to repeat. Prints `NETWORK_OS_LINK OK …` on success; NAMED STOP exit 2 on a refused input.
 * Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and (to link) WP_NETWORK_OS_INTAKE_SECRET.
 */
import { networkOsPreviewOrigin } from '../functions/_lib/network-os.mjs';
import { pagesApi, stop } from './lib/pages_api.mjs';

const HOST = 'joinwestpeek.com';
const NAME = 'network-os:link-preview';
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
const flag = (n) => process.argv.includes(`--${n}`);
const env = arg('env');
if (env !== 'preview') stop(2, `NAMED STOP ${NAME}: --env must be preview (got ${env || 'none'}); production is never linked to a Network OS preview`);
const unlink = flag('unlink');
const branch = arg('branch');
if (!branch) stop(2, `NAMED STOP ${NAME}: --branch <this PR's branch> is needed, so only this PR's preview is redeployed`);
const origin = unlink ? '' : networkOsPreviewOrigin(arg('url'));
if (!unlink && !origin) stop(2, `NAMED STOP ${NAME}: --url must be a Network OS branch preview, https://<branch>.west-peek-network-os.pages.dev (got ${arg('url') || 'none'})`);
const secret = String(process.env.WP_NETWORK_OS_INTAKE_SECRET || '').trim();
if (!unlink && !secret) stop(2, `NAMED STOP ${NAME}: WP_NETWORK_OS_INTAKE_SECRET was not injected`);

const done = [];
// 2. The Network OS preview takes the shared secret on its forms door.
let door = 'skipped';
if (!unlink) {
  let res;
  try {
    res = await fetch(`${process.env.NETWORK_OS_LINK_FETCH_BASE || origin}/api/intake/forms/current-update`, { headers: { accept: 'application/json', 'x-wp-network-os-intake-secret': secret }, signal: AbortSignal.timeout(10000) });
  } catch (e) { stop(2, `NAMED STOP ${NAME}: the Network OS preview ${origin} did not answer (${e.code || e.name}); is its PR's preview deployed?`); }
  const body = await res.json().catch(() => null);
  // The door is deployed but its preview holds no shared secret at all: that is fixed on the Network
  // OS side (its preview environment needs WP_NETWORK_OS_INTAKE_SECRET), not by deploying anything.
  if (res.status === 503 && body?.error_code === 'SHARED_SECRET_MISSING') stop(2, `NAMED STOP ${NAME}: ${origin} has its forms doors but holds no WP_NETWORK_OS_INTAKE_SECRET (503 SHARED_SECRET_MISSING); set it on the west-peek-network-os PREVIEW environment, then run this again`);
  if (res.status === 401 || res.status === 403) stop(2, `NAMED STOP ${NAME}: ${origin} refused the shared secret (${res.status}); its preview needs the same WP_NETWORK_OS_INTAKE_SECRET`);
  if (!body || typeof body !== 'object' || (res.status !== 200 && res.status !== 404)) stop(2, `NAMED STOP ${NAME}: ${origin}/api/intake/forms/current-update answered ${res.status} ${body ? 'json' : 'not json'}; the Network OS forms doors are not on that preview yet`);
  door = res.status === 200 ? 'answered(update form open)' : 'answered(no update form)';
  done.push(`door ${door}`);
}

const { cf, findProject, redeploy } = pagesApi({ name: NAME, env, done });
const PROJECT = await findProject(HOST, arg('project'));
done.push(`project ${PROJECT}`);
const project = await cf(`/pages/projects/${PROJECT}`);
const preview = project?.deployment_configs?.preview?.env_vars || {};
const production = project?.deployment_configs?.production?.env_vars || {};

const patch = {};
const previewPatch = {};
if (unlink) {
  if (preview.WP_NETWORK_OS_PREVIEW_URL) previewPatch.WP_NETWORK_OS_PREVIEW_URL = null;
  done.push(`preview link ${Object.keys(previewPatch).length ? 'removed' : 'absent'}`);
} else {
  const sameUrl = preview.WP_NETWORK_OS_PREVIEW_URL?.value === origin;
  if (!sameUrl) previewPatch.WP_NETWORK_OS_PREVIEW_URL = { type: 'plain_text', value: origin };
  // A secret is never read back, so it is written every time (same value; harmless).
  previewPatch.WP_NETWORK_OS_INTAKE_SECRET = { type: 'secret_text', value: secret };
  done.push(`preview url ${sameUrl ? 'present' : 'set'}`, 'preview secret set');
}
if (Object.keys(previewPatch).length) patch.preview = { env_vars: previewPatch };
// 4. Production never carries the preview link.
if (production.WP_NETWORK_OS_PREVIEW_URL) { patch.production = { env_vars: { WP_NETWORK_OS_PREVIEW_URL: null } }; done.push('production preview url removed'); }
if (Object.keys(patch).length) await cf(`/pages/projects/${PROJECT}`, { method: 'PATCH', body: JSON.stringify({ deployment_configs: patch }) });

// 5. Live on this PR's preview when the script exits.
const redeployState = patch.preview ? await redeploy(PROJECT, 'preview', branch) : 'not_needed';
done.push(`redeploy ${redeployState}`);
if (redeployState.startsWith('FAILED')) stop(1, `${NAME} env=preview ${done.join(', ')}`);
console.log(`NETWORK_OS_LINK OK env=preview ${unlink ? 'unlinked' : `linked=${origin}`} ${done.join(', ')}`);
