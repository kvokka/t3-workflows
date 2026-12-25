// Issues: found by their marker, made once, kept under their parent and shown at the state of their work. `run` is the id
// of the run that writes, whose key signs it.
import { identityOf } from "../settings/run.mjs";
import { comment, commented } from "./comments.mjs";
import { gh, ghResult, json, marked, originOf, ownUrl } from "./gh.mjs";
import { epicIssue, markerLines } from "./markers.mjs";
import { begunAmong, begunIssue, beginIssue, endBeginning, madeAmong, madeAs, madeUnder, noteIssue, signedIssue } from "./proof.mjs";
import { beginningLine, createdText, CREATION, digestOf, newestOf, withoutBeginning } from "./proven.mjs";
import { isDue, noteText, sending } from "./texts.mjs";
import { HISTORY, RENAMES, strangerIn, trustedIn } from "./trust.mjs";

const S = Schema;

// `mark`: the marker a run made it under, "" where none did.
export const Issue = S.Struct({ url: S.String, title: S.String, body: S.String, viewerDidAuthor: S.Boolean, mark: S.String });
const ISSUE = "query($url: URI!) { resource(url: $url) { ... on Issue { url title body viewerDidAuthor } } }";
const REQUEST = `query($url: URI!) { resource(url: $url) { ... on Issue { url title body ${HISTORY} ${RENAMES} } } }`;
const resource = (cwd, query, url) => Effect.gen(function* () {
  yield* ownUrl(cwd, url);
  const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${query}`, "-f", `url=${url}`);
  return data.resource?.url ? data.resource : yield* Effect.fail(new Error(`No issue at ${url}`));
});
export const readIssue = (cwd, url, identity) => Effect.flatMap(resource(cwd, ISSUE, url), (issue) =>
  Effect.map(madeAs(issue.url, issue, identity), (mark) => ({ ...issue, mark })));
// The request an issue makes, its title and body, when trusted people wrote all of both, by the list as it is now; else
// null, and whose text it holds.
export const Request = S.Struct({ url: S.String, text: S.NullOr(S.String), by: S.String });
export const readRequest = (cwd, url) =>
  Effect.gen(function* () {
    const trusted = yield* trustedIn(cwd);
    const issue = yield* resource(cwd, REQUEST, url);
    const stranger = strangerIn(trusted, issue);
    return stranger === null
      ? { url: issue.url, text: `${issue.title}\n\n${issue.body}`.trim(), by: issue.author.login }
      : { url: issue.url, text: null, by: stranger };
  });
// Why a run cannot take its task from an issue.
export const untrusted = ({ url, by }) =>
  `${url} holds text of ${by}, who is not on the list of trusted users. Give the run its task, or add them to engineering/trusted-users.toml on the default branch`;
// The issue of the repository of `cwd` that a run made under `mark`, by the rules of proven.mjs. T3's store knows its
// address, also when people changed the text. Otherwise its absence allows the caller to open one, so only the whole list
// may say so: a search lags behind, and the newest page can be full of others' issues.
// `{ issue }`, with `created` for one whose creation lost its reply, else `{ after }` or `{ unsure }` (`pendingIssue`).
const ISSUES = `query($owner: String!, $name: String!, $cursor: String) { repository(owner: $owner, name: $name) {
  issues(first: 100, after: $cursor, orderBy: {field: CREATED_AT, direction: DESC}) {
    nodes { url title body viewerDidAuthor lastEditedAt } pageInfo { hasNextPage endCursor } } } }`;
export const lookForIssue = (cwd, mark, identity) =>
  Effect.gen(function* () {
    const { target } = yield* originOf(cwd);
    const known = yield* madeUnder(target, mark);
    if (known) {
      const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${ISSUE}`, "-f", `url=${known}`);
      if (data.resource?.url) return { issue: data.resource };
    }
    const seen = new Set();
    const issues = [];
    let after = 0;
    for (let cursor; ;) {
      const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${ISSUES}`, "-F", "owner={owner}", "-F", "name={repo}",
        ...(cursor ? ["-f", `cursor=${cursor}`] : []));
      const { nodes, pageInfo } = data.repository.issues;
      const issue = yield* madeAmong(nodes, mark, identity);
      if (issue) return { issue };
      after = Math.max(after, newestOf(nodes));
      // Of an issue by somebody else its number alone counts.
      issues.push(...nodes.map((node) => node.viewerDidAuthor ? node : { url: node.url, viewerDidAuthor: false }));
      if (!pageInfo.hasNextPage) break;
      cursor = pageInfo.endCursor;
      if (!cursor || seen.has(cursor)) return yield* Effect.fail(new Error(`GitHub returned no next page of the issues for ${cwd}`));
      seen.add(cursor);
    }
    return { after, ...(yield* begunAmong(issues, target, mark, identity, {
      read: (url) => firstText(cwd, url),
      ask: (query) => Effect.map(json(cwd, "api", "graphql", "-f", `query=${query}`, "-F", "owner={owner}", "-F", "name={repo}"), ({ data }) => data),
    })) };
  });
const firstText = (cwd, url) => Effect.map(resource(cwd, CREATION, url), createdText);
const surely = (...args) => Effect.flatMap(lookForIssue(...args), (found) => found.unsure ? Effect.fail(new Error(found.unsure)) : Effect.succeed(found));
export const foundIssue = (...args) => Effect.map(surely(...args), ({ issue }) => issue);
// The issue a run made under `mark`, or a new one. `fresh`: it was created with this very text, by this call or by an earlier
// one whose first edit is still due, so what else it says by now comes from people.
const issueUnder = (run, cwd, mark, title, body) =>
  Effect.gen(function* () {
    const { target } = yield* originOf(cwd);
    const { issue, created, after } = yield* surely(cwd, mark, yield* identityOf(run));
    if (issue && !(yield* begunIssue(target, mark))) return issue;
    const { word } = yield* beginIssue(target, mark, after);
    const text = marked(body, `${beginningLine(word)}\n${mark}`);
    if (issue) {
      const first = created ?? (yield* firstText(cwd, issue.url));
      return { ...issue, fresh: first === null || digestOf(first.trimEnd()) === digestOf(text.trimEnd()) };
    }
    return { url: yield* gh(cwd, "issue", "create", "--title", title, "--body", text), fresh: true };
  });
// The issue `held` with this title and text, known to T3's store from here on. A signature needs the address, so a new
// issue gets it with an edit, which also takes out the word it was created with. `before(body)` comes before the edit.
const written = (run, cwd, held, mark, { title, body: text }, before = () => Effect.void) =>
  Effect.gen(function* () {
    yield* noteIssue(held.url, mark);
    const body = yield* signedIssue(run, held.url, held.body, text, mark);
    if (held.title !== title || held.body.trim() !== body.trim()) {
      yield* before(body);
      yield* gh(cwd, "issue", "edit", held.url, "--title", title, "--body", body);
    }
    yield* endBeginning(held.url, mark);
    return { ...held, title, body, mark };
  });
// The same with the title and the text that the issue at `url` has now, and with its marker again where people took it out.
const kept = (run, cwd, url, mark) =>
  Effect.gen(function* () {
    const begun = yield* begunIssue((yield* originOf(cwd)).target, mark);
    const now = yield* resource(cwd, ISSUE, url);
    const text = begun ? withoutBeginning(now.body, begun.word) : now.body;
    return yield* written(run, cwd, now, mark, { title: now.title, body: markerLines(text).includes(mark) ? text : marked(text.trimEnd(), mark) });
  });
// An issue of the repository of `cwd` that a run opens for itself, found again by its marker. What people made of its title
// and text stays.
export const ownIssue = (run, cwd, mark, title, body) =>
  Effect.flatMap(issueUnder(run, cwd, mark, title, body), ({ url }) => kept(run, cwd, url, mark));
// The address of an issue and of those above it: the milestone and the program of a member's issue, at most.
const ABOVE = "query($url: URI!) { resource(url: $url) { ... on Issue { url parent { url parent { url } } } } }";
export const upFrom = (cwd, url) => Effect.map(resource(cwd, ABOVE, url), (issue) =>
  [issue.url, issue.parent?.url, issue.parent?.parent?.url].filter(Boolean));
// The addresses of the sub-issues of `issue`, oldest first.
export const subIssues = (cwd, issue) => Effect.map(json(cwd, "issue", "view", issue, "--json", "subIssues"), (r) => r.subIssues.nodes.map((n) => n.url));
// `comments`: with the first page of the comments of each, which holds the records of a milestone. `links`: with the
// issues each build made, which only publication needs.
const COMMENTS = "comments(first: 100) { nodes { url body viewerDidAuthor lastEditedAt } pageInfo { hasNextPage } }";
const LINKS = "subIssues(first: 100) { nodes { url body viewerDidAuthor state stateReason } }";
export const partsOf = (cwd, issue, { comments, links } = {}) => {
  const query = `query($url: URI!) { resource(url: $url) { ... on Issue { subIssues(first: 100) {
    nodes { url title body viewerDidAuthor state stateReason ${comments ? COMMENTS : ""} ${links ? LINKS : ""} }
  } } } }`;
  return Effect.map(json(cwd, "api", "graphql", "-f", `query=${query}`, "-f", `url=${issue}`), (r) => r.data.resource.subIssues.nodes);
};
// What an issue shows of where its work stands: its type and its status, each by the name GitHub has for it ("Task",
// "In progress"). Closing an issue sets its last status itself. An organization offers both and a user's repository
// neither, so the step of a caller may fail there: it holds nothing back. One read tells what the issue has, and only
// what differs is written.
const SIGNS = "query($url: URI!) { resource(url: $url) { ... on Issue { id issueType { name } status { id } repository { planningStatuses(first: 30) { nodes { id name } } } } } }";
const SET_STATUS = "mutation($issue: ID!, $status: ID!) { setIssueStatus(input: {issueId: $issue, statusId: $status}) { clientMutationId } }";
export const sign = (cwd, issue, { type, status }) =>
  Effect.gen(function* () {
    const failed = [];
    const read = yield* ghResult(cwd, ["api", "graphql", "-f", `query=${SIGNS}`, "-f", `url=${issue}`]);
    const found = read.code === 0 ? JSON.parse(read.stdout).data?.resource : null;
    if (type && found?.issueType?.name !== type) {
      const typed = yield* ghResult(cwd, ["issue", "edit", issue, "--type", type]);
      if (typed.code !== 0) failed.push(`the type ${type}: ${typed.out.trim()}`);
    }
    if (status) {
      const to = found?.repository.planningStatuses.nodes.find((s) => s.name === status);
      const set = !to ? { code: 1, out: read.code === 0 ? "the repository has no such status" : read.out }
        : found.status?.id === to.id ? { code: 0 }
        : yield* ghResult(cwd, ["api", "graphql", "-f", `query=${SET_STATUS}`, "-f", `issue=${found.id}`, "-f", `status=${to.id}`]);
      if (set.code !== 0) failed.push(`the status ${status}: ${set.out.trim()}`);
    }
    return failed.length > 0 ? yield* Effect.fail(new Error(failed.join("; "))) : issue;
  });

// gh issue edit --parent replaces a parent acquired between the read and the mutation.
const ATTACH = `mutation($parent: ID!, $child: ID!) {
  addSubIssue(input: {issueId: $parent, subIssueId: $child, replaceParent: false}) { issue { id } }
}`;
// An issue of the repository of `cwd` under `parent`, an issue of any repository of the organization. There is one per
// marker, which gets the title and body once (a milestone planned again keeps its issue and gets new ones). What people
// made of them since stays, also when the step runs again. Gives its address.
export const subIssue = (run, cwd, parent, mark, title, body) =>
  Effect.gen(function* () {
    const words = { title: title.slice(0, 200).trim(), body: marked(body, mark) };
    const held = yield* issueUnder(run, cwd, mark, words.title, body);
    const { url } = held;
    // Creation can lose its reply before the parent is set.
    const { id, parent: over } = yield* json(cwd, "issue", "view", url, "--json", "parent,id");
    if (over !== null && over?.url !== parent)
      return yield* Effect.fail(new Error(`Cannot verify ${url} as a sub-issue of ${parent}. Check its parent before retrying.`));
    // The program reads its sub-issues by proof. One whose attachment loses its reply has to have it already.
    yield* noteIssue(url, mark);
    if (over === null) {
      const target = yield* json(cwd, "issue", "view", parent, "--json", "id");
      const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${ATTACH}`, "-f", `parent=${target.id}`, "-f", `child=${id}`);
      if (!target.id || data?.addSubIssue?.issue?.id !== target.id)
        return yield* Effect.fail(new Error(`GitHub did not confirm attaching ${url} to ${parent}`));
    }
    if (!held.fresh && (yield* isDue(cwd, url, url, words))) yield* written(run, cwd, held, mark, words, (text) => sending(cwd, url, url, words, text));
    else yield* kept(run, cwd, url, mark);
    yield* noteText(url, words);
    return url;
  });

