/**
 * Site words + photos: the editor's screens. Calm, plain words, one decision per screen, works at 390 px
 * wide. Server-rendered HTML; the only script (APP_JS, served at EDITOR_PATH/app.js) shrinks photos,
 * filters boxes and warns about long text. Everything works without it except the photo shrink, and
 * the server refuses a photo the script did not clean.
 */
import { EDITOR_PATH } from './config.mjs';
import { RIGHTS_TEXT } from './photos.mjs';

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Source text that is already HTML-encoded (from our own pages): only a quote or a < could break out. */
const rawSafe = (v) => String(v ?? '').replace(/</g, '&lt;').replace(/"/g, '&quot;');
export const SITE_NAME = { community: 'joinwestpeek.com', productions: 'westpeekproductions.com' };
const q = (page) => encodeURIComponent(page);
const when = (ms) => new Date(ms).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const CSS = `
:root{color-scheme:light dark;--bg:#faf9f7;--fg:#1d1d1f;--muted:#5f6368;--line:#d9d6d0;--card:#fff;--accent:#1f4f8f;--accentfg:#fff;--warn:#8a4b00;--ok:#1e6b3a}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--fg:#f2f2f2;--muted:#a8a8a8;--line:#3a3a3a;--card:#1e1e1e;--accent:#8fb6f0;--accentfg:#0b1a2e;--warn:#f0b46b;--ok:#7fd39b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:17px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
main{max-width:680px;margin:0 auto;padding:20px 16px 120px}h1{font-size:1.5rem;line-height:1.25;margin:.2em 0 .6em}
p{margin:.4em 0 1em}.muted{color:var(--muted);font-size:.92rem}a{color:var(--accent)}
label{display:block;font-weight:600;margin:0 0 6px}input[type=email],input[type=text],input[inputmode],textarea,input[type=search]{width:100%;font:inherit;padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--fg)}
textarea{min-height:3.2em;resize:vertical}.btn{display:inline-block;font:inherit;font-weight:600;padding:12px 18px;border-radius:10px;border:1px solid var(--accent);background:var(--accent);color:var(--accentfg);text-decoration:none;cursor:pointer;min-height:48px}
.btn.ghost{background:transparent;color:var(--accent)}.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.box{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;margin:0 0 14px}.where{font-size:.85rem;color:var(--muted);font-weight:500;margin:0 0 4px}
.box img{max-width:100%;max-height:220px;border-radius:8px;display:block;margin:6px 0}.note{font-size:.9rem;color:var(--warn);margin:6px 0 0}.ok{color:var(--ok);font-weight:600}
.bar{position:fixed;left:0;right:0;bottom:0;background:var(--card);border-top:1px solid var(--line);padding:10px 16px calc(10px + env(safe-area-inset-bottom))}.bar .row{max-width:680px;margin:0 auto}
ul.pages{list-style:none;padding:0;margin:0}ul.pages li{margin:0 0 10px}ul.pages a{display:flex;justify-content:space-between;gap:8px;padding:14px;border:1px solid var(--line);border-radius:12px;background:var(--card);text-decoration:none;color:var(--fg);font-weight:600}
.tag{font-size:.8rem;font-weight:600;color:var(--warn);white-space:nowrap}.reset{font-weight:400;font-size:.9rem;display:flex;gap:6px;align-items:center;margin-top:6px}
.msg{padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--card);margin:0 0 16px}
`;

export function shell({ title, body, site }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>${esc(title)} · ${esc(SITE_NAME[site] || '')}</title><style>${CSS}</style></head><body><main>${body}</main><script src="${EDITOR_PATH}/app.js" defer></script></body></html>`;
}
const csrfField = (s) => `<input type="hidden" name="csrf" value="${esc(s.csrf)}">`;
const msgBox = (m) => (m ? `<p class="msg" role="status">${esc(m)}</p>` : '');

export function emailScreen({ site, message }) {
  return shell({ site, title: 'Sign in', body: `
<h1>Edit the words and photos on ${esc(SITE_NAME[site])}</h1>${msgBox(message)}
<form method="post" action="${EDITOR_PATH}/code">
<label for="email">Your email</label>
<input id="email" name="email" type="email" autocomplete="email" required maxlength="200">
<p class="muted">No password. We email you a 6-digit code.</p>
<button class="btn" type="submit">Email me a code</button>
</form>` });
}
export function codeScreen({ site, email, message }) {
  return shell({ site, title: 'Type your code', body: `
<h1>Check your email</h1>${msgBox(message)}
<p>If this address can edit ${esc(SITE_NAME[site])}, a 6-digit code is on its way. It works for 10 minutes.</p>
<form method="post" action="${EDITOR_PATH}/sign-in">
<input type="hidden" name="email" value="${esc(email)}">
<label for="code">The 6-digit code</label>
<input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
<p></p><button class="btn" type="submit">Sign in</button>
</form>
<p class="muted"><a href="${EDITOR_PATH}">Use another email or get a new code</a></p>` });
}
export const SIGN_IN_WORDS = {
  code_wrong: 'That code did not work. Check the newest email, or get a new code.',
  code_expired: 'That code has run out. Get a new one.',
  code_locked: 'Too many wrong tries for that code. Get a new one.',
  too_many: 'Too many tries for now. Wait an hour, then try again.'
};

export function pagesScreen({ site, session, pages, waiting, message }) {
  const items = pages.map((p) => `<li><a href="${EDITOR_PATH}/page?p=${q(p.path)}"><span>${esc(p.name)}</span>${waiting[p.path] ? '<span class="tag">Not live yet</span>' : ''}</a></li>`).join('');
  return shell({ site, title: 'Pick a page', body: `
<h1>Pick a page</h1>${msgBox(message)}
<ul class="pages">${items}</ul>
<form method="post" action="${EDITOR_PATH}/sign-out" class="row">${csrfField(session)}<span class="muted">Signed in as ${esc(session.email)}</span><button class="btn ghost" type="submit">Sign out</button></form>` });
}

/** One page's boxes in page order. `current` = what the box shows now (draft, else live, else source). */
export function pageScreen({ site, session, page, boxes, drift, waitingCount, liveCount, message }) {
  const fields = boxes.map((b) => {
    if (b.kind === 'img') {
      return `<div class="box" data-box data-find="${esc(`${b.where} ${b.label} ${b.alt}`)}"><p class="where">${esc(b.where)} — ${esc(b.label)}${b.pending ? ' · <span class="tag">Not live yet</span>' : ''}</p>
${b.src ? `<img src="${esc(b.src)}" alt="${esc(b.alt)}">` : '<p class="muted">No photo here yet. This space stays hidden on the site until you add one.</p>'}<p class="row"><a class="btn ghost" href="${EDITOR_PATH}/photo?p=${q(page.path)}&k=${encodeURIComponent(b.key)}">Change this photo</a></p></div>`;
    }
    const id = `f-${b.key.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    // `current` is plain text (escaped here); `raw` is our own page's encoded text (the browser decodes it).
    const shown = b.currentText !== undefined ? esc(b.currentText) : rawSafe(b.raw);
    const lines = Math.min(10, Math.max(2, Math.ceil((b.currentText ?? b.raw).length / 34)));
    return `<div class="box" data-box data-find="${esc(b.where)} ${esc(b.label)} ${shown}"><label class="where" for="${id}">${esc(b.where)} — ${esc(b.label)}${b.pending ? ' · <span class="tag">Not live yet</span>' : ''}</label>
<textarea id="${id}" name="t.${esc(b.key)}" rows="${lines}" data-orig-len="${(b.raw || '').length}">${shown}</textarea>
<input type="hidden" name="o.${esc(b.key)}" value="${shown}">${b.changed ? `<label class="reset"><input type="checkbox" name="reset.${esc(b.key)}" value="1"> Go back to the original words</label>` : ''}
${b.rich !== undefined ? '<p class="muted">Words in [square brackets] stay a link or bold. Change any words, but keep the brackets.</p>' : ''}<p class="note" data-long hidden>This is much longer than before. It may not fit the design; check it in Preview.</p></div>`;
  }).join('');
  const gone = drift.length ? `<h2>No longer on the page</h2><p class="muted">Someone changed this page's design and these boxes are gone from it. Your words are kept here; they do not show on the site.</p>${drift.map((d) => `<div class="box"><p class="where">${esc(d.key)}</p><p>${esc(typeof d.value === 'string' ? d.value : `Photo: ${d.value?.alt || ''}`)}</p></div>`).join('')}` : '';
  return shell({ site, title: page.name, body: `
<p class="muted"><a href="${EDITOR_PATH}">All pages</a></p>
<h1>${esc(page.name)}</h1>${msgBox(message)}
<p class="muted">${waitingCount ? `${waitingCount} change${waitingCount === 1 ? '' : 's'} not live yet. Press Preview, then Publish.` : 'Change any box, then press Preview.'} <a href="${esc(page.path)}" target="_blank" rel="noopener">See the live page</a></p>
<label for="find">Find words on this page</label><input id="find" type="search" placeholder="For example: integrity" data-find-input><p></p>
<form method="post" action="${EDITOR_PATH}/save" id="words">${csrfField(session)}<input type="hidden" name="p" value="${esc(page.path)}">
${fields}
<div class="bar"><div class="row"><button class="btn" type="submit" name="then" value="preview">Preview</button><button class="btn ghost" type="submit" name="then" value="stay">Save for later</button></div></div>
</form>
${gone}
<h2>Undo and history</h2>
${liveCount ? `<form method="post" action="${EDITOR_PATH}/undo">${csrfField(session)}<input type="hidden" name="p" value="${esc(page.path)}"><button class="btn ghost" type="submit">Undo the last publish</button></form>` : '<p class="muted">Nothing on this page has been changed yet.</p>'}
${waitingCount ? `<form method="post" action="${EDITOR_PATH}/discard">${csrfField(session)}<input type="hidden" name="p" value="${esc(page.path)}"><p></p><button class="btn ghost" type="submit">Throw away the changes not live yet</button></form>` : ''}
<p><a href="${EDITOR_PATH}/history?p=${q(page.path)}">Every change to this page</a></p>` });
}

