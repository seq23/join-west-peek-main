/**
 * GET /api/member-count: the live number on the homepage Join button (Scooter, 1 Dec 2026: "The Join
 * button should read 'Join the other X community members' with a live count that goes up every time
 * someone joins. Use the real number.").
 *
 * The number is Network OS's own count of the network list (GET /api/intake/member-count, the
 * contract in functions/_lib/network-os.mjs), read server to server with the site-form door's secret.
 * Kept for 60 seconds at the edge so a busy homepage does not hit Network OS (and its sheet) on every
 * view; a new member shows within a minute. Only a whole number between 1 and 10,000,000 passes;
 * anything else, Network OS not configured, or not answering is 503 { ok:false } and the button keeps
 * its plain label ("Join West Peek"): never a made-up or stale-looking number.
 */
import { siteForHost } from './lead.js';
import { fetchMemberCount } from '../_lib/network-os.mjs';

const TTL_SECONDS = 60;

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

function edgeCache() {
  try { return globalThis.caches && globalThis.caches.default ? globalThis.caches.default : null; } catch { return null; }
}

/** Clear the edge-cached count after a successful community join so the next load sees the new total. */
export async function invalidateMemberCountCache(hostname) {
  const cache = edgeCache();
  if (!cache || typeof cache.delete !== 'function') return false;
  try { return Boolean(await cache.delete(memberCountCacheKey(hostname))); } catch { return false; }
}

export async function onRequestGet({ request, env }) {
  const host = new URL(request.url).hostname;
  if (siteForHost(host) !== 'community') return json({ ok: false, error: 'not_found' }, 404);
  const cacheKey = memberCountCacheKey(host);
  const cache = edgeCache();
  if (cache) {
    const hit = await cache.match(cacheKey).catch(() => null);
    if (hit) return new Response(hit.body, hit);
  }
  const got = await fetchMemberCount(env || {});
  const count = got.state === 'ok' ? validCount(got.data.count) : null;
  if (count === null) {
    console.error(`member count${got.state === 'not_configured' ? ' NAMED_STOP=NETWORK_OS_INTAKE_NOT_CONFIGURED' : ''}`, JSON.stringify({ state: got.state, status: got.status, bad_count: got.state === 'ok' }));
    return json({ ok: false, error: 'count_unavailable' }, 503);
  }
  const res = json({ ok: true, count }, 200, TTL_SECONDS);
  if (cache) await cache.put(cacheKey, res.clone()).catch(() => {});
  return res;
}
