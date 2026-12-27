// Comments on an issue: what trusted people wrote and no run has read, and what a run writes itself.
import { lookingAgain, patiently } from "../engine/network.mjs";
import { inputFile } from "../engine/scratch.mjs";
import { identityOf } from "../settings/run.mjs";
import { gh, ghResult, json, marked, ownUrl, signedIn } from "./gh.mjs";
import { markerLine, unmarked } from "./markers.mjs";
import { accountIn, answered, proven, vouchedFor } from "./proof.mjs";
import { digestOf } from "./proven.mjs";
import { COMMENT, newestIn } from "./said.mjs";
import { HISTORY, strangerIn, trustedIn } from "./trust.mjs";

const S = Schema;

// The comments on `issue` that a run wrote, in the order they were sent. `identity`: the key of the settings, null for none.
const own = (cwd, issue, identity) => Effect.flatMap(issueComments(cwd, issue, OWN), (r) => proven(issue, r.comments.nodes, identity));
// `known`: the first page of the comments, where the caller has it already.
export const ownComments = (cwd, issue, identity, known) => Effect.map(
  known && !known.pageInfo.hasNextPage ? proven(issue, known.nodes, identity) : own(cwd, issue, identity), (comments) => comments.map((c) => c.body));
// Those, and what else the workflows' account says on `issue` (`accountWith` in said.mjs).
export const accountComments = (cwd, issue, identity) => Effect.flatMap(issueComments(cwd, issue, OWN), (r) => accountIn(issue, r.comments.nodes, identity));
// What the workflows wrote on `issues`, as a file for a session of the run `runId`. The session gets this file because
// it must not read the issues: anyone can write there.
export const ownRecords = (cwd, issues, runId, identity) =>
  Effect.gen(function* () {
    const parts = [];
    for (const issue of issues) {
      const bodies = (yield* ownComments(cwd, issue, identity)).filter(markerLine);
      parts.push(`# ${issue}`, ...bodies.map(unmarked));
    }
    return yield* inputFile(runId, parts.join("\n\n") + "\n");
  });

// A comment that is for the workflows alone (github-comment.mjs): no agent is given it, known command or not.
export const isCommand = (body) => /^\s*\/t3(?=\s|$)/i.test(body);

// What trusted people wrote on `issue` and no run has read: a run's own comment carries a marker. Commands and everyone
// else's comments are left out, and no agent learns of them.
const commentsOf = (fields, issue = "") =>
  `query($url: URI!, $cursor: String) { viewer { id } resource(url: $url) { ... on Issue { ${issue} comments(first: 100, after: $cursor) { nodes { ${fields} } pageInfo { hasNextPage endCursor } } } } }`;
const OWN = commentsOf(COMMENT); // what finding a run's own comment takes
const COMMENTS = commentsOf(`id createdAt ${COMMENT} ${HISTORY} reactionGroups { content viewerHasReacted }`, "title body viewerDidAuthor");
// Read every page in chronological order, including markers older than the newest page. `account`: the one that reads them.
export const issueComments = (at, issue, query = COMMENTS) =>
  Effect.gen(function* () {
    let cursor;
    let result, account;
    const nodes = [];
    do {
      const args = ["api", "graphql", "-f", `query=${query}`, "-f", `url=${issue}`];
      if (cursor) args.push("-f", `cursor=${cursor}`);
      const { data } = yield* json(at, ...args);
      [result, account] = [data.resource, data.viewer?.id];
      if (!result?.comments) return yield* Effect.fail(new Error(`GitHub shows no issue at ${issue}`));
      nodes.push(...result.comments.nodes.filter(Boolean));
      const { hasNextPage, endCursor } = result.comments.pageInfo;
      if (hasNextPage && (!endCursor || endCursor === cursor))
        return yield* Effect.fail(new Error(`GitHub returned no next cursor for ${issue}`));
      cursor = hasNextPage ? endCursor : null;
    } while (cursor);
    return { ...result, account, comments: { nodes } };
  });
export const COMMENT_BATCH = 20;
export const Said = S.Struct({
  comments: S.Array(S.Struct({
    id: S.String, digest: S.String, lastEditedAt: S.NullOr(S.String), url: S.String, by: S.String,
    at: S.String, body: S.String, whole: S.optional(S.String),
  })),
  remaining: S.Number,
});
// The exact text of a comment that was read. GitHub gives the time of an edit in seconds, and two edits can share one.
export const revision = ({ id, digest }) => `${id}/${digest}`;
const receipt = (id) => T3.store.entry(`comment-reads/${id}`, S.String);
const eyes = (c) => c.reactionGroups.some((g) => g.content === "EYES" && g.viewerHasReacted);
// `read`: by the id of a comment, the digest a run has acknowledged. `shown`: the same for the text that this run gave out last, which counts before
// that. A person can come back to an earlier text. `own`:
// the ids of those that runs are known to have written. After a change of account, no other sign tells them from a person's.
export const fresh = (comments, trusted, read = new Map(), shown = new Map(), own = new Set()) => {
  const next = comments.map((c) => ({ ...c, digest: digestOf(c.body) })).filter((c) =>
    (shown.get(c.id) ?? read.get(c.id)) !== c.digest && !own.has(c.id) && !(c.viewerDidAuthor && markerLine(c.body)) && !isCommand(c.body) &&
    strangerIn(trusted, c) === null &&
    // A T3 without the receipt takes the reaction for it. That survives an edit, so an edited comment is read again.
    (read.has(c.id) || shown.has(c.id) || c.lastEditedAt || !eyes(c)));
  const batch = next.slice(0, COMMENT_BATCH);
  return {
    comments: batch.map((c) => ({
      id: c.id, digest: c.digest, lastEditedAt: c.lastEditedAt ?? null, url: c.url, by: c.author.login, at: c.createdAt, body: c.body.trim(),
    })),
    remaining: next.length - batch.length,
  };
};
export const unread = (cwd, issue, runId, shown) =>
  Effect.gen(function* () {
    yield* ownUrl(cwd, issue);
    const trusted = yield* trustedIn(cwd);
    const { comments } = yield* issueComments(cwd, issue);
    const read = new Map();
    for (const { id } of comments.nodes) {
      const digest = Option.getOrNull(yield* receipt(id).get);
      if (digest) read.set(id, digest);
    }
    const own = new Set((yield* proven(issue, comments.nodes, yield* identityOf(runId), { each: true })).map(({ id }) => id));
    const batch = fresh(comments.nodes, trusted, read, shown, own);
    // The text given out now replaces the one read before. Whoever comes back to that one means it anew.
    for (const { id } of batch.comments) if (read.has(id)) yield* receipt(id).delete;
    // Bound journal entries without asking the agent to fetch a potentially different revision.
    for (const message of batch.comments) {
      if (message.body.length <= 4000) continue;
      message.whole = yield* inputFile(runId, message.body);
      message.body = message.body.slice(0, 4000);
    }
    return batch;
  });
