// GitHub through the `gh` CLI, for the workflows that report to issues and open pull requests: the engine's own
// `issues` and `pullRequests` know no sub-issues. `gh` takes its repository from the folder it runs in, so every call
// names a checkout or a worktree of the repository it is about.
// A step may run twice. Each write first looks for what it would make
// (an issue or a comment by the marker in its body, a pull request by its branch, a relation by reading it) and makes
// only what is missing.
import { bullets } from "../sessions/prompts.mjs";
import { exec, git, notify } from "../engine/shell.mjs";
import { OWNERS } from "../settings/connected.mjs";
import { epicIssue, markerLine } from "./markers.mjs";
import { inputFile } from "../engine/files.mjs";
import { step } from "../engine/step.mjs";

const S = Schema;
export const BODY_LIMIT = 60_000; // GitHub refuses a body over 65536 characters

export const gh = (cwd, ...args) =>
  Effect.flatMap(exec("gh", args, cwd), (r) =>
    r.code === 0 ? Effect.succeed(r.stdout.trim()) : Effect.fail(new Error(`gh ${args.slice(0, 2).join(" ")}: ${r.out.trim()}`)),
  );
const json = (cwd, ...args) => Effect.map(gh(cwd, ...args), JSON.parse);
// What marks an issue or a comment as made by a run: an HTML comment, which GitHub does not show.
export const marker = (...parts) => `<!-- t3 ${parts.join(" ")} -->`;
const ARGUMENT = 131_071; // the bytes Linux passes gh in one argument
// GitHub counts a body in characters, Linux an argument in bytes: the start of `text` within both, ending on a whole character.
const fit = (text, chars, bytes = ARGUMENT) => {
  const buffer = Buffer.from(text.slice(0, chars).replace(/[\uD800-\uDBFF]$/, ""));
  let end = Math.min(bytes, buffer.length);
  while ((buffer[end] & 0xc0) === 0x80) end--;
  return buffer.toString("utf8", 0, end);
};
const cut = "… [text shortened]";
const space = (mark) => 65_536 - mark.length - 2;
export const fitsMarker = (mark) => space(mark) >= cut.length && Buffer.byteLength(mark + cut) + 2 <= ARGUMENT;
export const marked = (body, mark) => {
  if (!fitsMarker(mark)) throw new Error("The record exceeds the GitHub comment limit");
  // Keep the whole marker.
  const limit = Math.min(BODY_LIMIT, space(mark));
  const bytes = ARGUMENT - Buffer.byteLength(mark) - 2;
  if (body.length > limit || Buffer.byteLength(body) > bytes)
    body = fit(body, limit - cut.length, bytes - Buffer.byteLength(cut)) + cut;
  return `${body}\n\n${mark}`;
};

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
// The comments on `issue` that our own login wrote, oldest first: anyone may write a marker.
const own = (cwd, issue) =>
  Effect.map(issueComments(cwd, issue, OWN), (r) => r.comments.nodes.filter((c) => c.viewerDidAuthor && !c.lastEditedAt));
export const ownComments = (cwd, issue) => Effect.map(own(cwd, issue), (comments) => comments.map((c) => c.body));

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

// A comment that is for the workflows alone (github-comment.mjs): no agent is given it, known command or not.
export const isCommand = (body) => /^\s*\/t3(?=\s|$)/i.test(body);

// What those who may write to the repository wrote on `issue` and no run has read: a run's own comment carries a
// marker. A reaction acknowledges the original text, and a receipt identifies an edit.
// Commands and comments by passers-by are excluded.
const commentsOf = (fields, issue = "") =>
  `query($url: URI!, $cursor: String) { resource(url: $url) { ... on Issue { ${issue} comments(first: 100, after: $cursor) { nodes { ${fields} } pageInfo { hasNextPage endCursor } } } } }`;
