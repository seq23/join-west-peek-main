// Is there a web address in these words? The goal wall refuses one in the goal, need and city.
// linkify-it reads them against the full IANA list, so "Node.js" and "St.Louis" are not addresses.
import { LinkifyIt } from 'linkify-it';
import tlds from 'tlds' with { type: 'json' };

const linkify = new LinkifyIt({ fuzzyLink: true, fuzzyEmail: false }).tlds(tlds);

// "budget.It is urgent" is two sentences typed without a space: a bare name whose ending is Capitalised like
// the next sentence. ".Com" is how a phone capitalises a real address, so it still counts.
const NEXT_SENTENCE = /\.(?!Com$)\p{Lu}\p{Ll}*$/u;

export function hasWebAddress(text) {
  return (linkify.match(String(text || '')) || [])
    .some(({ schema, text: found }) => schema || /^www\./i.test(found) || found.includes('/') || !NEXT_SENTENCE.test(found));
}
