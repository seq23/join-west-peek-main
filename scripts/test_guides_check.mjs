// Proves each guide check goes red on the exact failure it names. Works on a copy of the real site and
// a tiny fake source repo, so it never needs the 6,000-page source. Run: node scripts/test_guides_check.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkGuides, SLUGS } from './lib/guides-check.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guides-test-'));
const siteDir = path.join(tmp, 'site'); const distDir = path.join(tmp, 'dist'); const src = path.join(tmp, 'src');
fs.cpSync(path.join(root, 'sites/productions'), siteDir, { recursive: true });
fs.cpSync(path.join(root, 'dist/productions'), distDir, { recursive: true });
fs.mkdirSync(src);
fs.writeFileSync(path.join(src, 'a.html'), '<html><body><main><p>Nothing here matches any guide sentence at all, it is only filler text for the fixture page.</p></main></body></html>');
const mapFile = path.join(root, 'docs/virtualagency-301-map.txt');
const run = (o = {}) => checkGuides({ siteDir, distDir, sourceDir: src, mapFile, minSource: 1, ...o });
const g = (s) => path.join(siteDir, 'guides', s + '.html');
const slug = 'event-production-cost';
let failed = 0;
const expect = (name, res, re) => {
  const ok = re ? res.errors.some((e) => re.test(e)) : res.errors.length === 0;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' :: ' + JSON.stringify(res.errors.slice(0, 3))}`);
  if (!ok) failed++;
};
function mutate(name, file, fn, re) {
  const before = fs.readFileSync(file, 'utf8');
  const after = fn(before);
  if (after === before) { console.log(`FAIL ${name} :: mutation changed nothing`); failed++; return; }
  fs.writeFileSync(file, after);
  try { expect(name, run(), re); } finally { fs.writeFileSync(file, before); }
}

expect('clean site passes', run());
// the 12-word run: copy a real sentence from a guide into the source page
const text = fs.readFileSync(g(slug), 'utf8').match(/<p class="small">(Most agencies will not publish[^<]+)<\/p>/)[1];
fs.writeFileSync(path.join(src, 'copied.html'), `<html><body><main><p>${text}</p></main></body></html>`);
expect('copied 12-word run is caught', run(), /shares a 12-word run/);
fs.rmSync(path.join(src, 'copied.html'));
expect('missing source repo is a failure, not a pass', run({ sourceDir: path.join(tmp, 'nope') }), /source repo .* missing/);
expect('thin source repo is a failure', run({ minSource: 5 }), /only 1 pages/);
fs.writeFileSync(path.join(src, 'near.html'), `<html><body><main><p>${text.split(' ').slice(0, 11).join(' ')} then something else entirely follows here</p></main></body></html>`);
expect('an 11-word run is allowed', run());
fs.rmSync(path.join(src, 'near.html'));


{ const f = g('run-of-show'); const b = fs.readFileSync(f); fs.rmSync(f); expect('missing guide page', run(), /run-of-show: page missing/); fs.writeFileSync(f, b); }
mutate('wrong canonical', g(slug), (h) => h.replace('<link rel="canonical" href="https://westpeekproductions.com/guides/event-production-cost"/>', '<link rel="canonical" href="https://westpeekproductions.com/event-production-cost"/>'), /canonical/);
mutate('noindex', g(slug), (h) => h.replace('</head>', '<meta name="robots" content="noindex"/></head>'), /noindex/);
mutate('data-edit mark', g(slug), (h) => h.replace('<h1', '<h1 data-edit="x"'), /data-edit/);
mutate('h1 not a question', g(slug), (h) => h.replace('cost?</h1>', 'cost</h1>'), /not the searcher/);
mutate('byline removed', g(slug), (h) => h.replace('By Scooter, founder, West Peek Productions', 'By the team'), /byline/);
mutate('checked date removed', g(slug), (h) => h.replace(/Checked [A-Z][a-z]+ 20\d\d/, 'Checked'), /Checked <Month Year>/);
mutate('price without directional note', g('webinar-production'), (h) => h.replace(/\(directional, not a quote\)/g, ''), /directional/);
mutate('CTA changed', g(slug), (h) => h.replace('Scooter replies with where it lands in the band.', 'Reply soon.'), /CTA block/);
mutate('CTA link removed', g(slug), (h) => h.replace('class="wpp-btn" href="/get-in-touch"', 'class="wpp-btn" href="/work"'), /CTA does not link/);
mutate('email on page', g(slug), (h) => h.replace('<main', '<main data-x="1"').replace('</main>', '<p>write hello@example.com</p></main>'), /email/);
mutate('banned word best', g(slug), (h) => h.replace('</main>', '<p>Our best work.</p></main>'), /banned wording "best"/);
mutate('banned word partner', g(slug), (h) => h.replace('</main>', '<p>Our partner.</p></main>'), /partner/);
mutate('client name', g(slug), (h) => h.replace('</main>', '<p>We did this for Nike.</p></main>'), /client/);
mutate('form added', g(slug), (h) => h.replace('</main>', '<form></form></main>'), /form, input or pop-up/);
mutate('answer is three sentences', g(slug), (h) => h.replace('<div class="answer-box">', '<div class="answer-box"><p>Extra one. Extra two. Extra three.</p>'), /two sentences/);
mutate('glance lacks Staffing', g(slug), (h) => h.replace('<dt>Staffing</dt>', '<dt>Crew</dt>'), /lacks Staffing/);
mutate('related links dropped to one', g(slug), (h) => h.replace(/ *<a href="\/guides\/(in-house-vs-agency-event-production|hybrid-event-production)">.*\n/g, ''), /related/);
mutate('Article JSON-LD removed', g(slug), (h) => h.replace('"@type":"Article"', '"@type":"WebPage"'), /Article JSON-LD missing/);
mutate('table does not stack', g(slug), (h) => h.replace(/ data--stack/g, ''), /does not stack/);
mutate('hub drops a guide', g('index'), (h) => h.replace('href="/guides/run-of-show"', 'href="/guides/"'), /hub does not link/);
mutate('hub growth line removed', g('index'), (h) => h.replace('And unlike most agencies, we publish our prices.', ''), /growth line/);
mutate('run-of-show csv missing', g('run-of-show'), (h) => h.replace('/guides/downloads/run-of-show-template.csv', '/guides/downloads/gone.csv'), /template file is missing/);
mutate('nav lacks Guides', path.join(siteDir, 'about.html'), (h) => h.replace('<a href="/guides/">Guides</a>', ''), /about.html: main nav lacks Guides/);
mutate('Guides in wrong nav slot', path.join(siteDir, 'about.html'), (h) => h.replace('<a href="/guides/">Guides</a>', '').replace(/(<nav class="wpp-nav"[^>]*>)/, '$1<a href="/guides/">Guides</a>'), /must sit between/);
mutate('footer lacks Guides', path.join(siteDir, 'index.html'), (h) => h.replace(/<li><a href="\/guides\/">Guides<\/a><\/li>/, ''), /footer lacks Guides/);
mutate('old guide URL no longer redirects', path.join(siteDir, '_redirects'), (h) => h.replace(/^\/event-production-cost\s+\/guides\/event-production-cost/m, '/event-production-cost /about'), /must 301/);
mutate('redirect chain', path.join(siteDir, '_redirects'), (h) => h + '\n/guides/event-production-cost /about 301\n', /chain/);
mutate('llms.txt drops a guide', path.join(siteDir, 'llms.txt'), (h) => h.replace('https://westpeekproductions.com/guides/run-of-show', 'x'), /llms.txt does not list/);
mutate('sitemap lacks a guide', path.join(distDir, 'sitemap.xml'), (h) => h.replace('<loc>https://westpeekproductions.com/guides/run-of-show</loc>', ''), /sitemap lacks/);
{ const bad = path.join(tmp, 'map.txt'); fs.writeFileSync(bad, fs.readFileSync(mapFile, 'utf8').split('\n').filter((l) => !l.includes('/guides/run-of-show')).join('\n'));
  expect('301 map missing a guide', run({ mapFile: bad }), /no old URL reaches \/guides\/run-of-show/);
  fs.writeFileSync(bad, fs.readFileSync(mapFile, 'utf8').replace(/ 301\n/, ' 302\n')); expect('301 map with a 302', run({ mapFile: bad }), /not a 301/);
  fs.writeFileSync(bad, 'x'); expect('301 map unreadable rows are refused', run({ mapFile: path.join(tmp, 'absent.txt') }), /301 map missing/); }
expect('13 guides are all checked', { errors: SLUGS.length === 13 ? [] : ['x'] });
fs.rmSync(tmp, { recursive: true, force: true });
if (failed) { console.error(`test_guides_check: ${failed} failed`); process.exit(1); }
console.log('test_guides_check: all checks go red on their own failure');
