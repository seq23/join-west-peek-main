#!/usr/bin/env node
/**
 * first-run (community): plays Scooter's first session on a joinwestpeek.com preview.
 *
 *   node scripts/community_first_run.mjs --url https://<branch>.<project>.pages.dev
 *
 * 1. The homepage: his "west peek." wordmark, six tiles in his order, each a button with its coloured period; his rotating line; his four Core Values word for
 *    word; Give and Take's line; no hover/tap instruction; no placeholder.
 * 2. The podcast: episodes.json newest first (8 David, 7 Nadia, coming soon; 6 Kimberly, out since 1 Dec, 5 Ila, 4 Meka, 3, 2, 1), each
 *    released episode with its one line, every episode page 200, /api/podcast-feed answering.
 * 1b. His 1 Dec 2026 changes: the line above the sign-up, his fields, the Join button's live count
 *    (/api/member-count: a real number on the live site; on a preview a number or 503), the wordmark
 *    share card, his seven FAQs, "Our history", "Apply now", Workshops "Coming soon".
 * 3. Workshops: /api/workshops answers ok with an `upcoming` list (each with a title, start and link).
 * 4. Give and Take. CLOSED for the first launch (Scooter, 28 Nov 2026; GIVE_TAKE_OPEN in
 *    functions/_lib/give-take.mjs): the tile and /give-and-take say "Opening soon" with his
 *    description and carry no form, field or board, and /api/lead refuses an ask and an offer 410
 *    give_take_closed and no Give and Take email code is sent (nothing sent or kept). When the switch
 *    is OPEN (on Scooter's word): the board answers from Network OS with words only, and on a preview
 *    a marked-TEST ask with its 6-digit code is kept in Network OS as waiting and is on no board.
 *    Review, approval and the offer path are Network OS screens, proven in that repo's first-run.
 * 5. Forms made in Network OS: /f/<unknown> answers in plain words, the shell /form-page is a 404,
 *    and on a preview the labelled sample at /f/preview-sample is drawn in the community page with
 *    one unticked optional newsletter box in his words, the bot check, the honeypot and forms.js; the
 *    sample never sends. (Answers reaching Network OS are proven in test:lead against its contract,
 *    and end to end once Network OS's doors are live on its preview.)
 * 6. Linked to a Network OS preview (`npm run network-os:link-preview`): a TEST form published there
 *    (--form <slug>, default first-run-test) is drawn here, answered with the newsletter box ticked and
 *    its code, kept in Network OS, and the code cannot be used twice. Unlinked: `end_to_end=not_linked`.
 * Prints `FIRST_RUN OK … end_to_end=<state>` when every step passed; exits 1 on any failure.
 */
import { winnersLanding } from "./lib/winners_landing.mjs";
import { GIVE_TAKE_OPEN } from "../functions/_lib/give-take.mjs";

const urlsIn = (v) => String(v || "").match(/https?:\/\/[^\s,·]+/g) || [];
const urls = [];
for (let i = 2; i < process.argv.length; i += 1) {
  if (process.argv[i] === "--url" && process.argv[i + 1]) urls.push(...urlsIn(process.argv[++i]));
  else if (process.argv[i].startsWith("--url=")) urls.push(...urlsIn(process.argv[i].slice(6)));
}
if (!urls.length) urls.push(...urlsIn(process.env.FIRST_RUN_URL));
if (!urls.length) { console.error("FIRST_RUN FAIL no URL: pass --url <preview>"); process.exit(1); }
const base = new URL(urls[0]).origin;
const host = new URL(base).hostname;
const isPreview = host.endsWith(".pages.dev") || host === "localhost" || host === "127.0.0.1";
// A preview copy reads the live records unless the caller asks for its own. This run always asks,
// so its TEST entries and what it reads back stay on the preview side.
const realFetch = globalThis.fetch;
const fetch = (url, init = {}) => realFetch(url, isPreview && String(url).startsWith(base) ? { ...init, headers: { ...(init.headers || {}), "x-wp-preview-data": "preview" } } : init);

