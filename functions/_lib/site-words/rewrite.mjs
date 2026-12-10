/**
 * Site words + photos: reading the marked boxes off a page, and laying changes over it (HTMLRewriter,
 * the Workers runtime's streaming HTML parser; no page is rebuilt).
 *
 * Text is plain text only: setInnerContent() and setAttribute() are given the words as text, so the
 * runtime escapes them; nothing typed in the editor is ever read as HTML. A photo change only ever
 * points at our own photo path (PHOTO_PATH/<id>.<webp|jpg|png>); anything else is ignored.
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
        current = box;
        el.onEndTag(() => { current = null; });
      },
      text(t) { if (current) current.raw += t.text; }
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
    rw = rw
      .on('[data-edit]', {
        element(el) {
          const v = overrides[el.getAttribute('data-edit')];
          if (typeof v !== 'string') return;
          const text = cleanText(v);
          // setAttribute escapes only the quote; & is escaped here so typed text shows exactly as typed.
          if (el.tagName.toLowerCase() === 'meta') el.setAttribute('content', text.replace(/&/g, '&amp;'));
          else el.setInnerContent(text);
        }
      })
      .on('[data-edit-img]', {
        element(el) {
          const v = overrides[el.getAttribute('data-edit-img')];
          if (!v || typeof v !== 'object' || !PHOTO_SRC_RE.test(String(v.src || ''))) return;
          el.setAttribute('src', v.src);
          el.removeAttribute('srcset');
          el.removeAttribute('sizes');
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
