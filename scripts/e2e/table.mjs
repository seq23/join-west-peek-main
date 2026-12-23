#!/usr/bin/env node
/**
 * The forms matrix as one markdown table (rows = cases, columns = browsers) from Playwright's JSON
 * report. Exits 1 when any cell failed, 2 when the report is missing or holds no results (an
 * empty run never reads as a pass), 3 when no cell failed but at least one live cell met the real
 * bot check asking for a tick (CHALLENGE_INTERACTIVE: not proven, never a pass, never a fail).
 */
import { readFileSync } from 'node:fs';

const path = process.argv[2] || 'test-results/e2e/report.json';
let report;
try { report = JSON.parse(readFileSync(path, 'utf8')); } catch {
  console.error(`NAMED STOP [E2E_REPORT_MISSING]: ${path} not readable`);
  process.exit(2);
}
const cells = new Map();
const projects = new Set();
let failed = 0;
let ran = 0;
let challenged = 0;
function walk(suite) {
  for (const s of suite.suites || []) walk(s);
  for (const spec of suite.specs || []) {
    for (const t of spec.tests || []) {
      const r = t.results[t.results.length - 1] || {};
      const send = (t.annotations || []).find((a) => a.type === 'send');
      const server = (t.annotations || []).find((a) => a.type === 'server');
      const shot = (r.attachments || []).find((a) => a.contentType === 'image/png' && a.path);
      let mark;
      const challenge = t.status === 'skipped' && (t.annotations || []).some((a) => a.type === 'CHALLENGE_INTERACTIVE');
      if (challenge) { mark = 'CHALLENGE_INTERACTIVE'; challenged += 1; }
      else if (t.status === 'skipped') mark = 'skip';
      else if (t.status === 'expected') { mark = 'PASS'; ran += 1; }
      else { mark = 'FAIL'; failed += 1; ran += 1; }
      const note = [send && send.description, server && server.description].filter(Boolean).join('; ');
      projects.add(t.projectName);
      if (!cells.has(spec.title)) cells.set(spec.title, {});
      cells.get(spec.title)[t.projectName] = `${mark}${note ? ` (${note})` : ''}${shot ? ` [shot](${shot.path})` : ''}`;
    }
  }
}
for (const s of report.suites || []) walk(s);
if (!ran) {
  console.error(`NAMED STOP [E2E_EMPTY]: no case ran${challenged ? ` (${challenged} met the bot check's tick: CHALLENGE_INTERACTIVE)` : ''}`);
  process.exit(2);
}
const cols = [...projects];
console.log(`| case | ${cols.join(' | ')} |`);
console.log(`|---|${cols.map(() => '---').join('|')}|`);
for (const [title, row] of cells) console.log(`| ${title} | ${cols.map((c) => row[c] || '-').join(' | ')} |`);
console.log(`\n${ran - failed}/${ran} passed${failed ? `, ${failed} FAILED` : ''}${challenged ? `; ${challenged} CHALLENGE_INTERACTIVE (the real bot check asked for a tick: not proven)` : ''}`);
if (!failed && challenged) console.error(`NAMED STOP [CHALLENGE_INTERACTIVE]: ${challenged} live cell(s) not proven`);
process.exit(failed ? 1 : challenged ? 3 : 0);
