// The rule by which a comment counts as a run's, and the order of what runs said on an issue. The account of a comment proves
// nothing (proven.mjs), and neither do its words, since anybody can copy them. The store has each request from before it goes
// out, and the text of each has a random word of its own. So a comment with the text of a request is there once GitHub has
// carried it out, and any copy comes later. What a run says has its place in the order from the first request for it. That
// place stands in the text, where the key signs it, so a T3 that lost its store knows it as well.
//
// Without T3's globals, like proven.mjs.
import { markerLine, placeIn, PROOF_LINE, signatureIn } from "./markers.mjs";
import { commentClaim, createdText, digestOf, FIRST } from "./proven.mjs";

// What the store has for an issue under `said`: one entry for each thing that runs said there. `of`: the digest of its marker, of
// which each has its own. `after` and `turn`: its place, which is the newest comment there was before the first request, and the
// turn among those with the same one. `sent`: the requests, each with the digest of its text, the newest comment before it
// (`after`), the account (`by`), and the address of its comment (`url`). `seen`: that address comes from a look and from no
// reply. It has the text of the request ("text"), or it is of a comment that can have had it ("doubt"). With "other" the key signed
// it, and another account wrote it. That one counts again once the server has that account.

// The fields of a comment that this rule reads.
export const COMMENT = `url viewerDidAuthor author { ... on Node { id } } ${FIRST}`;
// GitHub numbers comments in the order of their creation, and the address of one ends with its number.
export const commentIn = (url) => Number(/-(\d+)$/.exec(url ?? "")?.[1] ?? 0);
export const newestIn = (comments) => Math.max(0, ...comments.map(({ url }) => commentIn(url)));
// The highest number that the store has for the issue. Somebody can have deleted that comment since.
const newestKnown = (said) => Math.max(0, ...said.flatMap((one) => [one.after, ...one.sent.flatMap(({ after, url }) => [after, commentIn(url)])]));

// The place of the thing `of` in `said`, also of one that a run is about to say first. `newest`: the newest comment it has seen.
export const placeFor = (said, of, newest) => {
  const earlier = said.find((one) => one.of === of);
  if (earlier) return { after: earlier.after, turn: earlier.turn };
  const after = Math.max(newest, newestKnown(said));
  return { after, turn: Math.max(-1, ...said.filter((one) => one.after === after).map(({ turn }) => turn)) + 1 };
};
// Two T3 servers can give the same place. The marker decides then, which a copy has as well.
export const byPlace = (a, b) => a.after - b.after || a.turn - b.turn || (a.of < b.of ? -1 : 1);
// `said` with one more request for the thing `of`, which has the place `place`.
export const withRequest = (said, of, place, request) => {
  const at = said.findIndex((one) => one.of === of);
  return at < 0 ? [...said, { of, ...place, sent: [request] }] : said.with(at, { ...said[at], sent: [...said[at].sent, request] });
};
// The number of the first comment that is known to have been there for something said, Infinity without one. A copy of a signed text
// under another account comes behind its original, so it tells at least that much.
const firstOf = ({ sent }) => Math.min(...sent.filter(({ url, seen }) => url && seen !== "doubt").map(({ url }) => commentIn(url)));
// The earliest place of the things with the digests `ofs`, and their first comment, also where it is gone by now.
export const earliest = (said, ofs) => {
  const all = said.filter(({ of }) => ofs.includes(of));
  return { ...all.toSorted(byPlace)[0], first: Math.min(...all.map(firstOf)) };
};

// `comments` with the digest of the text that each was created with, null where GitHub no longer shows that.
const readable = (comments) => comments.filter(Boolean).map((c) => {
  const text = createdText(c);
  return { c, n: commentIn(c.url), text, digest: text === null ? null : digestOf(text.trimEnd()) };
});
// The requests that only a signature tells of: those of another T3, or from before this one lost its store. A copy is no second
// one, whoever wrote the original.
const signedAmong = async (issue, list, said, verify) => {
  const known = new Set(said.flatMap(({ sent }) => sent.map(({ digest }) => digest)));
  const requests = [];
  for (const { c, text, digest } of verify ? list : []) {
    if (text === null || known.has(digest)) continue;
    known.add(digest);
    const signature = signatureIn(text), place = placeIn(text);
    if (!signature || !place || !await verify(commentClaim(issue, text.replace(PROOF_LINE, "")), signature)) continue;
    requests.push({ of: digestOf(markerLine(text)), place, sent: { digest, after: place.after, ...(c.author?.id && { by: c.author.id }), ...(!c.viewerDidAuthor && { url: c.url, seen: "other" }) } });
  }
  return requests;
};
// Whether `one` can be what the request brought: written behind it, and under its account.
const canBe = ({ after, by }, { c, n }) => n > after && (by ? by === c.author?.id : c.viewerDidAuthor);
// The address of a request by a look. The first comment with its text has it. Two looks can end in the other order, so an
// earlier one always wins over one that a look found. A comment whose first text GitHub no longer shows can be the one too. While
// nothing better is known, it leaves a doubt, and no later one counts. The doubt ends once that comment turns out to be of another
// request.
const found = (request, list, taken) => {
  if (request.url && (!request.seen || request.seen === "other")) return request;
  const { seen, digest } = request;
  const url = seen === "doubt" && taken.has(commentIn(request.url)) ? undefined : request.url;
  const first = list.find((one) => canBe(request, one) && (one.digest === digest || (!url && one.digest === null && !taken.has(one.n))));
  if (!first) return request;
  const by = first.digest === null ? "doubt" : "text";
  const known = url ? commentIn(url) : Infinity;
  return first.n < known || (first.n === known && seen === "doubt" && by === "text") ? { ...request, url: first.c.url, seen: by } : request;
};
// `said` with the requests of `signed`, and with an address for each request whose comment is in `list`. The same array where
// nothing changes.
const settle = (said, list, signed) => {
  let next = said;
  for (const { of, place, sent } of signed)
    if (!next.some((one) => one.sent.some(({ digest }) => digest === sent.digest))) next = withRequest(next, of, place, sent);
  const taken = new Set(next.flatMap(({ sent }) => sent).filter(({ url, seen }) => url && seen !== "doubt").map(({ url }) => commentIn(url)));
  return next.map((one) => {
    const sent = one.sent.map((request) => found(request, list, taken));
    return sent.every((request, i) => request === one.sent[i]) ? one : { ...one, sent };
  }).reduce((all, one, i) => one === all[i] ? all : all.with(i, one), next);
};
// The comments of `list` that runs wrote and nobody edited, in the order in which runs said them first. GitHub can carry out a
// request long after it failed, so one thing can have two. `each`: all of them, and otherwise the first alone.
const inOrder = (said, list, each) => said.toSorted(byPlace).flatMap(({ sent }) => {
  const own = list.filter(({ c, n, digest }) => !c.lastEditedAt && sent.some((request) =>
    request.url && commentIn(request.url) === n && request.digest === digest && (request.seen !== "other" || c.viewerDidAuthor)));
  return (each ? own : own.slice(0, 1)).map(({ c }) => c);
});

// `look(said)`: `said` with what `comments` on `issue`, oldest first, tell of it. `own(said)`: the comments that count then.
// `said`: that of the store. `verify`: the check of a signature (keys.mjs), if there is a key.
export const lookAt = async (issue, comments, said = [], verify) => {
  const list = readable(comments);
  const signed = await signedAmong(issue, list, said, verify);
  return { look: (held) => settle(held, list, signed), own: (held, each) => inOrder(held, list, each) };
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
