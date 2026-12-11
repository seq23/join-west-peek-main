#!/usr/bin/env node
/**
 * test:site-words — the site words + photos editor, hostile.
 *
 *   node scripts/test_site_words.mjs            # unit cases + the real runtime (wrangler pages dev)
 *   node scripts/test_site_words.mjs --e2e      # also the browser journey (scripts/e2e_site_words.mjs)
 *
 * Part A runs the modules in Node (codes, sessions, limits, photo checks, marks, outages) on a real
 * SQLite standing in for D1. Part B builds nothing: it serves dist/community and dist/productions with
 * wrangler pages dev (the Workers runtime, real HTMLRewriter, local D1 and R2) and drives the editor
 * over HTTP the way a phone or an attacker would. Needs `npm run build` first.
 */
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { fakeD1 } from './lib/fake_d1.mjs';
import { checkPhoto, MAX_PHOTO_BYTES } from '../functions/_lib/site-words/photos.mjs';
import { pageProblems, candidates } from './lib/site_words_scan.mjs';
import { siteOf, isPreviewHost, pagePath } from '../functions/_lib/site-words/config.mjs';
import { routesFor } from './lib/routes.mjs';
import { richCandidates, richProblem, rewordedKeys } from './lib/site_words_scan.mjs';
import { richSegments, richTextProblem } from '../functions/_lib/site-words/rewrite.mjs';
import { incidentsFor, healthyFor, alarmEmail, fixedEmail } from '../functions/_lib/lead-delivery.mjs';
import * as auth from '../functions/_lib/site-words/auth.mjs';
import * as store from '../functions/_lib/site-words/store.mjs';
import { onRequest as middleware } from '../functions/_middleware.js';
import { handleEditor } from '../functions/_lib/site-words/editor.mjs';

let cases = 0;
const failures = [];
function check(name, cond, detail = '') { cases += 1; if (!cond) failures.push(`${name}${detail ? ` - ${detail}` : ''}`); }

