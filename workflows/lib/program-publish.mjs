// A milestone is recoverable only once each accepted commit is on the program branch in its own origin.
import { pushCommit, rootFirst } from "./github.mjs";
import { madeFor, worktreePath } from "./epic-repos.mjs";
import { ancestor, claim, onBranch, verifyTree, worktrees } from "./ownership.mjs";
import { tipOf } from "./project-revisions.mjs";
import { exec, git, hasBranch, tree } from "./shell.mjs";

// Fetch attempt tips together. Create missing local branches without moving existing ones.
export const recover = (path, names) =>
  Effect.gen(function* () {
    const tips = new Map();
    if (!names.length || (yield* exec("git", ["remote", "get-url", "origin"], path)).code !== 0) return tips;
    // A missing exact ref would fail the whole fetch. Prefix patterns allow missing attempts.
    // Trust only exact destinations reported by this fetch, including up-to-date refs.
    const refs = new Map(names.map((name) => [`refs/remotes/origin/${name}`, name]));
    const specs = [...refs].map(([ref, name]) => `refs/heads/${name}*:${ref}*`);
    const fetched = yield* exec("git", ["fetch", "--porcelain", "--verbose", "--no-tags", "--no-prune", "--no-auto-maintenance",
      "--no-write-fetch-head", "--refmap=", "origin", ...specs], path);
    if (fetched.code) return yield* Effect.fail(new Error(`git fetch origin in ${path}: ${fetched.out.trim()}`));
    for (const line of fetched.stdout.trimEnd().split("\n")) {
      const [, sha, ref] = line.slice(2).split(" ");
      if (refs.has(ref)) tips.set(refs.get(ref), sha);
    }
    for (const [name, tip] of tips)
      if (!(yield* hasBranch(path, name))) yield* git(path, "branch", name, tip);
    return tips;
  });

export const remoteTip = (path, branch) =>
  Effect.tryPromise({ try: () => tipOf(path, branch), catch: (cause) => cause });

// A paused publication may find earlier pushes already on origin, even under newer commits.
// Push only the accepted SHA. A normal push refuses divergence and concurrent unrelated changes.
export const publishHeads = (branch, repos, places) =>
  Effect.gen(function* () {
    if (!repos.some((r) => r.repo === "root") || repos.some((r) => !/^[0-9a-f]{40}$/.test(r.head)))
      return yield* Effect.fail(new Error(`Cannot publish ${branch} without the accepted commits`));
    for (const { repo, path, head } of rootFirst(repos)) {
      const tip = yield* remoteTip(path, branch);
      if (!tip || !(yield* ancestor(path, head, tip))) {
        yield* onBranch({ project: path, worktree: places[repo], branch, clean: true }, head);
        yield* pushCommit(path, branch, head);
      }
    }
  });

// Only apply a validated plan. The local update must still find the ref it
// inspected, and the advertised commit can change while GitHub history is read.
export const syncProgram = (branch, self, { path, local, tip }) =>
  Effect.gen(function* () {
    if ((yield* remoteTip(path, branch)) !== tip)
      return yield* Effect.fail(new Error(`origin/${branch} changed during recovery in ${path}. Retry recovery.`));
    if (!local) yield* git(path, "branch", branch, tip);
    else yield* advance(path, branch, self, tip, local);
  });

// Never move a branch under another checkout or switch the owner's checkout.
const advance = (path, branch, self, tip, local) =>
  Effect.gen(function* () {
    const ref = `refs/heads/${branch}`;
    const checkout = (yield* worktrees(path)).find((entry) => entry.branch === branch);
    if (!checkout) yield* git(path, "update-ref", ref, tip, local);
    else {
      const cwd = yield* worktreePath(path, branch);
      yield* verifyTree(path, checkout.path);
      if (checkout.path !== cwd)
        return yield* Effect.fail(new Error(`Cannot fast-forward ${branch} in ${path}: check its worktree`));
      yield* claim(cwd, { id: self });
      const owned = yield* madeFor(cwd, branch);
      const current = yield* tree(cwd);
      if (!owned || current.branch !== branch || current.head !== local || current.dirty)
        return yield* Effect.fail(new Error(`Cannot fast-forward ${branch} in ${path}: check its worktree`));
      yield* git(cwd, "merge", "--no-overwrite-ignore", "--ff-only", tip);
    }
  });

export const verifyHeads = (branch, repos, projects) =>
  Effect.gen(function* () {
    for (const { repo, path, head } of repos) {
      const source = projects?.[repo];
      const tip = projects ? source?.tip : yield* remoteTip(path, branch);
      const cwd = source?.path ?? path;
      const local = source?.base ?? `refs/heads/${branch}`;
      if (!tip || !(yield* ancestor(cwd, head, tip)) || (local !== tip && !(yield* ancestor(cwd, head, local))))
        return yield* Effect.fail(new Error(`${repo}: ${head} must be reachable on both ${branch} and origin/${branch}`));
    }
  });
