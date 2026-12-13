// GitHub through the `gh` CLI, for the workflows that report to issues and open pull requests: the engine's own
// `issues` and `pullRequests` know no sub-issues. `gh` takes its repository from the folder it runs in, so every call
// names a checkout or a worktree of the repository it is about.
// A step may run twice. Each write first looks for what it would make
// (an issue or a comment by the marker in its body, a pull request by its branch, a relation by reading it) and makes
// only what is missing.
import { bullets, exec, git, notify } from "./shell.mjs";
import { step } from "./step.mjs";

const S = Schema;
const LIMIT = 60_000; // GitHub refuses a body over 65536 characters

export const gh = (cwd, ...args) =>
  Effect.flatMap(exec("gh", args, cwd), (r) =>
    r.code === 0 ? Effect.succeed(r.stdout.trim()) : Effect.fail(new Error(`gh ${args.slice(0, 2).join(" ")}: ${r.out.trim()}`)),
  );
const json = (cwd, ...args) => Effect.map(gh(cwd, ...args), JSON.parse);
// What marks an issue or a comment as made by a run: an HTML comment, which GitHub does not show.
export const marker = (...parts) => `<!-- t3 ${parts.join(" ")} -->`;
// The start of the marker of everything a run made whose marker begins with `parts` (`epic <run id>`).
export const madeBy = (...parts) => `<!-- t3 ${parts.join(" ")} `;
const marked = (body, mark) => `${body.slice(0, LIMIT)}\n\n${mark}`;

export const Issue = S.Struct({ url: S.String, title: S.String, body: S.String, viewerDidAuthor: S.Boolean });
const ISSUE = "query($url: URI!) { resource(url: $url) { ... on Issue { url title body viewerDidAuthor } } }";
export const readIssue = (cwd, url) =>
  Effect.flatMap(json(cwd, "api", "graphql", "-f", `query=${ISSUE}`, "-f", `url=${url}`), ({ data }) =>
    data.resource?.url ? Effect.succeed(data.resource) : Effect.fail(new Error(`No issue at ${url}`)));