const fails = [];
let steps = 0;
const ok = (name, cond, detail = "") => { steps += 1; if (cond) console.log(`  ok   ${name}`); else { fails.push(name); console.log(`  FAIL ${name}${detail ? ` — ${String(detail).slice(0, 300)}` : ""}`); } };
const get = async (path, init = {}) => {
  const r = await fetch(base + path, { redirect: "manual", ...init, headers: { "user-agent": init.ua || "wp-first-run/1 (device A)", ...(init.headers || {}) } });
  return { status: r.status, text: await r.text(), headers: r.headers };
};
const PLACEHOLDER = /lorem ipsum|\bTODO\b|\{\{[A-Z_]+\}\}|\bTBD\b/i;
const text = (h) => h.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]*>/g, " ").replace(/&[a-z]+;|&#\d+;/g, " ").replace(/\s+/g, " ");

// 1. Homepage
const homeRes = await get("/");
// The site words editor's data-edit marks are attributes only; read the page without them, as the validator does.
const home = { ...homeRes, text: homeRes.text.replace(/ data-edit(?:-img)?="[^"]*"/g, "") };
ok("homepage 200", home.status === 200, home.status);
const tiles = [...home.text.matchAll(/data-tile="([a-z]+)"/g)].map((m) => m[1]);
ok("six tiles in his order, then FAQs", tiles.join() === "about,values,give,podcasts,pitch,workshops,faq", tiles.join());
ok("each tile title is a button with aria-expanded", (home.text.match(/class="wpc-tile__btn"[^>]*aria-expanded=/g) || []).length === 7);
ok("one rotating line with his four phrases", (home.text.match(/data-phrases=/g) || []).length === 1 && /less lonely building companies/.test(home.text) && /new ideas, opportunities, and relationships/.test(home.text));
ok('wordmark is "west peek." lowercase with the olive period (his image)', /<h1 class="wpc-hero__mark">west peek<span class="wpc-dot">\.<\/span><\/h1>/.test(home.text));
ok("a coloured period after each tile title", (home.text.match(/<span class="wpc-keep">[^<\s]+<span class="wpc-dot" aria-hidden="true">\.<\/span><\/span><\/span><\/button>/g) || []).length === 7);
ok('the top bar carries the "west peek." wordmark next to the logo', /<span class="wpc-nav__mark">west peek<span class="wpc-dot">\.<\/span><\/span>/.test(home.text));
const heroHtml = (/<header class="wpc-hero"[\s\S]*?<\/header>/.exec(home.text) || [""])[0];
const signupHtml = (/<form class="wpc-signup"[\s\S]*?<\/form>/.exec(heroHtml) || [""])[0];
const signupFields = [...signupHtml.matchAll(/<(?:input|select|textarea)[^>]*name="([a-z_]+)"/g)].map((m) => m[1]).filter((n) => !["site", "lead_type", "_gotcha"].includes(n));
// His fields and line, 1 Dec 2026.
ok("sign-up form in the hero: name, email, city, what describes you best (with Student and the college box), where you work, the 12-month goal", signupFields.join() === "name,email,city,role,college,company,description" && /<option>Student<\/option>/.test(signupHtml) && /data-student-toggle="su-college-field"/.test(signupHtml) && />Where do you work\?</.test(signupHtml) && /value="community_join_home"/.test(signupHtml), signupFields.join());
ok("his line sits above the sign-up form", heroHtml.indexOf("Roughly 5,000 operators, investors, creators, and builders are in the community.") > -1 && heroHtml.indexOf("Roughly 5,000 operators") < heroHtml.indexOf('<form class="wpc-signup"'));
ok('the Join button waits for the live count ("Join West Peek" until it arrives)', /data-member-count>Join West Peek<\/button>/.test(signupHtml));
// "Join the other X community members ... Use the real number." On the live site the count must come
// from Network OS; a preview not linked to a Network OS that has the count door answers 503 and the
// button keeps its plain label (said in the OK line, never passed off as a count).
const mc = await get("/api/member-count");
let mcb = {}; try { mcb = JSON.parse(mc.text); } catch {}
const memberCount = mc.status === 200 && mcb.ok === true && Number.isInteger(mcb.count) && mcb.count >= 1 ? mcb.count : null;
if (isPreview) ok("/api/member-count answers a whole number, or 503 count_unavailable (never a 200 without one)", memberCount !== null || (mc.status === 503 && mcb.error === "count_unavailable"), `${mc.status} ${mc.text.slice(0, 120)}`);
else ok("/api/member-count answers Network OS's real count on the live site", memberCount !== null, `${mc.status} ${mc.text.slice(0, 120)}`);
const shareUrl = (/<meta property="og:image" content="([^"]+)"/.exec(home.text) || [])[1] || "";
const share = await fetch(base + "/assets/img/og-west-peek-wordmark.png");
const shareBytes = Buffer.from(await share.arrayBuffer());
ok("the link preview is his wordmark card (1200x630 PNG)", shareUrl.endsWith("/assets/img/og-west-peek-wordmark.png") && share.status === 200 && shareBytes.readUInt32BE(16) === 1200 && shareBytes.readUInt32BE(20) === 630, `${shareUrl} ${share.status}`);
const faqRes = await get("/assets/data/faqs.json");
let faqs = []; try { faqs = JSON.parse(faqRes.text); } catch {}
ok("his seven FAQs, in his order, the last linking to the About section", faqs.length === 7 && faqs[0]?.q === "Who is West Peek for?" && faqs[6]?.q === "Who runs West Peek?" && faqs[6]?.link?.href === "/#about", faqs.map((f) => f.q).join(" | "));
const homeTile = (name) => (new RegExp(`data-tile="${name}"[\\s\\S]*?</section>`).exec(home.text) || [""])[0];
ok('About: "Our history"; Pitch: "Apply now"; Workshops: "Coming soon"', />Our history<\/a>/.test(homeTile("about")) && />Apply now<\/a>/.test(homeTile("pitch")) && />Coming soon</.test(homeTile("workshops")) && !/wpc-btn/.test(homeTile("workshops")));
ok('no red "Join the community" button in the hero', !/>Join the community</.test(heroHtml));
ok("About is his paragraph (1 Dec 2026) and the 2020 story is gone", home.text.includes("West Peek is a community for creatives, professionals, and entrepreneurs to learn, partner, and connect. We believe good people should meet good people, and together we can accomplish our goals. To accomplish your biggest dreams, you need like-minded people who can help you along the way.") && !/Started in 2020/.test(home.text));
// /about starts at Origin, then the flyer lists (Scooter, 25 Dec 2026); his two paragraphs word for word.
const aboutRes = await get("/about");
const aboutMain = text(aboutRes.text.replace(/ data-edit(?:-img)?="[^"]*"/g, ""));
ok("/about 200", aboutRes.status === 200, aboutRes.status);
ok("/about: no old hero, date or Event History heading", !/The history of West Peek<\/h1>|West Peek began on Sunday|>March 22, 2020<|Event History|virtual events during the 2020 pandemic/.test(aboutRes.text.replace(/^[\s\S]*?<body[^>]*>/, "").replace(/ data-edit="[^"]*"/g, "")));
ok("/about: Origin is the heading, his two paragraphs, then the flyer lists", /Origin<\/h1>\s*<p[^>]*>On Sunday, March 22, 2020, 5,000 people[^<]*continuation of that\.<\/p>\s*<p[^>]*>From there we hosted 30\+ virtual events through 2020 and early 2021, career fairs to mental health days\. Below are the community's own flyers from the time\.<\/p>\s*<div class="wpc-history-list" id="history-list">/.test(aboutRes.text), aboutMain.slice(0, 200));
const eventsRes = await get("/assets/data/history-events.json");
let events = []; try { events = JSON.parse(eventsRes.text); } catch {}
ok("/about: the flyer lists have their events", events.length === 12, events.length);

const winRes = await get("/assets/data/winners.json");
let winners = [];
try { winners = JSON.parse(winRes.text); } catch {}
for (const [who, file] of [["Nekia Boone", "tudys-kitchen"], ["Jai Fletcher", "pawgone-good"]]) {
  const w = winners.find((x) => x.founder === who);
  const photo = w ? await get("/" + w.headshot) : { status: 0 };
  ok(`winner ${who} listed with a photo that loads`, !!w && w.headshot.includes(file) && photo.status === 200, photo.status);
}
ok("the Pitch tile has a Latest winners list", /id="tile-winners"/.test(home.text));
const pitchPage = await get("/pitch");
ok('"See past winners" beside Apply opens the winners on /pitch', /href="\/pitch#winners"[^>]*>See past winners</.test(home.text) && pitchPage.status === 200 && / id="winners"/.test(pitchPage.text), pitchPage.status);
for (const r of await winnersLanding(base)) ok(`"See past winners" lands on the winners at ${r.width}px`, r.ok, r.detail);
const ilaRec = (await get("/assets/data/episodes.json"));
let ilaHead = null;
try { ilaHead = JSON.parse(ilaRec.text).find((e) => e.slug === "ila-corcoran")?.headshot; } catch {}
const ilaImg = ilaHead ? await get("/" + ilaHead) : { status: 0 };
ok("Ila's square headshot loads", ilaImg.status === 200, `${ilaHead} ${ilaImg.status}`);
const css = await get("/assets/community.css");
ok("the period is olive and the motion is off under reduced motion", /--wpc-mark-olive: #868b5f/.test(css.text) && /prefers-reduced-motion: reduce/.test(css.text) && /@keyframes wpc-pop/.test(css.text));
const values = [...home.text.matchAll(/<dt>([^<]+)<\/dt><dd>([^<]+)<\/dd>/g)].map((m) => m[1]);
ok("Core Values: his four, in his order", values.join("|") === "Integrity First|Authentic Connection|Progress Over Perfection|Community Over Competition", values.join("|"));
const ddText = [...home.text.matchAll(/<dt>[^<]+<\/dt><dd>([^<]+)<\/dd>/g)].map((m) => m[1]);
ok("Core Values: only the first sentence of each, word for word", JSON.stringify(ddText) === JSON.stringify(["We operate with honesty, transparency, and accountability.", "We prioritize genuine human relationships over transactional networking.", "We believe in taking initiative, embracing experimentation, and learning through doing.", "We believe there is enough opportunity for everyone."]), ddText.join(" | "));
ok("Give & Take line, and the heading with his ampersand", home.text.includes("Ask for what you need. Give what you can.") && /<span>Give &amp; <span class="wpc-keep">Take<span class="wpc-dot"/.test(home.text));
const GT_DESCRIPTION = "Tell us one thing you could use help with. Then read what others have asked for and tell us if you can help. Help can look like giving honest feedback, making the right introduction, or sharing your experience on a call. We post every ask anonymously, and we only make an introduction when you both say yes.";
ok("Give and Take description, word for word", home.text.includes(GT_DESCRIPTION));
ok("no hover/tap instruction", !/\b(hover|tap)\b[^.]{0,60}\b(computer|phone)\b/i.test(text(home.text)));
ok("no placeholder on the homepage", !PLACEHOLDER.test(text(home.text)));

// 2. Podcast
const epRes = await get("/assets/data/episodes.json");
let eps = [];
try { eps = JSON.parse(epRes.text); } catch {}
const sorted = eps.slice().sort((a, b) => b.number - a.number);
ok("episodes newest first: 8 David, 7 Nadia, 6 Kimberly, 5 Ila, 4 Meka, 3, 2, 1", sorted.map((e) => e.number).join() === "8,7,6,5,4,3,2,1" && /David/.test(sorted[0]?.guest) && /Nadia/.test(sorted[1]?.guest) && /Kimberly/.test(sorted[2]?.guest), sorted.map((e) => `${e.number}:${e.guest}`).join(" "));
// Scooter, 1 Dec 2026: "Kimberly's episode link: https://youtu.be/pJHAD2dBxRo", and one line under each episode instead of "Out now".
ok("Kimberly is out: video pJHAD2dBxRo", sorted[2]?.youtube === "pJHAD2dBxRo");
for (const e of sorted.slice(0, 2)) {
  const photo = await get("/" + e.headshot);
  ok(`${e.guest}: coming-soon card with a photo that loads`, !e.youtube && e.liveFromFeed === true && photo.status === 200, photo.status);
}
for (const e of sorted.slice(0, 2)) {
  const p = await get(`/episodes/${e.slug}/`);
  const words = String(e.synopsis || "").replace(/^Coming soon: /, "");
  ok(`${e.guest}: the coming-soon page shows his description`, words.startsWith(e.guest) && text(p.text).includes(words), p.status);
}
ok("every released episode has its one line", sorted.filter((e) => e.youtube).every((e) => typeof e.line === "string" && e.line.length >= 20));

ok("Ila's video TO_ReslR9hc, Meka's mAlul3Tfal4", sorted[3]?.youtube === "TO_ReslR9hc" && sorted[4]?.youtube === "mAlul3Tfal4");
for (const e of sorted) {
  const p = await get(`/episodes/${e.slug}/`);
  ok(`/episodes/${e.slug}/ 200, no placeholder`, p.status === 200 && !PLACEHOLDER.test(text(p.text)), p.status);
}
const kim = await get("/episodes/kimberly-gant/");
ok("Kimberly's page says Episode 6 and plays her video", /Episode 6/.test(text(kim.text)) && /youtube-nocookie\.com\/embed\/pJHAD2dBxRo/.test(kim.text));
const img = await get("/assets/img/episodes/ep6-kimberly-gant.webp");
ok("Kimberly's image renumbered ep6", img.status === 200, img.status);
const feed = await get("/api/podcast-feed");
let feedBody = {};
try { feedBody = JSON.parse(feed.text); } catch {}
ok("/api/podcast-feed answers with an items list", feed.status === 200 && Array.isArray(feedBody.items), feed.status);

// 3. Workshops
const ws = await get("/api/workshops");
let wsBody = {};
try { wsBody = JSON.parse(ws.text); } catch {}
ok("/api/workshops answers ok with an upcoming list", ws.status === 200 && wsBody.ok === true && Array.isArray(wsBody.upcoming), ws.text.slice(0, 200));
ok("every upcoming workshop has a title, start and link", (wsBody.upcoming || []).every((e) => e.title && e.start && e.url));

// 4. Give and Take
const gtPage = await get("/give-and-take");
const postLead = async (fields) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ site: "community", website: "", "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX", ...fields })) fd.append(k, v);
  const r = await fetch(base + "/api/lead", { method: "POST", body: fd, headers: { origin: base, referer: base + "/give-and-take" } });
  let body = {};
  try { body = await r.json(); } catch {}
  return { status: r.status, body };
};
if (!GIVE_TAKE_OPEN) {
  const tile = (/data-tile="give"[\s\S]*?<\/section>/.exec(home.text) || [""])[0];
  ok("Give and Take tile: a link to /nye, no form, field or board link", /href="\/nye"/.test(tile) && !/Opening soon|<form|name="email"|give_and_take_|See who you can help/.test(tile), tile.slice(0, 300));
  ok("/give-and-take 200: his line, his description, Opening soon, no form or board", gtPage.status === 200 && gtPage.text.includes("Ask for what you need. Give what you can.") && gtPage.text.includes(GT_DESCRIPTION) && />Opening soon</.test(gtPage.text) && !/<form|name="email"|give_and_take_|id="gt-board"/.test(gtPage.text));
  if (isPreview) {
    const stamp = Date.now().toString(36);
    const a = await postLead({ lead_type: "give_and_take_ask", name: "TEST Asker", email: `first-run-asker-${stamp}@example.test`, ask: `TEST ask ${stamp}: closed check.` });
    ok("a posted ask is refused while closed (nothing sent or kept)", a.status === 410 && a.body.error === "give_take_closed", JSON.stringify(a));
    const o = await postLead({ lead_type: "give_and_take_offer", ask_id: "AAAAAAAAAAAAAAAA", name: "TEST Helper", email: `first-run-helper-${stamp}@example.test`, offer: "TEST offer", share_consent: "yes" });
    ok("a posted offer is refused while closed", o.status === 410 && o.body.error === "give_take_closed", JSON.stringify(o));
    const cr = await fetch(base + "/api/email-code", { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ email: `first-run-asker-${stamp}@example.test`, purpose: "give_take", "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX" }) });
    ok("no email code is sent while closed", cr.status === 410, cr.status);
  } else {
    console.log("  note: not a preview host, so no TEST ask is posted here");
  }
} else {
  // OPEN (after Scooter says so): asks and offers go to Network OS, which holds them for review.
  ok("/give-and-take 200 with the ask box and the board", gtPage.status === 200 && /give_and_take_ask/.test(gtPage.text) && /id="gt-board"/.test(gtPage.text));
  const b = await get("/api/give-take/board", { headers: { "cache-control": "no-store" } });
  let bb = {}; try { bb = JSON.parse(b.text); } catch {}
  ok("the board answers from Network OS with words only", b.status === 200 && Array.isArray(bb.asks) && !/"name"|"email"/.test(b.text), b.text.slice(0, 200));
  if (isPreview) {
    const stamp = Date.now().toString(36);
    const email = `first-run-asker-${stamp}@example.test`;
    const c = await fetch(base + "/api/email-code", { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ email, purpose: "give_take", "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX" }) });
    let cb = {}; try { cb = await c.json(); } catch {}
    ok("a 6-digit code is sent (and handed back on this preview)", c.status === 200 && /^\d{6}$/.test(cb.test_code || ""), JSON.stringify(cb));
    const askWords = `TEST ask ${stamp}: looking for a warm intro to a food-safety consultant.`;
    const a = await postLead({ lead_type: "give_and_take_ask", name: "TEST Asker", email, ask: askWords, email_code: cb.test_code || "" });
    ok("the TEST ask is kept in Network OS, waiting for review", a.status === 200 && a.body.kept === "network_os" && a.body.give_take === "saved", JSON.stringify(a.body));
    const after = await get("/api/give-take/board", { ua: "wp-first-run/1 (device B)", headers: { "cache-control": "no-store" } });
    ok("a waiting ask is on no board", !after.text.includes(askWords));
  }
}

