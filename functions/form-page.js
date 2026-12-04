/** The form shell (sites/community/form-page.html) is never a page of its own: 404, like any unknown path. */
export async function onRequestGet({ request, env }) {
  const res = await env.ASSETS.fetch(new URL('/404.html', request.url).toString());
  return new Response(res.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
}
