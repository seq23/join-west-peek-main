/* joinwestpeek.com/nye: the 2027 goal wall. Reads GET /api/nye-goal, floats the cards up, and after a
 * confirmed submit (assets/js/forms.js says so) puts the guest's own card on the wall.
 * Text goes in with textContent only: every word on a card was typed by a stranger. */
(function () {
  var ENDPOINT = '/api/nye-goal';
  var SPEED = 30; // px a second
  var GAP = 24;
  var DESCRIPTORS = { creative: 'A creative', entrepreneur: 'An entrepreneur', professional: 'A professional', student: 'A student', investor: 'An investor' };

  var wall = document.querySelector('[data-wall]');
  if (!wall) return;
  var stage = wall.querySelector('[data-wall-stage]');
  var joined = wall.querySelector('[data-wall-joined]');
  var list = wall.querySelector('[data-wall-list]');
  var note = wall.querySelector('[data-wall-note]');
  var pause = wall.querySelector('[data-wall-pause]');
  var countLine = document.querySelector('[data-count]');
  // Two forms post to the same door (the goal, then the optional details), so each is found by its name.
  var lead = document.querySelector('input[name="lead_type"][value="nye_goal_2027"]');
  var form = lead && lead.form;
  var details = document.getElementById('nye-details');
  var follow = document.querySelector('[data-follow]');
  var added = document.querySelector('[data-added]');
  var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');

  var goals = []; // what the wall read returned
  var mine = []; // added from this page, newest first
  var count = null; // null = not read, so no number is shown
  var unread = false;
  var moving = [];
  var paused = false;
  var laidOutWidth = 0;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function card(entry, isMine) {
    var item = el('li', isMine ? 'nye-card nye-card--mine' : 'nye-card');
    var body = el('div', 'nye-card__body');
    if (isMine) body.appendChild(el('p', 'nye-card__mine', 'Your goal'));
    body.appendChild(el('p', 'nye-card__goal', '\u201c' + entry.goal + '\u201d'));
    body.appendChild(el('p', 'nye-card__label', entry.label));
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
    var lanes = width < 520 ? 1 : 2;
    var cardWidth = lanes === 1 ? Math.round(width * 0.84) : Math.floor((width - (lanes + 1) * 16) / lanes);
    var ends = [];
    for (var i = 0; i < lanes; i += 1) ends.push(i * 90);
    var placed = cards.map(function (c, index) {
      var lane = index % lanes;
      var spare = width - cardWidth;
      var left = lanes === 1 ? Math.round(spare * [0.5, 0.15, 0.85][index % 3]) : 16 + lane * (cardWidth + 16);
      var featured = mine.length > 0 && index === 0;
      if (featured) left = Math.round(spare / 2);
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
      if (paused) run.pause();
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

  pause.addEventListener('click', function () {
    paused = !paused;
    moving.forEach(function (a) { if (paused) a.pause(); else a.play(); });
    pause.setAttribute('aria-pressed', String(paused));
    pause.setAttribute('aria-label', paused ? 'Start goal motion' : 'Pause goal motion');
    pause.textContent = paused ? '\u25b6' : '\u2161';
  });

  // A phone's address bar resizes the window while scrolling: only a new width moves the cards.
  window.addEventListener('resize', function () { if (stage.clientWidth !== laidOutWidth) layout(false); });
  if (still && still.addEventListener) still.addEventListener('change', function () { layout(false); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { layout(false); });

  function oneLine(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }

  function calmScroll() { return still && still.matches ? 'auto' : 'smooth'; }
  function seeWall() {
    wall.focus({ preventScroll: true });
    wall.scrollIntoView({ behavior: calmScroll(), block: 'center' });
  }

  function followStep(name) {
    Array.prototype.forEach.call(follow.querySelectorAll('[data-follow-step]'), function (step) {
      step.hidden = step.getAttribute('data-follow-step') !== name;
    });
  }
  function followDone(text) {
    follow.querySelector('[data-follow-step="done"]').textContent = text;
    followStep('done');
  }

  // Asked a moment after the goal is in, under the wall. Without the saved goal's reference there is
  // nothing to attach the answers to, so it is not asked at all.
  function offerFollow(ref, data) {
    if (!follow || !details || !ref) return;
    var first = oneLine(data.get('name')).split(' ')[0];
    var title = follow.querySelector('[data-follow-title]');
    title.textContent = 'Let\u2019s accomplish your goals together' + (first ? ', ' + first : '');
    details.elements.ref.value = ref;
    details.elements.email.value = oneLine(data.get('email'));
    details.querySelector('[data-work-label]').textContent = data.get('describe') === 'student' ? 'School' : 'Work';
    setTimeout(function () { follow.hidden = false; }, still && still.matches ? 200 : 3500);
  }

  if (follow && details) {
    follow.querySelector('[data-follow-more]').addEventListener('click', function () {
      followStep('details');
      details.elements.work.focus();
    });
    Array.prototype.forEach.call(follow.querySelectorAll('[data-follow-skip]'), function (button) {
      button.addEventListener('click', function () { followDone('Your goal is on the wall.'); });
    });
    // "Finish" with nothing typed is a skip. This runs before forms.js sends, which is wired later.
    details.addEventListener('submit', function (event) {
      var typed = ['work', 'linkedin', 'instagram', 'website'].some(function (n) { return oneLine(details.elements[n].value); });
      if (typed) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      followDone('Your goal is on the wall.');
    });
  }
  var see = document.querySelector('[data-see-wall]');
  if (see) see.addEventListener('click', seeWall);

  // forms.js announces a confirmed submit before it clears the form, so the words are still there.
  document.addEventListener('westpeek:form-success', function (event) {
    var type = event.detail && event.detail.lead_type;
    if (type === 'nye_goal_details') { followDone('Thanks for telling us more. Your goal is on the wall.'); return; }
    if (!form || type !== 'nye_goal_2027') return;
    var data = new FormData(form);
    var city = oneLine(data.get('city'));
    var who = DESCRIPTORS[oneLine(data.get('describe')).toLowerCase()] || 'A community member';
    mine.unshift({ goal: oneLine(data.get('goal')), label: who + ' in ' + city });
    var lines = ['Your goal joined the wall.'];
    if (data.get('intro_opt_in') === 'yes') lines.push('You opted in to receiving help.');
    if (data.get('offer_opt_in') === 'yes') lines.push('You opted in to offering help.');
    joined.textContent = lines.join(' ');
    joined.hidden = false;
    // The form closes: one goal, then back to the wall.
    form.hidden = true;
    added.hidden = false;
    render(true);
    seeWall();
    offerFollow(event.detail.ref, data);
  });

  fetch(ENDPOINT, { headers: { Accept: 'application/json' } })
    .then(function (response) { return response.json().then(function (body) { return response.ok ? body : null; }); })
    .then(function (body) {
      if (!body || body.ok !== true || !Array.isArray(body.goals) || typeof body.count !== 'number') throw new Error('wall unread');
      goals = body.goals;
      count = body.count;
      render(false);
    })
    .catch(function () {
      unread = true;
      render(false);
    });
}());
