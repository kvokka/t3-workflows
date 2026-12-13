// A milestone is recoverable only once each accepted commit is on the program branch in its own origin.
import { worktreePath } from "./epic-repos.mjs";
import { claim, verifyTree } from "./ownership.mjs";
import { changesIn, exec, git, hasBranch } from "./shell.mjs";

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
    for (const { path, head } of repos) {
      const tip = yield* remoteTip(path, branch);
      if (!tip || !(yield* ancestor(path, head, tip)))
        yield* git(path, "push", "--no-follow-tags", "origin", `${head}:refs/heads/${branch}`);
    }
  });

// Reconcile only by fast-forward. Never move a branch under another checkout or switch the
// owner's checkout. A program can have local work after the last published milestone.
export const syncProgram = (path, branch, self) =>
  Effect.gen(function* () {
    yield* git(path, "worktree", "prune");
    const tip = yield* remoteTip(path, branch);
    if (!tip) return null;
    if (!(yield* hasBranch(path, branch))) {
      yield* git(path, "branch", branch, tip);
      return tip;
    }
    const ref = `refs/heads/${branch}`;
    const local = yield* git(path, "rev-parse", ref);
    if (yield* ancestor(path, tip, local)) return tip;
    if (!(yield* ancestor(path, local, tip)))
      return yield* Effect.fail(new Error(`${branch} in ${path} diverged from origin (${tip})`));
    const tree = (yield* git(path, "worktree", "list", "--porcelain", "-z")).split("\0\0")
      .find((entry) => entry.split("\0").includes(`branch ${ref}`));
    if (!tree) yield* git(path, "update-ref", ref, tip, local);
    else {
      const cwd = worktreePath(path, branch);
      if (!tree.startsWith(`worktree ${cwd}\0`))
        return yield* Effect.fail(new Error(`Cannot fast-forward ${branch} in ${path}: check its worktree`));
      yield* verifyTree(path, cwd);
      yield* claim(cwd, { id: self });
      if ((yield* git(cwd, "branch", "--show-current")) !== branch || (yield* changesIn(cwd)))
        return yield* Effect.fail(new Error(`Cannot fast-forward ${branch} in ${path}: check its worktree`));
      yield* git(cwd, "merge", "--no-overwrite-ignore", "--ff-only", tip);
    }
    return tip;
  });

export const verifyHeads = (branch, repos, origins) =>
  Effect.gen(function* () {
    for (const { repo, path, head } of repos) {
      const tip = origins ? origins.get(repo) : yield* remoteTip(path, branch);
      if (!tip || !(yield* ancestor(path, head, tip)) || !(yield* ancestor(path, head, `refs/heads/${branch}`)))
        return yield* Effect.fail(new Error(`${repo}: ${head} must be reachable on both ${branch} and origin/${branch}`));
    }
  });