// The issue of the repository of `cwd` that carries `mark` in its body; undefined when none. It is among the 100 newest,
// which GitHub's search may not hold yet, or among those the search finds by the words of the marker, of any age.
export const foundIssue = (cwd, mark) =>
  Effect.gen(function* () {
    const list = (...search) => json(cwd, "issue", "list", "--state", "all", "--limit", "100", "--json", "url,body", ...search);
    const checked = new Set();
    for (const args of [[], ["--search", `"${mark.replace(/<!--|-->/g, "").trim()}" in:body`]]) {
      for (const { url, body } of yield* list(...args)) {
        if (!body.includes(mark) || checked.has(url)) continue;
        checked.add(url);
        const issue = yield* readIssue(cwd, url);
        if (issue.viewerDidAuthor && issue.body.includes(mark)) return issue;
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
// The same, whole: what each says and whether it is closed.
const PARTS = "query($url: URI!) { resource(url: $url) { ... on Issue { subIssues(first: 100) { nodes { url title body viewerDidAuthor state stateReason } } } } }";
export const partsOf = (cwd, issue) =>
  Effect.map(json(cwd, "api", "graphql", "-f", `query=${PARTS}`, "-f", `url=${issue}`), (r) => r.data.resource.subIssues.nodes);
// The comments on `issue` that our own login wrote, oldest first: anyone may write a marker.
export const ownComments = (cwd, issue) =>
  Effect.map(issueComments(cwd, issue), (r) => r.comments.nodes.filter((c) => c.viewerDidAuthor && !c.lastEditedAt).map((c) => c.body));
// The sub-issues of `issue` closed as completed, and theirs, in any repository: a program's merged milestones and
// their repositories' issues. A pull request links an issue only by a closing keyword, and links a closed one too.
const DONE =
  "query($url: URI!) { resource(url: $url) { ... on Issue { subIssues(first: 100) { nodes { url stateReason subIssues(first: 100) { nodes { url stateReason } } } } } } }";
export const completed = (nodes) => nodes.filter((n) => n.stateReason === "COMPLETED").flatMap((n) => [n.url, ...completed(n.subIssues?.nodes ?? [])]);
export const doneUnder = (cwd, issue) =>
  Effect.map(json(cwd, "api", "graphql", "-f", `query=${DONE}`, "-f", `url=${issue}`), (r) => completed(r.data.resource.subIssues.nodes));

// What an issue shows of where its work stands: its type and its status, each by the name GitHub has for it ("Task",
// "In progress"). Closing an issue sets its last status itself. An organization offers both and a user's repository
// neither, so the step of a caller may fail there: it holds nothing back.
const STATUSES = "query($url: URI!) { resource(url: $url) { ... on Issue { id repository { planningStatuses(first: 30) { nodes { id name } } } } } }";
const SET_STATUS = "mutation($issue: ID!, $status: ID!) { setIssueStatus(input: {issueId: $issue, statusId: $status}) { clientMutationId } }";
export const sign = (cwd, issue, { type, status }) =>
  Effect.gen(function* () {
    const failed = [];
    if (type) {
      const typed = yield* exec("gh", ["issue", "edit", issue, "--type", type], cwd);
      if (typed.code !== 0) failed.push(`the type ${type}: ${typed.out.trim()}`);
    }
    if (status) {
      const read = yield* exec("gh", ["api", "graphql", "-f", `query=${STATUSES}`, "-f", `url=${issue}`], cwd);
      const found = read.code === 0 ? JSON.parse(read.stdout).data?.resource : null;
      const to = found?.repository.planningStatuses.nodes.find((s) => s.name === status);
      const set = to
        ? yield* exec("gh", ["api", "graphql", "-f", `query=${SET_STATUS}`, "-f", `issue=${found.id}`, "-f", `status=${to.id}`], cwd)
        : { code: 1, out: read.code === 0 ? "the repository has no such status" : read.out };
      if (set.code !== 0) failed.push(`the status ${status}: ${set.out.trim()}`);
    }
    return failed.length > 0 ? yield* Effect.fail(new Error(failed.join("; "))) : issue;
  });

// A comment that is for the workflows alone (github-comment.mjs): no agent is given it, known command or not.
export const isCommand = (body) => /^\s*\/t3(?=\s|$)/i.test(body);

// What those who may write to the repository wrote on `issue` and no run has read: a run's own comment carries a
// marker, and one a run has read carries its 👀 (`markRead`). A command to the workflows is none of them. A passer-by's comment on a public issue decides nothing.
// One longer than `WHOLE` is cut, so that `COMMENT_BATCH` of them fit a brief (T3 refuses one over 120,000 characters), and says
// so, with the command that prints it whole.
const WHOLE = 4000;
const said = ({ url, body }) =>
  body.length <= WHOLE
    ? body
    : `${body.slice(0, WHOLE)}\n\n(The workflow cut this comment here, at ${WHOLE} of its ${body.length} characters. Read it whole before ` +
      `you act on it: \`gh issue view '${url}' --json comments --jq '.comments[] | select(.url == "${url}") | .body'\`)`;
const COMMENTS =
  "query($url: URI!, $cursor: String) { resource(url: $url) { ... on Issue { title body viewerDidAuthor comments(first: 100, after: $cursor) { nodes { id url body createdAt viewerDidAuthor lastEditedAt authorAssociation author { login } reactionGroups { content viewerHasReacted } } pageInfo { hasNextPage endCursor } } } } }";
// Read every page in chronological order, including markers older than the newest page.
export const issueComments = (cwd, issue) =>
  Effect.gen(function* () {
    let cursor;
    let result;
    const nodes = [];
    do {
      const args = ["api", "graphql", "-f", `query=${COMMENTS}`, "-f", `url=${issue}`];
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
  comments: S.Array(S.Struct({ id: S.String, url: S.String, by: S.String, at: S.String, body: S.String })),
  remaining: S.Number,
});
export const fresh = (comments, shown = new Set()) => {
  const next = comments.filter(
    (c) =>
      !shown.has(c.id) && !(c.viewerDidAuthor && c.body.includes("<!-- t3 ")) &&
      !isCommand(c.body) &&
      ["OWNER", "MEMBER", "COLLABORATOR"].includes(c.authorAssociation) &&
      !c.reactionGroups.some((g) => g.content === "EYES" && g.viewerHasReacted),
  );
  const batch = next.slice(0, COMMENT_BATCH);
  return {
    comments: batch.map((c) => ({ id: c.id, url: c.url, by: c.author?.login ?? "someone", at: c.createdAt, body: said({ url: c.url, body: c.body.trim() }) })),
    remaining: next.length - batch.length,
  };
};
export const unread = (cwd, issue, shown) =>
  Effect.map(issueComments(cwd, issue), (r) => fresh(r.comments.nodes, shown));
// 👀 on each of the comments: the owner sees it reached a session, and no later run reads it again. A reaction that
// fails costs only that: the comment is read once more. How many were made.
export const markRead = (cwd, ids) =>
  Effect.gen(function* () {
    let made = 0;
    for (const id of ids) {
      const reacted = yield* exec(
        "gh",
        ["api", "graphql", "-f", "query=mutation($id: ID!) { addReaction(input: {subjectId: $id, content: EYES}) { clientMutationId } }", "-f", `id=${id}`],
        cwd,
      );
      if (reacted.code === 0) made++;
    }
    return made;
  });

// A comment on an issue, one per marker; its address.
export const comment = (cwd, issue, mark, body) =>
  Effect.gen(function* () {
    const found = (yield* issueComments(cwd, issue)).comments.nodes.find((c) => c.viewerDidAuthor && !c.lastEditedAt && c.body.trimEnd().endsWith(mark));
    return found ? found.url : yield* gh(cwd, "issue", "comment", issue, "--body", marked(body, mark));
  });

// The kinds of questions, which T3 lists them by: what the owner is to do. Every workflow declares them all, as T3 has
// one label per kind for all workflows.
export const ASKS = { question: "An agent asks", plan: "Plan to approve", work: "Work to accept", stuck: "Run is stuck" };

// A question to the owner holds what they decide by, in this order: `decide`, what is to be decided, which reads on its
// own; `why` the run does not decide it, as a sentence; `facts`, what speaks for and against each choice; and `folded`,
// by its heading, what they may look up (a plan, a summary, folders). An empty one is left out. Of the `data` of a
// question T3 shows `body` alone, and of a choice's description two lines, about 80 characters. `kind` is one of `ASKS`.
// The issue and the watching thread get the public question. Only the T3 ask gets `private_`, the stand's addresses and logins.
export const questions = (cwd, issue, runId, { watcher, thread }) => (name, { title, kind, choices, decide, why, facts = [], folded = {} }, private_ = "") =>
  Effect.gen(function* () {
    const join = (...parts) => parts.filter(Boolean).join("\n\n");
    const head = join(`**${decide}**`, `Why you are asked: ${why}`, ...facts);
    const more = Object.entries(folded).map(([what, text]) => text && `<details>\n<summary>${what}</summary>\n\n${text.trim()}\n\n</details>`);
    const text = (note) =>
      join(
        `## ${title}`,
        head,
        `**The choices**\n\n${bullets(choices.map((c) => `\`${c.value}\`: ${c.description}`))}`,
        `The run ${runId} waits. Answer it in T3, or \`t3 workflow signal --run ${runId} --wait ${name} '{"choice":"<choice>","reason":"<text>"}'\`.${note}`,
        ...more,
      );
    if (issue)
      yield* step.try(`gh-${name}`, { returns: S.String }, comment(cwd, issue, marker("ask", runId, name), text(" A comment here does not answer it.")));
    yield* notify(`notify-${name}`, watcher ?? thread, text(""));
    return yield* T3.ask(name, { title, kind, choices, data: { body: join(head, private_, issue && `On GitHub: ${issue}`, ...more) } });
  });

// An issue of the repository of `cwd` under `parent`, an issue of any repository of the organization; one per marker,
// its title and body brought up to date (a milestone planned again keeps its issue); its address.
export const subIssue = (cwd, parent, mark, title, body) =>
  Effect.gen(function* () {
    const found = yield* foundIssue(cwd, mark);
    const text = [title.slice(0, 200), marked(body, mark)];
    if (found && (found.title !== text[0] || found.body.trim() !== text[1].trim())) yield* gh(cwd, "issue", "edit", found.url, "--title", text[0], "--body", text[1]);
    const url = found?.url ?? (yield* gh(cwd, "issue", "create", "--title", text[0], "--body", text[1]));
    // The parent is a call of its own, also for gh's `--parent`: a repeat may find the issue without one, and GitHub
    // refuses a parent given twice.
    if (!(yield* json(cwd, "issue", "view", url, "--json", "parent")).parent) yield* gh(cwd, "issue", "edit", url, "--parent", parent);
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

// What a run that ended without its result leaves on `issue`: a comment that says how (`text`, one per `mark`), and the
// open sub-issues it made (`made` in their body: the start of the run's marker) closed as not planned with it. The
// addresses of those it closed.
export const abandon = (cwd, issue, mark, made, text) =>
  Effect.gen(function* () {
    yield* comment(cwd, issue, mark, text);
    const closed = [];
    for (const { url, body, state, viewerDidAuthor } of yield* partsOf(cwd, issue)) {
      if (state !== "OPEN" || !viewerDidAuthor || !body.includes(made)) continue;
      yield* close(cwd, url, mark, text, "not planned");
      closed.push(url);
    }
    return closed;
  });

// `branch` on GitHub, when it has commits beyond `base`; whether it has.
// shortcut: the remote is `origin`; take the address from gh once a checkout names its GitHub remote otherwise.
export const hasCommits = (cwd, head, base) =>
  Effect.map(git(cwd, "rev-list", "--count", `${base}..${head}`), (count) => count !== "0");
export const push = (cwd, branch, base, head = `refs/heads/${branch}`) =>
  Effect.gen(function* () {
    if (!(yield* hasCommits(cwd, head, base))) return false;
    yield* git(cwd, "push", "--no-follow-tags", "origin", `${head}:refs/heads/${branch}`);
    return true;
  });

// Preview failures are shown alongside links. Once the work passed, T3 must retry any missing delivery
// without repeating the review, pushes or pull requests it already journalled.
export const delivery = (required, name, returns, body) =>
  required ? Effect.map(step(name, { returns }, body), (value) => ({ outcome: "done", value })) : step.try(name, { returns }, body);

const fields = "body,url,state,isDraft,headRefName,headRefOid,headRepository,baseRefName";
const targetOf = (cwd) => json(cwd, "repo", "view", "--json", "id,url,defaultBranchRef");
const matches = (p, target, branch) =>
  p.state === "OPEN" && p.url.startsWith(`${target.url}/pull/`) && p.baseRefName === target.defaultBranchRef.name &&
  target.id && p.headRepository?.id === target.id && p.headRefName === branch && typeof p.isDraft === "boolean";
const mismatch = (url, branch, head) => Effect.fail(new Error(`${url} must be open from this repository's ${branch} at ${head} into its default branch`));

// Create as draft. The ready step reads GitHub again after the last edit, including on replay.
export const pullRequest = (cwd, branch, head, { title, body, draft }) =>
  Effect.gen(function* () {
    const target = yield* targetOf(cwd);
    const base = target.defaultBranchRef.name;
    const text = ["--title", title.slice(0, 200), "--body", body(target.url).slice(0, LIMIT)];
    const list = yield* json(cwd, "pr", "list", "--head", branch, "--base", base, "--state", "open", "--json", fields);
    const open = list.find((p) => matches(p, target, branch));
    if (!open) return yield* gh(cwd, "pr", "create", "--head", branch, "--base", base, "--draft", ...text);
    if (open.headRefOid !== head) return yield* mismatch(open.url, branch, head);
    yield* gh(cwd, "pr", "edit", open.url, ...text);
    if (draft && !open.isDraft) yield* gh(cwd, "pr", "ready", open.url, "--undo");
    return open.url;
  });

// Reconcile every PR, including any already changed before a pause. A withdrawn goal cannot close its issue.
export const setPulls = (branch, pulls, backToDraft) =>
  Effect.gen(function* () {
    for (const { path, head, url } of pulls) {
      const target = yield* targetOf(path);
      const read = () => json(path, "pr", "view", url, "--json", fields);
      const valid = (p) => p.url === url && matches(p, target, branch) && p.headRefOid === head;
      const open = yield* read();
      if (!valid(open)) return yield* mismatch(url, branch, head);
      const draft = Boolean(backToDraft);
      if (open.isDraft !== draft) yield* gh(path, "pr", "ready", url, ...(draft ? ["--undo"] : []));
      const closes = `Closes ${backToDraft}.`;
      const edit = draft && open.body.includes(closes);
      if (edit) yield* gh(path, "pr", "edit", url, "--body", open.body.replaceAll(closes, `Part of ${backToDraft}.`));
      if (!edit && open.isDraft === draft) continue;
      const after = yield* read();
      if (!valid(after) || after.isDraft !== draft || (draft && after.body.includes(closes))) return yield* mismatch(url, branch, head);
    }
  });

// The root and the repositories with a task (`tasked`) in the order to merge them: one that serves a seam before those
// that use it, and first of all a root without a task, which holds only what the others share.
export const mergeOrder = (tasked, seams) => {
  const names = tasked.includes("root") ? tasked : ["root", ...tasked];
  const order = [];
  while (order.length < names.length) {
    const rest = names.filter((name) => !order.includes(name));
    const free = rest.filter((name) => !seams.some((s) => s.consumers.includes(name) && s.provider !== name && rest.includes(s.provider)));
    order.push(...(free.length > 0 ? free : rest)); // repositories that serve each other stay as listed
  }
  return order;
};