const OWN = commentsOf("url body viewerDidAuthor lastEditedAt"); // what finding a run's own comment takes
const COMMENTS = commentsOf("id url body createdAt viewerDidAuthor lastEditedAt authorAssociation author { login } editor { login } reactionGroups { content viewerHasReacted }", "title body viewerDidAuthor");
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
    owner: S.Boolean, at: S.String, body: S.String, whole: S.optional(S.String),
  })),
  remaining: S.Number,
});
export const revision = ({ id, lastEditedAt }) => lastEditedAt ? `${id}/${lastEditedAt}` : id;
const receipt = (id) => T3.store.entry(`comment-edits/${id}`, S.String);
const eyes = (c) => c.reactionGroups.some((g) => g.content === "EYES" && g.viewerHasReacted);
export const fresh = (comments, shown = new Set()) => {
  const next = comments.filter(
    (c) =>
      !shown.has(revision(c)) && !(c.viewerDidAuthor && markerLine(c.body)) &&
      !isCommand(c.body) &&
      ["OWNER", "MEMBER", "COLLABORATOR"].includes(c.authorAssociation) &&
      (c.lastEditedAt || !eyes(c)),
  );
  const batch = next.slice(0, COMMENT_BATCH);
  return {
    comments: batch.map((c) => ({
      id: c.id, lastEditedAt: c.lastEditedAt ?? null, url: c.url, by: c.author?.login ?? "someone", at: c.createdAt,
      owner: OWNERS.includes(c.author?.login) && (!c.lastEditedAt || OWNERS.includes(c.editor?.login)),
      body: c.body.trim(),
    })),
    remaining: next.length - batch.length,
  };
};
// A reaction survives edits. A fresh T3 without the receipt safely re-reads an edited comment.
export const unread = (cwd, issue, runId, shown) =>
  Effect.gen(function* () {
    const { comments } = yield* issueComments(cwd, issue);
    const seen = new Set(shown);
    for (const c of comments.nodes)
      if (c.lastEditedAt && eyes(c) && Option.getOrNull(yield* receipt(c.id).get) === c.lastEditedAt)
        seen.add(revision(c));
    const batch = fresh(comments.nodes, seen);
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

// The kinds of questions, which T3 lists them by: what the owner is to do. Every workflow declares them all, as T3 has
// one label per kind for all workflows.
export const ASKS = { question: "An agent asks", plan: "Plan to approve", work: "Work to accept", stuck: "Run is stuck" };

// A question to the owner holds what they decide by, in this order: `decide`, what is to be decided, which reads on its
// own; `why` the run does not decide it, as a sentence; `facts`, what speaks for and against each choice; and `folded`,
// by its heading, what they may look up (a plan, a summary, folders). An empty one is left out. Of the `data` of a
// question T3 shows `body` alone, and of a choice's description two lines, about 80 characters. `kind` is one of `ASKS`.
// The issue and pending notice get the public question. Only the T3 ask gets `private_`, the private details.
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
    yield* notify(`notify-${name}`, watcher ?? thread, runId, text(""));
    return yield* T3.ask(name, { title, kind, choices, data: { body: join(head, private_, issue && `On GitHub: ${issue}`, ...more) } });
  });

// gh issue edit --parent replaces a parent acquired between the read and the mutation.
const ATTACH = `mutation($parent: ID!, $child: ID!) {
  addSubIssue(input: {issueId: $parent, subIssueId: $child, replaceParent: false}) { issue { id } }
}`;
// An issue of the repository of `cwd` under `parent`, an issue of any repository of the organization; one per marker,
// its title and body brought up to date (a milestone planned again keeps its issue); its address.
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

// `branch` on GitHub, when it has commits beyond `base`; whether it has.
// shortcut: the remote is `origin`; take the address from gh once a checkout names its GitHub remote otherwise.
export const hasCommits = (cwd, head, base) =>
  Effect.map(git(cwd, "rev-list", "--count", `${base}..${head}`), (count) => count !== "0");
