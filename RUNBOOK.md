# RUNBOOK — join-west-peek-main

Read this before changing anything. It is the file an AI employee (Porter in West Peek OS,
Danielle in Boss OS) reads at plan time; keep the paths and scripts named here current.

## What this repo is
Three static sites, one repo, three Cloudflare Pages projects that each build from `main` on push:

| Site | Source | Build | Domain |
|---|---|---|---|
| West Peek Ventures | `sites/ventures/` | `npm run build:ventures` → `dist/ventures` | westpeek.ventures (alias ventures.joinwestpeek.com) |
| West Peek Productions (agency) | `sites/productions/` | `npm run build:productions` → `dist/productions` | westpeekproductions.com |
| West Peek Community | `sites/community/` | `npm run build:community` → `dist/community` | joinwestpeek.com |

`shared/assets/` is copied into every site's `dist/<site>/assets/`. `dist/` is committed; rebuild
before committing so it never drifts from `sites/`. Forms POST to `/api/lead`
(`functions/api/lead.js`).

**Community and ventures forms add the person to the master network sheet. Productions forms do
not** — Sequoia, 22 Sep 2026: *"the productions website forms should not go to the network tab -
those are clients who should go to scooter."* The three sites share one handler, so the decision is
made from the REQUEST HOSTNAME (`siteForHost` / `writesToSheet` in `functions/api/lead.js`), never
from an attribute a new page could forget; an unrecognised host does not write. `functions/api/lead.js` emails Scooter always, and for community and ventures
also posts the submission to the West Peek Network OS intake door, which appends or updates a row on
the `contacts` tab. The email is still what the visitor's success means: if the sheet write fails the
visitor is not punished for it, but the failure is never silent — the response carries a `sheet`
field (`ok` / `failed` / `not_configured` / `skipped`), the failure is logged with the form and host,
and Network OS's `/api/health` reports the door's readiness under `siteFormIntake`. Which forms go
where is declared in `shared/forms-register.json` and enforced by rule FORM-10.

## The 2027 goal wall (joinwestpeek.com/nye)

`sites/community/nye.{html,css,js}`, saved through
`functions/api/nye-goal.js` to Network OS (`goals_2027` and the member's contact row; never the sheet door of
`/api/lead`, so no partner email). Scooter's references: the demo
https://files.instinct.com/uo4sajpg8wuc-west-peek-2027-goals-demo as updated by his email of 24 Dec 2026, and for the
next version https://files.instinct.com/8e7i6uqsgr9x-what-happens-after-you-share-a ("for how it works, not for how it
looks"; open it in a real browser, a plain fetch is empty). Both demos render inside a frame.
His words pinned by `first-run`: the privacy line under the forms, "Learn more about West Peek" going to `/about`
(underlined at rest, ringed on keyboard focus), the one-line description under it, and his "How this works" letter.

- **Look** (Scooter, 25 Dec 2026, evening; replaces the main-site restyle): the live page's own look, the goal
  wall as the demo's taped sticky notes, and the demo's wording on the page, form and pop-ups. The letter stays.
- **Two questions** (Scooter, 27 Dec 2026): "What do you want to accomplish in 2027?" and, directly under it,
  "What specifically do you need help with most to accomplish that goal?" (required, 180 characters, no contact
  details or links). The old step-2 question about moving the goal forward is gone.
- **Who sees the need** (Scooter, 27 Dec 2026): everyone, whether or not the introductions box is ticked. The form
  sends a hidden `need_public`; Network OS shows a need only where that marker was saved, or where the goal ticked
  introductions (what the older form promised). An older goal without either shows the goal alone.
- **One line each** (Scooter, 27 Dec 2026): each form carries one short privacy line at most; the rest is in the
  closed "Questions" fold-outs at the foot of the page.
- **Flow**: everyone starts with the form (no helper-only link). After a goal a pop-up shows their card with "Tell us
  more about your goal" and, if open to helping, "Or see who you can help". Step 1 is taps only (what would help most;
  how they could help), step 2 the questions and links. All optional.
- **Crowds (28 Dec 2026):** the live wall is kept at the edge: at most 45 seconds old while people are visiting, up to 2 minutes
  for the first visitor after a quiet spell. Google Sheets allows few reads a minute, and 12 visitors at once got 5 errors.
  If a read fails, the last good wall shows for up to 15 minutes. A goal hidden or removed can linger that long. Previews always read fresh.
- **Retries (28 Dec 2026):** the same goal sent twice keeps one id, so a slow save never puts it on the wall twice. The site waits 20 seconds for a save.
  The form keeps one random `goal_key` in `sessionStorage` until the goal is saved; it goes into the id, so the words and
  an email are not enough to rebuild a guest's reference. The answer carries the saved row's own `wall_status`.
- **Test goals (Scooter, 28 Dec 2026):** a goal that is only the word TEST, or opens with `TEST` in capitals, is saved
  marked test, like a TEST name, and is never public. Nothing else in the words is matched. A branch preview alone
  does not mark a goal test: a real person's goal sent from a preview is saved to the live Network OS but held, off
  the wall. A goal marked TEST only by its words, sent from a preview, is kept on the live list marked test and is
  never public; to keep a preview test off the live list, put TEST in the name or use an example.com address.
