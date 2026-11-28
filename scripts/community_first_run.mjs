#!/usr/bin/env node
/**
 * first-run (community): plays Scooter's first session on a joinwestpeek.com preview.
 *
 *   node scripts/community_first_run.mjs --url https://<branch>.<project>.pages.dev
 *
 * 1. The homepage: his "west peek." wordmark, six tiles in his order, each a button with its coloured period; his rotating line; his four Core Values word for
 *    word; Give and Take's line; no hover/tap instruction; no placeholder.
 * 2. The podcast: episodes.json newest first (6 Kimberly coming soon, 5 Ila, 4 Meka, 3, 2, 1), Ila's
 *    and Meka's YouTube ids, every episode page 200, /api/podcast-feed answering.
 * 3. Workshops: /api/workshops answers ok with an `upcoming` list (each with a title, start and link).
 * 4. Give and Take. CLOSED for the first launch (Scooter, 28 Nov 2026; GIVE_TAKE_OPEN in
 *    functions/_lib/give-take.mjs): the tile and /give-and-take say "Opening soon" with his
 *    description and carry no form, field or board, and /api/lead refuses an ask and an offer 410
 *    give_take_closed (nothing sent or kept). When the switch is OPEN, end to end, with a marked TEST ask (a preview only; refused on any other host):
 *    submit → saved as waiting and NOT on the board → the signed Approve link shows a button and
 *    changes nothing on GET → pressing it puts the ask on the board → the board, read again as a
 *    second device, shows the words with no name or email → an offer is saved → the board still
 *    shows no offer, name or email → Take down clears the TEST ask off the board again.
 * Prints `FIRST_RUN OK` when every step passed; exits 1 on any failure.
 */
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
const home = await get("/");
ok("homepage 200", home.status === 200, home.status);
const tiles = [...home.text.matchAll(/data-tile="([a-z]+)"/g)].map((m) => m[1]);
ok("six tiles in his order, then FAQs", tiles.join() === "about,values,give,podcasts,pitch,workshops,faq", tiles.join());
ok("each tile title is a button with aria-expanded", (home.text.match(/class="wpc-tile__btn"[^>]*aria-expanded=/g) || []).length === 7);
ok("one rotating line with his four phrases", (home.text.match(/data-phrases=/g) || []).length === 1 && /less lonely building companies/.test(home.text) && /new ideas, opportunities, and relationships/.test(home.text));
ok('wordmark is "west peek." lowercase with the olive period (his image)', /<h1 class="wpc-hero__mark">west peek<span class="wpc-dot">\.<\/span><\/h1>/.test(home.text));
ok("a coloured period after each tile title", (home.text.match(/<\/span><span class="wpc-dot" aria-hidden="true">\.<\/span><\/button>/g) || []).length === 7);
ok('the top bar carries the "west peek." wordmark next to the logo', /<span class="wpc-nav__mark">west peek<span class="wpc-dot">\.<\/span><\/span>/.test(home.text));
const heroHtml = (/<header class="wpc-hero"[\s\S]*?<\/header>/.exec(home.text) || [""])[0];
const signupHtml = (/<form class="wpc-signup"[\s\S]*?<\/form>/.exec(heroHtml) || [""])[0];
const signupFields = [...signupHtml.matchAll(/<input[^>]*name="([a-z_]+)"/g)].map((m) => m[1]).filter((n) => !["site", "lead_type", "website"].includes(n));
ok("sign-up form in the hero: first name, last name, company, email, city, Join", signupFields.join() === "first_name,last_name,company,email,city" && />Join<\/button>/.test(signupHtml) && /value="community_join_home"/.test(signupHtml), signupFields.join());
ok('no red "Join the community" button in the hero', !/>Join the community</.test(heroHtml));
ok("About is his paragraph and the 2020 story is gone", home.text.includes("West Peek is a community for creatives, professionals and entrepreneurs. We run tactical workshops, host pitch competitions with Sengo, and make a podcast, Good People Should Meet Good People, where every episode is an introduction.") && !/Started in 2020/.test(home.text));
const winRes = await get("/assets/data/winners.json");
let winners = [];
try { winners = JSON.parse(winRes.text); } catch {}
for (const [who, file] of [["Nekia Boone", "tudys-kitchen"], ["Jai Fletcher", "pawgone-good"]]) {
  const w = winners.find((x) => x.founder === who);
  const photo = w ? await get("/" + w.headshot) : { status: 0 };
  ok(`winner ${who} listed with a photo that loads`, !!w && w.headshot.includes(file) && photo.status === 200, photo.status);
}
ok("the Pitch tile has a Latest winners list", /id="tile-winners"/.test(home.text));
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
ok("Give and Take line", home.text.includes("Ask for what you need. Give what you can."));
const GT_DESCRIPTION = "Tell us one thing you could use help with. We read every ask, post it anonymously, and introduce you to someone who can help, only if you both say yes.";
ok("Give and Take description, word for word", home.text.includes(GT_DESCRIPTION));
ok("no hover/tap instruction", !/\b(hover|tap)\b[^.]{0,60}\b(computer|phone)\b/i.test(text(home.text)));
ok("no placeholder on the homepage", !PLACEHOLDER.test(text(home.text)));

