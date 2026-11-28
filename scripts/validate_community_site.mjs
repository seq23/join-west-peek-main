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

// The homepage, Scooter 27 Nov 2026. Each rule here is his words, checked on the built page too.
function checkHomepage(label, dir) {
  const file = path.join(dir, "index.html");
  if (!fs.existsSync(file)) { errors.push(`${label}: index.html is missing`); return; }
  const html = fs.readFileSync(file, "utf8");
  const text = (h) => h.replace(/<[^>]*>/g, " ").replace(/&[a-z]+;|&#\d+;/g, " ").replace(/\s+/g, " ").trim();
  // Six tiles, his order.
  check();
  const order = [...html.matchAll(/<section class="wpc-tile" data-tile="([a-z]+)"/g)].map((m) => m[1]);
  // Plus FAQs after Workshops (Scooter, 28 Nov 2026, 12:48 UTC: "Add an FAQs section after Workshops, in the same style").
  const want = ["about", "values", "give", "podcasts", "pitch", "workshops", "faq"];
  if (order.join() !== want.join()) errors.push(`${label}/index.html: tiles are [${order.join(", ")}]; Scooter's order is [${want.join(", ")}]`);
  check();
  const titles = [...html.matchAll(/class="wpc-tile__btn"[^>]*><span>([^<]+)<\/span>/g)].map((m) => m[1]);
  if (titles.join("|") !== "About|Core Values|Give and Take|Podcasts|Pitch Competitions|Workshops|FAQs") errors.push(`${label}/index.html: tile titles are "${titles.join(" | ")}"`);
  // A coloured period after every tile title (Scooter, 28 Nov 2026: "About., Core Values., and so on").
  check();
  const dotted = (html.match(/class="wpc-tile__btn"[^>]*><span>[^<]+<\/span><span class="wpc-dot" aria-hidden="true">\.<\/span><\/button>/g) || []).length;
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
  // About is his paragraph, word for word, and the 2020 story is gone (Scooter, 28 Nov 2026).
  check();
  const about = "West Peek is a community for creatives, professionals and entrepreneurs. We run tactical workshops, host pitch competitions with Sengo, and make a podcast, Good People Should Meet Good People, where every episode is an introduction.";
  const aboutTile = (/data-tile="about"[\s\S]*?<\/section>/.exec(html) || [""])[0];
  if (!aboutTile.includes(about)) errors.push(`${label}/index.html: the About tile is not his paragraph, word for word`);
  if (/2020|pandemic/.test(text(aboutTile))) errors.push(`${label}/index.html: the About tile still tells the 2020 story ("that is history, not the About")`);
  // The sign-up form sits in the hero under the line (Scooter, 28 Nov 2026): first name, last name,
  // company, email, city and a Join button; no red "Join the community" button; it posts to
  // /api/lead as community_join_home with the bot check and the OS-inbox fallback.
  check();
  const hero = (/<header class="wpc-hero"[\s\S]*?<\/header>/.exec(html) || [""])[0];
  const signup = (/<form class="wpc-signup"[\s\S]*?<\/form>/.exec(hero) || [""])[0];
  if (!signup) errors.push(`${label}/index.html: the hero has no sign-up form under the line`);
  else {
    const names = [...signup.matchAll(/<input[^>]*name="([a-z_]+)"/g)].map((m) => m[1]).filter((n) => !["site", "lead_type", "website"].includes(n));
    if (names.join() !== "first_name,last_name,company,email,city") errors.push(`${label}/index.html: the sign-up fields are [${names.join(", ")}], his are first name, last name, company, email, city`);
    if (!/name="lead_type" value="community_join_home"/.test(signup)) errors.push(`${label}/index.html: the sign-up form must post lead_type community_join_home`);
    if (!/action="\/api\/lead"/.test(signup) || !/data-bot-check="turnstile"/.test(signup)) errors.push(`${label}/index.html: the sign-up form must post to /api/lead with the bot check`);
    if (!/<button type="submit" class="wpc-btn[^"]*">Join<\/button>/.test(signup)) errors.push(`${label}/index.html: the sign-up form's button must read "Join"`);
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
  const gtDescription = "Tell us one thing you could use help with. We read every ask, post it anonymously, and introduce you to someone who can help, only if you both say yes.";
  if (!html.includes(gtDescription)) errors.push(`${label}/index.html: the Give and Take tile lacks his description, word for word`);
  // Closed for the first launch (Scooter, 28 Nov 2026: "show 'Opening soon' and no form ... keep the
  // form built behind it"). The source keeps the ask box and the board link inside <!--GT:open-->;
  // the built page carries "Opening soon" and no form, link or field that takes a name or an email.
  check();
  if (label === "sites") {
    const openBlock = (/<!--GT:open-->([\s\S]*?)<!--\/GT:open-->/.exec(html) || [])[1] || "";
    if (!/name="lead_type" value="give_and_take_ask"/.test(openBlock)) errors.push(`${label}/index.html: the ask box must stay built inside <!--GT:open--> for the day Give and Take opens`);
    if (!/href="\/give-and-take"[^>]*>See who you can help</.test(openBlock)) errors.push(`${label}/index.html: the "See who you can help" link must stay inside <!--GT:open-->`);
    if (!/<!--GT:closed-->\s*<p class="wpc-soon[^"]*">Opening soon<\/p>\s*<!--\/GT:closed-->/.test(html)) errors.push(`${label}/index.html: the closed block must say "Opening soon"`);
  } else if (!GIVE_TAKE_OPEN) {
    if (!/>Opening soon<\/p>/.test(html)) errors.push(`${label}/index.html: Give and Take is closed but the tile does not say "Opening soon"`);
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
  const html = fs.readFileSync(f, "utf8");
  if (!html.includes("Tell us one thing you could use help with. We read every ask, post it anonymously, and introduce you to someone who can help, only if you both say yes.")) errors.push(`${label}/give-and-take.html: lacks his description, word for word`);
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
checkHomepage("dist", path.join(root, "dist", "community"));
checkReducedMotion();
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

console.log(`validate:community-site: ${checks} check(s) run`);
if (errors.length) {
  console.error(`\nvalidate:community-site FAILED - ${errors.length} problem(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log("validate:community-site PASS");
