/* joinwestpeek.com/nye: the 2027 goal wall. Reads GET /api/nye-goal, floats the cards up, and after a
 * confirmed submit (assets/js/forms.js says so) puts the guest's own card on the wall.
 * Text goes in with textContent only: every word on a card was typed by a stranger. */
(function () {
  var ENDPOINT = '/api/nye-goal';
  var SPEED = 30; // px a second
  var GAP = 24;
  var DESCRIPTORS = { creative: 'A creative', entrepreneur: 'An entrepreneur', professional: 'A professional', 'community member': 'A community member' };

  var wall = document.querySelector('[data-wall]');
  if (!wall) return;
  var list = wall.querySelector('[data-wall-list]');
  var note = wall.querySelector('[data-wall-note]');
  var pause = wall.querySelector('[data-wall-pause]');
  var countLine = document.querySelector('[data-count]');
  var form = document.querySelector('form[action="' + ENDPOINT + '"]');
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
    var width = wall.clientWidth;
    var height = wall.clientHeight;
    laidOutWidth = width;
    var lanes = width < 520 ? 1 : width < 700 ? 2 : 3;
    var cardWidth = lanes === 1 ? Math.round(width * 0.84) : Math.floor((width - (lanes + 1) * 16) / lanes);
    var ends = [];
    for (var i = 0; i < lanes; i += 1) ends.push(i * 90);
    var placed = cards.map(function (c, index) {
      var lane = index % lanes;
      var spare = width - cardWidth;
      var left = lanes === 1 ? Math.round(spare * [0.5, 0.15, 0.85][index % 3]) : 16 + lane * (cardWidth + 16);
      c.style.width = cardWidth + 'px';
      c.style.left = left + 'px';
      var spot = { card: c, offset: ends[lane], height: c.offsetHeight };
      ends[lane] += spot.height + GAP;
      return spot;
    });
    var tallest = Math.max.apply(null, placed.map(function (p) { return p.height; }));
    var travel = Math.max.apply(null, ends.concat(height + tallest + GAP));
    var lead = mine.length ? placed[0].height + 50 : Math.round(height * 0.8);
    placed.forEach(function (p) {
      var done = (((lead - p.offset) % travel) + travel) % travel;
      var run = p.card.animate(
        [{ transform: 'translateY(0)' }, { transform: 'translateY(' + -travel + 'px)' }],
        { duration: (travel / SPEED) * 1000, delay: -(done / SPEED) * 1000, iterations: Infinity }
      );
      if (paused) run.pause();
      moving.push(run);
    });
    if (fresh && mine.length) cards[0].firstChild.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 900 });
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
  window.addEventListener('resize', function () { if (wall.clientWidth !== laidOutWidth) layout(false); });
  if (still && still.addEventListener) still.addEventListener('change', function () { layout(false); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { layout(false); });

  function oneLine(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }

  // forms.js announces a confirmed submit before it clears the form, so the words are still there.
  document.addEventListener('westpeek:form-success', function (event) {
    if (!form || !event.detail || event.detail.lead_type !== 'nye_goal_2027') return;
    var data = new FormData(form);
    var city = oneLine(data.get('city'));
    var who = DESCRIPTORS[oneLine(data.get('describe')).toLowerCase()] || DESCRIPTORS['community member'];
    mine.unshift({ goal: oneLine(data.get('goal')), label: oneLine(data.get('wall_name')) || who + ' in ' + city });
    render(true);
    wall.scrollIntoView({ behavior: still && still.matches ? 'auto' : 'smooth', block: 'center' });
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
