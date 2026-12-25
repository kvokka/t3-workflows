// Comments on an issue: what trusted people wrote and no run has read, and what a run writes itself.
import { exec } from "../engine/exec.mjs";
import { inputFile } from "../engine/files.mjs";
import { gh, json, marked } from "./gh.mjs";
import { markerLine, unmarked } from "./markers.mjs";
import { trustedIn, wroteAlone } from "./trust.mjs";

const S = Schema;

// The comments on `issue` that our own login wrote, oldest first: anyone may write a marker.
const own = (cwd, issue) =>
  Effect.map(issueComments(cwd, issue, OWN), (r) => r.comments.nodes.filter((c) => c.viewerDidAuthor && !c.lastEditedAt));
export const ownComments = (cwd, issue) => Effect.map(own(cwd, issue), (comments) => comments.map((c) => c.body));
// What the workflows wrote on `issues`, as a file for a session of the run `runId`. The session gets this file because
// it must not read the issues: anyone can write there.
export const ownRecords = (cwd, issues, runId) =>
  Effect.gen(function* () {
    const parts = [];
    for (const issue of issues) {
      const bodies = (yield* ownComments(cwd, issue)).filter(markerLine);
      parts.push(`# ${issue}`, ...bodies.map(unmarked));
    }
    return yield* inputFile(runId, parts.join("\n\n") + "\n");
  });

// A comment that is for the workflows alone (github-comment.mjs): no agent is given it, known command or not.
export const isCommand = (body) => /^\s*\/t3(?=\s|$)/i.test(body);

// What trusted people wrote on `issue` and no run has read: a run's own comment carries a marker. A reaction acknowledges
// the original text, and a receipt identifies an edit. Commands and everyone else's comments are left out, and no agent
// learns of them.
const commentsOf = (fields, issue = "") =>
  `query($url: URI!, $cursor: String) { resource(url: $url) { ... on Issue { ${issue} comments(first: 100, after: $cursor) { nodes { ${fields} } pageInfo { hasNextPage endCursor } } } } }`;
const OWN = commentsOf("url body viewerDidAuthor lastEditedAt"); // what finding a run's own comment takes
const COMMENTS = commentsOf("id url body createdAt viewerDidAuthor lastEditedAt author { login } editor { login } reactionGroups { content viewerHasReacted }", "title body viewerDidAuthor");
// Read every page in chronological order, including markers older than the newest page.
export const issueComments = (cwd, issue, query = COMMENTS) =>
  Effect.gen(function* () {
    let cursor;
    let result;
    const nodes = [];
    do {
      const args = ["api", "graphql", "-f", `query=${query}`, "-f", `url=${issue}`];
      if (cursor) args.push("-f", `cursor=${cursor}`);
      result = (yield* json(cwd, ...args)).data.resource;
      nodes.push(...result.comments.nodes);
      const { hasNextPage, endCursor } = result.comments.pageInfo;
      if (hasNextPage && (!endCursor || endCursor === cursor))
        return yield* Effect.fail(new Error(`GitHub returned no next cursor for ${issue}`));
      cursor = hasNextPage ? endCursor : null;
    } while (cursor);
    return { ...result, comments: { nodes } };
  });
export const COMMENT_BATCH = 20;
export const Said = S.Struct({
  comments: S.Array(S.Struct({
    id: S.String, lastEditedAt: S.NullOr(S.String), url: S.String, by: S.String,
    at: S.String, body: S.String, whole: S.optional(S.String),
  })),
  remaining: S.Number,
});
export const revision = ({ id, lastEditedAt }) => lastEditedAt ? `${id}/${lastEditedAt}` : id;
const receipt = (id) => T3.store.entry(`comment-edits/${id}`, S.String);
const eyes = (c) => c.reactionGroups.some((g) => g.content === "EYES" && g.viewerHasReacted);
export const fresh = (comments, trusted, shown = new Set()) => {
  const next = comments.filter((c) =>
    !shown.has(revision(c)) && !(c.viewerDidAuthor && markerLine(c.body)) && !isCommand(c.body) &&
    wroteAlone(trusted, c) && (c.lastEditedAt || !eyes(c)));
  const batch = next.slice(0, COMMENT_BATCH);
  return {
    comments: batch.map((c) => ({
      id: c.id, lastEditedAt: c.lastEditedAt ?? null, url: c.url, by: c.author.login, at: c.createdAt, body: c.body.trim(),
    })),
    remaining: next.length - batch.length,
  };
};
// A reaction survives edits. A fresh T3 without the receipt safely re-reads an edited comment.
export const unread = (cwd, issue, runId, shown) =>
  Effect.gen(function* () {
    const trusted = yield* trustedIn(cwd);
    const { comments } = yield* issueComments(cwd, issue);
    const seen = new Set(shown);
    for (const c of comments.nodes)
      if (c.lastEditedAt && eyes(c) && Option.getOrNull(yield* receipt(c.id).get) === c.lastEditedAt)
        seen.add(revision(c));
    const batch = fresh(comments.nodes, trusted, seen);
    // Bound journal entries without asking the agent to fetch a potentially different revision.
    for (const message of batch.comments) {
      if (message.body.length <= 4000) continue;
      message.whole = yield* inputFile(runId, message.body);
      message.body = message.body.slice(0, 4000);
    }
    return batch;
  });

const EDITS = "query($ids: [ID!]!) { nodes(ids: $ids) { ... on IssueComment { id lastEditedAt } } }";
export const acknowledge = (cwd, messages) =>
  Effect.gen(function* () {
    const latest = [...new Map(messages.map(({ id, lastEditedAt }) => [id, { id, lastEditedAt }])).values()];
    let made = 0;
    for (let i = 0; i < latest.length; i += COMMENT_BATCH) {
      const batch = latest.slice(i, i + COMMENT_BATCH);
      const ids = batch.flatMap(({ id }) => ["-f", `ids[]=${id}`]);
      const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${EDITS}`, ...ids);
      const current = new Set(data.nodes.filter(Boolean).map(revision));
      made += yield* markRead(cwd, batch.filter((c) => current.has(revision(c))));
    }
    return made;
  });

// GraphQL can return successful reactions alongside errors, even when gh exits nonzero.
// Check each alias and the revision GitHub returned before recording its receipt.
export const markRead = (cwd, batch) =>
  Effect.gen(function* () {
    if (!batch.length) return 0;
    const variables = batch.map((_, i) => `$id${i}: ID!`).join(", ");
    const writes = batch.map((_, i) =>
      `r${i}: addReaction(input: {subjectId: $id${i}, content: EYES}) { reaction { content } subject { id ... on IssueComment { lastEditedAt } } }`).join(" ");
    const ids = batch.flatMap(({ id }, i) => ["-f", `id${i}=${id}`]);
    const result = yield* exec("gh", ["api", "graphql", "-f", `query=mutation(${variables}) { ${writes} }`, ...ids], cwd);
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
      if (errors.some((e) => e.path[0] === key) || row?.reaction?.content !== "EYES" ||
          !row.subject || revision(row.subject) !== revision(message)) continue;
      if (message.lastEditedAt) yield* receipt(message.id).set(message.lastEditedAt);
      made++;
    }
    return made;
  });

// A comment on an issue, one per marker; its address.
export const comment = (cwd, issue, mark, body) =>
  Effect.gen(function* () {
    const found = (yield* own(cwd, issue)).find((c) => markerLine(c.body) === mark);
    return found ? found.url : yield* gh(cwd, "issue", "comment", issue, "--body", marked(body, mark));
  });
