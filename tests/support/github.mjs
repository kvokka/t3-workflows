// GitHub, played for the `gh` calls of the workflows: the issues of one repository with their comments and sub-issues,
// its pull requests and its list of trusted users. A test seeds and reads them, and plays what its scenario adds.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { commands } from "./runtime.mjs";

const flag = (args, name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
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
//   status }`. `issue(url, fields)` seeds one, `comment(url, body, fields)` a comment on one. `written`: every comment,
//   in order.
// - `pulls`: the pull requests, as GitHub's GraphQL shows them. `statuses`: the repository's `{ id, name }`.
// - `trusted`: the names in engineering/trusted-users.toml on the default branch, null where the file is missing.
// - `calls`: every call, its arguments joined by a space.
// - `on(args, go, options)`: set by a scenario to play a call itself. `go()` does what GitHub would and gives its
//   answer, so `go(); return refused("reply lost")` loses a reply and `return refused("offline")` the call.
export const fakeGitHub = (url) => {
  const hub = { url, issues: new Map(), pulls: [], statuses: [], trusted: ["owner"], calls: [], written: [], on: null };
  const at = (address) => hub.issues.get(address) ?? hub.issue(address);
  const next = () => hub.issues.size + hub.pulls.length + 1;
  hub.issue = (address, fields) => {
    const issue = { id: address, url: address, title: "", body: "", viewerDidAuthor: false, state: "OPEN", stateReason: null, parent: null, comments: [],
      author: { login: "owner" }, editor: null, lastEditedAt: null, renamedBy: null, ...fields };
    hub.issues.set(address, issue);
    return issue;
  };
  hub.comment = (address, body, fields) => {
    const id = String(hub.written.length + 1);
    const comment = { id, url: `${address}#issuecomment-${id}`, body, createdAt: "2025-01-01T00:00:00Z", viewerDidAuthor: true, lastEditedAt: null,
      author: { login: "t3" }, editor: null, reactionGroups: [], ...fields };
    at(address).comments.push(comment);
    hub.written.push(comment);
    return comment;
  };
  const found = (id) => [...hub.issues.values()].flatMap((issue) => issue.comments).find((c) => c.id === id);
  const parts = (address) => [...hub.issues.values()].filter((issue) => issue.parent === address);
  const plain = ({ id, url, title, body, viewerDidAuthor, state, stateReason }) => ({ id, url, title, body, viewerDidAuthor, state, stateReason });
  const part = (issue) => ({ ...plain(issue), comments: { nodes: issue.comments.slice(-1) }, subIssues: { nodes: parts(issue.url).map(plain) } });
  const whole = (issue) => ({
    ...plain(issue), author: issue.author, editor: issue.editor, lastEditedAt: issue.lastEditedAt,
    timelineItems: { nodes: issue.renamedBy ? [{ actor: { login: issue.renamedBy } }] : [] },
    issueType: issue.type ? { name: issue.type } : null, status: issue.status ? { id: issue.status } : null,
    repository: { planningStatuses: { nodes: hub.statuses } },
    comments: { nodes: issue.comments, pageInfo: { hasNextPage: false } }, subIssues: { nodes: parts(issue.url).map(part) },
  });
  const target = () => ({ id: url, url, defaultBranchRef: { name: "main" } });
  const pull = (address) => hub.pulls.find((p) => p.url === address) ?? assert.fail(`no pull request ${address}`);

  const graphql = (args) => {
    const query = variable(args, "query");
    if (query.includes("trusted-users.toml"))
      return { data: { repository: { object: hub.trusted && { text: `github = ${JSON.stringify(hub.trusted)}`, isTruncated: false } } } };
    if (query.includes("pullRequests(")) {
      const nodes = hub.pulls.filter((p) => p.state === "OPEN" && p.headRefName === variable(args, "branch"));
      return [{ data: { repository: { ...target(), pullRequests: { nodes } } } }];
    }
    if (query.includes("on PullRequest")) return { data: { repository: target(), resource: hub.pulls.find((p) => p.url === variable(args, "url")) ?? null } };
    if (query.includes("addReaction")) {
      const ids = args.filter((a) => /^id\d+=/.test(a)).map((a) => a.slice(a.indexOf("=") + 1));
      return { data: Object.fromEntries(ids.map((id, i) => {
        const subject = found(id);
        subject.reactionGroups = [{ content: "EYES", viewerHasReacted: true }];
        return [`r${i}`, { reaction: { content: "EYES" }, subject: { id, lastEditedAt: subject.lastEditedAt } }];
      })) };
    }
    if (query.includes("nodes(ids:"))
      return { data: { nodes: args.filter((a) => a.startsWith("ids[]=")).map((a) => found(a.slice(6)) ?? null) } };
    if (query.includes("addSubIssue(")) {
      at(variable(args, "child")).parent = variable(args, "parent");
      return { data: { addSubIssue: { issue: { id: variable(args, "parent") } } } };
    }
    if (query.includes("setIssueStatus(")) {
      at(variable(args, "issue")).status = variable(args, "status");
      return { data: { setIssueStatus: { clientMutationId: null } } };
    }
    return { data: { resource: whole(at(variable(args, "url"))) } };
  };
  const issues = ([op, address, ...rest], args) => {
    if (op === "list") return [...hub.issues.values()].map(({ url, body }) => ({ url, body }));
    if (op === "create") return hub.issue(`${url}/issues/${next()}`, { title: flag(args, "--title"), body: flag(args, "--body"), viewerDidAuthor: true }).url;
    const issue = at(address);
    if (op === "view") return { id: issue.id, parent: issue.parent && { url: issue.parent },
      subIssues: { nodes: parts(address).map(({ url }) => ({ url })) }, blockedBy: { nodes: (issue.blockedBy ?? []).map((url) => ({ url })) } };
    if (op === "comment") return hub.comment(address, flag(args, "--body")).url;
    if (op === "close") return Object.assign(issue, { state: "CLOSED", stateReason: flag(args, "--reason") === "completed" ? "COMPLETED" : "NOT_PLANNED" }).url;
    assert.equal(op, "edit", `unexpected gh issue ${op}`);
    for (const [name, field] of [["--title", "title"], ["--body", "body"], ["--type", "type"]])
      if (rest.includes(name)) issue[field] = flag(rest, name);
    if (rest.includes("--add-blocked-by")) issue.blockedBy = [...(issue.blockedBy ?? []), ...flag(rest, "--add-blocked-by").split(",")];
    return address;
  };
  const pulls = ([op, address, ...rest], args, cwd) => {
    if (op === "create") {
      const branch = flag(args, "--head");
      hub.pulls.push({ url: `${url}/pull/${next()}`, state: "OPEN", isDraft: args.includes("--draft"), headRefName: branch, headRefOid: pushed(cwd, branch),
        headRepository: { id: url }, baseRefName: flag(args, "--base"), title: flag(args, "--title"), body: flag(args, "--body") });
      return hub.pulls.at(-1).url;
    }
    if (op === "view") return pull(address);
    if (op === "ready") return Object.assign(pull(address), { isDraft: rest.includes("--undo") }).url;
    assert.equal(op, "edit", `unexpected gh pr ${op}`);
    for (const name of ["title", "body"]) if (rest.includes(`--${name}`)) pull(address)[name] = flag(rest, `--${name}`);
    return address;
  };
  const play = (args, { cwd }) => {
    const [kind, ...rest] = args;
    if (kind === "issue") return issues(rest, args);
    if (kind === "pr") return pulls(rest, args, cwd);
    if (kind === "repo") return url;
    assert.deepEqual([kind, rest[0]], ["api", "graphql"], `unexpected gh ${args.join(" ")}`);
    return graphql(args);
  };
  commands.gh = (args, options) => {
    hub.calls.push(args.join(" "));
    return hub.on ? hub.on(args, () => play(args, options), options) : play(args, options);
  };
  return hub;
};
