/**
 * Site words + photos: lays the published words and photos over the static pages of joinwestpeek.com
 * and westpeekproductions.com as they are served (functions/_lib/site-words). Every other request,
 * every ventures request and every unlisted page passes straight through untouched.
 *
 * If the store cannot be read, the page is served exactly as built (never half-changed) and the
 * failure is logged. The page's validators (ETag, Last-Modified) are dropped and the request's
 * conditional headers ignored, so a browser never keeps an older version of the words with a 304.
 */
import { siteFor, pageFor } from './_lib/site-words/config.mjs';
import { dbOf, liveOverrides } from './_lib/site-words/store.mjs';
import { applyOverrides } from './_lib/site-words/rewrite.mjs';

export async function onRequest(context) {
  const { request, env, next } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD') return next();
  const url = new URL(request.url);
  const site = siteFor(url, env);
  const page = site ? pageFor(site, url.pathname) : null;
  if (!page) return next();
  const plain = new Request(request);
  plain.headers.delete('if-none-match');
  plain.headers.delete('if-modified-since');
  const res = await next(plain);
  if (res.status !== 200 || !(res.headers.get('content-type') || '').includes('text/html')) return res;
  const headers = new Headers(res.headers);
  headers.delete('etag');
  headers.delete('last-modified');
  const db = dbOf(env);
  let overrides = {};
  if (db) {
    try { overrides = (await liveOverrides(db, site, page.path)).overrides; } catch (err) {
      // No table yet means nothing was ever published; anything else is an outage worth a log line.
      if (!/no such table/i.test(String(err))) console.error(`site-words: live read failed site=${site} page=${page.path}`, String(err).slice(0, 160));
    }
  }
  const out = applyOverrides(new Response(res.body, { status: res.status, headers }), overrides);
  return out;
}
