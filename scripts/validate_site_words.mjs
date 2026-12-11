#!/usr/bin/env node
/**
 * validate:site-words — the site words + photos editor's marks stay sound, and no published change is
 * ever orphaned by a page edit.
 *
 *   node scripts/validate_site_words.mjs [--published] [--base-community URL --base-productions URL]
 *
 * Always (sites/ and dist/): every page the editor lists exists and carries marks; every mark is
 * <page>.<key>, text-only, outside forms, nav, footer, scripts and live regions; no key is used twice
 * (a title and its share copies excepted); privacy, The Update, the templates, every unlisted page and
 * the whole ventures site carry no mark.
 * --published: reads the keys that have a published change from each live site
 * (<site>/edit-7k3q/published-keys) and fails when the built page lost one of them (that change
 * would silently stop showing). It also WARNS (prints, does not fail) for each published key whose
 * words in the source changed against --base-ref (default origin/main): the live page keeps showing
 * the published words over the new ones, so the builder must tell the person who published them. An
 * unreadable answer is a NAMED STOP (exit 2), never a pass. A site
 * where the editor is not deployed (404) or not set up (ready:false) can hold no published change;
 * that is printed as such.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { EDITOR_PATH, LOCKED_FILES, SITE_PAGES } from '../functions/_lib/site-words/config.mjs';
import { marks, pageProblems, scriptIdsIn, rewordedKeys } from './lib/site_words_scan.mjs';

const jsOf = (site) => [path.join('sites', site, 'assets'), path.join('shared', 'assets', 'js')].flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }) : []).filter((f) => String(f).endsWith('.js')).map((f) => fs.readFileSync(path.join(d, String(f)), 'utf8')));

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
const errors = [];
let pagesChecked = 0;
let warnings = 0;
const baseRef = arg('base-ref') || 'origin/main';
const LIVE = { community: 'https://joinwestpeek.com', productions: 'https://westpeekproductions.com' };

for (const dir of ['sites', 'dist']) {
  if (dir === 'dist' && !fs.existsSync('dist/community')) { errors.push('dist/ is missing: run npm run build first'); continue; }
  for (const site of ['community', 'productions', 'ventures']) {
    const root = path.join(dir, site);
    if (!fs.existsSync(root)) { errors.push(`${root} is missing`); continue; }
    const listed = new Map((SITE_PAGES[site] || []).map((p) => [p.file, p]));
    for (const file of listed.keys()) if (!fs.existsSync(path.join(root, file))) errors.push(`${root}/${file}: listed in SITE_PAGES but missing`);
    for (const name of fs.readdirSync(root)) {
      if (!name.endsWith('.html')) continue;
      const html = fs.readFileSync(path.join(root, name), 'utf8');
      const locked = !listed.has(name) || (LOCKED_FILES[site] || []).includes(name);
      for (const p of pageProblems(html, { base: name.replace(/\.html$/, ''), locked, scriptIds: scriptIdsIn(jsOf(site)) })) errors.push(`${root}/${name}: ${p}`);
      pagesChecked += 1;
    }
  }
}
if (pagesChecked < 20) errors.push(`only ${pagesChecked} page(s) read; expected the three sites' pages`);

if (process.argv.includes('--published')) {
  for (const site of ['community', 'productions']) {
    const base = (arg(`base-${site}`) || LIVE[site]).replace(/\/+$/, '');
    let res; let body = null;
    for (let i = 0; i < 3 && !res; i += 1) {
      try { res = await fetch(`${base}${EDITOR_PATH}/published-keys`, { headers: { accept: 'application/json', 'user-agent': 'site-words-release-check' } }); } catch (err) { if (i === 2) { console.log(`NAMED STOP SITE_WORDS_UNREAD ${site}: ${String(err).slice(0, 120)}`); process.exit(2); } await new Promise((r) => setTimeout(r, 2000)); }
    }
    if (res.status === 404) { console.log(`site-words ${site}: the editor is not deployed on ${base}; no published change can exist there`); continue; }
    try { body = await res.json(); } catch { body = null; }
    if (body?.editor === 'site-words' && body.ready === false) { console.log(`site-words ${site}: the editor is not set up on ${base}; no published change can exist there`); continue; }
    if (!res.ok || body?.editor !== 'site-words' || typeof body.keys !== 'object') { console.log(`NAMED STOP SITE_WORDS_UNREAD ${site}: ${base} answered ${res.status} without the published keys`); process.exit(2); }
    let n = 0;
    for (const [pagePath, keys] of Object.entries(body.keys)) {
      const page = SITE_PAGES[site].find((p) => p.path === pagePath);
      if (!page) { errors.push(`${site} ${pagePath}: has published changes but the editor no longer lists the page`); continue; }
      const built = new Set(marks(fs.readFileSync(path.join('dist', site, page.file), 'utf8')).map((m) => m.key));
      for (const k of keys) { n += 1; if (!built.has(k)) errors.push(`${site} ${pagePath}: the published change "${k}" has no box on the built page any more; put the mark back or undo it in the editor first`); }
      const src = path.join('sites', site, page.file);
      let before = null;
      try { before = execFileSync('git', ['show', `${baseRef}:${src}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { before = null; }
      if (before === null) { console.log(`site-words ${site} ${pagePath}: no ${src} at ${baseRef}, so reworded boxes cannot be told apart`); continue; }
      const now = fs.readFileSync(src, 'utf8');
      for (const k of rewordedKeys(before, now, keys)) {
        warnings += 1;
        console.log(`WARN site-words ${site} ${pagePath} "${k}": this change rewords a box that has a published change; the live page keeps showing the published words, not the new ones. Tell whoever published it, or undo it in the editor.`);
      }
    }
    console.log(`site-words ${site}: ${n} published key(s) read from ${base}`);
  }
}

if (errors.length) { console.error(`validate:site-words FAIL (${errors.length})`); for (const e of errors) console.error(`  - ${e}`); process.exit(1); }
console.log(`validate:site-words PASS (${pagesChecked} pages${warnings ? `, ${warnings} warning(s)` : ''})`);
