/**
 * GET /api/member-count: the live number on the homepage Join button (Scooter, 1 Dec 2026: "The Join
 * button should read 'Join the other X community members' with a live count that goes up every time
 * someone joins. Use the real number.").
 *
 * The number is Network OS's own count of the network list (GET /api/intake/member-count, the
 * contract in functions/_lib/network-os.mjs), read server to server with the site-form door's secret.
 * Kept for 60 seconds at the edge so a busy homepage does not hit Network OS (and its sheet) on every
 * view; a new member shows within a minute. Only a whole number between 1 and 10,000,000 passes;
 * anything else, Network OS not configured, or not answering is never a number of our own making. When a
 * read is refused, the last good count stands in for up to 15 minutes (Google allows only so many sheet
 * reads a minute, 28 Dec 2026); with none kept it is 503 { ok:false } and the button keeps its plain
 * label ("Join West Peek"). One visitor reads for everyone (_lib/shared-read.mjs).
 */
import { siteForHost, asksPreviewData, previewReadEnv } from './lead.js';
import { fetchMemberCount } from '../_lib/network-os.mjs';
import { expireCopy, sharedRead } from '../_lib/shared-read.mjs';

const TTL_SECONDS = 60;
const LAST_MS = 15 * 60_000;

/** Per-host edge cache key so previews and production never share a cached count. */
export function memberCountCacheKey(hostname) {
  const host = String(hostname || 'joinwestpeek.com').trim().toLowerCase() || 'joinwestpeek.com';
  return `https://${host}/__member-count`;
}

function json(body, status, cacheSeconds = 0) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': cacheSeconds ? `public, max-age=${cacheSeconds}` : 'no-store'
    }
  });
}

/** A count the page may show, or null. */
export function validCount(value) {
  const n = typeof value === 'number' ? value : (typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN);
  return Number.isInteger(n) && n >= 1 && n <= 10_000_000 ? n : null;
}

/** After a community join: the next load reads the new total. The old one is kept only to stand in. */
export async function invalidateMemberCountCache(hostname) {
  return expireCopy(memberCountCacheKey(hostname), TTL_SECONDS * 1000);
}

/** Network OS's count now, or null when it cannot be shown. */
async function readCount(env) {
  const got = await fetchMemberCount(env || {});
  const count = got.state === 'ok' ? validCount(got.data.count) : null;
  if (count === null) console.error(`member count${got.state === 'not_configured' ? ' NAMED_STOP=NETWORK_OS_INTAKE_NOT_CONFIGURED' : ''}`, JSON.stringify({ state: got.state, status: got.status, bad_count: got.state === 'ok' }));
  return count;
}

export async function onRequestGet({ request, env }) {
  const host = new URL(request.url).hostname;
  if (siteForHost(host) !== 'community') return json({ ok: false, error: 'not_found' }, 404);
  // A test run on a preview reads the preview's own count, never through the copy kept for visitors.
  const testView = asksPreviewData(request);
  const count = testView
    ? await readCount(env)
    : await sharedRead({ key: memberCountCacheKey(host), read: () => readCount(previewReadEnv(env, request)), freshMs: TTL_SECONDS * 1000, lastMs: LAST_MS });
  if (count === null) return json({ ok: false, error: 'count_unavailable' }, 503);
  return json({ ok: true, count }, 200, testView ? 0 : TTL_SECONDS);
}
