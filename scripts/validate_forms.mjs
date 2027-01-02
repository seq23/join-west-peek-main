/**
 * Form transmission validator.
 *
 * This exists because of a specific, measured failure. The apply form on
 * westpeek.ventures - the only conversion path on the fund's homepage - carried
 * `onsubmit="return false;"`, no action, no method, and not one `name`
 * attribute. Its entire submit handler set the button to a green "Submitted"
 * and reset it three seconds later. There was no fetch, no XMLHttpRequest, no
 * /api/ reference and no third-party form endpoint anywhere in the page. Every
 * founder who applied was thanked and discarded, and nothing in the repo's
 * build, its CI, or its validation matrix would ever have noticed.
 *
 * A build that only proves files were copied cannot catch that. So this asserts
 * the properties that actually matter about a form:
 *
 *   FORM-1  Every data-bearing control inside a transmitting form has a `name`.
 *           Without one the browser omits the value from the request body, so a
 *           form can POST perfectly and still deliver nothing.
 *   FORM-2  Every form either transmits or says in the markup why it does not.
 *   FORM-3  No form suppresses its own submit with onsubmit="return false".
 *   FORM-4  No <input type="file"> without a declared transport. A file input
 *           that drops the file is strictly worse than no file input, because
 *           the founder believes the deck arrived.
 *   FORM-5  Honeypot names are genuinely hidden and never labelled, and no
 *           visible field borrows a honeypot name. The names come from
 *           functions/api/lead.js so the client and server halves cannot drift.
 *   FORM-6  No inline script announces success without making a network call.
 *   FORM-7  The shared handler is driven against a stubbed fetch and must not
 *           show success for any response other than an ok status carrying
 *           {"ok":true}. This one is a behavioural test, not a pattern match.
 *   FORM-8  type="url" fields get https:// prefixed for the visitor, so native
 *           validation cannot refuse a whole submission over a bare domain.
 *   FORM-12 Every page that opts a form into the shared handler with
 *           data-westpeek-form actually loads shared/assets/js/forms.js. Without
 *           the script the browser submits natively and shows the visitor raw
 *           JSON from /api/lead - which is exactly what /update did on the
 *           28 Sep 2026 preview (it loaded community.js and nothing else).
 *   FORM-10 Every transmitting form is in shared/forms-register.json with a
 *           destination, and every registered form whose destination is the
 *           master network sheet is ACTUALLY WIRED to it - the markup posts to
 *           /api/lead, and lead.js genuinely fetches the Network OS door with
 *           the shared secret. The owner's rule (22 Sep 2026) is that adding
 *           people to the sheet is the DEFAULT; an exception is a decision
 *           somebody named on a date, not a form that quietly went nowhere.
 *           A settled exclusion ("excluded_not_ours" - the people filling the
 *           form in are a client's contacts, not West Peek's) is distinguished
 *           in the data from a genuine open item ("pending_decision"), so no
 *           later sweep reads a decision as a gap and wires it.
 *           The previous validator could not have caught that: it proved a form
 *           transmitted, never where to.
 *
 * Registered in package.json (`npm run validate`), in
 * .github/workflows/entity-validation.yml, and in REPO_VALIDATION_MATRIX.md.
 * A validator nobody wired into the gate is a validator that never runs.
 *
 * Usage: node scripts/validate_forms.mjs [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const SCAN_ROOTS = ['sites', 'dist'];
const LEAD_HANDLER = path.join(root, 'functions', 'api', 'lead.js');
const SHARED_HANDLER = path.join(root, 'shared', 'assets', 'js', 'forms.js');
const FORMS_REGISTER = path.join(root, 'shared', 'forms-register.json');
// Forms that reach the contacts tab through their own handler and a Network OS door, not /api/lead.
const NYE_DOOR = { action: '/api/nye-goal?form=1', handler: 'functions/api/nye-goal.js', call: 'postGoal(' };
const NETWORK_OS_DOOR_FORMS = { nye_goal_2027: NYE_DOOR, nye_goal_details: NYE_DOOR, nye_goal_help: NYE_DOOR, nye_help_offer: NYE_DOOR };

/** The env var names the sites use to reach the Network OS intake door. */
const INTAKE_URL_VAR = 'WP_NETWORK_OS_INTAKE_URL';
const INTAKE_SECRET_VAR = 'WP_NETWORK_OS_INTAKE_SECRET';

const failures = [];
const notes = [];

/**
 * How many individual assertions actually ran and held.
 *
 * A validator that prints "PASS" tells you it did not fail; it does not tell
 * you it did anything. Rule 0 in this house is that no stage may exit 0 having
 * done nothing, so this counts the checks and prints the number, and a change
 * that adds a rule has to move it up.
 */
let passes = 0;
function pass(n = 1) {
  passes += n;
}

function fail(rule, where, message) {
  failures.push({ rule, where, message });
}

function rel(p) {
  return path.relative(root, p).split(path.sep).join('/');
}

function htmlFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) htmlFiles(abs, acc);
    else if (entry.name.endsWith('.html')) acc.push(abs);
  }
  return acc;
}

/** Attributes of a single tag, lowercased keys, unquoted values. */
function attrsOf(tag) {
  const out = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  let first = true;
  while ((m = re.exec(tag))) {
    if (first) { first = false; continue; } // skip the element name itself
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

function lineOf(html, index) {
  return html.slice(0, index).split('\n').length;
}

// ---------------------------------------------------------------------------
// The honeypot names, read from the handler that enforces them.
// ---------------------------------------------------------------------------

const AUTOFILL_WORDS = /web|site|url|name|mail|phone|tel|mobile|company|org|address|street|city|town|zip|postal|country|state|region|birth|card|pass|user|login/i;

function honeypotNames() {
  if (!fs.existsSync(LEAD_HANDLER)) {
    fail('FORM-5', rel(LEAD_HANDLER), 'lead handler is missing; cannot read HONEYPOT_FIELDS');
    return [];
  }
  const src = fs.readFileSync(LEAD_HANDLER, 'utf8');
  const m = src.match(/const\s+HONEYPOT_FIELDS\s*=\s*\[([^\]]*)\]/);
  if (!m) {
    fail(
      'FORM-5',
      rel(LEAD_HANDLER),
      'no `const HONEYPOT_FIELDS = [...]` declaration found. The server must state its ' +
        'honeypot names in one place so the forms can be checked against them.'
    );
    return [];
  }
  const names = [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]);
  if (!names.length) fail('FORM-5', rel(LEAD_HANDLER), 'HONEYPOT_FIELDS is empty');
  else pass();
  // A trap named like something a browser or password manager fills (website, url, name, email,
  // phone, company, address...) is filled for real people by autofill, and they are dropped as bots
  // (Porch & Party, Dec 2026). Trap names must be meaningless to autofill.
  for (const n of names) {
    if (AUTOFILL_WORDS.test(n)) {
      fail('FORM-5', rel(LEAD_HANDLER), `honeypot name "${n}" is a word autofill recognises, so a real person's browser can fill the hidden trap. Use a name like _gotcha.`);
    }
  }
  return names;
}

// ---------------------------------------------------------------------------
// HTML rules
// ---------------------------------------------------------------------------

