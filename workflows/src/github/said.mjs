// The rule by which a comment counts as a run's, and the order of what runs said on an issue. The account of a comment proves
// nothing (proven.mjs), and neither do its words, since anybody can copy them. The store has each request from before it goes
// out, and the text of each has a random word of its own. So a comment with the text of a request is there once GitHub has
// carried it out, and any copy comes later. What a run says has its place in the order from the first request for it. That
// place stands in the text, where the key signs it, so a T3 that lost its store knows it as well.
//
// Plain Node, like proven.mjs.
import { markerLine, placeIn, PROOF_LINE, signatureIn } from "./markers.mjs";
import { commentClaim, createdText, digestOf, FIRST } from "./proven.mjs";

// What the store has for an issue under `said`: one entry for each thing that runs said there, in the order of the first
// requests. `of`: the digest of its marker, of which each has its own. `after`: the number of the newest comment there was before
// the first request. `sent`: the requests, each with the digest of its text, the newest comment before it (`after`), the
// account (`by`), and the address of its comment (`url`). `seen`: a look found that address, and no reply gave it.

// The fields of a comment that this rule reads.
export const COMMENT = `url viewerDidAuthor author { ... on Node { id } } ${FIRST}`;
// GitHub numbers comments in the order of their creation, and the address of one ends with its number.
export const commentIn = (url) => Number(/-(\d+)$/.exec(url ?? "")?.[1] ?? 0);
export const newestIn = (comments) => Math.max(0, ...comments.map(({ url }) => commentIn(url)));
// The highest number that the store has for the issue. Somebody can have deleted that comment since.
export const newestKnown = (said) => Math.max(0, ...said.flatMap((one) => [one.after, ...one.sent.flatMap(({ after, url }) => [after, commentIn(url)])]));

// `comments` with the digest of the text that each was created with, null where GitHub no longer shows that.
const readable = (comments) => comments.map((c) => {
  const text = createdText(c);
  return { c, n: commentIn(c.url), text, digest: text === null ? null : digestOf(text.trimEnd()) };
});
// `said` with one more request for the thing `of`.
export const withRequest = (said, of, request) => {
  const at = said.findIndex((one) => one.of === of);
  return at < 0 ? [...said, { of, after: request.after, sent: [request] }] : said.with(at, { ...said[at], sent: [...said[at].sent, request] });
};
// The requests that only a signature tells of: those of another T3, or from before this one lost its store. A copy is no second one.
const signedAmong = async (issue, list, said, verify) => {
  const known = new Set(said.flatMap(({ sent }) => sent.map(({ digest }) => digest)));
  const requests = [];
  for (const { c, text, digest } of verify ? list : []) {
    if (text === null || known.has(digest) || !c.viewerDidAuthor) continue;
    const signature = signatureIn(text), place = placeIn(text);
    if (!signature || !place || !await verify(commentClaim(issue, text.replace(PROOF_LINE, "")), signature)) continue;
    known.add(digest);
    requests.push({ of: digestOf(markerLine(text)), sent: { digest, after: place.after, ...(c.author?.id && { by: c.author.id }) } });
  }
  return requests;
};
// Whether `one` can be what the request brought: written behind it, under its account, and created with its text. One whose first
// text GitHub no longer shows can be, so nothing behind it counts.
const fits = ({ digest, after, by }, one) => one.n > after && (by ? by === one.c.author?.id : one.c.viewerDidAuthor) && (one.digest === null || one.digest === digest);
// `said` with the requests of `signed`, and with an address for each request whose comment is in `list`. That is the first one
// that fits. Two looks can end in the other order, so the earlier comment always wins over one that a look found. The same array
// where nothing changes.
const settle = (said, list, signed) => {
  let next = said;
  for (const { of, sent } of signed) {
    if (!next.some((one) => one.sent.some(({ digest }) => digest === sent.digest))) next = withRequest(next, of, sent);
  }
  const answered = new Set(next.flatMap(({ sent }) => sent).filter(({ url, seen }) => url && !seen).map(({ url }) => commentIn(url)));
  const found = (request) => {
    if (request.url && !request.seen) return request;
    const first = list.find((one) => !answered.has(one.n) && fits(request, one));
    return !first || (request.url && commentIn(request.url) <= first.n) ? request : { ...request, url: first.c.url, seen: true };
  };
  return next.map((one) => {
    const sent = one.sent.map(found);
    return sent.every((request, i) => request === one.sent[i]) ? one : { ...one, sent };
  }).reduce((all, one, i) => one === all[i] ? all : all.with(i, one), next);
};
// The comments of `list` that runs wrote and nobody edited, one for each thing said, in the order of the first requests. GitHub can
// carry out a request long after it failed, and a run says a comment again that somebody deleted. `first`: the number of
// the first comment that had it.
const inOrder = (said, list) => said.flatMap(({ after, sent }, turn) => {
  const known = sent.filter(({ url }) => url);
  const one = list.find(({ c, n, digest }) => !c.lastEditedAt && known.some((request) => commentIn(request.url) === n && request.digest === digest));
  return one ? [{ c: { ...one.c, first: Math.min(...known.map(({ url }) => commentIn(url))) }, n: one.n, ...(placeIn(one.c.body) ?? { after, turn }) }] : [];
}).sort((a, b) => a.after - b.after || a.turn - b.turn || a.n - b.n).map(({ c }) => c);

// `look(said)`: `said` with what `comments` on `issue`, oldest first, tell of it. `own(said)`: the comments that count then.
// `said`: that of the store. `verify`: the check of a signature (keys.mjs), if there is a key.
export const lookAt = async (issue, comments, said = [], verify) => {
  const list = readable(comments);
  const signed = await signedAmong(issue, list, said, verify);
  return { look: (held) => settle(held, list, signed), own: (held) => inOrder(held, list) };
};
// The bodies of those comments (`own`), and beside them what the account says under a marker, proven or not (`claimed`): for
// telling a person, never for acting on it.
export const accountWith = (own, comments) => ({
  own: own.map((c) => c.body), claimed: comments.filter((c) => c.viewerDidAuthor && !c.lastEditedAt && markerLine(c.body)).map((c) => c.body),
});
export const accountOf = async (issue, comments, { said = [] } = {}, verify) => {
  const { look, own } = await lookAt(issue, comments, said, verify);
  return accountWith(own(look(said)), comments);
};