export function photoScreen({ site, session, page, box, message }) {
  return shell({ site, title: 'Change a photo', body: `
<p class="muted"><a href="${EDITOR_PATH}/page?p=${q(page.path)}">Back to ${esc(page.name)}</a></p>
<h1>Change this photo</h1>${msgBox(message)}
<p class="where">${esc(box.where)}</p>${box.src ? `<img src="${esc(box.src)}" alt="${esc(box.alt)}" style="max-width:100%;max-height:240px;border-radius:8px">` : '<p class="muted">No photo here yet.</p>'}
<form method="post" action="${EDITOR_PATH}/photo" enctype="multipart/form-data" data-photo-form>${csrfField(session)}
<input type="hidden" name="p" value="${esc(page.path)}"><input type="hidden" name="k" value="${esc(box.key)}">
<p><label for="file">New photo</label><input id="file" name="file" type="file" accept="image/jpeg,image/png,image/webp,image/heic" required></p>
<p><label for="alt">Describe the photo in a few words</label><input id="alt" name="alt" type="text" maxlength="300" required value="${esc(box.alt)}"><span class="muted">Read aloud to people who cannot see it.</span></p>
<p><label class="reset"><input type="checkbox" name="rights" value="yes" required> ${esc(RIGHTS_TEXT)}</label></p>
<p class="muted" data-photo-status role="status"></p>
<button class="btn" type="submit">Use this photo</button>
<p class="muted">It is not live until you press Preview and Publish on the page.</p>
</form>` });
}