const NON_DATA_INPUT_TYPES = new Set(['submit', 'button', 'reset', 'image']);
const SUCCESS_PHRASE =
  /(submitted|thank you|thanks for|we(?:'|’)?ll be in touch|message sent|received\b|success)/i;

function isHidden(attrs) {
  if ((attrs.type || '').toLowerCase() === 'hidden') return true;
  if ('hidden' in attrs) return true;
  const style = (attrs.style || '').replace(/\s+/g, '').toLowerCase();
  return style.includes('display:none') || style.includes('visibility:hidden');
}

/**
 * A form's identity for register purposes: the site it lives on plus the value
 * of its hidden lead_type / lead_source field. Keyed this way so a form and its
 * built copy in dist/ resolve to the same register row - the alternative,
 * keying on the file path, would need every row listed twice and would drift.
 */
function formIdentity(file, formHtml) {
  const rp = rel(file);
  const site = (rp.match(/^(?:sites|dist)\/([^/]+)\//) || [])[1] || '';
  const named =
    (formHtml.match(/name\s*=\s*["'](?:lead_type|lead_source)["'][^>]*value\s*=\s*["']([^"']+)["']/i) || [])[1] ||
    (formHtml.match(/value\s*=\s*["']([^"']+)["'][^>]*name\s*=\s*["'](?:lead_type|lead_source)["']/i) || [])[1] ||
    '';
  return { site, form: named };
}

const observedForms = [];

function checkForm(file, html, formHtml, formIndex, hp) {
  const where = `${rel(file)}:${lineOf(html, formIndex)}`;
  const openTag = formHtml.match(/<form[^>]*>/i)[0];
  const formAttrs = attrsOf(openTag);

  // FORM-3 - a form that cancels its own submit and does nothing else.
  if (/return\s*(?:false|!1)/i.test(formAttrs.onsubmit || '')) {
    fail(
      'FORM-3',
      where,
      'form suppresses its own submit with onsubmit="' +
        formAttrs.onsubmit +
        '". Remove it and submit through a real handler.'
    );
  }

  const optedOut = 'data-no-transmit' in formAttrs;
  if (optedOut && !String(formAttrs['data-no-transmit']).trim()) {
    fail('FORM-2', where, 'data-no-transmit must carry a reason, not be empty.');
  }

  const action = (formAttrs.action || '').trim();
  const hasAction = action && action !== '#' && !/^javascript:/i.test(action);
  const sharedHandler = 'data-westpeek-form' in formAttrs;

  // FORM-2 - it transmits, or it says why not.
  if (!optedOut && !sharedHandler && !hasAction) {
    fail(
      'FORM-2',
      where,
      'form has no transmitting path: no data-westpeek-form, no usable action. ' +
        'Wire it to an endpoint, or mark it data-no-transmit="<reason>" if it is ' +
        'genuinely client-side only.'
    );
  }
  if (sharedHandler && !hasAction) {
    fail('FORM-2', where, 'data-westpeek-form is present but action is missing or unusable.');
  }
  if (sharedHandler && !/data-form-status/.test(formHtml)) {
    fail(
      'FORM-2',
      where,
      'data-westpeek-form with no [data-form-status] element: the visitor would get ' +
        'no success and no failure, which is how a silent drop looks.'
    );
  }

  // Which ids carry a visible <label for="...">?
  const labelled = new Set(
    [...formHtml.matchAll(/<label[^>]*\bfor\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1])
  );

  const controls = [...formHtml.matchAll(/<(input|textarea|select)\b[^>]*>/gi)];
  for (const c of controls) {
    const tag = c[1].toLowerCase();
    const a = attrsOf(c[0]);
    const type = (a.type || 'text').toLowerCase();
    const shown = c[0].replace(/\s+/g, ' ').slice(0, 110);

    // FORM-4 - a file input has to say where the bytes go.
    if (tag === 'input' && type === 'file') {
      const transport = a['data-file-transport'] || formAttrs['data-file-transport'] || '';
      if (!String(transport).trim()) {
        fail(
          'FORM-4',
          where,
          '<input type="file"> with no data-file-transport. This repo has no storage ' +
            'binding (no wrangler.toml, no wrangler.jsonc, no R2/KV/D1 anywhere) and ' +
            '/api/lead is a JSON/form-field email relay that cannot carry a file. ' +
            'Either declare the transport, or ask for a link instead. ' + shown
        );
      }
    }

    pass(); // FORM-4 held for this control
    if (tag === 'input' && NON_DATA_INPUT_TYPES.has(type)) continue;

    // FORM-1 - no name, no value in the request body.
    if (!('name' in a) || !String(a.name).trim()) {
      if (!optedOut) {
        fail(
          'FORM-1',
          where,
          `<${tag}> has no name attribute, so the browser will omit it from the ` +
            `submission entirely. ${shown}`
        );
      }
      continue;
    }

    pass(); // FORM-1 held for this control
    // FORM-5 - honeypots hidden, real fields not named like honeypots.
    if (hp.includes(a.name)) {
      if (!isHidden(a)) {
        fail(
          'FORM-5',
          where,
          `field "${a.name}" is one of the server's honeypot names ` +
            `(${hp.join(', ')}) but is visible. Anything a human is asked to fill in ` +
            `must never be a name the server discards. ${shown}`
        );
      }
      if (a.id && labelled.has(a.id)) {
        fail(
          'FORM-5',
          where,
          `honeypot "${a.name}" has a <label for="${a.id}">. A labelled trap is a trap ` +
            'for humans and assistive technology, not for bots.'
        );
      }
      pass(); // FORM-5 held for this honeypot
      if (String(a.tabindex) !== '-1') {
        fail(
          'FORM-5',
          where,
          `honeypot "${a.name}" is missing tabindex="-1", so a keyboard user can still ` +
            'tab into it and have their submission silently dropped.'
        );
      }
    }
  }

  if (!optedOut) {
    const identity = formIdentity(file, formHtml);
    observedForms.push({ ...identity, where, action, sharedHandler });

    // FORM-11 - the ventures deck forms (Scooter, 27 Sep 2026) ask for the deck
    // last, right before Submit, so a founder fills in everything else first.
    if (identity.site === 'ventures' && (identity.form === 'founder_apply' || identity.form === 'founder_pitch')) {
      const dataControls = controls
        .map((c) => attrsOf(c[0]))
        .filter((a) => (a.type || 'text').toLowerCase() !== 'hidden')
        .filter((a) => !hp.includes(a.name));
      const last = dataControls[dataControls.length - 1];
      pass();
      if (!last || (last.name !== 'deck_file' && last.name !== 'deck')) {
        fail(
          'FORM-11',
          where,
          `ventures form "${identity.form}" must end with the deck field (link or PDF) right before ` +
            `Submit; last data-bearing field was "${last && last.name}".`
        );
      }
    }
  }

  pass(); // FORM-2/FORM-3 held for this form
  return { optedOut, sharedHandler, hasAction };
}

/**
 * FORM-12 - a page that opts into the shared handler must load it.
 *
 * data-westpeek-form is only a promise that forms.js will take the submit. If
 * the page never loads the script, the browser POSTs natively and renders the
 * JSON body of /api/lead as the whole page. That is a silent-looking success
 * to the visitor (the request went through) and an unreadable one.
 */
function checkSharedHandlerLoaded(file, html, usesSharedHandler) {
  if (!usesSharedHandler) return;
  pass();
  const loads = /<script\b[^>]*\bsrc\s*=\s*["'](?:\/|\.\.?\/)?(?:[^"']*\/)?assets\/js\/forms\.js(?:\?v=[0-9a-f]+)?["']/i.test(html);
  if (!loads) {
    fail(
      'FORM-12',
      rel(file),
      'page carries a data-westpeek-form but never loads assets/js/forms.js, so the form ' +
        'submits natively and the visitor is shown raw JSON. Add ' +
        '<script src="/assets/js/forms.js"></script>.'
    );
  }
}

/** FORM-6 - an inline script that celebrates without calling anything. */
function checkInlineScripts(file, html, anyTransmittingForm) {
  if (!anyTransmittingForm) return;
  const blocks = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)];
  for (const b of blocks) {
    const attrs = attrsOf('<script' + b[1] + '>');
    const type = (attrs.type || '').toLowerCase();
    if (type.includes('json')) continue;
    if (attrs.src) continue;
    const body = b[2];
    const transmits = /\b(fetch\s*\(|XMLHttpRequest|sendBeacon|\.submit\s*\(\s*\))/.test(body);
    pass(); // FORM-6 examined this inline script
    if (transmits) continue;

    // Only literals that are actually written into the page count, so a comment
    // explaining the old bug does not trip the rule that replaced it.
    const written = [
      ...body.matchAll(
        /\.(?:textContent|innerText|innerHTML|value)\s*=\s*(?:'([^']*)'|"([^"]*)"|`([^`]*)`)/g
      )
    ].map((m) => m[1] ?? m[2] ?? m[3]);
    for (const literal of written) {
      if (SUCCESS_PHRASE.test(literal)) {
        fail(
          'FORM-6',
          `${rel(file)}:${lineOf(html, b.index)}`,
          `inline script writes "${literal}" but makes no network call. A success ` +
            'message the server never confirmed is the exact bug this validator exists for.'
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// FORM-7 - drive the real shared handler against a stubbed fetch.
// ---------------------------------------------------------------------------

function makeEl(tag) {
  return {
    tag,
    attrs: {},
    children: [],
    disabled: false,
    textContent: '',
    get firstChild() {
      return this.children.length ? this.children[0] : null;
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    getAttribute(k) {
      return k in this.attrs ? this.attrs[k] : null;
    },
    appendChild(c) {
      this.children.push(c);
      return c;
    },
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      return c;
    },
    querySelector() {
      return null;
    },
    text() {
      return this.children
        .map((c) => (c.nodeText !== undefined ? c.nodeText : c.text()))
        .join('');
    }
  };
}

function loadSharedHandler(fetchStub, extras = {}) {
  const src = fs.readFileSync(SHARED_HANDLER, 'utf8');
  const documentStub = {
    head: extras.head,
    readyState: 'complete',
    addEventListener() {},
    querySelectorAll() {
      return [];
    },
    createElement: (t) => makeEl(t),
    createTextNode: (t) => ({ nodeText: String(t) })
  };
  const shim = { ...(extras.turnstile ? { turnstile: extras.turnstile } : {}) };
  class FormDataStub {
    constructor(form) {
      this.form = form;
      const input = form && form.fileInput;
      this.fields = input && !input.disabled && input.files[0] ? { deck_file: input.files[0] } : {};
    }
    delete(k) {
      delete this.fields[k];
    }
    set(k, v) {
      this.fields[k] = v;
    }
  }
  // eslint-disable-next-line no-new-func
  const factory = new Function(
    'document',
    'fetch',
    'FormData',
    'globalThis',
    'setTimeout',
    'clearTimeout',
    'navigator',
    'XMLHttpRequest',
    `${src}\nreturn globalThis.WestPeekForms;`
  );
  const clock = extras.clock || { setTimeout, clearTimeout };
  const api = factory(documentStub, fetchStub, FormDataStub, shim, clock.setTimeout, clock.clearTimeout, extras.navigator || { onLine: true }, extras.XHR);
  if (!api || typeof api.wire !== 'function') {
    fail(
      'FORM-7',
      rel(SHARED_HANDLER),
      'shared handler does not expose globalThis.WestPeekForms.wire, so its success ' +
        'guard cannot be proven. Restore the export.'
    );
    return null;
  }
  return api;
}

function makeUrlInputStub() {
  const input = makeEl('input');
  input.type = 'url';
  input.value = '';
  input.listeners = {};
  input.addEventListener = (type, fn) => {
    (input.listeners[type] = input.listeners[type] || []).push(fn);
  };
  input.fire = (type, event) => {
    for (const fn of input.listeners[type] || []) fn(event || {});
  };
  return input;
}

function makeFormStub(successCopy, panel) {
  const status = makeEl('p');
  const button = makeEl('button');
  button.textContent = 'Submit →';
  const urlInput = makeUrlInputStub();
  const form = makeEl('form');
  form.attrs = { action: '/api/lead' };
  if (successCopy) form.attrs['data-success'] = successCopy;
  if (panel) {
    // A parent the handler can insert the thank-you panel into, and the opt-in.
    form.attrs['data-success-panel'] = 'true';
    form.attrs['data-success-title'] = panel.title;
    const parent = makeEl('div');
    parent.insertBefore = (node, before) => {
      const i = parent.children.indexOf(before);
      parent.children.splice(i >= 0 ? i : parent.children.length, 0, node);
      return node;
    };
    parent.children.push(form);
    form.parentNode = parent;
    form.hidden = false;
  }
  form.listeners = {};
  form.wasReset = false;
  form.urlInput = urlInput;
  form.addEventListener = (type, fn) => {
    (form.listeners[type] = form.listeners[type] || []).push(fn);
  };
  form.querySelectorAll = (sel) => (sel.includes('type="url"') ? [urlInput] : []);
  form.querySelector = (sel) => {
    if (sel.includes('data-form-status')) return status;
    if (sel.includes('submit')) return button;
    return null;
  };
  form.reset = () => {
    form.wasReset = true;
  };
  form.status = status;
  form.button = button;
  form.submit = () => {
    for (const fn of form.listeners.submit || []) fn({ preventDefault() {} });
  };
  return form;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * FORM-7, the Turnstile path (jwp-lead-lock, 23 Nov 2026). Cloudflare warned that tokens were
 * minted but never verified: the widget ran on every page view. Proven here against a stubbed
 * widget: no token is asked for until the visitor submits, the POST carries the token the widget
 * gave, a deck the server did not attach is named in the success line, and a widget that never
 * answers still sends (the server's unchecked lane decides).
 */
/** A clock the test moves by hand: timers run only when advance() passes their time. */
function fakeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map();
  return {
    setTimeout(fn, ms) { const id = next++; timers.set(id, { at: now + (ms || 0), fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= now && timers.has(id)) { timers.delete(id); t.fn(); }
      }
    }
  };
}

async function checkBotCheckClient() {
  const where = rel(SHARED_HANDLER);
  // A person shown the checkbox gets time to answer it: past the 15 s silent wait nothing is sent,
  // and their answer's token is what posts. A widget that never answers sends without a token
  // (the server's capped unchecked lane) instead of hanging the form.
  for (const scenario of ['interactive', 'silent']) {
    const posts = [];
    const widgetOpts = {};
    const clock = fakeClock();
    const turnstile = {
      render(holder, opts) { Object.assign(widgetOpts, opts); return 'w1'; },
      reset() {},
      execute() { if (scenario === 'interactive') widgetOpts['before-interactive-callback'](); }
    };
    const head = { appendChild(tag) { setTimeout(() => tag.onload(), 0); } };
    const fetchStub = (url, init) => {
      if (!init || init.method !== 'POST') return Promise.resolve({ ok: true, json: () => Promise.resolve({ bot_check: 'ok', turnstile_site_key: 'site-key' }) });
      posts.push(init.body);
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
    };
    const api = loadSharedHandler(fetchStub, { head, turnstile, clock });
    if (!api) return;
    const form = makeFormStub('Thanks, it reached us.');
    form.attrs['data-bot-check'] = 'turnstile';
    api.wire(form);
    for (let i = 0; i < 4; i += 1) await tick();
    form.submit();
    await tick();
    clock.advance(20000);
    await tick();
    if (scenario === 'silent') {
      if (posts.length === 1 && !posts[0].fields['cf-turnstile-response']) pass();
      else fail('FORM-7', where, `[turnstile silent] a widget that gives no token must still send, without one, after its wait; posts ${posts.length}`);
      continue;
    }
    const early = posts.length;
    widgetOpts.callback('tok-human');
    for (let i = 0; i < 4; i += 1) await tick();
    if (early === 0 && posts.length === 1 && posts[0].fields['cf-turnstile-response'] === 'tok-human') pass();
    else fail('FORM-7', where, `[turnstile interactive] a shown challenge must get time to be answered; posted ${early} before the answer, then ${posts.length} with ${posts[0] && posts[0].fields['cf-turnstile-response']}`);
  }
  // Pressed before the widget finished loading (fast or autofilled form, slow phone; preview run
  // 9 Dec 2026 posted no token): the send waits for the widget and posts its token. A widget whose
  // script never arrives still sends, without a token, after the wait.
  for (const scenario of ['loads_after_press', 'never_loads']) {
    const posts = [];
    const widgetOpts = {};
    const clock = fakeClock();
    let pendingTag = null;
    const turnstile = {
      render(holder, opts) { Object.assign(widgetOpts, opts); return 'w1'; },
      reset() {},
      execute() { setTimeout(() => widgetOpts.callback('tok-late'), 0); }
    };
    const head = { appendChild(tag) { pendingTag = tag; } };
    const fetchStub = (url, init) => {
      if (!init || init.method !== 'POST') return Promise.resolve({ ok: false, json: () => Promise.resolve({ bot_check: 'ok', turnstile_site_key: 'site-key' }) });
      posts.push(init.body);
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
    };
    const api = loadSharedHandler(fetchStub, { head, turnstile, clock });
    if (!api) return;
    const form = makeFormStub('Thanks, it reached us.');
    form.attrs['data-bot-check'] = 'turnstile';
    api.wire(form);
    for (let i = 0; i < 4; i += 1) await tick();
    form.submit();
    for (let i = 0; i < 4; i += 1) await tick();
    const early = posts.length;
    if (scenario === 'loads_after_press') {
      if (pendingTag) pendingTag.onload();
      for (let i = 0; i < 8; i += 1) await tick();
      if (early === 0 && posts.length === 1 && posts[0].fields['cf-turnstile-response'] === 'tok-late') pass();
      else fail('FORM-7', where, `[turnstile ${scenario}] a press before the widget loaded must wait for it and post its token; posted ${early} early, then ${posts.length} with ${posts[0] && posts[0].fields['cf-turnstile-response']}`);
    } else {
      clock.advance(20000);
      for (let i = 0; i < 4; i += 1) await tick();
      if (early === 0 && posts.length === 1 && !posts[0].fields['cf-turnstile-response']) pass();
      else fail('FORM-7', where, `[turnstile ${scenario}] a widget that never loads must still send, without a token, after the wait; posted ${early} early, then ${posts.length}`);
    }
  }
  for (const scenario of ['token', 'deck_not_attached']) {
    const executed = [];
    const posts = [];
    const widgetOpts = {};
    const turnstile = {
      render(holder, opts) { Object.assign(widgetOpts, opts); return 'w1'; },
      reset() {},
      execute(id) { executed.push(id); setTimeout(() => widgetOpts.callback('tok-123'), 0); }
    };
    const head = { appendChild(tag) { setTimeout(() => tag.onload(), 0); } };
    const fetchStub = (url, init) => {
      if (!init || init.method !== 'POST') {
        return Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false, bot_check: 'ok', turnstile_site_key: 'site-key' }) });
      }
      posts.push(init.body);
      const deck = scenario === 'deck_not_attached' ? 'not_attached' : 'attached';
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, deck }) });
    };
    const api = loadSharedHandler(fetchStub, { head, turnstile });
    if (!api) return;
    const form = makeFormStub('Thanks, it reached us.');
    form.attrs['data-bot-check'] = 'turnstile';
    api.wire(form);
    for (let i = 0; i < 4; i += 1) await tick();
    if (widgetOpts.execution === 'execute' && executed.length === 0) pass();
    else fail('FORM-7', where, `[turnstile ${scenario}] the widget must wait for submit (execution "execute", no token on page view); got execution=${widgetOpts.execution}, executed ${executed.length} time(s) before submit`);
    form.submit();
    for (let i = 0; i < 4; i += 1) await tick();
    if (executed.length === 1 && posts.length === 1 && posts[0].fields['cf-turnstile-response'] === 'tok-123') pass();
    else fail('FORM-7', where, `[turnstile ${scenario}] submit must ask the widget once and post its token; executed ${executed.length}, posts ${posts.length}, token ${posts[0] && posts[0].fields['cf-turnstile-response']}`);
    const text = form.status.text();
    const noted = /did not come through/.test(text);
    if (scenario === 'deck_not_attached' ? noted : !noted) pass();
    else fail('FORM-7', where, `[turnstile ${scenario}] deck note shown=${noted} in "${text}"`);
  }
}

/**
 * FORM-15 (2 Jan 2027): a founder with a deck on a phone. A file the server would refuse (over its limit,
 * empty, not a PDF) is refused when picked; the deck is never dropped without saying so, even when the human
 * check is late, blocked or failed to load once; the upload shows progress and says when it broke off.
 */
async function checkDeckFile() {
  const where = rel(SHARED_HANDLER);
  const limit = Number(/const MAX_FILE_BYTES = (\d+) \* 1024 \* 1024/.exec(fs.readFileSync(path.join(root, 'functions/api/lead.js'), 'utf8'))[1]) * 1024 * 1024;
  // scenario: ok | blocked (the check script never loads) | late (it loads after 20 s) | flaky (it fails once) | nokey
  const open = async (scenario = 'ok') => {
    const posts = [], sends = [], clock = fakeClock();
    let widget = null, loads = 0, scrolls = 0;
    const turnstile = { render(holder, opts) { widget = opts; return 'w1'; }, reset() {}, execute() { setTimeout(() => widget.callback('tok'), 0); } };
    const head = {
      appendChild(tag) {
        loads += 1;
        const fails = scenario === 'blocked' || (scenario === 'flaky' && loads === 1);
        if (scenario === 'late') clock.setTimeout(() => tag.onload(), 20000);
        else setTimeout(() => (fails ? tag.onerror() : tag.onload()), 0);
      }
    };
    const events = () => {
      const on = {};
      return { addEventListener: (type, fn) => { on[type] = fn; }, fire: (type, event) => { if (on[type]) on[type](event || {}); } };
    };
    class XHR {
      constructor() { Object.assign(this, events()); this.upload = events(); this.status = 0; this.responseText = ''; sends.push(this); }
      open() {}
      setRequestHeader() {}
      send(data) { posts.push(data.fields); }
      abort() { this.aborted = true; this.fire('abort'); }
      reply(body, status = 200) { this.status = status; this.responseText = JSON.stringify(body); this.fire('load'); }
    }
    const api = loadSharedHandler((url, init) => {
      if (!init || init.method !== 'POST') return Promise.resolve({ ok: true, json: () => Promise.resolve(scenario === 'nokey' ? {} : { turnstile_site_key: 'site-key' }) });
      posts.push(init.body.fields);
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
    }, { head, turnstile, clock, XHR });
    const form = makeFormStub('Thanks, it reached us.');
    form.attrs['data-bot-check'] = 'turnstile';
    const shown = [];
    form.status.scrollIntoView = () => { scrolls += 1; shown.push(form.status.text()); };
    const file = makeUrlInputStub();
    file.name = 'deck_file';
    file.files = [];
    Object.defineProperty(file, 'value', { get: () => (file.files.length ? 'deck.pdf' : ''), set: (v) => { if (!v) file.files = []; } });
    form.fileInput = file;
    const find = form.querySelector;
    form.querySelector = (sel) => (sel === 'input[type="file"]' ? file : find(sel));
    api.wire(form);
    const settle = async () => { for (let i = 0; i < 8; i += 1) await tick(); };
    await settle();
    const pdf = (size = 1024, head_ = '%PDF-') => ({ size, slice: () => ({ text: () => (head_ === null ? Promise.reject(new Error('unreadable')) : Promise.resolve(head_)) }) });
    const t = {
      form, file, posts, sends, clock, settle, pdf,
      text: () => form.status.text(),
      scrolls: () => scrolls,
      shown: () => shown,
      pick: async (f) => { file.files = [f]; file.fire('change'); await settle(); },
      press: async () => { form.submit(); await settle(); },
      wait: async (ms) => { clock.advance(ms); await settle(); }
    };
    return t;
  };
  const check = (ok, what) => (ok ? pass() : fail('FORM-15', where, what));
  const note = /did not come through with it, so please email it to info@westpeek\.ventures/;
  const notSent = /nothing was sent/i;

  // Refused the moment they are picked, each saying nothing was sent.
  for (const [what, made, words] of [
    ['a file over the limit', (t) => t.pdf(limit + 1), /over 10 MB.*email the PDF to info@westpeek\.ventures\./],
    ['an empty file', (t) => t.pdf(0), /empty/],
    ['a file that is not a PDF', (t) => t.pdf(1024, 'PK\u0003\u0004x'), /not a PDF/],
    ['a file the phone cannot open', (t) => t.pdf(1024, null), /could not open/]
  ]) {
    const t = await open();
    await t.pick(made(t));
    check(words.test(t.text()) && notSent.test(t.text()) && t.file.files.length === 0 && t.posts.length === 0 && t.scrolls() > 0, `${what} is refused when picked, on screen; saw "${t.text()}"`);
    // The address is written after the words are scrolled to, so the line is scrolled to again with it.
    if (what === 'a file over the limit') check(words.test(t.shown().at(-1) || ''), `the address is scrolled into view with the refusal; last shown "${t.shown().at(-1)}"`);
    await t.pick(t.pdf(limit));
    check(t.text() === '' && t.file.files.length === 1, `after ${what}, a good file at the limit is taken and the old line goes; saw "${t.text()}"`);
  }

  // The same rules at the press, for a file that reached the input with no change event.
  const pressed = await open();
  pressed.file.files = [pressed.pdf(0)];
  await pressed.press();
  check(pressed.posts.length === 0 && /empty/.test(pressed.text()) && !pressed.form.button.disabled && !pressed.file.disabled, `a bad file is refused at the press too; posts ${pressed.posts.length}, saw "${pressed.text()}"`);

  // Taken off and pressed again with no link: never a bare "Received".
  await pressed.press();
  check(pressed.posts.length === 1 && note.test(pressed.text()), `after a file was taken off, the success line says the deck is not there; saw "${pressed.text()}"`);

  // A good deck: one send for two presses, the input locked, real progress, and no note.
  const good = await open();
  await good.pick(good.pdf(9 * 1024 * 1024));
  await good.press();
  await good.press();
  check(good.posts.length === 1 && Boolean(good.posts[0].deck_file) && good.posts[0]['cf-turnstile-response'] === 'tok' && good.file.disabled === true, `one send, with the deck and the token, and the file box locked; posts ${good.posts.length}`);
  check(/Sending your deck\..*keep this page open/.test(good.text()), `a deck on its way is said; saw "${good.text()}"`);
  check(/On a slow connection/.test(good.shown().at(-1) || ''), `the longer waiting line is scrolled into view once it is written; last shown "${good.shown().at(-1)}"`);
  good.sends[0].upload.fire('progress', { lengthComputable: true, loaded: 35, total: 100 });
  check(/30% uploaded/.test(good.text()), `the upload shows how far it is; saw "${good.text()}"`);
  good.sends[0].upload.fire('load');
  check(/Upload done/.test(good.text()), `a finished upload says it is waiting; saw "${good.text()}"`);
  good.sends[0].reply({ ok: true, deck: 'attached' });
  await good.settle();
  check(/Thanks, it reached us/.test(good.text()) && !note.test(good.text()) && good.file.disabled === false, `an attached deck gets the plain success line; saw "${good.text()}"`);

  // The server did not say the deck is attached: the note, whatever else it said.
  for (const body of [{ ok: true, deck: 'not_attached' }, { ok: true, sheet: 'skipped' }]) {
    const t = await open();
    await t.pick(t.pdf());
    await t.press();
    t.sends[0].reply(body, 202);
    await t.settle();
    check(note.test(t.text()), `a reply of ${JSON.stringify(body)} to a deck names the missing deck; saw "${t.text()}"`);
  }

  // A check that is only late must not cost the founder the deck (the review's must-fix).
  const late = await open('late');
  await late.pick(late.pdf());
  await late.press();
  await late.wait(16000);
  check(late.posts.length === 0 && notSent.test(late.text()) && /email it to info@westpeek\.ventures/.test(late.text()) && !late.form.button.disabled, `with no check answer nothing goes, and the line says so; posts ${late.posts.length}, saw "${late.text()}"`);
  await late.wait(5000);
  await late.press();
  check(late.posts.length === 1 && Boolean(late.posts[0].deck_file) && late.posts[0]['cf-turnstile-response'] === 'tok', `pressed again with a token, the deck goes; posts ${late.posts.length}, fields ${Object.keys(late.posts[0] || {})}`);

  // A check that never comes: told once, then the words go without the deck, and both sides hear it.
  const blocked = await open('blocked');
  await blocked.pick(blocked.pdf());
  await blocked.press();
  check(blocked.posts.length === 0 && notSent.test(blocked.text()), `a blocked check is said before the deck is dropped; posts ${blocked.posts.length}, saw "${blocked.text()}"`);
  await blocked.pick(blocked.pdf(2048));
  check(blocked.text() === '', `swapping the file clears the old message; saw "${blocked.text()}"`);
  await blocked.press();
  check(blocked.posts.length === 1 && !blocked.posts[0].deck_file && Boolean(blocked.posts[0].deck_file_left_out), `the next press sends, without the deck and saying so to the reader; posts ${blocked.posts.length}`);
  check(note.test(blocked.text()), `and the page says the deck was not included; saw "${blocked.text()}"`);

  // A check script that failed once on a weak signal is asked for again.
  const flaky = await open('flaky');
  await flaky.pick(flaky.pdf());
  await flaky.press();
  check(flaky.posts.length === 1 && Boolean(flaky.posts[0].deck_file) && flaky.posts[0]['cf-turnstile-response'] === 'tok', `a check that failed to load once is loaded again; posts ${flaky.posts.length}, saw "${flaky.text()}"`);

  // No check configured: nothing to wait for, the server decides.
  const nokey = await open('nokey');
  await nokey.pick(nokey.pdf());
  await nokey.press();
  check(nokey.posts.length === 1 && Boolean(nokey.posts[0].deck_file), `with no check configured the file goes; posts ${nokey.posts.length}, saw "${nokey.text()}"`);

  // A broken upload, a lost answer and a very slow one each say only what is known.
  const cut = await open();
  await cut.pick(cut.pdf());
  await cut.press();
  cut.sends[0].upload.fire('progress', { lengthComputable: true, loaded: 50, total: 100 });
  cut.sends[0].fire('error');
  await cut.settle();
  check(/upload stopped before your deck finished, so nothing was sent/.test(cut.text()) && !cut.form.button.disabled && !cut.file.disabled, `a connection that drops mid-upload says nothing was sent; saw "${cut.text()}"`);

  const lost = await open();
  await lost.pick(lost.pdf());
  await lost.press();
  lost.sends[0].upload.fire('load');
  lost.sends[0].fire('error');
  await lost.settle();
  check(/cannot confirm/.test(lost.text()) && !notSent.test(lost.text()), `an upload with no answer is unconfirmed, never "nothing was sent"; saw "${lost.text()}"`);

  const slow = await open();
  await slow.pick(slow.pdf(9 * 1024 * 1024));
  await slow.press();
  await slow.wait(100000);
  check(slow.sends.length === 1 && !slow.sends[0].aborted, 'a deck still uploading after 100 seconds is not given up on');
  await slow.wait(200000);
  check(slow.sends[0].aborted === true && /cannot confirm/.test(slow.text()), `but it does not hang for ever; saw "${slow.text()}"`);
}

/**
 * FORM-14 (wpv-form-proof, 9 Dec 2026): a phone on a weak signal or with no signal. A request that
 * never answers ends, after the send wait, in a plain "cannot confirm" error with the address and
 * the button back - never "Sending…" forever; an offline phone is told at once and nothing is sent.
 */
async function checkSlowAndOffline() {
  const where = rel(SHARED_HANDLER);
  const clock = fakeClock();
  let aborted = false;
  const hang = (url, init) => new Promise((resolve, reject) => {
    if (init && init.signal) init.signal.addEventListener('abort', () => { aborted = true; reject(new Error('AbortError')); });
  });
  const api = loadSharedHandler(hang, { clock });
  if (!api) return;
  const form = makeFormStub('Received. Validator success copy.');
  api.wire(form);
  form.submit();
  await tick();
  clock.advance(44000);
  await tick();
  if (form.status.getAttribute('data-state') !== 'pending') fail('FORM-14', where, 'a slow request was given up before the send wait');
  clock.advance(2000);
  await tick(); await tick(); await tick();
  const text = form.status.text();
  if (!aborted) fail('FORM-14', where, 'a request that never answered was not aborted after the send wait');
  if (form.status.getAttribute('data-state') !== 'error' || !/cannot confirm/i.test(text) || !/@/.test(text)) fail('FORM-14', where, `a hung request did not end in the "cannot confirm" error with an address (got "${text}")`);
  else if (form.button.disabled) fail('FORM-14', where, 'the button stayed disabled after the send wait');
  else pass();

  let calls = 0;
  const offline = loadSharedHandler(() => { calls += 1; return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) }); }, { navigator: { onLine: false } });
  const f2 = makeFormStub('Received. Validator success copy.');
  let scrolled = 0;
  f2.status.scrollIntoView = () => { scrolled += 1; };
  offline.wire(f2);
  f2.submit();
  await tick();
  if (scrolled) fail('FORM-14', where, 'a form with no file box was scrolled');
  if (calls !== 0 || f2.status.getAttribute('data-state') !== 'error' || !/offline/i.test(f2.status.text())) fail('FORM-14', where, `an offline phone was not told plainly (calls=${calls}, "${f2.status.text()}")`);
  else pass();
}

async function checkSharedHandlerBehaviour() {
  if (!fs.existsSync(SHARED_HANDLER)) {
    fail('FORM-7', rel(SHARED_HANDLER), 'shared submit handler is missing');
    return;
  }
  const SUCCESS_COPY = 'Received. Validator success copy.';
  const where = rel(SHARED_HANDLER);

  const cases = [
    {
      name: 'ok status with {"ok":true}',
      fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) }),
      expect: 'ok'
    },
    {
      name: '200 carrying {"ok":false}',
      fetch: () =>
        Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: false, error: 'x' }) }),
      expect: 'error'
    },
    {
      name: '503 delivery_not_configured',
      fetch: () =>
        Promise.resolve({
          ok: false,
          json: () => Promise.resolve({ ok: false, error: 'delivery_not_configured' })
        }),
      expect: 'error'
    },
    {
      name: '502 delivery_failed',
      fetch: () =>
        Promise.resolve({
          ok: false,
          json: () => Promise.resolve({ ok: false, error: 'delivery_failed' })
        }),
      expect: 'error'
    },
    {
      name: 'ok status with unparseable body',
      fetch: () => Promise.resolve({ ok: true, json: () => Promise.reject(new Error('bad json')) }),
      expect: 'error'
    },
    {
      name: 'network error',
      fetch: () => Promise.reject(new Error('offline')),
      expect: 'error'
    }
  ];

  for (const c of cases) {
    let calls = 0;
    const api = loadSharedHandler(() => {
      calls += 1;
      return c.fetch();
    });
    if (!api) return;
    const form = makeFormStub(SUCCESS_COPY);
    api.wire(form);
    form.submit();

    // Before the response lands, nothing may look like success.
    if (form.status.getAttribute('data-state') !== 'pending') {
      fail('FORM-7', where, `[${c.name}] status is not "pending" while the request is in flight`);
    }
    if (!form.button.disabled) {
      fail('FORM-7', where, `[${c.name}] submit button is not disabled while sending`);
    }
    if (SUCCESS_PHRASE.test(form.status.text())) {
      fail(
        'FORM-7',
        where,
        `[${c.name}] a success phrase was shown before the server answered: "${form.status.text()}"`
      );
    }
    // A double-click must not fire a second request.
    form.submit();
    if (calls !== 1) {
      fail('FORM-7', where, `[${c.name}] re-entrant submit fired ${calls} requests, expected 1`);
    }

    await tick();
    await tick();

    const state = form.status.getAttribute('data-state');
    const text = form.status.text();

    if (state !== c.expect) {
      fail('FORM-7', where, `[${c.name}] expected data-state "${c.expect}", got "${state}" (${text})`);
    }
    if (c.expect === 'ok') {
      if (text !== SUCCESS_COPY) {
        fail('FORM-7', where, `[${c.name}] expected the form's data-success copy, got "${text}"`);
      }
      if (!form.wasReset) fail('FORM-7', where, `[${c.name}] form was not reset after success`);
    } else {
      if (SUCCESS_PHRASE.test(text)) {
        fail(
          'FORM-7',
          where,
          `[${c.name}] failure was reported with success wording: "${text}". The server ` +
            'did not confirm receipt.'
        );
      }
      if (!/@/.test(text)) {
        fail('FORM-7', where, `[${c.name}] failure message gives no fallback address: "${text}"`);
      }
      if (form.wasReset) {
        fail(
          'FORM-7',
          where,
          `[${c.name}] form was reset on a failure, discarding what the visitor typed`
        );
      }
    }
    if (form.button.disabled) {
      fail('FORM-7', where, `[${c.name}] submit button left disabled after the request settled`);
    }
    if (form.button.textContent !== 'Submit →') {
      fail(
        'FORM-7',
        where,
        `[${c.name}] submit button label not restored: "${form.button.textContent}"`
      );
    }
  }

  pass(cases.length);
  notes.push(`FORM-7: shared handler driven through ${cases.length} stubbed responses`);

  // The thank-you panel (28 Sep 2026): a form that opts in with
  // data-success-panel is REPLACED by a visible panel carrying its title and
  // success copy - after a confirmed success only. On a failure nothing is
  // replaced and no panel appears, so a visitor whose submission did not
  // arrive is never shown a thank-you.
  const PANEL_TITLE = 'Validator panel title';
  const findPanel = (parent) => parent.children.find((c) => c.className === 'wp-form-thanks');
  for (const c of cases) {
    const api = loadSharedHandler(() => c.fetch());
    if (!api) return;
    const form = makeFormStub(SUCCESS_COPY, { title: PANEL_TITLE });
    api.wire(form);
    form.submit();
    await tick();
    await tick();
    const panel = findPanel(form.parentNode);
    if (c.expect === 'ok') {
      if (!panel) fail('FORM-7', where, `[panel: ${c.name}] no thank-you panel was inserted after a confirmed success`);
      else {
        const panelText = panel.text();
        if (!panelText.includes(PANEL_TITLE)) fail('FORM-7', where, `[panel: ${c.name}] panel lacks its data-success-title: "${panelText}"`);
        if (!panelText.includes(SUCCESS_COPY)) fail('FORM-7', where, `[panel: ${c.name}] panel lacks the data-success copy: "${panelText}"`);
        if (panel.attrs.role !== 'status') fail('FORM-7', where, `[panel: ${c.name}] panel is not role="status", so assistive tech is not told`);
      }
      if (form.hidden !== true || form.getAttribute('hidden') === null) fail('FORM-7', where, `[panel: ${c.name}] the form was not hidden behind the thank-you panel`);
    } else {
      if (panel) fail('FORM-7', where, `[panel: ${c.name}] a thank-you panel appeared on a failure: "${panel.text()}"`);
      if (form.hidden) fail('FORM-7', where, `[panel: ${c.name}] the form was hidden on a failure`);
    }
  }
  pass(cases.length);
  notes.push(`FORM-7: thank-you panel checked through ${cases.length} stubbed responses`);
}

