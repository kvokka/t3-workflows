// What a run writes under the workflow's account, made so that a later run can prove it (the rule: proven.mjs).
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { tryPromise } from "../engine/step.mjs";
import { identityOf } from "../settings/run.mjs";
import { sign, verifier } from "./keys.mjs";
import { proofsIn, withPlace } from "./markers.mjs";
import {
  beginningAt, beginningIn, beginningOf, BEGINNINGS, claiming, commentClaim, digestOf, editedSince, issueClaim, issuesMade, markOf, othersBefore, pendingIssue, proofLine,
  RECORDS, recordsKey, signatureOf,
} from "./proven.mjs";
import { accountWith, earliest, lookAt, placeFor, withRequest } from "./said.mjs";

const S = Schema;

const Request = S.Struct({ digest: S.String, after: S.Number, by: S.optional(S.String), url: S.optional(S.String), seen: S.optional(S.Literals(["text", "doubt", "other"])) });
const Said = S.Struct({ of: S.String, after: S.Number, turn: S.Number, sent: S.Array(Request) });
// `loose`: a run has made the issue for a parent and doesn't know yet that GitHub shows it there.
const Written = S.Struct({ said: S.optional(S.Array(Said)), mark: S.optional(S.String), loose: S.optional(S.Boolean) });
const entry = (issue) => T3.store.entry(recordsKey(issue), Written);
const writtenOn = (issue) => Effect.map(entry(issue).get, (held) => Option.getOrNull(held) ?? {});
const note = (issue, change) => Effect.map(entry(issue).update((held) => change(Option.getOrNull(held) ?? {})), Option.getOrNull);
const noteSaid = (issue, change) => Effect.map(note(issue, (held) => ({ ...held, said: change(held.said ?? []) })), ({ said }) => said);

// `text` with the marker `mark` as the run `run` sends it to GitHub for a comment on `issue`, signed with the key of its own
// settings. `by` and `after`: the account and the newest comment of the look before. The store has the request first (said.mjs), so
// a comment whose reply is lost is known as well. A request that got no answer can still arrive, so each of them stays.
export const vouchedFor = (run, issue, mark, text, { by, after }) => Effect.gen(function* () {
  const identity = yield* identityOf(run);
  const of = digestOf(mark);
  for (;;) {
    const { said = [] } = yield* writtenOn(issue);
    const place = placeFor(said, of, after);
    const placed = withPlace(text, randomUUID(), place);
    const body = identity ? `${proofLine(yield* tryPromise(() => sign(identity, commentClaim(issue, placed))))}\n${placed}` : placed;
    const request = { digest: digestOf(body.trimEnd()), after, ...(by && { by }) };
    // Another run can have taken the place while this one signed it.
    let free;
    yield* noteSaid(issue, (held) => {
      free = isDeepStrictEqual(placeFor(held, of, after), place);
      return free ? withRequest(held, of, place, request) : held;
    });
    if (free) return body;
  }
});
// GitHub has answered the request with the text `body` with the address `url`.
export const answered = (issue, body, url) => {
  const digest = digestOf(body.trimEnd());
  return noteSaid(issue, (said) => said.map((one) => ({ ...one, sent: one.sent.map((request) => {
    if (request.digest !== digest) return request;
    const { seen: _, ...known } = request;
    return { ...known, url };
  }) })));
};
// The creation of an issue under `mark` in the repository `target`, null where none is under way, and a new one there. One
// that is under way keeps its word and its place. `after`: the number of the newest issue there. `words`: the digest of the
// title and the text of the request.
const Beginning = S.Struct({ word: S.String, after: S.Number, words: S.String });
export const begunIssue = (target, mark) => Effect.map(T3.store.entry(beginningAt(target, mark), Beginning).get, Option.getOrNull);
// Those under way whose marker `counts(mark)`, each with its repository.
export const begunIssues = (counts) => Effect.map(T3.store.entries(BEGINNINGS, Beginning), (all) => all.map(({ key }) => beginningIn(key)).filter(({ mark }) => counts(mark)));
export const beginIssue = (target, mark, after, words) => Effect.map(T3.store.entry(beginningAt(target, mark), Beginning)
  .update((begun) => ({ ...(Option.getOrNull(begun) ?? { word: randomUUID(), after }), words })), Option.getOrNull);
