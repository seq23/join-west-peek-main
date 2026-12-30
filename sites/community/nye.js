/* joinwestpeek.com/nye: the 2027 goal wall. Reads GET /api/nye-goal, floats the cards up, and after a
 * confirmed submit (assets/js/forms.js says so) puts the guest's own card on the wall, opens the two
 * optional steps and, for a guest open to helping, "Who can you help" with a one-tap offer.
 * The guest's own goal reference, email and first name are kept in this browser only (localStorage),
 * so coming back to help needs no second form.
 * Text goes in with textContent only: every word on a card was typed by a stranger. */
(function () {
  var ENDPOINT = '/api/nye-goal';
  var SPEED = 30; // px a second
  var GAP = 24;
  var DESCRIPTORS = { creative: 'A creative', entrepreneur: 'An entrepreneur', professional: 'A professional', student: 'A student', investor: 'An investor' };

  var wall = document.querySelector('[data-wall]');
  if (!wall) return;
  var stage = wall.querySelector('[data-wall-stage]');
  var list = wall.querySelector('[data-wall-list]');
  var note = wall.querySelector('[data-wall-note]');
  var pause = wall.querySelector('[data-wall-pause]');
  var countLine = document.querySelector('[data-count]');
  // Several forms post to the same door, so the goal form is found by its name.
  var lead = document.querySelector('input[name="lead_type"][value="nye_goal_2027"]');
  var form = lead && lead.form;
  var wants = document.getElementById('nye-wants');
  var details = document.getElementById('nye-details');
  var added = document.querySelector('[data-added]');
  var pop = document.querySelector('[data-pop]');
  var home = document.querySelector('[data-home]');
  var browse = document.querySelector('[data-browse]');
  var grid = document.querySelector('[data-grid]');
  var filter = document.querySelector('[data-filter]');
  var browseNote = document.querySelector('[data-browse-note]');
  var offerForm = document.querySelector('[data-offer-form]');
  var STORE = 'wp-nye-me';
  var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');

  var goals = []; // what the wall read returned
  var mine = []; // added from this page, newest first
  var count = null; // null = not read, so no number is shown
  var unread = false;
  var moving = [];
  var paused = false;
  var laidOutWidth = 0;
  var loaded = false;
  var helping = false; // Network OS can save answers and offers
  var me = remembered(); // { ref, email, first, goal, label, open, told, offered: [goal_id] }
  var sending = null; // the card an offer is being sent for
  var toAdd = false; // a visitor with nothing saved tapped "Offer help": back on the wall, the goal form opens
  var wanted = null; // the goal they tapped it on, offered as one tap once their own goal is saved
  var gone = false; // the remembered goal is no longer known, so the form comes back on the wall
  var addedLine = ''; // said under the added goal whatever buttons show; empty once there is nothing to add

  function el(tag, className, text) {
    var node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // A browser that blocks storage still works: the guest is only remembered until the page closes.
  function remembered() {
    try {
      var kept = JSON.parse(window.localStorage.getItem(STORE));
      return kept && kept.ref && kept.email ? kept : null;
    } catch (e) { return null; }
  }
  function remember() {
    try {
      if (me) window.localStorage.setItem(STORE, JSON.stringify(me));
      else window.localStorage.removeItem(STORE);
    } catch (e) { /* storage blocked */ }
  }

  function quoted(text) { return '\u201c' + text + '\u201d'; }

  function card(entry, isMine) {
    var item = el('li', isMine ? 'nye-card nye-card--mine' : 'nye-card');
    var body = el('div', 'nye-card__body');
    if (isMine) body.appendChild(el('p', 'nye-card__mine', 'Your goal'));
    body.appendChild(el('p', 'nye-card__goal', quoted(entry.goal)));
    body.appendChild(el('p', 'nye-card__label', entry.label));
    if (entry.matched) body.appendChild(el('p', 'nye-card__matched', 'Matched'));
    item.appendChild(body);
    return item;
  }

  function same(a, b) { return a.goal === b.goal && a.label === b.label; }
  function others() { return goals.filter(function (g) { return !mine.some(function (m) { return same(g, m); }); }); }

  function showCount() {
    if (count === null) { countLine.hidden = true; return; }
    var unseen = mine.filter(function (m) { return !goals.some(function (g) { return same(g, m); }); }).length;
    var total = count + unseen;
    countLine.hidden = total === 0;
    countLine.textContent = total === 1 ? '1 goal submitted' : total + ' goals submitted';
  }

  function showNote(total) {
    var text = '';
    if (!total) text = unread ? 'The wall is taking a moment. You can still add your goal.' : (count === null ? '' : 'Be the first to put a goal on the wall.');
    note.textContent = text;
    note.hidden = !text;
  }

  // Cards sit just under the wall and travel up one shared distance, spaced inside their lane so two
  // in a lane never touch. The newest card of this guest's starts in full view near the bottom.
  function layout(fresh) {
    var cards = Array.prototype.slice.call(list.children);
    moving.forEach(function (a) { a.cancel(); });
    moving = [];
    if (home.hidden) return;
    var calm = (still && still.matches) || typeof list.animate !== 'function';
    wall.classList.toggle('nye-wall--still', !!calm);
    pause.hidden = !!calm || cards.length === 0;
    if (calm || !cards.length) {
      cards.forEach(function (c) { c.removeAttribute('style'); });
      return;
    }
    var width = stage.clientWidth;
    var height = stage.clientHeight;
    laidOutWidth = width;
    var lanes = 2;
    var gutter = width < 520 ? 12 : 16;
    var cardWidth = Math.floor((width - (lanes + 1) * gutter) / lanes);
    var ends = [];
    for (var i = 0; i < lanes; i += 1) ends.push(i * 90);
    var placed = cards.map(function (c, index) {
      var lane = index % lanes;
      var left = gutter + lane * (cardWidth + gutter);
      var featured = mine.length > 0 && index === 0;
      if (featured) left = Math.round((width - cardWidth) / 2);
      c.style.width = cardWidth + 'px';
      c.style.left = left + 'px';
      var spot = { card: c, offset: ends[lane], height: c.offsetHeight };
      ends[lane] += spot.height + GAP;
      if (featured) for (var l = 0; l < lanes; l += 1) ends[l] = ends[lane];
      return spot;
    });
    var tallest = Math.max.apply(null, placed.map(function (p) { return p.height; }));
    var travel = Math.max.apply(null, ends.concat(height + tallest + GAP));
    var head = mine.length ? Math.round((height + placed[0].height) / 2) : Math.round(height * 0.8);
    placed.forEach(function (p) {
      var done = (((head - p.offset) % travel) + travel) % travel;
      var run = p.card.animate(
        [{ transform: 'translateY(0)' }, { transform: 'translateY(' + -travel + 'px)' }],
        { duration: (travel / SPEED) * 1000, delay: -(done / SPEED) * 1000, iterations: Infinity }
      );
      if (held()) run.pause();
      moving.push(run);
    });
    // The delay lets the page finish scrolling back to the wall before the card floats in.
    if (fresh && mine.length) {
      cards[0].firstChild.animate(
        [{ opacity: 0, transform: 'translateY(120px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 900, delay: 500, easing: 'ease-out', fill: 'backwards' }
      );
    }
  }

  function render(fresh) {
    while (list.firstChild) list.removeChild(list.firstChild);
    mine.forEach(function (m) { list.appendChild(card(m, true)); });
    others().forEach(function (g) { list.appendChild(card(g, false)); });
    showCount();
    showNote(list.children.length);
    layout(fresh);
  }

  // Still while the guest pressed pause, a pop-up is open, or they are choosing someone to help.
  function held() { return paused || pop.open || !browse.hidden; }
  function hold() { moving.forEach(function (a) { if (held()) a.pause(); else a.play(); }); }

  pause.addEventListener('click', function () {
    paused = !paused;
    hold();
    pause.setAttribute('aria-pressed', String(paused));
    pause.setAttribute('aria-label', paused ? 'Start goal motion' : 'Pause goal motion');
    pause.textContent = paused ? '\u25b6' : '\u2161';
  });

  // A phone's address bar resizes the window while scrolling: only a new width moves the cards.
  window.addEventListener('resize', function () { if (stage.clientWidth !== laidOutWidth) layout(false); });
  if (still && still.addEventListener) still.addEventListener('change', function () { layout(false); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { layout(false); });

  function oneLine(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }

  function each(selector, run) { Array.prototype.forEach.call(document.querySelectorAll(selector), run); }
  function say(selector, text) { document.querySelector(selector).textContent = text; }
  function named(before, after) { return before + (me && me.first ? ', ' + me.first : '') + after; }

  function showStep(name) {
    each('[data-step]', function (step) { step.hidden = step.getAttribute('data-step') !== name; });
    if (!pop.open) pop.showModal();
    hold();
    var title = pop.querySelector('[data-step="' + name + '"] h2');
    if (title) title.focus();
  }

  // "See who you can help" is offered only to a guest who said they are open to helping.
  function canHelp() { return !!(helping && me && me.ref && me.open); }
  // A visitor with nothing saved in this browser (from the New Year email, say) can still look: an offer
  // then starts with their own goal, because Network OS sends an offer from a goal on the wall.
  function canBrowse() { return canHelp() || !!(helping && !me); }
  function showHelpButtons() {
    each('[data-browse-open]', function (button) { button.hidden = !canBrowse(); });
    each('[data-done-back]', function (button) { button.hidden = canHelp(); });
    say('[data-done-line]', canHelp() ? 'Now, someone up there could use you.' : 'Thanks for putting it out there.');
    // A guest with a goal is led to helping, never asked to add one again.
    document.querySelector('[data-add-link]').hidden = !!me;
    // Under the form's place the questions stay one tap away until they are saved.
    var toTell = !!(me && me.ref && !me.told);
    var tell = added.querySelector('[data-tell-more]');
    var see = added.querySelector('[data-added-browse]');
    tell.hidden = !toTell;
    see.className = toTell ? 'nye-link nye-under' : 'nye-btn';
    see.textContent = (toTell ? 'Or see' : 'See') + ' who you can help \u2192';
    var line = added.querySelector('[data-added-line]');
    line.hidden = !addedLine && (toTell || canHelp());
    line.textContent = addedLine || 'Thanks for putting it out there.';
  }

  function fillMine() {
    each('[data-mine]', function (box) {
      while (box.firstChild) box.removeChild(box.firstChild);
      box.appendChild(el('p', 'nye-card__mine', 'Your goal'));
      box.appendChild(el('p', 'nye-card__goal', quoted(me.goal)));
      box.appendChild(el('p', 'nye-card__label', me.label));
    });
  }

  function toDetails() {
    details.elements.ref.value = me.ref;
    details.elements.email.value = me.email;
    // The three newer questions and the step dots wait for the Network OS side that saves them.
    document.querySelector('[data-new-fields]').hidden = !helping;
    document.querySelector('[data-dots]').hidden = !helping;
    showStep('details');
  }
  function toDone() {
    say('[data-done-title]', named('Got it', '. Thank you.'));
    showHelpButtons();
    showStep('done');
  }

  each('[data-tell-more]', function (button) {
    button.addEventListener('click', function () {
      if (!helping) { toDetails(); return; }
      var ways = document.querySelector('[data-offer-ways]');
      ways.hidden = !me.open;
      ways.disabled = !me.open;
      wants.elements.ref.value = me.ref;
      wants.elements.email.value = me.email;
      say('[data-help-title]', named('Let\u2019s accomplish this together', '.'));
      showStep('help');
    });
  });
  each('[data-skip-help]', function (button) { button.addEventListener('click', toDetails); });
  each('[data-skip-details]', function (button) { button.addEventListener('click', toDone); });
  // Continue or Finish with nothing ticked or typed is a skip. These run before forms.js sends.
  function skipWhenEmpty(target, filled, next) {
    target.addEventListener('submit', function (event) {
      if (filled()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      next();
    });
  }
  skipWhenEmpty(wants, function () {
    return Array.prototype.some.call(wants.querySelectorAll('input[type="checkbox"]'), function (box) { return box.checked && !box.closest('fieldset').disabled; });
  }, toDetails);
  skipWhenEmpty(details, function () {
    return Array.prototype.some.call(details.querySelectorAll('input[type="text"]:not([name="_gotcha"])'), function (input) { return oneLine(input.value); });
  }, toDone);

  each('[data-pop-close]', function (button) { button.addEventListener('click', function () { pop.close(); }); });
  pop.addEventListener('close', hold);

  // The block in the form's place once this browser has a goal on the wall.
  function showAdded(title, line, returning) {
    addedLine = line;
    form.hidden = true;
    added.hidden = false;
    document.getElementById('add-title').hidden = true;
    document.querySelector('[data-add-first]').hidden = true;
    say('[data-added-title]', title);
    document.querySelector('[data-forget]').hidden = !returning;
    showHelpButtons();
  }
  function forget() {
    me = null;
    remember();
    mine = [];
    added.hidden = true;
    form.hidden = false;
    document.getElementById('add-title').hidden = false;
    showHelpButtons();
    render(false);
  }
  document.querySelector('[data-forget]').addEventListener('click', function () {
    forget();
    form.elements.name.focus();
  });

  // "Who can you help": every goal on the wall, never the guest's own. Only a goal open to introductions
  // takes an offer (Scooter, 28 Dec 2026); Network OS refuses one on any other.
  function helpable() {
    return goals.filter(function (g) { return !(me && same(g, me)); });
  }
  function tile(entry, place) {
    var item = el('li', 'nye-tile');
    item.appendChild(el('p', 'nye-card__goal', quoted(entry.goal)));
    item.appendChild(el('p', 'nye-card__label', entry.label));
    if (entry.matched) item.appendChild(el('p', 'nye-card__matched', 'Matched'));
    item.appendChild(el('span', 'nye-tile__gap'));
    var sent = !!me && me.offered.indexOf(entry.goal_id) !== -1;
    var busy = !!sending && sending.goal_id === entry.goal_id;
    // Only an explicit yes opens a goal to offers; one saved before that answer is closed.
    var closed = entry.open_to_intros !== true;
    var need = null;
    // Every card says what it needs before any tap (Scooter, 29 Dec 2026). A goal with no need to show
    // (an older one) shows the goal alone.
    if (entry.need) {
      need = el('div', 'nye-tile__need');
      need.id = 'nye-need-' + place;
      need.appendChild(el('p', 'nye-tile__ask', 'Needs help with'));
      need.appendChild(el('p', 'nye-tile__words', entry.need));
      item.appendChild(need);
    }
    // A closed goal shows what it needs and takes no offer. One already sent from here still says so.
    if (closed && !sent && !busy) return item;
    var button = el('button', 'nye-btn', sent ? '\u2713 Offer sent' : busy ? 'Sending\u2026' : 'Offer help');
    button.type = 'button';
    button.disabled = sent || !!sending;
    var fit = el('p', 'nye-hint nye-tile__fit', '(If Scooter and the West Peek team believe it\'s a fit, they\'ll make an intro.)');
    fit.id = 'nye-fit-' + place;
    button.setAttribute('aria-describedby', need ? need.id + ' ' + fit.id : fit.id);
    // One tap sends (Scooter, 29 Dec 2026); a second tap while it sends does nothing, the button is off.
    button.addEventListener('click', function () {
      if (!me) { toAdd = true; wanted = entry; leaveBrowse(); return; }
      offer(entry);
    });
    item.appendChild(button);
    item.appendChild(fit);
    return item;
  }
  function showGrid() {
    var role = filter.value;
    var shown = helpable().filter(function (g) { return !role || g.role === role; });
    while (grid.firstChild) grid.removeChild(grid.firstChild);
    shown.forEach(function (g, place) { grid.appendChild(tile(g, place)); });
    var text = '';
    if (!shown.length) {
      if (unread) text = 'The wall is taking a moment. Please try again soon.';
      else if (!loaded) text = 'Loading goals\u2026';
      else text = role ? 'No goals from ' + filter.options[filter.selectedIndex].text + ' to help with yet. Try anyone.' : 'No goals to help with yet. Check back soon.';
    }
    browseNote.textContent = text;
    browseNote.hidden = !text;
  }
  function offer(entry) {
    if (sending || !me) return;
    if (entry.sample) {
      browseNote.textContent = 'This is a sample card on the preview, so nothing was sent.';
      browseNote.hidden = false;
      return;
    }
    sending = entry;
    offerForm.elements.goal_id.value = entry.goal_id;
    offerForm.elements.ref.value = me.ref;
    offerForm.elements.email.value = me.email;
    showGrid();
    offerForm.requestSubmit();
  }
  filter.addEventListener('change', showGrid);

  function showBrowse(open) {
    home.hidden = open;
    browse.hidden = !open;
    hold();
    if (!open) {
      if (gone) { gone = false; forget(); } else render(false);
      if (toAdd) {
        toAdd = false;
        if (!me && form && !form.hidden) {
          document.querySelector('[data-add-first]').hidden = false;
          // They just tapped "Offer help", so the helping box starts ticked; they can untick it.
          if (form.elements.offer_opt_in) form.elements.offer_opt_in.checked = true;
          // After the browser puts back the wall's scroll from before "Who can you help".
          setTimeout(function () {
            document.getElementById('add').scrollIntoView({ block: 'start' });
            form.elements.name.focus({ preventScroll: true });
          }, 60);
        }
      }
      return;
    }
    say('[data-browse-title]', named('Who can you help', '?'));
    showGrid();
    window.scrollTo(0, 0);
    document.querySelector('[data-browse-title]').focus({ preventScroll: true });
  }
  function openBrowse() {
    if (pop.open) pop.close();
    // The phone's back button returns to the wall rather than leaving the page.
    window.history.pushState({ nyeBrowse: true }, '');
    showBrowse(true);
  }
  each('[data-browse-open]', function (button) { button.addEventListener('click', openBrowse); });
  // The goal a new visitor tapped "Offer help" on, one tap away once their own goal is saved. It is sent
  // from "Who can you help", so its result shows where every offer's does.
  var sendWanted = document.querySelector('[data-offer-wanted]');
  sendWanted.addEventListener('click', function () {
    var entry = wanted;
    wanted = null;
    sendWanted.hidden = true;
    document.querySelector('[data-wanted-goal]').hidden = true;
    if (!entry || !canHelp()) return;
    openBrowse();
    offer(entry);
  });
  // Back to the wall: undo our own history step when it is the current one; after a reload there is none.
  function leaveBrowse() {
    if (window.history.state && window.history.state.nyeBrowse) window.history.back();
    else showBrowse(false);
  }
  document.querySelector('[data-browse-close]').addEventListener('click', leaveBrowse);
  // A reload while "Who can you help" was open starts on the wall, so that history step is spent.
  if (window.history.state && window.history.state.nyeBrowse) window.history.replaceState(null, '');
  window.addEventListener('popstate', function (event) {
    showBrowse(!!(canBrowse() && event.state && event.state.nyeBrowse));
  });

  // This goal's own random value, kept until it is saved, so a retry (even after a reload) is the same goal.
  var TRY = 'wp-nye-try';
  function holdKey(saved) {
    var field = form && form.elements.goal_key;
    if (!field) return;
    var key = '';
    if (!saved) try { key = sessionStorage.getItem(TRY) || ''; } catch (e) {}
    if (!/^[0-9a-f]{32}$/.test(key)) {
      key = Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(16)), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      try { sessionStorage.setItem(TRY, key); } catch (e) {}
    }
    field.value = key;
  }
  holdKey();

  // forms.js announces a confirmed submit before it clears the form, so the words are still there.
  document.addEventListener('westpeek:form-success', function (event) {
    var type = event.detail && event.detail.lead_type;
    if (type === 'nye_goal_help') { toDetails(); return; }
    if (type === 'nye_goal_details') {
      if (me) { me.told = true; if (me.ref) remember(); }
      toDone();
      return;
    }
    if (type === 'nye_help_offer') {
      var target = sending;
      sending = null;
      if (!target || !me) return;
      me.offered.push(target.goal_id);
      remember();
      offerForm.querySelector('[data-form-status]').textContent = '';
      showGrid();
      showStep('offer');
      return;
    }
    if (!form || type !== 'nye_goal_2027') return;
    var data = new FormData(form);
    holdKey(true);
    var ref = event.detail.ref || '';
    var who = DESCRIPTORS[oneLine(data.get('describe')).toLowerCase()] || 'A community member';
    var own = { goal: oneLine(data.get('goal')), label: who + ' in ' + oneLine(data.get('city')) };
    mine.unshift(own);
    me = { ref: ref, email: oneLine(data.get('email')), first: oneLine(data.get('name')).split(' ')[0].replace(/[,.;:]+$/, ''), goal: own.goal, label: own.label, open: data.get('offer_opt_in') === 'yes', offered: [] };
    // Without the saved goal's reference there is nothing to attach answers or offers to.
    if (ref) remember();
    var waiting = event.detail.wall_status === 'held';
    showAdded(waiting ? 'Your goal is in.' : 'Your goal is on the wall.', waiting ? 'It will show on the wall after a quick look.' : '', false);
    render(true);
    if (!ref) return;
    fillMine();
    say('[data-card-title]', waiting ? named('Thanks', '. Your goal is in.') : named('You\u2019re on the wall', '.'));
    document.querySelector('[data-card-held]').hidden = !waiting;
    showHelpButtons();
    sendWanted.hidden = !(wanted && canHelp());
    // The goal they picked is said in full above a short button (a goal runs to 180 characters).
    var wantedLine = document.querySelector('[data-wanted-goal]');
    wantedLine.hidden = sendWanted.hidden;
    if (!sendWanted.hidden) wantedLine.textContent = 'Want to help with ' + quoted(wanted.goal) + '? One tap sends your offer.';
    // One main button: with the offer waiting, telling more becomes the quieter choice.
    pop.querySelector('[data-step="card"] [data-tell-more]').className = sendWanted.hidden ? 'nye-btn nye-full' : 'nye-link nye-under';
    // A moment for the card to float in behind the pop-up.
    setTimeout(function () { showStep('card'); }, still && still.matches ? 0 : 900);
  });

  document.addEventListener('westpeek:form-error', function (event) {
    var detail = event.detail || {};
    // The goal form is long: at 390 px its refusal can land just under the screen.
    if (detail.lead_type === 'nye_goal_2027' && form) form.querySelector('[data-form-status]').scrollIntoView({ block: 'nearest' });
    if (detail.lead_type !== 'nye_help_offer') return;
    sending = null;
    showGrid();
    // The goal this browser remembers is gone. The line stays the same for every failure; the form
    // comes back when they return to the wall, and on the next visit.
    if (detail.code === 'helper_not_found') {
      gone = true;
      try { window.localStorage.removeItem(STORE); } catch (e) { /* storage blocked */ }
    }
    offerForm.scrollIntoView({ block: 'nearest' });
  });

  if (me) {
    if (!Array.isArray(me.offered)) me.offered = [];
    showAdded('Welcome back' + (me.first ? ', ' + me.first : '') + '.', 'We have your goal.', true);
    fillMine();
  }

  fetch(ENDPOINT, { headers: { Accept: 'application/json' } })
    .then(function (response) { return response.json().then(function (body) { return response.ok ? body : null; }); })
    .then(function (body) {
      if (!body || body.ok !== true || !Array.isArray(body.goals) || typeof body.count !== 'number') throw new Error('wall unread');
      goals = body.goals;
      count = body.count;
      loaded = true;
      // A preview shows the whole flow even before its Network OS side is up.
      helping = body.preview === true || (Array.isArray(body.features) && body.features.indexOf('offers') !== -1);
      showHelpButtons();
      render(false);
      if (!browse.hidden) showGrid();
    })
    .catch(function () {
      unread = true;
      render(false);
    });
}());
