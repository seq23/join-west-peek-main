/**
 * Site words + photos: the editor at EDITOR_PATH on joinwestpeek.com and westpeekproductions.com.
 *
 * One editor, served on each of the two sites, editing that site's own pages: simpler than one editor
 * reaching across domains (no cross-site sign-in, and Preview is the real page on its own origin). Both
 * sites share one database per environment; every row names its site, and a session opens only the host
 * it was made on.
 *
 * Every write needs: a live session, the same Origin, the session's CSRF token, and a key that is really
 * marked on that page. Locked areas (forms, nav, footer, legal pages, ventures) are never marked, so they
 * are never shown and never accepted.
 */
import { EDITOR_PATH, PHOTO_PATH, SITE_PAGES, isPreviewHost, siteFor } from './config.mjs';
import { dbOf, drafts, draftCounts, dropDrafts, ensureSchema, history, liveOverrides, mergeDrafts, publish, publishedKeys, recordUpload, restore, saveDraft, undo } from './store.mjs';
import { authReady, csrfOk, randomToken, requestCode, sameOrigin, sessionOf, signIn, signOut, testCode, normalEmail } from './auth.mjs';
import { applyOverrides, cleanText, collectBoxes, PHOTO_SRC_RE, richTextProblem } from './rewrite.mjs';
import { checkPhoto, RIGHTS_TEXT } from './photos.mjs';
import { APP_JS, SIGN_IN_WORDS, codeScreen, doneScreen, emailScreen, historyScreen, pageScreen, pagesScreen, photoScreen, plainScreen, previewBar } from './ui.mjs';

const SECURITY = {
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'content-security-policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
};
const html = (body, status = 200, extra = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...SECURITY, ...extra } });
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...SECURITY } });
const go = (to, cookie) => { const h = new Headers({ location: to, ...SECURITY }); if (cookie) h.append('set-cookie', cookie); return new Response(null, { status: 303, headers: h }); };
const PHOTO_WORDS = {
  not_a_photo: 'That file is not a photo we can use. Use a JPEG, PNG or WebP photo.',
  has_metadata: 'That photo still carries camera details. Pick it again here so this page can clean it.',
  too_big: 'That photo is too large. Pick it again here so this page can shrink it.',
  too_large_side: 'That photo is too large. Pick it again here so this page can shrink it.',
  no_alt: 'Describe the photo in a few words first.',
  no_rights: 'Tick the box to confirm you may use this photo.',
  no_store: 'Photos cannot be saved right now. Nothing was changed. Try again later.'
};

async function readBoxes(env, url, page) {
  const res = await env.ASSETS.fetch(new Request(new URL(page.path, url.origin)));
  if (!res.ok) return null;
  return collectBoxes(res);
}

/** The page's boxes with what each shows now, plus the changes whose box is gone (drift). */
async function pageState(env, url, site, page) {
  const db = dbOf(env);
  const boxes = await readBoxes(env, url, page);
  if (!boxes) return null;
  const live = await liveOverrides(db, site, page.path);
  const pending = await drafts(db, site, page.path);
  const keys = new Set(boxes.map((b) => b.key));
  for (const b of boxes) {
    const d = pending[b.key];
    const v = d ? d.value : live.overrides[b.key];
    b.pending = Boolean(d);
    b.changed = v !== undefined && v !== null;
    if (b.kind === 'text' && typeof v === 'string') b.currentText = v;
    if (b.kind === 'img' && v && typeof v === 'object') { b.src = v.src; b.alt = v.alt; }
  }
  const merged = mergeDrafts(live.overrides, pending);
  const drift = Object.entries(merged).filter(([k]) => !keys.has(k)).map(([key, value]) => ({ key, value }));
  return { boxes, live, pending, drift };
}

