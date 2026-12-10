/**
 * Photos replaced in the site words editor, served from R2 (SITE_WORDS_PHOTOS). Only names the editor
 * makes (random id + .webp/.jpg/.png), only on the two edited sites, only this site's own photos; served
 * with the type the upload check read from the file itself, never sniffed or guessed.
 */
import { siteFor } from '../_lib/site-words/config.mjs';

const NAME = /^([A-Za-z0-9_-]{16,64})\.(webp|jpg|png)$/;
const TYPE = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' };

export async function onRequestGet({ request, env, params }) {
  const url = new URL(request.url);
  const site = siteFor(url, env);
  const m = NAME.exec(String(params.name || ''));
  const bucket = env.SITE_WORDS_PHOTOS;
  if (!site || !m || !bucket || typeof bucket.get !== 'function') return new Response('Not found', { status: 404 });
  let obj = null;
  try { obj = await bucket.get(`photos/${site}/${m[1]}.${m[2]}`); } catch { return new Response('Photo store unavailable', { status: 503, headers: { 'cache-control': 'no-store' } }); }
  if (!obj) return new Response('Not found', { status: 404 });
  return new Response(obj.body, {
    headers: {
      'content-type': TYPE[m[2]],
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'",
      etag: obj.httpEtag || ''
    }
  });
}
