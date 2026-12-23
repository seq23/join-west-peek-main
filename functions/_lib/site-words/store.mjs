/**
 * Site words + photos: the store (Cloudflare D1, bound as SITE_WORDS_DB; one database per environment,
 * shared by both Pages projects, every row carries its site).
 *
 *   sw_signin_try  refused sign-ins per connection (hashed), for the limit
 *   sw_code     sign-in codes: a keyed hash of the address and of the code, never either in the clear
 *   sw_trusted  which browser (keyed hash of its random token) has signed in to which address before
 *   sw_session  server-side sessions (hash of the cookie, the host it was made on, its CSRF token)
 *   sw_draft    words and photos saved but not live (one row per box)
 *   sw_version  every publish, undo and restore: the page's whole set of changes, append-only
 *   sw_live     which version each page shows now (one row per page, moved in the same batch)
 *   sw_audit    who changed which box, when, before and after
 *   sw_upload   every photo kept in R2, with its alt text and the rights tick
 *
 * Visitors never see a half-saved page: a publish writes the new version, moves sw_live and writes the
 * audit rows in ONE D1 batch (a transaction), and a page reads one version row.
 */
export const MIGRATIONS = [
  {
    version: 1,
    sql: [
      'CREATE TABLE IF NOT EXISTS sw_schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS sw_code (id INTEGER PRIMARY KEY AUTOINCREMENT, email_hash TEXT NOT NULL, site TEXT NOT NULL, code_hash TEXT NOT NULL, ip_hash TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, used_at INTEGER)',
      'CREATE INDEX IF NOT EXISTS sw_code_email ON sw_code (email_hash, created_at)',
      'CREATE INDEX IF NOT EXISTS sw_code_ip ON sw_code (ip_hash, created_at)',
      'CREATE TABLE IF NOT EXISTS sw_session (id_hash TEXT PRIMARY KEY, email TEXT NOT NULL, site TEXT NOT NULL, host TEXT NOT NULL, csrf TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER)',
      'CREATE TABLE IF NOT EXISTS sw_draft (site TEXT NOT NULL, page TEXT NOT NULL, key TEXT NOT NULL, kind TEXT NOT NULL, value TEXT, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (site, page, key))',
      'CREATE TABLE IF NOT EXISTS sw_version (id INTEGER PRIMARY KEY AUTOINCREMENT, site TEXT NOT NULL, page TEXT NOT NULL, overrides TEXT NOT NULL, action TEXT NOT NULL, base_id INTEGER, by TEXT NOT NULL, at INTEGER NOT NULL)',
      'CREATE INDEX IF NOT EXISTS sw_version_page ON sw_version (site, page, id)',
      'CREATE TABLE IF NOT EXISTS sw_live (site TEXT NOT NULL, page TEXT NOT NULL, version_id INTEGER NOT NULL, PRIMARY KEY (site, page))',
      'CREATE TABLE IF NOT EXISTS sw_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, site TEXT NOT NULL, page TEXT NOT NULL, key TEXT NOT NULL, before TEXT, after TEXT, by TEXT NOT NULL, at INTEGER NOT NULL, version_id INTEGER)',
      'CREATE TABLE IF NOT EXISTS sw_signin_try (id INTEGER PRIMARY KEY AUTOINCREMENT, ip_hash TEXT NOT NULL, at INTEGER NOT NULL)',
      'CREATE INDEX IF NOT EXISTS sw_signin_try_ip ON sw_signin_try (ip_hash, at)',
      // Preview only: the newest code of the test identity (never a real address; refused on production).
      'CREATE TABLE IF NOT EXISTS sw_test_code (email_hash TEXT PRIMARY KEY, code TEXT NOT NULL, at INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS sw_upload (id TEXT PRIMARY KEY, site TEXT NOT NULL, page TEXT NOT NULL, key TEXT NOT NULL, r2_key TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, width INTEGER, height INTEGER, sha256 TEXT NOT NULL, alt TEXT NOT NULL, rights_confirmed INTEGER NOT NULL, rights_text TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL)'
    ]
  },
  {
    // A code belongs to the browser that asked for it; a browser that signed in before skips the daily caps.
    version: 2,
    sql: [
      'ALTER TABLE sw_code ADD COLUMN dev_hash TEXT',
      'ALTER TABLE sw_code ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0',
      'CREATE INDEX IF NOT EXISTS sw_code_dev ON sw_code (email_hash, dev_hash, created_at)',
      'CREATE TABLE IF NOT EXISTS sw_trusted (email_hash TEXT NOT NULL, dev_hash TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (email_hash, dev_hash))'
    ]
  }
];

