// Which comments under the workflow's own account are its own. The account proves nothing: every agent of the machine and
// whoever else holds its token writes under it, and a marker can be copied. T3's store keeps the digest of each comment a
// run wrote. A T3 that lost its store recognizes them by the signature of the SSH key in the settings.
import { createHash } from "node:crypto";
import { sign, verifier } from "./keys.mjs";
import { PROOF_LINE } from "./markers.mjs";

const S = Schema;

// GitHub may give a text back with other line ends than it got.
const lines = (text) => text.replaceAll("\r\n", "\n");
export const digestOf = (text) => createHash("sha256").update(lines(text)).digest("hex");

// What a run wrote on `issue`, by digest, and the key it signs with there.
const Written = S.Struct({ identity: S.NullOr(S.String), digests: S.Array(S.String) });
const entry = (issue) => T3.store.entry(`records/${encodeURIComponent(issue)}`, Written);
const writtenOn = (issue) => Effect.map(entry(issue).get, (held) => Option.getOrNull(held) ?? { identity: null, digests: [] });
// From here on, comments on `issue` are signed with the key `identity`, null for none.
export const signOn = (issue, identity) => Effect.asVoid(entry(issue).update((held) =>
  ({ identity, digests: Option.getOrNull(held)?.digests ?? [] })));
export const signLike = (issue, parent) => Effect.flatMap(writtenOn(parent), ({ identity }) => signOn(issue, identity));

const signed = (issue, text) => `${issue}\n${lines(text).trimEnd()}`; // a signature counts on its issue alone
// `text` as it goes to GitHub. Its digest is stored first, so that a comment whose reply is lost is known as well.
export const vouchedFor = (issue, text) => Effect.gen(function* () {
  const { identity } = yield* writtenOn(issue);
  const body = identity ? `<!-- proof ${yield* sign(identity, signed(issue, text))} -->\n${text}` : text;
  const digest = digestOf(body.trimEnd());
  yield* entry(issue).update((held) => {
    const { digests } = Option.getOrNull(held) ?? { digests: [] };
    return { identity, digests: digests.includes(digest) ? digests : [...digests, digest] };
  });
  return body;
});

// Of `comments` on `issue`, oldest first, those a run wrote. An edited one is none of them, and neither is a copy, which
// can only follow its original. `identity`: the key to check signatures with, by default the one of the store.
export const proven = (issue, comments, identity) => Effect.gen(function* () {
  const held = yield* writtenOn(issue);
  const key = identity ?? held.identity;
  const verify = key && verifier(key);
  const own = new Map();
  for (const c of comments) {
    if (!c.viewerDidAuthor || c.lastEditedAt) continue;
    const digest = digestOf(c.body.trimEnd());
    if (own.has(digest)) continue;
    const body = lines(c.body);
    const signature = PROOF_LINE.exec(body)?.[1];
    if (held.digests.includes(digest) || (verify && signature && (yield* verify(signed(issue, body.replace(PROOF_LINE, "")), signature))))
      own.set(digest, c);
  }
  return [...own.values()];
});
