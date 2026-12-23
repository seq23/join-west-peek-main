#!/usr/bin/env node
/**
 * The Update window and the small page fixes from the 23 Dec 2026 site walk.
 *
 *  1. functions/_lib/update-window.mjs: the window is the first month of each quarter (New York
 *     clock), at the exact boundaries, across daylight saving and the year turn. Bad input is
 *     closed, never open.
 *  2. functions/update.js: with the clock set, a closed page has no form and names the real next
 *     date (never a past one); an open page and a *.pages.dev preview keep the form.
 *  3. The built output (run `npm run build` first): every 404 names its site, JSON-LD names carry
 *     no HTML entities, the join forms have a privacy line, form text is 16px, the logo has a size.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { updateWindowAt } from '../functions/_lib/update-window.mjs';
import * as updateRoute from '../functions/update.js';

const failures = [];
let cases = 0;
function check(name, cond, detail = '') {
  cases += 1;
  if (!cond) failures.push(`${name}${detail ? ` - ${detail}` : ''}`);
}
const at = (iso) => updateWindowAt(Date.parse(iso));

// 1. Boundaries. EDT is UTC-4, EST is UTC-5; DST ended 1 Nov 2026 and returns 14 Mar 2027.
{
  const beforeOct = at('2026-10-01T03:59:59Z'); // Sep 30 23:59:59 EDT
  check('window: the last second of September is closed, next Oct 1 2026', !beforeOct.open && beforeOct.opensLabel === 'October 1, 2026' && beforeOct.opensAt === Date.parse('2026-10-01T04:00:00Z'), JSON.stringify(beforeOct));
  check('window: Oct 1 00:00 New York is open', at('2026-10-01T04:00:00Z').open === true);
  check('window: Oct 31 23:59:59 New York is still open', at('2026-11-01T03:59:59Z').open === true);
  const nov = at('2026-11-01T04:00:00Z'); // Nov 1 00:00 EDT
  check('window: Nov 1 00:00 New York is closed, next January 1, 2027', !nov.open && nov.opensLabel === 'January 1, 2027' && nov.quarter === 'Q1 2027', JSON.stringify(nov));
  const dec = at('2026-12-23T18:00:00Z');
  check('window: 23 Dec 2026 is closed and the next date is Jan 1 2027 00:00 EST (never October)', !dec.open && dec.opensLabel === 'January 1, 2027' && dec.opensAt === Date.parse('2027-01-01T05:00:00Z'), JSON.stringify(dec));
  check('window: the last second of 2026 is closed', at('2027-01-01T04:59:59Z').open === false);
  const jan = at('2027-01-01T05:00:00Z');
  check('window: Jan 1 2027 00:00 New York opens it, again (the old code stayed shut forever)', jan.open && jan.quarter === 'Q1 2027', JSON.stringify(jan));
  check('window: Jan 31 23:59:59 New York is still open', at('2027-02-01T04:59:59Z').open === true);
  const feb = at('2027-02-01T05:00:00Z');
  check('window: Feb 1 is closed, next April 1, 2027 (after the March clock change, so EDT)', !feb.open && feb.opensLabel === 'April 1, 2027' && feb.opensAt === Date.parse('2027-04-01T04:00:00Z'), JSON.stringify(feb));
  check('window: July is open and Aug is closed with next October', at('2027-07-15T12:00:00Z').open && at('2027-08-01T12:00:00Z').opensLabel === 'October 1, 2027');
  const nov27 = at('2027-11-15T12:00:00Z');
  check('window: November 2027 rolls to January 1, 2028', !nov27.open && nov27.opensLabel === 'January 1, 2028', JSON.stringify(nov27));
  for (const bad of [NaN, undefined, null, 'x', Infinity]) {
    const w = updateWindowAt(bad);
    check(`window: a clock that is not a number (${String(bad)}) is closed with no date`, w.open === false && w.opensAt === null && w.opensLabel === '');
  }
}

// 2. The page. The built update.html through functions/update.js with a fixed clock.
const builtPath = 'dist/community/update.html';
check('built output exists (run npm run build first)', existsSync(builtPath), builtPath);
if (existsSync(builtPath)) {
  const html = readFileSync(builtPath, 'utf8');
  const env = { ASSETS: { fetch: async () => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }) } };
  const realNow = Date.now;
  const get = async (iso, host = 'joinwestpeek.com') => {
    Date.now = () => Date.parse(iso);
    try {
      const r = await updateRoute.onRequestGet({ request: new Request(`https://${host}/update`), env });
      return await r.text();
    } finally { Date.now = realNow; }
  };
  const closed = await get('2026-12-23T18:00:00Z');
  check('page: closed in December, the form is not on the wire', !/name="okay_to_share_publicly"/.test(closed) && !/id="update-form-wrap"/.test(closed));
  check('page: closed in December, it says January 1, 2027 and never October', /Opens January 1, 2027/.test(closed) && /opens January 1, 2027 and stays open/.test(closed) && !/October/.test(closed.replace(/<meta[^>]*>|<script[\s\S]*?<\/script>/g, '')), closed.match(/wpc-placeholder[\s\S]{0,400}/)?.[0]);
  check('page: closed, no placeholder wording is left behind', !/data-update-opens/.test(closed));
  const open = await get('2027-01-10T18:00:00Z');
  check('page: open in January, the form is served', /id="update-form-wrap"/.test(open) && /name="okay_to_share_publicly"/.test(open));
  const preview = await get('2026-12-23T18:00:00Z', 'work-x.west-peek-community.pages.dev');
  check('page: a *.pages.dev preview always has the form', /id="update-form-wrap"/.test(preview));
}

// 3. Built output, all three sites.
for (const site of ['community', 'ventures', 'productions']) {
  const dir = join('dist', site);
  if (!existsSync(join(dir, '404.html'))) { check(`${site}: 404.html exists`, false); continue; }
  const index = readFileSync(join(dir, 'index.html'), 'utf8');
  const nf = readFileSync(join(dir, '404.html'), 'utf8');
  const name = (index.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || '').split(/\s+[|\u2014-]\s+/)[0].trim();
  check(`${site} 404: has a real site name to compare`, name.length > 3 && name !== 'This site', name);
  check(`${site} 404: the title, the description and the home link say "${name}", never "This site"`,
    nf.includes(`Page not found &middot; ${name}`) && nf.includes(`could not be found on ${name}.`) && nf.includes(`Return to ${name}`) && !/This site/.test(nf));
}
{
  const bad = [];
  for (const site of ['community', 'ventures', 'productions']) {
    const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.html') ? [join(d, e.name)] : []);
    for (const f of walk(join('dist', site))) {
      const ld = readFileSync(f, 'utf8').match(/<script type="application\/ld\+json" data-wp-identity>([\s\S]*?)<\/script>/)?.[1];
      if (!ld) continue;
      const names = [...ld.matchAll(/"name": "([^"]*)"/g)].map((m) => m[1]);
      if (names.some((n) => /&[a-z#0-9]+;/i.test(n))) bad.push(f);
    }
  }
  check('JSON-LD names carry no HTML entities (it is not HTML)', bad.length === 0, bad.slice(0, 3).join(', '));
  const ldNames = (f) => [...readFileSync(f, 'utf8').matchAll(/"name": "([^"]*)"/g)].map((m) => m[1]);
  check('JSON-LD: a page whose <title> has data-edit gets its own title as its name', ldNames('dist/community/about.html').includes('The History of West Peek | West Peek Community'), ldNames('dist/community/about.html').join(' / '));
  check('JSON-LD: "&amp;" in a title is written as "&"', ldNames('dist/community/give-and-take.html').includes('Give & Take | West Peek Community'), ldNames('dist/community/give-and-take.html').join(' / '));
  check('JSON-LD: the 404 name has a real "·", not "&middot;"', ldNames('dist/community/404.html').some((n) => n.startsWith('Page not found \u00b7 West Peek Community')), ldNames('dist/community/404.html').join(' / '));
}
{
  const join_ = readFileSync('dist/community/join.html', 'utf8');
  const home = readFileSync('dist/community/index.html', 'utf8');
  for (const [label, html] of [['join', join_], ['home signup', home]]) {
    check(`${label}: a privacy line with a link sits by the Join button`, /We don(&rsquo;|’|')t sell what you share here\. <a href="\/privacy">/.test(html) && html.indexOf('/privacy">How we handle') > html.indexOf('data-member-count>Join West Peek</button>') - 400);
  }
  const css = readFileSync('dist/community/assets/community.css', 'utf8');
  const rule = css.match(/\.wpc-form input, \.wpc-form select, \.wpc-form textarea \{([^}]*)\}/)?.[1] || '';
  check('css: form text is 16px or more (iOS zooms the page below that)', /font-size:\s*1rem/.test(rule) && !/font-size:\s*\.9/.test(rule), rule.trim().slice(0, 160));
  check('css: footer links and the menu button are 44px tap targets', /\.wpc-footer__links a \{[^}]*display: inline-block;[^}]*padding: \.8rem/.test(css) && /\.wpc-nav__toggle \{[^}]*min-height: 44px/.test(css));
  const logos = [];
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.html') ? [join(d, e.name)] : []);
  for (const f of walk('dist/community')) {
    for (const m of readFileSync(f, 'utf8').matchAll(/<img src="\/assets\/img\/community-monogram\.png"[^>]*>/g)) if (!/width="28" height="28"/.test(m[0])) logos.push(f);
  }
  check('every page gives the logo its 28x28 size (no layout jump while it loads)', logos.length === 0, logos.slice(0, 3).join(', '));
}

if (failures.length) {
  console.error(`FAIL ${failures.length}/${cases}`);
  for (const f of failures) console.error(' - ' + f);
  process.exit(1);
}
console.log(`ok ${cases} cases`);
