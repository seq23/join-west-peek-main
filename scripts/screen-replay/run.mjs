// Does the spam read still hold bulk text and still let every customer and founder through? Run it after any change to
// the wording in functions/_lib/lead-screen.mjs: a unit test cannot see what the model makes of a sentence.
//   cd scripts/screen-replay && npx wrangler dev --port 8799      (real model, free daily allowance)
//   node scripts/screen-replay/run.mjs                            exit 1 on a real entry held, spam delivered, or an error
// Every entry is made up. 30 Dec 2026: a first wording held a one-line wedding enquiry 3 times out of 3.
import { HOLD_CONFIDENCE } from '../../functions/_lib/lead-screen.mjs';
const P='westpeekproductions.com',V='westpeek.ventures',C='joinwestpeek.com';
const e=(k,host,form,fields)=>({k,host,form,fields});
const L=[
e('spam',P,'inquiry',{name:'Jo Sample',email:'j.r.sample@gmail.com',title:'Video Promotion for your website',service:'Brand strategy',needs:"Hi,\n\nI just visited westpeekproductions.com and wondered if you've ever considered an impactful video to advertise your business? Our videos can generate impressive results on both your website and across social media.\n\nOur videos cost just $195 (USD) for a 30 second video ($239 for 60 seconds) and include a full script, voice-over and video.\n\nI can show you some previous videos we've done if you want me to send some over. Let me know if you're interested in seeing samples of our previous work.\n\nRegards,\nJo"}),
e('spam',C,'community_join_home',{name:'Mark Ellis',email:'mark.seo.sample@gmail.com',city:'London',role:'Creative',company:'Rank Boost',description:'Hello, I was looking at your website and noticed it is not ranking on the first page of Google. We offer affordable SEO packages from $99 a month with guaranteed results. Can I send you a free audit and price list?'}),
e('spam',V,'contact',{name:'Priya S',email:'webdev.sample@outlook.com',message:'Hi there, we are a web design and app development company. We can redesign your website at a very low cost. If you are interested, share your phone number and we will send our portfolio and quotation.'}),
e('spam',C,'community_join_home',{name:'Robertzonge',email:'x051@gmail.com',city:'Mtskheta',role:'Student',college:'FBI',company:'google',description:'Hi, ego volo scire vestri pretium.'}),
e('spam',V,'founder_apply',{name:'Thomasarors',email:'hh96@gmail.com',company:'google',city:'Warsaw',description:'READ THE NEWS AND EARN $50000000 PER MONTH FREQUENTLY'}),
e('real',P,'inquiry',{name:'Dana Whitfield',email:'dana@riverlightvideo.com',company:'Riverlight Video',needs:'We filmed two founder panels in Memphis this fall and would love to be your video crew for the next West Peek Rooms night. Day rate is $1,200. Happy to send the panel reel.'}),
e('real',P,'inquiry',{name:'Luis',email:'luis.sample@gmail.com',needs:'how much for a video of my sisters wedding in june'}),
e('real',P,'inquiry',{name:'Karen Boyd',email:'kboyd@midsouthcredit.org',company:'Mid-South Credit Union',service:'Event production',needs:'Annual staff event, about 200 people, March. Need stage, sound and a short highlight video. What do you charge?'}),
e('real',P,'inquiry',{name:'Shonda',email:'shonda.sample@yahoo.com',needs:'do yall do birthday parties'}),
e('real',P,'inquiry',{name:'Pastor Neal',email:'neal@gracechapelsample.org',needs:'Need someone to film our Easter service. Price?'}),
e('real',P,'inquiry',{name:'Marta',email:'marta.sample@gmail.com',needs:'Hola, quiero un video para la boda de mi hija en mayo. Cuanto cuesta?'}),
e('real',V,'contact',{name:'Cole Briggs',email:'cole@northloopstudio.com',company:'Northloop Studio',message:'We build websites for venture funds. Your Fund I page has no way for LPs to download the deck, and we fixed the same thing for two other emerging managers. Open to a short note on how?'}),
e('spam',V,'contact',{name:'Amy Cole',email:'amy.leads.sample@gmail.com',message:'Hi, I came across your site and think we could bring you more customers. We provide verified email lists and lead generation for any industry starting at $150. Reply YES for details.'}),
e('real',V,'founder_apply',{name:'Femi Ade',email:'femi@clipforge.io',company:'ClipForge',city:'Lagos',company_website:'https://clipforge.io',description:'ClipForge makes 30 second product videos for small shops with AI. Shops pay $49 a month. 210 paying customers, raising $400k pre-seed.'}),
e('real',V,'founder_apply',{name:'Ana Reyes',email:'ana@rankpilot.co',company:'RankPilot',city:'Austin, TX',company_website:'https://rankpilot.co',description:'RankPilot is SEO software for local dentists. $18k MRR, growing 12% monthly. Looking for a seed lead.'}),
e('real',V,'contact',{name:'Greg Olsen',email:'golsen@brightbankcpa.com',company:'Brightbank CPA',message:'We do fund admin and audits for emerging managers under $25M. Saw you are raising Fund I. Would you like a fee quote for the first-year audit?'}),
e('real',C,'community_join_home',{name:'Evan W',email:'evw.sample@gmail.com',city:'Delaware',role:'Entrepreneur',description:'Get back in community with other founders'}),
e('real',C,'community_join_home',{name:'Tasha',email:'tasha.designs@gmail.com',city:'Memphis',role:'Creative',company:'Tasha Designs',description:'I do logos and websites for small businesses and want to meet other creatives'}),
e('real',C,'newsletter',{email:'someone@gmail.com'}),
];
const RUNS = 3;
const seen = L.map(() => []);
const jobs = Array.from({ length: RUNS }, () => L.map((_, i) => i)).flat();
await Promise.all(Array.from({ length: 6 }, async () => {
  while (jobs.length) {
    const i = jobs.shift();
    const res = await fetch('http://127.0.0.1:8799', { method: 'POST', body: JSON.stringify({ ...L[i], skipKeys: [] }) });
    seen[i].push(await res.json());
  }
}));
let bad = 0;
L.forEach((x, i) => {
  const held = seen[i].filter((r) => r.verdict === 'spam' && r.confidence >= HOLD_CONFIDENCE).length;
  const errors = seen[i].filter((r) => r.verdict === 'ERR').length;
  const ok = !errors && held === (x.k === 'spam' ? RUNS : 0);
  if (!ok) bad += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${x.k} ${x.fields.name || x.form}: held ${held}/${RUNS}${errors ? `, ${errors} errors` : ''}${ok ? '' : ` (${seen[i][0].reason})`}`);
});
console.log(`OUTPUT ${L.length - bad} of ${L.length} entries read right`);
process.exit(bad ? 1 : 0);