- **Who can you help**: the "I want to help [anyone]" filter and every goal on the wall, never your own.
- **Introductions and offers (Scooter, 28 Dec 2026, replaces 27 Dec's "every goal takes offers"):** a goal whose sender
  did not tick introductions (or saved before that answer was sent) shows its goal and need with no "Offer help" button,
  and Network OS refuses an offer on it (`not_open`). Offers already saved are kept.
  Every card shows its need before any tap, and the intro note sits under the button (Scooter, 29 Dec 2026).
  An open goal's card says "Offer help"; that turns it into "I can help", one tap: the sender is named by their goal's reference and email,
  Network OS takes the rest from that record and flags it, with the need, on the partner's goals sheet. The offer
  says one line when sent and one line when it fails, whatever the cause (no address). The partner makes every introduction by hand and
  marks it Matched. No offer approval, no message to the owner, no offer or match totals, no automated intro emails.
- **Coming back**: the reference, email, first name and goal are kept in the browser only (`localStorage` `wp-nye-me`);
  "Not you? Add your own goal" clears it. A new device fills the form again.
  A remembered guest is never asked to "Add your goal" again: the top button becomes "See who you can help" for a
  guest open to helping and is gone otherwise; "Tell us more about your goal" stays under the form's place until
  the second step is saved (skipping or closing the pop-up keeps it).
- The new steps and offers show on the live page only once the wall read carries `helping: true`, so they cannot ship
  ahead of the Network OS side. Contract: the header of `functions/_lib/network-os.mjs`.

Proof: `npm run test:nye-goal`; `node scripts/nye_first_run.mjs --url <preview>` (also run by
`npm run first-run`: a real browser; a TEST goal and its details on branch previews and localhost only). An
end-to-end preview needs `npm run network-os:link-preview` pointed at the Network OS branch preview.
The form caps goals per address a day (`QUOTA` in `workers/forms-mailer`); once repeat runs of first-run have used the cap, a branch that leaves
the goal's save path alone reports the TEST goal NOT TESTED (never passed), and a branch that changes it still fails.

## Standing rules (owners' decisions, dated)
- **No navigation between the three properties** (Scooter, 20 Sep 2026). Ventures pages may not link
  to joinwestpeek.com, westpeekproductions.com or westpeek.live; `dilution.joinwestpeek.com` is the
  one allowed sister host. Structured data (JSON-LD) may still reference the family — it is not
  navigation. Guard: `npm run validate:ventures-isolation`.
- **Every site's forms are bot-checked and capped on the server** (her ruling 23 Nov 2026, "Option B";
  the owner's 15 Nov rule that an unchecked inquiry is still delivered stays). `functions/api/lead.js`,
  on all three hosts:
  - a POST with a missing or foreign `Origin`/`Referer` is dropped (200 `sheet:"skipped"`, no email, no row);
  - **Turnstile keys unset on the project (or Cloudflare's public TEST secret on a real host) → refused**
    503 `bot_check_not_configured` (NAMED STOP `TURNSTILE_KEYS_MISSING` in the log) and the alarm fires;
  - a token siteverify rejects (forged, spent, or solved on another site's hostname) → refused 400
    `bot_check_failed`, nothing sent, no row; siteverify is called with THIS project's own secret;
  - a passing token → the **checked lane**: the deck PDF is read (real bytes start `%PDF-`, at most
    10 MB, filename cleaned) and attached;
  - no token, or siteverify unreachable/erroring → the **unchecked lane**: delivered, but any file is
    never read or attached (`deck:"not_attached"`, the email and the thank-you panel say so);
  - **the page never uploads a deck without a token** (forms.js): the first press sends nothing and says
    so; the next press asks for the check again and, still with no token, sends the words without the
    PDF (field `deck_file_left_out` in the lead email) and tells the sender to email it. An empty,
    non-PDF or over-10 MB file is taken off when picked;
  - **daily caps** (America/Chicago day) in the forms-mailer Worker's existing KV (`ALARMS`), via
    `POST /quota`: unchecked 3 per IP and 25 site-wide; any lane 150 per IP and 500 checked site-wide
    (raised 26 Dec 2026 from 10 and 60: a party shares one wifi, and the goal wall is made for one).
    Over → 429 `rate_limited`, nothing sent. IPs are stored only as a short SHA-256 hash, keys expire
    after 2 days. **A count that cannot be read** (KV down, no mailer) → an unchecked lead is refused
    503 `try_again` with a retry message; a checked lead is still delivered and `count_unreadable` alarms;
  - the reply-to is ONE validated address (no lists, display names or line breaks) → else 400 `invalid_email`;
  - **the spam read** (23 Dec 2026; bulk "I wanted to know your price" entries were passing the unchecked
    lane under the caps): after the caps and before any email or sheet write, the mailer's `POST /screen`
    has Workers AI (`@cf/mistralai/mistral-small-3.1-24b-instruct`: zero data retention, no training on
    customer content) read the typed fields for meaning. Clear spam (verdict `spam`, confidence 0.9+) is
    **held** in KV `ALARMS` (`held:<time>:<id>`, expires by itself after 365 days, never emailed, never in the
    sheet) and the sender gets 202 `sheet:"skipped"` (202, so the hourly watch does not count it lost).
    Everything else is delivered, and so is every failure: no AI binding, an old mailer without
    `/screen`, a timeout, a model error, an unreadable answer, a hold that cannot be written. A signed
    probe is never read, and an entry with an attached deck is never held (a held row keeps no
    file): a founder's deck entry the read calls spam is still emailed, with a `deal_flow:` line saying it
    was not added to Deal flow. A held row keeps every typed field whole. No word list, no language filter. Read the held list with
    `node scripts/ops/held_list.mjs [--since YYYY-MM-DD]`; a real person wrongly held is answered by hand
    from their address. When someone emails asking to be removed, first confirm the request came from
    that address (neither removal script checks who asked), then run
    `node scripts/ops/held_remove.mjs --email <address>` (looks only), then the same with
    `--confirm <address>` to delete the held rows and any founder application still waiting for Deal
    flow whose own email answer is that address; do it beside Network OS's `remove_person`, which cannot
    reach this KV. Exit 2 with `HELD_REMOVE_UNREADABLE` means a row could not be read or deleted: run it
    again until that stop is gone (a row that stays unreadable is looked at by hand). Exit 2 with
    `HELD_REMOVE_CHECK_BY_HAND` means a row mentions the address but is somebody else's: it is kept,
    read it by hand (a rerun names it again). **Then** run
    West Peek OS's `node scripts/ops/founder-remove.mjs --email <address>` (same `--confirm`) for what
    was already filed there. In that order, so a waiting application cannot be filed again afterwards;
    run close to :25 past the hour, run the West Peek OS one again a few minutes later. Save the first
    run's `NOT SETTLED` lines: a rerun exiting 0 does not cancel them, each is still settled by hand.
    The model call sits on the mailer, so `npm run mailer:deploy` ships it.
  The hidden `website` honeypot stays. Every form carries `data-bot-check="turnstile"`; `forms.js`
  renders the widget with `execution: "execute"` and mints a token only on submit (a token minted at
  page load is never verified, which is what Cloudflare's "siteverify isn't being called" alert
  meant on 23 Nov 2026). Guards: FORM-13 and FORM-7 in `npm run validate:forms`;
  `scripts/test_lead_delivery.mjs` cases 4 and 10–15.
- **Ventures visual system is frozen** — colours, fonts, styling stay; changes are structure and
  content. The WP monogram (`sites/ventures/assets/img/wp-monogram.png`, black ink) is rendered
  white with `filter: invert(1)` (approved 20 Sep 2026).
- **Securities disclosure lives on `/disclosures` only** (Sequoia, 20 Sep 2026); every other ventures
  page links to it and carries no inline block. Guard: `npm run validate:disclosure`.
- **Ventures nav is one list**: Home · Thesis · What We Look For · Portfolio · Team · Community ·
  Resources ▾ · Submit Your Company, held in `scripts/validate_ventures_isolation.mjs`. Change the
  list there and in every page's `<nav class="wp-nav">` together.
- **Portfolio records** live in the markup of `sites/ventures/index.html#portfolio` and are mirrored
  on `sites/ventures/companies.html`. Each company: logo on a cream tile, founder photo, name,
  founders, Website + Instagram links (`target="_blank" rel="noopener noreferrer"`). Assets in
  `sites/ventures/assets/img/portfolio/`, registered in the build contract in `scripts/build.mjs`.
- **Every site has a `/privacy` page that names every tool the build puts on it** (Scooter,
  17 Nov 2026: "Privacy pages naming Google Analytics (and Clarity)"; risk rule R-PRV-04):
  `sites/<site>/privacy.html`, linked from the footer of every page (nav lists unchanged), one page
  per site because the sites may not link to each other. Today: Google Analytics on all three and
  Cloudflare Turnstile on all three (the forms' bot check); nothing else (Scooter, 19 Nov 2026: "Google Analytics only.
  Remove Microsoft Clarity and leave other tracking off" — `guardTrackers` in `scripts/build.mjs`
  fails the build on Clarity, GTM, Meta, Hotjar, LinkedIn, TikTok, Plausible or Segment tags). Contact on all three:
  info@westpeek.ventures (Scooter, 18 Nov 2026). The wording describes what the forms really do
  (`functions/api/lead.js`): every form is emailed (Cloudflare email, Resend as well); ventures and
  community forms also go to the network list (Google Sheet); productions forms email Scooter and
  land in the dashboard's private D1 (`web_inquiry`), never a network list. The productions page was
  rewritten for the new site's Get in touch form and with Clarity removed (19 Nov 2026). No
  public fallback shows a personal address (`forms.js` default and `community-assessment.js` use
  info@westpeek.ventures). The wording is
  legal copy: a change to it is asked, never decided. Guard: the privacy pass at the end of
  `scripts/build.mjs` refuses the build when a built page has no `/privacy` link or the build loads
  a tool (`gtag.js`, Turnstile) the site's privacy page does not name. Adding a tool means
  adding it to `PRIVACY_TOOLS` there and naming it on the page in the same PR.
- **Retired pages redirect, never 404**: `sites/ventures/_redirects`.
- **Every form defaults to the master network sheet** (Sequoia, 22 Sep 2026): *"make all forms
  automatically default to adding names to our master network sheet."* A new transmitting form needs
  a hidden `lead_type` (or `lead_source`) and a row in `shared/forms-register.json`. A form that
  should go somewhere else is recorded in that file with a reason, a namer and a date — never a note
  in chat. **A form belongs in the sheet only when the people filling it in are West Peek's own
  contacts.** A client-service property's submissions belong to the client, so routing them into
  West Peek's sheet would take client data into a West Peek asset; those are `excluded_not_ours`,
  which is SETTLED and must never be read as an unwired gap. Two standing examples, both Sequoia,
  22 Sep 2026: **westpeekproductions.com** (agency enquiries are its clients, who go to Scooter) and
  **westpeek.live**. Only `pending_decision` means "not done yet". FORM-10 executes
  `writesToSheet()` from `lead.js` against every registered host in BOTH directions, so a
  productions form that reached the sheet door would fail the build. Guard:
  `npm run validate:forms`.
- **/about starts at Origin** (Scooter, 25 Dec 2026): no hero heading or paragraph, no date subheading, no Event
  History heading; "Origin" is the page's h1, then his two paragraphs word for word and the flyer lists directly.
  Pinned by `validate:community-site` and `first-run`.
- **Decisions an employee must ask, not make**: brand or colourway, copy meaning, legal or
  regulatory wording, removing a public claim, image rights, anything about money. Structure, CSS,
  validators, redirects, asset handling: decide, record on the card, keep going.
- **Community visual system (23 Sep 2026 redesign; brightened 27 Sep 2026)**: white background,
  body ink `#343F49`, one orange token for buttons/links (`--wp-orange: #e0632f`, lifted from the
  original `#c45a3c` per Scooter's 27 Sep 2026 note that black read too dark), and the deeper
  tones from "website design thoughts.pdf" (page 3) as section accents
  (`--wp-accent-red/amber/gold/teal/plum/violet/olive`). Maax self-hosted from
  `sites/community/assets/fonts/`, no script/cursive type and no italics as a stylistic device
  anywhere on the site. Its own stylesheet is `sites/community/assets/community.css` —
  `shared/assets/base.css` is untouched by this and still serves the other two sites. Scroll
  motion on the homepage and about page (`[data-parallax-speed]` elements, transform-only, JS in
  `assets/community.js`) is off under `prefers-reduced-motion`.
- **Community nav is one list, same on every page**: Podcast &middot; Update &middot; Pitch &middot;
  Workshops &middot; Give &amp; Take &rarr; `/episodes`, `/update`, `/pitch`, `/workshops`, `/give-and-take`. Dinners was removed from the
  nav and the homepage 27 Sep 2026 (Scooter: no photos yet); the copy and code are not deleted,
  only unlinked, so it can come back with a nav row and a homepage section when there are photos.
  No navigation from joinwestpeek.com to westpeek.ventures, westpeekproductions.com or
  westpeek.live (Scooter's 20 Sep 2026 rule, same as ventures isolation) — the JSON-LD entity
  graph on the homepage is exempt, since structured data is not navigation. `/join` carries the
  same nav and the community's sheet-writing join form, reachable from the hero Join button and
  the footer. **Footer carries no LinkedIn link** (27 Sep 2026). Guard (sister links, personal address, Update consent and gate): `npm run validate:community-site`.
- **Community homepage order is fixed** (Scooter, 27 Nov 2026): Hero &middot; six coloured tiles in
  this order: About, Core Values, Give and Take, Podcasts, Pitch Competitions, Workshops. Each tile
  title is a `<button aria-expanded>`; a mouse resting ~250 ms opens it, a tap (or Enter/Space)
  toggles it, and without JS every tile ships open (`wireTiles` in `assets/community.js`). No
  "hover on a computer, tap on a phone" line anywhere (his words: "Hover and tap should just work").
  Motion (lift, spring, staggered rise, button grow/squish) is transform/opacity only and fully off
  under `prefers-reduced-motion`; the pop on opening and the period's hop animate the separate
  `scale`/`translate` properties so they stack on the hover lift. Every tile title ends in a coloured
  period (`<span class="wpc-dot" aria-hidden="true">.</span>`, olive `--wpc-mark-olive`; Scooter,
  28 Nov 2026: "About., Core Values., and so on"). Core Values are his FOUR values word for word, in
  his order (28 Nov 2026): Integrity First, Authentic Connection, Action Over Perfection, Community
  Over Competition (the three proposed on 27 Nov are gone). The Give and Take line is exactly "Ask
  for what you need. Give what you can." followed by his description (28 Nov 2026) word for word;
  the description proposed on 27 Nov was NOT approved and must not ship. The Update left the homepage and stays in the nav and at
  `/update`. **28 Nov 2026, 12:48 UTC (Scooter):** Core Values keep only the FIRST sentence of each,
  and the third is "Progress Over Perfection"; About is his paragraph ("West Peek is a community for
  creatives, professionals and entrepreneurs ...") with no 2020 story; a seventh tile, **FAQs**, follows
  Workshops, rendered from `assets/data/faqs.json` (`[{ "q", "a" }]`, his words only): with no rows the
  live site hides the tile and a preview host shows a marked "Preview only" note; the Pitch
  Competitions tile keeps its copy and adds "Latest winners" (the four newest in `winners.json`, sorted
  by `winDate` "<Month> <year>", never row order; a new winner is one row plus a webp in
  `assets/img/pitch-winners/`). The hero's "Join the community" button is replaced by the **sign-up
  form** under the line (`lead_type` `community_join_home`, emailed to Scooter and written to the
  network sheet like `/join`).
  **1 Dec 2026 (Scooter, his words are pinned by `validate:community-site` and `first-run`):** his line
  sits above the sign-up form word for word; the fields are name, email, city, "What describes you
  best?" (Entrepreneur, Creative, Professional, Investor, Student; picking Student shows and requires
  "Your college or university", `college`), "Where do you work?" (`company`) and "What are you looking
  to accomplish in the next 12 months?" (`description`): the same field names as `/join`. The button
  reads **"Join the other X community members"**, X from `/api/member-count` (`functions/api/member-count.js`:
  Network OS's `GET /api/intake/member-count`, the door secret, edge copy kept per host: fresh 60 seconds, one visitor reads for everyone, the last good number stands in for up to 15 minutes when a read fails, and it is read again when `lead.js` writes a `community_join` / `community_join_home` row to the sheet; only a whole
  number 1 to 10,000,000 passes, anything else is 503 and the button keeps "Join West Peek"; on the live
  site first-run fails without a real count). `/join` carries the same intro line, fields (including Student -> college/university and "Where do you work?") and live count button. "Goes up every time someone joins" means each page load
  reads the count afresh (immediately after a join on that host, and at most 60 seconds behind Network OS otherwise); it does not tick inside a page already
  open (a visitor who joins sees the "You're in." panel in place of the form and button). About is his new paragraph with an **"Our history"**
  button (`/about`); Pitch Competitions' button (homepage tile and `/pitch`) is **"Apply now"** (the application link `/pitch` uses);
  Workshops says **"Coming soon"** with no button or calendar list; FAQs are his seven, word for word,
  in `faqs.json` (an answer may end in one `link: { label, href }`; "Read our history" opens `/#about`);
  the Podcasts tile and `/episodes` show each episode's one line (`line` in `episodes.json`; the build
  fails a released episode without one; "Out now" is gone). **"Give & Take"** with the ampersand in every
  menu, title, breadcrumb and heading (the URL stays `/give-and-take`), and his Give & Take paragraph on
  the tile and the page. **On a phone** (760px and down, or no hover) the top menu, the tiles and the
  `/about` history rows are one group: opening one closes the one that is open, holding the opened one
  still on screen (`joinGroup` in `community.js`). **The link preview** on every community page is his
  wordmark card, `assets/img/og-west-peek-wordmark.png` (1200x630; the old dark card is deleted). Every page's
  top bar carries the same "west peek." wordmark next to the logo (`.wpc-nav__mark`). `/podcast` and `/history` 301 to `/episodes` and `/about` (`sites/community/_redirects`).
  Guard: `npm run validate:community-site`.
- **Coming-soon podcast cards and past winners** (Scooter, 23 Dec 2026). A guest announced before the
  episode is out is a row in `episodes.json` with `youtube: null` and `liveFromFeed: true` (7 Nadia
  Crevecoeur, 8 David Tarver). Its `synopsis` is his card description, word for word, shown on the
  `/episodes` card and the guest's page; the "Coming soon: " opening drops by itself once published. When the Spotify feed publishes an episode whose TITLE carries the guest's
  name (or one of the row's `feedNames`), the card stops saying "Coming soon" and links to Spotify, with
  no deploy. An item the feed marks as a trailer (`itunes:episodeType`) does not count. A title with neither shows as its own feed item beside the card: add its `feedGuid` to the
  row. The Pitch tile's "See past winners" link goes to `/pitch#winners`, which lists every row of
  `winners.json` and lands on the list (the grid fills late, so `community.js` scrolls again; checked
  in a real browser by `scripts/lib/winners_landing.mjs`). First-run: `npm run first-run -- --url <preview>`.
- **The hero is live** (Scooter, 27 Nov 2026, corrected screenshot): the wordmark stays
  fixed and ONE line under it types, backspaces and rotates through the four phrases in the line's
  `data-phrases` (`heroTyping`), in his order. The first phrase is the line's real text (`#hero-line`):
  what no-JS and reduced-motion visitors see and screen readers hear; the typed copy is `aria-hidden`
  and a sizer holds the longest phrase so nothing below jumps. Change the phrases in
  `sites/community/index.html`. **The wordmark is his image** (Scooter, 28 Nov 2026,
  "wordmark-IMG_2840.png"): `west peek` lowercase, bold, dark (`--wpc-mark-ink: #21211f`) with the
  period olive (`--wpc-mark-olive: #868b5f`), both sampled from the image. The nav logo is unchanged.
- **Episodes**: sorted newest first by `number` in code (`community.js` and `scripts/build.mjs`),
  never by row order. A record with no `youtube` is "coming soon"; with a `releaseDate` it reads
  "Coming <weekday>, <Mon d>" until that day passes, then "Coming soon". A record with no headshot or
  synopsis shows a marked initials tile / "Synopsis to come" (never invented).
- **Podcast feed** (`functions/api/podcast-feed.js`, `/api/podcast-feed`): reads
  `https://anchor.fm/s/1010e60d0/podcast/rss` server-side, 15-minute cache, `{ok:false, items:[]}` on
  any failure. `episodes.json` stays the record and wins (numbers, slugs, headshots, YouTube ids). A
  record matches a feed item by `feedGuid`, else by the guest's name in the title, and a released match
  gains "Listen on Spotify". A feed item with no record shows on `/episodes` and the Podcasts tile with
  its Spotify link until its record is added. The feed never releases a coming-soon record.
- **Workshops feed** (`functions/api/workshops.js`): the Luma calendar ICS, 15-minute cache; each
  upcoming event carries `title`, `start`, `end`, `url`; an event stays listed until it ENDS. None, or
  the feed unreadable: the tile says "Coming soon" with the Luma calendar link.
- **Give and Take is CLOSED until Scooter opens it** (Scooter, 28 Nov 2026: "Give and Take stays on
  "Opening soon" until the review queue, saving, email code, export, privacy words and consent box all
  work in a test with fake entries, and I've seen the privacy words. Then I'll tell you to open it.").
  ONE switch: `GIVE_TAKE_OPEN` in `functions/_lib/give-take.mjs` (false). The source pages keep
  the ask box, board and offer form between `<!--GT:open-->` / `<!--/GT:open-->` and "Opening soon"
  between `<!--GT:closed-->` / `<!--/GT:closed-->`; `scripts/build.mjs` keeps one block and fails a
  closed build that still carries a form. `lead.js` refuses an ask or offer 410 `give_take_closed`
  before the bot check, any count, email or Network OS call, and `/api/email-code` sends no Give and
  Take code. Only code opens it (the tests' `GIVE_TAKE_TEST_OPEN` must be the boolean `true`, which no
  Pages variable can be). **To open it** (only on his words): `GIVE_TAKE_OPEN = true` in a PR, first-run
  on the preview. (The code store it needs is set up on production before the Forms merge: see the 6-digit email code below.)
  The same PR carries his approved privacy words: `sites/community/privacy.html` keeps the Give & Take
  and Forms section inside `<!--GT:open-->` (so it goes up with the opening, never before) with
  `data-privacy-words="draft"`; on his written approval his words replace the draft, the attribute
  becomes `approved YYYY-MM-DD` and "Last updated" moves to that day. `validate:community-site` refuses
  an open build while the words are a draft, a closed build that carries the section, and a section
  missing his 24-month, 12-month, unticked-box or both-say-yes terms. Legal copy: asked, never decided.
- **Give and Take and Forms are run from Network OS** (Scooter, 28 Nov 2026: "I want to manage
  everything from Network OS (network.joinwestpeek.com), not a separate tool"). This repo is the
  public half; `west-peek-network-os` holds the records, the review, the export and the deletion.
  The contract is `functions/_lib/network-os.mjs`: every call is server to server with the site-form
  door's own secret and header (`WP_NETWORK_OS_INTAKE_SECRET`, `x-wp-network-os-intake-secret`) on the
  host of `WP_NETWORK_OS_INTAKE_URL`, so no new variable. Doors: `GET /api/intake/forms/<slug>`,
  `GET /api/intake/forms/current-update`, `POST /api/intake/form-response`,
  `POST /api/intake/give-take`, `GET /api/intake/give-take/board`. PR #44's own Give and Take D1 store,
  its emailed review links, `give-take:export` and `give-take:rehearse` are retired (replaced, not
  kept beside): review, reviewer, export and the 12-month deletion are Network OS screens.
  - **Forms** (`functions/_lib/site-forms.mjs`, `functions/f/[slug].js`): a form published in Network
    OS is drawn at `joinwestpeek.com/f/<slug>` on every request (no-store, no build), in the community
    look (the built `sites/community/form-page.html` shell, noindex, itself a 404 at `/form-page`).
    Open: the form; closed: "This form is closed" (answers kept in Network OS); unknown: a plain 404;
    Network OS down: a plain 503 naming os@joinwestpeek.com. A record this site cannot draw (unknown
    question type, bad id, no options) is refused whole, never guessed. Question types: short, long,
    email, choice, checkboxes. Every form is drawn with name, email and the separate, UNTICKED,
    optional newsletter box in his words, "Send me West Peek news and event invites (optional)."; a
    form builder cannot drop or pre-tick it. `/update` serves the open Update form from Network OS
    (`current-update`) and falls back to the built `update.html` exactly as before. A preview host also
    serves a labelled sample at `/f/preview-sample` whose button cannot send; production never does.
    Answers post to `/api/lead` as `lead_type=site_form` + `form_slug` with every gate the other forms
    have; the server re-reads the form from Network OS and refuses a closed form (410), an unpublished
    one (404), a choice not on the list or a missing required answer (400). Kept answers go to
    `form-response` (Network OS's `form_responses` tab and Intake Queue), then Scooter's email lists
    each question and answer. Never the contacts tab directly (`NEVER_SHEET_FORMS`, register
    `intake_queue`).
  - **Give and Take, when open** (`functions/_lib/give-take.mjs`, `/give-and-take`): asks and offers
    post to `/api/lead` (`give_and_take_ask` / `give_and_take_offer`), are kept in Network OS through
    `POST /api/intake/give-take` as waiting BEFORE Scooter's email (which says to review it in Network
    OS and carries no action links). Network OS refuses an offer on an ask that is not approved, on
    one's own ask, or a second from one giver; the visitor is told. The board
    (`/api/give-take/board`) passes on only `id`, `ask`, `help`, `approved` from Network OS, whatever
    else it sends (`boardRows`). Offers need the giver's consent box and are never shown;
    introductions are by hand (his words: "Introductions: by hand for launch. No automatic anonymous
    relay."). Never the contacts tab directly.
  - **The 6-digit email code** (`functions/_lib/email-code.mjs`, `/api/email-code`; his words:
    "Verified email: yes, by a 6-digit email code. Use it for Give and Take and the newsletter box."):
    every Give and Take ask and offer, and every form answer with the newsletter box ticked, needs the
    newest code sent to that address. Emailed through the existing mail channels (nothing new or
    paid); only an HMAC is kept in the small D1 bound as `GIVE_TAKE_DB` with key `GIVE_TAKE_SIGNING_KEY`
    (names kept from PR #44; set by `give-take:setup`); 15 minutes, works once, newest only, 5 wrong
    tries lock it, 3 an hour per address / 10 per connection / 300 a day site-wide, deleted after a
    day. The door runs the same Turnstile check as `/api/lead` and sends a code only on a PASS (no
    token, a bad token or another site's token is 400; no keys or siteverify down is 503), before
    anything is counted, stored or sent; the code button asks the form's own widget for a token
    (`form.westpeekBotToken`, set by `shared/assets/js/forms.js`). It is spent only once Network OS has kept the record, so a Network OS outage never burns it.
    **The code store is needed by Forms, not only Give and Take**: Forms are not behind `GIVE_TAKE_OPEN`,
    so every published form's ticked newsletter box needs it the moment Forms lands. Without it a ticked
    box is refused 503 with "untick the news box to send without it". So `give-take:setup -- --env
    preview --branch <branch>` runs in BUILD and `give-take:setup -- --env production` runs BEFORE the
    Forms merge (then `--env production --redeploy` after the deploy), never left for when Give and Take
    opens. first-run on a preview fails unless a `purpose: "form"` code is issued. The code is claimed
    before the record goes to Network OS (two racing submissions keep one) and released if Network OS
    does not keep it. A branch preview with `GIVE_TAKE_PREVIEW_LINKS=on` (preview environment only)
    returns the code as `test_code` so first-run can type it; never `west-peek-community.pages.dev`.
    The store's schema is the code table only (`migrations/give-take/0001_code_store.sql`); a new
    database gets no ask, offer or review table. The preview database PR #44 made keeps its old, unused
    tables (nothing reads them); production never had them.
  - The newsletter consent travels with the record (`newsletter: "yes"`, `email_confirmed_at`); Network
    OS carries it onto the contact when the reviewer adds the person. The privacy page is NOT changed
    until Scooter approves the drafted paragraph.
  Guards: `npm run test:lead` (fake Network OS: forms, Give and Take, the code, the page routes),
  `validate:forms` (draws forms through the real renderer into the built shell and runs every form
  rule on them), `validate:community-site` (the newsletter box; executed sheet gate; board fields),
  `first-run`.
- **Pitch competition naming** (Scooter, 28 Sep 2026): it is "the pitch competition" or the
  "Sengo pitch competition", never "West Peek pitch competition"; the partner is spelled Sengo (owner, 28 Sep 2026; "Sango" was a misspelling).
  `/pitch` carries one winners heading, not a tag plus an h2.
- **No personal address on the community site** (28 Sep 2026): the "if the form fails, email
  scooter@…" line is gone; every community form carries
  `data-fallback-email="os@joinwestpeek.com"` (the West Peek OS inbox, routed) and must load
  `shared/assets/js/forms.js` (rule FORM-12 in `scripts/validate_forms.mjs`). A confirmed
  submission is answered with a thank-you panel that replaces the form (`data-success-panel`),
  never a one-line status.
- **`/welcome` is the friends-testing link** (Scooter, 28 Sep 2026): `sites/community/welcome.html`,
  noindex (so `scripts/build.mjs` keeps it out of the sitemap), his note verbatim, one button
  into the site, same nav as every page.
- **Episode, winner, and history-event records live in one data file each**
  (`sites/community/assets/data/episodes.json`, `winners.json`, `history-events.json`), read at
  runtime by `assets/community.js`. No invented YouTube id, headshot, winner, or event may ship —
  a missing record is a structured placeholder, never a guess. Each history-event record carries a
  `photos` array (`{src, name}`, `name` null when neither the source filename nor the flyer
  itself carries one - a name printed on the flyer counts and is recorded with `nameSource`)
  rendered as a flyer carousel; `flyer` stays as the first photo for the collapsed-row thumbnail. Each episode
  gets its own page at `/episodes/<slug>`, generated at build time by `scripts/build.mjs` from
  `sites/community/episode-template.html` — one template, not one file per guest, so a new episode
  is a JSON row, not a new page to remember to write.

- **Productions favicon and link preview** (Scooter, 19 Nov 2026: "WP mark for the favicon. WP logo and 'We make people care' for the link preview, not Peggy Kim or another case-study image"): every page's icon is `assets/img/favicon-32.png` / `favicon-192.png` / `apple-touch-icon.png` (his WP mark), and every page's `og:image` and `twitter:image` is `assets/img/og-we-make-people-care.png` (1200×630). Case images stay inside the cases only. Guard: `guardProductionsShare` in `scripts/build.mjs`. The preview/client-permission line on /work is gone (permission confirmed, 19 Nov 2026).
- **Publish approved** (Scooter, 19 Nov 2026: "Approved. Please publish the new Productions site and the privacy pages with Google Analytics on Productions, Ventures and Community … Keep Clarity off and close the older analytics-only update without publishing it. This does not approve publishing the Top Barz voting site."): PR #37 lands the new Productions site plus `/privacy` and GA4 on all three sites as one merge. The older analytics-only PR #39 (and the separate privacy-only PR #40) stay closed and unmerged; Clarity stays off (`live-links` fails on it). The Top Barz voting site is another repo and not part of this publish. After the deploy, `npm run live-links` (no `--url`) is the live proof and its lines are the links sent to Scooter.
- **Productions menu order** (Scooter, 18 Nov 2026): the top menu and the footer "Explore" links read Case studies, Capabilities, About, then Get in touch, on every page; `first-run` checks it. Case images live in `sites/productions/assets/img/work/` as metadata-stripped webp; every case shows images under Highlighted work.
- **Productions site polish** (Scooter, 15 Nov 2026): the WP mark is 34px in the header; the logo strip is "Who we work with" (said once on the page), his order, each logo's width/height attributes set by visual weight (equal area adjusted for ink density); `logoStrip` in `productions.js` makes it a real scroller (hover, focus or touch-and-hold pauses; drag, swipe or trackpad moves it); reduced motion keeps it static and wrapped.

- **The Productions dashboard v1.0 is at westpeekproductions.com/dashboard, Scooter only**
  (Scooter, 13 Nov 2026: "No dashboard page or data without the password. Private figures never in
  the repo or any public file"; "The Productions dashboard is for Scooter only ... the owners list is
  Scooter alone"; v1.0, Sequoia's go 13 Nov 2026: "his working phone screen onto his own Google
  files"). Code: `functions/_lib/productions-dashboard.mjs` (routes) and `functions/_lib/pd/`
  (`auth`, `providers`, `data`, `views`, `schema`, `core`). Productions hosts and their Pages
  previews only (404 elsewhere).
  - **Source of truth = his Google Sheets.** Work sheet (Projects, Waiting on client, Deals, Agent
    drafts, Agent activity, Cold email log), Money sheet (Invoices, Expected receipts, Vendor
    obligations, Project margin, Cash, Tracker; Scooter only) plus the same-named Finance tabs of
    each binder the Projects tab links, and his inquiry Form response sheet (read only; never any
    West Peek network sheet). He names each on Connections or presses "Create it for me". Quick
    actions (Mark received, Move to next stage, Mark paid, Approve/Changes/Skip) write the row found
    by its `ID` column, re-read it, and only a re-read that shows the change is "Saved and checked".
    Chase / reminders are `mail.google.com` compose LINKS that open in his own Gmail (`composeLink`);
    the dashboard holds no Gmail permission and has no email code for clients.
  - **His own deal tracker, as it is** (Scooter, 14 Nov 2026: "read and update that tracker without
    creating a second pipeline or changing the original records"): Connections → "Your deal tracker"
    (`GROUPS.tracker`; once named it wins over the Work sheet's Deals tab, `groupFor`). The deals tab is
    found by its columns (`pickTab`: an organization (or Opportunity) column and a stage column, a
    recognised tab with rows beats an empty one, tabs claimed by other kinds are skipped), the header
    row may sit anywhere in the top forty and a summary block above it never wins (`parseGrid`; his
    Pipeline tab has its column names on row 11, Opportunity through Flag, A to N), and a tracker with no ID column is keyed by organization (`keyFrom`,
    `k:<orgKey>`). Stages are his dropdown's, else his rows' words. A change writes only the cells
    that differ on that one row and re-reads them; a new lead is appended as ONE row by itself (below); nothing
    ever adds a column. Connections → Your sheets shows "How your tracker is read" (column names only,
    setting `layout:deals`); the Pipeline shows the columns it saw only when the layout is not recognised.
  - **Pipeline is the first screen: one board** (`/dashboard`, `renderPipeline`; `/dashboard/deals` and
    `/dashboard/flow` show the same; Scooter, 23 Nov 2026, wpp-board-sketch.png: "One board, everything tracked").
    Six columns in his order (`functions/_lib/pd/board.mjs` `COLUMNS`): New leads, Discovery, Quote, Proposal out,
    Won, Lost / cold. His tracker's stage words decide the column (`columnOf`: lost words first, so "Closed lost" is
    never a win); a stage it does not recognise sits under New leads with the stage on the card. Each card is the
    organization and the days since its last update (`lastUpdate`: form dates, last contact, proposal sent, the row's
    own change time `row_cache.changed_at` (migration 8), and any saved note, Discovery, quote, proposal or intake),
    gold at 7 days, red at 14, stalest first; each column shows 4 and a "See all n" (`/dashboard/board/<col>`,
    `renderBoardColumn`) listing every card with stage, owner, next action and Next stage. On a phone the board
    scrolls sideways (CSS scroll-snap, no script). No triage list, no tab counts; only sync or connection faults show above it.
  - **Every lead is tracked by itself** (Scooter, 23 Nov 2026: "Remove the 'Save to my tracker' step. If a lead
    exists, it's tracked."). After each sync (the cron and Refresh), `trackNewLeads` appends ONE row to his tracker
    for each form request not in it yet (carrying owner/need from intake and the latest note), then re-syncs once.
    Each lead is tried once (setting `auto_tracked:r:<key>`): a row he deletes from his tracker is never put back;
    at most 10 per run; nothing happens until his tracker's layout is recognised. The sample preview does the same on
    its sample sheet (a sample reset clears the sample marks). **Productions only** (Scooter, 15 Nov 2026):
    Top Barz rows (SoundCloud, Overtime Elite, Sagaboy, Wendy's, Top Barz; `NOT_PRODUCTIONS` / `productionsOnly` in
    `data.mjs`) are dropped at READ time in `loadView` and refused by `currentRow`, so they are never shown or written;
    they stay in his tracker and in the synced copy unchanged, and the Pipeline says how many are not shown. Tabs: Pipeline, Inquiries,
    Clients (Projects), Money, Agents. Waiting-on-client items live on each client page; drafts on Agents.
  - **A deal record** (`/dashboard/flow/<key>`, `renderFlowRecord`): one record per organization joining
    inquiry → tracker deal → signed (DocuSign or a signed stage) → project → invoices → paid
    (`journeys`). One screen, no explanations or help links, "← Pipeline" back: Deal (stage, owner,
    next action, next date in ONE form → his tracker; a form request shows owner/need until its row lands),
    his NOTES, written into his tracker's Notes cell on that row (only
    that cell, read back; Scooter, 14 Nov 2026: "they need to live where I can see and edit them");
    D1 table `note` keeps every version. No Notes column → kept in D1 and said so; never a new column.
    Then Contact (person, title, email, service, event dates, need, timing, form request dates; no Source, 15 Nov 2026), Discovery to delivery (the four steps
    plus Documents and Emails in Gmail), and Agreement and work / Invoices and cash only once they exist.
  - **Lead to delivery** (`functions/_lib/pd/deal.mjs`, `views-deal.mjs`; Scooter, 14 Nov 2026, "the whole
    vision"): the Get in touch form (`/get-in-touch`, was /start; `/api/lead`, productions hosts) also lands in D1 `web_inquiry` and
    shows on Inquiries (email to Scooter unchanged; never a network sheet); "Add a researched lead"
    appends ONE row he picks. **The six services are ONE list** (`functions/_lib/services.mjs`; Scooter,
    15 Nov 2026): the build writes them into the site (`<!--SERVICES:grid-->` / `<!--SERVICES:options-->`
    markers in `sites/productions/*.html`), and Discovery, Quote and the form handler read the same list.
    Per deal: Discovery (services first as the site's icon tiles, several at once; Organization type,
    objective, scale; his six sales-call notes; event start/end dates for Virtual / hybrid, carried from the Get in touch
    form; every question is on the page before he saves (Scooter, 23 Nov 2026: "Show every question before I save.
    Saving stores; nothing new appears after."): `allDiscoveryQuestions` lists each once with the picks it belongs to,
    and CSS `:has()` shows the ones for what is ticked as he ticks; a browser without `:has()` shows them all),
    Quote (Scooter, 15 Nov 2026, built to his quote-builder-format.pdf: each Discovery service loads its roles
    and cost categories from `SERVICE_ROLES` in `deal.mjs`, structure only, every box blank; each row has
    Assigned to (from the team directory, `/dashboard/team`, D1 `team_directory`, encrypted; owner / team
    member / contractor, a rate per hour, month or job only when known; "Add a new person" on a row saves to
    the directory), Billed as (`BILLED`: six units, defaulting by role, changeable on the row), its own
    hours / quantity / months; rows can be left out, custom rows added, a rate typed for one quote only;
    the Virtual / hybrid card loads a tier of his event rate card (catalog `tier` + `qty` columns). Client
    price per service is typed, never built from costs; discount lowers price, not cost; owner time is its
    own cost (`OWNER_MODELS`: hours × rate, monthly, or share of price) apart from overhead and the tax
    reserve, and the margin names what it includes; the cash timeline carries each in the month set on it, else spread. An empty box is left out of the math and named, never
    zero; the margin is provisional until every row is priced and every role has someone assigned.
    `quoteMath` / `roleCost`. Nothing is labelled "You"), Proposal (drafted from quote + discovery: services and his prices, never a specialist, a cost or what is left; edit,
    draft/sent), Accept → his tracker's signed stage (read back), the work side (team, a task per scope
    line, assets) and a client portal `/portal/<token>` (`functions/portal/[[path]].js`: one client's
    tasks and files marked "client sees"; token stored only as a hash; New link / Turn off). Catalog,
    quotes and proposals are AES-GCM encrypted. Money inputs are refused while Google holds a wider
    grant or Keep money out is on. No invoice or billing feature (Scooter's hold).
  - **The quote tool** (Scooter, 19 Nov 2026, WPP-Quote-Tool-Builder-Brief.pdf; his three answers the same day: he types the
    client price and the starting number / recommended price are shown, never filled in; Company profit = price − total
    cost, with his pay shown on its own; default schedule deposit on signing, balance on delivery, deposit % blank until
    set). Code: `functions/_lib/pd/pricing.mjs` (settings, rate list, the brief's 36 services, templates, ONE pure
    `priceQuote`, `paymentTiming`, `clientView`, versions), `pricing-forms.mjs`, `views-pricing.mjs`. Screens:
    `/dashboard/quote-settings` (about a dozen settings, all blank; owner hourly cost = pay ÷ hours, never typed),
    `/dashboard/rates` (people and vendors: rate, unit, Agreed/Guess, source, as-of), `/dashboard/services` (the 36
    services, names/categories/units only, each "incomplete" until he adds components), `/dashboard/templates`, and each
    deal's Quote, five steps with one decision each (Scooter, 23 Nov 2026, wpp-quote-steps.png): 1 The work
    `/dashboard/flow/<key>/quote` (the eight kinds of work as tiles, the one Discovery or the form named marked
    "From Discovery" but never ticked for him; ticking one brings all its services in priced from the rate list,
    unticking takes them out; Keep per line; his sets, one catalog service or a line of his own under "More ways to
    add"; no money, settings links or warnings on this screen), 2 Who does what `/quote/2` (per line, type a name and
    a price; "me" is his own hours at his hourly cost; a rate-list name uses that person's rate; any other name is
    kept with the price typed; no role dropdown), 3 Other costs and your time `/quote/3` (vendor costs, travel, and only
    his hours not already on a line: nothing counts twice), 4 The price `/quote/4` (the suggested price beside his empty
    price box, a labelled Discount box, the key numbers, flags and payment timing), 5 Review and send `/quote/5` (the
    client view as is; Save, or Save and mark as sent). Each step posts only its own fields (`estimateFromForm`), Next and
    Back save the step, and a step with nothing changed saves no new version. Client view alone: `/quote/client`. D1 tables `pricing` (one encrypted
    row per kind and mode) and `estimate` (every save, encrypted, with version and status), migration 7. The math is the
    brief's section 5 and its section 7/8 synthetic tests are in `test:dashboard` verbatim. Rules: a missing cost is
    counted, never summed as zero ("at least $X, n costs missing"); any Guess tags the figures "estimate"; flags (missing,
    below the starting number with the lowest-value lines to cut, under the warning line, a short deposit) never block a
    save or send; a cut line counts for nothing, stays struck through in his view and never reaches the client; an edit on
    a quote (who, how much, a rate for this quote) starts as Guess; a draft reprices from the live settings and rates on
    every edit, "Save and mark as sent" freezes that version with its settings and rates, and the next save makes the next
    version. The client view (and a proposal drafted from it, `proposalFromEstimate`) carries the included services,
    their descriptions and the price only. Payment timing is information only. **The quote tool never reads or writes
    `cashPicture`, Money or his Money sheet** (pinned: a quote save leaves the synced rows, settings, sync state and action
    log unchanged). Open in the brief (section 10), so it is HIS choice, never a fixed rule: Settings → "Contingency on
    your own hours" (Not chosen yet / Yes / No). Not chosen counts as yes, matching the brief's test numbers; No leaves his
    guessed hours out of the padded part (pinned both ways in `test:dashboard`). A monthly cost counts in full before the second payment (planning view). The 15 Nov roles builder
    stays at `/dashboard/flow/<key>/quote-roles` for any quote made there and is linked from the deal only when one exists.
  - **Addresses are never obfuscated** (Scooter, 19 Nov 2026: Inquiries showed "[email protected]"): Cloudflare's Email
    Address Obfuscation rewrites addresses on westpeekproductions.com and decodes them with a script the dashboard CSP
    (correctly) refuses. Every dashboard and portal page body sits inside `<!--email_off-->…<!--/email_off-->`
    (`EMAIL_OFF` in `views.mjs`) and responses carry `Cache-Control: no-store, private, no-transform`; the CSP is unchanged
    and no script is added. Inquiries and the deal record show the address as a `mailto:` link. Guard: `test:dashboard`
    fails on any address or mailto outside the markers.
  - **Inquiry emails link to the live dashboard** (Scooter, 19 Nov 2026): `inquiryDashboardOrigin` in `functions/api/lead.js`
    — every production host (apex, www, aliases, the project's own pages.dev name) links to
    `https://westpeekproductions.com/dashboard/inquiries`; only a branch preview or a local run links to itself, and its
    subject starts "TEST:". Guard: `test:lead`.
  - **Cash rules** (`cashPicture`): "paid" without a Settled on date is neither cash nor forecast;
    actual and forecast are separate; a payment dated on/before the balance date (or a receipt matching
    an open invoice) is counted once; open invoices date by their terms (Net N from Issued; a
    condition holds them out of the forecast); an unpaid overdue invoice stays forecast.
  - **The rules are walked before any money figure shows** (Scooter, 14 Nov 2026: "We will walk the
    rules before any money view ships"): `CASH_RULES` / `rulesWalk` in `deal.mjs`. Money opens on "The
    cash rules, walked first" (`rulesWalkSection`): each rule, a worked example and how many of his rows
    it decides (counts only); he presses That's right, or writes how it should work (`POST
    /dashboard/cash-rule` → setting `cash_rule:<id>` with the rule's `v`, plus the action log; refused in
    sample mode). Until every rule is marked right (`ctx.moneyHidden`), no money figure shows anywhere:
    Money shows only the walk, invoice rows are held, a deal record shows no invoiced/paid
    sums. Rewording a rule = bump its `v`, which asks him again. While Google still holds the wider grant,
    no money figure shows anywhere either (`moneyHidden` covers both).
  - **A rule change reaches Porter on its own** (review, 14 Nov 2026: he must never say it twice): a
    "Save how it should work" answer sends ONE email to `os@joinwestpeek.com` (`RULE_CHANGE_TO`,
    `ruleChangeEmail` in `data.mjs`: rule number, id, `v`, its current words, his words) through the
    forms mailer, Resend as backup. The setting records `sent` / `sent_at`; the rule shows "sent to
    Porter · waiting on the new wording", or "change kept · sending to Porter" when the send failed, and
    the 15-minute cron (`resendRuleChanges`) sends every unsent current change again, never one that
    arrived. Porter's follow-up: reword that rule in `CASH_RULES` and bump its `v`. Once all rules are
    right the walk folds into one closed line on Money; until then Money opens on the walk.
  - **Who can see what** (`/dashboard/access`): the Google scopes in words (`GOOGLE_SCOPE_WORDS`:
    openid, email, spreadsheets, drive.metadata.readonly, calendar.events.readonly — no Gmail, no
    Drive contents; the first sync that sees a connection still holding a wider grant revokes it at
    Google and the Pipeline asks for a narrow reconnect, setting `google_narrowed`), live sharing of every connected sheet and binder, every D1 table in words with
    counts (`TABLE_WORDS`, one per `BACKUP_TABLES` entry), and the limits: "Narrow Google's access"
    (`POST /dashboard/google/narrow` revokes the older wider grant, then reconnects narrow; the Pipeline shows a
    gold row while a connection still holds a retired scope), "Keep money out" (choice `money`; deletes
    the money copy at once and sync skips it), "Stop using this sheet" (`/dashboard/source/remove`).
  - **Own storage per environment**: D1 `west-peek-productions-dashboard-<env>` bound as
    `PRODUCTIONS_DB` (owner, sessions, connections, sources, last-synced rows, action log, ticks,
    choices, notes). Preview and production never share a database, bucket or Worker. The pre-v1.0 KV
    snapshot is retired from every screen; KV `PRODUCTIONS_DASHBOARD` is read only to copy Scooter's
    existing owner record and swap a still-valid old cookie for a D1 session (nobody signed out).
  - **Sign-in**: Sign in with Google (an Internal OAuth app in his Productions Workspace that he
    creates: Help → "Setting up the Google sign-in app"); until its secrets exist the sign-in screen
    says so calmly and the emailed one-time code → own password flow is the working fallback.
    Sessions are D1 rows (cookie holds a random token, the row holds its hash), "remember this phone"
    = 30 days, sign-out revokes the row, changing the password revokes every other session. Wrong
    tries: 10 per connection and 5 per owner per 15 minutes. A password typed without an email opens
    nothing. `OWNER_IDS` (`['scooter']`) in `functions/_lib/pd/auth.mjs` is the whole owners list.
  - **Connections**: Google (Sheets, file names and sharing, Calendar events), Dropbox (read), DocuSign
    (envelope status), QuickBooks or Xero (cash now, read) — each through the service's own OAuth
    screen; refresh tokens AES-GCM encrypted with `PRODUCTIONS_TOKEN_KEY`. Each service's app keys
    are PASTED by Scooter into its box under Connections → "Paste your app keys" (password fields,
    owner session, strictly same-origin POST `/dashboard/keys`, refused in sample mode, 303 back with
    "Saved. You can connect <app> now."); the pair is kept AES-GCM encrypted with
    `PRODUCTIONS_TOKEN_KEY` in D1 table `app_key` of THAT host's database (preview and production
    separate), shown afterwards only as "Saved <date>" + Replace, never logged and never returned by
    any page or answer. Every request runs with `withAppKeys(env)`: the Worker secret first, the
    pasted pair only where the secret is missing (Scooter, 14 Nov 2026: "app keys are pasted into
    the dashboard, never emailed"). Disconnect revokes at the
    provider where it can and deletes the token. DocuSign connects to its live server
    (`account.docusign.com`) or, for an app DocuSign has not yet moved live, its test server
    (`account-d.docusign.com`); the stage is kept in the connection's `meta.server` and every
    refresh and sync uses it. His open choices (accounting tool, bank cash
    source, CRM, Shared Drive, agent seat, developer view, link) are buttons on Connections.
  - **Sync**: the Worker `west-peek-productions-dashboard-<env>` (`workers/productions-dashboard/`)
    calls `POST /dashboard/cron/sync` every 15 minutes (secret checked against a hash in D1) and
    "Refresh now" does the same; blocks older than 2 hours say "may be out of date"; a failed sync
    or a broken connection is a red row above the Pipeline. Nightly (08:30 UTC) it exports every table to the
    private R2 bucket `west-peek-productions-dashboard-backups-<env>`, keeps 30 days, and logs the
    real-data check (counts only).
  - **Preview sample mode**: on a preview host only, `sample@preview.invalid` /
    `preview-sample-only` signs in to synthetic rows (`sampleRows()`), never a connection or real
    row; refused on every production host. `npm run first-run` uses it.
  - Cold email sending is off in code (`COLD_EMAIL_SENDING`), cap 25 a week.
  Guards: `npm run test:dashboard`, `npm run validate:dashboard-privacy` (sample rows and the test
  fixtures' sheet grids carry placeholder names only).
- **Google Analytics 4: exactly one tag per page, written by the build** (Scooter, 17 Nov 2026).
  `scripts/build.mjs` (`GA4`) puts the standard gtag.js pair at the top of every
  built page's `<head>`: productions `G-17BHLS1RWJ`, community `G-X0CDKY3DXT`, ventures
  `G-Y7371XLG0L`. Never paste a Google tag into a page under `sites/`: the build fails on any page
  with zero or two tags, a GTM container or another site's ID. No personal data leaves: page_location
  is origin + path plus only `utm_*`/`gclid`/`gbraid`/`wbraid`, the referrer loses its query, Google
  signals and ad personalisation are off, gtag.js itself is fetched only on the site's own hosts (Scooter, 1 Dec 2026: preview traffic was mixing into the real numbers; the config script adds the loader there alone, so a preview sends Google nothing), and any non-production host (`*.pages.dev`, localhost) also sets
  `ga-disable-<ID>`. CTA and form events (`cta_*`, `form_submit_*`; names and `page_path` only) are in
  `shared/assets/js/wp-analytics.js`, matched by a link's or button's visible label (never a form's
  submit button); form events fire only from forms.js's confirmed-success guard
  (`westpeek:form-success`, lead_type only). A new CTA label or tracked form is one line in that
  file. Guard: the build itself, plus
  `npm run first-run -- --url <preview>`.

## Lead delivery and alarms
**A lead has two independent ways out** (outage 2 Nov to 6 Nov 2026: the Resend key behind every
form was deleted, every submission failed with 502, and only `console.error` knew). Code and the
full why: `functions/_lib/lead-delivery.mjs`; guard: `npm run test:lead` (`scripts/test_lead_delivery.mjs`).
- **Channel 1, Cloudflare email (primary, Sequoia 6 Nov 2026)**: the Worker `west-peek-forms-mailer`
  (`workers/forms-mailer/`), with a `send_email` binding on joinwestpeek.com Email Routing, reached
  from each Pages project by the service binding `FORMS_MAILER`. Cloudflare email reaches only the
  account's verified destination addresses, so channel 1 sends every lead to `FORMS_PROBE_CF_TO`
  (one verified destination; vault `WP_FORMS_PROBE_CF_TO`), and when that is not `LEAD_TO`, Resend
  also sends the lead to `LEAD_TO`, so the lead recipient gets every lead (7 Nov 2026: `LEAD_TO` was
  added as a destination on 6 Nov but never verified, so every Cloudflare leg failed with
  "destination address is not a verified address"). An unverified recipient answers 422
  `recipient_unverified` with the address, never 502; a real submission raises
  `cloudflare_unverified` (at most once a day, naming the address), and the probe logs it as a note.
  Deploy it with `npm run mailer:deploy` (run `npm ci` first: it and the `scripts/ops` commands use the
  wrangler pinned in `package.json` and do not download one).
- **Channel 2, Resend (backup)**: Pages secret `RESEND_API_KEY` (vault `WP_FORMS_RESEND_API_KEY`, a
  key used only by these forms). Tried only when channel 1 did not deliver. **This key belongs to
  the forms only; rotating another product's key never touches it.** The outage began when the old
  key, shared with westpeek.live, was replaced by a new "Westpeek-live" key on 2 Nov 2026.
- **Only when both fail** does the visitor get a non-ok answer and see the email fallback.
- **The alarm**: any channel failure, `delivery_failed`, `delivery_not_configured`,
  `bot_check_not_configured` or `bot_check_unavailable` emails every address in `FORMS_ALARM_TO`.
  It goes out through a channel that did not fail, at most once per problem per hour (KV
  `west-peek-forms-alarms`), and a "Fixed" email follows once a later submission proves it healthy.
  If the Worker itself cannot be reached, `lead.js` sends the alarm through Resend directly.
- **Previews never alarm** (29 Dec 2026): a `<branch or hash>.<project>.pages.dev` host sends no
  problem or "Fixed" email and opens or closes no incident; it logs `OUTPUT preview alarm not sent`.
  The bare `<project>.pages.dev` alias and the live domains alarm as before. The Worker's half covers
  older preview copies too, once `npm run mailer:deploy` has run.
- **The probe**: the Worker's cron runs at 8 AM Central (`0 13,14 * * *` UTC; `probeSitesFor()`
  keeps only the run that is 8 AM in Chicago): westpeek.ventures **every day** (Sequoia, 7 Nov
  2026), all three sites on Mondays. It POSTs to `/api/lead` with a signed `x-wp-forms-probe` header (HMAC-SHA256 over `t.host`, secret
  `FORMS_PROBE_SECRET`, 10 minutes valid). That skips the rate limit and bot checks, writes nothing to
  the sheet, and mails through BOTH channels: Resend to `os@joinwestpeek.com`, Cloudflare to
  `FORMS_PROBE_CF_TO`. Anything short of both channels OK on every site probed emails `FORMS_ALARM_TO`
  (a channel-1 address still waiting for its verification click is a note, not a failure). Each run
  logs one `OUTPUT probe daily|weekly ok=n/m` line (Worker logs), with any `note:`. Zero sites is
  `NAMED_STOP=NO_SITES_SELECTED`. A bad signature gets 401 `probe_refused`.
- **Run by hand** (needs `FORMS_MAILER_SECRET` from the vault): `POST <worker workers.dev URL>/probe`
  runs the probe now (body `{"sites":["westpeek.ventures"]}` for one site); `POST /test-alarm` sends a TEST alarm through each channel.

## Founder note (the one email a form sends to the visitor)

A founder who sends `founder_apply` or `founder_pitch` on westpeek.ventures gets one short note saying
it arrived (owner, 27 Dec 2026, going forward only; no past submission is ever read for it). Code and
words: `functions/_lib/founder-note.mjs`; tests: the founder-note block of
`scripts/test_lead_delivery.mjs`.

It goes only when all of these hold. It starts once our copy is delivered, beside the contacts save and
not after it, in its own background task with waits of 8 s (claim) and 12 s (send), inside the 30 s a
Pages Function has after its answer:

- the lead was delivered to us, the bot check passed (the `checked` lane) and the daily count was
  readable; never a probe, another form or another site;
- a TEST only when it is our own (`isOurTest`: our test inbox), with `TEST:` in the subject;
- never from a branch preview (its bot check is Cloudflare's always-pass test key);
- no note to that inbox in the last 24 hours (`+tag` addresses count as one inbox): a hash in the
  mailer's KV (`/note-claim`), plus Resend's Idempotency-Key for two requests at the same instant. A
  store that cannot be read sends nothing.

The name and company are visitor text. Anything but a plain name falls back to "Hi," and "your
company"; the company is also repeated only when a model in the mailer (`isCompanyName`, Workers AI)
reads it as a name rather than an advert or a message. No model, a failure or doubt: "your company".

It is sent by **Resend only**, from the `EMAIL_FROM` address as "West Peek Ventures", Reply-To
info@westpeek.ventures: Cloudflare email reaches only verified destinations on this plan
(developers.cloudflare.com/email-service/platform/limits/). It shares the Resend quota with the lead
backup and the alarms, has no daily cap of its own beyond the form caps, and is not retried.

A note that should have gone and did not is logged as a count (no name or address) and alarms as
`founder_note_failed`; the submission still counts as delivered. **The mailer deploys by hand**
(`npm run mailer:deploy`): until it has `/note-claim`, no note goes and each one raises that alarm.

## Founders into Deal flow

A founder who sends `founder_apply` or `founder_pitch` on westpeek.ventures also becomes a new deal in
West Peek OS Deal flow, with their answers and deck (owner, 27 Dec 2026). Code and the full why:
`functions/_lib/founder-deal.mjs`; tests: the founder-deal block of `scripts/test_lead_delivery.mjs`.

- **Path**: `lead.js` -> the mailer's `/founder-deal` (service binding and its secret) -> West Peek OS
  `FounderDoor.file()` over the mailer's service binding `WPOS`. No public address, no new key.
- **Who is sent**: ventures site, bot check passed, a company description given (a deck is optional), never a probe, never a
  TEST, never anyone from joinwestpeek.com.
- **Who is not sent, and where you see it**: an entry the spam read holds (no deck) is not emailed and
  not sent: it is only on the held list (`node scripts/ops/held_list.mjs`). A founder's entry accepted
  while the bot check was down, or with a deck the spam read calls spam, is emailed with a `deal_flow:`
  line saying it is NOT in Deal flow: add a real one by hand. A reader that is down never counts as spam.
- **It never slows or fails the form.** The mailer keeps each hand-off in KV (`founder:` keys in
  `west-peek-forms-alarms`, 30 days, then gone) and the :25 cron retries until West Peek OS answers,
  ten an hour, oldest first; with more than ten waiting, each hour carries on where the last stopped.
  West Peek OS files one deal per company however often a hand-off arrives.
- **Alarms** (to `FORMS_ALARM_TO`; none names a founder): `founder_deal_waiting` (held, retried, once
  a day), `founder_deal_refused` (every time: add that founder by hand), `founder_deal_unsent` (the
  site could not hand it over: check Deal flow and add by hand).
- **Deploy order**: West Peek OS first (it has to have `FounderDoor`), then `npm run mailer:deploy`,
  then merge to the sites.
- **Founders who applied before this existed** (once, supervised, after the deploys): from the
  `west-peek-os` checkout, `npm run -s vault:run -- node <this repo>/scripts/backfill_founder_deals.mjs`
  is a dry run that prints counts only. Check `distinct_founders` against Network OS, then add
  `--apply --mailer-url <the mailer's workers.dev URL>`. It reads the lead emails (read-only), sends each
  founder to the mailer's `/founder-deal` with the deck, and emails nobody; a rerun files nothing twice.
  A mail whose file was never attached is counted and left for a person. One limit: an application with
  no file that came in while the bot check was down reads like any other in its email.

## Hourly lead watch

The second line of defence behind the real-time alarms above (her ask, 10 Dec 2026: "P&P and WPV forms
without failures"; 79 leads reached the inbox but not contacts from 10 Nov to 9 Dec unseen). Code:
`functions/_lib/lead-watch.mjs`; tests: `scripts/test_lead_watch.mjs` (CI) and the ledger section of
`scripts/test_lead_delivery.mjs`.

- **Where it runs:** the `west-peek-forms-mailer` Worker's own Cloudflare cron, `25 * * * *` UTC (every
  hour, Mac asleep or not). `55 * * * *` (and the 8 AM probe) runs `watchAlive`.
- **What it reads:** the lead ledger in KV `ALARMS` (`watch:lead:*`, one per real submission on
  westpeek.ventures and joinwestpeek.com, written by `/report`, plus one per answered signed probe,
  written by `/probe-seen` (that row holds only the time and site); kept 3 days: site, form, outcome codes,
  a SHA-256 hash of the email, never the address); Cloudflare analytics for POST `/api/lead` by status;
  Network OS `POST /api/intake/site-form-check` (hashes in, hashes found out).
- **What it emails** to her alert inbox (Worker secret `WATCH_ALERT_TO`): sheet_failed, handler_crashed,
  any 5xx on POST `/api/lead`, and an accepted lead with no contacts row 30 minutes or more after it was
  sent (TEST leads counted, never alerted), and a lead **lost to the watch**: in a whole hour ended 10
  minutes ago, Cloudflare counted more 200 answers on a site than the ledger holds accepted leads plus
  answered signed probes (only those two answer 200; a dropped cross-origin post answers 202), so its
  outcome never reached `/report` or `/probe-seen`. The site that answers a signed probe reports it
  (`/probe-seen`), whoever sent it: the Worker's daily probe, a post-deploy proof or one by hand. Sampled Cloudflare counts (`CF_SAMPLED`) skip that compare for the
  site and say so; any 5xx seen is still alerted. A lead is TEST only at a reserved
  domain (`.test`, `example.com/.org/.net`), with the word `TEST` in capitals in its name or
  organization, or from a local run: never a real name or address that merely contains "test", and
  never just because it came from a preview. The watch covers the production hosts only. Each once; a missing lead or a running 5xx outage at most
  daily. "Could not check" (named stops) once per Central day per reason; "has not run in 2 hours" once
  per Central day. Counts, times, site, form and ledger ids only.
- **A lost lead:** open the forms inbox for that hour; each lead there must be in Network OS contacts.
- **Deploy order:** Pages (lead.js) first, then `npm run mailer:deploy`, and send no signed probe in
  between (the old mailer has no `/probe-seen`, so that probe would read as a lost lead). Never roll Pages back to a build
  from before PR #61 (dropped posts would answer 200 again and every bot hit would alert as lost); if
  you must, redeploy the Worker from the same commit too.
- **A missing lead:** the forms inbox has the lead email; add the person, or run the backfill
  (`scripts/backfill_lead_contacts.mjs`, see the task notes for the mailbox).
- **A real person who signed up on a preview** (29 Dec 2026: old preview links stay live, and they are
  real visitors to the person on them): on a preview copy of any of the three sites, an entry that is
  not TEST goes to the live Network OS (`https://network.joinwestpeek.com`, with the preview's intake
  secret): joins and inquiries, Give and Take asks, site form answers, and wall goals (held off the
  wall). A preview also reads the live wall, board, forms and member count. A TEST entry never reaches
  the live list. Preview copies have their own cap (20 a connection, 50 a day), and nothing is written
  when the count cannot be read. A real productions inquiry is also kept on the live productions
  dashboard list through the forms mailer, and only that email links to the live dashboard. A preview
  sends no "it arrived" note. A community join lost before this fix is replayed by hand, window
  required: `node scripts/backfill_lead_contacts.mjs --replay-preview --since <ISO> --until <ISO>
  --min-mails 1` (a dry run prints counts; add `--apply`; a short window holds fewer than the default
  floor of 10 mails, so lower it). Only the community preview host and only a person who is not a test
  are replayed.
- **Testing a preview:** mark the entry TEST: the word `TEST` in capitals in the name or organization,
  or an `example.com` / `.test` / `resend.dev` address (`isTestInquiry` in `functions/api/lead.js`; on a wall
  goal the goal's own words also mark it test, but only the name or address keeps it off the live list). A
  follow-up on a goal (details, "I can help with", an offer) asks the live list first and, when the live list does
  not know the goal or the sender, the preview's own store. To read the preview's own test data instead of
  the live records, send the header `x-wp-preview-data: preview`.
- **Secrets** (vault, never in the repo): from west-peek-os,
  `npm run -s vault:run -- node ~/GitHub/join-west-peek-main/scripts/ops/set_watch_secrets.mjs` sets
  `WATCH_ALERT_TO`, `CF_ANALYTICS_TOKEN` and `WP_NETWORK_OS_INTAKE_SECRET`. Then `npm run mailer:deploy`.
- **Proof it ran:** `npm run watch:last-run` (reads `watch:last_run` from KV, appends a `WATCH_RUN` line
  to `~/Library/Logs/wpv-watch-runs.log`; exit 2 on no run in 2 hours or a stop).

## How to make a change
1. Branch `work/<slug>` off `main` (CI runs on `work/**` pushes and on the PR).
2. Edit under `sites/<site>/`. New pages need a `<title>`, canonical, and a link to `/disclosures/`
   if under `sites/ventures/`.
3. `npm run validate` — builds all three sites, then runs `validate:forms`, `validate:disclosure` and
   `validate:ventures-isolation`. All must pass.
4. Commit sources, then `npm run lastmod` (sitemap dates come from git history), `npm run build`, commit `shared/lastmod.json` + `dist/`.
5. Look at it: serve `dist/<site>` locally, screenshot desktop and 390px (drawer open and closed
   for ventures). Curl every external link you added.
6. PR with the change spelled out; `~/bin/land <pr>` verifies green, merges, watches `main`. Pages
   deploys on push to `main`; prove it live with curl (nav present, no sister hrefs, assets 200).

## Guards, and what each pins
| Script | Pins |
|---|---|
| `scripts/test_asset_versions.mjs` | every page's own script, stylesheet and preload address, and every picture and font a stylesheet names, ends `?v=<hash of the file>` (the build writes it); a script or stylesheet of ours loaded from inside another one (`import`, `import()`, `@import`, a `src` set in code) is refused without that hash. A picture a page names directly (`<img>`, share image, icon) is not hashed: give a replaced one a new file name |
| `scripts/validate_forms.mjs` | every form transmits; no success message without a server response; the thank-you panel appears only on a confirmed success (FORM-7); every page with a `data-westpeek-form` loads `shared/assets/js/forms.js` (FORM-12); every transmitting form is in `shared/forms-register.json` with a destination, and every form registered as reaching the sheet is actually wired through `functions/api/lead.js` to the Network OS intake door (FORM-10); every form on all three sites carries `data-bot-check="turnstile"` (FORM-13) and the widget mints its token only on submit, then posts it (FORM-7); the server gates themselves are proven in `scripts/test_lead_delivery.mjs` |
| `scripts/validate_dashboard_privacy.mjs` | no owners file or dashboard loader input in the repo; sample rows are all "Sample …" with example.test addresses; no address (beyond the OS inbox and test domains) or dollar figure in dashboard code; no private package document; with `DASHBOARD_PRIVATE_NAMES_FILE`, none of those names anywhere |
| `scripts/test_dashboard.mjs` | /dashboard v1.0 against a real SQLite as D1 and stubbed Google: Scooter alone; password without email opens nothing; D1 sessions remembered 30 days, revoked on sign-out, others revoked on password change; pre-v1.0 password and cookie carry across; one-time code hashed, once, 7 days; lockout (a locked password never blocks a fresh emailed code); sample identity preview-only and never sees real rows; tokens encrypted; quick actions write the row by ID and a write not seen on re-read is reported failed; reminders are Gmail compose links and no Gmail scope is asked; his tracker read under a title line with no ID column, only changed cells written, a moved row found by organization, an inquiry appended once, unrecognised columns named; Lead to cash joins inquiry and deal; notes go into his tracker's Notes cell only and persist on a second device; his Pipeline tab read from row 11 under a summary block; site inquiries, intake owner/need, researched lead appended once; discovery shaped per deal; quote floor/unknowns/price/margin/terms/timing, encrypted; the quote tool (the brief's section 7 and 8 tests verbatim, settings/rates/catalog/templates persisted on a second device and encrypted, an unfinished line kept and flagged, cut lines, overrides as Guess, drafts reprice, sent versions frozen, the client view and its proposal carry no internal figure, no cash write, sample and Keep money out see and save nothing of his); every address inside email_off; dashboard:status counts only; proposal never shows costs; accept moves his tracker and starts delivery; portal isolation, revoke and new link; money hold; wide grant withdrawn by sync; delete synced copies; the cash rules; Who can see what names wider grants, sharing and every table; Narrow revokes then reconnects; Keep money out deletes the money copy; ticks persist; the Pipeline lists each deal under its stage with no triage; failed sync, broken connection and a disconnected account above the Pipeline; Disconnect revokes; Google sign-in refuses other accounts; cron door needs its secret; backup + restore; sending off |
| `scripts/validate_disclosure.mjs` | `/disclosures` carries the approved language; every ventures page links to it, none inline; outbound links carry `rel="noopener"` |
| `scripts/validate_ventures_isolation.mjs` | no sister-site links; canonical nav on every ventures page with the mobile toggle; anchors resolve; retired pages redirect |
| `scripts/validate_community_site.mjs` | no sister-property links on the community site; no personal address, OS-inbox fallback on every form; The Update's Yes/No consent radios, intake field names and server-side gate |
| `scripts/build.mjs` (privacy pass) | every built page links `/privacy`; every tool the build loads is named on that site's privacy page |
| `.github/workflows/entity-validation.yml` | runs the build and the guards above on every push and PR |

Prove a new guard negatively before merging: plant the defect, watch it fail, remove it.

## Porter may run

Derived by Porter from this repo's `package.json` because the RUNBOOK had no such section. Edit it freely — a human's list here wins over the derivation, and a job that needs a data-op the repo lacks writes the script and names it here in the same PR.

- `build` — `node scripts/build.mjs community && node scripts/build.mjs ventures && node scripts/build.mjs productions`
- `build:community` — `node scripts/build.mjs community`
- `build:productions` — `node scripts/build.mjs productions`
- `build:ventures` — `node scripts/build.mjs ventures`
- `test:lead` — `node scripts/test_lead_delivery.mjs`
- `validate` — `npm run build && npm run test:lead && npm run validate:forms && npm run validate:disclosure && npm run validate:ventures-isolation && npm run validate:community-site`
- `validate:community-site` — `node scripts/validate_community_site.mjs`
- `validate:disclosure` — `node scripts/validate_disclosure.mjs`
- `validate:forms` — `node scripts/validate_forms.mjs`
- `validate:ventures-isolation` — `node scripts/validate_ventures_isolation.mjs`
- `test:dashboard` — `node scripts/test_dashboard.mjs`
- `dashboard:setup` — `node scripts/dashboard_setup.mjs --env preview|production [--site-url https://…] [--prove-restore]`: finds or creates that environment's D1, applies migrations, binds it as `PRODUCTIONS_DB`, adds `PRODUCTIONS_TOKEN_KEY` if absent, finds or creates the private R2 backup bucket (30-day expiry), deploys the sync/backup Worker with a fresh cron secret (hash kept in D1), and with `--prove-restore` backs up, deletes a marker, restores and checks it came back. On production with no owner row it copies Scooter's owner record (address, name, password hash; never sessions or codes) from the preview database, or before his first preview sign-in from the pre-v1.0 KV `owners` record bound to preview; none in either is NAMED STOP `owner_missing` (exit 2), cleared by `dashboard:owners -- --env production --file <owners JSON outside the repo>` (no `--send`). When it changed the binding or the key (or with `--redeploy`) it waits for that environment's newest deployment to finish and redeploys that same commit, so the binding is live when setup exits (`redeploy=done(…)`; a failed or 12-minute-stuck deploy exits 1). Safe to repeat. Needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
  State: preview set up 14 Nov 2026 (D1 `west-peek-productions-dashboard-preview`, Worker `west-peek-productions-dashboard-preview`, backup bucket with 30-day expiry, one restore proven).
  Production, in this order (review, 14 Nov 2026: a binding added after the merge reached no deployment, and production had no owner row, so the live page would have said "not set up"):
  1. BEFORE the merge: `dashboard:setup -- --env production`. The binding rides on the live pre-v1.0 code harmlessly, and the merge's own deployment carries it. Expect `owner=copied_from_preview(1)`, `copied_from_preview_kv(1)` or `kept`.
  2. LAND merges and deploys.
  3. After the deploy: `dashboard:setup -- --env production --redeploy` (all steps idempotent; redeploys the newest = merged commit), then `first-run -- --url https://westpeekproductions.com`: `/dashboard` must answer 401 with the sign-in screen, never 503 "not set up".
  4. Then `dashboard:status -- --env production`: its `OUTPUT` line is the live answer to "does the live dashboard read and write my tracker, and what is still disconnected" (reads_tracker / writes_tracker / not_connected), and its `email_obfuscation=` reading plus the merged `no-transform` header and `email_off` markers are the live proof for "[email protected]". It is read-only and safe before his approval: BUILD asks for it on production through `needs_runs` (his 19 Nov email asked for this confirmation), so the tracker answer is production's own; `address_readable=after_land` there is the observed proof that the address fix waits only on the merge, and LAND runs it again for `yes`.
- `dashboard:status` — `node scripts/dashboard_status.mjs --env preview|production`: READ ONLY (SELECT statements only, refused otherwise) against that environment's D1: each connection (connected / broken / not connected), which sheets are named, synced kinds with row counts, whether his tracker is read (Google connected, tracker or Work sheet named, deals synced with rows) and written (count and time of the last saved-and-checked tracker write), and site inquiries kept; on production it also reads the westpeekproductions.com zone's Email Address Obfuscation setting (a GET; the cause of "[email protected]", which the dashboard opts out of with `no-transform` and `email_off` markers). Prints states, counts and times only, never a row, name, sheet title, address or figure; on production it also reads the live `/dashboard` Cache-Control header (no cookie, one GET) and gives `address_readable=yes|after_land|unknown`: `yes` when obfuscation is off or production already serves `no-transform`, `after_land` while production still serves the code before this fix, never `yes` on a missing reading; also reads whether the Google sign-in app's keys are on that environment (`google_app=set|not_set|unknown`: the Pages project's variable NAMES, or a pair pasted on Connections; never a value) and prints `next=`, the steps still between it and "reads and writes your tracker, addresses readable", in order: `land` (production still serves the old code), `set_google_app` (ask `pages_env` for `GOOGLE_OAUTH_CLIENT_ID`/`_SECRET` on `west-peek-productions`), `connect_google` (Scooter presses Connect Google on the live Connections page), `name_tracker_sheet`, `first_tracker_write`, `check_again` (a reading was missing), or `none`; ends with `OUTPUT dashboard:status env=… reads_tracker=… writes_tracker=… connected=… not_connected=… sheets_named=… site_inquiries=… email_obfuscation=… address_readable=… google_app=… next=…`. NAMED STOP (exit 2) on a missing `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID`, an unknown env, no database or no owner row. Safe on production at any time (it changes nothing); it answers "does the live dashboard read and write my tracker".
- `validate:dashboard-privacy` — `node scripts/validate_dashboard_privacy.mjs`
- `give-take:setup` — `node scripts/give_take_setup.mjs --env preview|production [--branch <git branch>] [--redeploy]`: sets up
  the 6-digit email code's store (every Network OS form's newsletter box, and Give and Take). Finds the
  Pages project serving joinwestpeek.com, finds or creates D1 `west-peek-community-give-take-<env>`,
  applies the additive migrations (`MIGRATIONS` in `functions/_lib/email-code.mjs`, mirrored in
  `migrations/give-take/`), binds `GIVE_TAKE_DB`, adds `GIVE_TAKE_SIGNING_KEY` if absent (never
  printed), sets `GIVE_TAKE_PREVIEW_LINKS=on` on PREVIEW only (and REMOVES it if ever found on
  production), and redeploys that environment's newest deployment when anything changed. Safe to repeat.
  Prints `GIVE_TAKE_SETUP OK`. Order, as for the dashboard: preview in BUILD; production BEFORE the
  merge (after Scooter approves the preview); after the deploy `--env production --redeploy`.
  The Pages project list pages at 10 (a larger `per_page` is refused 400 8000024); the script walks the
  pages. `test:give-take-setup` (`scripts/test_give_take_setup.mjs`, in `validate` and CI) runs it against
  a fake API that refuses per_page > 10 and puts the project on page 2, and proves a second run is a no-op.
  On preview always pass `--branch <the PR's branch>`: other branches share the preview environment, and
  without it the redeploy would rebuild whichever branch deployed last.
- `network-os:link-preview` — `node scripts/network_os_link_preview.mjs --env preview --url https://<branch>.west-peek-network-os.pages.dev --branch <this PR's branch> [--unlink]`:
  **The resting link** is Network OS's `forms-preview` branch (`https://forms-preview.west-peek-network-os.pages.dev`),
  never a work branch: a work branch's preview goes stale and every preview form answers 503. After an
  end-to-end test against a work branch, run it again with the resting link.
  links this project's PREVIEW environment to a Network OS BRANCH preview so the two previews run the
  end-to-end test with TEST entries. Refuses (NAMED STOP, exit 2, nothing changed) any env but preview,
  network.joinwestpeek.com, the bare west-peek-network-os.pages.dev alias (it serves production), http,
  any other host, a missing --branch, and a Network OS preview that refuses the shared secret on
  `/api/intake/forms/current-update` (a 503 `SHARED_SECRET_MISSING` there is named as the Network OS preview
  holding no `WP_NETWORK_OS_INTAKE_SECRET`, fixed on the west-peek-network-os side). Sets `WP_NETWORK_OS_PREVIEW_URL` (plain) and
  `WP_NETWORK_OS_INTAKE_SECRET` (secret, the runner's injected vault value, never printed) on preview
  only, NEVER `WP_NETWORK_OS_INTAKE_URL` (so the older direct contacts write in `lead.js` stays off on
  every preview), removes `WP_NETWORK_OS_PREVIEW_URL` if ever found on production, and redeploys
  --branch's own preview. `--unlink` removes `WP_NETWORK_OS_PREVIEW_URL` after the test and keeps the secret, which a real
  person's entry on a preview copy needs to reach the live list. Prints `NETWORK_OS_LINK OK`.
  `test:network-os-link` (in `validate` and CI) proves every refusal and that a linked preview makes no
  contacts write. Order: once the Network OS PR's preview is up and publishes a TEST form named
  `first-run-test`, run it, then `first-run -- --url <this preview>` must end `end_to_end=kept_in_network_os`.
  A linked preview with no `first-run-test` ends `end_to_end=no_test_form` (not proof for a Forms change); a slug given
  with `--form` that is not drawn still fails.
- `first-run` — `node scripts/first_run_all.mjs` runs, with the same `--url`, on a community URL
  `scripts/community_first_run.mjs` (homepage tiles and line, episode order and pages, both feeds, Give and Take
  closed: "Opening soon", an ask and an offer refused 410 and no code sent; Forms: an unknown `/f/` slug in plain
  words, `/form-page` 404, and on a preview the labelled sample with one unticked optional newsletter box, the bot
  check, the honeypot and forms.js, which never sends), and (1) `node scripts/dashboard_first_run.mjs --url <preview>` (or `FIRST_RUN_URL`): public pages load clean; signed out shows nothing; on a preview (or `http://localhost:<port>`, which the dashboard treats as a preview), signs in with the sample identity, sees rows on every tab (the Pipeline board: his six columns, days on every card, a See all per column, no add-to-tracker step), moves one deal a stage from its column's See all (confirmed), reloads, sees it on a second device, opens a deal from the Pipeline (tracker form, notes, steps, ← Pipeline) and saves a note that persists on reload and the second device, builds a team directory and a quote whose roles price from it (price, costs and a provisional margin on the second device), checks the proposal and portal carry no role, person, rate or cost, opens Who can see what, signs out and proves that session dead; checks Help asks for no app key by email and that sample mode refuses to save app keys; then the quote tool: saves settings (hourly cost shown on the second device), a rate-list person and a catalog service's components, walks the five-step quote (a clean first step with the eight kinds of work and no money, settings link or warning; a catalog line and an unfinished custom line that reload on the second device still flagged; the price box empty beside the suggestion; a price saved on step 4; the review step showing the client view), and checks the client view shows services, descriptions and the price with no person, rate, cost, margin or flag; then ticks Virtual events while one of its services is already in (its tile shown part-filled, never ticked) and checks every one of its services arrives once, on the second device. Prints `FIRST_RUN OK`.
- `live-links` — `node scripts/live_links.mjs [--url https://<host> …]` (no `--url` = the three production hosts): fetches each site's home and /privacy (Productions also /work, /what-we-do, /about, /get-in-touch) and fails on a non-200, not exactly one GA4 tag with that site's ID, another site's ID, Clarity or any other tracker, and on Productions a favicon other than the WP mark, a link preview other than the "We make people care" card, or the old preview/client-permission line; on joinwestpeek.com it also reads `/api/member-count` and fails unless the live Join button has a real count (1 or more), printing it (a preview not linked to Network OS may answer 503 and is reported, not failed; cases in `test:lead`). Prints each link and `LIVE_LINKS OK <n> links`. LAND runs it with no `--url` after the deploy; its lines are the live links sent to Scooter (19 Nov 2026: "Please reply with the live links once complete").
- `dashboard:owners` — `node scripts/dashboard_owners.mjs --env preview|production --file <owners JSON outside the repo> [--url https://<site>] [--send]`: writes the owner row (`{"owners":[{"id","name","email"}]}`, Scooter alone) into that environment's D1; an unchanged email keeps his password and sessions; `--send` presses that site's "Forgot it?" for an owner with no password and no unused code. Prints ids and counts only.
  (2) `node scripts/first_run_privacy.mjs --url <preview>`: loads `/privacy` and every sitemap page plus the 404 on each preview given; fails on a missing footer link, an unnamed tool, a missing contact or date, a placeholder or a bad status; then runs `scripts/first_run.mjs` (the GA4 first-run) on the same previews; prints `FIRST_RUN OK` only when both pass.
  GA4 first-run alone: `node scripts/first_run.mjs --url <preview>` (repeatable; or `FIRST_RUN_URL`): loads every sitemap page and the 404 on that host, fails on a page without exactly one GA4 tag with its site's ID or with a placeholder, runs the deployed `wp-analytics.js`/`forms.js` against every link and button (each CTA sends one event carrying only `page_path`; submit buttons send none) and against a stubbed `/api/lead` (form event on success only). Prints `FIRST_RUN OK`. Sends nothing to Google or `/api/lead`.

## Secrets
Per Pages project; set through `pages_env`, never by hand.
- `join-west-peek-main` PREVIEW only: `WP_NETWORK_OS_PREVIEW_URL` + `WP_NETWORK_OS_INTAKE_SECRET`, set by
  `npm run network-os:link-preview` (the runner injects the vault's `WP_NETWORK_OS_INTAKE_SECRET` for it),
  never by hand. Production keeps `WP_NETWORK_OS_INTAKE_URL` + `WP_NETWORK_OS_INTAKE_SECRET` as before.
- Preview copies, as checked by variable name on 29 Dec 2026: all three site projects' previews hold
  `WP_NETWORK_OS_INTAKE_SECRET`; `join-west-peek-main` preview holds no intake URL (the code names the live door);
  `west-peek-ventures` and `west-peek-productions` previews also hold `WP_NETWORK_OS_INTAKE_URL`.
- All three site projects (production): `RESEND_API_KEY` (vault `WP_FORMS_RESEND_API_KEY`), service
  binding `FORMS_MAILER` → `west-peek-forms-mailer`, `FORMS_MAILER_SECRET`, `FORMS_PROBE_SECRET`,
  `FORMS_ALARM_TO` (the alarm addresses; vault `WP_FORMS_ALARM_TO`, never committed), `FORMS_PROBE_CF_TO` (vault `WP_FORMS_PROBE_CF_TO`). The Worker holds
  the same `FORMS_MAILER_SECRET`, `FORMS_PROBE_SECRET`, `FORMS_ALARM_TO` and `RESEND_API_KEY`.
- All three site projects: `TURNSTILE_SITE_KEY` (plain var, public) and `TURNSTILE_SECRET_KEY` (secret), each project its OWN widget (`west-peek-community-leads`, `west-peek-ventures-leads`, `west-peek-productions-leads`; vault `WEST_PEEK_COMMUNITY_TURNSTILE_SITE_KEY` / `_SECRET_KEY`, `WEST_PEEK_VENTURES_TURNSTILE_SITE_KEY` / `_SECRET_KEY`, `WEST_PEEK_PRODUCTIONS_TURNSTILE_SITE_KEY` / `_SECRET_KEY`). Production holds the real keys; preview holds Cloudflare's public test keys (`1x00000000000000000000AA` / `1x0000000000000000000000000000000AA`), which `lead.js` accepts only on a `*.pages.dev` or localhost host. Unset (or the test secret on a real host), every POST is refused 503 `bot_check_not_configured` and the alarm fires (her ruling 23 Nov 2026).
- `west-peek-productions` (dashboard v1.0): `PRODUCTIONS_DB` (D1) and `PRODUCTIONS_TOKEN_KEY`
  are set by `npm run dashboard:setup`, never by hand. `GOOGLE_OAUTH_CLIENT_ID` +
  `GOOGLE_OAUTH_CLIENT_SECRET` (Internal app in his Productions Workspace; Sign in with Google and the
  Drive/Sheets/Gmail/Calendar connection) are HELD in the vault (14 Nov 2026) and set on this project
  through `pages_env`; `first-run` follows the button to Google's own screen and fails on a key Google
  does not know. Dropbox, DocuSign, QuickBooks and Xero keys are not Pages secrets at all: Scooter
  pastes each pair into its box on the dashboard's Connections page (encrypted in that host's D1;
  never emailed, never asked for by email). A Pages secret of the same name, if one is ever set,
  wins over the pasted pair. Redirect URI for every one:
  `https://westpeekproductions.com/dashboard/oauth/callback` and, for this preview,
  `https://work-wpc-c548d043-next.west-peek-productions.pages.dev/dashboard/oauth/callback`. One-time codes
  need the forms' mail sender on this project (`FORMS_MAILER` + `FORMS_MAILER_SECRET`, or
  `RESEND_API_KEY` + `EMAIL_FROM`).