/* ------------------------------------------------------------------ test images */
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
/** A real, decodable PNG (solid colour), optionally with an EXIF chunk. */
export function makePng(w = 40, h = 30, { exif = false, rgb = [200, 60, 40] } = {}) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...(exif ? [chunk('eXIf', Buffer.from('MM\0*GPS'))] : []), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function makeJpeg({ exif = false, w = 100, h = 80 } = {}) {
  const seg = (m, body) => { const l = Buffer.alloc(2); l.writeUInt16BE(body.length + 2); return Buffer.concat([Buffer.from([0xff, m]), l, body]); };
  const sof = Buffer.from([8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')), ...(exif ? [seg(0xe1, Buffer.from('Exif\0\0MM\0*GPSLatitude', 'latin1'))] : []), seg(0xc0, sof), seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([0, 0xff, 0xd9])]);
}
function makeWebpX({ exif = false, w = 300, h = 200 } = {}) {
  const vp8x = Buffer.alloc(10); vp8x[0] = exif ? 0x08 : 0; vp8x.writeUIntLE(w - 1, 4, 3); vp8x.writeUIntLE(h - 1, 7, 3);
  const c = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32LE(d.length); return Buffer.concat([Buffer.from(t, 'latin1'), l, d, d.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]); };
  const body = Buffer.concat([Buffer.from('WEBP'), c('VP8X', vp8x), ...(exif ? [c('EXIF', Buffer.from('MM\0*'))] : [])]);
  const head = Buffer.alloc(8); head.write('RIFF'); head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

/* ------------------------------------------------------------------ Part A: modules */
async function partA() {
  // Photos: the file's own bytes decide, never its name or type.
  check('a real PNG passes', checkPhoto(makePng()).ok && checkPhoto(makePng()).mime === 'image/png');
  check('a real JPEG passes with its size read', checkPhoto(makeJpeg()).ok && checkPhoto(makeJpeg()).width === 100);
  check('a WebP passes with its size read', checkPhoto(makeWebpX()).ok && checkPhoto(makeWebpX()).height === 200);
  check('a PNG still carrying EXIF is refused', checkPhoto(makePng(4, 4, { exif: true })).error === 'has_metadata');
  check('a JPEG still carrying EXIF/GPS is refused', checkPhoto(makeJpeg({ exif: true })).error === 'has_metadata');
  check('a WebP still carrying EXIF is refused', checkPhoto(makeWebpX({ exif: true })).error === 'has_metadata');
  check('an SVG is refused', checkPhoto(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')).error === 'not_a_photo');
  check('HTML posing as a photo is refused', checkPhoto(Buffer.from('<!doctype html><script>alert(1)</script>')).error === 'not_a_photo');
  check('a photo over the size cap is refused', checkPhoto(Buffer.concat([makePng(), Buffer.alloc(MAX_PHOTO_BYTES)])).error === 'too_big');
  check('a photo whose longest side is over 2000 px is refused', checkPhoto(makePng(2001, 1)).error === 'too_large_side');
  check('a 2000 px photo passes (the boundary)', checkPhoto(makePng(2000, 1)).ok);

  // Marks: structure only.
  check('a mark holding markup fails the check', pageProblems('<p data-edit="index.a">Hi <a href="/">x</a></p>', { base: 'index' }).some((p) => /text only/.test(p)));
  check('a mark inside a form fails the check', pageProblems('<form><label data-edit="index.a">Name</label></form><p data-edit="index.b">ok</p>', { base: 'index' }).some((p) => /locked area/.test(p)));
  check('a mark on a locked page fails the check', pageProblems('<p data-edit="privacy.a">We keep</p>', { base: 'privacy', locked: true }).length === 1);
  check('a key used twice fails the check', pageProblems('<p data-edit="index.a">x</p><p data-edit="index.a">y</p>', { base: 'index' }).some((p) => /same key/.test(p)));
  check('a title and its share copy may share a key', pageProblems('<title data-edit="index.title">T</title><meta property="og:title" data-edit="index.title" content="T"><p data-edit="index.b">x</p>', { base: 'index' }).length === 0);
  check('the key script never marks inside nav, footer or a form', candidates('<nav><a href="/">Home</a></nav><form><button>Send</button></form><footer><p>Foot</p></footer><p>Body words</p>', 'index').length === 1);
  check('the key script never marks a logo or a script-filled list', candidates('<img src="/assets/img/logo.png" alt="Logo"><ol aria-live="polite"><li>Loading</li></ol><h2>Title</h2>', 'index').length === 1);

  // Hosts.
  check('ventures is never edited', siteOf('westpeek.ventures') === null && siteOf('west-peek-ventures.pages.dev') === null && siteOf('x.west-peek-ventures.pages.dev') === null);
  check('both sites are edited', siteOf('joinwestpeek.com') === 'community' && siteOf('www.westpeekproductions.com') === 'productions');
  const ON = { EDITOR_TEST_ON: 'on' };
  check('production hosts are not previews', !isPreviewHost('joinwestpeek.com', ON) && !isPreviewHost('west-peek-community.pages.dev', ON) && !isPreviewHost('westpeekproductions.com', ON) && isPreviewHost('site-words.west-peek-community.pages.dev', ON));
  check('a production deploy\'s own <hash>.pages.dev address is not a preview (no EDITOR_TEST_ON)', !isPreviewHost('3f2a91c0.west-peek-community.pages.dev', {}) && !isPreviewHost('3f2a91c0.west-peek-productions.pages.dev', { EDITOR_TEST_ON: 'off' }) && !isPreviewHost('3f2a91c0.west-peek-community.pages.dev'));

  // Routes: Functions run only where needed; ventures and every unlisted page stay static.
  const rc = routesFor('community'); const rv = routesFor('ventures'); const rp = routesFor('productions');
  check('ventures runs Functions on no page (only the function routes)', !rv.include.includes('/*') && !rv.include.includes('/') && rv.include.includes('/api/lead') && rv.include.every((r) => !r.endsWith('.html')));
  check('the edited sites run Functions only on listed pages, never every route or a locked page', !rc.include.includes('/*') && rc.include.includes('/') && rc.include.includes('/about') && rc.include.includes('/about.html') && !rc.include.includes('/privacy') && !rc.include.includes('/update.html') && rp.include.includes('/work') && !rp.include.includes('/privacy'));
  check('the editor, photos and every existing function route still run', ['/edit-7k3q', '/edit-7k3q/*', '/site-photos/*', '/api/lead', '/api/email-code', '/f/*', '/update', '/form-page', '/portal/*', '/dashboard/*'].every((r) => rc.include.includes(r) && rp.include.includes(r)));
  check('routes stay inside the Pages limit of 100 rules', [rc, rv, rp].every((r) => r.include.length + r.exclude.length <= 100));

  // Rich boxes: a paragraph with a link or bold words is one box; brackets keep the parts.
  const rcand = richCandidates('<p>Read <a data-edit="index.this" href="/x" class="k">this</a> now.</p><p class="wpc-breadcrumb"><a href="/">Home</a> / About</p><li><em>(Ours <a href="/p">here</a>.)</em></li>', 'index');
  check('the key script makes one rich box per mixed paragraph, link kept, old mark moved, breadcrumbs and nesting skipped', rcand.length === 1 && rcand[0].html === '<p data-edit="index.read-this-now" data-edit-rich="1"><span data-edit-part>Read </span><a href="/x" class="k" data-edit-part>this</a><span data-edit-part> now.</span></p>', JSON.stringify(rcand));
  check('a rich box with words outside its parts fails the check', /outside them/.test(richProblem('Read <a data-edit-part href="/x">this</a>', 1) || ''));
  check('a rich box whose count is wrong fails the check', /holds 1/.test(richProblem('<span data-edit-part>Read </span><a data-edit-part href="/x">this</a>', 2) || ''));
  check('a sound rich box passes the check', richProblem('<span data-edit-part>Read </span><a href="/x" data-edit-part>this</a>', 1) === null);
  const seg = richSegments('Read [that] now.', 1);
  check('brackets split into plain runs and kept parts', seg && seg.kept[0] === 'that' && seg.plain[0] === 'Read ' && seg.plain[1] === ' now.');
  check('a dropped, extra, empty or nested bracket is refused', richSegments('Read that now.', 1) === null && richSegments('[Read] [that]', 1) === null && richSegments('Read [] now', 1) === null && richSegments('Read [th[at]] now', 1) === null && richSegments('Read [that now', 1) === null);
  const leadBox = { rich: 1, parts: ['k', 'p'] };
  check('words typed before a link that opens the line are refused (nowhere to put them)', richTextProblem('Hi [Speaker count] Every', leadBox) === 'no_room' && richTextProblem('[Speaker count] Every', leadBox) === null);

  // Release check: a published box reworded in the source is named.
  check('a published box whose source words changed is named; unchanged and unpublished ones are not', JSON.stringify(rewordedKeys('<p data-edit="index.a">One</p><p data-edit="index.b">Two</p><p data-edit="index.c">Three</p>', '<p data-edit="index.a">One!</p><p data-edit="index.b">Two</p><p data-edit="index.c">3</p>', ['index.a', 'index.b'])) === '["index.a"]');

  // Alarm codes for the code email.
  check('a failed or unconfigured code email is an alarm incident, a sent one closes it', incidentsFor({ editor_code: 'failed' }).includes('editor_code_failed') && incidentsFor({ editor_code: 'not_configured' }).includes('editor_code_not_configured') && incidentsFor({ editor_code: 'ok' }).length === 0 && healthyFor({ editor_code: 'ok' }).includes('editor_code_failed') && !healthyFor({ editor_code: 'ok' }).includes('delivery_failed'));
  {
    const rec = { first_seen: 'Mon', last_seen: 'Tue', count: 2, delivered: 0, lost: 0, last_detail: 'resend 500' };
    const out = { editor_code: 'failed', host: 'joinwestpeek.com', form: 'site words editor sign-in code' };
    const formClaims = /visitor saw|Network OS|form submission|LEADS LOST/i;
    const al = alarmEmail({ code: 'editor_code_failed', record: rec, outcome: out });
    const fx = fixedEmail({ code: 'editor_code_failed', record: rec, outcome: { ...out, editor_code: 'ok' } });
    check('the code-email alarm and its "fixed" email are about signing in, never a lost visitor form', !formClaims.test(al.subject + al.text) && /sign-in/i.test(al.subject) && /edit-7k3q/.test(al.text) && !formClaims.test(fx.subject + fx.text) && /sign-in code/i.test(fx.text), al.text + '\n' + fx.text);
    check('a form alarm still names the lost visitors', /visitor saw/.test(alarmEmail({ code: 'delivery_failed', record: rec, outcome: { delivered: false, host: 'joinwestpeek.com' } }).text));
  }
  check('page paths normalise', pagePath('/about.html') === '/about' && pagePath('/about/') === '/about' && pagePath('/index.html') === '/');

  // Codes and sessions on a real SQLite.
  store.resetSchemaMemo();
  const db = fakeD1();
  const env = { SITE_WORDS_DB: db, SITE_WORDS_KEY: 'k'.repeat(40), EDITOR_ALLOWED_EMAILS: 'Allowed@Example.com, second@example.com', EDITOR_TEST_EMAIL: 'editor-test@preview.invalid', EDITOR_TEST_KEY: 't'.repeat(30), EDITOR_TEST_ON: 'on' };
  // Every request comes from one browser (its __Host-wpsw-dev token) unless a case names another.
  const req = (host, { ip = '1.1.1.1', cookie, key, dev = 'd'.repeat(40) } = {}) => { const c = [cookie, dev ? `${auth.DEVICE_COOKIE}=${dev}` : ''].filter(Boolean).join('; '); return new Request(`https://${host}/edit-7k3q`, { headers: { 'cf-connecting-ip': ip, ...(c ? { cookie: c } : {}), ...(key ? { 'x-editor-test-key': key } : {}) } }); };
  const PREV = 'site-words.west-peek-community.pages.dev';
  const PROD = 'joinwestpeek.com';
  const T0 = Date.UTC(2026, 11, 9, 15);
  const sent = await auth.requestCode(env, req(PREV), { email: 'editor-test@preview.invalid', site: 'community' }, T0);
  const stranger = await auth.requestCode(env, req(PREV, { ip: '2.2.2.2' }), { email: 'stranger@example.com', site: 'community' }, T0);
  check('an unknown address gets the same reply as an allowed one', sent.reply === 'sent' && stranger.reply === 'sent' && (await stranger.done) === 'not_allowed');
  check('no address or code is stored in the clear', !JSON.stringify((await db.prepare('SELECT * FROM sw_code').all()).results).includes('stranger@'));
  const code = await auth.testCode(env, req(PREV, { key: env.EDITOR_TEST_KEY }));
  check('the preview test code is readable with the key', /^\d{6}$/.test(code || ''));
  check('the test code is refused without the key', (await auth.testCode(env, req(PREV, { key: 'wrong'.repeat(6) }))) === null);
  check('the test code is refused on a production host', (await auth.testCode(env, req(PROD, { key: env.EDITOR_TEST_KEY }))) === null && !auth.mayEdit(env, PROD, 'editor-test@preview.invalid'));
  check('a stranger cannot sign in even with a code row', !(await auth.signIn(env, req(PREV, { ip: '2.2.2.2' }), { email: 'stranger@example.com', code: '000000', site: 'community' }, T0)).ok);
  const late = await auth.signIn(env, req(PREV), { email: 'editor-test@preview.invalid', code, site: 'community' }, T0 + 10 * 60000 + 1);
  check('a code is refused 10 minutes after it was sent', late.error === 'code_expired');
  const sent2 = await auth.requestCode(env, req(PREV), { email: 'editor-test@preview.invalid', site: 'community' }, T0 + 1000);
  const code2 = await auth.testCode(env, req(PREV, { key: env.EDITOR_TEST_KEY }));
  check('a code works within 10 minutes', sent2.reply === 'sent' && (await auth.signIn(env, req(PREV), { email: 'editor-test@preview.invalid', code: code2, site: 'community' }, T0 + 1000 + 9 * 60000)).ok);
  check('a code works once', (await auth.signIn(env, req(PREV), { email: 'editor-test@preview.invalid', code: code2, site: 'community' }, T0 + 1000 + 9 * 60000)).error === 'code_wrong');
  await auth.requestCode(env, req(PREV, { ip: '3.3.3.3' }), { email: 'editor-test@preview.invalid', site: 'community' }, T0 + 2000);
  const code3 = await auth.testCode(env, req(PREV, { key: env.EDITOR_TEST_KEY }));
  const wrong = code3 === '111111' ? '222222' : '111111';
  const tries = [];
  for (let i = 0; i < 5; i += 1) tries.push((await auth.signIn(env, req(PREV, { ip: '3.3.3.3' }), { email: 'editor-test@preview.invalid', code: wrong, site: 'community' }, T0 + 3000)).error);
  check('the fifth wrong code locks it', tries.at(-1) === 'code_locked' && tries[0] === 'code_wrong');
  check('a locked code stays locked even when right', (await auth.signIn(env, req(PREV, { ip: '3.3.3.3' }), { email: 'editor-test@preview.invalid', code: code3, site: 'community' }, T0 + 3000)).error === 'code_locked');
  // Limits: per address (allowed or not, same count), per connection.
  const perEmail = [];
  for (let i = 0; i < 6; i += 1) perEmail.push((await auth.requestCode(env, req(PREV, { ip: `9.9.9.${i}` }), { email: 'nobody@example.com', site: 'community' }, T0 + 5000 + i)).reply);
  check('the sixth code an hour for one address is refused', perEmail.slice(0, 5).every((r) => r === 'sent') && perEmail[5] === 'too_many');
  const perIp = [];
  for (let i = 0; i < 11; i += 1) perIp.push((await auth.requestCode(env, req(PREV, { ip: '8.8.8.8' }), { email: `n${i}@example.com`, site: 'community' }, T0 + 6000 + i)).reply);
  check('the eleventh code an hour from one connection is refused', perIp[9] === 'sent' && perIp[10] === 'too_many');

  // Lockout by a stranger who knows an editor's address (fresh store, so the counts are this case's own).
  {
    const db2 = fakeD1();
    const e2 = { ...env, SITE_WORDS_DB: db2 };
    const ME = 'editor-test@preview.invalid';
    const A = 'a'.repeat(40);
    const T1 = T0 + 86400000;
    const fresh = await auth.requestCode(e2, req(PREV, { dev: '' }), { email: 'x@example.com', site: 'community' }, T1);
    check('a browser with no token is given one (HttpOnly, Secure, __Host-)', /^__Host-wpsw-dev=[A-Za-z0-9_-]{32,}; Path=\/; HttpOnly; Secure; SameSite=Lax/.test(fresh.cookie || ''), fresh.cookie);
    await auth.requestCode(e2, req(PREV, { dev: A, ip: '10.0.0.1' }), { email: ME, site: 'community' }, T1);
    const codeA = await auth.testCode(e2, req(PREV, { key: e2.EDITOR_TEST_KEY }));
    const strangerAsks = [];
    for (let i = 0; i < 6; i += 1) strangerAsks.push((await auth.requestCode(e2, req(PREV, { dev: `s${i}`.padEnd(40, 'x'), ip: `11.0.0.${i}` }), { email: ME, site: 'community' }, T1 + 1000 + i)).reply);
    check('a stranger asking for the editor\'s address 6 times is not refused (each browser has its own count)', strangerAsks.every((r) => r === 'sent'));
    check('the editor\'s code cannot be typed in another browser', (await auth.signIn(e2, req(PREV, { dev: 's0'.padEnd(40, 'x'), ip: '11.0.0.0' }), { email: ME, code: codeA, site: 'community' }, T1 + 2000)).error === 'code_wrong');
    check('a browser with no token can use no code', (await auth.signIn(e2, req(PREV, { dev: '', ip: '11.0.0.9' }), { email: ME, code: codeA, site: 'community' }, T1 + 2000)).error === 'code_wrong');
    const wrongA = codeA === '111111' ? '222222' : '111111';
    for (let i = 0; i < 6; i += 1) await auth.signIn(e2, req(PREV, { dev: 's1'.padEnd(40, 'x'), ip: '11.0.0.1' }), { email: ME, code: wrongA, site: 'community' }, T1 + 3000);
    const mine = await auth.signIn(e2, req(PREV, { dev: A, ip: '10.0.0.1' }), { email: ME, code: codeA, site: 'community' }, T1 + 4000);
    check('after all that, the editor\'s own code still signs them in (not retired, not locked)', mine.ok, JSON.stringify(mine));
    // The daily caps: a stranger can use them up for new browsers, never for one that signed in before.
    for (let i = 0; i < 30; i += 1) await auth.requestCode(e2, req(PREV, { dev: `c${i}`.padEnd(40, 'y'), ip: `12.0.${Math.floor(i / 9)}.${i}` }), { email: ME, site: 'community' }, T1 + 5000 + i);
    check('a new browser is refused once the address has had 30 codes in a day', (await auth.requestCode(e2, req(PREV, { dev: 'n'.repeat(40), ip: '13.0.0.1' }), { email: ME, site: 'community' }, T1 + 6000)).reply === 'too_many');
    check('the editor\'s own browser still gets a code after a stranger used up the daily cap', (await auth.requestCode(e2, req(PREV, { dev: A, ip: '10.0.0.1' }), { email: ME, site: 'community' }, T1 + 6000)).reply === 'sent');
    for (let i = 0; i < 200; i += 1) await auth.requestCode(e2, req(PREV, { dev: `z${i}`.padEnd(40, 'z'), ip: `14.0.${Math.floor(i / 9)}.${i % 9}` }), { email: `n${i}@example.com`, site: 'community' }, T1 + 7000 + i);
    check('a new browser is refused once the site has had 200 codes in a day', (await auth.requestCode(e2, req(PREV, { dev: 'm'.repeat(40), ip: '15.0.0.1' }), { email: 'other@example.com', site: 'community' }, T1 + 8000)).reply === 'too_many');
    check('the editor\'s own browser still gets a code after a stranger used up the site cap', (await auth.requestCode(e2, req(PREV, { dev: A, ip: '10.0.0.2' }), { email: ME, site: 'community' }, T1 + 8000)).reply === 'sent');
  }

  // The reply never waits for the mail (no timing tell), and a failed code email raises the alarm.
  {
    const db3 = fakeD1();
    const reports = [];
    let hang = true;
    const mailer = { fetch: async (u, init) => {
      const path = new URL(u).pathname;
      if (path === '/report') { reports.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); }
      if (hang) return new Promise(() => {});
      return new Response('{"ok":false}', { status: 500 });
    } };
    const e3 = { SITE_WORDS_DB: db3, SITE_WORDS_KEY: 'k'.repeat(40), EDITOR_ALLOWED_EMAILS: 'allowed@example.com', FORMS_MAILER: mailer, FORMS_MAILER_SECRET: 's'.repeat(20) };
    const timer = (ms) => new Promise((r) => setTimeout(() => r('timeout'), ms));
    const fast = await Promise.race([auth.requestCode(e3, req(PROD, { dev: 'q'.repeat(40) }), { email: 'allowed@example.com', site: 'community' }, T0), timer(1500)]);
    check('an allowed address gets its reply while its mail is still being sent', fast !== 'timeout' && fast.reply === 'sent' && (await Promise.race([fast.done, timer(50)])) === 'timeout');
    hang = false;
    const failed = await auth.requestCode(e3, req(PROD, { dev: 'r'.repeat(40) }), { email: 'allowed@example.com', site: 'community' }, T0 + 1);
    check('a failed code email ends as failed, never sent', (await failed.done) === 'failed');
    check('a failed code email on production raises the editor_code_failed alarm', reports.some((r) => r.editor_code === 'failed' && r.host === PROD), JSON.stringify(reports));
    const before = reports.length;
    const onPreview = await auth.requestCode({ ...e3, EDITOR_ALLOWED_EMAILS: 'allowed@example.com', EDITOR_TEST_ON: 'on' }, req(PREV, { dev: 's'.repeat(40) }), { email: 'allowed@example.com', site: 'community' }, T0 + 2);
    check('a failed code email on a preview raises no alarm (TEST only)', (await onPreview.done) === 'failed' && reports.length === before);
    const notSet = await auth.requestCode({ ...e3, FORMS_MAILER: undefined }, req(PROD, { dev: 't'.repeat(40) }), { email: 'allowed@example.com', site: 'community' }, T0 + 3);
    check('no way to send a code ends as not_configured (an alarm incident), never sent', (await notSet.done) === 'not_configured');
    hang = true;
    const ctxWait = [];
    const ctxRes = await Promise.race([handleEditor({ request: new Request(`https://${PROD}/edit-7k3q/code`, { method: 'POST', headers: { origin: `https://${PROD}`, 'cf-connecting-ip': '16.0.0.1', cookie: `${auth.DEVICE_COOKIE}=${'u'.repeat(40)}` }, body: new URLSearchParams({ email: 'allowed@example.com' }) }), env: { ...e3, ASSETS: { fetch: async () => new Response('x') } }, waitUntil: (p) => ctxWait.push(p) }).then((r) => r), timer(1500)]);
    check('the editor hands the mail to waitUntil and answers at once', ctxRes !== 'timeout' && ctxRes.status === 200 && ctxWait.length === 1);
  }
  // Sessions.
  await auth.requestCode(env, req(PREV, { ip: '4.4.4.4' }), { email: 'editor-test@preview.invalid', site: 'community' }, T0 + 7000);
  const ok = await auth.signIn(env, req(PREV, { ip: '4.4.4.4' }), { email: 'editor-test@preview.invalid', code: await auth.testCode(env, req(PREV, { key: env.EDITOR_TEST_KEY })), site: 'community' }, T0 + 7000);
  check('the session cookie is __Host-, HttpOnly, Secure, SameSite=Lax', ok.ok && /^__Host-wpsw=/.test(ok.cookie) && /HttpOnly/.test(ok.cookie) && /Secure/.test(ok.cookie) && /SameSite=Lax/.test(ok.cookie) && /Path=\//.test(ok.cookie));
  const cookie = ok.cookie.split(';')[0];
  check('the session opens its own host', Boolean(await auth.sessionOf(env, req(PREV, { cookie }), 'community', T0 + 8000)));
  check('a preview session cookie is refused on production', (await auth.sessionOf(env, req(PROD, { cookie }), 'community', T0 + 8000)) === null);
  // The same address may edit both hosts, so only the host binding refuses this one.
  await db.prepare('INSERT INTO sw_session (id_hash, email, site, host, csrf, created_at, expires_at) VALUES (?,?,?,?,?,?,?)').bind(await auth.sha256b64('allowed-token-0123456789'), 'allowed@example.com', 'community', PREV, 'c', T0, T0 + 86400000).run();
  const allowedCookie = '__Host-wpsw=allowed-token-0123456789';
  check('an allowed editor\'s preview cookie opens the preview', Boolean(await auth.sessionOf(env, req(PREV, { cookie: allowedCookie }), 'community', T0 + 8000)));
  check('an allowed editor\'s preview cookie is refused on production', (await auth.sessionOf(env, req(PROD, { cookie: allowedCookie }), 'community', T0 + 8000)) === null);
  check('a community session is refused on productions', (await auth.sessionOf(env, req(PREV, { cookie }), 'productions', T0 + 8000)) === null);
  check('the cookie value is not stored, only its hash', !(await db.prepare('SELECT id_hash FROM sw_session').all()).results.some((r) => cookie.endsWith(r.id_hash)));
  check('a session ends after 7 days', (await auth.sessionOf(env, req(PREV, { cookie }), 'community', T0 + 7000 + 7 * 86400000 + 1)) === null);
  const envGone = { ...env, EDITOR_TEST_EMAIL: '' };
  check('an address taken off the list loses its session at once', (await auth.sessionOf(envGone, req(PREV, { cookie }), 'community', T0 + 8000)) === null);
  check('an empty allow list lets nobody in', auth.allowedEmails({}).length === 0 && !auth.mayEdit({ EDITOR_ALLOWED_EMAILS: '' }, PROD, 'allowed@example.com'));
  check('allowed addresses are read case-blind', auth.mayEdit(env, PROD, 'ALLOWED@example.com'));
  await auth.signOut(env, req(PREV, { cookie }), T0 + 9000);
  check('a signed-out cookie opens nothing', (await auth.sessionOf(env, req(PREV, { cookie }), 'community', T0 + 9500)) === null);
  check('CSRF: a write with no Origin is refused', !auth.csrfOk(new Request(`https://${PREV}/x`, { method: 'POST' }), { csrf: 'abc' }, 'abc'));
  check('CSRF: a write from another origin is refused', !auth.csrfOk(new Request(`https://${PREV}/x`, { method: 'POST', headers: { origin: 'https://evil.example' } }), { csrf: 'abc' }, 'abc'));
  check('CSRF: a wrong token is refused', !auth.csrfOk(new Request(`https://${PREV}/x`, { method: 'POST', headers: { origin: `https://${PREV}` } }), { csrf: 'abc' }, 'abd'));
  check('CSRF: same origin and the right token pass', auth.csrfOk(new Request(`https://${PREV}/x`, { method: 'POST', headers: { origin: `https://${PREV}` } }), { csrf: 'abc' }, 'abc'));
  // Mail words.
  check('a preview code email says TEST in capitals in the subject', /^TEST/.test(auth.codeMail('123456', { site: 'community', preview: true }).subject));
  check('a production code email does not say TEST', !/TEST/.test(auth.codeMail('123456', { site: 'productions', preview: false }).subject));
  // Delivery outage: the reply is the same, the delivery is "not_configured", never "sent by" anything.
  const out = await auth.requestCode({ ...env, EDITOR_ALLOWED_EMAILS: 'allowed@example.com' }, req(PREV, { ip: '5.5.5.5' }), { email: 'allowed@example.com', site: 'community' }, T0 + 10000);
  check('with no mail channel the code is not claimed as sent by any channel', out.reply === 'sent' && (await out.done) === 'not_configured');

  // Publishing, undo, restore, audit.
  const P = { site: 'community', page: '/', by: 'allowed@example.com' };
  await store.saveDraft(db, { ...P, key: 'index.integrity-first', kind: 'text', value: 'Tell the Truth' });
  check('a draft is not live', Object.keys((await store.liveOverrides(db, 'community', '/')).overrides).length === 0);
  const pub = await store.publish(db, P, T0 + 20000);
  check('publish makes the draft live and clears it', pub.changed.length === 1 && (await store.liveOverrides(db, 'community', '/')).overrides['index.integrity-first'] === 'Tell the Truth' && Object.keys(await store.drafts(db, 'community', '/')).length === 0);
  await store.saveDraft(db, { ...P, key: 'index.authentic-connection', kind: 'text', value: 'Real Connection' });
  await store.publish(db, P, T0 + 21000);
  const audit = (await db.prepare('SELECT * FROM sw_audit ORDER BY id').all()).results;
  check('the audit keeps who, when, before and after', audit.length === 2 && audit[0].by === 'allowed@example.com' && audit[0].before === null && JSON.parse(audit[0].after) === 'Tell the Truth' && Number(audit[0].at) === T0 + 20000);
  await store.undo(db, P, T0 + 22000);
  const afterUndo = (await store.liveOverrides(db, 'community', '/')).overrides;
  check('undo takes back only the last publish', afterUndo['index.integrity-first'] === 'Tell the Truth' && afterUndo['index.authentic-connection'] === undefined);
  await store.undo(db, P, T0 + 23000);
  check('undo again goes back to the original page', Object.keys((await store.liveOverrides(db, 'community', '/')).overrides).length === 0);
  check('undo at the original page does nothing', (await store.undo(db, P, T0 + 24000)).nothing === true);
  const hist = await store.history(db, 'community', '/');
  await store.restore(db, { ...P, versionId: hist.find((h) => h.action === 'publish' && h.changed === 1 && hist.indexOf(h) === hist.length - 2)?.id ?? hist.at(-2).id }, T0 + 25000);
  check('any version can be brought back', Object.keys((await store.liveOverrides(db, 'community', '/')).overrides).length === 2);
  check('a version of another page cannot be restored here', (await store.restore(db, { ...P, page: '/about', versionId: hist[0].id })).missing === true);
  check('history keeps every step', (await store.history(db, 'community', '/')).length === 5);
  check('the release check reads published keys per page', JSON.stringify(await store.publishedKeys(db, 'community')) === JSON.stringify({ '/': ['index.authentic-connection', 'index.integrity-first'] }));
  // A publish whose batch fails leaves the page as it was (never half-saved).
  await store.saveDraft(db, { ...P, key: 'index.our-history', kind: 'text', value: 'Half' });
  const before = JSON.stringify((await store.liveOverrides(db, 'community', '/')).overrides);
  let threw = false;
  try { await store.publish({ prepare: db.prepare, batch: async (list) => db.batch([...list, db.prepare('INSERT INTO no_such_table VALUES (1)')]) }, P); } catch { threw = true; }
  check('a failed publish batch changes nothing on the page', threw && JSON.stringify((await store.liveOverrides(db, 'community', '/')).overrides) === before && Object.keys(await store.drafts(db, 'community', '/')).length === 1);

  // Outages on the visitor path: the page is served exactly as built.
  const page = new Response('<p data-edit="index.a">Built words</p>', { headers: { 'content-type': 'text/html', etag: '"x"' } });
  const failingDb = { prepare: () => { throw new Error('D1 unavailable'); } };
  const errs = []; const origErr = console.error; console.error = (...a) => errs.push(a.join(' '));
  const served = await middleware({ request: new Request('https://joinwestpeek.com/', { headers: { 'if-none-match': '"x"' } }), env: { SITE_WORDS_DB: failingDb }, next: async (r) => { check('the visitor request goes on without its 304 validators', !r.headers.get('if-none-match')); return page; } });
  console.error = origErr;
  check('a store outage serves the page as built and logs it', served.status === 200 && (await served.text()) === '<p data-edit="index.a">Built words</p>' && errs.some((e) => /live read failed/.test(e)));
  check('the served page drops its ETag so no browser keeps old words', !served.headers.get('etag'));
  const ventures = await middleware({ request: new Request('https://westpeek.ventures/'), env: { SITE_WORDS_DB: failingDb }, next: async () => new Response('V') });
  check('ventures pages pass straight through', (await ventures.text()) === 'V');
  const notSet = await handleEditor({ request: new Request('https://joinwestpeek.com/edit-7k3q'), env: { SITE_WORDS_DB: db } });
  check('with no signing key the editor is "not set up" and signs nobody in', notSet.status === 503 && /not switched on/.test(await notSet.text()));
}

/* ------------------------------------------------------------------ Part B: the real runtime */
const KEY = 'k'.repeat(40);
const TEST_KEY = 'e2e-test-key-0123456789abcdef';
const TEST_EMAIL = 'editor-test@preview.invalid';
async function startPages(site, port, dir, { r2 = true } = {}) {
  const args = ['pages', 'dev', `dist/${site}`, '--port', String(port), '--inspector-port', String(port + 1000), '--ip', '127.0.0.1', '--compatibility-date', '2026-02-04', '--persist-to', dir,
    '--d1', 'SITE_WORDS_DB=site-words-test', ...(r2 ? ['--r2', 'SITE_WORDS_PHOTOS=site-words-test'] : []),
    '--binding', `SITE_WORDS_LOCAL_SITE=${site}`, '--binding', `SITE_WORDS_KEY=${KEY}`, '--binding', 'EDITOR_ALLOWED_EMAILS=allowed@example.com',
    '--binding', `EDITOR_TEST_EMAIL=${TEST_EMAIL}`, '--binding', `EDITOR_TEST_KEY=${TEST_KEY}`];
  // The pinned devDependency (npm ci installs it), never a download at test time.
  const child = spawn(join(process.cwd(), 'node_modules', '.bin', 'wrangler'), args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '' } });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 180; i += 1) {
    try { const r = await fetch(`${base}/edit-7k3q/published-keys`); if (r.status === 200) return { child, base, log: () => log }; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  child.kill();
  throw new Error(`wrangler pages dev for ${site} did not start:\n${log.slice(-1500)}`);
}

/** A tiny browser: keeps the session cookie, sends Origin like a real form post. */
export function client(base) {
  let cookie = '';
  async function call(path, { method = 'GET', form, origin = base, headers = {}, raw } = {}) {
    const body = form ? (() => { const f = new FormData(); for (const [k, v] of Object.entries(form)) { if (v && v.bytes) f.append(k, new Blob([v.bytes], { type: v.type || 'application/octet-stream' }), v.name || 'f'); else f.append(k, v); } return f; })() : raw;
    const res = await fetch(`${base}${path}`, { method, body, redirect: 'manual', headers: { ...(cookie ? { cookie } : {}), ...(origin && method !== 'GET' ? { origin } : {}), ...headers } });
    const set = res.headers.get('set-cookie');
    if (set) cookie = /Max-Age=0/.test(set) ? '' : set.split(';')[0];
    return { status: res.status, location: res.headers.get('location'), headers: res.headers, text: await res.text() };
  }
  return { call, get cookie() { return cookie; }, set cookie(v) { cookie = v; } };
}
export async function signInAsTest(base) {
  const c = client(base);
  await c.call('/edit-7k3q/code', { method: 'POST', form: { email: TEST_EMAIL } });
  const code = JSON.parse((await c.call('/edit-7k3q/test-code', { headers: { 'x-editor-test-key': TEST_KEY } })).text).code;
  const r = await c.call('/edit-7k3q/sign-in', { method: 'POST', form: { email: TEST_EMAIL, code } });
  return { c, signed: r.status === 303 };
}
const csrfOf = (html) => (/name="csrf" value="([^"]+)"/.exec(html) || [])[1];

async function partB() {
  if (!existsSync('dist/community/index.html') || !existsSync('dist/productions/work.html')) { failures.push('dist/ missing: run npm run build first'); return null; }
  const dir = mkdtempSync(join(tmpdir(), 'site-words-'));
  const servers = [];
  try {
    for (const s of await Promise.allSettled([startPages('community', 8811, join(dir, 'c')), startPages('productions', 8812, join(dir, 'p')), startPages('productions', 8813, join(dir, 'x'), { r2: false })])) {
      if (s.status === 'fulfilled') servers.push(s.value); else throw s.reason;
    }
  } catch (err) {
    for (const s of servers) s.child.kill();
    failures.push(String(err.message || err).slice(0, 1500));
    return null;
  }
  const [C, Pd, NoR2] = servers;
  try {
    const home0 = await (await fetch(`${C.base}/`)).text();
    check('the live page carries its marks and the original words', home0.includes('data-edit="index.integrity-first"') && />Integrity First</.test(home0));

    // Sign-in: same reply, no enumeration; Origin required.
    const anon = client(C.base);
    check('a code request with no Origin is refused', (await anon.call('/edit-7k3q/code', { method: 'POST', form: { email: 'x@example.com' }, origin: '' })).status === 403);
    const a = await anon.call('/edit-7k3q/code', { method: 'POST', form: { email: 'stranger@example.com' } });
    const b = await anon.call('/edit-7k3q/code', { method: 'POST', form: { email: 'allowed@example.com' } });
    check('an unknown email gets exactly the same screen as an allowed one', a.status === 200 && b.status === 200 && a.text.replace('stranger@example.com', 'E') === b.text.replace('allowed@example.com', 'E'));
    check('the test code is refused without its key', (await anon.call('/edit-7k3q/test-code')).status === 404);
    check('a wrong code is refused with 401', (await anon.call('/edit-7k3q/sign-in', { method: 'POST', form: { email: 'stranger@example.com', code: '123456' } })).status === 401);

    // Unsigned writes.
    check('an unsigned save is refused with 401', (await anon.call('/edit-7k3q/save', { method: 'POST', form: { p: '/', 't.index.integrity-first': 'hacked' } })).status === 401);
    check('an unsigned photo upload is refused with 401', (await client(Pd.base).call('/edit-7k3q/photo', { method: 'POST', form: { p: '/work', k: 'work.photo-a-breakout-session-in', alt: 'x', rights: 'yes', file: { bytes: makePng(), type: 'image/png', name: 'a.png' } } })).status === 401);
    check('an unsigned publish is refused with 401', (await anon.call('/edit-7k3q/publish', { method: 'POST', form: { p: '/' } })).status === 401);

    const { c, signed } = await signInAsTest(C.base);
    check('the test identity signs in by code', signed);
    const list = await c.call('/edit-7k3q');
    check('the page list shows the site pages and no locked page', /Pick a page/.test(list.text) && /Home/.test(list.text) && !/privacy/i.test(list.text.replace(/Signed in[\s\S]*/, '')));
    const homeEd = await c.call('/edit-7k3q/page?p=%2F');
    const csrf = csrfOf(homeEd.text);
    check('the Core Values boxes are on the page screen in page order, labelled by section', homeEd.text.indexOf('name="t.index.integrity-first"') > homeEd.text.indexOf('name="t.index.our-history"') && /In “Core Values” — Card title/.test(homeEd.text) && homeEd.text.indexOf('name="t.index.title"') > homeEd.text.indexOf('name="t.index.integrity-first"'));
    check('no form field or footer text is offered', !/name="t\.[^"]*(email|name)"/i.test(homeEd.text) && !/Good people should meet good people\.<\/textarea>/.test(homeEd.text));

    // CSRF.
    check('a signed save with no CSRF token is refused', (await c.call('/edit-7k3q/save', { method: 'POST', form: { p: '/', 't.index.integrity-first': 'x', 'o.index.integrity-first': 'Integrity First' } })).status === 403);
    check('a signed save from another origin is refused', (await c.call('/edit-7k3q/save', { method: 'POST', origin: 'https://evil.example', form: { csrf, p: '/', 't.index.integrity-first': 'x', 'o.index.integrity-first': 'Integrity First' } })).status === 403);
    check('a forged box key is refused', (await c.call('/edit-7k3q/save', { method: 'POST', form: { csrf, p: '/', 't.index.not-a-box': 'x', 'o.index.not-a-box': '' } })).status === 409);
    check('a page the editor does not list is refused', (await c.call('/edit-7k3q/save', { method: 'POST', form: { csrf, p: '/privacy', 't.privacy.x': 'x' } })).status === 400);

    // Edit, preview, publish, undo.
    const evil = 'Tell the Truth <script>alert(1)</script> & <b>bold</b>';
    const save = await c.call('/edit-7k3q/save', { method: 'POST', form: { csrf, p: '/', then: 'preview', 't.index.integrity-first': evil, 'o.index.integrity-first': 'Integrity First', 't.index.description': 'Desc "quoted" <x> & more', 'o.index.description': 'old', 't.index.our-history': 'Our history', 'o.index.our-history': 'Our history' } });
    check('save then preview goes to the preview', save.status === 303 && /\/edit-7k3q\/preview\?p=%2F/.test(save.location || ''));
    check('a saved draft is not live yet', />Integrity First</.test(await (await fetch(`${C.base}/`)).text()));
    const prev = await c.call('/edit-7k3q/preview?p=%2F');
    check('the preview shows the new words, escaped, with the Publish bar and noindex', prev.text.includes('Tell the Truth &lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;b&gt;bold&lt;/b&gt;') && !prev.text.includes('<script>alert(1)') && /Preview: only you can see this/.test(prev.text) && /noindex/.test(prev.headers.get('x-robots-tag') || ''));
    check('an unchanged box saves no draft (two changed, one sent unchanged)', /2 changes not live yet/.test((await c.call('/edit-7k3q/page?p=%2F')).text));
    check('the preview is refused to a stranger', (await anon.call('/edit-7k3q/preview?p=%2F')).status === 303);
    const pub = await c.call('/edit-7k3q/publish', { method: 'POST', form: { csrf, p: '/' } });
    check('publish answers Live now', pub.status === 303 && /w=publish&n=2/.test(pub.location || ''));
    const live = await (await fetch(`${C.base}/`)).text();
    check('the live page shows the new words, inert', live.includes('Tell the Truth &lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;b&gt;bold&lt;/b&gt;') && !live.includes('<script>alert(1)') && !live.includes('<b>bold</b>'));
    const metaDesc = (/<meta data-edit="index.description" name="description" content="[^"]*"/.exec(live) || [''])[0];
    check('the description is replaced inside its attribute, escaped', /content="Desc &quot;quoted&quot; (<|&lt;)x(>|&gt;) &amp; more"/.test(metaDesc), metaDesc);
    const ldBlocks = [...live.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const ldDescs = [];
    const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (k === 'description' && typeof v === 'string') ldDescs.push(v); else walk(v); } };
    for (const t of ldBlocks) { try { walk(JSON.parse(t)); } catch { ldDescs.push('UNPARSABLE'); } }
    check('the JSON-LD description follows the page description (valid JSON, no raw "<" in the script)', ldBlocks.length > 0 && ldDescs.includes('Desc "quoted" <x> & more') && !ldDescs.includes('UNPARSABLE') && !ldDescs.some((d) => d.startsWith('West Peek is a community for the world')) && !ldBlocks.some((t) => t.includes('<x>')), JSON.stringify(ldDescs).slice(0, 300));
    const condRes = await fetch(`${C.base}/`, { headers: { 'if-none-match': '*' } });
    check('a browser revalidating gets the new words, never a stale 304', condRes.status === 200 && !condRes.headers.get('etag'));
    check('the release check sees the published keys', JSON.stringify(JSON.parse((await anon.call('/edit-7k3q/published-keys')).text).keys['/']) === JSON.stringify(['index.description', 'index.integrity-first']));
    // The release check: green while every published key has its box, red when a page edit drops one.
    const vdir = mkdtempSync(join(tmpdir(), 'site-words-validate-'));
    for (const d of ['sites', 'dist']) cpSync(d, join(vdir, d), { recursive: true });
    // Async on purpose: a spawnSync froze this process for seconds while its kept-alive sockets to the dev
    // servers sat idle; the server closed them unseen and the next fetch reused a dead one (ECONNRESET).
    const validate = (...extra) => new Promise((resolve) => execFile(process.execPath, [join(process.cwd(), 'scripts/validate_site_words.mjs'), '--published', '--base-community', C.base, '--base-productions', Pd.base, ...extra], { cwd: vdir, encoding: 'utf8' },
      (err, stdout, stderr) => resolve({ status: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr })));
    const green = await validate();
    check('the release check passes while every published box is on the page', green.status === 0 && /community: 2 published key\(s\)/.test(green.stdout), green.stdout + green.stderr);
    const idx = join(vdir, 'dist/community/index.html');
    writeFileSync(idx, readFileSync(idx, 'utf8').replace(' data-edit="index.integrity-first"', ''));
    const red = await validate();
    check('the release check fails when a page edit drops a published box', red.status === 1 && /index\.integrity-first" has no box on the built page/.test(red.stderr), red.stdout + red.stderr);
    // The reword warning: a source edit that rewords a box with a published change is named, never a fail.
    cpSync('dist/community/index.html', idx);
    const git = (...a) => promisify(execFile)('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: vdir });
    await git('init', '-q'); await git('add', 'sites'); await git('commit', '-qm', 'base');
    const same = await validate('--base-ref', 'HEAD');
    check('the release check warns nothing when no published box was reworded', same.status === 0 && !/WARN/.test(same.stdout), same.stdout + same.stderr);
    const srcIdx = join(vdir, 'sites/community/index.html');
    writeFileSync(srcIdx, readFileSync(srcIdx, 'utf8').replace('data-edit="index.integrity-first">Integrity First<', 'data-edit="index.integrity-first">Integrity, First<'));
    const reworded = await validate('--base-ref', 'HEAD');
    check('the release check warns (and still passes) when a source edit rewords a published box', reworded.status === 0 && /WARN site-words community \/ "index\.integrity-first"/.test(reworded.stdout) && !/"index\.description"/.test(reworded.stdout), reworded.stdout + reworded.stderr);
    rmSync(vdir, { recursive: true, force: true });
    const hist = await c.call('/edit-7k3q/history?p=%2F');
    check('history lists the publish', /Published/.test(hist.text) && /on the site now/.test(hist.text));
    const und = await c.call('/edit-7k3q/undo', { method: 'POST', form: { csrf, p: '/' } });
    check('undo answers Undone', und.status === 303 && /w=undo/.test(und.location || ''));
    check('after undo the live page has the original words again', />Integrity First</.test(await (await fetch(`${C.base}/`)).text()));

    // A box with a link: the words change, the link (href, target) stays; bad brackets are refused.
    const RK = 'workshops.no-workshops-scheduled-yet-follow';
    const wsEd = await c.call('/edit-7k3q/page?p=%2Fworkshops');
    const wsOld = (new RegExp(`name="t\\.${RK.replace(/\./g, '\\.')}"[^>]*>([^<]*)<`).exec(wsEd.text) || [])[1] || '';
    check('the editor shows the link words in [brackets]', /\[Follow the calendar on Luma/.test(wsOld), wsOld.slice(0, 200));
    const badRich = await c.call('/edit-7k3q/save', { method: 'POST', form: { csrf, p: '/workshops', [`t.${RK}`]: 'Nothing booked yet, see Luma', [`o.${RK}`]: wsOld } });
    check('a link box saved without its brackets is refused and keeps no draft', /m=brackets/.test(badRich.location || '') && !/changes? not live yet/.test((await c.call('/edit-7k3q/page?p=%2Fworkshops')).text));
    await c.call('/edit-7k3q/save', { method: 'POST', form: { csrf, p: '/workshops', [`t.${RK}`]: 'Nothing booked yet. [See the Luma calendar]', [`o.${RK}`]: wsOld } });
    await c.call('/edit-7k3q/publish', { method: 'POST', form: { csrf, p: '/workshops' } });
    const wsLive = await (await fetch(`${C.base}/workshops`)).text();
    const richEl = (new RegExp(`<span data-edit="${RK}"[\\s\\S]*?</a></span>`).exec(wsLive) || [''])[0];
    check('a published link paragraph keeps its link with the new words', /<span data-edit-part>Nothing booked yet\. ?<\/span>/.test(richEl) && /<a href="https:\/\/luma\.com\/westpeekcommunity" target="_blank" rel="noopener" data-edit-part>See the Luma calendar<\/a>/.test(richEl), richEl.slice(0, 400));
    await c.call('/edit-7k3q/undo', { method: 'POST', form: { csrf, p: '/workshops' } });

    // The community hero photo: hidden until one is set, then shown.
    const HK = 'index.hero-photo';
    const heroTag = (html) => (new RegExp(`<img[^>]*data-edit-img="${HK}"[^>]*>`).exec(html) || [''])[0];
    check('before a hero photo is set the photo stays hidden (no data-loaded)', !/data-loaded/.test(heroTag(await (await fetch(`${C.base}/`)).text())));
    const hero = await c.call('/edit-7k3q/photo', { method: 'POST', headers: { accept: 'application/json' }, form: { csrf, p: '/', k: HK, alt: 'TEST hero photo', rights: 'yes', file: { bytes: makePng(), type: 'image/png', name: 'h.png' } } });
    check('a hero photo is kept as a draft', hero.status === 200, hero.text.slice(0, 200));
    await c.call('/edit-7k3q/publish', { method: 'POST', form: { csrf, p: '/' } });
    const heroLive = heroTag(await (await fetch(`${C.base}/`)).text());
    const css = await (await fetch(`${C.base}/assets/community.css`)).text();
    check('once set, the hero photo is on the live page with its src, alt and data-loaded (which the CSS shows)', /src="\/site-photos\/[A-Za-z0-9_-]+\.png"/.test(heroLive) && /alt="TEST hero photo"/.test(heroLive) && /data-loaded/.test(heroLive) && /\.wpc-hero__photo\[data-loaded\]\s*\{\s*display:\s*block/.test(css), heroLive);
    await c.call('/edit-7k3q/undo', { method: 'POST', form: { csrf, p: '/' } });
    check('after undo the hero photo is hidden again', !/data-loaded/.test(heroTag(await (await fetch(`${C.base}/`)).text())));

    // Drift: a published key whose box is gone is shown, not lost.
    // (the release check covers the source side; here the editor side)
    // Sign out.
    await c.call('/edit-7k3q/sign-out', { method: 'POST', form: { csrf } });
    check('after sign-out the editor asks for an email again', /Email me a code/.test((await c.call('/edit-7k3q')).text));

    // Productions photos.
    const { c: p } = await signInAsTest(Pd.base);
    const work = await p.call('/edit-7k3q/page?p=%2Fwork');
    const pc = csrfOf(work.text);
    const KEYP = 'work.photo-a-breakout-session-in';
    check('the Our work page offers its photos', work.text.includes(`k=${KEYP}`));
    const up = (file, extra = {}) => p.call('/edit-7k3q/photo', { method: 'POST', headers: { accept: 'application/json' }, form: { csrf: pc, p: '/work', k: KEYP, alt: 'TEST photo, a red square', rights: 'yes', file, ...extra } });
    check('an SVG named .jpg is refused', (await up({ bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), type: 'image/jpeg', name: 'x.jpg' })).status === 400);
    check('HTML named .jpg is refused', (await up({ bytes: Buffer.from('<!doctype html><script>alert(1)</script>'), type: 'image/jpeg', name: 'x.jpg' })).status === 400);
    check('a photo still carrying GPS/EXIF is refused', JSON.parse((await up({ bytes: makeJpeg({ exif: true }), type: 'image/jpeg', name: 'x.jpg' })).text).error === 'has_metadata');
    check('an oversize photo is refused with 413', (await up({ bytes: Buffer.concat([makePng(), Buffer.alloc(MAX_PHOTO_BYTES)]), type: 'image/png', name: 'big.png' })).status === 413);
    check('a photo with no rights tick is refused', JSON.parse((await up({ bytes: makePng(), type: 'image/png', name: 'a.png' }, { rights: '' })).text).error === 'no_rights');
    check('a photo with no description is refused', JSON.parse((await up({ bytes: makePng(), type: 'image/png', name: 'a.png' }, { alt: '  ' })).text).error === 'no_alt');
    check('a photo for a box that is not a photo is refused', (await up({ bytes: makePng(), type: 'image/png', name: 'a.png' }, { k: 'work.title' })).status === 400);
    const good = await up({ bytes: makePng(), type: 'image/png', name: 'a.png' });
    check('a clean photo is kept as a draft', good.status === 200 && JSON.parse(good.text).ok === true);
    await p.call('/edit-7k3q/publish', { method: 'POST', form: { csrf: pc, p: '/work' } });
    const workLive = await (await fetch(`${Pd.base}/work`)).text();
    const src = (new RegExp(`<img[^>]*data-edit-img="${KEYP}"[^>]*>`).exec(workLive) || [''])[0];
    const photoUrl = (/src="([^"]+)"/.exec(src) || [])[1] || '';
    check('the live page shows the new photo and its description', /^\/site-photos\/[A-Za-z0-9_-]+\.png$/.test(photoUrl) && /alt="TEST photo, a red square"/.test(src) && !/srcset/.test(src));
    const img = await fetch(`${Pd.base}${photoUrl}`);
    check('the photo is served with its real type and nosniff', img.status === 200 && img.headers.get('content-type') === 'image/png' && img.headers.get('x-content-type-options') === 'nosniff' && Buffer.from(await img.arrayBuffer()).equals(makePng()));
    check('a community session never opens the productions editor', (await (async () => { const x = client(Pd.base); x.cookie = (await signInAsTest(C.base)).c.cookie; return (await x.call('/edit-7k3q/page?p=%2Fwork')).status; })()) === 303);
    await p.call('/edit-7k3q/undo', { method: 'POST', form: { csrf: pc, p: '/work' } });
    const workBack = await (await fetch(`${Pd.base}/work`)).text();
    check('after undo the original photo is back', new RegExp(`<img[^>]*data-edit-img="${KEYP}"[^>]*src="/assets/`).test(workBack) || new RegExp(`<img[^>]*src="/assets/[^"]*"[^>]*data-edit-img="${KEYP}"`).test(workBack));
    check('the old photo stays kept in the store for history', (await fetch(`${Pd.base}${photoUrl}`)).status === 200);
    check('the ventures-style unknown photo name is refused', (await fetch(`${Pd.base}/site-photos/..%2F..%2Fsecret.png`)).status === 404);

    // Photo store missing: refused, nothing changed.
    const { c: n } = await signInAsTest(NoR2.base);
    const nc = csrfOf((await n.call('/edit-7k3q/page?p=%2Fwork')).text);
    const noStore = await n.call('/edit-7k3q/photo', { method: 'POST', headers: { accept: 'application/json' }, form: { csrf: nc, p: '/work', k: KEYP, alt: 'x', rights: 'yes', file: { bytes: makePng(), type: 'image/png', name: 'a.png' } } });
    check('with no photo store the upload is refused (503) and no draft is kept', noStore.status === 503 && !/Not live yet/.test((await n.call('/edit-7k3q/page?p=%2Fwork')).text));
    return { servers, dir };
  } catch (err) {
    failures.push(`part B crashed: ${err.stack || err}`);
    for (const s of servers) failures.push(`log tail: ${s.log().slice(-600)}`);
    return { servers, dir };
  }
}

await partA();
const b = await partB();
if (b && process.argv.includes('--e2e') && !failures.length) {
  const { runE2E } = await import('./e2e_site_words.mjs');
  const r = await runE2E({ community: b.servers[0].base, productions: b.servers[1].base, testKey: TEST_KEY, shots: process.env.SITE_WORDS_SHOTS || '' });
  for (const f of r.failures) failures.push(`e2e: ${f}`);
  cases += r.cases;
}
if (b) { for (const s of b.servers) s.child.kill(); rmSync(b.dir, { recursive: true, force: true }); }
if (failures.length) { console.error(`test:site-words FAIL (${failures.length} of ${cases})`); for (const f of failures) console.error(`  - ${f}`); process.exit(1); }
if (cases < 80) { console.error(`test:site-words FAIL: only ${cases} cases ran`); process.exit(1); }
console.log(`test:site-words OK ${cases} cases`);
process.exit(0);
