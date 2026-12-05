// GitHub through the `gh` CLI, for the workflows that report to issues and open pull requests: the engine's own
// `issues` and `pullRequests` know no sub-issues. `gh` takes its repository from the folder it runs in, so every call
// names a checkout or a worktree of the repository it is about.
// Every function here is the body of a step, and a step may run twice. So each one first looks for what it would make
// (an issue or a comment by the marker in its body, a pull request by its branch, a relation by reading it) and makes
// only what is missing.
// T3 reads an imported file once: a change here needs a restart of the server.
import { exec, git } from "./shell.mjs";

const S = Schema;
const LIMIT = 60_000; // GitHub refuses a body over 65536 characters

const gh = (cwd, ...args) =>
  Effect.flatMap(exec("gh", args, cwd), (r) =>
    r.code === 0 ? Effect.succeed(r.stdout.trim()) : Effect.fail(new Error(`gh ${args.slice(0, 2).join(" ")}: ${r.out.trim()}`)),
  );
const json = (cwd, ...args) => Effect.map(gh(cwd, ...args), JSON.parse);
// What marks an issue or a comment as made by a run: an HTML comment, which GitHub does not show.
export const marker = (...parts) => `<!-- t3 ${parts.join(" ")} -->`;
const marked = (body, mark) => `${body.slice(0, LIMIT)}\n\n${mark}`;

export const Issue = S.Struct({ url: S.String, title: S.String, body: S.String });
export const readIssue = (cwd, url) => json(cwd, "issue", "view", url, "--json", "url,title,body");

// A comment on an issue, one per marker; its address.
export const comment = (cwd, issue, mark, body) =>
  Effect.gen(function* () {
    const found = (yield* json(cwd, "issue", "view", issue, "--json", "comments")).comments.find((c) => c.body.includes(mark));
    return found ? found.url : yield* gh(cwd, "issue", "comment", issue, "--body", marked(body, mark));
  });

// A question that stops the run `runId`, `spec` of its `ask` named `name`, on its issue as well: GitHub tells the owner
// of it, who answers it in T3. Its address.
export const question = (cwd, issue, runId, name, spec) =>
  comment(
    cwd,
    issue,
    marker("ask", runId, name),
    `## ${spec.title}\n\nThe run ${runId} waits for the owner.\n\n${spec.data.question}\n\n` +
      `Answer it in T3, or \`t3 workflow signal --run ${runId} --wait ${name} '{"choice":"<choice>","reason":"<text>"}'\` ` +
      `with the choice ${spec.choices.map((c) => `\`${c.value}\``).join(", ")}. A comment here does not answer it.`,
  );

// An issue of the repository of `cwd` under `parent`, an issue of any repository of the organization; one per marker;
// its address.
export const subIssue = (cwd, parent, mark, title, body) =>
  Effect.gen(function* () {
    // shortcut: a repeat finds the issue among the 100 newest of the repository; search for the marker once a step
    // may repeat later than that.
    const listed = yield* json(cwd, "issue", "list", "--state", "all", "--limit", "100", "--json", "url,body");
    const url =
      listed.find((i) => i.body.includes(mark))?.url ??
      (yield* gh(cwd, "issue", "create", "--title", title.slice(0, 200), "--body", marked(body, mark)));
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
export const close = (cwd, issue, mark, body, reason = "completed") =>
  Effect.gen(function* () {
    const said = yield* comment(cwd, issue, mark, body);
    yield* gh(cwd, "issue", "close", issue, "--reason", reason);
    return said;
  });

// `branch` on GitHub, when it has commits beyond `base`; whether it has.
// shortcut: the remote is `origin`; take the address from gh once a checkout names its GitHub remote otherwise.
export const push = (cwd, branch, base) =>
  Effect.gen(function* () {
    if ((yield* git(cwd, "rev-list", "--count", `${base}..${branch}`)) === "0") return false;
    yield* git(cwd, "push", "origin", `refs/heads/${branch}:refs/heads/${branch}`);
    return true;
  });

// The open pull request of `branch` into the repository's default branch, opened or brought up to date; its address.
export const pullRequest = (cwd, branch, { title, body, draft }) =>
  Effect.gen(function* () {
    const text = [title.slice(0, 200), body.slice(0, LIMIT)];
    const [open] = yield* json(cwd, "pr", "list", "--head", branch, "--state", "open", "--json", "url,isDraft");
    if (!open) return yield* gh(cwd, "pr", "create", "--head", branch, "--title", text[0], "--body", text[1], ...(draft ? ["--draft"] : []));
    yield* gh(cwd, "pr", "edit", open.url, "--title", text[0], "--body", text[1]);
    if (open.isDraft !== draft) yield* gh(cwd, "pr", "ready", open.url, ...(draft ? ["--undo"] : []));
    return open.url;
  });

// The repositories in the order to merge them: one that serves a seam before those that use it.
export const mergeOrder = (names, seams) => {
  const order = [];
  while (order.length < names.length) {
    const rest = names.filter((name) => !order.includes(name));
    const free = rest.filter((name) => !seams.some((s) => s.consumers.includes(name) && s.provider !== name && rest.includes(s.provider)));
    order.push(...(free.length > 0 ? free : rest)); // repositories that serve each other stay as listed
  }
  return order;
};
