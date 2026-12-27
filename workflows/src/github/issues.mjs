// Issues: found by their marker, made once, kept under their parent and shown at the state of their work. `run` is the id
// of the run that writes, whose key signs it.
import { lookingAgain } from "../engine/network.mjs";
import { hasClosed, wanted, watch } from "../engine/executions.mjs";
import { forPerson, READ_RETRY, step } from "../engine/step.mjs";
import { identityOf } from "../settings/run.mjs";
import { comment, commented } from "./comments.mjs";
import { gh, ghResult, json, marked, originOf, ownUrl } from "./gh.mjs";
import { epicIssue, markerLines } from "./markers.mjs";
import { begunAmong, begunIssue, beginIssue, begunIssues, endBeginning, issueSignature, looseIssues, madeAmong, madeAs, madeUnder, noteIssue, withSignature } from "./proof.mjs";
import { beginningLine, createdText, CREATION, digestOf, newestOf, numbersOf, withoutBeginning } from "./proven.mjs";
import { COMMENT } from "./said.mjs";
import { amend, noteFirst, noteText, sending, textAt } from "./texts.mjs";
import { HISTORY, RENAMES, strangerIn, trustedIn, writersOf } from "./trust.mjs";

const S = Schema;

// `mark`: the marker a run made it under, "" where none did.
export const Issue = S.Struct({ url: S.String, title: S.String, body: S.String, viewerDidAuthor: S.Boolean, mark: S.String });
const ISSUE = "query($url: URI!) { resource(url: $url) { ... on Issue { url title body viewerDidAuthor } } }";
const REQUEST = `query($url: URI!) { resource(url: $url) { ... on Issue { url title body ${HISTORY} ${RENAMES} } } }`;
// `query` about the issue at `url`, of any repository.
const anywhere = (cwd, query, url) => Effect.flatMap(json(cwd, "api", "graphql", "-f", `query=${query}`, "-f", `url=${url}`), ({ data }) =>
  data.resource?.url ? Effect.succeed(data.resource) : Effect.fail(new Error(`No issue at ${url}`)));
// The same for one of the repository of `cwd` alone.
const resource = (cwd, query, url) => Effect.gen(function* () {
  const origin = yield* ownUrl(cwd.cwd ?? cwd, url, cwd.origin);
  const issue = yield* anywhere(cwd, query, url);
  // By the address of an issue, GitHub also gives a pull request.
  yield* ownUrl(cwd.cwd ?? cwd, issue.url, origin);
  return issue;
});
// Whether somebody has closed `issue`, which ends the work on it. Null for one that somebody deleted or moved to another repository.
const STATE_OF = "query($url: URI!) { resource(url: $url) { ... on Issue { url state } } }";
export const closedNow = (cwd, issue) => Effect.map(json(cwd, "api", "graphql", "-f", `query=${STATE_OF}`, "-f", `url=${issue}`), ({ data }) =>
  data.resource?.state ? data.resource.state === "CLOSED" : null);
// The same for the issue that the run `id` watches, as the step `name`. While GitHub can't say, the run waits.
export const isClosed = (name, id) => step(name, { returns: S.Boolean, retry: READ_RETRY }, hasClosed(id));
// The run looks at `issue` from here on, before whatever it begins, also in a step that had to wait for a person (`wanted`).
export const watchIssue = (id, cwd, issue) => watch(id, issue, Effect.mapError(closedNow(cwd, issue), (cause) => Object.assign(forPerson(new Error(
  `GitHub does not say whether somebody closed ${issue}: ${cause.message}. Once it answers, run t3 workflow resume ${id}`, { cause })), { closed: null })), () => Object.assign(forPerson(new Error(
  `Somebody closed ${issue}, which ends the work on it. Open it again, then run t3 workflow resume ${id}. To give the run up, run t3 workflow cancel ${id}`)), { closed: true }));
// For a `step.try` whose write waits for such a person or that answer, while the run goes on after any other failure (`asks`).
export const endsWork = (cause) => cause?.closed !== undefined;
export const readIssue = (cwd, url, identity) => Effect.flatMap(resource(cwd, ISSUE, url), (issue) =>
  Effect.map(madeAs(issue.url, issue, identity), (mark) => ({ ...issue, mark })));
// The request an issue makes, its title and body, when trusted people wrote all of both, by the list as it is now; else
// null, and whose text it holds. `people`: all who wrote the text.
export const Request = S.Struct({ url: S.String, text: S.NullOr(S.String), by: S.String, people: S.optional(S.Array(S.String)) });
export const readRequest = (cwd, url) =>
  Effect.gen(function* () {
    const trusted = yield* trustedIn(cwd);
    const issue = yield* resource(cwd, REQUEST, url);
    const stranger = strangerIn(trusted, issue);
    return stranger === null
      ? { url: issue.url, text: `${issue.title}\n\n${issue.body}`.trim(), by: issue.author.login, people: writersOf(issue) }
      : { url: issue.url, text: null, by: stranger };
  });
