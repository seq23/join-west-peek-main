/**
 * Reads the site words marks (data-edit / data-edit-img) in a page's HTML, and finds the boxes that
 * could be marked. Shared by scripts/site_words_key.mjs (adds marks) and scripts/validate_site_words.mjs
 * (checks them). Structure only: which tags, where, text-only or not; never what the words mean.
 *
 * Locked (never marked, and a mark there fails the check): forms, nav, footer, script, style, noscript,
 * template, select, svg, anything inside a live region (aria-live: filled by a script), HTML comments
 * and the closed Give and Take block.
 */
export const TEXT_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'dt', 'dd', 'figcaption', 'blockquote', 'a', 'button', 'strong', 'em', 'small', 'span', 'title'];
const LOCKED_TAGS = ['form', 'nav', 'footer', 'script', 'style', 'noscript', 'template', 'select', 'svg', 'textarea'];
export const KEY_RE = /^[a-z0-9-]+\.[a-z0-9-]+$/;

/** The end index of the element whose open tag starts at `start` (nesting of the same tag counted). */
function blockEnd(html, start, tag) {
  const re = new RegExp(`<(/?)${tag}(?=[\\s>/])[^>]*>`, 'gi');
  re.lastIndex = start;
  let depth = 0;
  for (let m; (m = re.exec(html));) {
    if (m[1]) { depth -= 1; if (depth === 0) return re.lastIndex; } else if (!m[0].endsWith('/>')) depth += 1;
  }
  return html.length;
}

/** [start, end) ranges where nothing may be marked. */
export function lockedRanges(html) {
  const out = [];
  for (const m of html.matchAll(/<!--[\s\S]*?-->/g)) out.push([m.index, m.index + m[0].length]);
  for (const m of html.matchAll(/<!--GT:open-->[\s\S]*?<!--\/GT:open-->/g)) out.push([m.index, m.index + m[0].length]);
  for (const tag of LOCKED_TAGS) {
    for (const m of html.matchAll(new RegExp(`<${tag}(?=[\\s>])`, 'gi'))) out.push([m.index, blockEnd(html, m.index, tag)]);
  }
  for (const m of html.matchAll(/<([a-z][a-z0-9]*)(?=\s)[^>]*\saria-live=/gi)) out.push([m.index, blockEnd(html, m.index, m[1])]);
  return out;
}
export const inRanges = (ranges, i) => ranges.some(([a, b]) => i > a && i < b);

const attr = (tagText, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tagText); return m ? m[1] : null; };

/** Every mark on the page: { key, kind: 'text'|'meta'|'img', tag, index, inner (text marks), textOnly }. */
export function marks(html) {
  const out = [];
  for (const m of html.matchAll(/<([a-z][a-z0-9]*)(\s[^>]*?)?\sdata-edit(-img)?="([^"]*)"[^>]*>/gi)) {
    const tag = m[1].toLowerCase();
    const kind = m[3] ? 'img' : tag === 'meta' ? 'meta' : 'text';
    const mark = { key: m[4], kind, tag, index: m.index, openTag: m[0] };
    if (kind === 'text') {
      const end = blockEnd(html, m.index, tag);
      const inner = html.slice(m.index + m[0].length, end).replace(new RegExp(`</${tag}>$`, 'i'), '');
      mark.inner = inner;
      mark.textOnly = !inner.includes('<');
    }
    out.push(mark);
  }
  return out;
}

