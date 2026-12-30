// Is there a web address in these words? The goal wall refuses one in the goal, need and city.
// linkifyjs reads them against the IANA list, so "Node.js" and "St.Louis" are not addresses. It carries the
// list in its own code, which the Cloudflare Pages bundler can read (it cannot read a JSON import).
import { find } from 'linkifyjs';

// "budget.It is urgent" is two sentences typed without a space. A real web ending after the period,
// however it is capitalised ("JaneDoe.Org", and ".Com" is how a phone types one), is still an address.
// Only the endings listed here count when capitalised: a rarer one ("JaneDoe.Rocks") reads as a new sentence.
const WEB_ENDINGS = 'Com|Org|Net|Edu|Gov|Co|Ai|Io|Me|Us|Uk|Ca|Tv|Vc|Ly|Fm|Shop|Store|Art|App|Dev|Biz|Info|Xyz|Online|Site|Tech|Design|Studio'
  + '|Agency|Ventures|Photography|Photos|Media|Capital|Group|Consulting|Global|Company|Solutions|Services|Marketing|Digital|Law|Legal|Coach|Realty|Homes|Events|Foundation|Community|Network|Academy|Blog|Email|Partners|Holdings|Club|Space|Fitness|Salon|Beauty|Fashion|Gallery|Music|Film|Institute|Pro|Inc|Llc|Cloud';
const NEXT_SENTENCE = new RegExp(`\\.(?!(?:${WEB_ENDINGS})$)\\p{Lu}\\p{Ll}*$`, 'u');

function isAddress(found) {
  if (/^www\./i.test(found) || found.includes('/') || !NEXT_SENTENCE.test(found)) return true;
  // "see example.com.It is great" reads as one name: judge what is left without the next sentence's first word.
  return hasWebAddress(found.replace(NEXT_SENTENCE, ''));
}

export function hasWebAddress(text) {
  // "JaneDoe . Org" is read as one name. Only before com, org or net, which are not ordinary words.
  const joined = String(text || '').replace(/ +\. +(?=(?:com|org|net)(?![\p{L}\p{N}]))/giu, '.');
  return find(joined, 'url').some((match) => isAddress(match.value));
}
