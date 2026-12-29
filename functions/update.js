/**
 * Gates The Update form on joinwestpeek.com to its quarterly window.
 *
 * The site is a static build that ships once and serves for months, so the
 * only way for the form to be genuinely ABSENT from the page before the
 * window opens - not just hidden by CSS, which still puts every question on
 * the wire for anyone who looks - is to strip it server-side, per request,
 * before the static HTML reaches the visitor. sites/community/update.html
 * marks the form with <!-- UPDATE_FORM_START --> / <!-- UPDATE_FORM_END -->;
 * this reads the built page through the Pages static asset binding and
 * slices between those markers when the window is closed.
 *
 * *.pages.dev preview hosts always get the form (Scooter needs to see it on
 * the preview link the night this ships, before Oct 1) - see the plan, "Show
 * me that form".
 *
 * The window (functions/_lib/update-window.mjs): the first of January, April, July and October,
 * 00:00 to the end of that month, America/New_York. Closed, the page also says the real next date.
 */
import { fetchCurrentUpdate } from './_lib/network-os.mjs';
import { serveFormPage } from './_lib/form-page.mjs';
import { siteForHost, isLocalHost, previewReadEnv } from './api/lead.js';
import { updateWindowAt } from './_lib/update-window.mjs';

const START_MARKER = '<!-- UPDATE_FORM_START -->';
const END_MARKER = '<!-- UPDATE_FORM_END -->';

/**
 * An Update form made in Network OS wins while it is open (Scooter, 28 Nov 2026: "This is also where
 * I make Update forms."): Network OS's /api/intake/forms/current-update answers with it, and it is
 * drawn here in the community form page, its answers going to the review queue. No open Update form
 * there (404), or Network OS not configured or not answering: the built update.html below, exactly
 * as before, so /update is never blank.
 */
export async function onRequestGet({ request, env }) {
  // functions/ is shared by all three Pages projects: /update is the community site's only. Ventures
  // and Productions get their own static answer (their 404) and never a Network OS call.
  const reqHost = new URL(request.url).hostname;
  if (siteForHost(reqHost) !== 'community' && !isLocalHost(reqHost)) return env.ASSETS.fetch(request);
  const current = await fetchCurrentUpdate(previewReadEnv(env || {}, request));
  if (current.state === 'ok') {
    const slug = String(current.data?.form?.slug || '');
    return serveFormPage({ request, env, slug, got: current });
  }
  if (current.state !== 'not_found' && current.state !== 'not_configured') {
    console.error('update: Network OS did not answer for the current Update form; serving the built page', JSON.stringify({ state: current.state, status: current.status }));
  }
  const res = await env.ASSETS.fetch(request);
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('text/html')) return res;

  const host = new URL(request.url).hostname;
  if (host.endsWith('.pages.dev')) return res; // preview: always show, per Scooter

  const win = updateWindowAt(Date.now());
  if (win.open) return res; // window open: ship as-is

  const html = await res.text();
  const start = html.indexOf(START_MARKER);
  const end = html.indexOf(END_MARKER);
  if (start === -1 || end === -1 || end < start) return new Response(html, res); // markers missing: fail open rather than corrupt the page (the body is already read, so it is re-wrapped)

  let stripped = html.slice(0, start) + html.slice(end + END_MARKER.length);
  // Say the real next date, not a stale one. No date known: the page keeps its timeless wording.
  if (win.opensLabel) stripped = stripped.split('<span data-update-opens>at the start of next quarter</span>').join(win.opensLabel);
  return new Response(stripped, res);
}
