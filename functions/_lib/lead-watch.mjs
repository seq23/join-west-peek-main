// Hourly lead-form watch for westpeek.ventures and joinwestpeek.com (her ask, 9-10 Dec 2026: "P&P and
// WPV forms without failures"; from 10 Nov to 9 Dec 2026, 79 website leads reached the inbox but not
// the contacts tab, and nobody knew).
//
// Runs inside the west-peek-forms-mailer Worker on its own Cloudflare cron (WATCH_CRON, :25 past every
// hour UTC), so it fires when the Mac sleeps and on hours GitHub's schedule skips. Each run reads:
//   1. the lead ledger: one KV entry (binding ALARMS, prefix watch:lead:) per real submission, written
//      by the Worker's /report route (recordLead below) from the outcome lead.js reports after every
//      submission. Kept 3 days. It holds the site, form name, outcome codes and a SHA-256 hash of the
//      email (contactEmailHash), never a name or an address;
//   2. Cloudflare's own count of POST /api/lead answers by status on both sites (zone GraphQL
//      analytics), for the last 3 whole hours and the current one;
//   3. Network OS (POST /api/intake/site-form-check): which ledger leads, accepted 30 minutes ago or
//      more, own a row in the contacts tab. It sends hashes and gets back the hashes found.
// It emails her alert inbox (Worker secret WATCH_ALERT_TO, set from the vault, never in this public
// repo) the same hour when:
//   - a submission's contacts write failed (sheet_failed), or the handler crashed (handler_crashed);
//   - Cloudflare answered POST /api/lead with any 5xx;
//   - an accepted lead has no contacts row 30 minutes or more after it was sent (a TEST lead is
//     counted, never alerted: TEST rows are cleared by hand);
//   - a lead was LOST TO THE WATCH: in a whole hour, Cloudflare counted more 200 answers to POST
//     /api/lead on a site than the ledger holds accepted leads plus answered signed probes. Its
//     outcome never reached /report, so the contacts check above cannot see it. Only a real accepted
//     lead (or a kept form answer whose email failed) and a signed probe answer 200 (a dropped
//     cross-origin post answers 202); lead.js reports the status it answered, so the counts match
//     exactly when nothing is lost. A lead within milliseconds of :00 can land in the hour before
//     (the Function's clock vs Cloudflare's edge clock): rare, and it errs toward an alert. When Cloudflare samples a site's counts (CF_SAMPLED) this
//     compare is skipped for that site and the stop says so; any 5xx it saw is still alerted.
// Never a flood: every alert has a key kept in KV (watch:alert:<key>) and is emailed once. A 5xx hour
// that follows a 5xx hour on the same site is one outage: emailed when it starts, again at most once
// a day while it lasts. A lead still missing is a continuing problem: its key carries the Central
// day, so it is emailed at most once a day while it is missing (the ledger keeps it 3 days).
// "The watch couldn't check" (a NAMED STOP: missing secret, Cloudflare or Network OS unreadable,
// sampled counts, ledger unreadable, crash) is emailed once per Central day per reason; the parts it
// could still read are still checked and alerted. "The watch hasn't run in 2 hours" is watchAlive,
// run by the Worker's other crons (:55 every hour, and the 8 AM probe), once per Central day.
// An email that cannot go out is NAMED STOP [ALERT_NOT_SENT]; its alerts are not marked sent, so the
// next run tries again. Every run writes watch:run:<UTC hour> and watch:last_run (the proof it ran)
// and logs one census line: OUTPUT <n> POST /api/lead answers checked ...
// Private: counts, times, site, form name and ledger ids only; never a name, email or phone.

