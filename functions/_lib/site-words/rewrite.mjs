/**
 * Site words + photos: reading the marked boxes off a page, and laying changes over it (HTMLRewriter,
 * the Workers runtime's streaming HTML parser; no page is rebuilt).
 *
 * Text is plain text only: setInnerContent() and setAttribute() are given the words as text, so the
 * runtime escapes them; nothing typed in the editor is ever read as HTML. A photo change only ever
 * points at our own photo path (PHOTO_PATH/<id>.<webp|jpg|png>); anything else is ignored.
 *
 * Rich boxes (data-edit-rich="<n>", see scripts/lib/site_words_scan.mjs): the editor shows the n kept
 * parts (a link, bold or italic words) in [square brackets]. Each part's words are set as text; the
 * link, its address and the tag are the page's own and never change. A change whose bracket count no
 * longer matches the page's is not laid over it (the page shows its own words).
 *
 * The page description also updates the structured data (JSON-LD) "description" that repeated it, so
 * Google never reads two different descriptions for one page.
 */
import { PHOTO_PATH } from './config.mjs';

export const PHOTO_SRC_RE = new RegExp(`^${PHOTO_PATH}/[A-Za-z0-9_-]{16,64}\\.(webp|jpg|png)$`);
export const MAX_TEXT = 5000;

const LABELS = {
  h1: 'Big headline', h2: 'Section heading', h3: 'Small heading', h4: 'Small heading', h5: 'Small heading', h6: 'Small heading',
  p: 'Paragraph', li: 'List item', dt: 'Card title', dd: 'Card text', a: 'Button or link words', button: 'Button words',
  figcaption: 'Photo caption', blockquote: 'Quote', strong: 'Bold line', em: 'Short line', span: 'Short line', small: 'Small print line',
  title: 'Page title (browser tab and Google)', img: 'Photo'
};
function labelFor(tag, el) {
  if (tag === 'meta') {
    const n = (el.getAttribute('name') || el.getAttribute('property') || '').toLowerCase();
    return n.includes('title') ? 'Page title (when shared)' : 'Page description (Google and when shared)';
  }
  return LABELS[tag] || 'Words';
}

/** Cleans what was typed: plain text, no control characters, at most MAX_TEXT characters. */
export function cleanText(v) {
  return String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, MAX_TEXT);
}

/**
 * Splits a rich box's typed words into { plain: [n + 1 runs], kept: [n parts] }, or null when the
 * brackets do not give exactly n non-empty kept parts (a stray, nested or unclosed bracket).
 */
export function richSegments(text, n) {
  const t = String(text ?? '');
  const bits = t.split(/\[([^[\]]*)\]/);
  const plain = bits.filter((_, i) => i % 2 === 0);
  const kept = bits.filter((_, i) => i % 2 === 1);
  if (kept.length !== Number(n) || plain.some((p) => /[[\]]/.test(p)) || kept.some((k) => !k.trim())) return null;
  return { plain, kept };
}
/**
 * Why typed words cannot go into this rich box (null when they can). `parts` is the box's part order
 * ('p' plain, 'k' kept); words typed where the page has no plain run (before a link that opens the
 * line, say) have nowhere to go.
 */