// `issue` is blocked by `blockers`; GitHub refuses one it holds already. How many were added.
export const blockedBy = (cwd, issue, blockers) =>
  Effect.gen(function* () {
    const held = (yield* json(cwd, "issue", "view", issue, "--json", "blockedBy")).blockedBy.nodes.map((n) => n.url);
    const missing = blockers.filter((url) => !held.includes(url));
    if (missing.length > 0) yield* gh(cwd, "issue", "edit", issue, "--add-blocked-by", missing.join(","));
    return missing.length;
  });

// An issue closed, with a comment (one per marker) that says why; `reason` is GitHub's: "completed" or "not planned". A
// repeated step closes no issue that a person opened again since the comment. An epic closes issues of other repositories.
const STATE = `query($url: URI!, $cursor: String) { resource(url: $url) { ... on Issue { state timelineItems(last: 100, before: $cursor, itemTypes: [ISSUE_COMMENT, REOPENED_EVENT]) {
  nodes { __typename ... on IssueComment { url } } pageInfo { hasPreviousPage startCursor } } } } }`;
// Whether the close after the comment `said` is still due. The events are read back from the newest one to that comment,
// however many came since.
const dueSince = (cwd, issue, said) =>
  Effect.gen(function* () {
    for (let cursor; ;) {
      const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${STATE}`, "-f", `url=${issue}`, ...(cursor ? ["-f", `cursor=${cursor}`] : []));
      const { state, timelineItems: { nodes, pageInfo } } = data.resource;
      if (state === "CLOSED") return false;
      const event = nodes.findLast((node) => node?.__typename === "ReopenedEvent" || node?.url === said);
      if (event) return event.url === said;
      if (!pageInfo.hasPreviousPage || !pageInfo.startCursor || pageInfo.startCursor === cursor)
        return yield* Effect.fail(new Error(`GitHub does not show ${said} in the history of ${issue}, so nobody can tell whether a person opened the issue again. It stays open. Close it if its work is done, then resume the run`));
      cursor = pageInfo.startCursor;
    }
  });
// The comment is known before the close is sent, and for good. People can edit or delete it, and then it no longer counts as
// a run's. The step that closes can run again at any time, also in a run that goes on for this one.
const closing = (issue, mark) => T3.store.entry(`issue-closes/${digestOf(`${issue}\n${mark}`)}`, S.String);
// For a person who was asked to open the issue again, so that a run can close it with a new comment.
export const forgetClose = (issue, mark) => closing(issue, mark).delete;
const closeOnce = (run, cwd, issue, mark, body, reason) =>
  Effect.gen(function* () {
    const known = closing(issue, mark);
    let said = Option.getOrNull(yield* known.get) ?? (yield* commented(run, cwd, issue, mark));
    const due = !said || (yield* dueSince(cwd, issue, said));
    if (due) {
      said ??= yield* comment(run, cwd, issue, mark, body);
      yield* known.set(said);
      yield* gh(cwd, "issue", "close", issue, "--reason", reason);
    }
    return { said, due };
  });
export const close = (...args) => Effect.map(closeOnce(...args), ({ said }) => said);

// Report the end of a run and close only the open tasks that its epic made.
export const abandon = (run, cwd, issue, mark, epic, text) =>
  Effect.andThen(comment(run, cwd, issue, mark, text), closeTasks(run, cwd, issue, mark, epic, text));
export const closeTasks = (run, cwd, issue, mark, epic, text) =>
  Effect.gen(function* () {
    const identity = yield* identityOf(run);
    const closed = [];
    for (const part of yield* partsOf(cwd, issue)) {
      if (part.state !== "OPEN" || !epic || epicIssue(yield* madeAs(part.url, part, identity))?.id !== epic) continue;
      if ((yield* closeOnce(run, cwd, part.url, mark, text, "not planned")).due) closed.push(part.url);
    }
    return closed;
  });