// Why a run cannot take its task from an issue.
export const untrusted = ({ url, by }) =>
  `${url} holds text of ${by}, who is not on the list of trusted users. Give the run its task, or add them to engineering/trusted-users.toml on the default branch`;
// A part of a brief (`attempt` in sessions/brief.mjs): the `text` that the run `id` got from `issue` or from a command there. It can wait for days after
// that, and one of these `people`, who wrote it, can have left the list. Then no session gets the text any more.
export const requested = (cwd, id, { issue, people, text }) => people?.length ? {
  what: "writers", text,
  stands: Effect.flatMap(Effect.andThen(ownUrl(cwd, issue), trustedIn(cwd)), (trusted) => {
    const gone = people.find((who) => !trusted(who));
    return gone === undefined ? Effect.void : Effect.fail(forPerson(new Error(`The next session would get the request of ${issue}, and ${gone}, who wrote in it, has left the list of trusted users since. ` +
      `Add them again, then run t3 workflow resume ${id}. Otherwise cancel this run with t3 workflow cancel ${id}, and start another one with a task of your own`)));
  }),
} : undefined;
// The issue of the repository of `cwd` that a run made under `mark`, by the rules of proven.mjs. T3's store knows its
// address, also when people changed the text. It has those of the issues before it too, once somebody deleted one. Without
// an answer the caller opens another issue, so only the whole list may say that there is none: a search lags behind, and the
// newest page can be full of others' issues.
// `{ issue }`, else `{ after }` or `{ unsure }` (`pendingIssue`).
const ISSUES = `query($owner: String!, $name: String!, $cursor: String) { repository(owner: $owner, name: $name) {
  issues(first: 100, after: $cursor, orderBy: {field: CREATED_AT, direction: DESC}) {
    nodes { url title body viewerDidAuthor lastEditedAt } pageInfo { hasNextPage endCursor } } } }`;