export function dbOf(env) {
  const db = env?.SITE_WORDS_DB;
  return db && typeof db.prepare === 'function' ? db : null;
}

let ready = new WeakSet();
export function resetSchemaMemo() { ready = new WeakSet(); }
/** Applies every migration not yet recorded, once per database. Additive only. */
export async function ensureSchema(db) {
  if (ready.has(db)) return;
  for (const s of MIGRATIONS[0].sql) await db.prepare(s).run();
  const done = new Set(((await db.prepare('SELECT version FROM sw_schema_version').all()).results || []).map((r) => Number(r.version)));
  for (const m of MIGRATIONS) {
    if (done.has(m.version)) continue;
    // Two first requests may race: a column the other one already added is not an error.
    if (m.version > 1) for (const s of m.sql) { try { await db.prepare(s).run(); } catch (err) { if (!/duplicate column/i.test(String(err))) throw err; } }
    await db.prepare('INSERT OR IGNORE INTO sw_schema_version (version, applied_at) VALUES (?, ?)').bind(m.version, Date.now()).run();
  }
  ready.add(db);
}

const parse = (v, fallback) => { try { return v ? JSON.parse(v) : fallback; } catch { return fallback; } };

/** The overrides a page shows now: { key: text | { src, alt, upload } }. Empty when nothing is published. */
export async function liveOverrides(db, site, page) {
  const row = await db.prepare('SELECT v.id, v.overrides FROM sw_live l JOIN sw_version v ON v.id = l.version_id WHERE l.site = ? AND l.page = ?').bind(site, page).first();
  return { versionId: row ? Number(row.id) : null, overrides: parse(row?.overrides, {}) };
}
/** Every key with a published change, per page of a site (the release check reads this). */
export async function publishedKeys(db, site) {
  const rows = (await db.prepare('SELECT l.page, v.overrides FROM sw_live l JOIN sw_version v ON v.id = l.version_id WHERE l.site = ?').bind(site).all()).results || [];
  const out = {};
  for (const r of rows) {
    const keys = Object.keys(parse(r.overrides, {}));
    if (keys.length) out[r.page] = keys.sort();
  }
  return out;
}

