/**
 * The one submit handler for every West Peek form.
 *
 * The rule this file exists to enforce: a visitor is told their submission was
 * received ONLY when the server said so. Not when the request was dispatched,
 * not when the button was clicked, not when a timer expired. The homepage of
 * westpeek.ventures used to turn its button green on click with no network
 * call anywhere on the page, so every founder who applied was thanked and
 * dropped; the guard below is the fix for that class of bug, and
 * scripts/validate_forms.mjs drives this file against a stubbed fetch to prove
 * the guard still holds.
 *
 * Success requires BOTH:
 *   - an HTTP-ok response, AND
 *   - a JSON body whose `ok` is exactly true.
 * /api/lead answers {"ok":true} on delivery and a non-2xx JSON error otherwise,
 * so the second half is belt-and-braces against a future handler that returns
 * 200 with an error body. Anything else - a 503 because Resend is not
 * configured, a 502 because delivery failed, a network error, unparseable JSON
 * - shows the visitor a real failure and an address they can email instead.
 *
 * Opt in with `data-westpeek-form` on the <form>. Optional attributes:
 *   action              POST target (default /api/lead)
 *   data-success        success copy (default below)
 *   data-fallback-email address shown on failure (default below)
 *   data-success-panel  present: on success, replace the form with a visible
 *                       thank-you panel instead of a one-line status. Empty or
 *                       "true" replaces the <form> itself; a selector replaces
 *                       that container (e.g. the whole multi-step wizard).
 *   data-success-title  the panel's heading (default "Thank you")
 *   data-bot-check      "turnstile": ask GET /api/lead for the public site key
 *                       and, when there is one, render an interaction-only
 *                       Cloudflare Turnstile widget whose token rides in the
 *                       form's FormData. No key, nothing loads.
 *   data-success-link / data-success-link-label
 *                       an optional button under the panel copy
 */
