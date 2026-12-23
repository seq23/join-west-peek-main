/**
 * Site words + photos: which sites, which pages, which hosts.
 *
 * Asked for (9 Dec 2026): "build it for both sites; and add ability to change photos now; and make it
 * an email only passwordless login with an email code". Scooter: "a dashboard where I could go in and
 * maybe update integrity first ... I can just see the text box that says like core values".
 *
 * Two sites only: joinwestpeek.com (community) and westpeekproductions.com (productions). The ventures
 * site is never edited here (fund copy, securities risk): siteOf() answers null for it, so the middleware
 * and the editor do nothing there.
 *
 * Editable boxes are marked in the source HTML (data-edit="page.key", data-edit-img="page.key") by
 * scripts/site_words_key.mjs; scripts/validate_site_words.mjs keeps every mark text-only, out of forms,
 * nav and footer, and out of the locked pages below.
 */
import { siteForHost } from '../../api/lead.js';

/** The editor's address on both sites. Not /admin; checked free on both live sites, 9 Dec 2026. */
export const EDITOR_PATH = '/edit-7k3q';
/** Where replaced photos are served from (R2 via functions/site-photos/[name].js). */
export const PHOTO_PATH = '/site-photos';

/**
 * Pages the editor lists, in the order Scooter sees them. Not listed, so locked: privacy (legal), The
 * Update (a consent form whose dates are set by its own script), the form and episode/workshop
 * templates (built from data files), and every ventures page.
 */
export const SITE_PAGES = Object.freeze({
  community: Object.freeze([
    { path: '/', file: 'index.html', name: 'Home' },
    { path: '/about', file: 'about.html', name: 'About (our history)' },
    { path: '/join', file: 'join.html', name: 'Join' },
    { path: '/give-and-take', file: 'give-and-take.html', name: 'Give and Take' },
    { path: '/episodes', file: 'episodes.html', name: 'Podcast episodes' },
    { path: '/pitch', file: 'pitch.html', name: 'Pitch competitions' },
    { path: '/workshops', file: 'workshops.html', name: 'Workshops' },
    { path: '/welcome', file: 'welcome.html', name: 'Welcome (after joining)' }
  ]),
  productions: Object.freeze([
    { path: '/', file: 'index.html', name: 'Home' },
    { path: '/about', file: 'about.html', name: 'About' },
    { path: '/what-we-do', file: 'what-we-do.html', name: 'What we do' },
    { path: '/work', file: 'work.html', name: 'Our work' },
    { path: '/get-in-touch', file: 'get-in-touch.html', name: 'Get in touch' },
    { path: '/event-production-cost', file: 'event-production-cost.html', name: 'Guide: event production cost' },
    { path: '/how-to-choose-a-virtual-event-platform', file: 'how-to-choose-a-virtual-event-platform.html', name: 'Guide: choosing a virtual event platform' },
    { path: '/in-house-vs-agency-event-production', file: 'in-house-vs-agency-event-production.html', name: 'Guide: in-house vs agency' },
    { path: '/virtual-event-planning-checklist', file: 'virtual-event-planning-checklist.html', name: 'Guide: virtual event planning checklist' }
  ])
});
/** Never listed and never keyed (validate_site_words.mjs fails a mark on any of them). */
export const LOCKED_FILES = Object.freeze({
  community: ['privacy.html', 'update.html', 'form-page.html', 'episode-template.html', 'workshop-template.html'],
  productions: ['privacy.html']
});

const PREVIEW_SUFFIX = { community: '.west-peek-community.pages.dev', productions: '.west-peek-productions.pages.dev' };

/** 'community' | 'productions' | null. Ventures and unknown hosts are null: nothing is edited there. */
export function siteOf(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1') return null; // local runs name their site through SITE_WORDS_LOCAL_SITE
  const site = siteForHost(h);
  return site === 'community' || site === 'productions' ? site : null;
}
/** The site for this request, including a local run (wrangler pages dev) that names its site in env. */
export function siteFor(url, env) {
  const h = url.hostname.toLowerCase();
  if ((h === 'localhost' || h === '127.0.0.1') && ['community', 'productions'].includes(env?.SITE_WORDS_LOCAL_SITE)) return env.SITE_WORDS_LOCAL_SITE;
  return siteOf(h);
}
/**
 * A preview of one of the two Pages projects, or a local run. Anything else counts as production
 * (fail closed): the test sign-in and TEST-marked mail exist only here.
 *
 * A host name alone cannot tell: a production deployment's own <hash>.<project>.pages.dev address
 * serves the production environment too (functions/api/lead.js says the same). So a pages.dev host is
 * a preview only when its environment also carries EDITOR_TEST_ON="on", which `site-words:setup --env
 * preview` sets on the PREVIEW environment only (and the production run removes if found there).
 */
export function isPreviewHost(hostname, env) {
  const h = String(hostname || '').toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1') return true;
  if (String(env?.EDITOR_TEST_ON || '').trim() !== 'on') return false;
  return Object.values(PREVIEW_SUFFIX).some((s) => h.endsWith(s));
}

/** '/about', '/about.html', '/about/' → '/about'; '/index.html' → '/'. */
export function pagePath(pathname) {
  let p = String(pathname || '/');
  if (p.endsWith('/index.html')) p = p.slice(0, -'index.html'.length);
  if (p.endsWith('.html')) p = p.slice(0, -5);
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}
export function pageFor(site, pathname) {
  const want = pagePath(pathname);
  return (SITE_PAGES[site] || []).find((p) => p.path === want) || null;
}