export const WATCH_CRON = '25 * * * *';
export const ALIVE_CRON = '55 * * * *';
export const WATCH_HOSTS = ['westpeek.ventures', 'joinwestpeek.com'];
export const HOURS = 3;
export const CONTACT_AFTER_MS = 30 * 60000;
export const LEDGER_TTL_S = 3 * 24 * 3600;
export const ALERT_TTL_S = 4 * 24 * 3600;
export const RUN_TTL_S = 30 * 24 * 3600;
export const DEAD_AFTER_MS = 2 * 3600000;
const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const EVENT_WINDOW_MS = 26 * HOUR_MS;
const CHECK_WITHIN_MS = LEDGER_TTL_S * 1000 - HOUR_MS;
export const LOST_AFTER_MS = 10 * 60000;
const MAX_PAGES = 20;
const SHEET_EXPECTED = new Set(['ok', 'failed', 'not_configured']);
const HASH = /^[0-9a-f]{64}$/;
export const NOS_ORIGIN = 'https://network.joinwestpeek.com';

export class NamedStop extends Error {
  constructor(reason, detail) { super(`NAMED STOP [${reason}] ${detail}`); this.reason = reason; }
}
const msg = (e) => String((e && e.message) || e).slice(0, 160);

/** The same hash Network OS computes (west-peek-network-os siteFormContact.ts contactEmailHash). */
export async function contactEmailHash(email) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`wpv-watch:${String(email ?? '').trim().toLowerCase()}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The watched site a request host belongs to, or '' (productions, previews and unknown hosts). */
export function watchedHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^www\./, '');
  return WATCH_HOSTS.includes(h) ? h : '';
}

const hourKey = (ms) => new Date(ms).toISOString().slice(0, 13);
const centralDay = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
const central = (ms, opts = {}) => new Date(ms).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...opts });

/**
 * The time a row is filed under: when the request reached the site (Cloudflare counts it there), when
 * lead.js says so and it is believable (up to 15 minutes before this report); else the report's own time.
 */
function filedAt(startedAt, now) {
  const started = Number(startedAt);
  return Number.isFinite(started) && started <= now && now - started <= 15 * 60000 ? started : now;
}

/**
 * A signed probe that /api/lead answered 200, kept in the ledger so the lost-lead compare can count it.
 * The ANSWERING site reports it (/probe-seen), so a probe sent by hand or after a deploy counts too:
 * when only the Worker's own probes were recorded, every other one read as a lost lead (Dec 2026).
 */
export async function recordProbe(kv, probe, now = Date.now()) {
  const h = watchedHost(probe && probe.host);
  if (!h) return 'not_watched';
  const at = filedAt(probe.started_at, now);
  await kv.put(`watch:lead:${String(at).padStart(13, '0')}:${crypto.randomUUID().slice(0, 8)}`, '', { metadata: { at, host: h, probe: true }, expirationTtl: LEDGER_TTL_S });
  return 'recorded';
}

// ---- the ledger (written by /report) ------------------------------------------------------------
/**
 * One ledger entry per real submission on a watched site. `outcome` is what lead.js reported; the
 * caller is already authenticated (FORMS_MAILER_SECRET), and every field is still checked here.
 * Returns 'recorded' | 'not_watched'; throws when KV refuses (the caller logs it).
 */
export async function recordLead(kv, outcome, now = Date.now()) {
  const host = watchedHost(outcome && outcome.host);
  if (!host || !outcome || outcome.probe) return 'not_watched';
  const sheet = ['ok', 'failed', 'not_configured', 'not_applicable', 'skipped', 'pending'].includes(outcome.sheet) ? outcome.sheet : 'none';
  const hash = HASH.test(String(outcome.email_hash || '')) ? outcome.email_hash : '';
  const delivered = outcome.delivered === true;
  const meta = {
    at: now, host, form: String(outcome.form || 'unknown').slice(0, 40), delivered, sheet,
    error: outcome.error ? String(outcome.error).slice(0, 40) : '',
    test: outcome.test === true,
    // The status the visitor was answered with, when lead.js says (200, 502, 503): the lost-lead compare.
    ...([200, 502, 503].includes(outcome.answered) ? { answered: outcome.answered } : {}),
    // A contacts row is expected when the lead was accepted and its site writes the contacts tab.
    ...(delivered && SHEET_EXPECTED.has(sheet) && hash ? { h: hash } : {})
  };
  meta.at = filedAt(outcome.started_at, now);
  const id = `${String(meta.at).padStart(13, '0')}:${crypto.randomUUID().slice(0, 8)}`;
  await kv.put(`watch:lead:${id}`, '', { metadata: meta, expirationTtl: LEDGER_TTL_S });
  return 'recorded';
}

async function listAll(kv, prefix, reason) {
  const out = [];
  let cursor;
  try {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const r = await kv.list({ prefix, ...(cursor ? { cursor } : {}) });
      for (const k of r.keys || []) out.push(k);
      if (r.list_complete !== false) return out;
      cursor = r.cursor;
    }
  } catch (e) { throw new NamedStop(reason, `KV list ${prefix}: ${msg(e)}`); }
  throw new NamedStop(reason, `KV list ${prefix}: more than ${MAX_PAGES} pages (not a full read)`);
}

export async function readLedger(kv) {
  const keys = await listAll(kv, 'watch:lead:', 'LEDGER_UNREADABLE');
  return keys.map((k) => ({ key: k.name, id: k.name.slice('watch:lead:'.length), expiration: k.expiration, ...(k.metadata || {}) }))
    .filter((e) => Number.isFinite(e.at));
}

// ---- Cloudflare ------------------------------------------------------------------------------------
async function getJson(fetchFn, url, init, reason, what) {
  let res; let body;
  try { res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(30000) }); body = await res.json(); } catch (e) {
    throw new NamedStop(reason, `${what}: ${msg(e).slice(0, 120)}`);
  }
  if (!res.ok) throw new NamedStop(reason, `${what}: HTTP ${res.status}`);
  return body;
}

/**
 * POST /api/lead answers per site, hour and status: { rows: [{host, hour, status, count}], sampled:
 * [hosts whose counts Cloudflare sampled] }. Sampled rows are kept: a 5xx seen in a sample is real.
 */
export async function readCloudflare(fetchFn, { token, start, end }) {
  const auth = { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
  const rows = [];
  const sampled = [];
  for (const host of WATCH_HOSTS) {
    const z = await getJson(fetchFn, `https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(host)}`, auth, 'CF_UNREADABLE', `zone lookup ${host}`);
    const zoneTag = z && z.success && z.result && z.result[0] && z.result[0].id;
    if (!zoneTag) throw new NamedStop('CF_UNREADABLE', `zone ${host} not visible to the token`);
    const query = `query($z:String!,$a:Time!,$b:Time!,$h:[String!]){viewer{zones(filter:{zoneTag:$z}){httpRequestsAdaptiveGroups(limit:1000,filter:{datetime_geq:$a,datetime_lt:$b,clientRequestHTTPMethodName:"POST",clientRequestPath_in:["/api/lead","/api/lead/"],clientRequestHTTPHost_in:$h}){count avg{sampleInterval} dimensions{datetimeHour edgeResponseStatus}}}}}`;
    const g = await getJson(fetchFn, 'https://api.cloudflare.com/client/v4/graphql', { ...auth, method: 'POST', body: JSON.stringify({ query, variables: { z: zoneTag, a: new Date(start).toISOString(), b: new Date(end).toISOString(), h: [host, `www.${host}`] } }) }, 'CF_UNREADABLE', `analytics ${host}`);
    if (g && g.errors && g.errors.length) throw new NamedStop('CF_UNREADABLE', `analytics ${host}: ${String(g.errors[0].message).slice(0, 120)}`);
    const groups = g && g.data && g.data.viewer && g.data.viewer.zones && g.data.viewer.zones[0] && g.data.viewer.zones[0].httpRequestsAdaptiveGroups;
    if (!Array.isArray(groups)) throw new NamedStop('CF_UNREADABLE', `analytics ${host} answered with no data`);
    if (groups.length >= 1000) throw new NamedStop('CF_UNREADABLE', `analytics ${host}: 1000 groups or more (not a full count)`);
    if (groups.some((r) => r.avg && r.avg.sampleInterval > 1)) sampled.push(host);
    for (const r of groups) rows.push({ host, hour: Date.parse(r.dimensions.datetimeHour), status: Number(r.dimensions.edgeResponseStatus), count: Number(r.count) });
  }
  return { rows, sampled };
}

// ---- Network OS ------------------------------------------------------------------------------------
/** The subset of `hashes` that own a real contacts row. Throws CONTACTS_UNREADABLE, never "none found". */
export async function checkContacts(fetchFn, { origin, secret, hashes }) {
  const found = new Set();
  for (let i = 0; i < hashes.length; i += 200) {
    const chunk = hashes.slice(i, i + 200);
    const body = await getJson(fetchFn, `${origin}/api/intake/site-form-check`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-wp-network-os-intake-secret': secret }, body: JSON.stringify({ hashes: chunk })
    }, 'CONTACTS_UNREADABLE', 'Network OS site-form-check');
    if (!body || body.ok !== true || !Array.isArray(body.found) || !(Number(body.contacts_read) > 0)) throw new NamedStop('CONTACTS_UNREADABLE', `Network OS answered without a contacts read (${JSON.stringify(body).slice(0, 80)})`);
    for (const h of body.found) if (chunk.includes(h)) found.add(h);
  }
  return found;
}

// ---- decide (pure) ---------------------------------------------------------------------------------
export function windowOf(nowMs) {
  const end = Math.floor(nowMs / HOUR_MS) * HOUR_MS + HOUR_MS; // the current hour, up to now
  const start = end - (HOURS + 1) * HOUR_MS;
  return { start, end: Math.min(end, nowMs), hours: Array.from({ length: HOURS + 1 }, (_, i) => start + i * HOUR_MS) };
}

const label = (e) => `${e.host} · ${e.form}${e.test ? ' (a TEST submission)' : ''} · ${central(e.at)} Central · id ${e.id}`;

/**
 * The alerts for one run. ledger = readLedger(), cf = readCloudflare() rows or null when unread,
 * found = Set of hashes Network OS found, or null when unread.
 */
export function decide({ nowMs, ledger, cf, found, hours, sampled = [], lostFrom = 0 }) {
  const alerts = [];
  const leads = ledger.filter((e) => !e.probe);
  const census = { answers: null, ok2xx: null, errors5xx: null, ledger: leads.length, probes: ledger.length - leads.length, due: 0, contactsFound: 0, contactsMissing: 0, testMissing: 0, sheetFailed: 0, crashed: 0, lost: null };
  for (const e of leads) {
    if (nowMs - e.at > EVENT_WINDOW_MS || e.at > nowMs) continue;
    if (e.sheet === 'failed') { census.sheetFailed += 1; alerts.push({ key: `sheet:${e.id}`, text: `The contacts write FAILED for a lead (sheet_failed): ${label(e)}. It reached the inbox by email; this run checks whether it is in contacts now.` }); }
    if (e.error === 'handler_crashed') { census.crashed += 1; alerts.push({ key: `crash:${e.id}`, text: `The form handler CRASHED on a submission (handler_crashed): ${label(e)}. The visitor saw the error with the email address to write to; nothing was delivered or saved.` }); }
  }
  if (found) {
    for (const e of dueForContact(ledger, nowMs)) {
      census.due += 1;
      if (found.has(e.h)) { census.contactsFound += 1; continue; }
      if (e.test) { census.testMissing += 1; continue; }
      census.contactsMissing += 1;
      alerts.push({ key: `nocontact:${e.id}:${centralDay(nowMs)}`, text: `An accepted lead has NO row in Network OS contacts ${Math.round((nowMs - e.at) / 60000)} minutes after it was sent: ${label(e)}. Add the person from the lead email in the forms inbox (or run the backfill: scripts/backfill_lead_contacts.mjs).` });
    }
  }
  if (cf) {
    census.answers = 0; census.ok2xx = 0; census.errors5xx = 0; census.lost = 0;
    for (const host of WATCH_HOSTS) {
      for (const h of hours) {
        const rows = cf.filter((r) => r.host === host && r.hour === h);
        const n = (pred) => rows.filter(pred).reduce((a, r) => a + r.count, 0);
        const bad = n((r) => r.status >= 500);
        census.answers += n(() => true); census.ok2xx += n((r) => r.status >= 200 && r.status < 300); census.errors5xx += bad;
        if (bad > 0) alerts.push({ key: `5xx:${host}:${hourKey(h)}`, hour: h, host, text: `${host}: Cloudflare answered ${bad} lead-form send${bad === 1 ? '' : 's'} (POST /api/lead) with an error (5xx) between ${central(h)} and ${central(h + HOUR_MS, { month: undefined, day: undefined })} Central. Whoever sent saw an error; the real-time alarm email names the cause.` });
        // Lost to the watch: only whole hours ended LOST_AFTER_MS ago (the report lands within seconds
        // of the answer), never a sampled site (estimates cannot be matched one by one).
        // Nor an hour that began before the ledger was known to be complete (lostFrom: the first run of
        // this compare), so the probes and leads of the deploy day are never miscounted as lost.
        if (h + HOUR_MS > nowMs - LOST_AFTER_MS || h < lostFrom || sampled.includes(host)) continue;
        const inHour = (e) => e.host === host && e.at >= h && e.at < h + HOUR_MS;
        const answered200 = (e) => e.probe || e.answered === 200 || (e.answered === undefined && e.delivered === true);
        const accounted = ledger.filter((e) => inHour(e) && answered200(e)).length;
        const lost = n((r) => r.status === 200) - accounted;
        if (lost > 0) {
          census.lost += lost;
          alerts.push({ key: `lost:${host}:${hourKey(h)}`, text: `${host}: ${lost} lead-form send${lost === 1 ? ' was' : 's were'} accepted (Cloudflare counted ${n((r) => r.status === 200)} answered 200) between ${central(h)} and ${central(h + HOUR_MS, { month: undefined, day: undefined })} Central, but the watch's ledger holds only ${accounted}: the outcome never reached the forms-mailer Worker, so this watch cannot check that lead's contacts row. Look in the forms inbox for that hour and check each lead is in Network OS contacts (or run the backfill: scripts/backfill_lead_contacts.mjs).` });
        }
      }
    }
  }
  return { alerts, census };
}

/** Ledger leads that should own a contacts row by now and are not yet confirmed. */
export function dueForContact(ledger, nowMs) {
  return ledger.filter((e) => e.h && !e.found && nowMs - e.at >= CONTACT_AFTER_MS && nowMs - e.at <= CHECK_WITHIN_MS);
}

/**
 * Which alerts are new, and which of those need an email (vs folded into a 5xx outage on the same
 * site already emailed within a day). seen = Map key -> {emailed_at}.
 */
export function plan(alerts, seen, nowMs) {
  const fresh = [];
  const known = new Map(seen);
  for (const a of alerts) {
    if (known.has(a.key)) continue;
    let emailedAt = nowMs; let email = true;
    if (a.key.startsWith('5xx:') && Number.isFinite(a.hour)) {
      const prev = known.get(`5xx:${a.host}:${hourKey(a.hour - HOUR_MS)}`);
      if (prev && prev.emailed_at != null && nowMs - Number(prev.emailed_at) < DAY_MS) { emailedAt = Number(prev.emailed_at); email = false; }
    }
    const row = { key: a.key, emailed_at: emailedAt };
    known.set(a.key, row);
    fresh.push({ ...a, row, email });
  }
  return fresh;
}

// ---- the emails ------------------------------------------------------------------------------------
export function alertEmail(alerts, nowMs) {
  const n = alerts.length;
  return {
    subject: `[West Peek forms] Hourly watch: ${n === 1 ? 'one problem' : `${n} problems`} on the lead forms (${central(nowMs)} Central)`,
    text: [
      `The hourly check of the westpeek.ventures and joinwestpeek.com lead forms found ${n === 1 ? 'one thing' : `${n} things`} to look at:`,
      '',
      ...alerts.map((a) => `- ${a.text}`),
      '',
      'Each problem is emailed once; a lead still missing from contacts, or an error outage that goes on, at most once a day.',
      'Runbook: RUNBOOK.md in seq23/join-west-peek-main, section "Hourly lead watch".'
    ].join('\n')
  };
}

export function stopEmail(stops, nowMs) {
  return {
    subject: `[West Peek forms] Hourly watch could not check: ${stops.map((s) => s.reason).join(', ')} (${central(nowMs)} Central)`,
    text: [
      'The hourly lead-form watch could not do all of its checks:',
      '',
      ...stops.map((s) => `- ${s.message}`),
      '',
      'Until this is fixed, that part of the forms is not being watched. This email goes once a Central day per reason; every run is kept in the Worker KV (watch:run:<hour>, watch:last_run).',
      'Runbook: RUNBOOK.md in seq23/join-west-peek-main, section "Hourly lead watch".'
    ].join('\n')
  };
}

// ---- KV records ------------------------------------------------------------------------------------
async function seenAlerts(kv) {
  const keys = await listAll(kv, 'watch:alert:', 'ALERTS_UNREADABLE');
  return new Map(keys.map((k) => [k.name.slice('watch:alert:'.length), { emailed_at: k.metadata && k.metadata.emailed_at }]));
}
async function remember(kv, rows) {
  for (const r of rows) await kv.put(`watch:alert:${r.key}`, '', { metadata: { emailed_at: r.emailed_at }, expirationTtl: ALERT_TTL_S });
}
async function logRun(kv, nowMs, out, log) {
  const rec = JSON.stringify({ run_hour: hourKey(nowMs), ran_at: nowMs, ...out });
  try {
    await kv.put(`watch:run:${hourKey(nowMs)}`, rec, { expirationTtl: RUN_TTL_S });
    await kv.put('watch:last_run', rec);
  } catch (e) { log(`NAMED STOP [RUN_NOT_RECORDED] ${msg(e)}; watchAlive will report the watch as not running`); }
}

/** Email the stops not yet emailed this Central day (one email for all of them). */
async function emailStops(kv, stops, { owner, send, nowMs, log }) {
  const day = centralDay(nowMs);
  const due = [];
  for (const s of stops) {
    if (s.reason === 'ALERT_NOT_SENT') continue;
    let already = false;
    try { already = Boolean(await kv.get(`watch:alert:stop:${s.reason}:${day}`)); } catch { /* unreadable: send, never stay silent */ }
    // kv.get of '' is '' (falsy): a stop key is written with value '1'.
    if (!already) due.push(s);
  }
  if (!due.length || !owner) return 0;
  try {
    await send({ to: owner, ...stopEmail(due, nowMs) });
  } catch (e) { log(`NAMED STOP [ALERT_NOT_SENT] stop email: ${msg(e)}`); return 0; }
  for (const s of due) {
    try { await kv.put(`watch:alert:stop:${s.reason}:${day}`, '1', { metadata: { emailed_at: nowMs }, expirationTtl: ALERT_TTL_S }); } catch { /* sent again next hour: better than silent */ }
  }
  log(`EMAILED stop ${due.map((s) => s.reason).join(',')}`);
  return due.length;
}

// ---- run -------------------------------------------------------------------------------------------
/**
 * env: ALARMS (KV), WATCH_ALERT_TO (her alert inbox), CF_ANALYTICS_TOKEN (zone analytics read on both
 * sites), WP_NETWORK_OS_INTAKE_SECRET, optional NETWORK_OS_ORIGIN. send({to, subject, text}) throws
 * when it cannot send.
 */
export async function runLeadWatch(env, { nowMs = Date.now(), fetchFn = fetch, send, log = console.log } = {}) {
  const kv = env.ALARMS;
  const out = { census: null, alerts: 0, emailed: 0, stop: null, stops: [] };
  const owner = String(env.WATCH_ALERT_TO || '').split(/[\s,;]+/)[0].trim();
  const stops = [];
  const stopFor = (e) => { const s = e instanceof NamedStop ? e : new NamedStop('WATCH_CRASHED', msg(e)); stops.push(s); log(s.message); return s; };
  if (!kv) {
    // No KV: nothing can be read or deduped. Emailed every run (never silent) until the binding is back.
    const s = stopFor(new NamedStop('LEDGER_UNREADABLE', 'KV binding ALARMS missing on the forms-mailer Worker: nothing can be watched until it is restored (wrangler.toml [[kv_namespaces]])'));
    out.stop = 'LEDGER_UNREADABLE'; out.stops = ['LEDGER_UNREADABLE'];
    if (owner && send) { try { await send({ to: owner, ...stopEmail([s], nowMs) }); out.emailed = 1; } catch (e) { log(`NAMED STOP [ALERT_NOT_SENT] ${msg(e)}`); } }
    return out;
  }
  if (!owner) stopFor(new NamedStop('MISSING_SECRET', 'WATCH_ALERT_TO (her alert inbox) is not set on the Worker'));
  try {
    const { start, end, hours } = windowOf(nowMs);
    const ledger = await readLedger(kv).catch((e) => { stopFor(e); return null; });
    let cf = null; let sampled = [];
    try {
      if (!String(env.CF_ANALYTICS_TOKEN || '').trim()) throw new NamedStop('MISSING_SECRET', 'CF_ANALYTICS_TOKEN (zone analytics read) is not set on the Worker');
      ({ rows: cf, sampled } = await readCloudflare(fetchFn, { token: env.CF_ANALYTICS_TOKEN, start, end }));
      if (sampled.length) stopFor(new NamedStop('CF_SAMPLED', `Cloudflare sampled POST /api/lead on ${sampled.join(' + ')}; counts are estimates, so lost leads could not be counted there (any 5xx it saw is still alerted)`));
    } catch (e) { stopFor(e); }
    let found = null;
    if (ledger) {
      const due = dueForContact(ledger, nowMs);
      if (!due.length) found = new Set();
      else {
        try {
          const secret = String(env.WP_NETWORK_OS_INTAKE_SECRET || '').trim();
          if (!secret) throw new NamedStop('MISSING_SECRET', 'WP_NETWORK_OS_INTAKE_SECRET is not set on the Worker, so contacts cannot be checked');
          found = await checkContacts(fetchFn, { origin: String(env.NETWORK_OS_ORIGIN || NOS_ORIGIN).replace(/\/+$/, ''), secret, hashes: [...new Set(due.map((e) => e.h))] });
        } catch (e) { stopFor(e); }
      }
    }
    // A lost-lead count needs the ledger: without it every 200 would look lost. It counts only hours
    // from the first run that kept watch:lost_from (an unreadable start counts nothing, never all).
    let lostFrom = Infinity;
    try {
      lostFrom = Number(await kv.get('watch:lost_from'));
      if (!(lostFrom > 0)) { lostFrom = nowMs; await kv.put('watch:lost_from', String(nowMs)); }
    } catch (e) { lostFrom = Infinity; log(`lost-lead compare skipped: watch:lost_from unreadable (${msg(e)})`); }
    const { alerts, census } = decide({ nowMs, ledger: ledger || [], cf, found, hours, sampled: ledger ? sampled : WATCH_HOSTS, lostFrom });
    if (!ledger || lostFrom === Infinity) census.lost = null; // not counted: "not read", never 0
    out.census = { ...census, ledgerRead: Boolean(ledger), cfRead: Boolean(cf), cfSampled: sampled, contactsRead: Boolean(found) };
    out.alerts = alerts.length;
    log(`OUTPUT ${census.answers ?? 'not read:'} POST /api/lead answers checked on ${WATCH_HOSTS.join(' + ')}, ${central(start)} to ${central(end)} Central (2xx ${census.ok2xx ?? '-'}, 5xx ${census.errors5xx ?? '-'}); ledger ${ledger ? census.ledger : 'not read'}; contacts due ${census.due}, found ${census.contactsFound}, missing ${census.contactsMissing}, TEST missing ${census.testMissing}${found ? '' : ' (contacts not read)'}; sheet_failed ${census.sheetFailed}, crashed ${census.crashed}; lost to the watch ${census.lost ?? 'not counted'}; alerts ${alerts.length}`);
    for (const a of alerts) log(`ALERT ${a.key}`);
    // Found leads are marked so they are not asked about again.
    if (found && ledger) {
      for (const e of dueForContact(ledger, nowMs).filter((x) => found.has(x.h))) {
        const { key, id, expiration, ...meta } = e;
        try { await kv.put(key, '', { metadata: { ...meta, found: nowMs }, ...(expiration ? { expiration } : { expirationTtl: LEDGER_TTL_S }) }); } catch (err) { log(`could not mark ${id} found (asked again next run): ${msg(err)}`); }
      }
    }
    let seen;
    try { seen = await seenAlerts(kv); } catch (e) { stopFor(e); seen = new Map(); }
    const fresh = plan(alerts, seen, nowMs);
    const toSend = fresh.filter((a) => a.email);
    if (toSend.length) {
      if (!owner) throw new NamedStop('ALERT_NOT_SENT', `${toSend.length} alert(s) and no inbox: WATCH_ALERT_TO is not set`);
      try { await send({ to: owner, ...alertEmail(toSend, nowMs) }); } catch (e) { throw new NamedStop('ALERT_NOT_SENT', `alert email: ${msg(e)}`); }
      out.emailed = toSend.length;
      log(`EMAILED ${toSend.length} new alert(s)${fresh.length > toSend.length ? `; ${fresh.length - toSend.length} folded into an outage already emailed today` : ''}`);
    } else if (alerts.length) log(fresh.length ? `${fresh.length} alert(s) folded into an outage already emailed today` : `all ${alerts.length} alert(s) already emailed`);
    try { await remember(kv, fresh.map((a) => a.row)); } catch (e) { log(`could not record the alerts as sent (they may be emailed again): ${msg(e)}`); }
  } catch (e) {
    stopFor(e);
  }
  out.stops = stops.map((s) => s.reason);
  out.stop = out.stops[0] || null;
  if (stops.length) await emailStops(kv, stops, { owner, send, nowMs, log });
  await logRun(kv, nowMs, out, log);
  return out;
}

/**
 * Run by the Worker's other crons (:55, and the 8 AM probe): the watch has not finished a run in 2
 * hours (its cron stopped, or it crashes before writing its record) -> her alert inbox, once per
 * Central day. A watch that has never run counts from the first time this check saw it missing.
 */
export async function watchAlive(env, { nowMs = Date.now(), send, log = console.log } = {}) {
  const kv = env.ALARMS;
  const owner = String(env.WATCH_ALERT_TO || '').split(/[\s,;]+/)[0].trim();
  let since = null;
  const lastRaw = await kv.get('watch:last_run');
  if (lastRaw) {
    try { since = Number(JSON.parse(lastRaw).ran_at); } catch { since = null; }
  } else {
    const first = await kv.get('watch:alive_since');
    if (!first) { await kv.put('watch:alive_since', String(nowMs)); log('OUTPUT watch alive check: no run yet, counting from now'); return { waiting: true }; }
    since = Number(first);
  }
  if (Number.isFinite(since) && nowMs - since < DEAD_AFTER_MS) { log('OUTPUT watch alive check: ok'); return { ok: true }; }
  const key = `watch:alert:stop:WATCH_NOT_RUNNING:${centralDay(nowMs)}`;
  if (await kv.get(key)) { log('OUTPUT watch alive check: NOT RUNNING (already emailed today)'); return { stop: 'WATCH_NOT_RUNNING', already: true }; }
  const stop = new NamedStop('WATCH_NOT_RUNNING', `the hourly lead watch has not finished a run since ${Number.isFinite(since) ? `${central(since)} Central` : 'it was deployed (unreadable last run)'}`);
  log(stop.message);
  if (!owner) { log('NAMED STOP [ALERT_NOT_SENT] WATCH_ALERT_TO is not set'); return { stop: 'WATCH_NOT_RUNNING', emailed: false }; }
  try { await send({ to: owner, ...stopEmail([stop], nowMs) }); } catch (e) { log(`NAMED STOP [ALERT_NOT_SENT] ${msg(e)}`); return { stop: 'WATCH_NOT_RUNNING', emailed: false }; }
  await kv.put(key, '1', { metadata: { emailed_at: nowMs }, expirationTtl: ALERT_TTL_S });
  return { stop: 'WATCH_NOT_RUNNING', emailed: true };
}
