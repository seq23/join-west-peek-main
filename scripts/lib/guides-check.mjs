// Checks for the Productions planning guides (/guides/). Her ruling and the panel's Decision 5 (Dec 2026):
// every guide is written new, so no 12-word run may match a page of the old virtualagency-os source repo;
// and each guide carries the parts a buyer needs. A failed read is an error, never a pass.
import fs from 'node:fs';
import path from 'node:path';

export const SLUGS = [
  'what-is-virtual-event-production', 'virtual-event-planning-checklist', 'how-to-choose-a-virtual-event-platform',
  'hybrid-event-platforms', 'in-house-vs-agency-event-production', 'event-production-cost', 'webinar-production',
  'hybrid-event-production', 'virtual-summit-production', 'how-to-host-a-virtual-event', 'virtual-event-management',
  'run-of-show', 'virtual-event-rehearsal-and-backup'
];
export const SITE = 'https://westpeekproductions.com';
export const RUN = 12;
const CLIENTS = ['NCTA', 'Executive Leadership Council', 'Artemis Real Estate', 'AT&T', 'Clinton Global Initiative', 'Edison Electric Institute',
  'Foundation for the Mid South', 'Fund II Foundation', 'Greater Memphis Chamber', 'Harvard', 'Martin Trust', 'Morehouse', 'Nike',
  'Robert F. Kennedy', 'Teladoc', 'Creative Collective', 'Robertson Scholars', 'TNTP', 'Waste Management', 'Fortune 500', 'large business school'];
const read = (f) => fs.readFileSync(f, 'utf8');

export function mainText(html) {
  const m = html.match(/<main[\s\S]*?<\/main>/i);
  let t = m ? m[0] : (html.match(/<body[\s\S]*<\/body>/i) || [html])[0];
  t = t.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ');
  return t.replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&middot;/g, ' ').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim();
}
export const words = (text) => text.toLowerCase().split(/[^a-z0-9$]+/).filter(Boolean);

function listHtml(dir) {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (e.name.endsWith('.html')) out.push(p);
  } };
  walk(dir);
  return out;
}

/** Shared RUN-word runs between each guide and the source corpus. Returns {sharedByGuide, pages}. */
export function sharedRuns(guideTexts, sourceDir) {
  const files = listHtml(sourceDir);
  const sets = new Map();
  for (const [slug, text] of Object.entries(guideTexts)) {
    const w = words(text); const s = new Map();
    for (let i = 0; i + RUN <= w.length; i++) s.set(w.slice(i, i + RUN).join(' '), i);
    sets.set(slug, s);
  }
  const hits = {};
  for (const f of files) {
    const w = words(mainText(read(f)));
    for (let i = 0; i + RUN <= w.length; i++) {
      const k = w.slice(i, i + RUN).join(' ');
      for (const [slug, s] of sets) if (s.has(k)) (hits[slug] ||= []).push({ run: k, source: path.relative(sourceDir, f) });
    }
  }
  return { hits, pages: files.length };
}

const jsonLd = (html) => [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => { try { return JSON.parse(m[1]); } catch { return null; } });
const sentences = (t) => t.split(/(?<=[.!?])\s+/).filter(Boolean);

