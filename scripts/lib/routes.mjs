/**
 * _routes.json for each site (scripts/build.mjs writes it): which requests run the Pages Functions.
 * Only the routes the functions/ tree defines, plus, on the two edited sites, the pages the site words
 * editor lists. Everything else (other pages, assets, the whole ventures site) is served static.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SITE_PAGES } from "../../functions/_lib/site-words/config.mjs";

/** The Functions routes of the functions/ tree: [[x]] → /dir and /dir/*, [x] → /dir/*, a file → its path. */
export function functionRoutes(dir = fileURLToPath(new URL("../../functions", import.meta.url))) {
  const out = [];
  for (const rel of fs.readdirSync(dir, { recursive: true }).map(String).sort()) {
    if (!rel.endsWith(".js") || rel.startsWith("_lib") || path.basename(rel) === "_middleware.js") continue;
    const parts = rel.replace(/\.js$/, "").split(path.sep);
    const last = parts.pop();
    const base = "/" + parts.join("/");
    if (/^\[\[.+\]\]$/.test(last)) out.push(base, `${base}/*`);
    else if (/^\[.+\]$/.test(last)) out.push(`${base}/*`);
    else out.push(`${base === "/" ? "" : base}/${last}`);
  }
  return out;
}
/** _routes.json for one site (Pages allows at most 100 rules). */
export function routesFor(site) {
  const pages = (SITE_PAGES[site] || []).flatMap((p) => (p.path === "/" ? ["/", "/index.html"] : [p.path, `${p.path}.html`, `${p.path}/`]));
  const include = [...new Set([...functionRoutes(), ...pages])];
  return { version: 1, include, exclude: [] };
}
