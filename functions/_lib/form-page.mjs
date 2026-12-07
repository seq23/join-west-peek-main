/**
 * Serves one form page: the built shell (sites/community/form-page.html) with the form, or its
 * plain-words state, drawn in (functions/_lib/site-forms.mjs pageFor). Used by /f/<slug> and /update.
 */
import { isPreviewHost } from '../api/lead.js';
import { pageFor } from './site-forms.mjs';

export async function serveFormPage({ request, env, slug, got }) {
  const shellRes = await env.ASSETS.fetch(new URL('/form-page', request.url).toString());
  if (!shellRes.ok) {
    console.error('form page: the built shell is missing', shellRes.status);
    return new Response('This form cannot load right now. Please try again shortly.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
  const shell = await shellRes.text();
  const out = pageFor(shell, got, { slug, preview: isPreviewHost(new URL(request.url).hostname) });
  if (!out) return new Response('This form cannot load right now. Please try again shortly.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return new Response(out.html, { status: out.status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
}
