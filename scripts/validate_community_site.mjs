// joinwestpeek.com community guard (trimmed 10 Nov 2026 to the rules that carry
// risk; the layout and wording pins were cut under the owner's validator bar).
//   - no navigable link from the community site to the sister properties
//     (westpeek.ventures, westpeekproductions.com, westpeek.live): Scooter's
//     20 Sep 2026 rule, same as validate_ventures_isolation.mjs;
//   - no personal address on the site; every form falls back to the routed
//     OS inbox;
//   - The Update: newsletter consent stays a Yes/No radio choice, the fields the
//     lead email and intake row are keyed on stay, and the form is gated
//     server-side (UPDATE_FORM markers + functions/update.js).
// Runs over sites/community AND dist/community.
//
// Usage: node scripts/validate_community_site.mjs

import fs from "node:fs";
import path from "node:path";
import { winnersLanding } from "./lib/winners_landing.mjs";
import { GIVE_TAKE_OPEN } from "../functions/_lib/give-take.mjs";

const root = process.cwd();
const errors = [];
let checks = 0;
const check = () => { checks += 1; };
const FORBIDDEN_HOSTS = new Set(["westpeek.ventures", "www.westpeek.ventures", "westpeekproductions.com", "www.westpeekproductions.com", "westpeek.live", "www.westpeek.live"]);

function htmlFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) htmlFiles(abs, acc);
    else if (entry.name.endsWith(".html") && entry.name !== "404.html") acc.push(abs);
  }
  return acc;
}
// The site words editor's marks (data-edit / data-edit-img, scripts/site_words_key.mjs) are attributes
// only; the words and markup these checks pin are read with the marks taken out, so a mark never
// changes what a rule here means.
const readPage = (f) => fs.readFileSync(f, "utf8").replace(/ data-edit(?:-img)?="[^"]*"/g, "");
function rel(p) { return path.relative(root, p).split(path.sep).join("/"); }

function checkTree(label, dir, isBuilt) {
  const files = htmlFiles(dir);
  if (!files.length) { errors.push(`${label}: no HTML pages under ${dir}`); return; }

  for (const abs of files) {
    const r = rel(abs);
    const rDir = path.relative(dir, abs).split(path.sep).join("/");
    const html = fs.readFileSync(abs, "utf8");

    // Sister-property navigation. JSON-LD is structured data, not navigation, so
    // <script> blocks are stripped before the scan.
    const withoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, "");
    check();
    for (const m of withoutScripts.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["']/gi)) {
      let host;
      try { host = new URL(m[1], "https://joinwestpeek.com/").hostname; } catch { continue; }
      if (FORBIDDEN_HOSTS.has(host)) errors.push(`${r}: navigable link to sister property ${m[1]}`);
    }

    // No personal address on the community site (28 Sep 2026): the "if the
    // form fails, email scooter@..." line is gone, and every form names a firm
    // inbox for its failure fallback - os@joinwestpeek.com, the West Peek OS
    // inbox, which is routed - so forms.js's default (a personal address) can
    // never be what a visitor sees here.
    check();
    if (/scooter@westpeek\.ventures/i.test(withoutScripts)) errors.push(`${r}: shows scooter@westpeek.ventures. No personal address on the community site; forms fall back to os@joinwestpeek.com.`);
    for (const m of withoutScripts.matchAll(/<form\b[^>]*data-westpeek-form[^>]*>/gi)) {
      check();
      const fb = /data-fallback-email="([^"]*)"/.exec(m[0])?.[1] || "";
      if (fb !== "os@joinwestpeek.com") errors.push(`${r}: a data-westpeek-form has data-fallback-email="${fb}", expected os@joinwestpeek.com (the routed OS inbox) so a failed send never shows a personal address.`);
    }
  }

  // The Update: gated markup present, and the Function that strips it exists.
  const updatePath = path.join(dir, "update.html");
  check();
  if (fs.existsSync(updatePath)) {
    const updateHtml = fs.readFileSync(updatePath, "utf8");
    if (!updateHtml.includes("<!-- UPDATE_FORM_START -->") || !updateHtml.includes("<!-- UPDATE_FORM_END -->")) {
      errors.push(`${label}: update.html is missing the UPDATE_FORM_START/END markers functions/update.js needs to gate the form server-side.`);
    }
    // Newsletter consent is a Yes/No radio choice, never a text box; the field
    // names the lead email and the Network OS intake read stay the same.
    const shareInputs = [...updateHtml.matchAll(/<input\b[^>]*name="okay_to_share_publicly"[^>]*>/g)].map((m) => m[0]);
    check();
    if (shareInputs.length !== 2 || !shareInputs.every((t) => /type="radio"/.test(t)) || !shareInputs.some((t) => /value="Yes"/.test(t)) || !shareInputs.some((t) => /value="No"/.test(t))) {
      errors.push(`${label}: update.html's okay_to_share_publicly must be exactly two radio inputs, Yes and No (found ${shareInputs.length}).`);
    }
    for (const name of ["name", "email", "company", "role", "city", "win_or_progress", "help_needed", "current_challenge", "introduction_requested", "workshop_topics", "dinner_city", "community_shoutout", "okay_to_share_publicly", "additional_context"]) {
      check();
      if (!new RegExp(`name="${name}"`).test(updateHtml)) errors.push(`${label}: update.html lost the field name "${name}" the lead email and intake row are keyed on.`);
    }
    // A confirmed Update is answered with a visible thank-you panel that
    // replaces the whole wizard, not a one-line status (28 Sep 2026).
    check();
    if (!/data-success-panel="#update-form-wrap"/.test(updateHtml)) errors.push(`${label}: update.html's form no longer opts into the thank-you panel (data-success-panel="#update-form-wrap").`);
    if (!/data-success-title="[^"]+"/.test(updateHtml)) errors.push(`${label}: update.html's form has no data-success-title for the thank-you panel.`);
  }
  check();
  const updateFn = path.join(root, "functions", "update.js");
  if (!fs.existsSync(updateFn)) errors.push(`${label}: functions/update.js is missing — the Update form would ship ungated on production.`);
  else {
    const fnSrc = fs.readFileSync(updateFn, "utf8");
    if (!/UPDATE_FORM_START/.test(fnSrc) || !/pages\.dev/.test(fnSrc)) {
      errors.push(`functions/update.js: does not reference the UPDATE_FORM markers or the *.pages.dev preview exemption.`);
    }
  }

  console.log(`${label}: ${files.length} page(s) checked: no sister-property links, no personal address, Update consent and gate intact`);
}

checkTree("sites", path.join(root, "sites", "community"), false);
checkTree("dist", path.join(root, "dist", "community"), true);

// His Give & Take words, 1 Dec 2026, on the homepage tile and /give-and-take alike.
const GT_DESCRIPTION = "Tell us one thing you could use help with. Then read what others have asked for and tell us if you can help. Help can look like giving honest feedback, making the right introduction, or sharing your experience on a call. We post every ask anonymously, and we only make an introduction when you both say yes.";

