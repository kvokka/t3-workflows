// What a run writes under the workflow's account, made so that a later run can prove it (the rule: proven.mjs).
import { tryPromise } from "../engine/step.mjs";
import { identityOf } from "../settings/run.mjs";
import { sign, verifier } from "./keys.mjs";
import { accountOf, commentClaim, digestOf, issueClaim, markOf, proofOf, provenAmong, recordsKey } from "./proven.mjs";

const S = Schema;

const Written = S.Struct({ digests: S.Array(S.String), mark: S.optional(S.String) });
const entry = (issue) => T3.store.entry(recordsKey(issue), Written);
const writtenOn = (issue) => Effect.map(entry(issue).get, (held) => Option.getOrNull(held) ?? { digests: [] });
const note = (issue, change) => entry(issue).update((held) => change(Option.getOrNull(held) ?? { digests: [] }));

const proofBy = (identity, claim) => Effect.map(tryPromise(() => sign(identity, claim)), (signature) => `<!-- proof ${signature} -->\n`);

// `text` as the run `run` sends it to GitHub for a comment on `issue`, signed with the key of its own settings. Its digest
// is stored first, so that a comment whose reply is lost is known as well.
export const vouchedFor = (run, issue, text) => Effect.gen(function* () {
  const identity = yield* identityOf(run);
  const body = (identity ? yield* proofBy(identity, commentClaim(issue, text)) : "") + text;
  const digest = digestOf(body.trimEnd());
  yield* note(issue, (held) => held.digests.includes(digest) ? held : { ...held, digests: [...held.digests, digest] });
  return body;
});
// `text` as the body of the issue `held` that the run made or found under `mark`, which is stored as well. A signature
// already there stays when it holds or when this run has no key.
export const vouchedIssue = (run, held, text, mark) => Effect.gen(function* () {
  yield* note(held.url, (known) => ({ ...known, mark }));
  const identity = yield* identityOf(run);
  const signed = !identity || (yield* tryPromise(() => markOf(held.url, held, {}, verifier(identity)))) === mark;
  return (signed ? proofOf(held.body) : yield* proofBy(identity, issueClaim(held.url, mark))) + text;
});

// The rule with what this T3 knows. `identity`: the key to check signatures with, null for none.
const known = (rule) => (issue, given, identity) => Effect.flatMap(writtenOn(issue), (held) =>
  tryPromise(() => rule(issue, given, held, identity && verifier(identity))));
export const proven = known(provenAmong);
export const accountIn = known(accountOf);
export const madeAs = known(markOf);