export function richTextProblem(text, box) {
  const seg = richSegments(text, box.rich);
  if (!seg) return 'brackets';
  const slots = new Set();
  let c = 0;
  for (const k of box.parts) { if (k === 'k') c += 1; else slots.add(c); }
  return seg.plain.some((p, i) => p.trim() && !slots.has(i)) ? 'no_room' : null;
}
const decodeAttr = (v) => String(v ?? '').replace(/&(amp|quot|#39|apos|lt|gt);/g, (_, e) => ({ amp: '&', quot: '"', '#39': "'", apos: "'", lt: '<', gt: '>' })[e]);

/**
 * The page's boxes in page order: { key, kind: 'text'|'img', tag, raw (the source text, still
 * HTML-encoded), src, alt, where, label }. A key used twice (a title and its share-title) is one box.
 */
export async function collectBoxes(response) {
  const boxes = [];
  const seen = new Map();
  let section = '';
  let heading = null;
  let current = null;
  const rw = new HTMLRewriter()
    .on('h2', {
      element(el) { heading = { text: '' }; el.onEndTag(() => { if (heading) section = heading.text.replace(/\s+/g, ' ').trim().replace(/\.$/, ''); heading = null; }); },
      text(t) { if (heading) heading.text += t.text; }
    })
    .on('[data-edit]', {
      element(el) {
        const key = el.getAttribute('data-edit');
        const tag = el.tagName.toLowerCase();
        const where = section ? `In “${section}”` : 'Top of page';
        if (seen.has(key)) { current = null; return; }
        const box = { key, kind: 'text', tag, raw: '', where: tag === 'title' || tag === 'meta' ? 'Behind the page' : where, label: labelFor(tag, el) };
        seen.set(key, box);
        boxes.push(box);
        if (tag === 'meta') { box.raw = el.getAttribute('content') || ''; current = null; return; }
        if (el.hasAttribute('data-edit-rich')) {
          box.rich = Number(el.getAttribute('data-edit-rich'));
          box.parts = [];
          box.label = 'Paragraph with a link or bold words';
        }
        current = box;
        el.onEndTag(() => { current = null; });
      },
      // A rich box's words are read from its parts (below), never twice.
      text(t) { if (current && current.rich === undefined) current.raw += t.text; }
    })
    .on('[data-edit-rich] [data-edit-part]', {
      element(el) {
        if (!current || current.rich === undefined) return;
        const box = current;
        const kept = el.tagName.toLowerCase() !== 'span';
        box.parts.push(kept ? 'k' : 'p');
        if (kept) { box.raw += '['; el.onEndTag(() => { box.raw += ']'; }); }
      },
      text(t) { if (current && current.rich !== undefined) current.raw += t.text; }
    })
    .on('[data-edit-img]', {
      element(el) {
        const key = el.getAttribute('data-edit-img');
        if (seen.has(key)) return;
        const box = { key, kind: 'img', tag: 'img', src: el.getAttribute('src') || '', alt: el.getAttribute('alt') || '', where: section ? `In “${section}”` : 'Top of page', label: 'Photo' };
        seen.set(key, box);
        boxes.push(box);
      }
    });
  await rw.transform(response).arrayBuffer();
  for (const b of boxes) if (b.raw !== undefined) b.raw = b.raw.replace(/\s+/g, ' ').trim();
  // What a visitor sees first, in page order; the title and description (behind the page) last.
  const behind = (b) => b.where === 'Behind the page';
  return [...boxes.filter((b) => !behind(b)), ...boxes.filter(behind)];
}

/** Lays published (or, for Preview, draft) changes over a page. Keys with no change are untouched. */
export function applyOverrides(response, overrides, { preview = null } = {}) {
  const has = overrides && Object.keys(overrides).length;
  if (!has && !preview) return response;
  let rw = new HTMLRewriter();
  if (has) {
    let rich = null;
    // The page description as built (decoded) → what it now says, for the JSON-LD that repeats it.
    let description = null;
    let ld = null;
    rw = rw
      .on('[data-edit]', {
        element(el) {
          const v = overrides[el.getAttribute('data-edit')];
          if (typeof v !== 'string') return;
          const text = cleanText(v);
          if (el.hasAttribute('data-edit-rich')) {
            const seg = richSegments(text, el.getAttribute('data-edit-rich'));
            if (!seg) return;
            rich = { ...seg, c: 0 };
            el.onEndTag(() => { rich = null; });
            return;
          }
          if (el.tagName.toLowerCase() === 'meta') {
            const name = (el.getAttribute('name') || '').toLowerCase();
            if (name === 'description') description = { was: decodeAttr(el.getAttribute('content')), now: text };
            // setAttribute escapes only the quote; & is escaped here so typed text shows exactly as typed.
            el.setAttribute('content', text.replace(/&/g, '&amp;'));
          } else el.setInnerContent(text);
        }
      })
      .on('[data-edit-rich] [data-edit-part]', {
        element(el) {
          if (!rich) return;
          if (el.tagName.toLowerCase() === 'span') { el.setInnerContent(rich.plain[rich.c] ?? ''); return; }
          el.setInnerContent(rich.kept[rich.c] ?? '');
          rich.c += 1;
        }
      })
      .on('script[type="application/ld+json"]', {
        element() { ld = description ? { text: '' } : null; },
        text(t) {
          if (!ld) return;
          ld.text += t.text;
          if (!t.lastInTextNode) { t.remove(); return; }
          let out = ld.text;
          try {
            const swap = (o) => {
              if (Array.isArray(o)) return o.map(swap);
              if (!o || typeof o !== 'object') return o;
              return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === 'description' && v === description.was ? description.now : swap(v)]));
            };
            // As text inside <script>: "<" is written \u003c so no typed words can close the tag.
            out = JSON.stringify(swap(JSON.parse(ld.text)), null, 2).replace(/</g, '\\u003c');
          } catch { out = ld.text; }
          t.replace(out, { html: true });
          ld = null;
        }
      })
      .on('[data-edit-img]', {
        element(el) {
          const v = overrides[el.getAttribute('data-edit-img')];
          if (!v || typeof v !== 'object' || !PHOTO_SRC_RE.test(String(v.src || ''))) return;
          el.setAttribute('src', v.src);
          el.removeAttribute('srcset');
          el.removeAttribute('sizes');
          // The community hero photo is hidden until it has one (CSS [data-loaded]); now it has.
          el.setAttribute('data-loaded', '');
          if (typeof v.alt === 'string') el.setAttribute('alt', cleanText(v.alt).slice(0, 300).replace(/&/g, '&amp;'));
        }
      });
  }
  if (preview) {
    rw = rw
      .on('head', { element(el) { el.append('<meta name="robots" content="noindex, nofollow">', { html: true }); } })
      .on('body', { element(el) { el.prepend(preview, { html: true }); } });
  }
  return rw.transform(response);
}
