import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guarded, coverage, exercise } from './check_form_submission_proof.mjs';

test('form changes include deleted pages, shared code and server dependencies; prose is unaffected', () => {
  assert.equal(guarded('sites/community/join.html', '<form>'), true);
  assert.equal(guarded('sites/community/new.html', '', '<form>'), true);
  for (const f of ['shared/assets/js/forms.js', 'functions/api/lead.js', 'functions/_lib/pd/auth.mjs', 'workers/forms-mailer/src/index.js']) assert.equal(guarded(f), true);
  assert.equal(guarded('docs/note.md', '<form>'), false);
  assert.equal(guarded('sites/ventures/article.html', '<article>'), false);
});

test('every changed path requires a repo test, not an untracked external script', () => {
  const files = ['functions/api/lead.js'];
  assert.throws(() => coverage(files, {}), /TEST_MISSING/);
  assert.throws(() => coverage(files, { tests: [] }), /TEST_MISSING/);
  assert.throws(() => coverage(files, { tests: [{ paths: files, test: '../test.mjs' }] }), /PATH_INVALID/);
  assert.equal(coverage(files, { tests: [{ paths: files, test: 'scripts/form-proof/lead.mjs' }] }).length, 1);
});

function setup({ missing = false, status = 200 } = {}) {
  let saved;
  const calls = [];
  return {
    calls,
    options: {
      origin: 'https://preview.example.test', auth: 'synthetic-test-auth', budget: 1,
      async fetchImpl(url, options) {
        calls.push(options.method);
        if (options.method === 'POST') saved = JSON.parse(options.body);
        return new Response(JSON.stringify(options.method === 'GET' ? { rows: missing ? [] : [{ id: 'synthetic-record-id', note: saved.note }] } : { ok: true }), { status });
      }
    }
  };
}
const proof = async ({ reserve, post, adminList, marker }) => {
  reserve();
  await post('/submit', { note: marker });
  await adminList('/admin/list', 'rows', 'note', 'id');
};

test('reserved TEST post and matching received admin record pass', async () => {
  const { options, calls } = setup();
  assert.equal(await exercise(proof, options), 1);
  assert.deepEqual(calls, ['POST', 'GET']);
});
test('POST success with no received record fails', async () => {
  await assert.rejects(exercise(proof, setup({ missing: true }).options), /RECEIVED_RECORD_MISSING/);
});
test('skipped test, missing budget, unreserved send, failed POST, and over-budget retry fail', async () => {
  await assert.rejects(exercise(async () => {}, setup().options), /RECEIVED_RECORD_MISSING/);
  await assert.rejects(exercise(proof, { ...setup().options, budget: 0 }), /BUDGET_OR_AUTH_MISSING/);
  await assert.rejects(exercise(async ({ post, marker }) => post('/submit', { note: marker }), setup().options), /NOT_RESERVED/);
  await assert.rejects(exercise(proof, setup({ status: 429 }).options), /HTTP_FAILED/);
  await assert.rejects(exercise(async (ctx) => { await proof(ctx); await ctx.post('/submit', { note: ctx.marker }); }, setup().options), /EXHAUSTED/);
});
test('admin read before POST, cross-origin requests, and missing TEST marker fail', async () => {
  await assert.rejects(exercise(async (ctx) => ctx.adminList('/admin', null, 'note', 'id'), setup().options), /POST_MISSING/);
  await assert.rejects(exercise(async (ctx) => { ctx.reserve(); await ctx.post('https://other.example.test', { note: ctx.marker }); }, setup().options), /CROSS_ORIGIN/);
  await assert.rejects(exercise(async (ctx) => { ctx.reserve(); await ctx.post('/submit', { note: 'old TEST' }); }, setup().options), /MARKER_MISSING/);
});
