/**
 * test:asset-versions: every built page asks for our scripts and stylesheets by their content.
 * Run after `npm run build`: it checks dist/, then builds a copy of the repo, changes one byte of
 * forms.js and builds it again.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { assetProblems, htmlPages } from "./lib/asset-versions.mjs";

const SITES = ["ventures", "productions", "community"];
const FORMS = /assets\/js\/forms\.js\?v=([0-9a-f]{10})"/;
let passed = 0;
const failures = [];
const check = (ok, what) => { if (ok) passed += 1; else failures.push(what); };

for (const site of SITES) {
  const dir = path.join("dist", site);
  if (!fs.existsSync(dir)) { console.error(`${dir} is missing; run npm run build first`); process.exit(1); }
  const { checked, problems } = assetProblems(dir);
  check(checked > 0 && problems.length === 0, `dist/${site}: ${checked} reference(s); ${problems.join("; ")}`);
}

const copy = fs.mkdtempSync(path.join(os.tmpdir(), "asset-versions-"));
try {
  for (const d of ["sites", "shared", "scripts", "functions"]) fs.cpSync(d, path.join(copy, d), { recursive: true });
  const build = (site) => {
    const run = spawnSync(process.execPath, ["scripts/build.mjs", site], { cwd: copy, encoding: "utf8" });
    if (run.status !== 0) throw new Error(`build ${site} failed: ${run.stderr.slice(-600)}`);
    const dir = path.join(copy, "dist", site);
    return new Map(htmlPages(dir).map((p) => [path.relative(dir, p), fs.readFileSync(p, "utf8")]));
  };
  const before = new Map(SITES.map((s) => [s, build(s)]));
  fs.appendFileSync(path.join(copy, "shared", "assets", "js", "forms.js"), "\n");
  for (const site of SITES) {
    const after = build(site);
    const withForms = [...before.get(site)].filter(([, html]) => FORMS.test(html));
    check(withForms.length > 0, `${site}: no page asks for forms.js with a hash`);
    for (const [page, html] of withForms) {
      const was = html.match(FORMS)[1];
      const now = after.get(page)?.match(FORMS)?.[1];
      check(now && now !== was, `${site}/${page}: forms.js changed and its address did not (${was} then ${now})`);
    }
    for (const [page, html] of before.get(site)) {
      const strip = (s) => s.replace(new RegExp(FORMS.source, "g"), 'forms.js"');
      check(after.has(page) && strip(after.get(page)) === strip(html), `${site}/${page}: more than the forms.js address changed`);
    }
  }

  // The check itself goes red on the three ways a page can be wrong.
  const site = path.join(copy, "dist", "ventures");
  const page = path.join(site, "pitch.html");
  const good = fs.readFileSync(page, "utf8");
  const refused = (html, why) => {
    fs.writeFileSync(page, html);
    const { problems } = assetProblems(site);
    check(problems.length > 0 && problems.every((p) => p.startsWith("pitch.html:")), `${why} was not refused: ${problems.join("; ") || "no problem seen"}`);
  };
  refused(good.replace(/(forms\.js)\?v=[0-9a-f]+/, "$1"), "a page without a hash");
  refused(good.replace(/(forms\.js\?v=)[0-9a-f]+/, "$10000000000"), "a page with an old hash");
  refused(good.replace(/<\/head>/i, '<script src="/assets/js/gone.js"></script></head>'), "a page asking for a file that is not built");
} finally {
  fs.rmSync(copy, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`ASSET VERSIONS FAILED (${failures.length}):\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(`ASSET VERSIONS PASS: ${passed} checks`);
