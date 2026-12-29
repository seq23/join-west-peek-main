/**
 * GET /f/<slug>: a form made and published in Network OS, drawn on joinwestpeek.com (Scooter,
 * 28 Nov 2026: "Publishing a form creates its page on joinwestpeek.com, so I don't need to ask
 * anyone to build it."). Read from Network OS on every request (no-store), so publishing, an edited
 * question, or closing the form shows on the next load with no build. Open: the form. Closed: "This
 * form is closed". Unknown: 404 in plain words. Network OS unreachable: 503 in plain words.
 * The page shell is the built sites/community/form-page.html (nav, footer, GA4, privacy link).
 */
import { siteForHost, isLocalHost, previewReadEnv } from '../api/lead.js';
import { fetchForm } from '../_lib/network-os.mjs';
import { validSlug, SAMPLE_SLUG } from '../_lib/site-forms.mjs';
import { serveFormPage } from '../_lib/form-page.mjs';

export async function onRequestGet({ request, env, params }) {
  const host = new URL(request.url).hostname;
  if (siteForHost(host) !== 'community' && !isLocalHost(host)) return env.ASSETS.fetch(request);
  const slug = String(params.slug || '').toLowerCase();
  if (!validSlug(slug)) return serveFormPage({ request, env, slug, got: { state: 'not_found' } });
  const got = slug === SAMPLE_SLUG ? { state: 'not_found' } : await fetchForm(previewReadEnv(env, request), slug);
  return serveFormPage({ request, env, slug, got });
}