// A run made `issue` under `mark`, or found it as its own.
export const noteIssue = (issue, mark, loose) => note(issue, ({ loose: _, ...known }) => ({ ...known, mark, ...(loose && { loose }) }));
// The issues that runs made for a parent under a marker that `counts(mark)`, and that have maybe never come there.
export const looseIssues = (counts) => Effect.map(T3.store.entries(RECORDS, Written), (all) =>
  all.filter(({ value }) => value.loose && counts(value.mark)).map(({ key }) => decodeURIComponent(key.slice(RECORDS.length))));
// The marker under which a run of this T3 made `issue`, by its store alone; "" without one.
export const madeHere = (issue) => Effect.map(writtenOn(issue), ({ mark = "" }) => mark);
// The word of its creation is out of its text.
export const endBeginning = (issue, mark) => T3.store.entry(beginningOf(issue, mark), Beginning).delete;
// The signature for that issue, whose body is `held` now. The one there stays when it holds, or when this run has no key to
// tell. Undefined where neither has one.
export const issueSignature = (run, issue, held, mark) => Effect.gen(function* () {
  const identity = yield* identityOf(run);
  return !identity ? proofsIn(held)[0] : yield* tryPromise(async () =>
    await signatureOf(issue, held, mark, verifier(identity)) ?? await sign(identity, issueClaim(issue, mark)));
});
export const withSignature = (text, signature) => !signature || proofsIn(text).includes(signature) ? text : `${proofLine(signature)}\n${text}`;

// `issuesMade` by what this T3 knows.
export const madeUnder = (target, mark) => Effect.map(T3.store.entries(RECORDS, Written), (all) =>
  issuesMade(all.map(({ key, value }) => [key, value]), target, mark));

// The marker of an issue by what this T3 knows. `identity`: the key to check signatures with, null for none.
export const madeAs = (issue, given, identity) => Effect.flatMap(writtenOn(issue), (held) => tryPromise(() => markOf(issue, given, held, identity && verifier(identity))));
// The comments among `comments` on `issue`, oldest first, that a run wrote (`inOrder` of said.mjs, also for `each`). Somebody can
// edit or delete one at any time, and a copy may be there by then. So the store keeps the address of each from the first look
// that finds it, whoever looks.
export const proven = (issue, comments, identity, { each } = {}) => Effect.gen(function* () {
  const { said = [] } = yield* writtenOn(issue);
  const { look, own } = yield* tryPromise(() => lookAt(issue, comments, said, identity && verifier(identity)));
  return own(look(said) === said ? said : yield* noteSaid(issue, look), each);
});
// The place of what runs said on `issue` under one of `marks` (`earliest` of said.mjs), once a look has been there.
export const placeOf = (issue, marks) => Effect.map(writtenOn(issue), ({ said = [] }) => earliest(said, marks.map(digestOf)));
export const accountIn = (issue, comments, identity) => Effect.map(proven(issue, comments, identity), (own) => accountWith(own, comments));
// The issue among `issues` that a run is known to have made under `mark`, undefined without one.
export const madeAmong = (issues, mark, identity) => Effect.gen(function* () {
  for (const issue of claiming(issues, mark)) if ((yield* madeAs(issue.url, issue, identity)) === mark) return issue;
});
// `pendingIssue` by what this T3 knows. `read` gives the text that the issue at an address was created with, and `ask` the
// answer of GitHub to a query about the repository.
export const begunAmong = (issues, target, mark, identity, { read, ask }) => Effect.gen(function* () {
  const begun = yield* begunIssue(target, mark);
  const first = new Map();
  for (const issue of editedSince(issues, begun)) first.set(issue.url, (yield* madeAs(issue.url, issue, identity)) ? "" : yield* read(issue.url));
  const asking = othersBefore(issues, begun, first);
  let next = asking.next();
  while (!next.done) next = asking.next(yield* ask(next.value));
  return pendingIssue(issues, mark, begun, first, next.value);
});
