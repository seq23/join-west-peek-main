/**
 * Every page's address for one of our own scripts or stylesheets carries a short hash of that file's
 * content (forms.js?v=<hash>), and so does every picture and font a stylesheet names (and its preload),
 * so a change to the file is a new address and no browser keeps the old one.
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
const PRELOAD = /\srel\s*=\s*["']?preload\b/i;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)/gi;
/* A quoted (or url()) name of a script or stylesheet: an import, a dynamic import, a CSS @import, a src set in code. */
const LOAD = /(?:["'`]|url\(\s*)([^"'`()\s]+\.(?:js|css)(?:[?#][^"'`()\s]*)?)(?=["'`)\s])/gi;
const CODE = /\.(js|css)$/i;
const MEDIA = /\.(woff2?|ttf|otf|jpe?g|png|webp|avif|gif|svg)$/i;

function files(dir, ext, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) files(abs, ext, acc);
    else if (e.name.endsWith(ext)) acc.push(abs);
  }
  return acc;
}

export const htmlPages = (dir) => files(dir, ".html");

/** The file a reference of our own points at, or null when it is not ours or not of this kind. */
function ownFile(site, from, url, ...kinds) {
  if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) return null;
  const bare = url.split(/[?#]/)[0];
  if (!kinds.some((kind) => kind.test(bare))) return null;
  return bare.startsWith("/") ? path.join(site, bare) : path.join(path.dirname(from), bare);
}

export function assetVersion(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 10);
}

/** The address a reference should have. A #fragment stays after the hash. */
function hashed(url, file) {
  const fragment = url.includes("#") ? url.slice(url.indexOf("#")) : "";
  return `${url.split(/[?#]/)[0]}?v=${assetVersion(file)}${fragment}`;
}

/** Every script, stylesheet and preload of our own in one page, handed to `each`, which may return a new address. */
function inPage(site, page, each) {
  return fs.readFileSync(page, "utf8").replace(TAG, (tag, name) => tag.replace(ATTR[name.toLowerCase()], (attr, lead, dq, sq, unquoted) => {
    const url = dq ?? sq ?? unquoted;
    const file = ownFile(site, page, url, CODE, ...(PRELOAD.test(tag) ? [MEDIA] : []));
    const next = file && each(url, file);
    return next ? `${lead}"${next}"` : attr;
  }));
}

/** Every picture and font of our own that one stylesheet names, handled the same way. */
function inStylesheet(site, sheet, each) {
  return fs.readFileSync(sheet, "utf8").replace(CSS_URL, (whole, dq, sq, unquoted) => {
    const url = dq ?? sq ?? unquoted;
    const file = ownFile(site, sheet, url, MEDIA);
    const next = file && each(url, file);
    return next ? `url('${next}')` : whole;
  });
}

/** Build step: write the hash into one built site. Stylesheets first, because a page's hash of a stylesheet covers what it names. */
export function stampAssets(site) {
  const missing = [];
  let stamped = 0;
  const stamp = (from) => (url, file) => {
    if (!fs.existsSync(file)) { missing.push(`${path.relative(site, from)}: ${url} has no file in the build`); return null; }
    stamped += 1;
    return hashed(url, file);
  };
  for (const sheet of files(site, ".css")) fs.writeFileSync(sheet, inStylesheet(site, sheet, stamp(sheet)));
  for (const page of htmlPages(site)) fs.writeFileSync(page, inPage(site, page, stamp(page)));
  return { stamped, missing };
}

/** The check: every reference names its file's current content. */
export function assetProblems(site) {
  const problems = [];
  let checked = 0;
  const verify = (from) => (url, file) => {
    checked += 1;
    const want = fs.existsSync(file) ? hashed(url, file) : null;
    if (url !== want) {
      problems.push(`${path.relative(site, from)}: ${url} ${want ? `should be ${want}` : "has no file in the build"}`);
    }
    return null;
  };
  for (const page of htmlPages(site)) inPage(site, page, verify(page));
  for (const sheet of files(site, ".css")) inStylesheet(site, sheet, verify(sheet));
  /* The build stamps nothing inside a script, and no stylesheet inside a stylesheet: such a load is refused unless it already carries the hash. */
  for (const from of [...files(site, ".js"), ...files(site, ".css")]) {
    for (const [, url] of fs.readFileSync(from, "utf8").matchAll(LOAD)) {
      const beside = ownFile(site, from, url, CODE);
      const file = beside && [beside, path.join(site, url.split(/[?#]/)[0])].find((f) => fs.existsSync(f));
      if (file) verify(from)(url, file);
    }
  }
  return { checked, problems };
}