// Scooter, 1 Dec 2026, on every community page:
//  - "it's 'Give & Take' with the ampersand in the heading everywhere": no visible "Give and Take" in
//    a menu, title, breadcrumb or heading;
//  - the link preview is the "west peek." wordmark card (his file, 1200x630 PNG), never the old card.
function checkEveryPage(label, dir) {
  const shareFile = path.join(dir, "assets", "img", "og-west-peek-wordmark.png");
  check();
  if (!fs.existsSync(shareFile)) errors.push(`${label}: assets/img/og-west-peek-wordmark.png (his share card) is missing`);
  else {
    const b = fs.readFileSync(shareFile);
    const png = b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    if (!png || b.readUInt32BE(16) !== 1200 || b.readUInt32BE(20) !== 630) errors.push(`${label}: the share card must be a 1200x630 PNG`);
  }
  const pages = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== "assets") walk(p); } else if (e.name.endsWith(".html")) pages.push(p); } };
  walk(dir);
  for (const f of pages) {
    const rel = path.relative(dir, f);
    const html = fs.readFileSync(f, "utf8");
    const visible = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<script[\s\S]*?<\/script>/g, " ");
    check();
    if (/>\s*Give and Take\s*<|<title>Give and Take|content="Give and Take|\/ Give and Take</.test(visible)) errors.push(`${label}/${rel}: shows "Give and Take"; his heading is "Give & Take"`);
    if (rel === "404.html" || /name="robots" content="noindex/.test(html) && !/og:image/.test(html)) continue;
    check();
    const og = [...html.matchAll(/<meta (?:property="og:image"|name="twitter:image") content="([^"]+)"/g)].map((m) => m[1]);
    if (og.length && og.some((u) => u !== "https://joinwestpeek.com/assets/img/og-west-peek-wordmark.png")) errors.push(`${label}/${rel}: the link preview must be the wordmark card, not ${og.find((u) => !u.endsWith("og-west-peek-wordmark.png"))}`);
    if (/<meta property="og:image"/.test(html) && !/<meta name="twitter:image" content="https:\/\/joinwestpeek\.com\/assets\/img\/og-west-peek-wordmark\.png"/.test(html)) errors.push(`${label}/${rel}: has og:image but lacks twitter:image for the wordmark share card`);
    if (/og-good-people/.test(html)) errors.push(`${label}/${rel}: still names the old share card`);
    const navMatch = /<div class="wpc-nav__links">([\s\S]*?)<\/div>/.exec(html);
    if (navMatch) {
      check();
      const navItems = [...navMatch[1].matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => `${m[1]}=${m[2].trim()}`);
      const wantNav = "/episodes=Podcast|/update=Update|/pitch=Pitch|/workshops=Workshops|/give-and-take=Give &amp; Take";
      if (navItems.join("|") !== wantNav) errors.push(`${label}/${rel}: top nav is [${navItems.join(" | ")}], expected [${wantNav}]`);
    }
  }
}
checkEveryPage("sites", path.join(root, "sites", "community"));
checkEveryPage("dist", path.join(root, "dist", "community"));

