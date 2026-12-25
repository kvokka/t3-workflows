// The rule by which a text under the workflow's own account counts as a run's. The account proves nothing: every agent of
// the machine and whoever else holds its token writes under it, and a marker can be copied. What proves it is the word of
// T3's store or the signature of the SSH key in the settings, which a T3 that lost its store still knows.
//
// Plain Node: a run applies the rule with T3's store (proof.mjs), and the look before a run with what the command line of
// T3 lists (src/program/preflight.mjs).
import { createHash } from "node:crypto";
import { markerLine, PROOF_LINE } from "./markers.mjs";

// GitHub may give a text back with other line ends than it got.
const lines = (text) => text.replaceAll("\r\n", "\n");
export const digestOf = (text) => createHash("sha256").update(lines(text)).digest("hex");

// Where the store keeps what runs wrote on `issue`: the digest of each comment, and for an issue that a run made the
// marker it was made under.
export const recordsKey = (issue) => `records/${encodeURIComponent(issue)}`;

// What a signature covers. It counts on its issue alone: with the whole text of a comment, and of an issue with its
// marker, since people may edit the rest.
export const commentClaim = (issue, text) => `${issue}\n${lines(text).trimEnd()}`;
export const issueClaim = (issue, mark) => `made ${issue}\n${mark}`;
const signatureIn = (body) => PROOF_LINE.exec(lines(body))?.[1];
// The line in front of a body that holds its signature, "" without one, and the body without that line.
export const proofOf = (body) => PROOF_LINE.exec(lines(body))?.[0] ?? "";
export const withoutProof = (body) => lines(body).replace(PROOF_LINE, "");

// Of `comments` on `issue`, oldest first, those a run wrote. An edited one is none of them, and neither is a copy, which
// can only follow its original. `digests`: those of the store. `verify`: the check of a signature (keys.mjs), if there is
// a key.
export const provenAmong = async (issue, comments, { digests = [] } = {}, verify) => {
  const own = new Map();
  for (const c of comments) {
    if (!c.viewerDidAuthor || c.lastEditedAt) continue;
    const digest = digestOf(c.body.trimEnd());
    if (own.has(digest)) continue;
    const signature = signatureIn(c.body);
    if (digests.includes(digest) ||
        (verify && signature && await verify(commentClaim(issue, withoutProof(c.body)), signature))) own.set(digest, c);
  }
  return [...own.values()];
};

// The bodies of those comments, and beside them what the account says under a marker, proven or not (`claimed`): for telling
// a person, never for acting on it.
export const accountOf = async (issue, comments, stored, verify) => {
  const bodies = (list) => list.map((c) => c.body);
  return {
    own: bodies(await provenAmong(issue, comments, stored, verify)),
    claimed: bodies(comments.filter((c) => c.viewerDidAuthor && !c.lastEditedAt && markerLine(c.body))),
  };
};

// The marker a run made `issue` under, "" where none did. The word of the store holds whatever the body says by now.
export const markOf = async (issue, { viewerDidAuthor, body }, { mark } = {}, verify) => {
  if (mark) return mark;
  const claimed = viewerDidAuthor ? markerLine(body) : "";
  const signature = claimed && signatureIn(body);
  return verify && signature && await verify(issueClaim(issue, claimed), signature) ? claimed : "";
};