(function () {
  'use strict';

  var DEFAULT_ACTION = '/api/lead';
  var DEFAULT_SUCCESS = 'Received. We’ll reply soon.';
  // Ventures forms override this with data-fallback-email="info@westpeek.ventures"
  // (Scooter, 22 Sep 2026: no personal address as the public backup line), and
  // community forms with data-fallback-email="os@joinwestpeek.com" (the West
  // Peek OS inbox, 28 Sep 2026 - scripts/validate_community_site.mjs pins it).
  // The default is the firm inbox too (Scooter, 18 Nov 2026: no personal address public).
  var DEFAULT_FALLBACK_EMAIL = 'info@westpeek.ventures';

  function status(form) {
    return form.querySelector('[data-form-status]');
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  /** A form with a file box is long: its line can be off a phone's screen when it changes. */
  function show(form, el) {
    if (form.querySelector('input[type="file"]') && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }

  function setPending(form, text) {
    var el = status(form);
    if (!el) return;
    clear(el);
    el.setAttribute('data-state', 'pending');
    el.appendChild(document.createTextNode(text));
  }

  /**
   * The server delivered the message but not the file (it could not confirm a person sent it, so
   * it never opened the upload). Say so, and give the address to send the deck to.
   */
  function mailLink(form) {
    var address = form.getAttribute('data-fallback-email') || DEFAULT_FALLBACK_EMAIL;
    var link = document.createElement('a');
    link.setAttribute('href', 'mailto:' + address);
    link.appendChild(document.createTextNode(address));
    return link;
  }

  function deckNote(form, tagName) {
    var note = document.createElement(tagName);
    note.setAttribute('data-deck-note', '');
    note.appendChild(document.createTextNode(' Your deck did not come through with it, so please email it to '));
    note.appendChild(mailLink(form));
    note.appendChild(document.createTextNode('.'));
    return note;
  }

  function setSuccess(form, deckMissing) {
    var el = status(form);
    if (!el) return;
    clear(el);
    el.setAttribute('data-state', 'ok');
    el.appendChild(
      document.createTextNode(form.getAttribute('data-success') || DEFAULT_SUCCESS)
    );
    if (deckMissing) el.appendChild(deckNote(form, 'span'));
    showSuccessPanel(form, deckMissing);
    show(form, el);
  }

  /**
   * The Update on joinwestpeek.com answered a submission with one small grey
   * line under the Submit button (28 Sep 2026). A form that took three minutes
   * to fill in deserves a panel the visitor cannot miss: the form (or the
   * whole wizard around it) goes away and a heading, the success copy and an
   * optional button take its place. Only runs when the server confirmed the
   * submission - this is called from setSuccess and nowhere else - and only
   * for forms that opt in with data-success-panel. DOM nodes, never innerHTML.
   */
  function showSuccessPanel(form, deckMissing) {
    var target = form.getAttribute('data-success-panel');
    if (target === null) return;
    var container = form;
    if (target && target !== 'true' && typeof document.querySelector === 'function') {
      container = document.querySelector(target) || form;
    }
    var parent = container.parentNode;
    if (!parent || typeof parent.insertBefore !== 'function') return;

    var panel = document.createElement('div');
    panel.className = 'wp-form-thanks';
    panel.setAttribute('role', 'status');
    panel.setAttribute('aria-live', 'polite');
    panel.setAttribute('tabindex', '-1');
    var tag = document.createElement('p');
    tag.className = 'wp-form-thanks__tag';
    tag.appendChild(document.createTextNode('Received'));
    var heading = document.createElement('h2');
    heading.appendChild(document.createTextNode(form.getAttribute('data-success-title') || 'Thank you'));
    var copy = document.createElement('p');
    copy.appendChild(document.createTextNode(form.getAttribute('data-success') || DEFAULT_SUCCESS));
    panel.appendChild(tag);
    panel.appendChild(heading);
    panel.appendChild(copy);
    if (deckMissing) panel.appendChild(deckNote(form, 'p'));
    var href = form.getAttribute('data-success-link');
    if (href) {
      var link = document.createElement('a');
      link.className = 'wpc-btn';
      link.setAttribute('href', href);
      link.appendChild(document.createTextNode(form.getAttribute('data-success-link-label') || 'Back to West Peek'));
      panel.appendChild(link);
    }
    parent.insertBefore(panel, container);
    container.hidden = true;
    container.setAttribute('hidden', '');
    if (typeof panel.focus === 'function') panel.focus();
  }

  /**
   * Tells the page a submission was CONFIRMED, for the GA4 form events in
   * wp-analytics.js (17 Nov 2026). Called only from the success guard below.
   * The signal carries the form's lead_type and nothing else - never a field
   * value - and a failure never sends it.
   */
  function announceSuccess(form, body) {
    try {
      if (typeof document === 'undefined' || typeof document.dispatchEvent !== 'function') return;
      if (typeof CustomEvent !== 'function') return;
      var input = form.querySelector('input[name="lead_type"], input[name="lead_source"]');
      var detail = { lead_type: input ? String(input.value || '') : '' };
      // Which form on the page it was, and the server's reference for what it saved, when it gave one.
      if (form.id) detail.form_id = String(form.id);
      if (body && typeof body.ref === 'string') detail.ref = body.ref;
      if (body && typeof body.wall_status === 'string') detail.wall_status = body.wall_status;
      document.dispatchEvent(new CustomEvent('westpeek:form-success', { detail: detail }));
    } catch (e) { /* analytics must never break a confirmed submission */ }
  }

  /**
   * A failure has to be legible and actionable, so it names a real address and
   * makes it clickable. Built from DOM nodes rather than innerHTML so nothing
   * on the page can inject markup through the status line.
   */
  /** Tells a page that a send failed and why, for one that has its own button to give back. */
  function announceError(form, code) {
    try {
      if (typeof document === 'undefined' || typeof document.dispatchEvent !== 'function') return;
      if (typeof CustomEvent !== 'function') return;
      var input = form.querySelector('input[name="lead_type"], input[name="lead_source"]');
      document.dispatchEvent(new CustomEvent('westpeek:form-error', { detail: { lead_type: input ? String(input.value || '') : '', code: String(code || '') } }));
    } catch (e) { /* the status line has already said it */ }
  }

  /** Something for the person to fix before anything is sent: no "please try again", no address. */
  function say(form, words) {
    var el = status(form);
    if (!el) return;
    clear(el);
    el.setAttribute('data-state', words ? 'error' : '');
    el.appendChild(document.createTextNode(words));
    if (words) show(form, el);
  }

  /** The human check gave no token, so the PDF would be dropped: nothing goes until they press again. */
  function sayNoCheck(form) {
    var el = status(form);
    if (!el) return;
    say(form, 'Nothing was sent yet: our human check did not finish, so we cannot take your PDF. Press the button again. If the check still does not finish, your answers go without the PDF and you can email it to ');
    el.appendChild(mailLink(form));
    el.appendChild(document.createTextNode('.'));
    show(form, el);
  }

  function setError(form, lead, code) {
    var el = status(form);
    if (!el) return;
    var address = form.getAttribute('data-fallback-email') || DEFAULT_FALLBACK_EMAIL;
    clear(el);
    el.setAttribute('data-state', 'error');
    // A form that names its own failure line says that and nothing else: no cause, no address.
    var only = form.getAttribute('data-failure');
    if (only) {
      el.appendChild(document.createTextNode(only));
      announceError(form, code);
      return;
    }
    el.appendChild(
      document.createTextNode(lead + ' Please try again — if you’re still having trouble, email ')
    );
    var link = document.createElement('a');
    link.setAttribute('href', 'mailto:' + address);
    link.appendChild(document.createTextNode(address));
    el.appendChild(link);
    el.appendChild(document.createTextNode(' and we will pick it up from there.'));
    announceError(form, code);
    show(form, el);
  }

  /**
   * `type="url"` gives us real validation on the deck-link and website fields,
   * but on its own it refuses "acme.com" and blocks the entire submit over a
   * missing scheme - on fields that are optional. That would trade real deal
   * flow for a prefix, which is the wrong side of the low-friction constraint.
   *
   * So we put the scheme on for them, before the browser gets to judge: on
   * blur, and on Enter, because native constraint validation runs before any
   * submit event and a founder who types the domain and hits Enter never
   * reaches our handler at all.
   */
  function normalizeUrlField(input) {
    var value = String(input.value || '').trim();
    if (!value) return;
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return; // already has a scheme
    if (value.indexOf('.') === -1) return; // not domain-shaped; leave it alone
    input.value = 'https://' + value.replace(/^\/+/, '');
  }

  function wireUrlFields(form) {
    var inputs = form.querySelectorAll('input[type="url"]');
    for (var i = 0; i < inputs.length; i += 1) {
      (function (input) {
        input.addEventListener('blur', function () {
          normalizeUrlField(input);
        });
        input.addEventListener('keydown', function (event) {
          if (event.key === 'Enter') normalizeUrlField(input);
        });
      })(inputs[i]);
    }
  }

  var TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  var turnstileLoad = null;

  function loadTurnstile() {
    if (turnstileLoad) return turnstileLoad;
    turnstileLoad = new Promise(function (resolve, reject) {
      if (typeof document === 'undefined' || !document.createElement) return reject(new Error('no document'));
      var tag = document.createElement('script');
      tag.src = TURNSTILE_SRC;
      tag.async = true;
      tag.onload = function () { resolve(globalThis.turnstile); };
      tag.onerror = function () { turnstileLoad = null; reject(new Error('turnstile failed to load')); };
      document.head.appendChild(tag);
    });
    return turnstileLoad;
  }

  /**
   * Returns state that holds the widget once it is up; stays empty when there is no key.
   * The widget is rendered with execution 'execute': it mints a token only when the form is
   * submitted (tokenFor below), not on every page view. A token minted on load is never checked
   * by anyone who does not submit, which Cloudflare reports as "siteverify isn't being called"
   * (23 Nov 2026: 784 tokens solved in a week against 4 verified), and it can expire before a
   * long form is sent.
   */
  /**
   * The bot check asked the person to tick its box (Cloudflare shows it only when it cannot tell on
   * its own). The form says so instead of "Sending…"; the box sits just below. Unticked, the form
   * still sends after CHALLENGE_WAIT_MS, on the capped unchecked lane (her 15 Nov 2026 ruling).
   */
  var CHALLENGE_TEXT = 'One more step: tick “Verify you are human” below and it sends.';
  function challengeOver(form) {
    if (form.getAttribute('data-bot-check-state') !== 'interactive') return;
    form.setAttribute('data-bot-check-state', 'answered');
    var el = status(form);
    if (el && el.getAttribute('data-state') === 'pending') setPending(form, 'Sending…');
  }

  function wireBotCheck(form) {
    // checks: this form runs a check, until the server says it has no key for one.
    var state = { widget: null, api: null, waiting: null, interactive: null, ready: null, load: null, failed: false, asked: false, checks: false };
    if (form.getAttribute('data-bot-check') !== 'turnstile' || typeof fetch !== 'function') return state;
    var action = form.getAttribute('action') || DEFAULT_ACTION;
    // Settles (never rejects) once the widget is drawn or known to be absent; a submit pressed
    // before then waits on it instead of sending with no check.
    state.checks = true;
    state.load = function () {
      return fetch(action, { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (body) {
        if (!body || !body.turnstile_site_key) { state.checks = false; return null; }
        state.asked = true;
        return loadTurnstile().then(function (api) {
          var holder = document.createElement('div');
          holder.setAttribute('data-turnstile-holder', '');
          form.appendChild(holder);
          state.api = api;
          state.widget = api.render(holder, {
            sitekey: body.turnstile_site_key,
            appearance: 'interaction-only',
            execution: 'execute',
            callback: function (token) { challengeOver(form); if (state.waiting) state.waiting(token || ''); },
            'error-callback': function () { challengeOver(form); if (state.waiting) state.waiting(''); },
            'timeout-callback': function () { challengeOver(form); if (state.waiting) state.waiting(''); },
            // A person is being shown the checkbox: say so (not "Sending…"), bring it into view and
            // give them time to answer it.
            'before-interactive-callback': function () {
              form.setAttribute('data-bot-check-state', 'interactive');
              var el = status(form);
              if (el && el.getAttribute('data-state') === 'pending') setPending(form, CHALLENGE_TEXT);
              if (typeof holder.scrollIntoView === 'function') holder.scrollIntoView({ block: 'nearest' });
              if (state.interactive) state.interactive();
            }
          });
        });
      })
      // No widget: the server decides, the form shows its email fallback.
      .catch(function () { state.failed = true; });
    };
    state.ready = state.load();
    return state;
  }

  /**
   * Resolves with a fresh token, or '' when there is no widget or it gives none in time (blocked,
   * erroring, or a challenge left unanswered). '' still sends: the server delivers it on its capped
   * unchecked lane, without the attachment.
   */
  var TOKEN_WAIT_MS = 15000;
  var SEND_WAIT_MS = 45000;
  // A 10 MB deck on a slow phone takes minutes to upload, and giving up at 45 seconds told founders
  // we could not confirm a deck that was still on its way.
  var SEND_WAIT_WITH_FILE_MS = 240000;
  // The server's own limit (functions/api/lead.js MAX_FILE_BYTES), said before the upload, not after it.
  var MAX_FILE_BYTES = 10 * 1024 * 1024;
  // Ends mid-sentence: takeOff() writes the address after it, for a founder who has only the PDF.
  var TOO_LARGE = 'That file is over 10 MB, so we took it off and nothing was sent. Paste a link to your deck instead, or email the PDF to ';
  var EMPTY_FILE = 'That file is empty, so we took it off and nothing was sent. Save your deck again and attach the new copy.';
  var NOT_PDF = 'That file is not a PDF, so we took it off and nothing was sent. Save your deck as a PDF and attach that.';
  var UNREADABLE = 'We could not open that file, so we took it off and nothing was sent. Save it to this device, then attach it.';

  /**
   * What is wrong with a picked file, by the server's own rules (a PDF by its first bytes, not empty,
   * up to 10 MB), or ''. The type the phone reports is not read: Android often leaves it blank.
   */
  function fileFault(file) {
    if (file.size > MAX_FILE_BYTES) return Promise.resolve(TOO_LARGE);
    if (!file.size) return Promise.resolve(EMPTY_FILE);
    var head = typeof file.slice === 'function' ? file.slice(0, 5) : null;
    // A browser that cannot read it here leaves the answer to the server.
    if (!head || typeof head.text !== 'function') return Promise.resolve('');
    return head.text().then(function (text) { return text === '%PDF-' ? '' : NOT_PDF; }, function () { return UNREADABLE; });
  }

  /**
   * A send with a deck: fetch cannot report upload progress, XMLHttpRequest can. Resolves like fetch.
   * Rejects 'cut off' when the upload never finished (the server has no message), 'timeout' when all
   * of it went and no answer came.
   */
  function sendDeck(url, data, progress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var partly = false;
      var whole = false;
      var gaveUp = false;
      var timer = setTimeout(function () { gaveUp = true; xhr.abort(); }, SEND_WAIT_WITH_FILE_MS);
      function failed() {
        clearTimeout(timer);
        reject(new Error(partly && !whole ? 'cut off' : (whole || gaveUp ? 'timeout' : 'network')));
      }
      // Listeners on xhr.upload go on before send() (MDN, XMLHttpRequest.upload).
      xhr.upload.addEventListener('progress', function (e) {
        if (!e.lengthComputable || e.loaded >= e.total) return;
        partly = true;
        progress(Math.floor((e.loaded / e.total) * 10) * 10);
      });
      xhr.upload.addEventListener('load', function () { whole = true; progress(100); });
      xhr.addEventListener('load', function () {
        clearTimeout(timer);
        resolve({
          ok: xhr.status >= 200 && xhr.status < 300,
          json: function () { return new Promise(function (done) { done(JSON.parse(xhr.responseText)); }); }
        });
      });
      xhr.addEventListener('error', failed);
      xhr.addEventListener('abort', failed);
      xhr.open('POST', url);
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.send(data);
    });
  }
  var CHALLENGE_WAIT_MS = 120000;
  function tokenFor(botCheck) {
    if (botCheck.api && botCheck.widget !== null) return askWidget(botCheck);
    if (!botCheck.ready) return Promise.resolve('');
    // Pressed before the widget finished loading (a fast or autofilled form, a slow phone): wait for
    // it within the same budget, so the visitor is checked and a deck is attached, rather than
    // posting with no token to the capped unchecked lane that drops the deck.
    return new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        resolve('');
      }, TOKEN_WAIT_MS);
      botCheck.ready.then(function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(botCheck.api && botCheck.widget !== null ? askWidget(botCheck) : '');
      });
    });
  }

  function askWidget(botCheck) {
    return new Promise(function (resolve) {
      var done = false;
      function finish(token) {
        if (done) return;
        done = true;
        botCheck.waiting = null;
        botCheck.interactive = null;
        clearTimeout(timer);
        resolve(token || '');
      }
      botCheck.waiting = finish;
      var timer = setTimeout(function () { finish(''); }, TOKEN_WAIT_MS);
      botCheck.interactive = function () {
        clearTimeout(timer);
        timer = setTimeout(function () { finish(''); }, CHALLENGE_WAIT_MS);
      };
      try {
        botCheck.api.reset(botCheck.widget);
        botCheck.api.execute(botCheck.widget);
      } catch (e) { finish(''); }
    });
  }

  /** The visitor's next step for each refusal the server can give. */
  function errorLead(body) {
    var code = body && body.error;
    if (code === 'deck_file_invalid') return 'That file is not a PDF, so nothing was sent. Attach the deck as a PDF, or leave it off.';
    if (code === 'deck_file_too_large') return 'That file is over 10 MB, so nothing was sent. Attach a smaller PDF, or leave it off.';
    if (code === 'invalid_email') return 'That email address does not look right, so nothing was sent.';
    // The 2027 goal wall (joinwestpeek.com/nye): the wall shows goal and city, so neither takes contact details.
    if (code === 'invalid_city') return 'Nothing was sent yet. Enter just your city name, with no web address or contact details. If it has a period in it, add a space after the period, like St. Cloud.';
    if (code === 'contact_in_goal') {
      var rule = ' without a web address, email or phone number. If that was two sentences, add a space after the period.';
      return 'Nothing was sent yet. ' + (body.field === 'need' ? 'Say what you need' : 'Write your goal') + rule;
    }
    // One answer for both daily caps (one connection's, and the sites' shared total), so it blames neither.
    if (code === 'rate_limited') return 'We have reached today’s limit for messages, so nothing was sent.';
    if (code === 'helper_not_found') return 'We could not find your goal from this device, so nothing was sent.';
    if (code === 'goal_not_open') return 'That goal is not taking offers any more, so nothing was sent.';
    // Give and Take (joinwestpeek.com, 27 Nov 2026).
    if (code === 'missing_name') return 'Add your name, so nothing was sent yet.';
    if (code === 'missing_ask') return 'Write the one thing you need help with, so nothing was sent yet.';
    if (code === 'missing_offer') return 'Say how you can help, so nothing was sent yet.';
    if (code === 'missing_consent') return 'Tick the box to agree your name and email can be shared if the person accepts, so nothing was sent yet.';
    if (code === 'invalid_help_kind') return 'Pick a kind of help from the list, or leave it blank, so nothing was sent yet.';
    if (code === 'own_ask') return 'That is your own ask, so nothing was sent.';
    if (code === 'already_offered') return 'You have already offered to help with this ask, so nothing new was sent. We have your first offer.';
    if (code === 'ask_not_found') return 'That ask is no longer on the board, so nothing was sent. Reload the page to see the asks that are.';
    // The 6-digit email code (28 Nov 2026).
    if (code === 'code_missing') return 'Type the 6-digit code we emailed you, so nothing was sent yet. Press "Email me a code" if you have not had one.';
    if (code === 'code_wrong') return 'That code does not match the one we emailed, so nothing was sent yet. Check the newest email and try again.';
    if (code === 'code_expired' || code === 'code_not_sent') return 'That code has expired or was already used, so nothing was sent yet. Press "Email me a new code".';
    if (code === 'code_locked') return 'Too many wrong tries for that code, so nothing was sent. Press "Email me a new code".';
    if (code === 'give_take_closed') return 'Give and Take is opening soon, so nothing was sent or kept.';
    // Forms made in Network OS (28 Nov 2026).
    if (code === 'missing_answer') return 'Answer every question not marked optional, so nothing was sent yet.';
    if (code === 'invalid_answer') return 'One answer does not fit its question (pick from the list given), so nothing was sent yet.';
    if (code === 'answer_too_long') return 'One answer is too long, so nothing was sent yet. Shorten it and send again.';
    if (code === 'form_closed') return 'This form has closed, so nothing was sent.';
    if (code === 'form_not_found') return 'This form is no longer published, so nothing was sent.';
    if (code === 'code_unavailable') return 'We could not confirm your email just now, so nothing was sent. Untick the news box to send without it, or try again in a few minutes.';
    return 'We could not send that just now.';
  }

  function wire(form) {
    if (form.getAttribute('data-westpeek-wired') === 'true') return;
    form.setAttribute('data-westpeek-wired', 'true');
    if (typeof form.querySelectorAll === 'function') wireUrlFields(form);

    var botCheck = wireBotCheck(form);
    // The "Email me a code" button (sites/community/assets/community.js) needs its own token from
    // this form's widget: /api/email-code sends a code only on a Turnstile pass. A token works once,
    // so the submit below mints a fresh one.
    form.westpeekBotToken = function () { return tokenFor(botCheck); };
    var button = form.querySelector('button[type="submit"], input[type="submit"]');
    var busy = false;
    var fileInput = form.querySelector('input[type="file"]');
    var told = false; // told once that the PDF cannot go without the check
    var tookOff = false; // a picked file was refused and removed, and none has replaced it
    function attached() {
      return (fileInput && fileInput.files && fileInput.files[0]) || null;
    }
    /** Said when a file is picked, and again at the press. The bad file comes off, so it is never uploaded. */
    function takeOff(words) {
      fileInput.value = '';
      tookOff = true;
      say(form, words);
      var el = status(form);
      if (words !== TOO_LARGE || !el) return;
      el.appendChild(mailLink(form));
      el.appendChild(document.createTextNode('.'));
      show(form, el);
    }
    if (fileInput && typeof fileInput.addEventListener === 'function') {
      fileInput.addEventListener('change', function () {
        var file = attached();
        var el = status(form);
        if (busy || !file) return;
        tookOff = false;
        if (el && el.getAttribute('data-state') === 'error') say(form, '');
        fileFault(file).then(function (fault) {
          if (fault && !busy && attached() === file) takeOff(fault);
        });
      });
    }

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (busy) return;
      busy = true;
      var picked = attached();
      var step = -1;

      var restore = button ? button.textContent : '';
      if (button) {
        button.disabled = true;
        button.textContent = 'Sending…';
      }
      setPending(form, picked ? 'Sending… keep this page open.' : 'Sending…');
      if (picked) {
        // Locked while it goes, so what is on screen is what is being sent.
        fileInput.disabled = true;
        show(form, status(form));
      }

      function release() {
        busy = false;
        if (picked) fileInput.disabled = false;
        if (button) {
          button.disabled = false;
          button.textContent = restore;
        }
      }

      function progress(percent) {
        if (percent === step) return;
        step = percent;
        setPending(form, percent === 100
          ? 'Upload done. Waiting for confirmation, so keep this page open.'
          : 'Sending your deck: ' + percent + '% uploaded. Keep this page open.');
      }

      // A phone on a weak signal can hang a request for minutes. After SEND_WAIT_MS the visitor is
      // told plainly that we cannot confirm it arrived, and given the address, instead of "Sending…"
      // forever.
      function send(token) {
        var data = new FormData(form);
        var file = picked;
        if (file && !token && botCheck.checks) {
          // Said before it goes: unchecked, the server would take the words and drop the deck.
          if (!told) {
            told = true;
            throw new Error('no check');
          }
          file = null;
          data.delete(fileInput.name);
          data.set('deck_file_left_out', 'A PDF was picked but the human check did not finish, so it was not uploaded. The sender was asked to email it.');
          setPending(form, 'Sending without your PDF…');
        } else if (file) {
          data.set(fileInput.name, file); // a locked input is left out of FormData
          setPending(form, 'Sending your deck. On a slow connection this can take a few minutes, so keep this page open.');
          show(form, status(form)); // it runs to more lines than the one just scrolled to
        }
        if (token) data.set('cf-turnstile-response', token);
        var url = form.getAttribute('action') || DEFAULT_ACTION;
        if (file && typeof XMLHttpRequest === 'function') return sendDeck(url, data, progress);
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var timer = controller ? setTimeout(function () { controller.abort(); }, file ? SEND_WAIT_WITH_FILE_MS : SEND_WAIT_MS) : null;
        var options = { method: 'POST', body: data, headers: { Accept: 'application/json' } };
        if (controller) options.signal = controller.signal;
        return fetch(url, options).then(
          function (response) { clearTimeout(timer); return response; },
          function (err) { clearTimeout(timer); throw (controller && controller.signal.aborted) ? new Error('timeout') : err; }
        );
      }

      // With a bot check (widget drawn or still loading), wait for its token first; without one,
      // send at once.
      function check() {
        if (picked && botCheck.failed) {
          botCheck.failed = false;
          botCheck.ready = botCheck.load();
        }
        return botCheck.ready ? tokenFor(botCheck).then(send) : send('');
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setError(form, 'You seem to be offline, so nothing was sent.');
        release();
        return;
      }

      var request;
      if (picked) {
        request = fileFault(picked).then(function (fault) {
          if (!fault) return check();
          takeOff(fault);
          return null;
        });
      } else {
        try { request = Promise.resolve(check()); } catch (err) { request = Promise.reject(err); }
      }

      request
        .then(function (response) {
          if (!response) return null; // the file was refused, and said so
          return response
            .json()
            .catch(function () {
              return null;
            })
            .then(function (body) {
              // The single guard. Everything above this line is presentation.
              if (response.ok && body && body.ok === true) {
                // Never a bare "Received" for someone who attached a deck the server does not have.
                var link = form.querySelector('input[name="deck"]');
                var noDeck = body.deck === 'not_attached' || (Boolean(picked) && body.deck !== 'attached') || (tookOff && !(link && link.value));
                setSuccess(form, noDeck);
                announceSuccess(form, body);
                form.reset();
                told = false;
                tookOff = false;
              } else {
                setError(form, errorLead(body), body && body.error);
              }
            });
        })
        .catch(function (err) {
          if (err && err.message === 'no check') sayNoCheck(form);
          else if (err && err.message === 'cut off') setError(form, 'The upload stopped before your deck finished, so nothing was sent.');
          else if (err && err.message === 'timeout') setError(form, 'We did not hear back in time, so we cannot confirm it was sent.');
          else setError(form, 'We could not reach the server.');
        })
        .then(release, release);
    });
  }

  function wireAll(root) {
    var forms = (root || document).querySelectorAll('form[data-westpeek-form]');
    for (var i = 0; i < forms.length; i += 1) wire(forms[i]);
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        wireAll(document);
      });
    } else {
      wireAll(document);
    }
  }

  // Exposed so scripts/validate_forms.mjs can drive a real submit against a
  // stubbed fetch and assert the success guard, rather than pattern-matching
  // the source and hoping.
  if (typeof globalThis !== 'undefined') {
    globalThis.WestPeekForms = { wire: wire, wireAll: wireAll };
  }
})();