// `cwd` can also be `{ cwd, origin }`, for the repository of another checkout.
export const lookForIssue = (cwd, mark, identity) =>
  Effect.gen(function* () {
    const { target } = cwd.origin ?? (yield* originOf(cwd));
    for (const known of yield* madeUnder(target, mark)) {
      const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${ISSUE}`, "-f", `url=${known}`);
      // GitHub has nothing at the address of an issue that somebody deleted or moved to another repository.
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
      issues.push(...nodes);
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
// The issue a run made under `mark`, or a new one. `fresh`: it was created with these very words, by this call or by an earlier
// one whose first edit is still due, so what else it says by now comes from people.
const issueUnder = (run, cwd, mark, title, body) =>
  Effect.gen(function* () {
    const { target } = yield* originOf(cwd);
    const { issue, after } = yield* surely(cwd, mark, yield* identityOf(run));
    const words = digestOf(`${title}\n${body}`);
    if (issue) return { ...issue, fresh: (yield* begunIssue(target, mark))?.words === words };
    // Nobody misses the number of an issue that this one replaces.
    const { word } = yield* beginIssue(target, mark, Math.max(after, ...numbersOf(yield* madeUnder(target, mark))), words);
    return { url: yield* gh(cwd, "issue", "create", "--title", title, "--body", marked(body, `${beginningLine(word)}\n${mark}`)), fresh: true };
  });
// The issue `held` gets the title and the text of `words`. The store has them before the edit is over, since nothing else
// tells a repeated step of them.
const written = (run, cwd, { url, title, body: held }, mark, words) =>
  Effect.gen(function* () {
    const body = withSignature(words.body, yield* issueSignature(run, url, held, mark));
    if (title !== words.title || held.trim() !== body.trim()) {
      yield* sending(cwd, url, url, words, body);
      yield* gh(cwd, "issue", "edit", url, "--title", words.title, "--body", body);
    }
    yield* noteText(url, url, words);
    yield* endBeginning(url, mark);
  });
// Ends the creation of the issue at `url`. A signature needs the address, so the text gets it with an edit. That also takes
// out the word it was created with and restores the marker, and leaves what people made of the rest. From then on the store
// knows the issue, so the run needs no line in the text and leaves it to people.
const settled = (run, cwd, url, mark) =>
  Effect.gen(function* () {
    const begun = yield* begunIssue((yield* originOf(cwd)).target, mark);
    if (!begun) return;
    const signature = yield* issueSignature(run, url, (yield* resource(cwd, ISSUE, url)).body, mark);
    yield* amend(cwd, "issue", url, (body) => {
      const text = withoutBeginning(body, begun.word);
      return withSignature(markerLines(text).includes(mark) ? text : `${text.trimEnd()}\n\n${mark}`, signature);
    });
    yield* endBeginning(url, mark);
  });
// An issue of the repository of `cwd` that a run opens for itself, found again by its marker. What people made of its title
// and text stays.
export const ownIssue = (run, cwd, mark, title, body) =>
  lookingAgain(Effect.gen(function* () {
    const { url } = yield* issueUnder(run, cwd, mark, title, body);
    yield* noteIssue(url, mark);
    yield* settled(run, cwd, url, mark);
    return { ...(yield* resource(cwd, ISSUE, url)), mark };
  }));
// The address of an issue and of those above it: the milestone and the program of a member's issue, at most.
const ABOVE = "query($url: URI!) { resource(url: $url) { ... on Issue { url parent { url parent { url } } } } }";
export const upFrom = (cwd, url) => Effect.map(resource(cwd, ABOVE, url), (issue) =>
  [issue.url, issue.parent?.url, issue.parent?.parent?.url].filter(Boolean));
// The addresses of the sub-issues of `issue`, oldest first.
export const subIssues = (cwd, issue) => Effect.map(json(cwd, "issue", "view", issue, "--json", "subIssues"), (r) => r.subIssues.nodes.map((n) => n.url));
// `comments`: with the first page of the comments of each, which holds the records of a milestone. `links`: with the
// issues each build made, which only publication needs.
const COMMENTS = `comments(first: 100) { nodes { ${COMMENT} } pageInfo { hasNextPage } }`;
const LINKS = "subIssues(first: 100) { nodes { url body viewerDidAuthor state stateReason } }";
export const partsOf = (cwd, issue, { comments, links } = {}) => {
  const query = `query($url: URI!) { resource(url: $url) { ... on Issue { subIssues(first: 100) {
    nodes { url title body viewerDidAuthor state stateReason ${comments ? COMMENTS : ""} ${links ? LINKS : ""} }
  } } } }`;
  return Effect.flatMap(json(cwd, "api", "graphql", "-f", `query=${query}`, "-f", `url=${issue}`), (r) => {
    const parts = r.data?.resource?.subIssues;
    return parts ? Effect.succeed(parts.nodes.filter(Boolean)) : Effect.fail(new Error(`GitHub shows no issue at ${issue}`));
  });
};
// What an issue shows of where its work stands: its type and its status, each by the name GitHub has for it ("Task",
// "In progress"). Closing an issue sets its last status itself. An organization offers both and a user's repository
// neither, so the step of a caller may fail there: it holds nothing back. One read tells what the issue has, and only
// what differs is written.
const SIGNS = "query($url: URI!) { resource(url: $url) { ... on Issue { id issueType { name } status { id } repository { planningStatuses(first: 30) { nodes { id name } } } } } }";
const SET_STATUS = "mutation($issue: ID!, $status: ID!) { setIssueStatus(input: {issueId: $issue, statusId: $status}) { clientMutationId } }";
export const sign = (cwd, issue, { type, status }) =>
  lookingAgain(Effect.gen(function* () {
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
  }));

// gh issue edit --parent replaces a parent acquired between the read and the mutation.
const ATTACH = `mutation($parent: ID!, $child: ID!) {
  addSubIssue(input: {issueId: $parent, subIssueId: $child, replaceParent: false}) { issue { id } }
}`;
// How often the issue at `url` got a parent. GitHub keeps that also once a person has detached it. Without an answer nobody can tell that from an attachment
// that never arrived.
const ATTACHED = "query($url: URI!) { resource(url: $url) { ... on Issue { url timelineItems(itemTypes: PARENT_ISSUE_ADDED_EVENT, first: 1) { filteredCount } } } }";
const attachmentsOf = (cwd, url) => Effect.flatMap(anywhere(cwd, ATTACHED, url), ({ timelineItems }) => Number.isInteger(timelineItems?.filteredCount)
  ? Effect.succeed(timelineItems.filteredCount) : Effect.fail(new Error(`GitHub does not say whether ${url} has had a parent`)));
// An issue of the repository of `cwd` under `parent`, an issue of any repository of the organization. There is one per
// marker, which gets the title and body once (a milestone planned again keeps its issue and gets new ones). What people
// made of them since stays, also when the step runs again. One that a person has detached gets no parent again. Gives its address.
export const subIssue = (run, cwd, parent, mark, title, body) =>
  lookingAgain(Effect.gen(function* () {
    yield* wanted(run);
    const words = { title: title.slice(0, 200).trim(), body: marked(body, mark) };
    const held = yield* issueUnder(run, cwd, mark, words.title, body);
    const { url } = held;
    // Creation can lose its reply before the parent is set.
    const { id, parent: over } = yield* json(cwd, "issue", "view", url, "--json", "parent,id");
    if (over !== null && over?.url !== parent)
      return yield* Effect.fail(new Error(`Cannot verify ${url} as a sub-issue of ${parent}. Check its parent before retrying.`));
    const due = over === null && !(yield* attachmentsOf(cwd, url));
    // The program reads its sub-issues by proof. One whose attachment loses its reply has to have it already.
    yield* noteIssue(url, mark, due);
    if (due) {
      const target = yield* json(cwd, "issue", "view", parent, "--json", "id");
      const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${ATTACH}`, "-f", `parent=${target.id}`, "-f", `child=${id}`);
      if (!target.id || data?.addSubIssue?.issue?.id !== target.id)
        return yield* Effect.fail(new Error(`GitHub did not confirm attaching ${url} to ${parent}`));
      yield* noteIssue(url, mark);
    }
    if (held.fresh) yield* noteFirst(url, url, words);
    const at = yield* textAt(cwd, url, url, words);
    if (at === "due") yield* written(run, cwd, held, mark, words);
    // An edit that brought words of the run has ended the creation as well.
    else if (at === "arrived") yield* Effect.andThen(noteText(url, url, words), endBeginning(url, mark));
    else yield* settled(run, cwd, url, mark);
    return url;
  }));

