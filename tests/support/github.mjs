// GitHub, played for the `gh` calls of the workflows: the issues of one repository with their comments and sub-issues,
// its pull requests and its list of trusted users. A test seeds and reads them, and plays what its scenario adds.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { vouch, vouchIssue } from "./records.mjs";
import { commands } from "./runtime.mjs";

const { markerLine } = await import("../../workflows/src/github/markers.mjs");

// What GitHub shows of a text the owner wrote and nobody changed, and of their comment `id` on `issue` as a command is read.
const none = { nodes: [], pageInfo: { hasNextPage: false } };
export const unedited = { author: { login: "owner" }, editor: null, lastEditedAt: null, userContentEdits: none, timelineItems: none };
export const writtenOn = (issue, id, body) => ({ id: `N${id}`, databaseId: Number(id), url: `${issue}#issuecomment-${id}`, body, author: { login: "owner" },
  issue: { url: issue }, pullRequest: null, createdAt: "2025-01-01T01:00:00Z", lastEditedAt: null, userContentEdits: { totalCount: 0 } });

// The comments that a scenario seeds by hand on `issue`, each with what GitHub shows beside its text: an address, and no more of
// its history than the seed says.
export const numbered = (issue, comments) => comments.map((c, i) => ({ url: `${issue}#issuecomment-${i + 1}`, created: { nodes: [] }, ...c }));

const person = (login) => login && { login, id: `U_${login}` };
// An edit of an issue or a pull request, which GitHub keeps where it changes something: every text and every title.
export const edit = (place, login, { title = place.title, body = place.body }, lastEditedAt = "2025-01-01T00:00:09Z") => {
  if (title !== place.title) (place.titles ??= []).push({ actor: { login }, currentTitle: title });
  if (body !== place.body) (Object.assign(place, { lastEditedAt }).texts ??= []).push({ editor: person(login), diff: body, deletedAt: null });
  return Object.assign(place, { title, body });
};
// As on GitHub, the history gives the newest edit first and the author's own text last, once somebody edited it.
const PAGE = 100; // the most that GitHub gives of a list at once
const history = ({ author, lastEditedAt, edits = [], texts = [], created = null, cut = false }) => {
  const later = texts.length ? texts : (edits.length ? edits : lastEditedAt ? [author?.login] : []).map((login) => ({ editor: person(login) }));
  const nodes = later.length ? [...later.toReversed(), { editor: person(author?.login) ?? null, diff: created || null, deletedAt: created === null ? lastEditedAt : null }] : [];
  // `created`: a query names the last entry of the history so (`FIRST` in src/github/proven.mjs).
  return { author, lastEditedAt, editor: later.at(-1)?.editor ?? null, includesCreatedEdit: nodes.length > 0 && !cut, created: { nodes: nodes.slice(-1) },
    userContentEdits: { totalCount: nodes.length, nodes: nodes.slice(0, cut ? 1 : PAGE), pageInfo: { hasNextPage: cut || nodes.length > PAGE } } };
};
// Every rename. The total also counts what a query leaves out.
const renamed = ({ renames = [], titles = [], events = [] }) => {
  const nodes = [...renames.map((login) => ({ actor: person(login) })), ...titles];
  return { nodes, filteredCount: nodes.length, totalCount: nodes.length + events.length + 1, pageInfo: { hasNextPage: false } };
};
// What GitHub shows of all that an issue or a pull request ever said (src/github/texts.mjs).
export const HISTORY = "currentTitle";
export const textsOf = (place) => ({ ...place, ...history(place), timelineItems: renamed(place) });