/** Drafts: { key: { kind, value } } where value null means "back to the original". */
export async function drafts(db, site, page) {
  const rows = (await db.prepare('SELECT key, kind, value FROM sw_draft WHERE site = ? AND page = ?').bind(site, page).all()).results || [];
  return Object.fromEntries(rows.map((r) => [r.key, { kind: r.kind, value: parse(r.value, null) }]));
}
export async function draftCounts(db, site) {
  const rows = (await db.prepare('SELECT page, COUNT(*) AS n FROM sw_draft WHERE site = ? GROUP BY page').bind(site).all()).results || [];
  return Object.fromEntries(rows.map((r) => [r.page, Number(r.n)]));
}
export async function saveDraft(db, { site, page, key, kind, value, by }, now = Date.now()) {
  await db.prepare('INSERT INTO sw_draft (site, page, key, kind, value, updated_by, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(site, page, key) DO UPDATE SET kind = excluded.kind, value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
    .bind(site, page, key, kind, value === null ? null : JSON.stringify(value), by, now).run();
}
export async function dropDrafts(db, site, page) {
  await db.prepare('DELETE FROM sw_draft WHERE site = ? AND page = ?').bind(site, page).run();
}
/** Live overrides with the drafts laid over them (what Preview shows and Publish makes live). */
export function mergeDrafts(overrides, pending) {
  const next = { ...overrides };
  for (const [key, d] of Object.entries(pending)) {
    if (d.value === null) delete next[key];
    else next[key] = d.value;
  }
  return next;
}

/**
 * Makes `next` the page's live set in one batch: a new version row, the live pointer, one audit row per
 * changed key, and (for a publish) the page's drafts cleared. Returns the changed keys.
 * action: 'publish' | 'undo' | 'restore'.
 */
export async function goLive(db, { site, page, next, action, baseId, by }, now = Date.now()) {
  const cur = await liveOverrides(db, site, page);
  const keys = [...new Set([...Object.keys(cur.overrides), ...Object.keys(next)])]
    .filter((k) => JSON.stringify(cur.overrides[k] ?? null) !== JSON.stringify(next[k] ?? null));
  const versionOf = '(SELECT MAX(id) FROM sw_version WHERE site = ? AND page = ?)';
  const steps = [
    db.prepare('INSERT INTO sw_version (site, page, overrides, action, base_id, by, at) VALUES (?,?,?,?,?,?,?)').bind(site, page, JSON.stringify(next), action, baseId ?? null, by, now),
    db.prepare(`INSERT INTO sw_live (site, page, version_id) VALUES (?, ?, ${versionOf}) ON CONFLICT(site, page) DO UPDATE SET version_id = excluded.version_id`).bind(site, page, site, page),
    ...keys.map((k) => db.prepare(`INSERT INTO sw_audit (site, page, key, before, after, by, at, version_id) VALUES (?,?,?,?,?,?,?, ${versionOf})`)
      .bind(site, page, k, cur.overrides[k] === undefined ? null : JSON.stringify(cur.overrides[k]), next[k] === undefined ? null : JSON.stringify(next[k]), by, now, site, page))
  ];
  if (action === 'publish') steps.push(db.prepare('DELETE FROM sw_draft WHERE site = ? AND page = ?').bind(site, page));
  await db.batch(steps);
  return keys;
}

/** Publish the page's drafts. { changed: [...] } (empty when there was nothing to publish). */
export async function publish(db, { site, page, by }, now = Date.now()) {
  const pending = await drafts(db, site, page);
  if (!Object.keys(pending).length) return { changed: [] };
  const cur = await liveOverrides(db, site, page);
  const changed = await goLive(db, { site, page, next: mergeDrafts(cur.overrides, pending), action: 'publish', baseId: cur.versionId, by }, now);
  return { changed };
}
/**
 * Undo: the page goes back to how it was before the live version. Pressed again, it keeps walking back
 * (each version remembers the one it replaced). { changed } or { nothing: true } at the original page.
 */
export async function undo(db, { site, page, by }, now = Date.now()) {
  const cur = await liveOverrides(db, site, page);
  if (!cur.versionId) return { nothing: true };
  const live = await db.prepare('SELECT base_id FROM sw_version WHERE id = ?').bind(cur.versionId).first();
  const target = live?.base_id ? await db.prepare('SELECT id, overrides, base_id FROM sw_version WHERE id = ? AND site = ? AND page = ?').bind(live.base_id, site, page).first() : null;
  if (!target && !Object.keys(cur.overrides).length) return { nothing: true };
  const changed = await goLive(db, { site, page, next: parse(target?.overrides, {}), action: 'undo', baseId: target ? target.base_id : null, by }, now);
  return { changed };
}
/** Bring back any earlier version of this page (it becomes a new version; nothing is lost). */
export async function restore(db, { site, page, versionId, by }, now = Date.now()) {
  const v = await db.prepare('SELECT id, overrides FROM sw_version WHERE id = ? AND site = ? AND page = ?').bind(versionId, site, page).first();
  if (!v) return { missing: true };
  const cur = await liveOverrides(db, site, page);
  const changed = await goLive(db, { site, page, next: parse(v.overrides, {}), action: 'restore', baseId: cur.versionId, by }, now);
  return { changed };
}
export async function history(db, site, page, limit = 30) {
  const rows = (await db.prepare('SELECT v.id, v.action, v.by, v.at, (SELECT COUNT(*) FROM sw_audit a WHERE a.version_id = v.id) AS changed FROM sw_version v WHERE v.site = ? AND v.page = ? ORDER BY v.id DESC LIMIT ?').bind(site, page, limit).all()).results || [];
  return rows.map((r) => ({ id: Number(r.id), action: r.action, by: r.by, at: Number(r.at), changed: Number(r.changed) }));
}

export async function recordUpload(db, u) {
  await db.prepare('INSERT INTO sw_upload (id, site, page, key, r2_key, mime, bytes, width, height, sha256, alt, rights_confirmed, rights_text, by, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(u.id, u.site, u.page, u.key, u.r2Key, u.mime, u.bytes, u.width ?? null, u.height ?? null, u.sha256, u.alt, 1, u.rightsText, u.by, u.at).run();
}