/**
 * FORM-8 - type="url" must not cost a submission.
 *
 * The deck-link and website fields are type="url" so the browser validates
 * them, but native validation runs BEFORE any submit event, so a founder who
 * types "acme.com" would have the whole form refused over a missing scheme -
 * on an optional field. The shared handler prefixes https:// for them. If that
 * ever stops working, type="url" quietly becomes a conversion tax, which is a
 * subtler version of the bug this file exists for.
 */
async function checkUrlNormalisation() {
  const where = rel(SHARED_HANDLER);
  const expectations = [
    { typed: 'acme.com', want: 'https://acme.com' },
    { typed: '  acme.com/deck  ', want: 'https://acme.com/deck' },
    { typed: 'https://acme.com', want: 'https://acme.com' },
    { typed: 'HTTP://acme.com', want: 'HTTP://acme.com' },
    { typed: 'mailto:a@b.com', want: 'mailto:a@b.com' },
    { typed: '', want: '' },
    { typed: 'not a url', want: 'not a url' }
  ];

  for (const trigger of ['blur', 'enter']) {
    for (const e of expectations) {
      const api = loadSharedHandler(() =>
        Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) })
      );
      if (!api) return;
      const form = makeFormStub('ok');
      api.wire(form);
      form.urlInput.value = e.typed;
      if (trigger === 'blur') form.urlInput.fire('blur');
      else form.urlInput.fire('keydown', { key: 'Enter' });
      if (form.urlInput.value !== e.want) {
        fail(
          'FORM-8',
          where,
          `[${trigger}] typed ${JSON.stringify(e.typed)} -> expected ` +
            `${JSON.stringify(e.want)}, got ${JSON.stringify(form.urlInput.value)}`
        );
      }
    }
  }

  pass(expectations.length * 2);
  notes.push(
    `FORM-8: url normalisation checked over ${expectations.length} inputs x 2 triggers`
  );
}

