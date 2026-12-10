#!/usr/bin/env node
/**
 * site-words:key — marks the editable boxes on every page the site words editor lists
 * (functions/_lib/site-words/config.mjs SITE_PAGES), in the SOURCE html under sites/<site>/.
 *
 *   node scripts/site_words_key.mjs [--check]
 *
 * Adds data-edit="<page>.<key>" to text-only headlines, paragraphs, list items, card text, buttons,
 * the page title and description, and data-edit-img="<page>.<key>" to photos. A mark already there is
 * never changed or moved (a published change is tied to its key), so running it again only marks new
 * boxes. --check prints what it would add and exits 1 when anything is unmarked (a warning in CI).
 */
import fs from 'node:fs';
import path from 'node:path';
import { SITE_PAGES } from '../functions/_lib/site-words/config.mjs';
import { candidates, scriptIdsIn } from './lib/site_words_scan.mjs';

const jsOf = (site) => [path.join('sites', site, 'assets'), path.join('shared', 'assets', 'js')].flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }) : []).filter((f) => String(f).endsWith('.js')).map((f) => fs.readFileSync(path.join(d, String(f)), 'utf8')));

const check = process.argv.includes('--check');
let added = 0;
for (const [site, pages] of Object.entries(SITE_PAGES)) {
  for (const page of pages) {
    const file = path.join('sites', site, page.file);
    let html = fs.readFileSync(file, 'utf8');
    const base = page.file.replace(/\.html$/, '');
    const list = candidates(html, base, { scriptIds: scriptIdsIn(jsOf(site)) });
    if (!list.length) continue;
    added += list.length;
    console.log(`${site}/${page.file}: ${list.length} new box(es)`);
    if (check) continue;
    for (const c of [...list].sort((a, b) => b.insertAt - a.insertAt)) {
      const isImg = /^<img/i.test(html.slice(c.index, c.index + 4));
      html = `${html.slice(0, c.insertAt)} ${isImg ? 'data-edit-img' : 'data-edit'}="${c.key}"${html.slice(c.insertAt)}`;
    }
    fs.writeFileSync(file, html);
  }
}
console.log(`site-words:key ${check ? 'would add' : 'added'} ${added} mark(s)`);
if (check && added) process.exit(1);