// A member push can trigger hosted CI. Check origin inside the member's step, even
// when the root's push was recorded before a pause.
export const rootFirst = (repos) => repos.toSorted((a, b) => Number(b.repo === "root") - Number(a.repo === "root"));
export const pushCommit = (cwd, branch, head, root) => Effect.gen(function* () {
  const ref = `refs/heads/${branch}`;
  if (root && (root.repo !== "root" || (yield* git(root.path, "ls-remote", "--exit-code", "origin", ref)) !== `${root.head}\t${ref}`))
    return yield* Effect.fail(new Error(`The required root commit is unavailable on origin/${branch}`));
  yield* git(cwd, "push", "--no-follow-tags", "origin", `${head}:${ref}`);
});
export const push = (cwd, branch, base, head = `refs/heads/${branch}`) =>
  Effect.gen(function* () {
    if (!(yield* hasCommits(cwd, head, base))) return false;
    yield* pushCommit(cwd, branch, head);
    return true;
  });

// Preview failures are shown alongside links. Once the work passed, T3 must retry any missing delivery
// without repeating the review, pushes or pull requests it already journalled.
export const delivery = (required, name, returns, body, retry) =>
  required ? Effect.map(step(name, { returns, retry }, body), (value) => ({ outcome: "done", value })) : step.try(name, { returns, retry }, body);

const fields = "url state isDraft headRefName headRefOid headRepository { id } baseRefName body";
const targetFields = "id url defaultBranchRef { name }";
const LIST = `query($owner: String!, $name: String!, $branch: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    ${targetFields}
    pullRequests(first: 100, after: $endCursor, headRefName: $branch, states: [OPEN]) {
      nodes { ${fields} title } pageInfo { hasNextPage endCursor }
    }
  }
}`;
const VIEW = `query($owner: String!, $name: String!, $url: URI!) {
  repository(owner: $owner, name: $name) { ${targetFields} }
  resource(url: $url) { ... on PullRequest { ${fields} } }
}`;
// gh resolves the target from the checkout independently of the supplied PR URL.
const queryPulls = (cwd, query, variable, ...flags) =>
  json(cwd, "api", "graphql", "-f", `query=${query}`, "-F", "owner={owner}", "-F", "name={repo}", "-f", variable, ...flags);
const matches = (p, target, branch) =>
  p.state === "OPEN" && p.url.startsWith(`${target.url}/pull/`) && p.baseRefName === target.defaultBranchRef.name &&
  target.id && p.headRepository?.id === target.id && p.headRefName === branch && typeof p.isDraft === "boolean";
const mismatch = (url, branch, head) => Effect.fail(new Error(`${url} must be open from this repository's ${branch} at ${head} into its default branch`));

// Create as draft. The ready step reads GitHub again after the last edit, including on replay.
export const pullRequest = (cwd, branch, head, { title, body, draft }) =>
  Effect.gen(function* () {
    const pages = yield* queryPulls(cwd, LIST, `branch=${branch}`, "--paginate", "--slurp");
    const target = pages[0].data.repository;
    const base = target.defaultBranchRef.name;
    const text = ["--title", title.slice(0, 200), "--body", fit(body(target.url), BODY_LIMIT)];
    const list = pages.flatMap((page) => page.data.repository.pullRequests.nodes);
    const open = list.find((p) => matches(p, target, branch));
    if (!open) return yield* gh(cwd, "pr", "create", "--head", branch, "--base", base, "--draft", ...text);
    if (open.headRefOid !== head) return yield* mismatch(open.url, branch, head);
    if (draft && !open.isDraft) return yield* Effect.fail(new Error(`${open.url} is already ready for review`));
    if (open.title !== text[1] || open.body !== text[3]) yield* gh(cwd, "pr", "edit", open.url, ...text);
    return open.url;
  });

