// Issues: found by their marker, made once, kept under their parent and shown at the state of their work.
import { exec } from "../engine/exec.mjs";
import { comment } from "./comments.mjs";
import { gh, json, marked } from "./gh.mjs";
import { epicIssue, markerLine } from "./markers.mjs";
import { trustedIn } from "./trust.mjs";

const S = Schema;

export const Issue = S.Struct({ url: S.String, title: S.String, body: S.String, viewerDidAuthor: S.Boolean });
const ISSUE = "query($url: URI!) { resource(url: $url) { ... on Issue { url title body viewerDidAuthor } } }";
const REQUEST = `query($url: URI!) { resource(url: $url) { ... on Issue { url title body lastEditedAt author { login } editor { login }
  timelineItems(itemTypes: RENAMED_TITLE_EVENT, last: 1) { nodes { ... on RenamedTitleEvent { actor { login } } } } } } }`;
export const readIssue = (cwd, url) =>
  Effect.flatMap(json(cwd, "api", "graphql", "-f", `query=${ISSUE}`, "-f", `url=${url}`), ({ data }) =>
    data.resource?.url ? Effect.succeed(data.resource) : Effect.fail(new Error(`No issue at ${url}`)));
// The request an issue makes, its title and body, when trusted people wrote both; else null, and whose text it holds.
export const Request = S.Struct({ url: S.String, text: S.NullOr(S.String), by: S.String });
export const readRequest = (cwd, url) =>
  Effect.gen(function* () {
    const trusted = yield* trustedIn(cwd);
    const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${REQUEST}`, "-f", `url=${url}`);
    const issue = data.resource;
    if (!issue?.url) return yield* Effect.fail(new Error(`No issue at ${url}`));
    const renamed = issue.timelineItems.nodes.at(-1);
    const people = [issue.author, ...(issue.lastEditedAt ? [issue.editor] : []), ...(renamed ? [renamed.actor] : [])];
    const stranger = people.find((who) => !trusted(who?.login));
    return stranger === undefined
      ? { url: issue.url, text: `${issue.title}\n\n${issue.body}`.trim(), by: issue.author.login }
      : { url: issue.url, text: null, by: stranger?.login ?? "a deleted account" };
  });
// Why a run cannot take its task from an issue.
export const untrusted = ({ url, by }) =>
  `${url} holds text of ${by}, who is not on the list of trusted users. Give the run its task, or add them to engineering/trusted-users.toml on the default branch`;
// The issue of the repository of `cwd` that carries `mark` in its body; undefined when none. It is among the 100 newest,
// which GitHub's search may not hold yet, or among those the search finds by the words of the marker, of any age.
export const foundIssue = (cwd, mark) =>
  Effect.gen(function* () {
    const list = (...search) => json(cwd, "issue", "list", "--state", "all", "--limit", "100", "--json", "url,body", ...search);
    const checked = new Set();
    for (const args of [[], ["--search", `"${mark.replace(/<!--|-->/g, "").trim()}" in:body`]]) {
      for (const { url, body } of yield* list(...args)) {
        if (markerLine(body) !== mark || checked.has(url)) continue;
        checked.add(url);
        const issue = yield* readIssue(cwd, url);
        if (issue.viewerDidAuthor && markerLine(issue.body) === mark) return issue;
      }
    }
  });
// An issue of the repository of `cwd` that a run opens for itself, found again by its marker.
export const ownIssue = (cwd, mark, title, body) =>
  Effect.gen(function* () {
    const found = yield* foundIssue(cwd, mark);
    if (found) return found;
    const text = marked(body, mark);
    return { url: yield* gh(cwd, "issue", "create", "--title", title, "--body", text), title, body: text, viewerDidAuthor: true };
  });
// The addresses of the sub-issues of `issue`, oldest first.
export const subIssues = (cwd, issue) => Effect.map(json(cwd, "issue", "view", issue, "--json", "subIssues"), (r) => r.subIssues.nodes.map((n) => n.url));
// Recovery needs the closing record. Only publication needs the issues each build made.
const LAST = "comments(last: 1) { nodes { body viewerDidAuthor lastEditedAt } }";
const LINKS = "subIssues(first: 100) { nodes { url body viewerDidAuthor state stateReason } }";
export const partsOf = (cwd, issue, { last, links } = {}) => {
  const query = `query($url: URI!) { resource(url: $url) { ... on Issue { subIssues(first: 100) {
    nodes { url title body viewerDidAuthor state stateReason ${last ? LAST : ""} ${links ? LINKS : ""} }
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
    const read = yield* exec("gh", ["api", "graphql", "-f", `query=${SIGNS}`, "-f", `url=${issue}`], cwd);
    const found = read.code === 0 ? JSON.parse(read.stdout).data?.resource : null;
    if (type && found?.issueType?.name !== type) {
      const typed = yield* exec("gh", ["issue", "edit", issue, "--type", type], cwd);
      if (typed.code !== 0) failed.push(`the type ${type}: ${typed.out.trim()}`);
    }
    if (status) {
      const to = found?.repository.planningStatuses.nodes.find((s) => s.name === status);
      const set = !to ? { code: 1, out: read.code === 0 ? "the repository has no such status" : read.out }
        : found.status?.id === to.id ? { code: 0 }
        : yield* exec("gh", ["api", "graphql", "-f", `query=${SET_STATUS}`, "-f", `issue=${found.id}`, "-f", `status=${to.id}`], cwd);
      if (set.code !== 0) failed.push(`the status ${status}: ${set.out.trim()}`);
    }
    return failed.length > 0 ? yield* Effect.fail(new Error(failed.join("; "))) : issue;
  });

// gh issue edit --parent replaces a parent acquired between the read and the mutation.
const ATTACH = `mutation($parent: ID!, $child: ID!) {
  addSubIssue(input: {issueId: $parent, subIssueId: $child, replaceParent: false}) { issue { id } }
}`;
// An issue of the repository of `cwd` under `parent`, an issue of any repository of the organization. There is one per
// marker, its title and body brought up to date (a milestone planned again keeps its issue). Gives its address.
export const subIssue = (cwd, parent, mark, title, body) =>
  Effect.gen(function* () {
    const found = yield* foundIssue(cwd, mark);
    const text = [title.slice(0, 200), marked(body, mark)];
    const url = found?.url ?? (yield* gh(cwd, "issue", "create", "--title", text[0], "--body", text[1]));
    // Creation can lose its reply before the parent is set.
    const { id, parent: held } = yield* json(cwd, "issue", "view", url, "--json", "parent,id");
    if (held === null) {
      const target = yield* json(cwd, "issue", "view", parent, "--json", "id");
      const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${ATTACH}`, "-f", `parent=${target.id}`, "-f", `child=${id}`);
      if (!target.id || data?.addSubIssue?.issue?.id !== target.id)
        return yield* Effect.fail(new Error(`GitHub did not confirm attaching ${url} to ${parent}`));
    } else if (held?.url !== parent)
      return yield* Effect.fail(new Error(`Cannot verify ${url} as a sub-issue of ${parent}. Check its parent before retrying.`));
    if (found && (found.title !== text[0] || found.body.trim() !== text[1].trim()))
      yield* gh(cwd, "issue", "edit", url, "--title", text[0], "--body", text[1]);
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

// An issue closed, with a comment (one per marker) that says why; `reason` is GitHub's: "completed" or "not planned".
export const close = (cwd, issue, mark, body, reason) =>
  Effect.gen(function* () {
    const said = yield* comment(cwd, issue, mark, body);
    yield* gh(cwd, "issue", "close", issue, "--reason", reason);
    return said;
  });

// Report the end of a run and close only the open tasks of its epic.
export const abandon = (cwd, issue, mark, epic, text) =>
  Effect.gen(function* () {
    yield* comment(cwd, issue, mark, text);
    const closed = [];
    for (const { url, body, state, viewerDidAuthor } of yield* partsOf(cwd, issue)) {
      if (state !== "OPEN" || !viewerDidAuthor || !epic || epicIssue(body)?.id !== epic) continue;
      yield* close(cwd, url, mark, text, "not planned");
      closed.push(url);
    }
    return closed;
  });
