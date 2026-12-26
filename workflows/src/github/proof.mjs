// What a run writes under the workflow's account, made so that a later run can prove it (the rule: proven.mjs).
import { randomUUID } from "node:crypto";
import { tryPromise } from "../engine/step.mjs";
import { identityOf } from "../settings/run.mjs";
import { sign, verifier } from "./keys.mjs";
import { proofsIn } from "./markers.mjs";
import {
  accountOf, beginningAt, beginningOf, claiming, commentClaim, digestOf, editedSince, issueClaim, issuesMade, markOf, othersBefore, pendingIssue,
  proofLine, provenAmong, RECORDS, recordsKey, signatureOf,
} from "./proven.mjs";

const S = Schema;

const Written = S.Struct({ digests: S.Array(S.String), by: S.optional(S.Array(S.String)), mark: S.optional(S.String) });
const entry = (issue) => T3.store.entry(recordsKey(issue), Written);
const writtenOn = (issue) => Effect.map(entry(issue).get, (held) => Option.getOrNull(held) ?? { digests: [] });
const note = (issue, change) => entry(issue).update((held) => change(Option.getOrNull(held) ?? { digests: [] }));

// The accounts that runs of this T3 wrote comments on `issue` with.
export const accountsOn = (issue) => Effect.map(writtenOn(issue), ({ by }) => by);
const withOne = (list = [], one) => !one || list.includes(one) ? list : [...list, one];
// `text` as the run `run` sends it to GitHub for a comment on `issue`, signed with the key of its own settings. Its digest
// is stored first with the `account` that sends it, so that a comment whose reply is lost is known as well, also once the
// server has another account.
export const vouchedFor = (run, issue, text, account) => Effect.gen(function* () {
  const identity = yield* identityOf(run);
  const body = identity ? `${proofLine(yield* tryPromise(() => sign(identity, commentClaim(issue, text))))}\n${text}` : text;
  const digest = digestOf(body.trimEnd());
  yield* note(issue, (held) => ({ ...held, digests: withOne(held.digests, digest), by: withOne(held.by, account) }));
  return body;
});
// The creation of an issue under `mark` in the repository `target`, null where none is under way, and a new one there. One
// that is under way keeps its word and its place. `after`: the number of the newest issue there. `words`: the digest of the
// title and the text of the request.
const Beginning = S.Struct({ word: S.String, after: S.Number, words: S.String });
export const begunIssue = (target, mark) => Effect.map(T3.store.entry(beginningAt(target, mark), Beginning).get, Option.getOrNull);
export const beginIssue = (target, mark, after, words) => Effect.map(T3.store.entry(beginningAt(target, mark), Beginning)
  .update((begun) => ({ ...(Option.getOrNull(begun) ?? { word: randomUUID(), after }), words })), Option.getOrNull);
// A run made `issue` under `mark`, or found it as its own.
export const noteIssue = (issue, mark) => note(issue, (known) => ({ ...known, mark }));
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

// The rule with what this T3 knows. `identity`: the key to check signatures with, null for none.
const known = (rule) => (issue, given, identity) => Effect.flatMap(writtenOn(issue), (held) =>
  tryPromise(() => rule(issue, given, held, identity && verifier(identity))));
export const proven = known(provenAmong);
export const accountIn = known(accountOf);
export const madeAs = known(markOf);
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