export function previewBar({ session, page }) {
  return `<div style="position:sticky;top:0;z-index:2147483647;background:#1f4f8f;color:#fff;font:600 16px/1.4 -apple-system,system-ui,sans-serif;padding:10px 14px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between">
<span>Preview: only you can see this.</span>
<span style="display:flex;gap:8px;flex-wrap:wrap"><a href="${EDITOR_PATH}/page?p=${q(page.path)}" style="color:#fff;padding:10px 14px;border:1px solid #fff;border-radius:10px;text-decoration:none">Keep editing</a>
<form method="post" action="${EDITOR_PATH}/publish" style="margin:0"><input type="hidden" name="csrf" value="${esc(session.csrf)}"><input type="hidden" name="p" value="${esc(page.path)}"><button type="submit" style="font:inherit;background:#fff;color:#1f4f8f;border:0;border-radius:10px;padding:10px 16px;cursor:pointer">Publish</button></form></span></div>`;
}

export function doneScreen({ site, session, page, what, changed }) {
  const head = { publish: 'Live now', undo: 'Undone', restore: 'Brought back', none: 'Nothing to publish' }[what] || 'Done';
  const line = { publish: `${changed} change${changed === 1 ? ' is' : 's are'} on the site now.`, undo: 'The page is back to how it was before the last publish.', restore: 'That version is on the site now.', none: 'There were no changes waiting on this page.' }[what] || '';
  return shell({ site, title: head, body: `
<h1 class="ok">${esc(head)}</h1><p>${esc(line)}</p>
<p class="row"><a class="btn" href="${esc(page.path)}" target="_blank" rel="noopener">See it on the site</a><a class="btn ghost" href="${EDITOR_PATH}/page?p=${q(page.path)}">Back to ${esc(page.name)}</a></p>
${what !== 'none' ? `<form method="post" action="${EDITOR_PATH}/undo">${csrfField(session)}<input type="hidden" name="p" value="${esc(page.path)}"><button class="btn ghost" type="submit">Undo</button></form>` : ''}` });
}