// His FAQs, word for word (1 Dec 2026), in his order; the last answer ends in "Read our history",
// which opens the About section. And each released episode carries the one line that replaced
// "Out now" on the Podcasts tile.
function checkFaqsAndEpisodes() {
  const data = (n) => JSON.parse(fs.readFileSync(path.join(root, "sites", "community", "assets", "data", n), "utf8"));
  const faqs = data("faqs.json");
  const qs = ["Who is West Peek for?", "What is West Peek?", "Is it free?", "What is Give & Take?", "What do you do with my information?", "How can I get involved?", "Who runs West Peek?"];
  check();
  if (faqs.map((f) => f.q).join("|") !== qs.join("|")) errors.push(`assets/data/faqs.json: the questions are [${faqs.map((f) => f.q).join(" | ")}], his are [${qs.join(" | ")}]`);
  check();
  if (faqs.some((f) => typeof f.a !== "string" || f.a.trim().length < 20)) errors.push("assets/data/faqs.json: every question needs his answer");
  check();
  const who = faqs.find((f) => f.q === "Who runs West Peek?");
  if (!who || who.link?.label !== "Read our history" || who.link?.href !== "/#about") errors.push('assets/data/faqs.json: "Who runs West Peek?" must end with "Read our history", linking to the About section (/#about)');
  check();
  if (faqs.some((f) => f.a.includes("Give and Take"))) errors.push('assets/data/faqs.json: an answer says "Give and Take"; his words are "Give & Take"');
  const js = fs.readFileSync(path.join(root, "sites", "community", "assets", "community.js"), "utf8");
  check();
  if (/'Out now'/.test(js)) errors.push("community.js: the Podcasts tile still says \"Out now\"; each episode shows its one line (Scooter, 1 Dec 2026)");
  check();
  for (const ep of data("episodes.json")) if (ep.youtube && !(typeof ep.line === "string" && ep.line.trim().length >= 20)) errors.push(`assets/data/episodes.json: episode ${ep.number} (${ep.guest}) is released but has no one-line description`);
  check();
  // One open at a time on a phone (1 Dec 2026): the menu, the tiles, the pitch winner cards and the
  // history rows all join the same group, and only a phone-sized or no-hover screen closes the others.
  const joins = (js.match(/joinGroup\(/g) || []).length;
  if (joins < 5 || !/matchMedia\('\(max-width: 760px\), \(hover: none\)'\)/.test(js) || !/if \(pinned\) opening\(btn\);/.test(js) || !/if \(open\) navOpening\(null\);/.test(js) || !/if \(!open\) cardOpening\(card\);/.test(js)) errors.push("community.js: on a phone, opening the menu, a tile, a winner card or a history row must close the one that is open (joinGroup)");
  check();
  if (!/function openTileById\(/.test(js) || !/window\.location\.hash === '#' \+ id/.test(js)) errors.push("community.js: same-page tile links (like Read our history -> /#about) must reopen the target tile even when the hash already matches");
  check();
  if (!/'Join the other ' \+ n\.toLocaleString\('en-US'\) \+ ' community members'/.test(js) || !/fetch\('\/api\/member-count'/.test(js)) errors.push('community.js: the Join button must read "Join the other X community members" from /api/member-count');
  // A preview without the count says why in a marked "Preview only" line, gated on a BRANCH preview
  // host (4+ labels on pages.dev, or localhost), so the live site can never show it.
  if (!js.includes("var countPreview = /^localhost$|^127\\.0\\.0\\.1$/.test(countHost) || (/\\.pages\\.dev$/.test(countHost) && countHost.split('.').length >= 4);")
    || !js.includes("if (!countPreview || btn.getAttribute('data-count-note')) return;")
    || !js.includes('Preview only: this button reads "Join the other X community members"')) errors.push('community.js: the Join button\'s "Preview only" count note must show only on a branch preview or localhost (countPreview), never on the live site');
}
checkFaqsAndEpisodes();

// /about, Scooter 25 Dec 2026: it starts at Origin (no hero, no date subheading), his two paragraphs
// word for word, and the flyer lists follow directly (no Event History heading).
function checkAbout(label, dir) {
  const file = path.join(dir, "about.html");
  if (!fs.existsSync(file)) { errors.push(`${label}: about.html is missing`); return; }
  // The page body only: the title and meta description were not part of his ask.
  const html = readPage(file).replace(/^[\s\S]*?<body[^>]*>/, "").replace(/ data-edit="[^"]*"/g, "");
  check();
  if (/The history of West Peek<\/h1>|West Peek began on Sunday|>March 22, 2020<|Event History|virtual events during the 2020 pandemic/.test(html)) errors.push(`${label}/about.html: a removed heading or paragraph is back (old hero, date subheading or Event History)`);
  check();
  const want = /<h1 class="wpc-section__tag" data-accent="about">Origin<\/h1>\s*<p>On Sunday, March 22, 2020, 5,000 people virtually gathered for QuarantineCon, a digital conference held the first weekend of the global pandemic where creatives, entrepreneurs and professionals came to learn, partner and connect\. We listened to medical professionals, investors and creatives, and left inspired\. We saw the power of community while building your dreams, and West Peek is the continuation of that\.<\/p>\s*<p>From there we hosted 30\+ virtual events through 2020 and early 2021, career fairs to mental health days\. Below are the community's own flyers from the time\.<\/p>\s*<div class="wpc-history-list" id="history-list"><\/div>/;
  if (!want.test(html)) errors.push(`${label}/about.html: Origin must be the h1, then his two paragraphs word for word, then the flyer lists directly`);
  // His copy says "Below are the community's own flyers": a failed load says so instead of showing nothing.
  check();
  const js = fs.readFileSync(path.join(dir, "assets", "community.js"), "utf8");
  if (!/historyList\.textContent = 'The flyers could not be loaded just now\./.test(js)) errors.push(`${label}/assets/community.js: a failed flyer load leaves the /about list blank`);
}

// The homepage, Scooter 27 Nov 2026. Each rule here is his words, checked on the built page too.
function checkHomepage(label, dir) {
  const file = path.join(dir, "index.html");
  if (!fs.existsSync(file)) { errors.push(`${label}: index.html is missing`); return; }
  const html = readPage(file);
  const text = (h) => h.replace(/<[^>]*>/g, " ").replace(/&[a-z]+;|&#\d+;/g, " ").replace(/\s+/g, " ").trim();
  // Six tiles, his order.
  check();
  const order = [...html.matchAll(/<section class="wpc-tile" data-tile="([a-z]+)"/g)].map((m) => m[1]);
  // Plus FAQs after Workshops (Scooter, 28 Nov 2026, 12:48 UTC: "Add an FAQs section after Workshops, in the same style").
  const want = ["about", "values", "give", "podcasts", "pitch", "workshops", "faq"];
  if (order.join() !== want.join()) errors.push(`${label}/index.html: tiles are [${order.join(", ")}]; Scooter's order is [${want.join(", ")}]`);
  check();
  const titles = [...html.matchAll(/class="wpc-tile__btn"[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1].replace(/<span class="wpc-dot"[^>]*>\.<\/span>/, "").replace(/<[^>]+>/g, ""));
  if (titles.join("|") !== "About|Core Values|Give &amp; Take|Podcasts|Pitch Competitions|Workshops|FAQs") errors.push(`${label}/index.html: tile titles are "${titles.join(" | ")}"`);
  // A coloured period after every tile title (Scooter, 28 Nov 2026: "About., Core Values., and so on").
  check();
  const dotted = (html.match(/class="wpc-tile__btn"[^>]*><span>[^<]*<span class="wpc-keep">[^<\s]+<span class="wpc-dot" aria-hidden="true">\.<\/span><\/span><\/span><\/button>/g) || []).length;
  if (dotted !== 7) errors.push(`${label}/index.html: ${dotted} of 7 tile titles carry the coloured period (Scooter: "a coloured period after each tile title")`);
  // The wordmark is his image: lowercase "west peek" with the period in olive (Scooter, 28 Nov 2026).
  check();
  if (!/<h1 class="wpc-hero__mark">west peek<span class="wpc-dot">\.<\/span><\/h1>/.test(html)) errors.push(`${label}/index.html: the hero wordmark must be "west peek" lowercase with the olive period (his image), not "${(/<h1 class="wpc-hero__mark">([\s\S]*?)<\/h1>/.exec(html) || [])[1]}"`);
  // Each tile title is a real button that controls its panel.
  check();
  for (const m of html.matchAll(/<button type="button" class="wpc-tile__btn"[^>]*aria-controls="([^"]+)"/g)) {
    if (!html.includes(`id="${m[1]}"`)) errors.push(`${label}/index.html: tile button controls #${m[1]}, which does not exist`);
  }
  if ((html.match(/class="wpc-tile__btn"[^>]*aria-expanded=/g) || []).length !== 7) errors.push(`${label}/index.html: every tile title must be a button with aria-expanded`);
  // Core Values: his four values, word for word, in his order. 28 Nov 2026, 12:48 UTC: only the
  // first sentence of each, and the third is "Progress Over Perfection". The three proposed on
  // 27 Nov and the two-sentence versions must not come back.
  check();
  const values = [...html.matchAll(/<dt>([^<]+)<\/dt><dd>([^<]+)<\/dd>/g)].map((m) => [m[1], m[2].replace(/&rsquo;/g, "\u2019")]);
  const hisValues = [
    ["Integrity First", "We operate with honesty, transparency, and accountability."],
    ["Authentic Connection", "We prioritize genuine human relationships over transactional networking."],
    ["Progress Over Perfection", "We believe in taking initiative, embracing experimentation, and learning through doing."],
    ["Community Over Competition", "We believe there is enough opportunity for everyone."],
  ];
  if (JSON.stringify(values) !== JSON.stringify(hisValues)) {
    const at = hisValues.findIndex((v, i) => JSON.stringify(v) !== JSON.stringify(values[i]));
    errors.push(`${label}/index.html: Core Values differ from his words at value ${at + 1}: page has ${JSON.stringify(values[at] || null)}, his is ${JSON.stringify(hisValues[at] || null)} (${values.length} of 4 values on the page)`);
  }
  // About is his paragraph, word for word (Scooter, 1 Dec 2026), its button reads "Our history", and
  // the 2020 story is gone (28 Nov 2026).
  check();
  const about = "West Peek is a community for creatives, professionals, and entrepreneurs to learn, partner, and connect. We believe good people should meet good people, and together we can accomplish our goals. To accomplish your biggest dreams, you need like-minded people who can help you along the way.";
  const aboutTile = (/data-tile="about"[\s\S]*?<\/section>/.exec(html) || [""])[0];
  if (!aboutTile.includes(about)) errors.push(`${label}/index.html: the About tile is not his paragraph, word for word`);
  check();
  if (!/<a class="wpc-btn" href="\/about">Our history<\/a>/.test(aboutTile)) errors.push(`${label}/index.html: the About button must read "Our history" and open /about`);
  // Pitch Competitions: the button reads "Apply now" and opens the application (1 Dec 2026).
  check();
  const pitchTile = (/data-tile="pitch"[\s\S]*?<\/section>/.exec(html) || [""])[0];
  if (!/<a class="wpc-btn" href="https:\/\/airtable\.com\/[^"]+" target="_blank" rel="noopener">Apply now<\/a>/.test(pitchTile)) errors.push(`${label}/index.html: the Pitch Competitions button must read "Apply now" and open the application`);
  // Workshops: "Coming soon" for now (1 Dec 2026), with no button or calendar list.
  check();
  const workshopTile = (/data-tile="workshops"[\s\S]*?<\/section>/.exec(html) || [""])[0];
  if (!/<p class="wpc-soon[^"]*">Coming soon<\/p>/.test(workshopTile) || /wpc-btn|id="tile-upcoming"/.test(workshopTile)) errors.push(`${label}/index.html: the Workshops tile must say "Coming soon" and carry no button or calendar list`);
  if (/2020|pandemic/.test(text(aboutTile))) errors.push(`${label}/index.html: the About tile still tells the 2020 story ("that is history, not the About")`);
  // The sign-up form sits in the hero under the line (Scooter, 28 Nov 2026); his fields and line,
  // 1 Dec 2026: name, email, city, "What describes you best?" (entrepreneur, creative, professional,
  // investor, student; a student is asked for their college or university), "Where do you work?",
  // "What are you looking to accomplish in the next 12 months?"; the button carries the live count;
  // no red "Join the community" button; it posts to /api/lead as community_join_home with the bot
  // check and the OS-inbox fallback.
  check();
  const hero = (/<header class="wpc-hero"[\s\S]*?<\/header>/.exec(html) || [""])[0];
  const signup = (/<form class="wpc-signup"[\s\S]*?<\/form>/.exec(hero) || [""])[0];
  if (!signup) errors.push(`${label}/index.html: the hero has no sign-up form under the line`);
  else {
    const names = [...signup.matchAll(/<(?:input|select|textarea)[^>]*name="([a-z_]+)"/g)].map((m) => m[1]).filter((n) => !["site", "lead_type", "_gotcha"].includes(n));
    if (names.join() !== "name,email,city,role,college,company,description") errors.push(`${label}/index.html: the sign-up fields are [${names.join(", ")}], his are name, email, city, role, college (students), company ("Where do you work?"), description (12-month goal)`);
    const labelFor = (id) => ((new RegExp(`<label for="${id}">([^<]+)</label>`)).exec(signup) || [])[1];
    if (labelFor("su-role") !== "What describes you best?" || labelFor("su-company") !== "Where do you work?" || labelFor("su-goal") !== "What are you looking to accomplish in the next 12 months?") errors.push(`${label}/index.html: the sign-up labels must be his: "What describes you best?", "Where do you work?", "What are you looking to accomplish in the next 12 months?"`);
    const roles = [...((/<select id="su-role"[\s\S]*?<\/select>/.exec(signup) || [""])[0]).matchAll(/<option>([^<]+)<\/option>/g)].map((m) => m[1]);
    if (roles.join() !== "Entrepreneur,Creative,Professional,Investor,Student") errors.push(`${label}/index.html: "What describes you best?" offers [${roles.join(", ")}], his are Entrepreneur, Creative, Professional, Investor, Student`);
    if (!/<select id="su-role" name="role" required data-student-toggle="su-college-field">/.test(signup) || !/id="su-college-field"/.test(signup)) errors.push(`${label}/index.html: picking Student must open the college or university box (data-student-toggle)`);
    if (!/<button type="submit" class="wpc-btn wpc-signup__join" id="signup-join" data-member-count>Join West Peek<\/button>/.test(signup)) errors.push(`${label}/index.html: the Join button must carry data-member-count and read "Join West Peek" until the live count arrives`);
    const intro = "Roughly 5,000 operators, investors, creators, and builders are in the community. It&rsquo;s free to join and we&rsquo;ll only email you when we want to introduce you to new ideas, opportunities, or relationships that can benefit you.";
    const introAt = hero.indexOf(`<p class="wpc-signup__intro" id="signup-intro">${intro}</p>`);
    if (introAt < 0 || introAt > hero.indexOf("<form class=\"wpc-signup\"")) errors.push(`${label}/index.html: his line must sit above the sign-up form, word for word`);
    if (!/name="lead_type" value="community_join_home"/.test(signup)) errors.push(`${label}/index.html: the sign-up form must post lead_type community_join_home`);
    if (!/action="\/api\/lead"/.test(signup) || !/data-bot-check="turnstile"/.test(signup)) errors.push(`${label}/index.html: the sign-up form must post to /api/lead with the bot check`);
    if (hero.indexOf("wpc-signup") < hero.indexOf('id="hero-title"')) errors.push(`${label}/index.html: the sign-up form must come after the wordmark and its line`);
  }
  if (/wpc-hero__cta|>Join the community</.test(hero)) errors.push(`${label}/index.html: the hero still carries the "Join the community" button he asked to replace`);
  // FAQs: never an invented question. The tile's content comes only from assets/data/faqs.json.
  check();
  const faqTile = (/data-tile="faq"[\s\S]*?<\/section>/.exec(html) || [""])[0];
  if (/<dt>|<dd>/.test(faqTile)) errors.push(`${label}/index.html: the FAQs tile carries questions in markup; they come only from assets/data/faqs.json (his words)`);
  // Give and Take: his line under the title, the board link and the ask box.
  check();
  if (!html.includes("Ask for what you need. Give what you can.")) errors.push(`${label}/index.html: the Give and Take tile lacks "Ask for what you need. Give what you can."`);
  check();
  const gtDescription = GT_DESCRIPTION;
  if (!html.includes(gtDescription)) errors.push(`${label}/index.html: the Give and Take tile lacks his description, word for word`);
  // Closed for the first launch (Scooter, 28 Nov 2026: "show 'Opening soon' and no form ... keep the
  // form built behind it"). The source keeps the ask box and the board link inside <!--GT:open-->;
  // the built page carries "Opening soon" and no form, link or field that takes a name or an email.
  check();
  if (label === "sites") {
    const openBlock = (/<!--GT:open-->([\s\S]*?)<!--\/GT:open-->/.exec(html) || [])[1] || "";
    if (!/name="lead_type" value="give_and_take_ask"/.test(openBlock)) errors.push(`${label}/index.html: the ask box must stay built inside <!--GT:open--> for the day Give and Take opens`);
    if (!/href="\/give-and-take"[^>]*>See who you can help</.test(openBlock)) errors.push(`${label}/index.html: the "See who you can help" link must stay inside <!--GT:open-->`);
    const closedBlock = (/<!--GT:closed-->([\s\S]*?)<!--\/GT:closed-->/.exec(html) || [])[1] || "";
    if (!/href="\/nye"/.test(closedBlock) || /Opening soon/.test(closedBlock)) errors.push(`${label}/index.html: the closed Give and Take block must link to /nye, not say "Opening soon" (Scooter, 28 Dec 2026)`);
  } else if (!GIVE_TAKE_OPEN) {
    const giveTile = (/data-tile="give"[\s\S]*?<\/section>/.exec(html) || [""])[0];
    if (!/href="\/nye"/.test(giveTile) || />Opening soon</.test(giveTile)) errors.push(`${label}/index.html: while Give and Take is closed its tile must link to /nye, not say "Opening soon"`);
    if (/give_and_take_(ask|offer)|<form[^>]*>[\s\S]*?<\/form>|name="email"|See who you can help/.test((/data-tile="give"[\s\S]*?<\/section>/.exec(html) || [""])[0])) errors.push(`${label}/index.html: Give and Take is closed but the built tile still carries a form, a field or the board link`);
    if (/<!--\/?GT:/.test(html)) errors.push(`${label}/index.html: a Give and Take marker survived the build`);
  }
  // The proposed description he did not approve (his answer, 27 Nov 22:38 UTC: the line under the
  // title is his own words) never ships, here or on /give-and-take.
  check();
  for (const page of ["index.html", "give-and-take.html"]) {
    const f = path.join(dir, page);
    if (fs.existsSync(f) && fs.readFileSync(f, "utf8").includes("Tell us one thing you need help with")) errors.push(`${label}/${page}: carries the Give and Take description Scooter did not approve`);
  }
  // No "hover on a computer, tap on a phone" instruction anywhere (Scooter: "Hover and tap should just work").
  check();
  if (/\b(hover|tap)\b[^.<]{0,60}\b(computer|phone|tap|hover)\b/i.test(text(html))) errors.push(`${label}/index.html: shows a hover/tap instruction; Scooter: "Don't show any 'hover on a computer, tap on a phone' instruction on the page"`);
  // The hero: the wordmark, then ONE rotating line through his four phrases, in his order.
  check();
  const phrases = (() => { try { return JSON.parse((/data-phrases='([^']+)'/.exec(html) || [])[1] || "[]"); } catch { return []; } })();
  const his = ["Good people should meet good people.", "We’re a community where you get introduced to new ideas, opportunities, and relationships.", "We’re a space for entrepreneurs, creatives and professionals.", "We help you feel less lonely building companies."];
  if (phrases.join("|") !== his.join("|")) errors.push(`${label}/index.html: the rotating line is [${phrases.join(" | ")}], not his four phrases in order`);
  if (!/id="hero-line">Good people should meet good people\.</.test(html)) errors.push(`${label}/index.html: the line's real text (no-JS, reduced motion, screen readers) must be the first phrase`);
  if ((html.match(/data-phrases=/g) || []).length !== 1) errors.push(`${label}/index.html: there must be exactly one rotating line`);
}

// /give-and-take while closed: his line, his description, "Opening soon", and on the built page no
// ask box, no board and no offer form (nothing collects a name, an email or an ask).
function checkGiveTakePage(label, dir) {
  const f = path.join(dir, "give-and-take.html");
  check();
  if (!fs.existsSync(f)) { errors.push(`${label}/give-and-take.html is missing`); return; }
  const html = readPage(f);
  if (!html.includes(GT_DESCRIPTION)) errors.push(`${label}/give-and-take.html: lacks his description, word for word`);
  check();
  if (!/<h1>Give &amp; Take<\/h1>/.test(html)) errors.push(`${label}/give-and-take.html: the heading must read "Give & Take" (his ampersand)`);
  check();
  if (label === "sites") {
    const openBlock = (/<!--GT:open-->([\s\S]*?)<!--\/GT:open-->/.exec(html) || [])[1] || "";
    for (const need of ['value="give_and_take_ask"', 'value="give_and_take_offer"', 'id="gt-board"']) if (!openBlock.includes(need)) errors.push(`${label}/give-and-take.html: ${need} must stay built inside <!--GT:open-->`);
  } else if (!GIVE_TAKE_OPEN) {
    if (!/>Opening soon<\/p>/.test(html)) errors.push(`${label}/give-and-take.html: closed but does not say "Opening soon"`);
    if (/<form|give_and_take_(ask|offer)|id="gt-board"|name="email"/.test(html)) errors.push(`${label}/give-and-take.html: closed but the built page still carries a form, a field or the board`);
  }
}
checkGiveTakePage("sites", path.join(root, "sites", "community"));
checkGiveTakePage("dist", path.join(root, "dist", "community"));

// The Give & Take and Forms privacy section (Scooter, 1 Dec 2026: "send me the privacy paragraph so I
// can approve the words first ... Once ... I've approved the privacy words and they're up, open Give &
// Take"). It is built inside <!--GT:open--> so it goes up with the opening and never before; Give &
// Take can never open while the section's words are still the unapproved draft.
function checkGiveTakePrivacy(label, dir) {
  const f = path.join(dir, "privacy.html");
  check();
  if (!fs.existsSync(f)) { errors.push(`${label}/privacy.html is missing`); return; }
  const html = fs.readFileSync(f, "utf8");
  const section = /<section id="give-take-forms-privacy" data-privacy-words="([^"]*)">([\s\S]*?)<\/section>/.exec(html);
  if (label === "sites") {
    const openBlock = (/<!--GT:open-->([\s\S]*?)<!--\/GT:open-->/.exec(html) || [])[1] || "";
    if (!section || !openBlock.includes('id="give-take-forms-privacy"')) errors.push(`${label}/privacy.html: the Give & Take and Forms privacy section must stay built inside <!--GT:open-->`);
    else for (const need of ["24 months after the form closes", "12 months after the ask is introduced, declined or taken down", "separate, starts unticked and is optional", "only after you both say yes"]) {
      if (!section[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").includes(need)) errors.push(`${label}/privacy.html: the Give & Take privacy section lacks "${need}" (his retention and consent answers, 28 Nov 2026)`);
    }
  }
  check();
  if (GIVE_TAKE_OPEN) {
    if (!section) errors.push(`${label}/privacy.html: Give & Take is open but the privacy page lacks its Give & Take and Forms section`);
    else if (!/^approved \d{4}-\d{2}-\d{2}$/.test(section[1])) errors.push(`${label}/privacy.html: Give & Take cannot open while its privacy words are "${section[1]}"; Scooter approves the words first`);
  } else if (label === "dist" && section) {
    errors.push(`${label}/privacy.html: Give & Take is closed but the built privacy page carries its Give & Take section`);
  }
}
checkGiveTakePrivacy("sites", path.join(root, "sites", "community"));
checkGiveTakePrivacy("dist", path.join(root, "dist", "community"));

// The motion is off under prefers-reduced-motion: the stylesheet's reduced-motion block turns off
// every transition and the tile/button transforms (lift, spring, rise, squish).
function checkReducedMotion() {
  check();
  const css = fs.readFileSync(path.join(root, "sites", "community", "assets", "community.css"), "utf8");
  const block = (/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css) || [])[1] || "";
  if (!/transition: none !important/.test(block)) errors.push("community.css: the reduced-motion block does not turn transitions off");
  for (const sel of [".wpc-tile:hover", ".wpc-btn:active", ".wpc-rise"]) if (!block.includes(sel)) errors.push(`community.css: the reduced-motion block does not reset ${sel}`);
  if (!/transform: none !important/.test(block)) errors.push("community.css: the reduced-motion block does not reset transforms");
  const js = fs.readFileSync(path.join(root, "sites", "community", "assets", "community.js"), "utf8");
  if (!/function heroTyping\(\)[\s\S]{0,900}if \(reduceMotion\) return;/.test(js)) errors.push("community.js: the typing line must not start under prefers-reduced-motion");
}

// A tile title never runs into its chevron. The chevron is absolutely placed at `right: R` and is
// 14px wide (about 1rem rotated), so every rule that sets the tile button's padding must leave a
// right lane of at least R + 1.6rem. A bare 3-value shorthand in the phone block once set the right
// padding to 1.15rem and "Pitch Competitions." ran its period into the chevron at 390px.
function checkTileChevronLane() {
  check();
  const css = fs.readFileSync(path.join(root, "sites", "community", "assets", "community.css"), "utf8");
  const rem = (v) => { const m = /^([\d.]+)(rem|px)?$/.exec(String(v).trim()); return m ? Number(m[1]) / (m[2] === "px" ? 16 : 1) : NaN; };
  const phoneAt = css.indexOf("@media (max-width: 480px) {");
  const phoneEnd = phoneAt < 0 ? -1 : css.indexOf("\n}", phoneAt);
  const inPhone = (i) => phoneAt >= 0 && i > phoneAt && i < phoneEnd;
  const inOtherMedia = (i) => { const at = css.lastIndexOf("@media", i); return at >= 0 && at !== phoneAt && css.indexOf("\n}", at) > i; };
  // Apply the tile button rules in cascade order: desktop = every rule outside @media; phone = desktop
  // then the 480px block.
  const lanes = { desktop: { pad: NaN, chev: NaN }, phone: { pad: NaN, chev: NaN } };
  for (const m of css.matchAll(/\.wpc-tile__btn(::after)? \{([^}]*)\}/g)) {
    if (inOtherMedia(m.index) && !inPhone(m.index)) continue;
    const scopes = inPhone(m.index) ? ["phone"] : ["desktop", "phone"];
    for (const decl of m[2].split(";")) {
      const [k, ...v] = decl.split(":"); const key = (k || "").trim(); const val = v.join(":").trim();
      for (const sc of scopes) {
        if (m[1] && key === "right") lanes[sc].chev = rem(val);
        if (!m[1] && key === "padding") { const p = val.split(/\s+/); lanes[sc].pad = rem(p.length === 1 ? p[0] : p[1]); }
        if (!m[1] && key === "padding-right") lanes[sc].pad = rem(val);
      }
    }
  }
  for (const [sc, { pad, chev }] of Object.entries(lanes)) {
    if (Number.isNaN(pad) || Number.isNaN(chev)) { errors.push(`community.css: could not read the ${sc} tile button padding and chevron position`); continue; }
    const need = chev + 1.6;
    if (pad < need) errors.push(`community.css: on ${sc} the tile button's right padding is ${pad}rem but its chevron sits at right ${chev}rem and needs ${need}rem; the tile title runs into the chevron`);
  }
  // The olive period is an inline-block (it hops), and Chrome may break a line before an inline-block
  // even after a word joiner, so at 390px "Pitch Competitions" left its period alone on a second line.
  // Each tile's last word and its period sit in one .wpc-keep span that never wraps.
  if (!/\.wpc-keep \{[^}]*white-space: nowrap/.test(css)) errors.push("community.css: .wpc-keep must be white-space: nowrap, or a tile's period can wrap onto a line of its own");
  for (const [label, dir] of [["sites", path.join(root, "sites", "community")], ["dist", path.join(root, "dist", "community")]]) {
    const f = path.join(dir, "index.html");
    if (!fs.existsSync(f)) continue;
    const btns = [...fs.readFileSync(f, "utf8").matchAll(/<button[^>]*class="wpc-tile__btn"[^>]*>([\s\S]*?)<\/button>/g)];
    if (btns.length < 7) errors.push(`${label}/index.html: expected the 7 homepage tiles, read ${btns.length}`);
    for (const [, inner] of btns) {
      if (!/<span class="wpc-keep">[^<\s]+<span class="wpc-dot" aria-hidden="true">\.<\/span><\/span><\/span>$/.test(inner)) errors.push(`${label}/index.html: the tile "${inner.replace(/<[^>]+>/g, "").trim()}" does not keep its last word and period together, so on a phone the period can wrap onto a line of its own`);
    }
  }
}

// Give and Take and forms made in Network OS never write the contacts tab directly (Scooter, 27 and
// 28 Nov 2026: review first), while the Join form still does; and the board never passes on a name or
// an email, whatever Network OS sends. Executed, not pattern-matched.
async function checkGiveTake() {
  const lead = await import(path.join(root, "functions", "api", "lead.js"));
  for (const form of ["give_and_take_ask", "give_and_take_offer", "site_form"]) {
    check();
    if (lead.writesToSheet("joinwestpeek.com", form) !== false) errors.push(`functions/api/lead.js: ${form} would write the contacts tab directly; it goes to Network OS review (NEVER_SHEET_FORMS)`);
  }
  check();
  if (lead.writesToSheet("joinwestpeek.com", "community_join") !== true) errors.push("functions/api/lead.js: the Join form no longer reaches the contacts tab");
  const { boardRows } = await import(path.join(root, "functions", "api", "give-take", "board.js"));
  const out = JSON.stringify(boardRows([{ id: "gt000001", ask: "Words", help: "Advice", approved: "2026-11-28", name: "Leak", email: "leak@example.test", contact_id: "c1" }]));
  check();
  if (/Leak|leak@|contact_id|"name"|"email"/.test(out) || !/"ask":"Words"/.test(out)) errors.push(`functions/api/give-take/board.js: the board must return only id, ask, help and approved day; got ${out}`);
}

checkHomepage("sites", path.join(root, "sites", "community"));
checkAbout("sites", path.join(root, "sites", "community"));
checkHomepage("dist", path.join(root, "dist", "community"));
checkAbout("dist", path.join(root, "dist", "community"));
checkReducedMotion();
checkTileChevronLane();
await checkGiveTake();

// Built episode pages: every "More episodes" row is newest first by number (Scooter, 27 Nov 2026:
// "Order, newest first"), whatever order the rows of episodes.json are in.
function checkEpisodeOrder() {
  const eps = JSON.parse(fs.readFileSync(path.join(root, "sites", "community", "assets", "data", "episodes.json"), "utf8"));
  const num = new Map(eps.map((e) => [e.slug, Number(e.number)]));
  for (const ep of eps) {
    check();
    const file = path.join(root, "dist", "community", "episodes", ep.slug, "index.html");
    if (!fs.existsSync(file)) { errors.push(`dist/episodes/${ep.slug}/index.html is missing`); continue; }
    const seq = [...fs.readFileSync(file, "utf8").matchAll(/class="wpc-card" href="\/episodes\/([a-z0-9-]+)\/"/g)].map((m) => num.get(m[1]));
    if (seq.length !== eps.length - 1 || seq.some((n, i) => i > 0 && !(n < seq[i - 1]))) errors.push(`dist/episodes/${ep.slug}/: "More episodes" is [${seq.join(", ")}]; it must be the other ${eps.length - 1} episodes, newest first`);
  }
}
checkEpisodeOrder();

// Coming-soon guests who go live from the feed (Scooter, 23 Dec 2026: "Keep the Spotify feed for
// published episodes and use these cards until the episodes go live"). Runs community.js's own
// loader against a stand-in feed, and reads the built homepage and pages.
async function checkComingCards() {
  const js = fs.readFileSync(path.join(root, "sites", "community", "assets", "community.js"), "utf8");
  const from = js.indexOf("  function norm(s)"), to = js.indexOf('  // "Coming Monday, Nov 30" is written');
  const eps = JSON.parse(fs.readFileSync(path.join(root, "sites", "community", "assets", "data", "episodes.json"), "utf8"));
  const load = (items) => new Function("fetch", js.slice(from, to) + "\nreturn loadEpisodes();")(async (url) => ({ ok: true, json: async () => (url.includes("feed") ? { items } : structuredClone(eps)) }));
  const item = (title) => ({ guid: `g-${title}`, title, link: `https://podcasters.spotify.com/${encodeURIComponent(title)}` });
  const cardBlurb = new Function(js.slice(from, to) + "\nreturn cardBlurb;")();
  const empty = await load([]);
  for (const [n, guest, slug] of [[7, "Nadia Crevecoeur", "nadia-crevecoeur"], [8, "David Tarver", "david-tarver"]]) {
    check();
    const rec = empty.records.find((e) => e.number === n);
    if (!rec || rec.guest !== guest || rec.youtube || rec.listen || !fs.existsSync(path.join(root, "sites", "community", rec.headshot))) errors.push(`episode ${n} must be ${guest}, coming soon, with a photo, while the feed lacks it`);
    check();
    const page = path.join(root, "dist", "community", "episodes", slug, "index.html");
    const html = fs.existsSync(page) ? fs.readFileSync(page, "utf8") : "";
    if (!/Coming soon/.test(html) || /to come/i.test(html)) errors.push(`dist/episodes/${slug}/ must say "Coming soon" and carry no "to come" filler`);
    check();
    const opening = `Coming soon: ${guest}`, words = String(rec?.synopsis || "");
    const marked = `<p><span data-soon-for="${slug}">Coming soon: </span>${words.replace(/^Coming soon: /, "")}</p>`;
    if (!words.startsWith(opening) || !html.includes(marked)) errors.push(`episode ${n}: his description must show on dist/episodes/${slug}/, with its "Coming soon:" opening marked for removal`);
    check();
    if (cardBlurb(rec || {}) !== words) errors.push(`episode ${n}: the coming-soon card must show his description`);
    check();
    if (!html.includes(`<meta name="description" content="${guest}`)) errors.push(`dist/episodes/${slug}/: the search description must be his description, not just the company name`);
  }
  // A trailer naming the guest is not the episode: the card stays "Coming soon". The full episode
  // beside an older or newer trailer still releases it, and links to the episode, not the trailer.
  const { parseFeed } = await import("../functions/api/podcast-feed.js");
  const rss = (type, title) => `<item><title>${title}</title><guid>${type}-${title}</guid><link>https://podcasters.spotify.com/${type}</link><itunes:episodeType>${type}</itunes:episodeType></item>`;
  const trailerOnly = await load(parseFeed(rss("trailer", "Trailer: David Tarver") + rss("Trailer", "Coming next: Nou Ni")));
  const both = await load(parseFeed(rss("trailer", "Trailer: David Tarver") + rss("full", "David Tarver")));
  for (const n of [7, 8]) {
    check();
    if (trailerOnly.records.find((e) => e.number === n).published) errors.push(`episode ${n}: a trailer in the feed must not drop "Coming soon"`);
  }
  check();
  if (both.records.find((e) => e.number === 8).listen !== "https://podcasters.spotify.com/full") errors.push("episode 8: with a trailer and the episode in the feed, the card must link to the episode");
  const live = await load([item("Meet David Tarver: a new episode"), item("Inside Nou Ni"), item("Kimberly Gant again")]);
  for (const n of [7, 8]) {
    check();
    const rec = live.records.find((e) => e.number === n);
    if (!rec.published || !rec.listen) errors.push(`episode ${n}: once the feed publishes it, the card must link to Spotify instead of "Coming soon"`);
    check();
    const after = cardBlurb(rec);
    if (!after.startsWith(rec.guest) || /coming soon/i.test(after)) errors.push(`episode ${n}: a published card must drop the "Coming soon:" opening and keep the description`);
  }
  check();
  if (live.feedOnly.length) errors.push(`a published card's feed item also shows a second time: ${live.feedOnly.map((i) => i.title).join(", ")}`);
  check();
  const home = fs.readFileSync(path.join(root, "dist", "community", "index.html"), "utf8");
  const pitch = fs.readFileSync(path.join(root, "dist", "community", "pitch.html"), "utf8");
  if (!/>Apply now<\/a> <a[^>]*href="\/pitch#winners"[^>]*>See past winners<\/a>/.test(home) || !/<section[^>]* id="winners"/.test(pitch)) errors.push('the Pitch tile needs "See past winners" next to Apply, pointing at the winners on /pitch');
}
await checkComingCards();

// "See past winners" lands on the winners, clicked in a real browser on the built site.
async function checkWinnersLanding() {
  const dist = path.join(root, "dist", "community");
  const serve = (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "site.invalid") return route.abort();
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { ok: false, items: [] } });
    const file = [url.pathname, `${url.pathname}.html`, path.join(url.pathname, "index.html")]
      .map((p) => path.join(dist, decodeURIComponent(p))).find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
    return file ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: "" });
  };
  for (const r of await winnersLanding("https://site.invalid", serve)) {
    check();
    if (!r.ok) errors.push(`"See past winners" at ${r.width}px does not land on the winners: ${r.detail}`);
  }
}
await checkWinnersLanding();

// The top bar carries the same "west peek." wordmark next to the logo on every page (Scooter,
// 28 Nov 2026: "matching the one in the hero (bold, near-black, olive period)").
function checkNavWordmark(label, dir) {
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".html"))) {
    check();
    const html = fs.readFileSync(path.join(dir, f), "utf8");
    if (!html.includes("wpc-nav__logo")) continue;
    if (!/<a class="wpc-nav__logo"[^>]*>\s*<img[^>]*>\s*<span class="wpc-nav__mark">west peek<span class="wpc-dot">\.<\/span><\/span><\/a>/.test(html)) errors.push(`${label}/${f}: the top bar lacks the "west peek." wordmark (lowercase, olive period) next to the logo`);
  }
}
checkNavWordmark("sites", path.join(root, "sites", "community"));
checkNavWordmark("dist", path.join(root, "dist", "community"));

