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
      mark.rich = attr(m[0], 'data-edit-rich');
    }
    out.push(mark);
  }
  return out;
}

/**
 * Rich boxes: a paragraph, list item or caption whose words hold a link or bold/italic words. It is one
 * box (data-edit="<key>" data-edit-rich="<n>") whose every word sits in a part: plain runs in
 * <span data-edit-part>, the n kept parts are the original <a>/<strong>/<em>/<b> with data-edit-part
 * added (their href, class and target untouched). The editor shows the kept parts in [square brackets];
 * only words change, never a link or a tag.
 */
export const RICH_TAGS = ['p', 'li', 'figcaption'];
const KEPT_RE = /<(a|strong|em|b)(\s[^>]*)?>([^<]*)<\/\1>/gi;

/** [{ index, end, key, html }] — the rich boxes the key script would make (already-rich ones skipped). */
export function richCandidates(html, base, { scriptIds = new Set(), taken = new Set(marks(html).map((m) => m.key)) } = {}) {
  const ranges = lockedRanges(html);
  const out = [];
  for (const m of html.matchAll(new RegExp(`<(${RICH_TAGS.join('|')})(\\s[^>]*)?>`, 'gi'))) {
    const tag = m[1].toLowerCase();
    const open = m[0];
    if (inRanges(ranges, m.index) || /\sdata-[a-z-]+=/i.test(open) || /\s(hidden|aria-hidden)[\s>=]/i.test(open) || /breadcrumb/i.test(attr(open, 'class') || '')) continue;
    if (scriptIds.has(attr(open, 'id'))) continue;
    const end = blockEnd(html, m.index, tag);
    const inner = html.slice(m.index + open.length, end).replace(new RegExp(`</${tag}>$`, 'i'), '');
    const kept = [...inner.matchAll(KEPT_RE)];
    if (!kept.length || inner.replace(KEPT_RE, '').includes('<')) continue;
    const bare = inner.replace(KEPT_RE, '');
    if (!/[A-Za-z]/.test(bare.replace(/&[a-z]+;/gi, '')) || /[[\]]/.test(inner.replace(/<[^>]*>/g, ''))) continue;
    let body = '';
    let at = 0;
    const plain = (t) => (/\S/.test(t) ? `<span data-edit-part>${t}</span>` : t);
    for (const k of kept) {
      body += plain(inner.slice(at, k.index));
      const attrs = (k[2] || '').replace(/\sdata-edit="[^"]*"/i, '');
      body += `<${k[1]}${attrs} data-edit-part>${k[3]}</${k[1]}>`;
      at = k.index + k[0].length;
    }
    body += plain(inner.slice(at));
    let key = `${base}.${slug(inner.replace(/<[^>]*>/g, ' '))}`;
    for (let n = 2; taken.has(key); n += 1) key = `${base}.${slug(inner.replace(/<[^>]*>/g, ' '))}-${n}`;
    taken.add(key);
    out.push({ index: m.index, end, key, html: `<${tag}${open.slice(1 + tag.length, -1)} data-edit="${key}" data-edit-rich="${kept.length}">${body}</${tag}>` });
  }
  return out;
}

/** What is wrong with one rich box's inner HTML (null when sound). */
export function richProblem(inner, n) {
  const parts = [...inner.matchAll(/<([a-z]+)(\s[^>]*)?\sdata-edit-part(\s[^>]*)?>([^<]*)<\/\1>/gi)];
  const rest = inner.replace(/<([a-z]+)(\s[^>]*)?\sdata-edit-part(\s[^>]*)?>([^<]*)<\/\1>/gi, '');
  if (/\S/.test(rest)) return 'every word in a rich box sits in a data-edit-part (it holds words or markup outside them)';
  const kept = parts.filter((p) => p[1].toLowerCase() !== 'span');
  if (kept.length !== Number(n)) return `data-edit-rich says ${n} kept part(s) but it holds ${kept.length}`;
  if (parts.some((p) => /\sdata-edit=/.test(p[0]))) return 'a part inside a rich box carries its own data-edit';
  if (parts.some((p) => /[[\]]/.test(p[4]))) return 'a rich box\'s words hold [ or ], which the editor uses to mark the kept parts';
  return null;
}

/** The published keys whose source words differ between two versions of a page (both must hold the box). */
export function rewordedKeys(beforeHtml, nowHtml, keys) {
  return keys.filter((k) => { const was = boxText(beforeHtml, k); const is = boxText(nowHtml, k); return was !== null && is !== null && was !== is; });
}

/** The source words of one key (text marks: the inner HTML, whitespace folded; metas: content), or null. */
export function boxText(html, key) {
  const m = marks(html).find((x) => x.key === key);
  if (!m) return null;
  if (m.kind === 'text') return m.inner.replace(/\s+/g, ' ').trim();
  if (m.kind === 'meta') return attr(m.openTag, 'content');
  return attr(m.openTag, 'src');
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
    if (/\sdata-[a-z-]+(=|(?=[\s>/]))/i.test(open) || /\s(hidden|aria-hidden)[\s>=]/i.test(open) || /class="[^"]*\bskip/i.test(open)) continue;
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
    if (m.kind === 'text' && m.rich !== null) { const p = richProblem(m.inner, m.rich); if (p) out.push(`${m.key}: ${p}`); } else if (m.kind === 'text' && !m.textOnly) out.push(`${m.key}: a marked box must hold text only (it holds markup, which the editor would flatten)`);
    const id = attr(m.openTag, 'id');
    // A photo mark only ever changes src/alt; the one script that fills a marked photo (the community
    // hero) leaves it alone once the editor has set it (data-loaded).
    if (id && scriptIds.has(id) && m.kind !== 'img') out.push(`${m.key}: its page script rewrites #${id}, so an edit there would not show`);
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
