/* West Peek Community — nav toggle, episode/winner card expansion, and the
 * history accordion. All three are disclosure widgets: a button with
 * aria-expanded and a controlled region, so keyboard and screen-reader users
 * get the same interaction as a mouse click.
 */
(function () {
  // ---------------------------------------------------------------- One open at a time on a phone
  // Scooter, 1 Dec 2026: "On mobile, opening one menu or section has to close the one that's open."
  // On a phone-sized screen (760px and down) or any screen with no hover (a tablet), the top menu,
  // the homepage tiles and the /about history rows are one group: opening one closes whichever
  // other is open. The section being opened is held still on screen while the one above it folds
  // away, so the page never jumps under a finger. A desktop with a mouse keeps several open.
  var phoneQuery = window.matchMedia ? window.matchMedia('(max-width: 760px), (hover: none)') : null;
  var openGroup = [];
  function oneAtATime() { return !!(phoneQuery && phoneQuery.matches); }
  function joinGroup(isOpen, close) {
    var member = { isOpen: isOpen, close: close };
    openGroup.push(member);
    return function opening(anchor) {
      if (!oneAtATime()) return;
      var start = anchor ? docTop(anchor) : null;
      openGroup.forEach(function (m) { if (m !== member && m.isOpen()) m.close(); });
      if (start === null) return;
      // The section above folds over ~0.4s (a CSS transition), so follow the opened one frame by
      // frame for that long and scroll by exactly what it moved. Layout position (offsetTop), not the
      // on-screen box, so the opening "pop" (a transform) never makes the page shake.
      var until = Date.now() + 650;
      (function follow() {
        var moved = docTop(anchor) - start;
        if (Math.abs(moved) > 0.5) { window.scrollBy(0, moved); start += moved; }
        if (Date.now() < until) window.requestAnimationFrame(follow);
      })();
    };
  }
  function docTop(el) {
    var y = 0;
    for (var n = el; n; n = n.offsetParent) y += n.offsetTop;
    return y;
  }

  var nav = document.querySelector('.wpc-nav');
  if (nav) {
    var toggle = nav.querySelector('.wpc-nav__toggle');
    function setOpen(open) {
      if (!toggle) return;
      if (open) nav.setAttribute('data-open', ''); else nav.removeAttribute('data-open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    var navOpening = joinGroup(function () { return nav.hasAttribute('data-open'); }, function () { setOpen(false); });
    if (toggle) toggle.addEventListener('click', function () {
      var open = !nav.hasAttribute('data-open');
      if (open) navOpening(null);
      setOpen(open);
    });
    nav.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('a')) setOpen(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && nav.hasAttribute('data-open')) { setOpen(false); toggle.focus(); }
    });
  }

  // ---------------------------------------------------------------- Scroll cue
  // Scooter, 27 Sep 2026: "I don't know if people know they can scroll on the
  // flyers to kinda make that thing." Every sideways scroller - the event-history
  // flyer carousels, the More Episodes / workshops rows - gets a hint line,
  // previous/next arrows, and a fade on whichever edge still has more behind it.
  // The cue removes itself (data-fits) when everything already fits, so it never
  // nags on a wide screen. Returns the refresh function so a disclosure that
  // reveals the track later (the history accordion) can re-measure it.
  function scrollCue(track, hint) {
    if (!track || !track.parentNode) return null;
    if (track.parentNode.classList && track.parentNode.classList.contains('wpc-scroller__track')) return null;

    var wrap = document.createElement('div');
    wrap.className = 'wpc-scroller';
    var bar = document.createElement('div');
    bar.className = 'wpc-scroller__bar';
    var hintEl = document.createElement('p');
    hintEl.className = 'wpc-scroller__hint';
    hintEl.textContent = hint;
    var arrows = document.createElement('div');
    arrows.className = 'wpc-scroller__arrows';
    var prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'wpc-scroller__btn';
    prev.setAttribute('data-dir', '-1');
    prev.setAttribute('aria-label', 'Scroll back');
    var next = document.createElement('button');
    next.type = 'button';
    next.className = 'wpc-scroller__btn';
    next.setAttribute('data-dir', '1');
    next.setAttribute('aria-label', 'Scroll forward');
    var trackWrap = document.createElement('div');
    trackWrap.className = 'wpc-scroller__track';
    var edgeStart = document.createElement('span');
    edgeStart.className = 'wpc-scroller__edge wpc-scroller__edge--start';
    edgeStart.setAttribute('aria-hidden', 'true');
    var edgeEnd = document.createElement('span');
    edgeEnd.className = 'wpc-scroller__edge wpc-scroller__edge--end';
    edgeEnd.setAttribute('aria-hidden', 'true');

    track.parentNode.insertBefore(wrap, track);
    arrows.appendChild(prev);
    arrows.appendChild(next);
    bar.appendChild(hintEl);
    bar.appendChild(arrows);
    wrap.appendChild(bar);
    trackWrap.appendChild(track);
    trackWrap.appendChild(edgeStart);
    trackWrap.appendChild(edgeEnd);
    wrap.appendChild(trackWrap);
    track.setAttribute('tabindex', '0');
    track.setAttribute('role', 'region');
    track.setAttribute('aria-label', hint);

    function update() {
      var max = track.scrollWidth - track.clientWidth;
      var atStart = track.scrollLeft <= 2;
      var atEnd = track.scrollLeft >= max - 2;
      if (max <= 4) wrap.setAttribute('data-fits', ''); else wrap.removeAttribute('data-fits');
      if (atStart) wrap.setAttribute('data-at-start', ''); else wrap.removeAttribute('data-at-start');
      if (atEnd) wrap.setAttribute('data-at-end', ''); else wrap.removeAttribute('data-at-end');
      prev.disabled = atStart;
      next.disabled = atEnd;
    }
    function step(dir) {
      var by = Math.max(160, Math.round(track.clientWidth * 0.8)) * dir;
      if (track.scrollBy) track.scrollBy({ left: by, behavior: 'smooth' }); else track.scrollLeft += by;
    }
    prev.addEventListener('click', function () { step(-1); });
    next.addEventListener('click', function () { step(1); });
    track.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    if (window.ResizeObserver) new ResizeObserver(update).observe(track);
    Array.prototype.forEach.call(track.querySelectorAll('img'), function (img) {
      if (!img.complete) img.addEventListener('load', update);
    });
    update();
    return update;
  }

  // The More Episodes / More Workshops rows are static HTML, so they are cued now.
  Array.prototype.forEach.call(document.querySelectorAll('.wpc-episode__row'), function (row) {
    scrollCue(row, 'Scroll sideways for more, or use the arrows');
  });

  // ---------------------------------------------------------------- Live hero
  // Scooter, 27 Nov 2026 (his corrected screenshot): the wordmark stays fixed and ONE line under it
  // types out, backspaces and rotates through the phrases in data-phrases. The first phrase is the
  // line's real text and stays in the DOM (moved off-screen with .wpc-visually-hidden), so screen
  // readers, no-JS and prefers-reduced-motion visitors all get it; the typed copy is aria-hidden.
  // The sizer holds the LONGEST phrase invisibly in the same grid cell, so the Join button and the
  // tiles below never jump as phrases grow and shrink.
  (function heroTyping() {
    var title = document.getElementById('hero-title');
    var line = document.getElementById('hero-line');
    var live = document.getElementById('hero-live');
    var rotor = document.getElementById('hero-rotor');
    var sizer = document.getElementById('hero-sizer');
    if (!title || !line || !live || !rotor) return;
    var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) return; // static line, no typing
    var phrases;
    try { phrases = JSON.parse(title.getAttribute('data-phrases') || '[]'); } catch (e) { phrases = []; }
    phrases = phrases.filter(function (s) { return typeof s === 'string' && s.length; });
    if (!phrases.length) return;
    if (sizer) sizer.textContent = phrases.reduce(function (a, b) { return b.length > a.length ? b : a; }, '');

    var TYPE_MS = 45, ERASE_MS = 22, HOLD_MS = 2200, GAP_MS = 350;
    var i = 0, pos = 0, erasing = false;
    title.setAttribute('data-typing', '');
    line.classList.add('wpc-visually-hidden');
    live.hidden = false;

    function tick() {
      if (document.hidden) { setTimeout(tick, 500); return; } // idle in a background tab
      var phrase = phrases[i];
      if (!erasing) {
        pos += 1;
        rotor.textContent = phrase.slice(0, pos);
        if (pos >= phrase.length) { erasing = true; setTimeout(tick, HOLD_MS); return; }
        setTimeout(tick, TYPE_MS);
      } else {
        pos -= 1;
        rotor.textContent = phrase.slice(0, pos);
        if (pos <= 0) { erasing = false; i = (i + 1) % phrases.length; setTimeout(tick, GAP_MS); return; }
        setTimeout(tick, ERASE_MS);
      }
    }
    tick();
  })();

  // ---------------------------------------------------------------- Homepage tiles
  // Scooter, 27 Nov 2026: six coloured tiles; "Hover shows the description, after a short pause,
  // like the podcast page. On a phone, a tap does the same." and "Hover and tap should just work"
  // (so no instruction line is shown). Each title is a real <button aria-expanded>:
  //   - a mouse resting on a tile for HOVER_MS opens it; leaving closes it again, unless the tile was
  //     clicked open or something inside it has focus (someone typing an ask never loses the box);
  //   - a click or tap toggles it and keeps it open; Enter and Space do the same from the keyboard.
  // Without JavaScript every tile ships open (aria-expanded="true" in the HTML).
  var HOVER_MS = 250;
  var LEAVE_MS = 350;
  function wireTiles() {
    var tiles = Array.prototype.slice.call(document.querySelectorAll('.wpc-tile'));
    if (!tiles.length) return;
    tiles.forEach(function (tile) {
      var btn = tile.querySelector('.wpc-tile__btn');
      if (!btn) return;
      Array.prototype.forEach.call(tile.querySelectorAll('.wpc-rise'), function (el, n) {
        el.style.setProperty('--i', String(n));
      });
      var openTimer = null;
      var closeTimer = null;
      var pinned = false;
      function set(open) {
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) tile.setAttribute('data-open', ''); else tile.removeAttribute('data-open');
      }
      function isOpen() { return btn.getAttribute('aria-expanded') === 'true'; }
      var opening = joinGroup(isOpen, function () {
        clearTimeout(openTimer);
        clearTimeout(closeTimer);
        pinned = false;
        set(false);
      });
      set(false);
      tile.setAttribute('data-js', '');
      tile.addEventListener('pointerenter', function (e) {
        if (e.pointerType !== 'mouse') return;
        clearTimeout(closeTimer);
        if (isOpen()) return;
        openTimer = setTimeout(function () { set(true); }, HOVER_MS);
      });
      tile.addEventListener('pointerleave', function (e) {
        if (e.pointerType !== 'mouse') return;
        clearTimeout(openTimer);
        if (pinned || !isOpen()) return;
        closeTimer = setTimeout(function () {
          if (!pinned && !tile.contains(document.activeElement)) set(false);
        }, LEAVE_MS);
      });
      btn.addEventListener('click', function () {
        clearTimeout(openTimer);
        clearTimeout(closeTimer);
        if (isOpen() && !pinned && tile.matches(':hover')) { pinned = true; return; } // hover opened it; the click keeps it
        pinned = !isOpen();
        if (pinned) opening(btn);
        set(pinned);
      });
      tile.addEventListener('focusin', function () { clearTimeout(closeTimer); });
    });
    // A link to a tile (/#give-and-take, or the FAQ's "Read our history" to /#about) opens it, on
    // arrival, on hashchange, and even on a repeat tap when the address bar already ends in #about.
    function openTileById(id) {
      var target = id && document.getElementById(id);
      if (!target || !target.classList.contains('wpc-tile')) return false;
      var b = target.querySelector('.wpc-tile__btn');
      if (b && b.getAttribute('aria-expanded') !== 'true') b.click();
      target.scrollIntoView({ block: 'start' });
      return true;
    }
    function openFromHash() {
      openTileById((window.location.hash || '').slice(1));
    }
    openFromHash();
    window.addEventListener('hashchange', openFromHash);
    document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href^="#"], a[href^="/#"]') : null;
      if (!a) return;
      var id = (a.getAttribute('href') || '').replace(/^\/?#/, '');
      var target = id && document.getElementById(id);
      if (!target || !target.classList.contains('wpc-tile')) return;
      if (window.location.hash === '#' + id) {
        e.preventDefault();
        openTileById(id);
      }
    });
  }
  wireTiles();

  // ---------------------------------------------------------------- Episodes
  // One list for the /episodes grid, the homepage Podcasts tile and each episode page.
  // episodes.json is the record and always wins; it is sorted newest first by NUMBER (Scooter,
  // 27 Nov 2026: "Order, newest first"), never by row order. /api/podcast-feed adds what the
  // podcast's own RSS feed has published: a record is matched by its feedGuid, else by the guest's
  // name in the feed title, and a released match gains a Spotify link. A feed item with no record
  // shows on its own (title, date, artwork, Spotify) until its record is added. The feed never
  // releases a record that is still coming soon, EXCEPT one marked liveFromFeed (Scooter, 23 Dec
  // 2026, Nadia and David: "use these cards until the episodes go live"): when the feed publishes it,
  // the card stops saying "Coming soon" and links to Spotify. If the feed is down, the site shows the records.
  function norm(s) { return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function matchFeed(record, items) {
    for (var k = 0; k < items.length; k++) if (record.feedGuid && items[k].guid === record.feedGuid) return items[k];
    var names = [record.guest].concat(record.feedNames || []).map(norm).filter(Boolean);
    for (var j = 0; j < items.length; j++) {
      // A trailer is not the episode: it never releases a card that is still coming soon.
      if (record.liveFromFeed && items[j].type === 'trailer') continue;
      var title = ' ' + norm(items[j].title) + ' ';
      if (names.some(function (n) { return title.indexOf(' ' + n + ' ') > -1; })) return items[j];
    }
    return null;
  }
  var episodesPromise = null;
  function loadEpisodes() {
    if (episodesPromise) return episodesPromise;
    var records = fetch('/assets/data/episodes.json').then(function (r) {
      if (!r.ok) throw new Error('episodes ' + r.status);
      return r.json();
    });
    var feed = fetch('/api/podcast-feed').then(function (r) { return r.ok ? r.json() : { items: [] }; })
      .then(function (d) { return (d && d.items) || []; }).catch(function () { return []; });
    episodesPromise = Promise.all([records, feed]).then(function (both) {
      var list = both[0].slice().sort(function (a, b) { return b.number - a.number; });
      var items = both[1];
      var used = {};
      list.forEach(function (ep) {
        var hit = matchFeed(ep, items);
        if (hit) used[hit.guid] = true;
        ep.published = !!(hit && hit.link && !ep.youtube && ep.liveFromFeed);
        ep.listen = hit && hit.link && (ep.youtube || ep.published) ? hit.link : null;
      });
      var feedOnly = items.filter(function (it) { return !used[it.guid] && it.link; });
      return { records: list, feedOnly: feedOnly };
    });
    return episodesPromise;
  }

  // The text under a card's name: the episode's one line, or, on a card still waiting for the feed, the
  // description Scooter wrote for it (23 Dec 2026). Its "Coming soon: " opening goes once published.
  function cardBlurb(ep) {
    var text = ep.line || (ep.liveFromFeed && ep.synopsis) || '';
    return ep.published ? text.replace(/^Coming soon: /, '') : text;
  }

  // "Coming Monday, Nov 30" is written by the build while the date is ahead. Once it has passed and
  // there is still no video, the visitor sees "Coming soon": never a date in the past.
  function soonText(ep) {
    if (!ep.releaseDate) return 'Coming soon';
    var d = new Date(ep.releaseDate + 'T23:59:59-06:00');
    if (isNaN(d) || Date.now() > d.getTime()) return 'Coming soon';
    return 'Coming ' + new Date(ep.releaseDate + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-soon-label]'), function (el) {
    el.textContent = soonText({ releaseDate: el.getAttribute('data-release-date') });
  });

  function initialsTile(name, cls) {
    var div = document.createElement('div');
    div.className = cls + ' wpc-initials';
    div.setAttribute('role', 'img');
    div.setAttribute('aria-label', name + ': headshot to come');
    var span = document.createElement('span');
    span.textContent = String(name || '').split(/\s+/).filter(Boolean).map(function (w) { return w[0]; }).slice(0, 2).join('').toUpperCase();
    var small = document.createElement('small');
    small.textContent = 'Headshot to come';
    div.appendChild(span);
    div.appendChild(small);
    return div;
  }
  function shortDate(iso) {
    var d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago' });
  }
  // ---------------------------------------------------------------- Parallax
  // Transform-only layered scroll motion on any [data-parallax-speed]
  // element, desktop and mobile alike (the scroll event fires on touch
  // scrolling too). Off entirely when the visitor asked for reduced motion.
  (function parallax() {
    var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) return;
    var layers = Array.prototype.slice.call(document.querySelectorAll('[data-parallax-speed]'));
    if (!layers.length) return;
    var ticking = false;
    function apply() {
      var vh = window.innerHeight;
      layers.forEach(function (el) {
        var speed = parseFloat(el.getAttribute('data-parallax-speed')) || 0;
        var rect = el.getBoundingClientRect();
        var progress = (vh - rect.top) / (vh + rect.height); // 0 entering, 1 leaving
        var offset = (progress - 0.5) * speed * vh;
        el.style.transform = 'translateY(' + offset.toFixed(1) + 'px)';
      });
      ticking = false;
    }
    function onScroll() {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(apply);
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    apply();
  })();

  function youtubeEmbed(id) {
    var wrap = document.createElement('div');
    wrap.className = 'wpc-card__player';
    var iframe = document.createElement('iframe');
    iframe.src = 'https://www.youtube-nocookie.com/embed/' + id;
    iframe.title = 'Episode video';
    iframe.loading = 'lazy';
    iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture';
    iframe.allowFullscreen = true;
    wrap.appendChild(iframe);
    return wrap;
  }

  /** Wires a grid of grayscale-to-color expand cards (episodes and winners share this pattern). */
  function wireCardGrid(grid, records, renderDetail) {
    if (!grid) return;
    records.forEach(function (record, i) {
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'wpc-card';
      card.setAttribute('aria-expanded', 'false');
      var detailId = grid.id + '-detail-' + i;
      card.setAttribute('aria-controls', detailId);

      var photo = document.createElement('img');
      photo.className = 'wpc-card__photo';
      photo.src = record.headshot || record.logo;
      photo.alt = record.headshotAlt || record.name || '';
      photo.loading = 'lazy';
      card.appendChild(photo);

      var body = document.createElement('div');
      body.className = 'wpc-card__body';
      body.innerHTML = renderDetail.summary(record);
      card.appendChild(body);

      var detail = document.createElement('div');
      detail.className = 'wpc-card__detail';
      detail.id = detailId;
      renderDetail.expand(detail, record);
      card.appendChild(detail);

      var cardOpening = joinGroup(
        function () { return card.getAttribute('aria-expanded') === 'true'; },
        function () { card.setAttribute('aria-expanded', 'false'); }
      );
      card.addEventListener('click', function () {
        var open = card.getAttribute('aria-expanded') === 'true';
        if (!open) cardOpening(card);
        card.setAttribute('aria-expanded', open ? 'false' : 'true');
      });

      grid.appendChild(card);
    });
  }

  // ---------------------------------------------------------------- The Update:
  // gated multi-step wizard. functions/update.js decides whether the form is on the page at all
  // (the window is the first month of each quarter, see functions/_lib/update-window.mjs) and
  // writes the real next-open date into the closed notice. So when the form arrived, it is open
  // (or a *.pages.dev preview): show it and drive the step/progress-bar UI. No dates live here.
  (function updateWindow() {
    var countdownEl = document.getElementById('update-countdown');
    var formWrap = document.getElementById('update-form-wrap');
    if (!countdownEl || !formWrap) return;
    countdownEl.hidden = true;
    formWrap.hidden = false;
    wireUpdateSteps(formWrap);
  })();

  function wireUpdateSteps(formWrap) {
    var steps = Array.prototype.slice.call(formWrap.querySelectorAll('.wpc-steps__step'));
    if (!steps.length) return;
    var back = document.getElementById('update-back');
    var next = document.getElementById('update-next');
    var submit = document.getElementById('update-submit');
    var bar = document.getElementById('update-progress');
    var label = document.getElementById('update-step-label');
    var current = 0;

    function show(i) {
      steps.forEach(function (s, idx) { s.hidden = idx !== i; });
      back.hidden = i === 0;
      var last = i === steps.length - 1;
      next.hidden = last;
      submit.hidden = !last;
      if (bar) bar.style.width = Math.round(((i + 1) / steps.length) * 100) + '%';
      if (label) label.textContent = 'Step ' + (i + 1) + ' of ' + steps.length + ' · Takes 3 minutes';
    }

    next.addEventListener('click', function () {
      if (current < steps.length - 1) { current += 1; show(current); }
    });
    back.addEventListener('click', function () {
      if (current > 0) { current -= 1; show(current); }
    });
    show(current);
  }

  // Upcoming workshops: hidden unless /api/workshops reports a real future
  // Luma event. Fails closed - any error leaves it hidden.
  var upcomingSection = document.getElementById('workshops-upcoming');
  if (upcomingSection) {
    var emptyMsg = document.getElementById('workshops-empty');
    fetch('/api/workshops').then(function (r) { return r.json(); }).then(function (data) {
      if (data && data.hasUpcoming) {
        upcomingSection.hidden = false;
        if (emptyMsg) emptyMsg.hidden = true;
      }
    }).catch(function () {});
  }

  // Past workshops link out to their own generated /workshops/<slug> page,
  // same pattern as the episode grid below - flyer left, recording right,
  // the rest of the workshops in a row underneath (Scooter: "list the
  // workshops the same way as the podcast episodes").
  var workshopGrid = document.getElementById('workshop-grid');
  if (workshopGrid) {
    fetch('assets/data/workshops.json').then(function (r) { return r.json(); }).then(function (workshops) {
      workshops.forEach(function (w) {
        var card = document.createElement('a');
        card.className = 'wpc-card';
        card.href = '/workshops/' + w.slug + '/';

        var photo = document.createElement('img');
        photo.className = 'wpc-card__photo';
        photo.src = w.flyer;
        photo.alt = w.flyerAlt || w.title;
        photo.loading = 'lazy';
        card.appendChild(photo);

        var body = document.createElement('div');
        body.className = 'wpc-card__body';
        var name = document.createElement('h3');
        name.className = 'wpc-card__name';
        name.textContent = w.title;
        body.appendChild(name);
        card.appendChild(body);

        workshopGrid.appendChild(card);
      });
    });
  }

  var heroPhoto = document.getElementById('hero-photo');
  // A photo put in through the site words editor arrives already set (data-loaded); it wins.
  if (heroPhoto && !heroPhoto.hasAttribute('data-loaded')) {
    fetch('assets/data/hero.json').then(function (r) { return r.json(); }).then(function (hero) {
      if (!hero || !hero.photo) return; // stays hidden - no empty placeholder ships
      heroPhoto.src = hero.photo;
      heroPhoto.alt = hero.alt || '';
      heroPhoto.setAttribute('data-loaded', '');
    }).catch(function () {});
  }

  // The episode grid on /episodes links out to each guest's own page (/episodes/<slug>, generated
  // at build time). A feed-only release links to the episode on Spotify until its record is added.
  var episodeGrid = document.getElementById('episode-grid');
  if (episodeGrid) {
    loadEpisodes().then(function (data) {
      data.feedOnly.forEach(function (it) {
        var card = document.createElement('a');
        card.className = 'wpc-card';
        card.href = it.link;
        card.target = '_blank';
        card.rel = 'noopener';
        if (it.image) {
          var art = document.createElement('img');
          art.className = 'wpc-card__photo';
          art.src = it.image;
          art.alt = '';
          art.loading = 'lazy';
          card.appendChild(art);
        }
        var body = document.createElement('div');
        body.className = 'wpc-card__body';
        var num = document.createElement('p');
        num.className = 'wpc-card__number';
        num.textContent = 'New' + (it.date ? ' · ' + shortDate(it.date) : '');
        var name = document.createElement('h3');
        name.className = 'wpc-card__name';
        name.textContent = it.title;
        var listen = document.createElement('p');
        listen.className = 'wpc-card__listen';
        listen.textContent = 'Listen on Spotify';
        body.appendChild(num);
        body.appendChild(name);
        body.appendChild(listen);
        card.appendChild(body);
        episodeGrid.appendChild(card);
      });
      data.records.forEach(function (ep) {
        var card = document.createElement('a');
        card.className = 'wpc-card';
        card.href = '/episodes/' + ep.slug + '/';

        if (ep.headshot) {
          var photo = document.createElement('img');
          photo.className = 'wpc-card__photo';
          photo.src = '/' + ep.headshot;
          photo.alt = ep.headshotAlt || ep.guest;
          photo.loading = 'lazy';
          card.appendChild(photo);
        } else {
          card.appendChild(initialsTile(ep.guest, 'wpc-card__photo'));
        }

        var body = document.createElement('div');
        body.className = 'wpc-card__body';
        var num = document.createElement('p');
        num.className = 'wpc-card__number';
        num.textContent = 'Episode ' + ep.number + (ep.youtube || ep.published ? '' : ' · ' + soonText(ep));
        var name = document.createElement('h3');
        name.className = 'wpc-card__name';
        name.textContent = ep.guest;
        body.appendChild(num);
        body.appendChild(name);
        if (cardBlurb(ep)) {
          var line = document.createElement('p');
          line.className = 'wpc-card__line';
          line.textContent = cardBlurb(ep);
          body.appendChild(line);
        }
        if (ep.published) {
          var out = document.createElement('p');
          out.className = 'wpc-card__listen';
          out.textContent = 'Listen on Spotify';
          body.appendChild(out);
        }
        card.appendChild(body);

        episodeGrid.appendChild(card);
      });
    }).catch(function () {
      var p = document.createElement('p');
      p.className = 'wpc-placeholder--empty';
      p.textContent = 'The episodes could not be loaded just now. Reload the page, or watch them on YouTube.';
      episodeGrid.appendChild(p);
    });
  }

  // Each episode page: a "Listen on Spotify" link once the podcast feed carries that released episode.
  // A liveFromFeed card that the feed has now published also loses its "Coming soon" labels, here and
  // in the "More episodes" row (data-soon-for names the episode each label belongs to).
  var listenSlot = document.querySelector('.wpc-episode__listen');
  if (listenSlot) {
    loadEpisodes().then(function (data) {
      data.records.forEach(function (r) {
        if (!r.published) return;
        Array.prototype.forEach.call(document.querySelectorAll('[data-soon-for="' + r.slug + '"]'), function (el) { el.remove(); });
      });
      var guest = listenSlot.getAttribute('data-guest');
      var ep = data.records.filter(function (r) { return r.guest === guest; })[0];
      if (!ep || !ep.listen) return;
      var a = document.createElement('a');
      a.href = ep.listen;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = 'Listen on Spotify';
      listenSlot.appendChild(a);
      listenSlot.hidden = false;
    }).catch(function () {});
  }

  // Homepage Podcasts tile: the three newest, each linking to its own page.
  var tileEpisodes = document.getElementById('tile-episodes');
  if (tileEpisodes) {
    loadEpisodes().then(function (data) {
      var rows = data.feedOnly.map(function (it) {
        return { href: it.link, external: true, title: it.title, sub: 'New' + (it.date ? ' · ' + shortDate(it.date) : '') + ' · Listen on Spotify' };
      }).concat(data.records.map(function (ep) {
        return { href: '/episodes/' + ep.slug + '/', title: 'Episode ' + ep.number + ': ' + ep.guest, sub: ep.youtube ? (ep.line || 'Watch the episode') : ep.published ? 'Listen on Spotify' : soonText(ep), soon: !ep.youtube && !ep.published };
      })).slice(0, 3);
      tileEpisodes.textContent = '';
      rows.forEach(function (row) {
        var li = document.createElement('li');
        if (row.soon) li.setAttribute('data-soon', '');
        var a = document.createElement('a');
        a.href = row.href;
        if (row.external) { a.target = '_blank'; a.rel = 'noopener'; }
        var t = document.createElement('span');
        t.className = 'wpc-tile__item-title';
        t.textContent = row.title;
        var sub = document.createElement('span');
        sub.className = 'wpc-tile__item-sub';
        sub.textContent = row.sub;
        a.appendChild(t);
        a.appendChild(sub);
        li.appendChild(a);
        tileEpisodes.appendChild(li);
      });
    }).catch(function () {
      tileEpisodes.innerHTML = '<li class="wpc-tile__note">The latest episodes could not be loaded. <a href="/episodes">See every episode</a>.</li>';
    });
  }

  // Homepage Workshops tile: upcoming Luma events (title, date, registration link) from
  // /api/workshops. None, or the feed unreadable: "Coming soon" and the Luma calendar link.
  var tileUpcoming = document.getElementById('tile-upcoming');
  if (tileUpcoming) {
    var CAL = 'https://luma.com/westpeekcommunity';
    var showNone = function (calendar) {
      tileUpcoming.textContent = '';
      var li = document.createElement('li');
      li.className = 'wpc-tile__note';
      li.appendChild(document.createTextNode('Coming soon. '));
      var a = document.createElement('a');
      a.href = calendar || CAL;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = 'Follow the Luma calendar';
      li.appendChild(a);
      li.appendChild(document.createTextNode(' to hear first.'));
      tileUpcoming.appendChild(li);
    };
    fetch('/api/workshops').then(function (r) { return r.json(); }).then(function (data) {
      var list = (data && data.ok && data.upcoming) || [];
      if (!list.length) { showNone(data && data.calendar); return; }
      tileUpcoming.textContent = '';
      list.slice(0, 3).forEach(function (ev) {
        var li = document.createElement('li');
        var a = document.createElement('a');
        a.href = ev.url || (data.calendar || CAL);
        a.target = '_blank';
        a.rel = 'noopener';
        var t = document.createElement('span');
        t.className = 'wpc-tile__item-title';
        t.textContent = ev.title || 'Workshop';
        var sub = document.createElement('span');
        sub.className = 'wpc-tile__item-sub';
        var when = new Date(ev.start);
        sub.textContent = when.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/Chicago' }) + ', ' +
          when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' }) + ' CT · Register';
        a.appendChild(t);
        a.appendChild(sub);
        li.appendChild(a);
        tileUpcoming.appendChild(li);
      });
    }).catch(function () { showNone(); });
  }

  // ---------------------------------------------------------------- Homepage sign-up (1 Dec 2026)
  // "if someone picks student, ask for their college or university": the college box shows, and is
  // required, only while Student is picked. Without JavaScript it stays visible and optional.
  Array.prototype.forEach.call(document.querySelectorAll('select[data-student-toggle]'), function (select) {
    var field = document.getElementById(select.getAttribute('data-student-toggle'));
    var input = field && field.querySelector('input');
    if (!field || !input) return;
    function sync() {
      var student = select.value === 'Student';
      field.hidden = !student;
      input.required = student;
      if (!student) input.value = '';
    }
    select.addEventListener('change', sync);
    sync();
  });

  // "The Join button should read 'Join the other X community members' with a live count that goes up
  // every time someone joins. Use the real number." /api/member-count is Network OS's own count of the
  // network list (60-second cache). Until it answers, or if it cannot, the button reads "Join West
  // Peek": never a made-up number.
  // On a BRANCH preview with no count (the preview not yet linked to Network OS), a marked
  // "Preview only" line under the button says why it reads "Join West Peek", so the preview never
  // looks like the ask was missed. The live site and the project's own alias never show it.
  var countHost = window.location.hostname;
  var countPreview = /^localhost$|^127\.0\.0\.1$/.test(countHost) || (/\.pages\.dev$/.test(countHost) && countHost.split('.').length >= 4);
  function countPreviewNote(btn) {
    if (!countPreview || btn.getAttribute('data-count-note')) return;
    btn.setAttribute('data-count-note', 'shown');
    var p = document.createElement('p');
    p.className = 'small wpc-placeholder-line wpc-count-note';
    if (btn.classList.contains('wpc-signup__join')) p.className += ' wpc-signup__wide';
    p.textContent = 'Preview only: this button reads "Join the other X community members" with the real count from Network OS once this preview is linked to it. The live site never shows this note.';
    btn.parentNode.insertBefore(p, btn.nextSibling);
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-member-count]'), function (btn) {
    fetch('/api/member-count', { headers: { accept: 'application/json' } }).then(function (r) {
      return r.ok ? r.json() : null;
    }).then(function (d) {
      var n = d && d.ok ? d.count : null;
      if (typeof n !== 'number' || !isFinite(n) || n < 1 || Math.floor(n) !== n) { countPreviewNote(btn); return; }
      btn.textContent = 'Join the other ' + n.toLocaleString('en-US') + ' community members';
      btn.setAttribute('data-count', String(n));
    }).catch(function () { countPreviewNote(btn); });
  });

  // ---------------------------------------------------------------- the 6-digit email code
  // "Email me a code" sends a 6-digit code to the address typed (/api/email-code); the form then
  // needs that code to send (Scooter, 28 Nov 2026: "Verified email: yes, by a 6-digit email code. Use
  // it for Give and Take and the newsletter box"). Give and Take forms always ask for it; a form made
  // in Network OS asks only while its newsletter box is ticked (the box starts unticked).
  var CODE_WORDS = {
    invalid_email: 'Type your email address above first, then press the button.',
    code_rate_limited: 'We have sent this address several codes in the last hour. Use the newest one, or try again later.',
    code_not_emailed: 'We could not email a code just now. Try again in a minute.',
    give_take_closed: 'Give & Take is opening soon. Nothing was sent.',
    code_unavailable: 'We could not send a code just now. Try again in a minute.',
    bot_check_failed: 'We could not check this browser just now. Reload the page and press the button again.',
    bot_check_unavailable: 'We could not send a code just now. Try again in a minute.',
    bot_check_not_configured: 'We could not send a code just now. Email os@joinwestpeek.com and we will help.'
  };
  Array.prototype.forEach.call(document.querySelectorAll('[data-email-code-send]'), function (btn) {
    var box = btn.closest('[data-email-code]');
    var form = btn.closest('form');
    var say = box && box.querySelector('[data-email-code-status]');
    var input = box && box.querySelector('input[name="email_code"]');
    var type = form && form.querySelector('input[name="lead_type"]');
    var purpose = type && /^give_and_take_/.test(type.value) ? 'give_take' : 'form';
    var news = form && form.querySelector('[data-newsletter-box]');
    if (news && box) {
      var sync = function () {
        box.hidden = !news.checked;
        if (input) { input.required = news.checked; if (!news.checked) input.value = ''; }
      };
      news.addEventListener('change', sync);
      sync();
    }
    btn.addEventListener('click', function () {
      var emailField = form && form.querySelector('input[name="email"]');
      var email = emailField ? emailField.value.trim() : '';
      if (!email || (emailField.checkValidity && !emailField.checkValidity())) {
        if (say) say.textContent = CODE_WORDS.invalid_email;
        if (emailField) emailField.focus();
        return;
      }
      btn.disabled = true;
      if (say) say.textContent = 'Sending your code…';
      // The same bot check as the form itself (forms.js gives this form's widget a fresh token).
      var token = form && typeof form.westpeekBotToken === 'function' ? form.westpeekBotToken() : Promise.resolve('');
      token
        .then(function (t) { return fetch('/api/email-code', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ email: email, purpose: purpose, 'cf-turnstile-response': t || '' }) }); })
        .then(function (r) { return r.json().catch(function () { return null; }).then(function (b) { return { ok: r.ok, b: b }; }); })
        .then(function (res) {
          if (res.ok && res.b && res.b.ok) {
            if (say) say.textContent = 'We emailed a 6-digit code to ' + email + '. Type it here. It works for ' + (res.b.minutes || 15) + ' minutes.';
            btn.textContent = 'Email me a new code';
            if (input) input.focus();
          } else if (say) {
            say.textContent = CODE_WORDS[res.b && res.b.error] || CODE_WORDS.code_not_emailed;
          }
        })
        .catch(function () { if (say) say.textContent = CODE_WORDS.code_not_emailed; })
        .then(function () { btn.disabled = false; });
    });
  });

  // ---------------------------------------------------------------- Give and Take board
  // /give-and-take: approved asks from /api/give-take/board (words only; never a name, email or
  // avatar). "I can help with this" moves the ONE offer form under that ask and fills ask_id.
  var board = document.getElementById('gt-board');
  if (board) {
    var offer = document.getElementById('gt-offer');
    var offerAsk = document.getElementById('gt-offer-ask');
    var offerQuote = document.getElementById('gt-offer-quote');
    var cancel = document.getElementById('gt-offer-cancel');
    var opener = null;
    var note = function (text) {
      board.textContent = '';
      var li = document.createElement('li');
      li.className = 'wpc-tile__note';
      li.textContent = text;
      board.appendChild(li);
    };
    var closeOffer = function () {
      if (!offer) return;
      offer.hidden = true;
      if (opener) { opener.setAttribute('aria-expanded', 'false'); opener.focus(); }
      opener = null;
    };
    if (cancel) cancel.addEventListener('click', closeOffer);
    fetch('/api/give-take/board', { cache: 'no-store' }).then(function (r) {
      return r.json().then(function (d) { return { ok: r.ok, d: d }; });
    }).then(function (res) {
      if (!res.ok || !res.d || !res.d.ok) { note('The board could not be loaded just now. Try again in a minute; you can still send an ask above.'); return; }
      var asks = res.d.asks || [];
      if (!asks.length) { note('No asks on the board yet. Be the first: ask above.'); return; }
      board.textContent = '';
      asks.forEach(function (a) {
        var li = document.createElement('li');
        li.className = 'wpc-board__item';
        var text = document.createElement('p');
        text.className = 'wpc-board__ask';
        text.textContent = a.ask;
        li.appendChild(text);
        var meta = document.createElement('p');
        meta.className = 'wpc-board__meta';
        meta.textContent = (a.help ? a.help + ' · ' : '') + 'On the board since ' + shortDate(a.approved + 'T12:00:00Z');
        li.appendChild(meta);
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'wpc-btn';
        btn.textContent = 'I can help with this';
        btn.setAttribute('aria-expanded', 'false');
        btn.setAttribute('aria-controls', 'gt-offer');
        btn.addEventListener('click', function () {
          if (!offer) return;
          if (opener === btn && !offer.hidden) { closeOffer(); return; }
          if (opener) opener.setAttribute('aria-expanded', 'false');
          li.appendChild(offer);
          offerAsk.value = a.id;
          offerQuote.textContent = a.ask;
          offer.hidden = false;
          opener = btn;
          btn.setAttribute('aria-expanded', 'true');
          var first = offer.querySelector('textarea');
          if (first) first.focus();
        });
        li.appendChild(btn);
        board.appendChild(li);
      });
    }).catch(function () { note('The board could not be loaded just now. Try again in a minute; you can still send an ask above.'); });
  }
  // Winners, newest first by the month they won ("October 2026"), never by row order.
  var MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  function winKey(w) {
    var parts = String((w && w.winDate) || '').trim().toLowerCase().split(/\s+/);
    var m = MONTHS.indexOf(parts[0]);
    var y = parseInt(parts[1], 10);
    return (isNaN(y) || m < 0) ? -1 : y * 12 + m;
  }
  function loadWinners() {
    return fetch('/assets/data/winners.json').then(function (r) {
      if (!r.ok) throw new Error('winners ' + r.status);
      return r.json();
    }).then(function (list) {
      return (Array.isArray(list) ? list : []).slice().sort(function (a, b) { return winKey(b) - winKey(a); });
    });
  }

  // Homepage Pitch Competitions tile: the four newest winners, each with their photo.
  var tileWinners = document.getElementById('tile-winners');
  if (tileWinners) {
    loadWinners().then(function (winners) {
      tileWinners.textContent = '';
      if (!winners.length) {
        var none = document.createElement('li');
        none.className = 'wpc-tile__note';
        none.textContent = 'Winners show here after each pitch competition.';
        tileWinners.appendChild(none);
        return;
      }
      winners.slice(0, 4).forEach(function (w) {
        var li = document.createElement('li');
        li.className = 'wpc-winner';
        if (w.headshot) {
          var img = document.createElement('img');
          img.src = '/' + String(w.headshot).replace(/^\//, '');
          img.alt = w.headshotAlt || w.founder || '';
          img.loading = 'lazy';
          img.width = 400; img.height = 600;
          li.appendChild(img);
        }
        var text = document.createElement('div');
        text.className = 'wpc-winner__text';
        var name = document.createElement('span');
        name.className = 'wpc-winner__name';
        name.textContent = w.founder || w.company || '';
        var sub = document.createElement('span');
        sub.className = 'wpc-winner__sub';
        sub.textContent = [w.company, w.winDate].filter(Boolean).join(' \u00b7 ');
        text.appendChild(name);
        text.appendChild(sub);
        li.appendChild(text);
        tileWinners.appendChild(li);
      });
    }).catch(function () {
      tileWinners.textContent = '';
      var li = document.createElement('li');
      li.className = 'wpc-tile__note';
      li.innerHTML = 'The winners could not be loaded just now. <a href="/pitch">See every winner on the pitch page</a>.';
      tileWinners.appendChild(li);
    });
  }

  // FAQs tile (after Workshops). The questions and answers are Scooter's to send; they live in
  // assets/data/faqs.json ([{ "q": "...", "a": "..." }]). With none yet, the live site does not show
  // the tile at all; a preview (pages.dev, localhost) shows it with a marked "to come" note so its
  // place and style can be reviewed. Never an invented question.
  var faqTile = document.getElementById('faqs');
  var faqInner = document.getElementById('tile-faq-inner');
  if (faqTile && faqInner) {
    // A BRANCH preview (<branch>.west-peek-community.pages.dev) or a local run only. The project's own
    // alias west-peek-community.pages.dev serves the live site, so it hides the tile like joinwestpeek.com.
    var hn = window.location.hostname;
    var isPreviewHost = /^localhost$|^127\.0\.0\.1$/.test(hn) || (/\.pages\.dev$/.test(hn) && hn.split('.').length >= 4);
    fetch('/assets/data/faqs.json').then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; }).then(function (faqs) {
      faqs = (Array.isArray(faqs) ? faqs : []).filter(function (f) { return f && f.q && f.a; });
      if (!faqs.length && !isPreviewHost) return;
      if (!faqs.length) {
        var p = document.createElement('p');
        p.className = 'wpc-rise wpc-placeholder-line';
        p.textContent = 'Preview only: the questions and answers go here once Scooter sends them. The live site hides this section until then.';
        faqInner.appendChild(p);
      } else {
        var dl = document.createElement('dl');
        dl.className = 'wpc-faq';
        faqs.forEach(function (f) {
          var row = document.createElement('div');
          row.className = 'wpc-rise';
          var dt = document.createElement('dt');
          dt.textContent = f.q;
          var dd = document.createElement('dd');
          dd.textContent = f.a;
          // One link may follow the answer, his words for its label (Who runs West Peek?: "Read our history").
          if (f.link && f.link.label && /^\/[^/]/.test(String(f.link.href || ''))) {
            var a = document.createElement('a');
            a.href = f.link.href;
            a.textContent = f.link.label;
            dd.appendChild(document.createTextNode(' '));
            dd.appendChild(a);
            dd.appendChild(document.createTextNode('.'));
          }
          row.appendChild(dt);
          row.appendChild(dd);
          dl.appendChild(row);
        });
        faqInner.appendChild(dl);
      }
      Array.prototype.forEach.call(faqInner.querySelectorAll('.wpc-rise'), function (el, n) { el.style.setProperty('--i', String(n)); });
      faqTile.hidden = false;
    });
  }

  var winnerGrid = document.getElementById('winner-grid');
  if (winnerGrid) {
    // The grid fills after the page loads, so the browser applies /pitch#winners ("See past
    // winners") while the page is still too short to scroll. Scroll again once the rows are in.
    var showWinners = function () {
      if (window.location.hash === '#winners') document.getElementById('winners').scrollIntoView({ block: 'start' });
    };
    loadWinners().then(function (winners) {
      if (!winners.length) {
        var empty = document.createElement('div');
        empty.className = 'wpc-placeholder--empty';
        empty.textContent = 'Past winners will appear here once the first pitch competition records a result.';
        winnerGrid.replaceWith(empty);
        showWinners();
        return;
      }
      wireCardGrid(winnerGrid, winners, {
        summary: function (w) {
          return '<p class="wpc-card__number">' + w.winDate + '</p><h3 class="wpc-card__name">' + w.company + '</h3>';
        },
        expand: function (detail, w) {
          var p = document.createElement('p');
          p.textContent = w.description;
          detail.appendChild(p);
        }
      });
      showWinners();
    }).catch(function () {
      winnerGrid.textContent = 'The winners could not be loaded just now. Try again in a minute.';
      showWinners();
    });
  }

  var historyList = document.getElementById('history-list');
  if (historyList) {
    fetch('assets/data/history-events.json').then(function (r) { return r.json(); }).then(function (events) {
      events.forEach(function (ev, i) {
        var item = document.createElement('div');
        item.className = 'wpc-history-item';

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'wpc-history-item__toggle';
        btn.setAttribute('aria-expanded', 'false');
        var bodyId = 'history-body-' + i;
        btn.setAttribute('aria-controls', bodyId);

        var thumb = document.createElement('img');
        thumb.className = 'wpc-history-item__thumb';
        thumb.src = ev.flyer;
        thumb.alt = '';
        thumb.loading = 'lazy';
        var label = document.createElement('span');
        var nameEl = document.createElement('span');
        nameEl.className = 'wpc-history-item__name';
        nameEl.textContent = ev.name;
        var datesEl = document.createElement('span');
        datesEl.className = 'wpc-history-item__dates';
        datesEl.textContent = ev.dateRange;
        label.appendChild(nameEl);
        label.appendChild(datesEl);
        var chevron = document.createElement('span');
        chevron.className = 'wpc-history-item__chevron';
        chevron.setAttribute('aria-hidden', 'true');
        btn.appendChild(thumb);
        btn.appendChild(label);
        btn.appendChild(chevron);

        var cue = null;
        var opening = joinGroup(function () { return item.hasAttribute('data-open'); }, function () {
          item.removeAttribute('data-open');
          btn.setAttribute('aria-expanded', 'false');
        });
        btn.addEventListener('click', function () {
          var open = item.hasAttribute('data-open');
          if (open) { item.removeAttribute('data-open'); btn.setAttribute('aria-expanded', 'false'); }
          else {
            opening(btn);
            item.setAttribute('data-open', '');
            btn.setAttribute('aria-expanded', 'true');
            // The carousel was display:none until now; measure it once it is visible.
            if (cue) cue();
          }
        });

        var body = document.createElement('div');
        body.className = 'wpc-history-item__body';
        body.id = bodyId;

        var p = document.createElement('p');
        p.textContent = ev.description;
        body.appendChild(p);

        var carousel = document.createElement('div');
        carousel.className = 'wpc-flyer-carousel';
        (ev.photos || [{ src: ev.flyer, name: null }]).forEach(function (photo) {
          var fig = document.createElement('figure');
          fig.className = 'wpc-flyer-carousel__item';
          var img = document.createElement('img');
          img.src = photo.src;
          img.alt = photo.name ? (photo.name + ', ' + ev.name) : (ev.name + ' flyer');
          img.loading = 'lazy';
          fig.appendChild(img);
          if (photo.name) {
            var cap = document.createElement('figcaption');
            cap.textContent = photo.name;
            fig.appendChild(cap);
          }
          carousel.appendChild(fig);
        });
        body.appendChild(carousel);
        var flyerCount = (ev.photos || [ev.flyer]).length;
        cue = scrollCue(carousel, flyerCount === 1 ? '1 flyer' : flyerCount + ' flyers - scroll sideways or use the arrows');

        item.appendChild(btn);
        item.appendChild(body);
        historyList.appendChild(item);
      });
    }).catch(function () {
      historyList.textContent = 'The flyers could not be loaded just now. Try again in a minute.';
    });
  }
})();
