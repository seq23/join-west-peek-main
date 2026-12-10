#!/usr/bin/env node
/**
 * e2e:site-words — Scooter's journey in a real browser, at 390 px (his phone) and 1280 px:
 *   joinwestpeek.com: sign in by code → Home → find "integrity" → change "Integrity First" →
 *   Preview → Publish → see it on the page → Undo → the original is back;
 *   westpeekproductions.com: sign in → Our work → change a photo (shrunk in the browser) → Preview →
 *   Publish → see the new photo load on the page → Undo → the original is back.
 * Also: no sideways scrolling at 320 and 390 px, light and dark.
 *
 * The code is read from the preview-only capture (EDITOR_TEST_KEY), which every production host refuses.
 *
 *   node scripts/e2e_site_words.mjs --community <url> --productions <url> [--shots <dir>]
 *     (EDITOR_TEST_KEY in the environment; run by test_site_words.mjs --e2e against local servers)
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { chromium } from '@playwright/test';

const TEST_EMAIL = 'editor-test@preview.invalid';
const TEXT_KEY = 'index.integrity-first';
const PHOTO_KEY = 'work.photo-a-breakout-session-in';

function png(w, h, rgb) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td) >>> 0); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

export async function runE2E({ community, productions, testKey, shots }) {
  let cases = 0;
  const failures = [];
  const check = (name, cond, detail = '') => { cases += 1; if (!cond) failures.push(`${name}${detail ? ` - ${detail}` : ''}`); };
  if (shots) mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch();
  const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: false }); };
  const noSideways = async (page, label) => {
    for (const w of [320, 390]) {
      await page.setViewportSize({ width: w, height: 844 });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(`${label}: no sideways scrolling at ${w} px`, over <= 1, `${over}px over`);
    }
  };
  async function signIn(base, label) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto(`${base}/edit-7k3q`);
    await shot(page, `${label}-1-sign-in-390`);
    await page.fill('#email', TEST_EMAIL);
    await page.click('button:has-text("Email me a code")');
    await page.waitForSelector('#code');
    await shot(page, `${label}-2-code-390`);
    const res = await ctx.request.get(`${base}/edit-7k3q/test-code`, { headers: { 'x-editor-test-key': testKey } });
    const code = res.ok() ? (await res.json()).code : '';
    check(`${label}: the code arrives`, /^\d{6}$/.test(code));
    await page.fill('#code', code);
    await page.click('button:has-text("Sign in")');
    await page.waitForSelector('text=Pick a page');
    await shot(page, `${label}-3-pages-390`);
    return { ctx, page };
  }

  try {
    // ---------------- joinwestpeek.com: Integrity First
    const { ctx, page } = await signIn(community, 'community');
    await noSideways(page, 'community page list');
    for (const [w, h] of [[390, 844], [1280, 800]]) {
      await page.setViewportSize({ width: w, height: h });
      const t0 = Date.now();
      await page.goto(`${community}/edit-7k3q`);
      await page.click('a:has-text("Home")');
      await page.fill('[data-find-input]', 'integrity');
      const box = page.locator(`textarea[name="t.${TEXT_KEY}"]`);
      await box.waitFor({ state: 'visible' });
      await page.waitForFunction(() => document.querySelectorAll('[data-box]:not([hidden])').length <= 3, null, { timeout: 10000 }).catch(() => null);
      const findMs = Date.now() - t0;
      check(`community ${w}px: the Core values box is found by searching "integrity"`, await box.isVisible() && (await page.locator('[data-box]:visible').count()) <= 3, `${await page.locator('[data-box]:visible').count()} boxes shown`);
      check(`community ${w}px: finding it takes well under 30 seconds of machine time`, findMs < 30000, `${findMs} ms`);
      if (w === 390) { await box.scrollIntoViewIfNeeded(); await shot(page, 'community-4-core-values-box-390'); }
      check(`community ${w}px: the box holds the live words`, (await box.inputValue()) === 'Integrity First', await box.inputValue());
      await box.fill(`Tell the Truth (TEST ${w})`);
      await page.click('button:has-text("Preview")');
      await page.waitForSelector('text=Preview: only you can see this.');
      check(`community ${w}px: the preview shows the new words`, await page.locator(`[data-edit="${TEXT_KEY}"]`).innerText() === `Tell the Truth (TEST ${w})`);
      if (w === 390) await shot(page, 'community-5-preview-390');
      const visitor = await browser.newPage();
      await visitor.goto(`${community}/`);
      check(`community ${w}px: a visitor does not see it before Publish`, (await visitor.locator(`[data-edit="${TEXT_KEY}"]`).innerText()) === 'Integrity First');
      await page.click('button:has-text("Publish")');
      await page.waitForSelector('text=Live now');
      if (w === 390) await shot(page, 'community-6-live-now-390');
      await visitor.goto(`${community}/`);
      check(`community ${w}px: a visitor sees it right after Publish`, (await visitor.locator(`[data-edit="${TEXT_KEY}"]`).innerText()) === `Tell the Truth (TEST ${w})`);
      await page.click('button:has-text("Undo")');
      await page.waitForSelector('h1:has-text("Undone")');
      await visitor.goto(`${community}/`);
      check(`community ${w}px: after Undo a visitor sees the original again`, (await visitor.locator(`[data-edit="${TEXT_KEY}"]`).innerText()) === 'Integrity First');
      await visitor.close();
    }
    // A slow phone network: words typed before the script arrives still filter once it does.
    await page.route('**/edit-7k3q/app.js', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
    // (a deferred script holds back DOMContentLoaded, so type as soon as the box exists, not after it)
    await page.goto(`${community}/edit-7k3q/page?p=%2F`, { waitUntil: 'commit' });
    await page.waitForSelector('[data-find-input]');
    await page.fill('[data-find-input]', 'integrity');
    await page.waitForLoadState('load');
    await page.waitForTimeout(300);
    check('community: words typed before the script loaded still filter the boxes', (await page.locator('[data-box]:visible').count()) <= 3, `${await page.locator('[data-box]:visible').count()} boxes shown`);
    await page.unroute('**/edit-7k3q/app.js');
    await page.fill('[data-find-input]', '');
    await page.goto(`${community}/edit-7k3q/page?p=%2F`);
    await noSideways(page, 'community page screen');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, 'community-7-page-dark-390');
    await noSideways(page, 'community page screen (dark)');
    await ctx.close();

    // ---------------- westpeekproductions.com: a photo
    const p = await signIn(productions, 'productions');
    for (const [w, h, rgb] of [[390, 844, [30, 140, 90]], [1280, 800, [40, 60, 200]]]) {
      await p.page.setViewportSize({ width: w, height: h });
      await p.page.goto(`${productions}/edit-7k3q`);
      await p.page.click('a:has-text("Our work")');
      await p.page.click(`a[href*="k=${PHOTO_KEY}"]`);
      await p.page.waitForSelector('h1:has-text("Change this photo")');
      await p.page.setInputFiles('#file', { name: 'test-photo.png', mimeType: 'image/png', buffer: png(2400, 1600, rgb) });
      await p.page.fill('#alt', `TEST photo ${w}`);
      await p.page.check('input[name="rights"]');
      if (w === 390) await shot(p.page, 'productions-4-photo-390');
      await p.page.click('button:has-text("Use this photo")');
      await p.page.waitForURL(/m=photo/);
      await p.page.click('button:has-text("Preview")');
      await p.page.waitForSelector('text=Preview: only you can see this.');
      await p.page.click('button:has-text("Publish")');
      await p.page.waitForSelector('text=Live now');
      const visitor = await browser.newPage();
      await visitor.goto(`${productions}/work`);
      const img = visitor.locator(`img[data-edit-img="${PHOTO_KEY}"]`);
      await img.scrollIntoViewIfNeeded();
      await img.evaluate((i) => { i.loading = 'eager'; return i.decode().catch(() => null); });
      const info = await img.evaluate((i) => ({ src: i.getAttribute('src'), alt: i.alt, w: i.naturalWidth, h: i.naturalHeight }));
      check(`productions ${w}px: a visitor sees the new photo, shrunk to 2000 px, with its description`, /^\/site-photos\//.test(info.src) && info.w === 2000 && info.h === 1333 && info.alt === `TEST photo ${w}`, JSON.stringify(info));
      const served = await visitor.request.get(`${productions}${info.src}`);
      check(`productions ${w}px: the stored photo was re-encoded (WebP or JPEG, never the PNG sent)`, ['image/webp', 'image/jpeg'].includes(served.headers()['content-type']), served.headers()['content-type']);
      if (w === 390) { await visitor.setViewportSize({ width: 390, height: 844 }); await img.scrollIntoViewIfNeeded(); await shot(visitor, 'productions-5-live-photo-390'); }
      await p.page.click('button:has-text("Undo")');
      await p.page.waitForSelector('h1:has-text("Undone")');
      await visitor.goto(`${productions}/work`);
      check(`productions ${w}px: after Undo the original photo is back`, /^\/assets\//.test(await visitor.locator(`img[data-edit-img="${PHOTO_KEY}"]`).getAttribute('src')));
      await visitor.close();
    }
    await p.page.goto(`${productions}/edit-7k3q/page?p=%2Fwork`);
    await noSideways(p.page, 'productions page screen');
    await p.ctx.close();
  } catch (err) {
    failures.push(`journey stopped: ${String(err.message || err).split('\n')[0]}`);
  } finally {
    await browser.close();
  }
  return { cases, failures };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
  const testKey = process.env.EDITOR_TEST_KEY;
  if (!arg('community') || !arg('productions') || !testKey) { console.log('NAMED STOP e2e:site-words: --community, --productions and EDITOR_TEST_KEY are needed'); process.exit(2); }
  const r = await runE2E({ community: arg('community').replace(/\/+$/, ''), productions: arg('productions').replace(/\/+$/, ''), testKey, shots: arg('shots') });
  if (r.failures.length) { console.error(`e2e:site-words FAIL (${r.failures.length} of ${r.cases})`); for (const f of r.failures) console.error(`  - ${f}`); process.exit(1); }
  if (r.cases < 20) { console.error(`e2e:site-words FAIL: only ${r.cases} checks ran`); process.exit(1); }
  console.log(`e2e:site-words OK ${r.cases} checks`);
}
