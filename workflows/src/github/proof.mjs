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

const Said = S.Struct({ digest: S.String, url: S.optional(S.String), by: S.optional(S.String), after: S.optional(S.Number) });
const Written = S.Struct({ said: S.optional(S.Array(Said)), digests: S.optional(S.Array(S.String)), mark: S.optional(S.String) });
const entry = (issue) => T3.store.entry(recordsKey(issue), Written);
const writtenOn = (issue) => Effect.map(entry(issue).get, (held) => Option.getOrNull(held) ?? {});
const note = (issue, change) => entry(issue).update((held) => change(Option.getOrNull(held) ?? {}));

// `text` as the run `run` sends it to GitHub for a comment on `issue`, signed with the key of its own settings. The store has it
// first, with `by` and `after` as in `provenAmong`, so that a comment whose reply is lost is known as well. A request that
// got no answer can still arrive, so its entry stays.
export const vouchedFor = (run, issue, text, { by, after }) => Effect.gen(function* () {
  const identity = yield* identityOf(run);
  const body = identity ? `${proofLine(yield* tryPromise(() => sign(identity, commentClaim(issue, text))))}\n${text}` : text;
  const digest = digestOf(body.trimEnd());
  yield* note(issue, ({ said = [], ...held }) => ({ ...held, said: said.some((one) => one.digest === digest && !one.url && one.by === by) ? said
    : [...said, { digest, after, ...(by && { by }) }] }));
  return body;
});
// GitHub has given the comment with that text the address `url`.
export const noteSaid = (issue, body, url) => {
  const digest = digestOf(body.trimEnd());
  return note(issue, ({ said = [], ...held }) => ({ ...held, said: [...said.filter((one) => one.digest !== digest || (one.url && one.url !== url)), { digest, url }] }));
};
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
