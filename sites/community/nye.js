/* joinwestpeek.com/nye: the 2027 goal wall. Reads GET /api/nye-goal, moves the cards up, and after a
 * confirmed submit (assets/js/forms.js says so) puts the guest's own card on the wall.
 * Text goes in with textContent only: every word on a card was typed by a stranger. */
(function () {
  var ENDPOINT = '/api/nye-goal';
  var SPEED = 30; // px a second
  var GAP = 16;
  var DESCRIPTORS = { creative: 'A creative', entrepreneur: 'An entrepreneur', professional: 'A professional', student: 'A student', investor: 'An investor' };
  var PLURALS = { creative: 'creatives', entrepreneur: 'entrepreneurs', professional: 'professionals', student: 'students', investor: 'investors' };

  var wall = document.querySelector('[data-wall]');
  if (!wall) return;
  var $ = function (selector) { return document.querySelector(selector); };
  var stage = $('[data-wall-stage]');
  var joined = $('[data-wall-joined]');
  var offersLine = $('[data-wall-offers]');
  var list = $('[data-wall-list]');
  var note = $('[data-wall-note]');
  var pause = $('[data-wall-pause]');
  var filter = $('[data-wall-filter]');
  var countLine = $('[data-count]');
  // Several forms post to the same door, so the goal form is found by its name.
  var lead = $('input[name="lead_type"][value="nye_goal_2027"]');
  var form = lead && lead.form;
  var help = document.getElementById('nye-help');
  var details = document.getElementById('nye-details');
  var follow = $('[data-follow]');
  var added = $('[data-added]');
  var dialog = $('[data-offer]');
  var offer = document.getElementById('nye-offer');
  var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');

  var goals = []; // what the wall read returned
  var mine = []; // added from this page, newest first
  var offered = {}; // goals this visitor has sent an offer on
  var count = null; // null = not read, so no number is shown
  var unread = false;
  var features = []; // what Network OS can save today
  var preview = false; // a branch preview shows every step, and says what it did not save
  var moving = [];
  var paused = false; // the Pause button
  var pointing = false; // a mouse is over the wall
  var keyboard = false; // a keyboard user is on a card: lay every card out
  var laidOutWidth = 0;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function oneLine(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }
  function firstName(value) { return oneLine(value).split(' ')[0]; }
  function quoted(text) { return '\u201c' + text + '\u201d'; }
  function on(name) { return features.indexOf(name) !== -1; }

  function card(entry, isMine) {
    var item = el('li', isMine ? 'nye-card nye-card--mine' : 'nye-card');
    var body = el('div', 'nye-card__body');
    if (isMine) body.appendChild(el('p', 'nye-card__mine', 'Your goal'));
    if (entry.matched) body.appendChild(el('p', 'nye-card__tag', 'Matched'));
    if (entry.sample) body.appendChild(el('p', 'nye-card__tag', 'Preview sample'));
    body.appendChild(el('p', 'nye-card__goal', quoted(entry.goal)));
    body.appendChild(el('p', 'nye-card__label', entry.label));
    // Only a goal whose person said they are open to introductions, and only once offers can be saved.
    if (!isMine && offered[entry.goal_id]) {
      body.appendChild(el('p', 'nye-card__sent', 'Your offer was sent'));
    } else if (!isMine && entry.open_to_intros && (on('offers') || preview) && dialog && dialog.showModal) {
      var button = el('button', 'wpc-btn wpc-btn--ghost nye-card__help', 'I can help with that');
      button.type = 'button';
      button.addEventListener('click', function () { openOffer(entry); });
      body.appendChild(button);
    }
    item.appendChild(body);
    return item;
  }

  function same(a, b) { return a.goal === b.goal && a.label === b.label; }
  function others() { return goals.filter(function (g) { return !mine.some(function (m) { return same(g, m); }); }); }
  function role() { return filter.value; }
  function ofRole(entry) { return !role() || entry.role === role(); }

  function showCount() {
    if (count === null) { countLine.hidden = true; return; }
    var unseen = mine.filter(function (m) { return !goals.some(function (g) { return same(g, m); }); }).length;
    var total = count + unseen;
    countLine.hidden = total === 0;
    countLine.textContent = total === 1 ? '1 goal submitted' : total + ' goals submitted';
  }

  // Shown once there is an approved offer, so the wall never reads "0 offers".
  function showOffers(body) {
    var approved = body.approved_offers;
    if (!approved) return;
    offersLine.textContent = (approved === 1 ? '1 offer approved' : approved + ' offers approved') + ' \u00b7 ' + (body.matches || 0) + ' matched';
    offersLine.hidden = false;
  }

  function showNote(total) {
    var text = '';
    if (!total) {
      if (unread) text = 'The wall is taking a moment. You can still add your goal.';
      else if (role() && count !== null) text = 'No ' + PLURALS[role()] + ' on the wall yet.';
      else if (count !== null) text = 'Be the first to put a goal on the wall.';
    }
    note.textContent = text;
    note.hidden = !text;
  }

  // The wall stands still while someone is filtering it or answering a goal.
  function held() { return paused || pointing || document.activeElement === filter || !!(dialog && dialog.open); }
  function sync() { var stop = held(); moving.forEach(function (a) { if (stop) a.pause(); else a.play(); }); }

  // Cards sit just under the wall and travel up one shared distance, in even columns, so two in a
  // column never touch.
  function layout(fresh) {
    var cards = Array.prototype.slice.call(list.children);
    moving.forEach(function (a) { a.cancel(); });
    moving = [];
    var reduced = (still && still.matches) || typeof list.animate !== 'function';
    var calm = reduced || !!role() || keyboard || !cards.length;
    wall.classList.toggle('nye-wall--still', calm);
    pause.hidden = calm;
    cards.forEach(function (c) { c.removeAttribute('style'); });
    laidOutWidth = stage.clientWidth;
    if (calm) return;
    var width = stage.clientWidth;
    var height = stage.clientHeight;
    var lanes = width < 560 ? 1 : (width < 860 ? 2 : 3);
    var cardWidth = Math.floor((width - (lanes - 1) * GAP) / lanes);
    var ends = [];
    for (var i = 0; i < lanes; i += 1) ends.push(0);
    var placed = cards.map(function (c, index) {
      var lane = index % lanes;
      c.style.width = cardWidth + 'px';
      c.style.left = lane * (cardWidth + GAP) + 'px';
      var spot = { card: c, offset: ends[lane], height: c.offsetHeight };
      ends[lane] += spot.height + GAP;
      return spot;
    });
    var tallest = Math.max.apply(null, placed.map(function (p) { return p.height; }));
    var travel = Math.max.apply(null, ends.concat(height + tallest + GAP));
    var head = height - 32; // the first row starts just under the top edge
    placed.forEach(function (p) {
      var done = (((head - p.offset) % travel) + travel) % travel;
      moving.push(p.card.animate(
        [{ transform: 'translateY(0)' }, { transform: 'translateY(' + -travel + 'px)' }],
        { duration: (travel / SPEED) * 1000, delay: -(done / SPEED) * 1000, iterations: Infinity }
      ));
    });
    sync();
    // The delay lets the page finish scrolling before the card appears.
    if (fresh && mine.length) {
      cards[0].firstChild.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 900, delay: 500, fill: 'backwards' });
    }
  }

  function render(fresh) {
    while (list.firstChild) list.removeChild(list.firstChild);
    mine.filter(ofRole).forEach(function (m) { list.appendChild(card(m, true)); });
    others().filter(ofRole).forEach(function (g) { list.appendChild(card(g, false)); });
    showCount();
    showNote(list.children.length);
    layout(fresh);
  }

  filter.addEventListener('change', function () { render(false); });
  filter.addEventListener('focus', sync);
  filter.addEventListener('blur', function () { setTimeout(sync, 0); });
  stage.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse') { pointing = true; sync(); } });
  stage.addEventListener('pointerleave', function () { pointing = false; sync(); });
  list.addEventListener('focusin', function (e) {
    if (keyboard || !e.target.matches(':focus-visible')) return;
    keyboard = true;
    layout(false);
    stage.scrollTop = 0;
    list.scrollTop = 0;
    e.target.scrollIntoView({ block: 'nearest' });
  });
  list.addEventListener('focusout', function (e) {
    // Focus moving into the offer dialog is still this card's business.
    if (!keyboard || list.contains(e.relatedTarget) || (dialog && (dialog.open || dialog.contains(e.relatedTarget)))) return;
    keyboard = false;
    layout(false);
  });
  pause.addEventListener('click', function () {
    paused = !paused;
    pause.setAttribute('aria-pressed', String(paused));
    pause.setAttribute('aria-label', paused ? 'Start goal motion' : 'Pause goal motion');
    pause.textContent = paused ? 'Play' : 'Pause';
    sync();
  });

  // A phone's address bar resizes the window while scrolling: only a new width moves the cards.
  window.addEventListener('resize', function () { if (stage.clientWidth !== laidOutWidth) layout(false); });
  if (still && still.addEventListener) still.addEventListener('change', function () { layout(false); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { layout(false); });

  function calmScroll() { return still && still.matches ? 'auto' : 'smooth'; }
  function seeWall() {
    wall.focus({ preventScroll: true });
    wall.scrollIntoView({ behavior: calmScroll(), block: 'start' });
  }

  function openOffer(entry) {
    if (!offer) return;
    // Ticks and a note belong to the goal they were typed for; the helper's name and email stay.
    if (offer.elements.goal_id.value !== String(entry.goal_id)) {
      Array.prototype.forEach.call(offer.querySelectorAll('input[type="checkbox"]'), function (box) { box.checked = false; });
      offer.elements.note.value = '';
    }
    offer.elements.goal_id.value = entry.goal_id;
    offer.querySelector('[data-form-status]').textContent = '';
    $('[data-offer-goal]').textContent = quoted(entry.goal) + ' \u2013 ' + entry.label;
    $('[data-offer-ask]').hidden = false;
    $('[data-offer-done]').hidden = true;
    dialog.showModal();
    sync();
  }
  function offerDone(text) {
    $('[data-offer-thanks]').textContent = text;
    $('[data-offer-ask]').hidden = true;
    $('[data-offer-done]').hidden = false;
    $('[data-offer-done]').focus();
  }
  if (dialog && offer) {
    Array.prototype.forEach.call(dialog.querySelectorAll('[data-offer-close]'), function (b) {
      b.addEventListener('click', function () { dialog.close(); });
    });
    dialog.addEventListener('close', function () {
      // A card redrawn after an offer took its button with it, so focus goes back to the wall.
      if (offered[offer.elements.goal_id.value]) wall.focus({ preventScroll: true });
      setTimeout(sync, 0);
    });
    // Runs before forms.js sends, which is wired later: at least one way to help, and a sample says so.
    offer.addEventListener('submit', function (event) {
      var picked = offer.querySelectorAll('input[type="checkbox"]:checked').length > 0;
      if (picked && on('offers')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!picked) offer.querySelector('[data-form-status]').textContent = 'Pick at least one way you can help.';
      else offerDone('Preview sample: nothing was sent. On the live page this goes to Scooter to approve first.');
    });
  }

  // Keeps the questions where the person is looking, under the sticky header.
  function seeFollow(block) { follow.scrollIntoView({ behavior: calmScroll(), block: block || 'start' }); }

  function followStep(name) {
    Array.prototype.forEach.call(follow.querySelectorAll('[data-follow-step]'), function (step) {
      step.hidden = step.getAttribute('data-follow-step') !== name;
    });
    // A shorter or longer step must not leave the person looking past it.
    if (!follow.hidden) seeFollow(name === 'done' ? 'nearest' : 'start');
  }
  function followDone(text) {
    // His demo ends by turning the person toward the wall, once offering help is possible there.
    if (on('offers') || preview) text += ' Now see who you can help.';
    follow.querySelector('[data-follow-step="done"]').textContent = text;
    followStep('done');
  }
  function toDetails() {
    followStep('details');
    details.elements.work.focus({ preventScroll: true });
  }

  // Asked as soon as the goal is in, above the wall. Without the saved goal's reference there is
  // nothing to attach the answers to, so it is not asked at all (false).
  function offerFollow(ref, data) {
    if (!follow || !details || !help || !ref) return false;
    var first = firstName(data.get('name'));
    follow.querySelector('[data-follow-title]').textContent = 'Let\u2019s accomplish this together' + (first ? ', ' + first : '') + '.';
    [help, details].forEach(function (f) {
      f.elements.ref.value = ref;
      f.elements.email.value = oneLine(data.get('email'));
    });
    details.querySelector('[data-work-label]').textContent = data.get('describe') === 'student' ? 'School' : 'Work';
    $('[data-help-sample]').hidden = on('help');
    followStep(on('help') || preview ? 'help' : 'details');
    follow.hidden = false;
    follow.focus({ preventScroll: true });
    seeFollow();
    return true;
  }

  // "Continue" or "Finish" with nothing filled in is a skip. Both run before forms.js sends.
  if (follow && details && help) {
    follow.querySelector('[data-help-skip]').addEventListener('click', toDetails);
    follow.querySelector('[data-follow-skip]').addEventListener('click', function () { followDone('Your goal is on the wall.'); });
    help.addEventListener('submit', function (event) {
      var typed = help.querySelectorAll('input[type="checkbox"]:checked').length > 0 || !!oneLine(help.elements.topic.value);
      if (typed && on('help')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      toDetails();
    });
    details.addEventListener('submit', function (event) {
      var typed = ['work', 'linkedin', 'instagram', 'website'].some(function (n) { return oneLine(details.elements[n].value); });
      if (typed) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      followDone('Your goal is on the wall.');
    });
  }
  var see = $('[data-see-wall]');
  if (see) see.addEventListener('click', seeWall);

  // forms.js announces a confirmed submit before it clears the form, so the words are still there.
  document.addEventListener('westpeek:form-success', function (event) {
    var type = event.detail && event.detail.lead_type;
    if (type === 'nye_goal_help') { toDetails(); return; }
    if (type === 'nye_goal_details') { followDone('Thanks for telling us more. Your goal is on the wall.'); return; }
    if (type === 'nye_help_offer') {
      offered[offer.elements.goal_id.value] = true;
      render(false);
      var helper = firstName(offer.elements.name.value);
      offerDone('Thank you, ' + helper + '. Your offer is in. Scooter reads every offer first. If the person with this goal wants to connect, he\u2019ll introduce you by email.');
      return;
    }
    if (!form || type !== 'nye_goal_2027') return;
    var data = new FormData(form);
    var city = oneLine(data.get('city'));
    var describe = oneLine(data.get('describe')).toLowerCase();
    mine.unshift({ goal: oneLine(data.get('goal')), label: (DESCRIPTORS[describe] || 'A community member') + ' in ' + city, role: describe });
    var lines = ['Your goal joined the wall.'];
    if (data.get('intro_opt_in') === 'yes') lines.push('You opted in to receiving help.');
    if (data.get('offer_opt_in') === 'yes') lines.push('You opted in to offering help.');
    joined.textContent = lines.join(' ');
    joined.hidden = false;
    // The form closes: one goal, then back to the wall. A filter would hide the new card.
    form.hidden = true;
    added.hidden = false;
    filter.value = '';
    render(true);
    if (!offerFollow(event.detail.ref, data)) seeWall();
  });

  fetch(ENDPOINT, { headers: { Accept: 'application/json' } })
    .then(function (response) { return response.json().then(function (body) { return response.ok ? body : null; }); })
    .then(function (body) {
      if (!body || body.ok !== true || !Array.isArray(body.goals) || typeof body.count !== 'number') throw new Error('wall unread');
      goals = body.goals;
      count = body.count;
      features = Array.isArray(body.features) ? body.features : [];
      preview = body.preview === true;
      showOffers(body);
      render(false);
    })
    .catch(function () {
      unread = true;
      render(false);
    });
}());
