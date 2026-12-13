// A milestone is recoverable only once each accepted commit is on the program branch in its own origin.
import { pushCommit, rootFirst } from "./github.mjs";
import { madeFor, worktreePath } from "./epic-repos.mjs";
import { claim, verifyTree, worktrees } from "./ownership.mjs";
import { changesIn, exec, git, hasBranch } from "./shell.mjs";

// Fetch attempt tips together. Create missing local branches without moving existing ones.
export const recover = (path, names) =>
  Effect.gen(function* () {
    const tips = new Map();
    if (!names.length || (yield* exec("git", ["remote", "get-url", "origin"], path)).code !== 0) return tips;
    // A missing exact ref would fail the whole fetch. Prefix patterns allow missing attempts.
    // Trust only exact destinations reported by this fetch, including up-to-date refs.
    const refs = new Map(names.map((name) => [`refs/remotes/origin/${name}`, name]));
    const specs = [...refs].map(([ref, name]) => `refs/heads/${name}*:${ref}*`);
    const fetched = yield* exec("git", ["fetch", "--porcelain", "--verbose", "--no-tags", "--no-prune",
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

export const ancestor = (path, from, to) =>
  Effect.gen(function* () {
    const result = yield* exec("git", ["merge-base", "--is-ancestor", from, to], path);
    if (result.code > 1) return yield* Effect.fail(new Error(`Cannot check ${from} in ${path}: ${result.out.trim()}`));
    return result.code === 0;
  });

// Use the advertised object even in a single-branch clone. Neither a tracking ref nor FETCH_HEAD
// (which a concurrent fetch can change) says what origin holds.
export const remoteTip = (path, branch) =>
  Effect.gen(function* () {
    const ref = `refs/heads/${branch}`;
    const there = yield* exec("git", ["ls-remote", "--exit-code", "origin", ref], path);
    if (there.code === 2) return null;
    if (there.code !== 0) return yield* Effect.fail(new Error(`git ls-remote origin ${ref} in ${path} exited ${there.code}`));
    const tip = there.stdout.split("\t")[0];
    if ((yield* exec("git", ["cat-file", "-e", `${tip}^{commit}`], path)).code !== 0)
      yield* git(path, "fetch", "--no-tags", "--no-write-fetch-head", "origin", ref);
    return tip;
  });

// A paused publication may find earlier pushes already on origin, even under newer commits.
// Push only the accepted SHA. A normal push refuses divergence and concurrent unrelated changes.
export const publishHeads = (branch, repos) =>
  Effect.gen(function* () {
    if (!repos.some((r) => r.repo === "root") || repos.some((r) => !/^[0-9a-f]{40}$/.test(r.head)))
      return yield* Effect.fail(new Error(`Cannot publish ${branch} without the accepted commits`));
    for (const { path, head } of rootFirst(repos)) {
      const tip = yield* remoteTip(path, branch);
      if (!tip || !(yield* ancestor(path, head, tip)))
        yield* pushCommit(path, branch, head);
    }
  });

// Select a revision without creating or moving a branch until the whole map passes.
export const planSync = (path, branch, self, issue) =>
  Effect.gen(function* () {
    const local = (yield* hasBranch(path, branch)) ? yield* git(path, "rev-parse", `refs/heads/${branch}`) : null;
    if (!issue && (yield* exec("git", ["remote", "get-url", "origin"], path)).code !== 0)
      return { head: local };
    const tip = yield* remoteTip(path, branch);
    if (!tip || (!issue && local)) return { head: local, tip };
    if (!local) return { head: tip, tip, write: git(path, "branch", branch, tip) };
    if (yield* ancestor(path, tip, local)) return { head: local, tip };
    if (!(yield* ancestor(path, local, tip)))
      return yield* Effect.fail(new Error(`${branch} in ${path} diverged from origin (${tip})`));
    return { head: tip, tip, write: advance(path, branch, self, tip, local) };
  });

// Never move a branch under another checkout or switch the owner's checkout.
const advance = (path, branch, self, tip, local) =>
  Effect.gen(function* () {
    const ref = `refs/heads/${branch}`;
    const tree = (yield* worktrees(path)).find((entry) => entry.branch === branch);
    if (!tree) yield* git(path, "update-ref", ref, tip, local);
    else {
      const cwd = worktreePath(path, branch);
      if (tree.path !== cwd)
        return yield* Effect.fail(new Error(`Cannot fast-forward ${branch} in ${path}: check its worktree`));
      yield* verifyTree(path, cwd);
      yield* claim(cwd, { id: self });
      if (!(yield* madeFor(cwd, branch)) || (yield* git(cwd, "branch", "--show-current")) !== branch ||
          (yield* git(cwd, "rev-parse", "HEAD")) !== local || (yield* changesIn(cwd)))
        return yield* Effect.fail(new Error(`Cannot fast-forward ${branch} in ${path}: check its worktree`));
      yield* git(cwd, "merge", "--no-overwrite-ignore", "--ff-only", tip);
    }
  });

export const verifyHeads = (branch, repos, origins) =>
  Effect.gen(function* () {
    for (const { repo, path, head } of repos) {
      const tip = origins ? origins.get(repo) : yield* remoteTip(path, branch);
      if (!tip || !(yield* ancestor(path, head, tip)) || !(yield* ancestor(path, head, `refs/heads/${branch}`)))
        return yield* Effect.fail(new Error(`${repo}: ${head} must be reachable on both ${branch} and origin/${branch}`));
    }
  });