// Pitch winners (Scooter, 28 Nov 2026): Nekia Boone (Tudy's Kitchen, July) and Jai Fletcher
// (PawGone Good, October) with their photos; every winner's photo exists; no row without a month.
function checkWinners() {
  const winners = JSON.parse(fs.readFileSync(path.join(root, "sites", "community", "assets", "data", "winners.json"), "utf8"));
  for (const [founder, company, month] of [["Nekia Boone", "Tudy\u2019s Kitchen", "July 2026"], ["Jai Fletcher", "PawGone Good", "October 2026"]]) {
    check();
    const w = winners.find((x) => x.founder === founder);
    if (!w || w.company !== company || w.winDate !== month) errors.push(`winners.json: ${founder} of ${company} (${month}) is missing or wrong: ${JSON.stringify(w || null)}`);
  }
  for (const w of winners) {
    check();
    if (!/^(January|February|March|April|May|June|July|August|September|October|November|December) \d{4}$/.test(String(w.winDate))) errors.push(`winners.json: ${w.founder} has winDate "${w.winDate}"; it must be "<Month> <year>" so the newest-first sort can read it`);
    if (!w.headshot || !fs.existsSync(path.join(root, "dist", "community", w.headshot))) errors.push(`winners.json: ${w.founder}'s photo ${w.headshot} is not in the built site`);
  }
}
checkWinners();