// 5. Forms made in Network OS (Scooter, 28 Nov 2026): /f/<slug> draws a published form.
{
  const unknown = await get(`/f/first-run-no-such-form-${Date.now().toString(36)}`);
  ok("/f/<unknown> answers in plain words (404 not found, or 503 while Network OS is not reachable), never blank", (unknown.status === 404 && /We can't find that form/.test(unknown.text)) || (unknown.status === 503 && /can't load right now/.test(unknown.text) && /os@joinwestpeek\.com/.test(unknown.text)), `${unknown.status} ${unknown.text.slice(0, 160)}`);
  const shell = await get("/form-page");
  ok("the form shell is not a page of its own", shell.status === 404);
  if (isPreview) {
    const s = await get("/f/preview-sample");
    const box = (s.text.match(/<input[^>]*name="newsletter"[^>]*>/g) || []);
    ok("/f/preview-sample: the labelled sample in the community page", s.status === 200 && /Preview only: a sample form/.test(s.text) && /class="wpc-nav"/.test(s.text) && /href="\/privacy"/.test(s.text) && !/Loading the form/.test(s.text), s.text.slice(0, 200));
    ok("/f/preview-sample: one newsletter box, unticked and optional, in his words", box.length === 1 && !/checked|required/.test(box[0]) && s.text.includes("Send me West Peek news and event invites (optional)."), box.join(" "));
    ok("/f/preview-sample: the bot check, the honeypot and forms.js are there", /data-bot-check="turnstile"/.test(s.text) && /name="_gotcha"[^>]*tabindex="-1"/.test(s.text) && /\/assets\/js\/forms\.js/.test(s.text));
    const sent = await postLead({ lead_type: "site_form", form_slug: "preview-sample", name: "TEST Former", email: `first-run-former-${Date.now().toString(36)}@example.test`, q_stage: "Idea" });
    ok("the sample never sends (nothing kept or emailed)", sent.status === 400 && sent.body.error === "sample_form", JSON.stringify(sent));
    const fc = await fetch(base + "/api/email-code", { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ email: "not an address", purpose: "form", "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX" }) });
    ok("the email-code door answers (a bad address is refused 400)", fc.status === 400, fc.status);
    // The code store every published form needs when the newsletter box is ticked (review, 28 Nov
    // 2026): on this preview a code is issued, emailed (to Resend's own test inbox) and handed back.
    // The door's bot check: no token is refused and nothing is sent.
    const nt = await fetch(base + "/api/email-code", { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ email: "delivered@resend.dev", purpose: "form" }) });
    let ntb = {}; try { ntb = await nt.json(); } catch {}
    ok("the email-code door refuses a request with no bot-check token (nothing emailed)", nt.status === 400 && ntb.error === "bot_check_failed", `${nt.status} ${JSON.stringify(ntb)}`);
    const nc = await fetch(base + "/api/email-code", { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ email: `delivered+first-run-code-${Date.now().toString(36)}@resend.dev`, purpose: "form", "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX" }) });
    let ncb = {}; try { ncb = await nc.json(); } catch {}
    ok("the newsletter box's code store is set up: a ticked box gets a 6-digit code (never 503 code_unavailable)", nc.status === 200 && /^\d{6}$/.test(ncb.test_code || ""), `${nc.status} ${JSON.stringify(ncb)}`);
  }
}

