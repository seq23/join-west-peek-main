#!/usr/bin/env node
/** scripts/e2e/table.mjs judges a run by its cells: pass 0, fail 1, empty 2, CHALLENGE_INTERACTIVE 3. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'e2e-table-'));
const cell = (status, annotations = []) => ({ projectName: 'desktop-chrome', status, annotations, results: [{}] });
const report = (...tests) => ({ suites: [{ specs: tests.map((t, i) => ({ title: `case ${i}`, tests: [t] })) }] });
const challenge = [{ type: 'CHALLENGE_INTERACTIVE', description: 'asked for a tick' }];
const cases = [
  ['every cell passed', report(cell('expected')), 0, null],
  ['a failed cell', report(cell('expected'), cell('unexpected')), 1, /FAIL/],
  ['a fail beside a challenge is still a fail', report(cell('unexpected'), cell('skipped', challenge)), 1, /CHALLENGE_INTERACTIVE/],
  ['a pass beside a challenge is not a pass', report(cell('expected'), cell('skipped', challenge)), 3, /CHALLENGE_INTERACTIVE/],
  ['only challenges: nothing proven', report(cell('skipped', challenge)), 2, /E2E_EMPTY.*CHALLENGE_INTERACTIVE/],
  ['only plain skips: nothing ran', report(cell('skipped')), 2, /E2E_EMPTY/],
  ['a cell that failed after the tick was asked is a fail', report(cell('expected'), cell('unexpected', challenge)), 1, /FAIL/]
];
let bad = 0;
for (const [name, rep, code, text] of cases) {
  const file = join(dir, `${name.replace(/\W+/g, '-')}.json`);
  writeFileSync(file, JSON.stringify(rep));
  const r = spawnSync(process.execPath, ['scripts/e2e/table.mjs', file], { encoding: 'utf8' });
  const ok = r.status === code && (!text || text.test(r.stdout + r.stderr));
  if (!ok) bad += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: exit ${r.status} (want ${code})`);
}
const missing = spawnSync(process.execPath, ['scripts/e2e/table.mjs', join(dir, 'none.json')], { encoding: 'utf8' });
if (missing.status !== 2) { bad += 1; console.log(`FAIL missing report: exit ${missing.status} (want 2)`); } else console.log('PASS missing report: exit 2');
if (bad) { console.error(`${bad} table case(s) wrong`); process.exit(1); }
console.log('e2e table: all cases hold');