// Ila's headshot (Scooter, 28 Nov 2026: "Crop it square around her face and use it for her episode").
function checkIla() {
  check();
  const eps = JSON.parse(fs.readFileSync(path.join(root, "sites", "community", "assets", "data", "episodes.json"), "utf8"));
  const ila = eps.find((e) => e.slug === "ila-corcoran");
  if (!ila || ila.number !== 5 || !ila.headshot || !fs.existsSync(path.join(root, "dist", "community", ila.headshot))) errors.push(`episodes.json: Ila Corcoran (Episode 5) must carry her headshot, and the file must be in the built site`);
}
checkIla();

// Workshops feed: an event stays listed until it ENDS (one in progress still shows), a finished one
// drops off, soonest first (Scooter, 27 Nov 2026: "confirm ... that finished events drop off").
async function checkWorkshops() {
  const { upcomingEvents } = await import(path.join(root, "functions", "api", "workshops.js"));
  const now = Date.UTC(2026, 11, 3, 18);
  const h = 3600 * 1000;
  const got = upcomingEvents([
    { title: "later", start: now + 48 * h, end: now + 50 * h },
    { title: "finished", start: now - 3 * h, end: now - h },
    { title: "in progress", start: now - h, end: now + h },
  ], now).map((e) => e.title).join("|");
  check();
  if (got !== "in progress|later") errors.push(`functions/api/workshops.js upcomingEvents: got [${got}]; want [in progress|later] (a running event stays, a finished one drops, soonest first)`);
}
await checkWorkshops();