const publication = (run) => T3.store.entry(`pulls/${run}`, S.Array(S.Struct({
  url: S.String, head: S.String, changed: S.Boolean,
})));
export const forgetPulls = (run) => publication(run).delete;
const viewPull = (path, url) => json(path, "pr", "view", url, "--json", "state,isDraft,headRefOid");
export const cancelledPulls = (root, run) => Effect.gen(function* () {
  const lines = [];
  for (const { url, head } of Option.getOrNull(yield* publication(run).get) ?? []) {
    const p = yield* Effect.orElseSucceed(viewPull(root, url), () => null);
    const state = !p ? "state unavailable" : `${p.state === "OPEN" ? (p.isDraft ? "draft" : "ready") : p.state} at ${p.headRefOid}`;
    lines.push(`${url} — ${state}${p?.headRefOid === head ? "" : ` (expected ${head})`}`);
  }
  return lines.length ? `\n\n## Pull requests at cancellation\n\n${bullets(lines)}` : "";
});

// GitHub has no transaction across repositories. Revalidate the whole set on both
// sides of the writes, and each head immediately before its own transition.
export const setPulls = (run, branch, pulls, backToDraft) =>
  Effect.gen(function* () {
    if (!pulls.length) return;
    const entry = publication(run);
    const prior = Option.getOrNull(yield* entry.get) ?? [];
    const tracked = pulls.map(({ head, url }) => ({
      head, url, changed: prior.some((p) => p.url === url && p.head === head && p.changed),
    }));
    yield* entry.set(tracked);
    const read = ({ path, head, url }) => Effect.gen(function* () {
      const { data: { repository: target, resource: open } } = yield* queryPulls(path, VIEW, `url=${url}`);
      if (!target || open?.url !== url || !matches(open, target, branch) || open.headRefOid !== head)
        return yield* mismatch(url, branch, head);
      return open;
    });
    const draft = Boolean(backToDraft);
    const closes = `Closes ${backToDraft}.`;
    for (const pull of pulls) yield* read(pull);
    for (const [i, pull] of pulls.entries()) {
      const { path, url } = pull;
      let open = yield* read(pull);
      if (open.isDraft !== draft && (!draft || tracked[i].changed)) {
        yield* gh(path, "pr", "ready", url, ...(draft ? ["--undo"] : []));
        tracked[i].changed = !draft;
        yield* entry.set(tracked);
        if (draft && open.body.includes(closes)) open = yield* read(pull);
      }
      if (draft && open.body.includes(closes))
        yield* gh(path, "pr", "edit", url, "--body", open.body.replaceAll(closes, `Part of ${backToDraft}.`));
    }
    for (const pull of pulls) {
      const after = yield* read(pull);
      if (draft && !after.isDraft)
        return yield* Effect.fail(new Error(`${pull.url} is still ready. Check its head and return it to draft before resuming.`));
      if (after.isDraft !== draft || (draft && after.body.includes(closes))) return yield* mismatch(pull.url, branch, pull.head);
    }
  });

// A repository without a pull request cannot tie two others into a cycle.
export const mergeOrder = (names, seams) => {
  // Mutual reachability partitions the plan into groups. Keep plan order inside
  // each group, and wait for every provider outside it before landing any member.
  const providers = new Map(names.map((name) => [name, new Set()]));
  for (const { provider, consumers } of seams)
    if (providers.has(provider)) for (const consumer of consumers) providers.get(consumer)?.add(provider);
  for (const via of names)
    for (const deps of providers.values())
      if (deps.has(via)) for (const dep of providers.get(via)) deps.add(dep);
  const order = [];
  const waiting = new Set(names);
  while (waiting.size) {
    const free = [...waiting].filter((name) =>
      [...providers.get(name)].every((dep) => !waiting.has(dep) || providers.get(dep).has(name)));
    for (const name of free) {
      if (!waiting.has(name)) continue;
      for (const peer of free)
        if ((name === peer || providers.get(name).has(peer)) && waiting.delete(peer)) order.push(peer);
    }
  }
  return order;
};
