/**
 * Every page's address for one of our own scripts or stylesheets carries a short hash of that file's
 * content (forms.js?v=<hash>), so a change to the file is a new address and no browser keeps the old one.
 *
 * Why (2 Jan 2027): our own domains answer scripts and stylesheets with `max-age=14400` (the zone's
 * Browser Cache TTL; the same file on *.pages.dev answers `max-age=0`), while pages are revalidated on
 * every visit. A returning visitor got the new page with the old script for up to 4 hours.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const TAG = /<(script|link)\b[^>]*>/gi;
const ATTR = {
  script: /(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i,
  link: /(\shref\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i,
};

export function htmlPages(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) htmlPages(abs, acc);
    else if (e.name.endsWith(".html")) acc.push(abs);
  }
  return acc;
}

/** The file behind a reference, or null when it is not a script or stylesheet of our own. */
function ownAsset(site, page, url) {
  if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) return null;
  const bare = url.split(/[?#]/)[0];
  if (!/\.(js|css)$/i.test(bare)) return null;
  return bare.startsWith("/") ? path.join(site, bare) : path.join(path.dirname(page), bare);
}

export function assetVersion(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 10);
}

/** Every reference of our own in one page, handed to `each`, which may return a new address. */
function eachReference(site, page, each) {
  const html = fs.readFileSync(page, "utf8");
  return html.replace(TAG, (tag, name) => tag.replace(ATTR[name.toLowerCase()], (attr, lead, dq, sq, unquoted) => {
    const url = dq ?? sq ?? unquoted;
    const file = ownAsset(site, page, url);
    if (!file) return attr;
    const next = each(url, file);
    return next ? `${lead}"${next}"` : attr;
  }));
}

/** Build step: write the hash into every page of one built site. */
export function stampAssets(site) {
  const missing = [];
  let stamped = 0;
  for (const page of htmlPages(site)) {
    const next = eachReference(site, page, (url, file) => {
      if (!fs.existsSync(file)) { missing.push(`${path.relative(site, page)}: ${url} has no file in the build`); return null; }
      stamped += 1;
      return `${url.split(/[?#]/)[0]}?v=${assetVersion(file)}`;
    });
    fs.writeFileSync(page, next);
  }
  return { stamped, missing };
}

/** The check: every reference names its file's current content. */
export function assetProblems(site) {
  const problems = [];
  let checked = 0;
  for (const page of htmlPages(site)) {
    eachReference(site, page, (url, file) => {
      checked += 1;
      const want = fs.existsSync(file) ? assetVersion(file) : null;
      if (!want || url !== `${url.split(/[?#]/)[0]}?v=${want}`) {
        problems.push(`${path.relative(site, page)}: ${url} ${want ? `should end ?v=${want}` : "has no file in the build"}`);
      }
      return null;
    });
  }
  return { checked, problems };
}
