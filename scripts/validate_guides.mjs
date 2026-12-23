// Usage: node scripts/validate_guides.mjs --source <WPP-llm checkout> [--site sites/productions] [--dist dist/productions]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkGuides } from './lib/guides-check.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const { errors, warnings } = checkGuides({
  siteDir: path.resolve(arg('--site', path.join(root, 'sites/productions'))),
  distDir: path.resolve(arg('--dist', path.join(root, 'dist/productions'))),
  sourceDir: arg('--source', process.env.WPP_LLM_DIR || path.join(root, '_wpp-llm')),
  mapFile: path.join(root, 'docs/virtualagency-301-map.txt')
});
for (const w of warnings) console.log(`WARN ${w}`);
if (errors.length) { for (const e of errors) console.error(`FAIL ${e}`); console.error(`validate_guides: ${errors.length} failure(s)`); process.exit(1); }
console.log(`validate_guides: ok (${warnings.length} warning(s))`);
