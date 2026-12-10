#!/usr/bin/env node
// A changed form needs an executed repo test, not a success banner or a written claim.
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const stop = (code) => { throw new Error(code); };

export function guarded(file, before = '', after = '') {
  // Include dependencies: changing a shared handler can break a form without editing its page.
  if (/^(functions|workers)\/.*\.(?:m?js|ts)$/.test(file)) return true;
  if (/^(sites|dist|shared)\//.test(file)) {
    return /\.(?:m?js|ts)$/.test(file) || /<form\b/i.test(before + after);
  }
  return ['scripts/build.mjs', 'shared/forms-register.json'].includes(file);
}

export function changedForms(base) {
  const ancestor = git('merge-base', base, 'HEAD');
  const files = new Set([
    ...git('diff', '--name-only', '--no-renames', '-z', ancestor).split('\0'),
    ...git('ls-files', '--others', '--exclude-standard', '-z').split('\0')
  ].filter(Boolean));
  return [...files].filter((file) => {
    let before = '';
    try { before = execFileSync('git', ['show', `${ancestor}:${file}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}
    const after = existsSync(file) ? readFileSync(file, 'utf8') : '';
    return guarded(file, before, after);
  });
}

export function coverage(files, manifest) {
  if (!Array.isArray(manifest.tests)) stop('PROOF_TEST_MISSING');
  const selected = manifest.tests.filter((entry) => Array.isArray(entry.paths) && files.some((f) => entry.paths.includes(f)));
  if (files.some((f) => !selected.some((entry) => entry.paths.includes(f)))) stop('PROOF_TEST_MISSING');
  for (const entry of selected) {
    if (!/^scripts\/form-proof\/[a-z0-9_-]+\.mjs$/.test(entry.test || '')) stop('PROOF_TEST_PATH_INVALID');
  }
  return selected;
}

// Only this harness performs the proof requests. Tests select real routes and fields; no saved
// receipt or mocked POST can substitute for the freshly generated marker in the admin response.
export async function exercise(run, { origin, auth, budget, fetchImpl = fetch }) {
  if (!origin || !auth || !Number.isInteger(budget) || budget < 1 || budget > 4) stop('PROOF_RESERVED_BUDGET_OR_AUTH_MISSING');
  const base = new URL(origin);
  if (base.protocol !== 'https:' || base.username || base.password) stop('PROOF_ORIGIN_INVALID');
  const marker = `TEST-form-proof-${randomUUID()}`;
  let reserved = false, posted = false, received = false, spent = 0;
  const request = async (path, options) => {
    const url = new URL(path, base);
    if (url.origin !== base.origin) stop('PROOF_CROSS_ORIGIN_REFUSED');
    const response = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) stop('PROOF_HTTP_FAILED');
    return response;
  };
  await run(Object.freeze({
    marker,
    reserve() {
      if (reserved) stop('PROOF_BUDGET_ALREADY_RESERVED');
      reserved = true;
    },
    async post(path, fields) {
      if (!reserved || spent >= budget) stop('PROOF_BUDGET_NOT_RESERVED_OR_EXHAUSTED');
      if (!fields || !Object.values(fields).includes(marker)) stop('PROOF_TEST_MARKER_MISSING');
      spent++;
      await request(path, { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(fields) });
      posted = true;
    },
    async adminList(path, rowsKey, markerKey, idKey) {
      if (!posted) stop('PROOF_POST_MISSING');
      const response = await request(path, { method: 'GET', headers: { authorization: auth, 'cache-control': 'no-cache' } });
      const body = await response.json();
      const rows = rowsKey === null ? body : body[rowsKey];
      if (!Array.isArray(rows) || !rows.some((row) => row && row[markerKey] === marker &&
          typeof row[idKey] === 'string' && row[idKey].length > 0 && row[idKey] !== marker)) stop('PROOF_RECEIVED_RECORD_MISSING');
      received = true;
    }
  }));
  if (!reserved || !posted || !received) stop('PROOF_RECEIVED_RECORD_MISSING');
  return spent;
}

async function main() {
  const files = changedForms(process.env.FORM_PROOF_BASE || 'origin/main');
  if (!files.length) {
    console.log('FORM_PROOF PASS: no form page or server path changed; no submission sent');
    return;
  }
  if (!existsSync('.form-submission-proof.json')) stop('PROOF_TEST_MISSING');
  const tests = coverage(files, JSON.parse(readFileSync('.form-submission-proof.json', 'utf8')));
  // Read-only by default. Never spend a live submission slot just to check eligibility.
  if (!process.argv.includes('--run')) stop('PROOF_EXECUTION_REQUIRED');
  let budget = Number(process.env.FORM_PROOF_RESERVED_POSTS);
  for (const entry of tests) {
    if (!existsSync(entry.test)) stop('PROOF_TEST_MISSING');
    const { default: run } = await import(pathToFileURL(resolve(entry.test)));
    if (typeof run !== 'function') stop('PROOF_TEST_INVALID');
    budget -= await exercise(run, { origin: process.env.FORM_PROOF_ORIGIN, auth: process.env.FORM_PROOF_AUTH, budget });
  }
  console.log(`FORM_PROOF PASS: ${tests.length} repo test(s) posted TEST and confirmed an admin record`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  main().catch((error) => {
    // Do not print arbitrary test exceptions: they can contain credentials or admin records.
    const code = /^PROOF_[A-Z_]+$/.test(error.message) ? error.message : 'PROOF_UNPROVEN';
    console.error(`FORM_PROOF BLOCKED [${code}]: see docs/form-submission-proof.md`);
    process.exitCode = 1;
  });
}