// 6. End to end with Network OS's preview (when this preview is linked by `network-os:link-preview`):
//    a TEST form published in Network OS's Forms is drawn here, answered with the newsletter box
//    ticked and its 6-digit code, and kept in Network OS (its review queue proves the rest). The form
//    is --form <slug> (or FIRST_RUN_FORM), default `first-run-test`. A preview whose /f/<unknown>
//    answered 503 is not linked yet: said as `end_to_end=not_linked`, never as a pass of this step.
let endToEnd = "not_a_preview";
if (isPreview) {
  const formArg = process.argv.indexOf("--form");
  const slug = (formArg > -1 ? process.argv[formArg + 1] : process.env.FIRST_RUN_FORM) || "first-run-test";
  const probe = await get(`/f/first-run-link-probe-${Date.now().toString(36)}`);
  if (probe.status === 503) {
    endToEnd = "not_linked";
    console.log("  note: this preview is not linked to a Network OS preview (npm run network-os:link-preview), so no TEST answer was sent to Network OS");
  } else if (!(formArg > -1 || process.env.FIRST_RUN_FORM) && (await get(`/f/${slug}`)).status === 404) {
    // Linked for another screen (the /nye wall): that Network OS preview holds no TEST form. Said, never a pass of this step.
    endToEnd = "no_test_form";
    console.log(`  note: the linked Network OS preview publishes no /f/${slug}, so no TEST form answer was sent to Network OS`);
  } else {
    const f = await get(`/f/${encodeURIComponent(slug)}`);
    ok(`linked: the TEST form /f/${slug} published in Network OS is drawn here`, f.status === 200 && /name="form_slug"/.test(f.text) && !/Preview only: a sample form/.test(f.text), `${f.status} ${f.text.slice(0, 160)}`);
    const stamp = Date.now().toString(36);
    const email = `delivered+first-run-${stamp}@resend.dev`; // Resend's own test inbox: the code email really sends
    const fields = { lead_type: "site_form", form_slug: slug, name: `TEST Former ${stamp}`, email, newsletter: "yes" };
    // One answer per question: the first choice, or TEST words (an email question gets the TEST address).
    for (const m of f.text.matchAll(/<(input|textarea)\b([^>]*)>/g)) {
      const attrs = m[2];
      const name = (/name="(q_[^"]+)"/.exec(attrs) || [])[1];
      if (!name || name in fields) continue;
      const type = (/type="([^"]+)"/.exec(attrs) || [])[1] || (m[1] === "textarea" ? "textarea" : "text");
      if (type === "radio" || type === "checkbox") fields[name] = ((/value="([^"]*)"/.exec(attrs) || [])[1] || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
      else fields[name] = type === "email" ? email : `TEST answer ${stamp}`;
    }
    const plain = await postLead({ ...fields, newsletter: "", email: `first-run-plain-${stamp}@example.test`, name: `TEST Plain ${stamp}` });
    ok("linked: a TEST answer with the newsletter box left unticked is kept in Network OS (no code needed)", plain.status === 200 && plain.body.kept === "network_os" && plain.body.form === "saved", `${plain.status} ${JSON.stringify(plain.body)}`);
    const c = await fetch(base + "/api/email-code", { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ email, purpose: "form", "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX" }) });
    let cb = {}; try { cb = await c.json(); } catch {}
    ok("linked: the ticked newsletter box gets its 6-digit code, emailed", c.status === 200 && /^\d{6}$/.test(cb.test_code || ""), `${c.status} ${JSON.stringify(cb)}`);
    const sent = await postLead({ ...fields, email_code: cb.test_code || "" });
    ok("linked: the TEST answer, newsletter ticked and confirmed, is kept in Network OS", sent.status === 200 && sent.body.kept === "network_os" && sent.body.form === "saved", `${sent.status} ${JSON.stringify(sent.body)}`);
    const reuse = await postLead({ ...fields, email_code: cb.test_code || "" });
    ok("linked: the same code cannot send a second answer", sent.status === 200 && reuse.status === 400, `${reuse.status} ${JSON.stringify(reuse.body)}`);
    endToEnd = fails.length ? "failed" : "kept_in_network_os";
  }
}

if (fails.length) { console.log(`FIRST_RUN FAIL community ${fails.length} of ${steps} step(s): ${fails.join("; ")}`); process.exit(1); }
console.log(`FIRST_RUN OK community ${steps} step(s) on ${base} end_to_end=${endToEnd} member_count=${memberCount ?? "unavailable"}`);