export function checkGuides({ siteDir, sourceDir, distDir, mapFile, minSource = 500 }) {
  const errors = []; const warnings = [];
  const E = (m) => errors.push(m); const W = (m) => warnings.push(m);
  const guidesDir = path.join(siteDir, 'guides');
  const pages = [...SLUGS.map((s) => [s, path.join(guidesDir, s + '.html')]), ['hub', path.join(guidesDir, 'index.html')]];
  const texts = {};
  for (const [slug, f] of pages) {
    if (!fs.existsSync(f)) { E(`${slug}: page missing (${path.relative(siteDir, f)})`); continue; }
    const html = read(f); const text = mainText(html); const hub = slug === 'hub'; texts[slug] = text;
    const url = hub ? `${SITE}/guides/` : `${SITE}/guides/${slug}`;
    const tag = (m) => E(`${slug}: ${m}`);
    if (!html.includes(`<link rel="canonical" href="${url}"/>`)) tag(`canonical is not ${url}`);
    if (/noindex/i.test(html)) tag('page is noindex');
    if (/data-edit/.test(html)) tag('carries data-edit marks (guides are not in the site-words editor)');
    if ((html.match(/<h1[ >]/g) || []).length !== 1) tag('needs exactly one h1');
    const h1 = (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || '';
    if (!hub && !/\?\s*$/.test(h1.replace(/<[^>]+>/g, ''))) tag('h1 is not the searcher\'s question (no question mark)');
    if (!/By Scooter, founder, West Peek Productions/.test(text)) tag('byline "By Scooter, founder, West Peek Productions" missing');
    if (!/Checked (January|February|March|April|May|June|July|August|September|October|November|December) 20\d\d/.test(text)) tag('"Checked <Month Year>" missing');
    const fi = text.search(/\$\d/);
    if (fi >= 0 && !/directional, not a quote/i.test(text.slice(Math.max(0, fi - 250), fi + 300))) tag('first price has no "directional, not a quote" beside it');
    if (fi < 0) tag('no price on the page');
    if (!/Planning one\? Send us the date, the audience size and the format\. Scooter replies with where it lands in the band\./.test(text)) tag('end CTA block text missing');
    if (!/<a class="wpp-btn" href="\/get-in-touch">/.test(html)) tag('CTA does not link to /get-in-touch');
    if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text) || /mailto:/i.test(html)) tag('an email address is on the page (use the form)');
    for (const [re, label] of [[/\bbest\b/i, '"best"'], [/\bleading\b/i, '"leading"'], [/#1\b/, '"#1"'], [/\bpartners?(ship)?\b/i, '"partner" wording'], [/\baffiliate\b/i, 'affiliate wording'], [/\boperating system\b/i, '"operating system"'], [/\bvirtual agency\b/i, '"virtual agency"']])
      if (re.test(text)) tag(`banned wording ${label}`);
    for (const c of CLIENTS) if (text.includes(c)) tag(`names a client or an anonymised client claim: "${c}"`);
    if (/<form|<input|<dialog/i.test(html)) tag('has a form, input or pop-up (no email gate, no pop-up)');
    if (!/<script type="application\/ld\+json">/.test(html)) tag('no JSON-LD');
    const ld = jsonLd(html);
    if (ld.includes(null)) tag('JSON-LD does not parse');
    const types = ld.filter(Boolean).map((o) => o['@type']);
    if (!hub) {
      if (!types.includes('Article')) tag('Article JSON-LD missing');
      const a = ld.find((o) => o && o['@type'] === 'Article');
      if (a && !(a.headline && a.author && a.publisher && a.datePublished && a.dateModified)) tag('Article JSON-LD lacks headline, author, publisher or dates');
      if (a && a.headline && a.headline !== h1.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&')) tag('Article headline differs from the h1');
      const box = (html.match(/<div class="answer-box">([\s\S]*?)<\/div>/) || [])[1];
      if (!box) tag('answer box missing');
      else { const body = mainText(box.replace(/<p class="answer-label">[\s\S]*?<\/p>/, '')); if (sentences(body).length !== 2) tag(`direct answer must be two sentences (found ${sentences(body).length})`); }
      for (const l of ['Price', 'Timeline', 'Staffing']) if (!new RegExp(`<dt>${l}</dt><dd>[^<]`).test(html)) tag(`At a glance lacks ${l}`);
      if (!/<div class="callout" data-practice>[\s\S]*?<p>[^<]{60,}/.test(html)) tag('no "from our own shows" specific');
      const rel = [...(html.match(/<div class="related-grid">([\s\S]*?)<\/div>/) || [, ''])[1].matchAll(/href="\/guides\/([a-z0-9-]+)"/g)].map((m) => m[1]);
      if (rel.length < 2 || rel.length > 3) tag(`needs 2 or 3 related guides (has ${rel.length})`);
      for (const r of rel) if (!SLUGS.includes(r) || r === slug) tag(`related link /guides/${r} does not resolve to another guide`);
      const wc = words(text).length; if (wc < 630 || wc > 1540) W(`${slug}: ${wc} words (target 700 to 1,400)`);
    } else {
      if (!types.includes('BreadcrumbList')) tag('BreadcrumbList missing');
      for (const s of SLUGS) if (!html.includes(`href="/guides/${s}"`)) tag(`hub does not link /guides/${s}`);
      for (const g of ['Plan it', 'Price it', 'Run it']) if (!html.includes(`<h2>${g}</h2>`)) tag(`hub group "${g}" missing`);
      if (!text.includes('More than 400 virtual and hybrid events since 2020. And unlike most agencies, we publish our prices.')) tag('hub growth line missing');
    }
    if (!hub) {
      if (!types.includes('BreadcrumbList')) tag('BreadcrumbList JSON-LD missing');
      const b = ld.find((o) => o && o['@type'] === 'BreadcrumbList');
      if (b && b.itemListElement.length !== 3) tag('BreadcrumbList needs 3 items');
    }
    for (const m of html.matchAll(/<table class="([^"]*)"/g)) if (!/data--stack/.test(m[1])) tag('table does not stack on phones (needs data--stack)');
    if (/<table/.test(html) && !/<td data-label="/.test(html)) tag('table cells lack data-label');
    if (slug === 'run-of-show') {
      const d = html.match(/href="(\/guides\/downloads\/[^"]+\.csv)"/);
      if (!d) tag('run-of-show template download link missing');
      else if (!fs.existsSync(path.join(siteDir, d[1]))) tag('run-of-show template file is missing');
    }
  }
  // site-wide: nav and footer carry Guides on every page, privacy link in every footer.
  for (const f of listHtml(siteDir)) {
    const rel = path.relative(siteDir, f); const html = read(f);
    const nav = (html.match(/<nav class="wpp-nav"[\s\S]*?<\/nav>/) || [''])[0];
    const foot = (html.match(/<nav aria-label="Explore">[\s\S]*?<\/nav>/) || [''])[0];
    if (!nav) { if (rel !== '404.html') E(`${rel}: main nav not found`); continue; }
    const order = [...nav.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]);
    const gi = order.indexOf('/guides/');
    if (gi < 0) E(`${rel}: main nav lacks Guides`);
    else if (order[gi - 1] !== '/what-we-do' || order[gi + 1] !== '/about') E(`${rel}: Guides must sit between Capabilities and About`);
    if (!foot.includes('href="/guides/"')) E(`${rel}: footer lacks Guides`);
    if (!/<footer[\s\S]*href="\/privacy"/.test(html)) E(`${rel}: footer lacks the privacy link`);
  }
  // redirects: the four hidden guides go to /guides/<slug> in one hop.
  const rf = path.join(siteDir, '_redirects'); const rmap = new Map();
  if (!fs.existsSync(rf)) E('_redirects missing');
  else for (const line of read(rf).split('\n')) { const p = line.trim().split(/\s+/); if (p.length >= 3 && p[0].startsWith('/')) rmap.set(p[0], p[1]); }
  for (const s of ['event-production-cost', 'how-to-choose-a-virtual-event-platform', 'in-house-vs-agency-event-production', 'virtual-event-planning-checklist'])
    for (const src of [`/${s}`, `/${s}.html`]) if (rmap.get(src) !== `/guides/${s}`) E(`_redirects: ${src} must 301 to /guides/${s}`);
  for (const [src, to] of rmap) if (rmap.has(to)) E(`_redirects: ${src} -> ${to} is a chain (${to} redirects again)`);
  // 301 map for the old site: absolute apex https targets, one hop, every guide reached.
  if (mapFile) {
    if (!fs.existsSync(mapFile)) E(`301 map missing (${mapFile})`);
    else {
      const rows = read(mapFile).split('\n').filter(Boolean).map((l) => l.split(' '));
      const srcs = new Set(rows.map((r) => r[0])); const reached = new Set();
      const okTargets = new Set([...SLUGS.map((s) => `${SITE}/guides/${s}`), `${SITE}/guides/`, `${SITE}/about`, `${SITE}/what-we-do`, `${SITE}/work`]);
      if (srcs.size !== rows.length) E('301 map has a duplicate source');
      for (const [s, t, code] of rows) {
        if (code !== '301') E(`301 map: ${s} is not a 301`);
        if (!okTargets.has(t)) E(`301 map: ${s} targets ${t}, which is not a final apex page`);
        if (!s.startsWith('/')) E(`301 map: source ${s} is not a path`);
        if (!t.startsWith(SITE + '/')) E(`301 map: ${s} target must be an absolute apex URL (one hop, no chain)`);
        reached.add(t);
        if (!s.endsWith('.html') && s !== '/' && s !== '/case-studies/' && !srcs.has(s + '.html')) E(`301 map: ${s} has no .html twin`);
      }
      for (const s of SLUGS) if (!reached.has(`${SITE}/guides/${s}`)) E(`301 map: no old URL reaches /guides/${s}`);
    }
  }
  // llms.txt
  const lf = path.join(siteDir, 'llms.txt');
  if (!fs.existsSync(lf)) E('llms.txt missing');
  else { const l = read(lf); if (!l.startsWith('# ')) E('llms.txt must start with an H1'); for (const s of SLUGS) if (!l.includes(`${SITE}/guides/${s}`)) E(`llms.txt does not list /guides/${s}`); }
  // sitemap (built output)
  if (distDir) {
    const sf = path.join(distDir, 'sitemap.xml');
    if (!fs.existsSync(sf)) E('built sitemap.xml missing (run npm run build first)');
    else { const s = read(sf); for (const u of [...SLUGS.map((x) => `${SITE}/guides/${x}`), `${SITE}/guides/`]) if (!s.includes(`<loc>${u}</loc>`)) E(`sitemap lacks ${u}`); }
  }
  // 12-word runs against the source repo
  if (!sourceDir || !fs.existsSync(sourceDir)) E('source repo for the 12-word check is missing: cannot compare, so this is a failure, not a pass');
  else {
    const { hits, pages: n } = sharedRuns(texts, sourceDir);
    if (n < minSource) E(`source repo has only ${n} pages (need ${minSource}+); a thin source would pass anything`);
    for (const [slug, h] of Object.entries(hits)) E(`${slug}: shares a ${RUN}-word run with ${h[0].source}: "${h[0].run}" (${h.length} run(s))`);
  }
  return { errors, warnings };
}
