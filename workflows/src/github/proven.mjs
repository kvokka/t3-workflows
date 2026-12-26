// The rule by which a text under the workflow's own account counts as a run's. The account proves nothing: every agent of
// the machine and whoever else holds its token writes under it, and a marker can be copied. What proves it is the word of
// T3's store or the signature of the SSH key in the settings, which a T3 that lost its store still knows.
//
// Plain Node: a run applies the rule with T3's store (proof.mjs), and the look before a run with what the command line of
// T3 lists (src/program/preflight.mjs).
import { createHash } from "node:crypto";
import { markerLine, markerLines, PROOF_LINE, proofsIn } from "./markers.mjs";

// GitHub may give a text back with other line ends than it got.
const lines = (text) => text.replaceAll("\r\n", "\n");
export const digestOf = (text) => createHash("sha256").update(lines(text)).digest("hex");

// GitHub knows the address of an issue also with `www.`, with the place of a comment, or in another case. It answers with its
// own form.
const placeOf = (issue) => issue.toLowerCase().replace(/^https?:\/\/(?:www\.)?/, "").replace(/#.*$/, "");
export const sameIssue = (one, other) => placeOf(one) === placeOf(other);
// Why the issue or the comment at `url` is none of the repository `name`, the origin of the checkout `cwd`; null where it is.
export const foreignIssue = (url, name, cwd) => {
  const [, repository] = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/issues\/\d+(?:#.*)?$/.exec(url) ?? [];
  return repository?.toLowerCase() === name.toLowerCase() ? null : `${url} is no issue of ${name}, the origin of ${cwd}`;
};

// Where the store keeps what runs wrote on `issue`, and for an issue that a run made the marker it was made under (`mark`).
// `said` has each comment: the digest of its text with its address. As long as GitHub has not answered, it has the account
// that sent it (`by`) and the number of the newest comment there was before (`after`) in place of the address. `digests`:
// those of an older version, without either.
export const RECORDS = "records/";
export const recordsKey = (issue) => RECORDS + encodeURIComponent(issue);
// Where the issues of the repository that `gh` calls `target` are, and those of the one that has `issue`. An origin can
// spell the name in another case than GitHub.
const siteOf = (target) => `https://${target.split("/").length > 2 ? target : `github.com/${target}`}/issues/`.toLowerCase();
const siteWith = (issue) => issue.slice(0, issue.lastIndexOf("/") + 1).toLowerCase();
const numberIn = (issue) => Number(issue.slice(issue.lastIndexOf("/") + 1));
// Where the store keeps the creation of an issue until that issue is known: `{ word, after }`, a random word and the number
// of the newest issue there was before. A run records both before it sends the issue with that word in it, so an issue whose
// creation lost its reply is found again. The marker can stand in any other text.
const beginningKey = (site, mark) => `issue-beginnings/${encodeURIComponent(`${site} ${mark}`)}`;
export const beginningAt = (target, mark) => beginningKey(siteOf(target), mark);
export const beginningOf = (issue, mark) => beginningKey(siteWith(issue), mark);
export const beginningLine = (word) => `<!-- begun ${word} -->`;
export const withoutBeginning = (body, word) => body.split("\n").filter((line) => line.trimEnd() !== beginningLine(word)).join("\n");
// The addresses of the issues that runs made under `mark` in that repository, the newest first, by the `[key, value]` of all
// those records. There is a second one once somebody deleted the first or moved it, so the caller has to ask GitHub for each.
export const issuesMade = (records, target, mark) => {
  const site = siteOf(target);
  return [...records].filter(([, value]) => value.mark === mark).map(([key]) => decodeURIComponent(key.slice(RECORDS.length)))
    .filter((issue) => issue.toLowerCase().startsWith(site)).sort((a, b) => numberIn(b) - numberIn(a));
};

// What a signature covers. It counts on its issue alone: with the whole text of a comment, and of an issue with its
// marker, since people may edit the rest.
export const commentClaim = (issue, text) => `${issue}\n${lines(text).trimEnd()}`;
export const issueClaim = (issue, mark) => `made ${issue}\n${mark}`;
const signatureIn = (body) => PROOF_LINE.exec(lines(body))?.[1];
export const proofLine = (signature) => `<!-- proof ${signature} -->`;

// The fields of a comment that this rule reads.
export const COMMENT = "url body viewerDidAuthor lastEditedAt author { ... on Node { id } }";
// GitHub numbers comments in the order of their creation, and the address of one ends with its number.
const commentIn = (url) => Number(/-(\d+)$/.exec(url ?? "")?.[1] ?? 0);
export const newestIn = (comments) => Math.max(0, ...comments.map(({ url }) => commentIn(url)));
const sentAs = ({ digest, url, by, after }, given, c) => digest === given &&
  (url ? commentIn(url) === commentIn(c.url) : (by ? by === c.author?.id : c.viewerDidAuthor) && commentIn(c.url) > after);
// Of `comments` on `issue`, oldest first, those a run wrote. An edited one is none of them, and neither is a copy. The store
// knows the address of the original. Without that, the copy can only follow it. `said` and `digests`: those of the store.
// `verify`: the check of a signature (keys.mjs), if there is a key.
export const provenAmong = async (issue, comments, { said = [], digests = [] } = {}, verify) => {
  const own = new Map();
  for (const c of comments) {
    if (c.lastEditedAt) continue;
    const digest = digestOf(c.body.trimEnd());
    if (own.has(digest)) continue;
    const signature = signatureIn(c.body);
    if (said.some((one) => sentAs(one, digest, c)) || (c.viewerDidAuthor && !said.some((one) => one.digest === digest) && (digests.includes(digest) ||
        (verify && signature && await verify(commentClaim(issue, lines(c.body).replace(PROOF_LINE, "")), signature))))) own.set(digest, c);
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

// The marker a run made `issue` under, "" where none did. The word of the store holds whatever the body says by now. Without
// it both hidden lines have to be there, wherever people moved them. A body with more of them than a few is no run's.
const FEW = 3;
export const markOf = async (issue, { viewerDidAuthor, body }, { mark } = {}, verify) => {
  if (mark) return mark;
  if (!verify || !viewerDidAuthor) return "";
  for (const claimed of new Set(markerLines(body).slice(-FEW))) if (await signatureOf(issue, body, claimed, verify)) return claimed;
  return "";
};
// The issues among `issues` that a run may have made under `mark`. The one that `markOf` gives the same marker is its own.
export const claiming = (issues, mark) => issues.filter(({ viewerDidAuthor, body }) => viewerDidAuthor && markerLines(body).includes(mark));

// GitHub numbers the issues of a repository in the order of their creation and never gives a number twice.
const numberOf = ({ url }) => numberIn(url);
export const numbersOf = (addresses) => addresses.map(numberIn);
export const newestOf = (issues) => Math.max(0, ...issues.map(numberOf));
// The text an issue was created with, by the answer to `CREATION`; null where GitHub no longer shows it. The history of an
// issue that somebody edited ends with that text, whole in `diff`, which is null for an issue created without one. A person
// can delete an entry of the history.
export const CREATION = "query($url: URI!) { resource(url: $url) { ... on Issue { url body lastEditedAt includesCreatedEdit userContentEdits(last: 1) { nodes { diff deletedAt } } } } }";
export const createdText = ({ body, lastEditedAt, includesCreatedEdit, userContentEdits }) => {
  if (!lastEditedAt) return body;
  const first = userContentEdits.nodes[0];
  return includesCreatedEdit && first && !first.deletedAt ? first.diff ?? "" : null;
};
// The issues among `issues` whose first text `pendingIssue` needs beside the present one. Whose they are says nothing: the
// workflows can have got another account since the creation.
export const editedSince = (issues, begun) => begun ? issues.filter((issue) => issue.lastEditedAt && numberOf(issue) > begun.after) : [];
// The oldest issue that was created with the word of `begun` (`found`), and those before it whose first text GitHub no longer
// shows (`hidden`). `first`: as for `pendingIssue`.
const begunAt = (issues, begun, first) => {
  const textOf = (issue) => issue.lastEditedAt ? first.get(issue.url) ?? null : issue.body;
  const later = issues.filter((issue) => numberOf(issue) > begun.after).sort((a, b) => numberOf(a) - numberOf(b));
  const at = later.findIndex((issue) => textOf(issue)?.split(/\r?\n/).includes(beginningLine(begun.word)));
  const found = later[at];
  return { found, hidden: later.slice(0, at < 0 ? later.length : at).filter((issue) => textOf(issue) === null) };
};
// The numbers that GitHub gave out between the start of the creation and the issue `found`, and that none of `issues` has.
const unseen = (issues, begun, found) => {
  const seen = new Set(issues.map(numberOf));
  const numbers = [];
  for (let n = begun.after + 1; n < numberOf(found); n++) if (!seen.has(n)) numbers.push(n);
  return numbers;
};
// Asks which of these numbers belong to something else than an issue: gives one query after the other, takes the data of each
// answer, and returns those numbers. Asked for the address of an issue, GitHub calls a pull request an issue too. A
// discussion has no address that it takes, so the list of them is read back to the first number in question.
const AT_ONCE = 100;
export const othersBefore = function* (issues, begun, first) {
  const { found } = begun ? begunAt(issues, begun, first) : {};
  const left = new Set(found ? unseen(issues, begun, found) : []);
  const others = [];
  const take = (numbers) => { for (const n of numbers) if (left.delete(n)) others.push(n); };
  const pulls = found?.url.replace(/\/issues\/\d+$/, "/pull/");
  const numbers = [...left];
  for (let i = 0; i < numbers.length; i += AT_ONCE) {
    const some = numbers.slice(i, i + AT_ONCE);
    const at = yield `query { ${some.map((n) => `n${n}: resource(url: ${JSON.stringify(pulls + n)}) { __typename }`).join(" ")} }`;
    take(some.filter((n) => at[`n${n}`]?.__typename === "PullRequest"));
  }
  for (let cursor; left.size; ) {
    const { repository: { discussions: { nodes, pageInfo } } } = yield `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
      discussions(first: ${AT_ONCE}, ${cursor ? `after: ${JSON.stringify(cursor)}, ` : ""}orderBy: {field: CREATED_AT, direction: DESC}) {
        nodes { number } pageInfo { hasNextPage endCursor } } } }`;
    take(nodes.map(({ number }) => number));
    if (!pageInfo.hasNextPage || !pageInfo.endCursor || pageInfo.endCursor === cursor || nodes.some(({ number }) => number < numbers[0])) break;
    cursor = pageInfo.endCursor;
  }
  return others;
};
// The issue of a creation without a reply, once `issues` are all of the repository and none is proven: `{ issue }`, or nothing
// where no run made it. `begun`: what the store has of that creation. `first`: the first text of each issue of `editedSince`
// by its address, "" for one that a run made under another marker. `others`: the numbers of what is no issue
// (`othersBefore`).
//
// Nobody knows the word before the issue is there, so the oldest issue created with it is the run's, whatever people made of
// its text since. A copy follows it, and can be all that is left once somebody deleted the issue. So GitHub has to show
// something at each number before it. An issue that only carries the marker can be a copy as well, or of a T3 whose store is
// lost. Then nobody may open another or touch that one before a person has looked, and `unsure` says so.
export const pendingIssue = (issues, mark, begun, first = new Map(), others = []) => {
  const ours = issues.filter(({ viewerDidAuthor }) => viewerDidAuthor);
  if (begun) {
    const { found, hidden } = begunAt(issues, begun, first);
    const forget = (issue) => `t3 workflow store delete '${beginningOf(issue.url, mark)}'`;
    if (hidden.length) return { unsure: `This T3 server cannot tell whether a run made ${addresses(hidden)} under the hidden line ${mark}, since GitHub no longer shows the first text. ` +
      `Nothing was opened or changed. If no run made it, or you delete it, let the run open an issue: ${forget(hidden[0])}` };
    const gone = found ? unseen(issues, begun, found).filter((n) => !others.includes(n)) : [];
    if (gone.length) return { unsure: `This T3 server cannot tell whether a run made ${found.url} under the hidden line ${mark} or somebody copied it, since GitHub shows nothing at the earlier ` +
      `${gone.length > FEW ? `numbers from ${gone[0]} to ${gone.at(-1)}` : `number ${gone.join(" and ")}`}, where the run's own can have been. Nothing was opened or changed. ` +
      `If the run made it, keep it: t3 workflow store set '${recordsKey(found.url)}' '${JSON.stringify({ mark })}'. ` +
      `If not, take that line and the one that starts with <!-- begun out of it, or delete it, and let the run open an issue: ${forget(found)}` };
    if (found) return { issue: found };
  }
  const claims = claiming(ours, mark);
  return claims.length ? { unsure: `This T3 server cannot prove which issue a run made under the hidden line ${mark}. It stands in ${addresses(claims)}. ` +
    "Nothing was opened or changed. Take that line, and one that starts with <!-- begun, out of each issue that no run made. If a run of another T3 server made one, name the SSH key that signed it as commands.identity in the settings" } : {};
};
const addresses = (issues) => issues.map(({ url }) => url).join(" and ");
// The signature in `body` that holds for `mark`, wherever it stands; undefined without one.
export const signatureOf = async (issue, body, mark, verify) => {
  for (const signature of proofsIn(body).slice(0, FEW)) if (await verify(issueClaim(issue, mark), signature)) return signature;
};