export async function handleEditor(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const site = siteFor(url, env);
  if (!site) return env.ASSETS.fetch(request);
  const sub = url.pathname.slice(EDITOR_PATH.length).replace(/\/+$/, '') || '/';
  const method = request.method;

  if (sub === '/app.js' && method === 'GET') return new Response(APP_JS, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  // Read by scripts/validate_site_words.mjs: the keys with a published change (names only, no words).
  if (sub === '/published-keys' && method === 'GET') {
    if (!dbOf(env)) return json({ editor: 'site-words', site, ready: false }, 503);
    try { await ensureSchema(dbOf(env)); return json({ editor: 'site-words', site, ready: true, keys: await publishedKeys(dbOf(env), site) }); } catch { return json({ editor: 'site-words', site, ready: false }, 503); }
  }
  if (!authReady(env)) return html(plainScreen({ site, title: 'Not set up yet', line: 'The editor is not switched on for this site yet. Nothing can be changed here.' }), 503);
  const db = dbOf(env);
  await ensureSchema(db);

  if (sub === '/test-code' && method === 'GET') {
    if (!isPreviewHost(url.hostname, env)) return new Response('Not found', { status: 404 });
    const code = await testCode(env, request);
    return code ? json({ code }) : new Response('Not found', { status: 404 });
  }

  if (method === 'POST' && !sameOrigin(request)) return html(plainScreen({ site, title: 'Refused', line: 'That request did not come from this page. Nothing was changed.' }), 403);

  // ---- signed out
  if (sub === '/code' && method === 'POST') {
    const form = await request.formData();
    const email = normalEmail(form.get('email'));
    if (!email.includes('@')) return html(emailScreen({ site, message: 'Type your email address.' }), 400);
    const r = await requestCode(env, request, { email, site });
    // The mail goes after the reply, so an address that may edit answers as fast as one that may not.
    if (typeof context.waitUntil === 'function') context.waitUntil(r.done); else await r.done;
    const out = r.reply === 'too_many' ? html(emailScreen({ site, message: SIGN_IN_WORDS.too_many }), 429) : html(codeScreen({ site, email }));
    if (r.cookie) out.headers.append('set-cookie', r.cookie);
    return out;
  }
  if (sub === '/sign-in' && method === 'POST') {
    const form = await request.formData();
    const email = normalEmail(form.get('email'));
    const r = await signIn(env, request, { email, code: form.get('code'), site });
    if (!r.ok) return html(codeScreen({ site, email, message: SIGN_IN_WORDS[r.error] || SIGN_IN_WORDS.code_wrong }), r.error === 'too_many' ? 429 : 401);
    return go(EDITOR_PATH, r.cookie);
  }

  const session = await sessionOf(env, request, site);
  if (!session) {
    if (method !== 'GET') return json({ ok: false, error: 'signed_out', message: 'You are signed out. Nothing was changed.' }, 401);
    if (sub === '/') return html(emailScreen({ site }));
    return go(EDITOR_PATH);
  }

  const pages = SITE_PAGES[site];
  const pageOf = (p) => pages.find((x) => x.path === p) || null;

  if (method === 'GET') {
    if (sub === '/') return html(pagesScreen({ site, session, pages, waiting: await draftCounts(db, site) }));
    const page = pageOf(url.searchParams.get('p'));
    if (!page) return go(EDITOR_PATH);
    if (sub === '/page') {
      const st = await pageState(env, url, site, page);
      if (!st) return html(plainScreen({ site, title: 'Page not found', line: 'This page could not be read. Nothing was changed.' }), 502);
      const message = { saved: 'Saved. Not live yet: press Preview, then Publish.', photo: 'Photo saved. Not live yet: press Preview, then Publish.', discarded: 'The changes that were not live are gone.', nothing: 'No box was changed.', brackets: 'A box with a link or bold words was NOT saved: keep each [ and ] pair, with words inside, and no new words before the first one. Every other box was saved.' }[url.searchParams.get('m')] || '';
      return html(pageScreen({ site, session, page, boxes: st.boxes, drift: st.drift, waitingCount: Object.keys(st.pending).length, liveCount: st.live.versionId ? 1 : 0, message }));
    }
    if (sub === '/preview') {
      const res = await env.ASSETS.fetch(new Request(new URL(page.path, url.origin)));
      const live = await liveOverrides(db, site, page.path);
      const out = applyOverrides(res, mergeDrafts(live.overrides, await drafts(db, site, page.path)), { preview: previewBar({ session, page }) });
      const h = new Headers(out.headers);
      for (const [k, v] of Object.entries(SECURITY)) if (k !== 'content-security-policy') h.set(k, v);
      h.delete('etag');
      return new Response(out.body, { status: res.status, headers: h });
    }
    if (sub === '/done') return html(doneScreen({ site, session, page, what: url.searchParams.get('w'), changed: Number(url.searchParams.get('n')) || 0 }));
    if (sub === '/history') {
      const live = await liveOverrides(db, site, page.path);
      return html(historyScreen({ site, session, page, rows: await history(db, site, page.path), liveId: live.versionId }));
    }
    if (sub === '/photo') {
      const st = await pageState(env, url, site, page);
      const box = st?.boxes.find((b) => b.kind === 'img' && b.key === url.searchParams.get('k'));
      if (!box) return go(`${EDITOR_PATH}/page?p=${encodeURIComponent(page.path)}`);
      return html(photoScreen({ site, session, page, box }));
    }
    return go(EDITOR_PATH);
  }

  if (method !== 'POST') return new Response('Method not allowed', { status: 405, headers: SECURITY });
  const form = await request.formData();
  const wantsJson = (request.headers.get('accept') || '').includes('application/json');
  if (!csrfOk(request, session, form.get('csrf'))) return wantsJson ? json({ ok: false, error: 'csrf', message: 'This page is out of date. Reload it and try again. Nothing was changed.' }, 403) : html(plainScreen({ site, title: 'Refused', line: 'This page is out of date. Reload it and try again. Nothing was changed.' }), 403);

  if (sub === '/sign-out') return go(EDITOR_PATH, await signOut(env, request));
  const page = pageOf(String(form.get('p') || ''));
  if (!page) return html(plainScreen({ site, title: 'Refused', line: 'That page cannot be edited here. Nothing was changed.' }), 400);
  const back = (m) => go(`${EDITOR_PATH}/page?p=${encodeURIComponent(page.path)}${m ? `&m=${m}` : ''}`);
  const by = session.email;

  if (sub === '/save') {
    const st = await pageState(env, url, site, page);
    if (!st) return html(plainScreen({ site, title: 'Page not found', line: 'This page could not be read. Nothing was changed.' }), 502);
    const textKeys = new Set(st.boxes.filter((b) => b.kind === 'text').map((b) => b.key));
    const richBox = new Map(st.boxes.filter((b) => b.rich !== undefined).map((b) => [b.key, b]));
    const changes = [];
    let refused = 0;
    for (const [name, value] of form.entries()) {
      let m = /^t\.(.+)$/.exec(name);
      if (m) {
        if (!textKeys.has(m[1])) return html(plainScreen({ site, title: 'This page changed', line: 'This page changed while you were editing. Reload it and try again. Nothing was changed.' }), 409);
        const before = cleanText(form.get(`o.${m[1]}`));
        const text = cleanText(value);
        if (text === before) continue;
        // A link or bold part must keep its brackets; words that cannot go anywhere are refused, not lost silently.
        if (richBox.has(m[1]) && richTextProblem(text, richBox.get(m[1]))) { refused += 1; continue; }
        changes.push({ key: m[1], value: text });
        continue;
      }
      m = /^reset\.(.+)$/.exec(name);
      if (m) {
        if (!textKeys.has(m[1])) return html(plainScreen({ site, title: 'This page changed', line: 'This page changed while you were editing. Reload it and try again. Nothing was changed.' }), 409);
        changes.push({ key: m[1], value: null });
      }
    }
    const resets = new Set(changes.filter((c) => c.value === null).map((c) => c.key));
    for (const c of changes) {
      if (c.value !== null && resets.has(c.key)) continue;
      await saveDraft(db, { site, page: page.path, key: c.key, kind: 'text', value: c.value, by });
    }
    if (form.get('then') === 'preview' && !refused) return go(`${EDITOR_PATH}/preview?p=${encodeURIComponent(page.path)}`);
    return back(refused ? 'brackets' : changes.length ? 'saved' : 'nothing');
  }
  if (sub === '/photo') {
    const st = await pageState(env, url, site, page);
    const key = String(form.get('k') || '');
    const box = st?.boxes.find((b) => b.kind === 'img' && b.key === key);
    if (!box) return html(plainScreen({ site, title: 'Refused', line: 'That photo cannot be changed here. Nothing was changed.' }), 400);
    const fail = (error, status = 400) => (wantsJson ? json({ ok: false, error, message: PHOTO_WORDS[error] }, status) : html(photoScreen({ site, session, page, box, message: PHOTO_WORDS[error] }), status));
    const alt = cleanText(form.get('alt')).slice(0, 300);
    if (!alt) return fail('no_alt');
    if (form.get('rights') !== 'yes') return fail('no_rights');
    const file = form.get('file');
    if (!file || typeof file.arrayBuffer !== 'function') return fail('not_a_photo');
    if (Number(file.size) > 4 * 1024 * 1024) return fail('too_big', 413);
    const bytes = await file.arrayBuffer();
    const check = checkPhoto(bytes);
    if (!check.ok) return fail(check.error, check.error === 'too_big' ? 413 : 400);
    const bucket = env.SITE_WORDS_PHOTOS;
    if (!bucket || typeof bucket.put !== 'function') return fail('no_store', 503);
    const id = randomToken(18);
    const r2Key = `photos/${site}/${id}.${check.ext}`;
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
    try {
      await bucket.put(r2Key, bytes, { httpMetadata: { contentType: check.mime, cacheControl: 'public, max-age=31536000, immutable' } });
    } catch { return fail('no_store', 503); }
    const src = `${PHOTO_PATH}/${id}.${check.ext}`;
    if (!PHOTO_SRC_RE.test(src)) return fail('no_store', 500);
    await recordUpload(db, { id, site, page: page.path, key, r2Key, mime: check.mime, bytes: bytes.byteLength, width: check.width, height: check.height, sha256: sha, alt, rightsText: RIGHTS_TEXT, by, at: Date.now() });
    await saveDraft(db, { site, page: page.path, key, kind: 'img', value: { src, alt, upload: id }, by });
    const next = `${EDITOR_PATH}/page?p=${encodeURIComponent(page.path)}&m=photo`;
    return wantsJson ? json({ ok: true, next }) : go(next);
  }
  if (sub === '/publish') {
    const r = await publish(db, { site, page: page.path, by });
    return go(`${EDITOR_PATH}/done?p=${encodeURIComponent(page.path)}&w=${r.changed.length ? 'publish' : 'none'}&n=${r.changed.length}`);
  }
  if (sub === '/undo') {
    const r = await undo(db, { site, page: page.path, by });
    return go(`${EDITOR_PATH}/done?p=${encodeURIComponent(page.path)}&w=${r.nothing ? 'none' : 'undo'}`);
  }
  if (sub === '/restore') {
    const r = await restore(db, { site, page: page.path, versionId: Number(form.get('v')), by });
    if (r.missing) return html(plainScreen({ site, title: 'Not found', line: 'That version is not on this page. Nothing was changed.' }), 404);
    return go(`${EDITOR_PATH}/done?p=${encodeURIComponent(page.path)}&w=restore`);
  }
  if (sub === '/discard') { await dropDrafts(db, site, page.path); return back('discarded'); }
  return new Response('Not found', { status: 404, headers: SECURITY });
}