export function historyScreen({ site, session, page, rows, liveId }) {
  const words = { publish: 'Published', undo: 'Undone', restore: 'Brought back' };
  const items = rows.map((r) => `<div class="box"><p><strong>${esc(words[r.action] || r.action)}</strong> · ${esc(when(r.at))} · ${esc(String(r.by).split('@')[0])} · ${r.changed} box${r.changed === 1 ? '' : 'es'}${r.id === liveId ? ' · <span class="ok">on the site now</span>' : ''}</p>
${r.id === liveId ? '' : `<form method="post" action="${EDITOR_PATH}/restore">${csrfField(session)}<input type="hidden" name="p" value="${esc(page.path)}"><input type="hidden" name="v" value="${r.id}"><button class="btn ghost" type="submit">Bring this version back</button></form>`}</div>`).join('');
  return shell({ site, title: 'Every change', body: `
<p class="muted"><a href="${EDITOR_PATH}/page?p=${q(page.path)}">Back to ${esc(page.name)}</a></p>
<h1>Every change to ${esc(page.name)}</h1>${items || '<p>Nothing has been published on this page yet.</p>'}` });
}

export function plainScreen({ site, title, line }) {
  return shell({ site, title, body: `<h1>${esc(title)}</h1><p>${esc(line)}</p><p><a href="${EDITOR_PATH}">Start again</a></p>` });
}

/** The editor's only script: find-a-box, long-text note, skip unchanged boxes, shrink photos. */
export const APP_JS = `(() => {
  const find = document.querySelector('[data-find-input]');
  const filter = () => {
    const w = find.value.trim().toLowerCase();
    document.querySelectorAll('[data-box]').forEach((b) => { const t = (b.getAttribute('data-find') + ' ' + ((b.querySelector('textarea') || {}).value || '')).toLowerCase(); b.hidden = Boolean(w) && !t.includes(w); });
  };
  // Also once at start: words typed before this script arrived (a slow phone network) still filter.
  if (find) { find.addEventListener('input', filter); filter(); }
  document.querySelectorAll('textarea[data-orig-len]').forEach((t) => {
    const note = t.parentElement.querySelector('[data-long]');
    const orig = Number(t.getAttribute('data-orig-len')) || 0;
    const check = () => { if (note) note.hidden = !(t.value.length > orig * 1.5 + 40); };
    t.addEventListener('input', check); check();
  });
  const words = document.getElementById('words');
  if (words) words.addEventListener('submit', () => {
    words.querySelectorAll('textarea').forEach((t) => { if (t.value === t.defaultValue) { t.disabled = true; const o = words.querySelector('input[name="' + CSS.escape(t.name.replace(/^t\\./, 'o.')) + '"]'); if (o) o.disabled = true; } });
  });
  const form = document.querySelector('[data-photo-form]');
  if (!form) return;
  const status = form.querySelector('[data-photo-status]');
  const toBlob = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = form.file.files[0];
    if (!file) return;
    status.textContent = 'Getting the photo ready...';
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      let blob = await toBlob(c, 'image/webp', 0.85);
      if (!blob || blob.type !== 'image/webp') blob = await toBlob(c, 'image/jpeg', 0.85);
      const fd = new FormData(form);
      fd.set('file', blob, blob.type === 'image/webp' ? 'photo.webp' : 'photo.jpg');
      status.textContent = 'Saving...';
      const res = await fetch(form.action, { method: 'POST', body: fd, headers: { accept: 'application/json' } });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out.next) { location.href = out.next; return; }
      status.textContent = out.message || 'That did not work. Try again, or try another photo.';
    } catch (err) {
      status.textContent = 'This phone could not read that photo. Try another one.';
    }
  });
})();`;
