/**
 * GET /api/give-take/board: the Give and Take board on joinwestpeek.com.
 * Network OS's approved asks only ({ id, ask, help, approved }), passed through field by field so
 * nothing else Network OS might send can reach the page: never a name, an email, a row number or an
 * avatar (Scooter, 28 Nov 2026: "Asks stay anonymous and business only"). `id` is the ask's public
 * id, which "I can help with this" sends back as ask_id. Read fresh every time (no-store), so an
 * approval in Network OS shows on the next reload on any device.
 * Network OS not configured or not answering: 503, so the page says so in plain words.
 */
import { siteForHost, previewReadEnv } from '../lead.js';
import { fetchBoard } from '../../_lib/network-os.mjs';

function json(body, status) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}/;

/** Only these four fields, each checked; a row that fails any check is left out. */
export function boardRows(list) {
  return (Array.isArray(list) ? list : []).slice(0, 100).flatMap((r) => {
    const id = String(r?.id ?? '');
    const ask = String(r?.ask ?? '').trim().slice(0, 1000);
    if (!ID_RE.test(id) || !ask) return [];
    const help = typeof r.help === 'string' && r.help.trim() ? r.help.trim().slice(0, 40) : null;
    const approved = DAY_RE.test(String(r.approved || '')) ? String(r.approved).slice(0, 10) : null;
    return [{ id, ask, help, approved }];
  });
}

export async function onRequestGet({ request, env }) {
  if (siteForHost(new URL(request.url).hostname) !== 'community') return json({ ok: false, error: 'not_found' }, 404);
  const got = await fetchBoard(previewReadEnv(env || {}, request));
  if (got.state !== 'ok') {
    console.error(`give and take board${got.state === 'not_configured' ? ' NAMED_STOP=NETWORK_OS_INTAKE_NOT_CONFIGURED' : ''}`, JSON.stringify({ state: got.state, status: got.status }));
    return json({ ok: false, error: 'unavailable', asks: [] }, 503);
  }
  return json({ ok: true, asks: boardRows(got.data.asks) }, 200);
}