// ---------------------------------------------------------------------------
// FORM-10 - the register, and the wiring it claims.
// ---------------------------------------------------------------------------

async function checkFormsRegister() {
  const where = rel(FORMS_REGISTER);
  let leadGate = null;
  try {
    const imported = await import(pathToFileURL(LEAD_HANDLER).href);
    if (typeof imported.writesToSheet === 'function' && typeof imported.siteForHost === 'function') leadGate = imported;
    else fail('FORM-10', rel(LEAD_HANDLER), 'lead.js does not export siteForHost and writesToSheet, so which properties reach the sheet cannot be proven by execution.');
  } catch (err) {
    fail('FORM-10', rel(LEAD_HANDLER), `lead.js could not be imported to prove its sheet gate: ${err.message}`);
  }
  if (!fs.existsSync(FORMS_REGISTER)) {
    fail('FORM-10', where, 'shared/forms-register.json is missing. Every transmitting form must declare where its people go.');
    return;
  }

  let register;
  try {
    register = JSON.parse(fs.readFileSync(FORMS_REGISTER, 'utf8'));
  } catch (err) {
    fail('FORM-10', where, `forms register is not valid JSON: ${err.message}`);
    return;
  }

  const rows = Array.isArray(register.forms) ? register.forms : [];

  // HARD FAIL ON ZERO. A register that lists nothing would pass every other
  // assertion below by vacuous truth, which is exactly the "runs but inert"
  // defect this rule exists to make impossible.
  if (!rows.length) {
    fail('FORM-10', where, 'the forms register lists zero forms. A register with nothing in it proves nothing.');
    return;
  }
  pass();

  if (!observedForms.length) {
    fail('FORM-10', where, 'no transmitting form was found in sites/ or dist/. Either the sites lost their forms or the scan is broken; both are emergencies.');
    return;
  }
  pass();

  const local = rows.filter((row) => row.repo === 'join-west-peek-main');
  const registered = new Map(local.map((row) => [`${row.site}\u0000${row.form}`, row]));

  // (a) Every transmitting form in this repo is in the register.
  const seen = new Set();
  for (const observed of observedForms) {
    if (!observed.form) {
      fail(
        'FORM-10',
        observed.where,
        'transmitting form carries no hidden lead_type or lead_source field, so it cannot be ' +
          'identified in the register. Give it one - an unnameable form is an untrackable ' +
          'destination.'
      );
      continue;
    }
    const key = `${observed.site}\u0000${observed.form}`;
    seen.add(key);
    const row = registered.get(key);
    if (!row) {
      fail(
        'FORM-10',
        observed.where,
        `form "${observed.form}" on the ${observed.site} site is not in ${rel(FORMS_REGISTER)}. ` +
          'Every transmitting form declares its destination: "sheet" (the default) or an ' +
          'exception with a reason, a namer and a date.'
      );
      continue;
    }
    pass();

    // (b) A row that claims the sheet must actually post through lead.js, or through a named
    // handler that hands the person to Network OS (which writes the contacts tab itself).
    const door = NETWORK_OS_DOOR_FORMS[observed.form];
    if (row.destination === 'sheet' && door) {
      const handlerPath = path.join(root, door.handler);
      const handler = fs.existsSync(handlerPath) ? fs.readFileSync(handlerPath, 'utf8') : '';
      if (observed.action !== door.action || !handler.includes(door.call)) {
        fail(
          'FORM-10',
          observed.where,
          `form "${observed.form}" is registered as reaching the master network sheet through ${door.handler}, ` +
            `so its action must be ${door.action} and that file must call ${door.call}`
        );
        continue;
      }
      pass();
    } else if (row.destination === 'sheet') {
      if (observed.action !== '/api/lead') {
        fail(
          'FORM-10',
          observed.where,
          `form "${observed.form}" is registered as reaching the master network sheet, but its ` +
            `action is "${observed.action}" rather than /api/lead, which is the only handler ` +
            'wired to the intake door. The register would be describing something untrue.'
        );
      } else {
        pass();
      }
    }
  }

  // (c) Every registered local row corresponds to a form that exists.
  for (const row of local) {
    if (!seen.has(`${row.site}\u0000${row.form}`)) {
      fail(
        'FORM-10',
        where,
        `register lists "${row.form}" on the ${row.site} site, but no transmitting form with that ` +
          'lead_type/lead_source was found in sites/ or dist/. A register that names forms which ' +
          'no longer exist rots into fiction.'
      );
    } else {
      pass();
    }
  }

  // (d) Every non-sheet row carries a real reason, not a shrug.
  for (const row of rows) {
    if (row.destination === 'sheet' || row.destination === 'intake_queue') continue;
    if (!['excluded_not_ours', 'pending_decision', 'named_stop', 'own_store', 'no_form'].includes(row.destination)) {
      fail('FORM-10', where, `row "${row.repo}/${row.form}" has unknown destination "${row.destination}".`);
      continue;
    }
    if (!String(row.reason || '').trim()) {
      fail('FORM-10', where, `row "${row.repo}/${row.form}" is a ${row.destination} with no reason. An exception nobody justified is a gap nobody noticed.`);
      continue;
    }
    if (['excluded_not_ours', 'pending_decision', 'named_stop'].includes(row.destination) && (!String(row.named_by || '').trim() || !String(row.date || '').trim())) {
      fail(
        'FORM-10',
        where,
        `row "${row.repo}/${row.form}" is a ${row.destination} without named_by and date. The owner's rule is that ` +
          'an exception is recorded at the time of the ask, by a named person, on a date.'
      );
      continue;
    }

    // An `excluded_not_ours` row is SETTLED. It is marked so explicitly, so no
    // future sweep can read it as work left undone. The owner's rule: a form
    // belongs in the master network sheet only when the people filling it in
    // are West Peek's own contacts; a client-service property's submissions
    // belong to the client. That is a decision, not a gap.
    if (row.destination === 'excluded_not_ours' && row.settled !== true) {
      fail(
        'FORM-10',
        where,
        `row "${row.repo}/${row.form}" is excluded_not_ours but is not marked "settled": true. A ` +
          'principled exclusion must say so in the data, or the next sweep will read it as an ' +
          'unwired form and try to close it.'
      );
      continue;
    }
    pass();
  }

  // The register must carry the rule that decides scope, or the reasoning
  // leaves with whoever wrote the rows.
  if (!/client-service/i.test(String(register.scope_rule || ''))) {
    fail('FORM-10', where, 'the register has no scope_rule explaining WHEN a form belongs in the sheet. Without it, the next person has only a list of verdicts and no way to judge a new property.');
  } else {
    pass();
  }

  // (d2) THE GATE, EXECUTED, IN BOTH DIRECTIONS.
  //
  // Reading lead.js for a hostname list would prove only that the letters are
  // present. This imports the real decision and runs it against every row's
  // host: a row registered as reaching the sheet must be a host that writes,
  // and - the direction that actually protects client data - a row registered
  // as excluded must be a host that does NOT.
  if (leadGate) {
    for (const row of local) {
      if (!row.host) continue;
      const writes = leadGate.writesToSheet(row.host, row.form);
      // A Network OS door form reaches the sheet from Network OS; lead.js writing it too would be a second row.
      const shouldWrite = row.destination === 'sheet' && !NETWORK_OS_DOOR_FORMS[row.form];
      if (writes !== shouldWrite) {
        fail(
          'FORM-10',
          where,
          shouldWrite
            ? `"${row.form}" is registered as reaching the master network sheet, but lead.js does not ` +
              `write for host ${row.host}. The register would be promising something the code refuses.`
            : `"${row.form}" on ${row.host} is registered as ${row.destination}, but lead.js WOULD write ` +
              'it to the sheet. These are a client-service property\'s people; sending them to West ' +
              "Peek's network sheet is the exact harm this category exists to prevent."
        );
      } else {
        pass();
      }
      if (leadGate.siteForHost(row.host) !== row.site) {
        fail('FORM-10', where, `register row "${row.form}" says site "${row.site}" but lead.js resolves host ${row.host} to "${leadGate.siteForHost(row.host)}".`);
      } else {
        pass();
      }
    }

    // Each site's real *.pages.dev preview host resolves to its site, so a
    // preview submission proves the same path production takes. The community
    // project is named join-west-peek-main but serves from
    // west-peek-community.pages.dev - a preview POST on 28 Sep 2026 answered
    // sheet:"not_applicable" because only the project name was listed.
    for (const [previewHost, expectSite] of [
      ['work-x.west-peek-community.pages.dev', 'community'],
      ['work-x.west-peek-ventures.pages.dev', 'ventures'],
      ['work-x.west-peek-productions.pages.dev', 'productions'],
    ]) {
      if (leadGate.siteForHost(previewHost) !== expectSite) {
        fail('FORM-10', rel(LEAD_HANDLER), `preview host ${previewHost} resolves to "${leadGate.siteForHost(previewHost)}", expected "${expectSite}" - a preview would not prove the production path.`);
      } else {
        pass();
      }
    }

    // An unrecognised host must never write. Fail closed.
    if (leadGate.writesToSheet('some-host-nobody-registered.example')) {
      fail('FORM-10', rel(LEAD_HANDLER), 'an unrecognised host writes to the sheet. The default must be no write: wrongly storing a client is worse than a missing row a log will show.');
    } else {
      pass();
    }

    // Each sheet property's real pages.dev alias resolves to that property. The Pages
    // project for the community site is named join-west-peek-main but serves at
    // west-peek-community.pages.dev; lead.js once listed the project name as a host, a
    // host that does not exist, so a person submitting through the real alias skipped the
    // sheet. The alias is what Cloudflare reports under "Project Domains".
    const PAGES_DEV_ALIAS = { community: 'west-peek-community.pages.dev', ventures: 'west-peek-ventures.pages.dev' };
    for (const [site, alias] of Object.entries(PAGES_DEV_ALIAS)) {
      const resolved = leadGate.siteForHost(alias);
      if (resolved !== site || !leadGate.writesToSheet(alias)) {
        fail('FORM-10', rel(LEAD_HANDLER), `${alias} is the live pages.dev alias for "${site}" but lead.js resolves it to "${resolved}"${leadGate.writesToSheet(alias) ? '' : ' and does not write it to the sheet'}. A dead host name in the list means real submissions through the alias skip the sheet.`);
      } else {
        pass();
      }
    }
  }

  // (e) THE WIRING, not the prose. lead.js must genuinely reach the door.
  if (!fs.existsSync(LEAD_HANDLER)) {
    fail('FORM-10', rel(LEAD_HANDLER), 'lead handler is missing; the sheet default cannot be wired.');
    return;
  }
  const handler = fs.readFileSync(LEAD_HANDLER, 'utf8');
  const wiring = [
    [new RegExp(`env\\.${INTAKE_URL_VAR}`), `lead.js never reads env.${INTAKE_URL_VAR}, so it cannot know where the intake door is.`],
    [new RegExp(`env\\.${INTAKE_SECRET_VAR}`), `lead.js never reads env.${INTAKE_SECRET_VAR}, so the door would refuse every call.`],
    [/x-wp-network-os-intake-secret/i, 'lead.js does not send the shared secret header the door requires.'],
    [/submission_id/, 'lead.js sends no submission_id, so a retry could write the person twice.'],
    [/fetch\s*\(/, 'lead.js makes no fetch call at all.']
  ];
  for (const [pattern, message] of wiring) {
    if (!pattern.test(handler)) fail('FORM-10', rel(LEAD_HANDLER), message);
    else pass();
  }

  // The sheet result has to be legible to a test and to a human reading logs.
  if (!/sheet/.test(handler)) {
    fail('FORM-10', rel(LEAD_HANDLER), 'lead.js reports no `sheet` outcome. A sheet write that fails silently is the bug this whole change exists to prevent.');
  } else {
    pass();
  }

  const sheetRows = rows.filter((row) => row.destination === 'sheet').length;
  const excluded = rows.filter((row) => row.destination === 'excluded_not_ours').length;
  const pending = rows.filter((row) => row.destination === 'pending_decision').length;
  const namedStops = rows.filter((row) => row.destination === 'named_stop').length;
  notes.push(
    `FORM-10: ${rows.length} register row(s) - ${sheetRows} to the sheet, ${excluded} settled exclusion(s), ` +
      `${pending} pending decision(s), ${namedStops} named stop(s); ${observedForms.length} ` +
      'transmitting form occurrence(s) in sites//dist/'
  );
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// FORM-13 - every site form asks for a Turnstile token (Scooter, 8 Oct 2026, ventures; all three
// sites from 23 Nov 2026, jwp-lead-lock). Without data-bot-check="turnstile" forms.js never renders
// the widget, so every submission from that form would land on the capped unchecked lane, without
// its attachment. What the SERVER does with a token is executed in scripts/test_lead_delivery.mjs.
// ---------------------------------------------------------------------------

function checkBotCheck() {
  for (const site of ['community', 'ventures', 'productions']) {
    const dir = path.join(root, 'sites', site);
    let forms = 0;
    for (const file of htmlFiles(dir)) {
      const html = fs.readFileSync(file, 'utf8');
      for (const m of html.matchAll(/<form\b[^>]*data-westpeek-form[^>]*>/gi)) {
        forms += 1;
        if (/data-bot-check="turnstile"/.test(m[0])) pass();
        else fail('FORM-13', rel(file), 'a site form lacks data-bot-check="turnstile", so it would never send a Turnstile token.');
      }
    }
    if (forms === 0) fail('FORM-13', rel(dir), `no ${site} form with data-westpeek-form was found; the bot-check scan proves nothing.`);
  }
}

// ---------------------------------------------------------------------------
// Forms made in Network OS (Scooter, 28 Nov 2026) have no file in sites/: functions/f/[slug].js draws
// each one at request time into the built sites/community/form-page.html. So the validator draws
// them the same way - the preview sample and a fixture with every question type, through the REAL
// renderer and shell - and runs every per-form rule (FORM-1..13, FORM-10's register) on the result.
// A renderer that dropped the bot check, the honeypot, the OS-inbox fallback or forms.js fails here.
// ---------------------------------------------------------------------------
async function checkDrawnForms(hp) {
  const shellPath = path.join(root, 'dist', 'community', 'form-page.html');
  if (!fs.existsSync(shellPath)) {
    fail('FORM-10', rel(shellPath), 'the built form page shell is missing; run the build first. Forms made in Network OS could not be checked.');
    return;
  }
  const lib = await import(pathToFileURL(path.join(root, 'functions', '_lib', 'site-forms.mjs')).href);
  const every = lib.normalizeForm({
    slug: 'validator-every-type', status: 'open', kind: 'standard', updated_at: '2026-11-28T00:00:00Z', title: 'Every question type',
    questions: lib.QUESTION_TYPES.map((type, i) => ({ id: `q${i}`, type, label: `Question ${i}`, required: i % 2 === 0, options: ['One', 'Two'] }))
  }).form;
  const shell = fs.readFileSync(shellPath, 'utf8');
  let drawn = 0;
  for (const [form, opts] of [[every, {}], [lib.sampleForm(), { sample: true }]]) {
    const html = lib.fillPage(shell, { title: form.title, body: lib.renderForm(form, opts) });
    const file = path.join(root, 'sites', 'community', 'f', `${form.slug}.drawn.html`);
    if (!html) { fail('FORM-10', rel(shellPath), 'the form page shell has no FORM:title / FORM:body markers, so no form made in Network OS can be drawn.'); return; }
    let anyShared = false;
    for (const m of html.matchAll(/<form\b[\s\S]*?<\/form>/gi)) {
      drawn += 1;
      const r = checkForm(file, html, m[0], m.index, hp);
      if (!r.optedOut && r.sharedHandler) anyShared = true;
      if (/data-bot-check="turnstile"/.test(m[0])) pass();
      else fail('FORM-13', rel(file), 'a form drawn from Network OS lacks data-bot-check="turnstile".');
    }
    checkInlineScripts(file, html, true);
    checkSharedHandlerLoaded(file, html, anyShared);
  }
  if (drawn !== 2) fail('FORM-10', 'functions/_lib/site-forms.mjs', `expected 2 drawn forms (every type, sample), drew ${drawn}; the drawn-form check proves nothing.`);
  else notes.push(`drew ${drawn} form(s) made in Network OS through functions/_lib/site-forms.mjs into the built shell`);
}

async function main() {
  const hp = honeypotNames();
  notes.push(`honeypot names read from ${rel(LEAD_HANDLER)}: ${hp.join(', ') || '(none)'}`);

  let fileCount = 0;
  let formCount = 0;

  for (const dir of SCAN_ROOTS) {
    const abs = path.join(root, dir);
    if (!fs.existsSync(abs)) {
      notes.push(`${dir}/ not present, skipped`);
      continue;
    }
    for (const file of htmlFiles(abs)) {
      const html = fs.readFileSync(file, 'utf8');
      fileCount += 1;
      let anyTransmitting = false;
      let anyShared = false;
      for (const m of html.matchAll(/<form\b[\s\S]*?<\/form>/gi)) {
        formCount += 1;
        const r = checkForm(file, html, m[0], m.index, hp);
        if (!r.optedOut) anyTransmitting = true;
        if (!r.optedOut && r.sharedHandler) anyShared = true;
      }
      checkInlineScripts(file, html, anyTransmitting);
      checkSharedHandlerLoaded(file, html, anyShared);
    }
  }

  notes.push(`scanned ${formCount} form(s) across ${fileCount} HTML file(s) in ${SCAN_ROOTS.join('/, ')}/`);
  await checkDrawnForms(hp);

  await checkSharedHandlerBehaviour();
  await checkUrlNormalisation();
  await checkFormsRegister();
  checkBotCheck();
  await checkBotCheckClient();
  await checkSlowAndOffline();
  await checkDeckFile();

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ok: failures.length === 0, failures, notes, checks_passed: passes }, null, 2));
  } else {
    for (const n of notes) console.log(`  ${n}`);
    if (failures.length) {
      console.error(`\nFORM VALIDATION FAILED - ${failures.length} problem(s):\n`);
      for (const f of failures) console.error(`  [${f.rule}] ${f.where}\n      ${f.message}\n`);
    } else {
      console.log(`\nForm validation PASS - ${passes} checks passed. Every form transmits, ` +
        'every field is named, no success message can appear without a confirmed ' +
        'server response.');
    }
  }

  process.exit(failures.length ? 1 : 0);
}

main().catch((err) => {
  console.error('validate_forms crashed:', err);
  process.exit(1);
});
