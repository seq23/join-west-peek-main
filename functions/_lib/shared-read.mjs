/**
 * One visitor reads for everyone. Network OS reads a Google Sheet, and Google allows only so many reads
 * a minute for the whole site: a burst on a cold wall used them all up, and saving a goal failed with it
 * (28 Dec 2026). So a kept copy is served from the edge, and when a new one is needed ONE request claims
 * the read while the rest wait briefly for its copy. A refused read leaves a short marker, and the last
 * good copy (up to lastMs) stands in.
 *
 * Under freshMs the copy is served as is. Under easyMs it is served while the claiming request refreshes
 * it. Older than that it is read first. The cache is per Cloudflare location, so each location reads once.
 */

const CLAIM_MS = 6_000; // longer than the 5 s a read is given (network-os.mjs TIMEOUT_MS)
const REFUSED_MS = 5_000; // nothing kept and the read just failed: answer "unread" without asking again
const RETRY_MS = 10_000; // a kept copy whose refresh failed: leave the sheet alone this long
const POLL_MS = 500;
const POLLS = 12;

// Claims made by this isolate. A time, never a promise: a Worker cannot await another request's read.
const claimed = new Map();

export function edgeCache() {
  try { return globalThis.caches && globalThis.caches.default ? globalThis.caches.default : null; } catch { return null; }
}

async function readJson(cache, key) {
  try {
    const hit = await cache.match(key);
    return hit ? await hit.json() : null;
  } catch { return null; }
}
async function putJson(cache, key, body, ms) {
  try {
    await cache.put(key, new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${Math.ceil(ms / 1000)}` }
    }));
  } catch { /* not kept: the next visitor reads */ }
}

async function copy(cache, key) {
  const kept = await readJson(cache, key);
  return kept && Number.isFinite(kept.read_at) && Number.isFinite(kept.next_at) && kept.value !== null && kept.value !== undefined ? kept : null;
}

const markKey = (key) => `${key}-mark`;
const setMark = (cache, key, state, ms) => putJson(cache, markKey(key), { state, until: Date.now() + ms }, Math.max(ms, 1000));
async function mark(cache, key) {
  const seen = await readJson(cache, markKey(key));
  return seen && seen.until > Date.now() ? seen.state : null;
}

async function claim(cache, key) {
  const held = () => (claimed.get(key) || 0) > Date.now();
  if (held()) return false;
  const seen = await mark(cache, key);
  // Checked again after the await, and taken with no await between, so one request in this isolate wins.
  if (seen || held()) return false;
  claimed.set(key, Date.now() + CLAIM_MS);
  await setMark(cache, key, 'reading', CLAIM_MS);
  return true;
}

/** Make the next visitor read again. The copy stays, so it can still stand in if that read is refused. */
export async function expireCopy(key, freshMs) {
  const cache = edgeCache();
  if (!cache) return false;
  const kept = await copy(cache, key);
  if (!kept) return false;
  await putJson(cache, key, { value: kept.value, read_at: Math.min(kept.read_at, Date.now() - freshMs), next_at: 0 }, 15 * 60_000);
  return true;
}

/** `read` answers the value, or null when it could not be read. So does this. */
export async function sharedRead({ key, read, freshMs, lastMs, easyMs = freshMs, waitUntil }) {
  const cache = edgeCache();
  if (!cache) return read();
  const now = Date.now();
  const kept = await copy(cache, key);
  const age = kept ? now - kept.read_at : Infinity;
  const usable = () => (age < lastMs ? kept.value : null);
  if (age < lastMs && now < kept.next_at) return kept.value;

  if (await claim(cache, key)) {
    // Someone may have finished a read between our look at the copy and winning the claim.
    const latest = await copy(cache, key);
    if (latest && latest.read_at > (kept ? kept.read_at : 0) && Date.now() < latest.next_at) {
      claimed.delete(key);
      await setMark(cache, key, 'done', 0);
      return latest.value;
    }
    const refresh = async () => {
      try {
        const value = await read().catch(() => null);
        if (value !== null) {
          await putJson(cache, key, { value, read_at: Date.now(), next_at: Date.now() + freshMs }, lastMs);
          await setMark(cache, key, 'done', 0);
        } else {
          if (kept) await putJson(cache, key, { ...kept, next_at: Date.now() + RETRY_MS }, lastMs);
          await setMark(cache, key, 'refused', REFUSED_MS);
        }
        return value;
      } finally {
        claimed.delete(key);
      }
    };
    const job = refresh();
    if (age < easyMs) {
      if (waitUntil) waitUntil(job.catch(() => null)); else await job;
      return kept.value;
    }
    return (await job) ?? usable();
  }

  // Someone else is reading, or a read was just refused.
  if (age < easyMs) return kept.value;
  for (let i = 0; i < POLLS && (await mark(cache, key)) !== 'refused'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const next = await copy(cache, key);
    if (next && next.read_at > (kept ? kept.read_at : 0)) return next.value;
  }
  return usable();
}