// `issue` is blocked by `blockers`; GitHub refuses one it holds already. How many were added.
export const blockedBy = (cwd, issue, blockers) =>
  lookingAgain(Effect.gen(function* () {
    const held = (yield* json(cwd, "issue", "view", issue, "--json", "blockedBy")).blockedBy.nodes.map((n) => n.url);
    const missing = blockers.filter((url) => !held.includes(url));
    if (missing.length > 0) yield* gh(cwd, "issue", "edit", issue, "--add-blocked-by", missing.join(","));
    return missing.length;
  }));

// An issue closed, with a comment (one per marker) that says why; `reason` is GitHub's: "completed" or "not planned". A
// repeated step closes no issue that a person opened again since. An epic closes issues of other repositories.
//
// GitHub counts the reopenings of an issue, and nobody can take one back. So the count from before the comment tells one that
// came later, whatever people made of the comment. The record stays, since the step can run again at any time, also in a run
// that goes on for this one. `said`: the address of the comment, known before the close is sent.
const STATE = "query($url: URI!) { resource(url: $url) { ... on Issue { state timelineItems(itemTypes: REOPENED_EVENT, last: 1) { filteredCount } } } }";
const Close = S.Struct({ reopened: S.Number, said: S.optional(S.String), advised: S.optional(S.Boolean) });
const closing = (issue, mark) => T3.store.entry(`closes/${digestOf(`${issue}\n${mark}`)}`, Close);
// A run asks a person to open the closed issue again, so that it can close it anew.
export const adviseReopening = (issue, mark) => closing(issue, mark).set({ reopened: 0, advised: true });
const closeOnce = (run, cwd, issue, mark, body, reason) =>
  lookingAgain(Effect.gen(function* () {
    const look = Effect.map(json(cwd, "api", "graphql", "-f", `query=${STATE}`, "-f", `url=${issue}`), ({ data: { resource } }) =>
      ({ state: resource.state, reopened: resource.timelineItems.filteredCount }));
    const { state, reopened } = yield* look;
    let known = Option.getOrNull(yield* closing(issue, mark).get);
    const earlier = known?.said ?? (yield* commented(run, cwd, issue, mark));
    if (earlier && !known && state === "OPEN")
      return yield* Effect.fail(new Error(`This T3 server does not know whether a person opened ${issue} again after ${earlier}. It stays open. Close it if its work is done, then resume the run`));
    if (!known || known.advised) yield* closing(issue, mark).set(known = { reopened });
    const said = earlier ?? (yield* comment(run, cwd, issue, mark, body));
    if (!known.said) yield* closing(issue, mark).set({ ...known, said });
    // A person can have closed it and opened it again by now.
    const now = yield* look;
    const due = now.reopened === known.reopened && !(known.said && now.state === "CLOSED");
    if (due) yield* gh(cwd, "issue", "close", issue, "--reason", reason);
    return { said, due };
  }));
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
    if (!epic) return closed;
    // The rest of them is no part of the issue. GitHub refused to attach it, or lost its answer to the creation. A person who detaches one, or gives it
    // another parent, keeps it.
    const ofEpic = (made) => epicIssue(made)?.id === epic;
    const loose = yield* looseIssues(ofEpic);
    for (const { target, mark: made } of yield* begunIssues(ofEpic)) {
      const { issue: begun } = yield* lookForIssue({ cwd, origin: { target, name: target.split("/").slice(-2).join("/") } }, made, identity);
      if (begun) loose.push(begun.url);
    }
    for (const url of new Set(loose)) {
      if (!closed.includes(url) && !(yield* attachmentsOf(cwd, url)) && (yield* closeOnce(run, cwd, url, mark, text, "not planned")).due) closed.push(url);
    }
    return closed;
  });