// 2. Podcast
const epRes = await get("/assets/data/episodes.json");
let eps = [];
try { eps = JSON.parse(epRes.text); } catch {}
const sorted = eps.slice().sort((a, b) => b.number - a.number);
ok("episodes newest first: 6 Kimberly, 5 Ila, 4 Meka, 3, 2, 1", sorted.map((e) => e.number).join() === "6,5,4,3,2,1" && /Kimberly/.test(sorted[0]?.guest) && /Ila/.test(sorted[1]?.guest) && /Meka/.test(sorted[2]?.guest), sorted.map((e) => `${e.number}:${e.guest}`).join(" "));
ok("Kimberly coming soon (no video), releaseDate 2026-11-30", !sorted[0]?.youtube && sorted[0]?.releaseDate === "2026-11-30");
ok("Ila's video TO_ReslR9hc, Meka's mAlul3Tfal4", sorted[1]?.youtube === "TO_ReslR9hc" && sorted[2]?.youtube === "mAlul3Tfal4");
for (const e of sorted) {
  const p = await get(`/episodes/${e.slug}/`);
  ok(`/episodes/${e.slug}/ 200, no placeholder`, p.status === 200 && !PLACEHOLDER.test(text(p.text)), p.status);
}
const kim = await get("/episodes/kimberly-gant/");
ok("Kimberly's page says Episode 6 and has no video", /Episode 6/.test(text(kim.text)) && !/youtube(-nocookie)?\.com\/embed/.test(kim.text));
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
  ok("Give and Take tile: Opening soon, no form, field or board link", />Opening soon</.test(tile) && !/<form|name="email"|give_and_take_|See who you can help/.test(tile), tile.slice(0, 300));
  ok("/give-and-take 200: his line, his description, Opening soon, no form or board", gtPage.status === 200 && gtPage.text.includes("Ask for what you need. Give what you can.") && gtPage.text.includes(GT_DESCRIPTION) && />Opening soon</.test(gtPage.text) && !/<form|name="email"|give_and_take_|id="gt-board"/.test(gtPage.text));
  if (isPreview) {
    const stamp = Date.now().toString(36);
    const a = await postLead({ lead_type: "give_and_take_ask", name: "TEST Asker", email: `first-run-asker-${stamp}@example.test`, ask: `TEST ask ${stamp}: closed check.` });
    ok("a posted ask is refused while closed (nothing sent or kept)", a.status === 410 && a.body.error === "give_take_closed", JSON.stringify(a));
    const o = await postLead({ lead_type: "give_and_take_offer", ask_id: "AAAAAAAAAAAAAAAA", name: "TEST Helper", email: `first-run-helper-${stamp}@example.test`, offer: "TEST offer", share_consent: "yes" });
    ok("a posted offer is refused while closed", o.status === 410 && o.body.error === "give_take_closed", JSON.stringify(o));
    const cr = await fetch(base + "/api/give-take/code", { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ email: `first-run-asker-${stamp}@example.test` }) });
    ok("no email code is sent while closed", cr.status === 410, cr.status);
  } else {
    console.log("  note: not a preview host, so no TEST ask is posted here");
  }
} else {
ok("/give-and-take 200 with the ask box and the board", gtPage.status === 200 && /give_and_take_ask/.test(gtPage.text) && /id="gt-board"/.test(gtPage.text));
const board = async (ua) => { const r = await get("/api/give-take/board", { ua, headers: { "cache-control": "no-store" } }); let b = {}; try { b = JSON.parse(r.text); } catch {} return { ...r, body: b }; };
const b0 = await board();
ok("board answers ok (store bound on this environment)", b0.status === 200 && b0.body.ok === true, b0.text.slice(0, 200));

if (!isPreview) {
  console.log("  note: not a preview host, so no TEST ask is submitted here");
} else if (b0.body.ok) {
  const stamp = Date.now().toString(36);
  const askWords = `TEST ask ${stamp}: an introduction to someone who has run a first-time founder workshop.`;
  // Every ask and offer needs the 6-digit email code. On a preview the code endpoint hands the code
  // back (test_code) so this TEST session can type it; production never does.
  const post = async (fields) => {
    const c = await fetch(base + "/api/give-take/code", { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ email: fields.email }) });
    let cb = {};
    try { cb = await c.json(); } catch {}
    ok(`a 6-digit code is emailed to ${fields.email}`, c.status === 200 && /^\d{6}$/.test(cb.test_code || ""), JSON.stringify(cb));
    return postLead({ ...fields, email_code: cb.test_code || "" });
  };
  const wrong = await postLead({ lead_type: "give_and_take_ask", name: "TEST Asker", email: `first-run-nocode-${stamp}@example.test`, ask: "TEST ask with no code" });
  ok("an ask with no email code is refused", wrong.status === 400 && wrong.body.error === "code_missing", JSON.stringify(wrong.body));
  const ask = await post({ lead_type: "give_and_take_ask", name: "TEST Asker", email: `first-run-asker-${stamp}@example.test`, ask: askWords, help_kind: "Introduction" });
  ok("TEST ask submitted and saved", ask.status === 200 && ask.body.give_take === "saved" && ask.body.review?.approve, JSON.stringify(ask.body));
  ok("the ask never touched the network list", ask.body.sheet === "not_applicable", ask.body.sheet);
  const onBoard = (b) => (b.body.asks || []).find((a) => a.ask === askWords);
  ok("waiting ask is NOT on the board", !onBoard(await board()));
  const links = ask.body.review || {};
  if (links.approve) {
    const t = new URL(links.approve).searchParams.get("t");
    const g = await get(new URL(links.approve).pathname + "?t=" + encodeURIComponent(t));
    ok("approve link shows one button and changes nothing on open", g.status === 200 && /<form method="POST"/.test(g.text) && !onBoard(await board()));
    const forged = await fetch(base + "/api/give-take/review", { method: "POST", headers: { origin: base, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ t: t.slice(0, -2) + (t.endsWith("AA") ? "BB" : "AA") }) });
    ok("a forged review link is refused", forged.status === 400, forged.status);
    const press = await fetch(base + "/api/give-take/review", { method: "POST", headers: { origin: base, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ t }) });
    ok("pressing Approve puts it on the board", press.status === 200 && /On the board/.test(await press.text()));
    const b1 = await board("wp-first-run/1 (device A, reload)");
    const b2 = await board("wp-first-run/1 (device B, phone)");
    const item = onBoard(b1);
    ok("approved ask on the board after a reload", Boolean(item));
    ok("…and on a second device", Boolean(onBoard(b2)));
    ok("board carries no name, email or avatar", !/TEST Asker|example\.test|avatar|"name"|"email"/i.test(b1.text), b1.text.slice(0, 300));
    if (item) {
      const offer = await post({ lead_type: "give_and_take_offer", ask_id: item.id, name: "TEST Helper", email: `first-run-helper-${stamp}@example.test`, offer: "TEST offer: I ran one last spring and can share the run of show.", share_consent: "yes" });
      ok("TEST offer saved against the ask", offer.status === 200 && offer.body.give_take === "saved", JSON.stringify(offer.body));
      const again = await post({ lead_type: "give_and_take_offer", ask_id: item.id, name: "TEST Helper", email: `first-run-helper-${stamp}@example.test`, offer: "TEST offer twice", share_consent: "yes" });
      ok("a second offer from the same helper is refused", again.status === 409 && again.body.error === "already_offered", JSON.stringify(again.body));
      const b3 = await board();
      ok("the offer is never shown on the board", !/TEST Helper|TEST offer|first-run-helper/i.test(b3.text));
    }
    const td = new URL(links.take_down).searchParams.get("t");
    const down = await fetch(base + "/api/give-take/review", { method: "POST", headers: { origin: base, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ t: td }) });
    ok("Take down clears the TEST ask off the board", down.status === 200 && !onBoard(await board()));
    const ti = new URL(links.introduce).searchParams.get("t");
    const intro = await fetch(base + "/api/give-take/review", { method: "POST", headers: { origin: base, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ t: ti }) });
    ok("Mark introduced records the TEST ask as introduced (its 12-month clock starts)", intro.status === 200 && /Marked introduced/.test(await intro.text()));
  }
}
}

if (fails.length) { console.log(`FIRST_RUN FAIL community ${fails.length} of ${steps} step(s): ${fails.join("; ")}`); process.exit(1); }
console.log(`FIRST_RUN OK community ${steps} step(s) on ${base}`);