const slug = (s, words = 5) => String(s).toLowerCase()
  .replace(/&[a-z]+;|&#\d+;/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).slice(0, words).join('-') || 'box';

/**
 * The boxes that could be marked and are not yet: [{ index, insertAt, key }]. Text-only leaves of
 * TEXT_TAGS with at least one letter, no data-* hook, not hidden, outside every locked range; the
 * page title and description metas; photos with a real src that are not a logo or wordmark.
 */
export function candidates(html, base, { scriptIds = new Set() } = {}) {
  const ranges = lockedRanges(html);
  const taken = new Set(marks(html).map((m) => m.key));
  const out = [];
  const keyFor = (want) => { let k = `${base}.${want}`; let n = 2; while (taken.has(k)) k = `${base}.${want}-${n++}`; taken.add(k); return k; };
  const titleText = (/<title[^>]*>([^<]*)<\/title>/i.exec(html) || [])[1];
  const descText = attr((/<meta\s[^>]*name="description"[^>]*>/i.exec(html) || [''])[0], 'content');
  const shared = {};
  for (const m of html.matchAll(/<([a-z][a-z0-9]*)(\s[^>]*)?>/gi)) {
    const tag = m[1].toLowerCase();
    const open = m[0];
    if (/\sdata-edit(-img)?=/.test(open) || inRanges(ranges, m.index)) continue;
    if (scriptIds.has(attr(open, 'id'))) continue;
    const insertAt = m.index + 1 + m[1].length;
    if (tag === 'meta') {
      const name = (attr(open, 'name') || attr(open, 'property') || '').toLowerCase();
      const content = attr(open, 'content');
      if (!content) continue;
      let want = null;
      if (name === 'description') want = 'description';
      else if (['og:title', 'twitter:title'].includes(name)) want = content === titleText ? 'title' : 'share-title';
      else if (['og:description', 'twitter:description'].includes(name)) want = content === descText ? 'description' : 'share-description';
      if (!want) continue;
      const key = shared[want] || (shared[want] = (want === 'title' || want === 'description') ? `${base}.${want}` : keyFor(want));
      taken.add(key);
      out.push({ index: m.index, insertAt, key });
      continue;
    }
    if (tag === 'img') {
      const src = attr(open, 'src');
      if (!src || /logo|wordmark|favicon|icon|-mark\.|monogram/i.test(src) || /\sdata-[a-z-]+=/i.test(open) || /\shidden[\s>=]/i.test(open)) continue;
      out.push({ index: m.index, insertAt, key: keyFor(`photo-${slug(attr(open, 'alt') || src.split('/').pop().replace(/\.[a-z]+$/i, ''), 4)}`) });
      continue;
    }
    if (!TEXT_TAGS.includes(tag)) continue;
    if (/\sdata-[a-z-]+=/i.test(open) || /\s(hidden|aria-hidden)[\s>=]/i.test(open) || /class="[^"]*\bskip/i.test(open)) continue;
    const end = blockEnd(html, m.index, tag);
    const inner = html.slice(m.index + open.length, end).replace(new RegExp(`</${tag}>$`, 'i'), '');
    if (inner.includes('<') || !/[A-Za-z]/.test(inner.replace(/&[a-z]+;/gi, ''))) continue;
    if (tag === 'title') {
      const key = shared.title || (shared.title = `${base}.title`);
      taken.add(key);
      out.push({ index: m.index, insertAt, key });
      continue;
    }
    out.push({ index: m.index, insertAt, key: keyFor(slug(inner)) });
  }
  return out;
}

/**
 * Problems with one page's marks (empty when fine). `base` is the page's key prefix; `locked` true for
 * a page that may carry no mark at all.
 */
export function pageProblems(html, { base, locked, scriptIds = new Set() }) {
  const out = [];
  const list = marks(html);
  if (locked) return list.length ? [`${list.length} mark(s) on a locked page (first: ${list[0].key})`] : [];
  if (!list.length) out.push('no editable box marked (run node scripts/site_words_key.mjs)');
  const ranges = lockedRanges(html);
  const kinds = new Map();
  for (const m of list) {
    if (!KEY_RE.test(m.key)) out.push(`${m.key}: a key is <page>.<lowercase-words>`);
    else if (!m.key.startsWith(`${base}.`)) out.push(`${m.key}: a key on ${base}.html starts with "${base}."`);
    if (inRanges(ranges, m.index)) out.push(`${m.key}: marked inside a locked area (form, nav, footer, script, live region or comment)`);
    if (m.kind === 'text' && !m.textOnly) out.push(`${m.key}: a marked box must hold text only (it holds markup, which the editor would flatten)`);
    const id = attr(m.openTag, 'id');
    if (id && scriptIds.has(id)) out.push(`${m.key}: its page script rewrites #${id}, so an edit there would not show`);
    if (m.kind === 'img' && m.tag !== 'img') out.push(`${m.key}: data-edit-img is for <img> only`);
    const k = kinds.get(m.key) || [];
    k.push(m.tag);
    kinds.set(m.key, k);
  }
  for (const [key, tags] of kinds) {
    if (tags.length > 1 && !tags.every((t) => t === 'title' || t === 'meta')) out.push(`${key}: the same key on ${tags.length} boxes (only a title and its share copies may share one)`);
  }
  return out;
}

/** Ids a site's own scripts look up (getElementById): their text is the script's, never the editor's. */
export function scriptIdsIn(jsSources) {
  const ids = new Set();
  for (const js of jsSources) for (const m of js.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) ids.add(m[1]);
  return ids;
}