const flag = (args, name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
// As `gh` takes a text, in an argument or in a file.
const bodyIn = (args) => args.includes("--body-file") ? readFileSync(flag(args, "--body-file"), "utf8") : flag(args, "--body");
const variable = (args, name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
// What `branch` has on origin once the workflow pushed it; null outside a repository.
const pushed = (cwd, branch) => {
  try {
    return execFileSync("git", ["rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  } catch {
    return null;
  }
};

// The repository at `url` ("https://github.com/o/<name>"), which answers `gh` from here on. An issue is known from its
// first mention, with nothing in it. Fields of the result:
// - `issues`: by address, each `{ id, url, title, body, viewerDidAuthor, state, stateReason, parent, comments, type,
//   status }`. `issue(url, fields)` seeds one, `comment(url, body, fields)` a comment on one. Under the workflow's account
//   a run of this T3 made it by default, and with `forged: true` somebody else. `written`: every comment, in order.
//   `edits` of an issue or a comment and `renames` of an issue name who changed it, oldest first, null for
//   somebody GitHub no longer names. With `cut: true` GitHub shows only a part of that history. `created`: the text of an
//   issue at first, null once GitHub no longer shows it. `rewrite(url, body, title)` edits its text as a person does,
//   `reopen(url)` opens a closed one again, and `remove(url)` deletes it. Its number stays taken.
// - `pulls`: the pull requests, as GitHub's GraphQL shows them. `rewrite` takes one of them too. `statuses`: the
//   repository's `{ id, name }`. `discussions`: their numbers.
// - `login`: the account of the workflows, which wrote whatever has `viewerDidAuthor` unless the seed names its author. A
//   person who gives them their own has it as `owner`. `signIn(login)` gives them another one.
// - `trusted`: the names in engineering/trusted-users.toml on the default branch, null where the file is missing.
// - `calls`: every call, its arguments joined by a space.
// - `on(args, go, options)`: set by a scenario to play a call itself. `go()` does what GitHub would and gives its
//   answer, so `go(); return refused("reply lost")` loses a reply and `return refused("offline")` the call.
export const fakeGitHub = (url) => {
  const hub = { url, login: "t3", issues: new Map(), pulls: [], discussions: [], statuses: [], trusted: ["owner"], calls: [], written: [], on: null };
  const removed = new Set();
  const at = (address) => hub.issues.get(address) ?? (removed.has(address) ? assert.fail(`GitHub has no issue at ${address}`) : hub.issue(address));
  // GitHub gives no number twice, whatever it was for.
  let gone = 0;
  const numberOf = (address) => address?.startsWith(`${url}/`) ? Number(address.split("/").at(-1)) || 0 : 0;
  const next = () => Math.max(gone, ...hub.discussions, ...[...hub.issues.keys(), ...hub.pulls.map((p) => p.url)].map(numberOf)) + 1;
  const by = ({ author, viewerDidAuthor }, other) => author === undefined ? person(viewerDidAuthor ? hub.login : other) : author && person(author.login);
  hub.issue = (address, { forged, ...fields } = {}) => {
    const issue = { id: address, url: address, title: "", body: "", viewerDidAuthor: false, state: "OPEN", stateReason: null, parent: null, comments: [],
      lastEditedAt: null, edits: [], renames: [], texts: [], titles: [], events: [], created: fields.body ?? "", ...fields, author: by(fields, "owner") };
    hub.issues.set(address, issue);
    if (issue.viewerDidAuthor && !forged && markerLine(issue.body)) vouchIssue(address, markerLine(issue.body));
    return issue;
  };
  hub.comment = (address, body, { forged, ...fields } = {}) => {
    const id = String(hub.written.length + 1);
    const comment = { id, url: `${address}#issuecomment-${id}`, body, createdAt: "2025-01-01T00:00:00Z", viewerDidAuthor: true, lastEditedAt: null,
      edits: [], texts: [], created: fields.lastEditedAt ? null : body, reactionGroups: [], ...fields, author: by(fields, hub.login) };
    if (comment.viewerDidAuthor && !comment.lastEditedAt && !forged) vouch(address, body, comment.url);
    at(address).comments.push(comment);
    at(address).events?.push({ __typename: "IssueComment", url: comment.url });
    hub.written.push(comment);
    return comment;
  };
  hub.signIn = (login) => {
    hub.login = login;
    for (const text of [...hub.issues.values()].flatMap((issue) => [issue, ...issue.comments])) text.viewerDidAuthor = text.author?.login === login;
  };
  hub.rewrite = (address, body, title) => edit(hub.pulls.find((p) => p.url === address) ?? at(address), "owner", { title, body }, "2025-01-01T00:00:05Z");
  hub.rewriteComment = (comment, body) => edit(comment, "owner", { body }, "2025-01-01T00:00:05Z");
  hub.remove = (address) => {
    gone = Math.max(gone, numberOf(address));
    hub.issues.delete(address);
    removed.add(address);
  };
  // A person opens a closed issue again.
  hub.reopen = (address) => {
    Object.assign(at(address), { state: "OPEN", stateReason: "REOPENED" }).events.push({ __typename: "ReopenedEvent" });
  };
  const found = (id) => [...hub.issues.values()].flatMap((issue) => issue.comments).find((c) => c.id === id);
  const parts = (address) => [...hub.issues.values()].filter((issue) => issue.parent === address);
  // The account of the call that is on its way. A run can send the one it had before (`signedIn` in src/github/gh.mjs).
  let caller = hub.login;
  const mine = ({ author, viewerDidAuthor }) => caller === hub.login ? viewerDidAuthor : author?.login === caller;
  const plain = ({ id, url, title, body, lastEditedAt, state, stateReason, ...own }) => ({ id, url, title, body, viewerDidAuthor: mine(own), lastEditedAt, state, stateReason });
  // The first text of a comment stands in the answer only where the query asks for it.
  let asksFirst = false;
  const shown = ({ edits, cut, texts, created, ...comment }) => {
    const { created: first, includesCreatedEdit, ...past } = history({ ...comment, edits, cut, texts, created });
    return { ...comment, ...past, ...(asksFirst && { created: first, includesCreatedEdit }), viewerDidAuthor: mine(comment) };
  };
  const commentsFrom = ({ comments }, from) =>
    ({ nodes: comments.slice(from, from + PAGE).map(shown), pageInfo: { hasNextPage: comments.length > from + PAGE, endCursor: String(from + PAGE) } });
  const part = (issue) => ({ ...plain(issue), subIssues: { nodes: parts(issue.url).map(plain) },
    comments: commentsFrom(issue, 0) });
  const above = ({ parent }) => parent && { url: parent, parent: above(at(parent)) };
  const whole = (issue, from = 0) => ({
    ...plain(issue), ...history(issue), parent: above(issue),
    timelineItems: renamed(issue),
    issueType: issue.type ? { name: issue.type } : null, status: issue.status ? { id: issue.status } : null,
    repository: { planningStatuses: { nodes: hub.statuses } },
    comments: commentsFrom(issue, from), subIssues: { nodes: parts(issue.url).map(part) },
  });
  const target = () => ({ id: url, url, defaultBranchRef: { name: "main" } });
  const pull = (address) => hub.pulls.find((p) => p.url === address) ?? assert.fail(`no pull request ${address}`);

  const graphql = (args) => {
    const query = variable(args, "query");
    asksFirst = /comments\(first: 100[^{]*\) \{ nodes \{[^]*created: userContentEdits\(last: 1\)/.test(query);
    if (query.includes("trusted-users.toml"))
      return { data: { repository: { object: hub.trusted && { text: `github = ${JSON.stringify(hub.trusted)}`, isTruncated: false } } } };
    if (query.includes("pullRequests(")) {
      const nodes = hub.pulls.filter((p) => p.headRefName === variable(args, "branch"));
      return [{ data: { repository: { ...target(), pullRequests: { nodes } } } }];
    }
    if (query.includes(HISTORY)) {
      const place = hub.issues.get(variable(args, "url")) ?? hub.pulls.find((p) => p.url === variable(args, "url"));
      if (!place) return { data: { resource: null } };
      return { data: { viewer: person(caller), resource: textsOf(place) } };
    }
    // Which kind of thing has each number, and the discussions, the newest first and at most 100 to a page.
    if (/\bn\d+: resource\(/.test(query)) return { data: Object.fromEntries(Array.from(query.matchAll(/(n\d+): resource\(url: "([^"]+)"\)/g), ([, name, address]) => {
      // By the address of an issue GitHub calls a pull request an issue too, and an issue has no address of a pull request.
      const pull = hub.pulls.some((p) => p.url === address.replace("/issues/", "/pull/"));
      const type = address.includes("/issues/") ? (pull || hub.issues.has(address)) && "Issue" : pull && "PullRequest";
      return [name, type ? { __typename: type } : null];
    })) };
    if (query.includes("discussions(first:")) {
      const from = Number(/after: "(\d+)"/.exec(query)?.[1] ?? 0);
      const all = hub.discussions.toSorted((a, b) => b - a).map((number) => ({ number }));
      return { data: { repository: { discussions: { nodes: all.slice(from, from + 100), pageInfo: { hasNextPage: all.length > from + 100, endCursor: String(from + 100) } } } } };
    }
    if (query.includes("on PullRequest")) return { data: { repository: target(), resource: hub.pulls.find((p) => p.url === variable(args, "url")) ?? null } };
    if (query.includes("addReaction")) {
      const ids = args.filter((a) => /^id\d+=/.test(a)).map((a) => a.slice(a.indexOf("=") + 1));
      return { data: Object.fromEntries(ids.map((id, i) => {
        const subject = found(id);
        subject.reactionGroups = [{ content: "EYES", viewerHasReacted: true }];
        return [`r${i}`, { reaction: { content: "EYES" }, subject: { id, body: subject.body } }];
      })) };
    }
    if (query.includes("nodes(ids:"))
      return { data: { nodes: args.filter((a) => a.startsWith("ids[]=")).map((a) => found(a.slice(6)) ?? null) } };
    if (query.includes("addSubIssue(")) {
      Object.assign(at(variable(args, "child")), { parent: variable(args, "parent"), attached: true });
      return { data: { addSubIssue: { issue: { id: variable(args, "parent") } } } };
    }
    if (query.includes("setIssueStatus(")) {
      at(variable(args, "issue")).status = variable(args, "status");
      return { data: { setIssueStatus: { clientMutationId: null } } };
    }
    if (query.includes("PARENT_ISSUE_ADDED_EVENT")) {
      const issue = at(variable(args, "url"));
      return { data: { resource: { url: issue.url, parent: above(issue), timelineItems: { filteredCount: issue.attached || issue.parent ? 1 : 0 } } } };
    }
    if (query.includes("REOPENED_EVENT")) {
      const { state, events } = at(variable(args, "url"));
      return { data: { resource: { state, timelineItems: { filteredCount: events.filter((event) => event.__typename === "ReopenedEvent").length } } } };
    }
    if (query.includes("issues(first:")) return { data: { repository: { issues: page(variable(args, "cursor")) } } };
    if (removed.has(variable(args, "url"))) return { data: { resource: null } };
    const issue = whole(at(variable(args, "url")), Number(variable(args, "cursor")) || 0);
    // GitHub gives the fields that a query names and no others.
    const named = new Set(query.replaceAll(/\$\w+|\b(?!created:)\w+:/g, "").match(/\w+/g));
    return { data: { ...(named.has("viewer") && { viewer: person(caller) }), resource: Object.fromEntries(Object.entries(issue).filter(([field]) => named.has(field))) } };
  };
  // The list of issues, the newest first and at most 100 to a page.
  const page = (cursor = "0") => {
    const all = [...hub.issues.values()].reverse().map(plain);
    const end = Number(cursor) + 100;
    return { nodes: all.slice(Number(cursor), end), pageInfo: { hasNextPage: end < all.length, endCursor: String(end) } };
  };
  const issues = ([op, address, ...rest], args) => {
    if (op === "create") return hub.issue(`${url}/issues/${next()}`, { title: flag(args, "--title"), body: flag(args, "--body"), viewerDidAuthor: caller === hub.login, author: { login: caller }, forged: true }).url;
    const issue = at(address);
    if (op === "view") return { id: issue.id, parent: issue.parent && { url: issue.parent },
      subIssues: { nodes: parts(address).map(({ url }) => ({ url })) }, blockedBy: { nodes: (issue.blockedBy ?? []).map((url) => ({ url })) } };
    // What the run knows of its own comment stands in its store. This seeds nothing there.
    if (op === "comment") return hub.comment(address, flag(args, "--body"), { forged: true, author: { login: caller }, viewerDidAuthor: caller === hub.login }).url;
    if (op === "close") return Object.assign(issue, { state: "CLOSED", stateReason: flag(args, "--reason") === "completed" ? "COMPLETED" : "NOT_PLANNED" }).url;
    assert.equal(op, "edit", `unexpected gh issue ${op}`);
    edit(issue, caller, { title: flag(rest, "--title"), body: bodyIn(rest) });
    if (rest.includes("--type")) issue.type = flag(rest, "--type");
    if (rest.includes("--add-blocked-by")) issue.blockedBy = [...(issue.blockedBy ?? []), ...flag(rest, "--add-blocked-by").split(",")];
    return address;
  };
  const pulls = ([op, address, ...rest], args, cwd) => {
    if (op === "create") {
      const branch = flag(args, "--head");
      hub.pulls.push({ url: `${url}/pull/${next()}`, state: "OPEN", isDraft: args.includes("--draft"), headRefName: branch, headRefOid: pushed(cwd, branch),
        headRepository: { id: url }, baseRefName: flag(args, "--base"), title: flag(args, "--title"), body: flag(args, "--body"),
        author: person(caller), lastEditedAt: null, created: flag(args, "--body") });
      return hub.pulls.at(-1).url;
    }
    if (op === "view") return pull(address);
    if (op === "ready") return Object.assign(pull(address), { isDraft: rest.includes("--undo") }).url;
    assert.equal(op, "edit", `unexpected gh pr ${op}`);
    edit(pull(address), caller, { title: flag(rest, "--title"), body: bodyIn(rest) });
    return address;
  };
  const play = (args, { cwd, env }) => {
    caller = /^token-of-(.*)$/.exec(env?.GH_TOKEN ?? "")?.[1] ?? hub.login;
    const [kind, ...rest] = args;
    if (kind === "issue") return issues(rest, args);
    if (kind === "pr") return pulls(rest, args, cwd);
    if (kind === "repo") return url;
    assert.deepEqual([kind, rest[0]], ["api", "graphql"], `unexpected gh ${args.join(" ")}`);
    return graphql(args);
  };
  commands.token = () => `token-of-${hub.login}`;
  commands.gh = (args, options) => {
    hub.calls.push(args.join(" "));
    return hub.on ? hub.on(args, () => play(args, options), options) : play(args, options);
  };
  return hub;
};