// The newsletter box (Scooter, 28 Nov 2026: "Marketing and newsletter consent is a separate unchecked
// box"; his words: "Send me West Peek news and event invites (optional)."). Everywhere it appears -
// the Give and Take source forms, and every form made in Network OS as the renderer draws it - it is
// its own checkbox, never pre-ticked, never required, carrying his words exactly. A drawn form that
// left it out fails too: the box cannot be dropped by whoever builds a form in Network OS.
async function checkNewsletterBox() {
  const lib = await import(path.join(root, "functions", "_lib", "site-forms.mjs"));
  const sources = [["sites/community/give-and-take.html", fs.readFileSync(path.join(root, "sites", "community", "give-and-take.html"), "utf8")]];
  const anyForm = lib.normalizeForm({ slug: "check", status: "open", title: "Check", questions: [{ id: "a", type: "short", label: "A", required: true }] }).form;
  sources.push(["renderForm (a one-question form)", lib.renderForm(anyForm)], ["renderForm (the preview sample)", lib.renderForm(lib.sampleForm(), { sample: true })]);
  for (const [where, html] of sources) {
    for (const form of html.match(/<form\b[\s\S]*?<\/form>/gi) || []) {
      if (!/name="lead_type" value="(give_and_take_(ask|offer)|site_form)"/.test(form)) continue;
      const boxes = form.match(/<label[^>]*>\s*<input[^>]*name="newsletter"[^>]*>[^<]*<\/label>/g) || [];
      check();
      if (boxes.length !== 1) { errors.push(`${where}: a form carries ${boxes.length} newsletter box(es); it needs exactly one, separate`); continue; }
      const input = boxes[0].match(/<input[^>]*>/)[0];
      check();
      if (!/type="checkbox"/.test(input) || /\bchecked\b/.test(input) || /\brequired\b/.test(input)) errors.push(`${where}: the newsletter box must be an unticked, optional checkbox: ${input}`);
      check();
      if (!boxes[0].includes(lib.NEWSLETTER_LABEL)) errors.push(`${where}: the newsletter box does not carry his words "${lib.NEWSLETTER_LABEL}"`);
    }
  }
  check();
  if (lib.NEWSLETTER_LABEL !== "Send me West Peek news and event invites (optional).") errors.push(`functions/_lib/site-forms.mjs NEWSLETTER_LABEL is not his wording`);
}
await checkNewsletterBox();