// Those of these comments that a session may not get any more: somebody who wrote one has left the list since, or it is gone. A run can wait for hours
// or days after it has read them.
export const withdrawnFrom = (cwd, issue, messages) => Effect.gen(function* () {
  yield* ownUrl(cwd, issue);
  const trusted = yield* trustedIn(cwd);
  const { comments } = yield* issueComments(cwd, issue);
  const now = new Map(comments.nodes.map((c) => [c.id, c]));
  return messages.filter(({ id }) => !now.has(id) || strangerIn(trusted, now.get(id)) !== null).map(revision);
});

const BODIES = "query($ids: [ID!]!) { nodes(ids: $ids) { ... on IssueComment { id body } } }";
const same = (node, { id, digest }) => node?.id === id && typeof node.body === "string" && digestOf(node.body) === digest;
export const acknowledge = (cwd, messages) =>
  Effect.gen(function* () {
    const latest = [...new Map(messages.map(({ id, digest }) => [id, { id, digest }])).values()];
    let made = 0;
    for (let i = 0; i < latest.length; i += COMMENT_BATCH) {
      const batch = latest.slice(i, i + COMMENT_BATCH);
      const ids = batch.flatMap(({ id }) => ["-f", `ids[]=${id}`]);
      const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${BODIES}`, ...ids);
      made += yield* markRead(cwd, batch.filter((c) => data.nodes.some((node) => same(node, c))));
    }
    return made;
  });

// GraphQL can return successful reactions alongside errors, even when gh exits nonzero.
// Check each alias and the text GitHub returned before recording its receipt.
export const markRead = (cwd, batch) =>
  Effect.gen(function* () {
    if (!batch.length) return 0;
    const variables = batch.map((_, i) => `$id${i}: ID!`).join(", ");
    const writes = batch.map((_, i) =>
      `r${i}: addReaction(input: {subjectId: $id${i}, content: EYES}) { reaction { content } subject { id ... on IssueComment { body } } }`).join(" ");
    const ids = batch.flatMap(({ id }, i) => ["-f", `id${i}=${id}`]);
    // GitHub keeps one such reaction of an account, so it can go out again.
    const result = yield* patiently(ghResult(cwd, ["api", "graphql", "-f", `query=mutation(${variables}) { ${writes} }`, ...ids]));
    let response;
    try {
      response = JSON.parse(result.stdout);
    } catch (error) {
      if (result.code) return 0; // A transport failure left no receipts to check.
      throw error;
    }
    const { data, errors = [] } = response;
    if (!data || (result.code && !errors.length) || errors.some((e) => !e.path?.length)) return 0;
    let made = 0;
    for (const [i, message] of batch.entries()) {
      const key = `r${i}`;
      const row = data[key];
      if (errors.some((e) => e.path[0] === key) || row?.reaction?.content !== "EYES" || !same(row.subject, message)) continue;
      if (!isCommand(row.subject.body)) yield* receipt(message.id).set(message.digest);
      made++;
    }
    return made;
  });

// What a run finds on an issue before it comments there: the address of the comment under this marker, undefined without
// one. Also its own account (`by`) and the number of the newest comment (`after`).
const saidOn = (run, at, issue, mark) => Effect.gen(function* () {
  const { comments: { nodes }, account } = yield* issueComments(at, issue, OWN);
  const said = (yield* proven(issue, nodes, yield* identityOf(run))).find((c) => markerLine(c.body) === mark);
  return { url: said?.url, by: account, after: newestIn(nodes) };
});
export const commented = (...args) => Effect.map(saidOn(...args), ({ url }) => url);
// A comment of the run `run` on an issue, one per marker; its address. `before`: what has to hold right before it goes out, also for the second time.
export const comment = (run, cwd, issue, mark, body, before = Effect.void) => lookingAgain(Effect.gen(function* () {
    const at = yield* signedIn(cwd);
    const { url, ...sent } = yield* saidOn(run, at, issue, mark);
    if (url) return url;
    yield* before;
    const text = yield* vouchedFor(run, issue, mark, marked(body, mark), sent);
    const made = yield* gh(at, "issue", "comment", issue, "--body", text);
    yield* answered(issue, text, made);
    return made;
  }));
