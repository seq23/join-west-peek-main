#!/usr/bin/env node
/**
 * give-take:setup — give one environment of joinwestpeek.com its 6-digit email code store. Needed by
 * every Network OS form (the newsletter box) as well as Give and Take, so production is set up before
 * the Forms merge, not only when Give and Take opens.
 *
 *   npm run give-take:setup -- --env preview|production [--branch <git branch>] [--redeploy]
 *
 * Every step is safe to repeat:
 *   1. finds the community Pages project (the one serving joinwestpeek.com; --project overrides);
 *   2. finds or creates the D1 database  west-peek-community-give-take-<env>;
 *   3. applies the migrations in functions/_lib/email-code.mjs (MIGRATIONS; additive; each version
 *      recorded in gt_schema_version, so a re-run applies nothing twice);
 *   4. binds it to that project as GIVE_TAKE_DB for that environment;
 *   5. makes sure that environment has GIVE_TAKE_SIGNING_KEY (32 random bytes, the Pages secret that
 *      keys the code hashes) — generated here only when absent, never printed;
 *   6. when the binding or the key changed (or with --redeploy): waits for that environment's newest
 *      deployment to finish and redeploys that same commit, so the binding is live when setup exits.
 * Preview and production never share a database or a key: approving the preview cannot touch live
 * asks. Prints names and counts only. Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (the
 * firm's, injected by the runner); without them it is a NAMED STOP, exit 2.
 * Prints one line `GIVE_TAKE_SETUP OK env=<env> …` on success.
 */
import { webcrypto as crypto } from 'node:crypto';
import { MIGRATIONS } from '../functions/_lib/email-code.mjs';
import { pagesApi, stop } from './lib/pages_api.mjs';

const HOST = 'joinwestpeek.com';
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
const flag = (n) => process.argv.includes(`--${n}`);
const env = arg('env');
if (!['preview', 'production'].includes(env)) stop(2, 'NAMED STOP give-take:setup: --env must be preview or production');
const done = [];
const { cf, findProject, redeploy } = pagesApi({ name: 'give-take:setup', env, done });
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');

// 1. The project that serves joinwestpeek.com.
const PROJECT = await findProject(HOST, arg('project'));
done.push(`project ${PROJECT}`);

// 2. D1
const dbName = `west-peek-community-give-take-${env}`;
let db = (await cf(`/d1/database?name=${encodeURIComponent(dbName)}`) || []).find((d) => d.name === dbName);
if (!db) { db = await cf('/d1/database', { method: 'POST', body: JSON.stringify({ name: dbName }) }); done.push('d1 created'); } else done.push('d1 found');
const dbId = db.uuid;
const query = (sql, params = [], opts = {}) => cf(`/d1/database/${dbId}/query`, { method: 'POST', body: JSON.stringify({ sql, params }) }, opts);

// 3. Migrations. Version 1 is all CREATE … IF NOT EXISTS (always safe); later versions run once each.
for (const s of MIGRATIONS[0].sql) await query(s);
const have = new Set((((await query('SELECT version FROM gt_schema_version'))?.[0]?.results) || []).map((r) => Number(r.version)));
let applied = 0;
for (const m of MIGRATIONS) {
  if (have.has(m.version)) continue;
  if (m.version > 1) {
    for (const s of m.sql) {
      const r = await query(s, [], { soft: true });
      if (r === false && !/^ALTER TABLE/i.test(s)) stop(1, `give-take:setup env=${env}: migration ${m.version} failed at "${s.slice(0, 60)}"; done so far: ${done.join(', ')}`);
    }
  }
  await query('INSERT OR IGNORE INTO gt_schema_version (version, applied_at) VALUES (?, ?)', [m.version, Date.now()]);
  applied += 1;
}
// Prove the schema is really there (an ALTER that failed for a reason other than "already there"
// would otherwise hide behind the soft call above).
const cols = ((await query("SELECT name FROM pragma_table_info('gt_email_code')"))?.[0]?.results || []).map((r) => r.name);
if (!['code_hash', 'expires_at', 'tries', 'used_at'].every((c) => cols.includes(c))) stop(1, `give-take:setup env=${env}: gt_email_code is not complete after migrating; done so far: ${done.join(', ')}`);
done.push(`migrations applied=${applied}`);

// 4 + 5. Pages binding and the link-signing key
const project = await cf(`/pages/projects/${PROJECT}`);
const cfg = project?.deployment_configs?.[env] || {};
const patch = {};
if (cfg.d1_databases?.GIVE_TAKE_DB?.id !== dbId) patch.d1_databases = { GIVE_TAKE_DB: { id: dbId } };
const keyState = cfg.env_vars?.GIVE_TAKE_SIGNING_KEY ? 'present' : 'added';
if (keyState === 'added') patch.env_vars = { GIVE_TAKE_SIGNING_KEY: { type: 'secret_text', value: b64url(crypto.getRandomValues(new Uint8Array(32))) } };
// GIVE_TAKE_PREVIEW_LINKS="on" lets a preview hand an ask's review links back to first-run. It lives on
// the preview environment only; found on production it is REMOVED (null deletes a Pages variable),
// because there it would let anyone who posts an ask approve it onto the live board.
const linksFlag = cfg.env_vars?.GIVE_TAKE_PREVIEW_LINKS;
let linksState = 'absent';
if (env === 'preview') {
  linksState = linksFlag?.value === 'on' ? 'present' : 'added';
  if (linksState === 'added') patch.env_vars = { ...patch.env_vars, GIVE_TAKE_PREVIEW_LINKS: { type: 'plain_text', value: 'on' } };
} else if (linksFlag) {
  linksState = 'removed';
  patch.env_vars = { ...patch.env_vars, GIVE_TAKE_PREVIEW_LINKS: null };
}
if (Object.keys(patch).length) await cf(`/pages/projects/${PROJECT}`, { method: 'PATCH', body: JSON.stringify({ deployment_configs: { [env]: patch } }) });
done.push(`binding ${patch.d1_databases ? 'bound' : 'present'}`, `signing key ${keyState}`, `preview links flag ${linksState}`);

// 6. A fresh deployment of the same commit, so the binding and key are live when setup ends.
let redeployState = 'not_needed';
if (patch.d1_databases || patch.env_vars || flag('redeploy')) {
  // On preview, several branches share the environment: --branch picks this PR's own newest build,
  // so the binding goes live on the preview the partner is sent, not on another branch's.
  redeployState = await redeploy(PROJECT, env, arg('branch'));
  done.push(`redeploy ${redeployState}`);
}

const counts = (await query('SELECT COUNT(*) AS codes FROM gt_email_code'))?.[0]?.results?.[0] || {};
if (redeployState.startsWith('FAILED')) stop(1, `give-take:setup env=${env} ${done.join(', ')}`);
console.log(`GIVE_TAKE_SETUP OK env=${env} db=${dbName} ${done.join(', ')} codes=${counts.codes ?? '?'}`);