// /join and /pitch stay consistent with Scooter's 1 Dec 2026 homepage changes: /join carries the
// same intro line, fields (including Student -> college/university, Where do you work?, 12-month
// goal) and live member-count Join button, and /pitch's button reads "Apply now".
function checkJoinAndPitch(label, dir) {
  const joinPath = path.join(dir, "join.html");
  if (fs.existsSync(joinPath)) {
    const html = fs.readFileSync(joinPath, "utf8");
    const form = (/<form\b[\s\S]*?<\/form>/.exec(html) || [""])[0];
    check();
    const intro = "Roughly 5,000 operators, investors, creators, and builders are in the community. It&rsquo;s free to join and we&rsquo;ll only email you when we want to introduce you to new ideas, opportunities, or relationships that can benefit you.";
    if (!html.includes(intro)) errors.push(`${label}/join.html: lacks Scooter's 1 Dec intro line word for word`);
    check();
    const names = [...form.matchAll(/<(?:input|select|textarea)[^>]*name="([a-z_]+)"/g)].map((m) => m[1]).filter((n) => !["site", "lead_type", "_gotcha"].includes(n));
    if (names.join() !== "name,email,city,role,college,company,description") errors.push(`${label}/join.html: fields are [${names.join(", ")}], expected name,email,city,role,college,company,description`);
    check();
    if (!/data-student-toggle="join-college-field"/.test(form) || !/id="join-college-field"/.test(form) || !/<option>Student<\/option>/.test(form)) errors.push(`${label}/join.html: picking Student must reveal the college/university box`);
    check();
    if (!/<label for="join-role">What describes you best\?<\/label>/.test(form) || !/<label for="join-company">Where do you work\?<\/label>/.test(form)) errors.push(`${label}/join.html: labels must read "What describes you best?" and "Where do you work?"`);
    check();
    if (!/<button type="submit" class="wpc-btn" data-member-count>Join West Peek<\/button>/.test(form)) errors.push(`${label}/join.html: the Join button must carry data-member-count and read "Join West Peek" until the live count arrives`);
  }
  const pitchPath = path.join(dir, "pitch.html");
  if (fs.existsSync(pitchPath)) {
    const html = readPage(pitchPath);
    check();
    if (!/<a class="wpc-btn" href="https:\/\/airtable\.com\/[^"]+" target="_blank" rel="noopener">Apply now<\/a>/.test(html)) errors.push(`${label}/pitch.html: the Pitch Competition button must read "Apply now"`);
  }
  const cssPath = path.join(dir, "assets", "community.css");
  if (fs.existsSync(cssPath)) {
    const css = fs.readFileSync(cssPath, "utf8");
    check();
    if (!/\.wpc-body button\.wpc-btn\b[^{]*\{[^}]*color:\s*#fff/.test(css)) errors.push(`${label}/assets/community.css: .wpc-body button.wpc-btn must set color: #fff so submit buttons on /join, /update and /f/ outrank .wpc-body button`);
  }
}
checkJoinAndPitch("sites", path.join(root, "sites", "community"));
checkJoinAndPitch("dist", path.join(root, "dist", "community"));

console.log(`validate:community-site: ${checks} check(s) run`);
if (errors.length) {
  console.error(`\nvalidate:community-site FAILED - ${errors.length} problem(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log("validate:community-site PASS");
