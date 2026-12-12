// The repositories of an epic or program and their worktrees.
import { mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import { canonical, claim, verifyTree } from "./ownership.mjs";
import { exec, git, hasBranch, runScript, scriptsOf, tree } from "./shell.mjs";
import { projectMap } from "./project.mjs";

const commitOf = (repo, base) => Effect.gen(function* () {
  const ref = yield* exec("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", `${base}^{commit}`], repo);
  if (ref.code === 1) return null;
  if (ref.code !== 0) return yield* Effect.fail(new Error(`git rev-parse in ${repo}: ${ref.out.trim()}`));
  return ref.stdout.trim();
});

// Paths are relative to the main checkout even when a different commit supplies the map.
export const readConfig = (root, required, base = "HEAD") =>
  Effect.gen(function* () {
    const commit = yield* commitOf(root, base);
    if (!commit) return yield* Effect.fail(new Error(`the base "${base}" names no commit in ${root}`));
    const listed = yield* git(root, "ls-tree", "--name-only", commit, "--", "epic.json");
    const source = listed ? yield* git(root, "show", `${commit}:epic.json`) : undefined;
    if (required && source === undefined) return yield* Effect.fail(new Error(`${root} has no readable epic.json`));
    return yield* Effect.tryPromise({ try: () => projectMap(root, source), catch: (cause) => cause });
  });

export const configOf = (root, base) => Effect.map(readConfig(root, true, base), ({ repos }) => ({ repos }));

const setupLock = "T3 worktree setup";

// shortcut: the worktrees go under ~/.t3/worktrees, T3's default; read T3's own folder once T3CODE_HOME is set here.
export const worktreePath = (repo, branch) => join(homedir(), ".t3", "worktrees", basename(repo), branch.replace("/", "-"));

// Returns null when the caller's place is absent from git's worktree list. A new worktree is locked as it is added,
// so even a stop before the first script leaves the setup pending. Only the setup that took this lock releases it.
export const prepareWorktree = (repo, branch, base, place, owner) =>
  Effect.gen(function* () {
    let path;
    if (place !== undefined) {
      path = yield* Effect.catch(canonical(place), (cause) => cause.code === "ENOENT" ? Effect.succeed(null) : Effect.fail(cause));
      if (!path) return null;
    } else {
      const target = worktreePath(repo, branch);
      yield* Effect.promise(() => mkdir(dirname(target), { recursive: true }));
      path = join(yield* canonical(dirname(target)), basename(target));
    }
    const listed = (yield* git(repo, "worktree", "list", "--porcelain", "-z")).split("\0\0")
      .find((entry) => entry.startsWith(`worktree ${path}\0`));
    if (place !== undefined && !listed) return null;
    if (listed) yield* verifyTree(repo, path);
    yield* claim(path, owner);
    if (place && (yield* tree(path)).dirty)
      return yield* Effect.fail(new Error(`${path} has uncommitted changes: commit or stash them before starting the epic`));
    if (listed && !place && branch.startsWith("epic/") && (yield* git(path, "branch", "--show-current")) !== branch)
      return yield* Effect.fail(new Error(`${path} is not on ${branch}`));
    if (!(yield* hasBranch(repo, branch))) yield* git(repo, "branch", branch, `${base ?? "HEAD"}^{commit}`);
    if (!listed) yield* git(repo, "worktree", "add", "--lock", "--reason", setupLock, path, branch);
    if (!listed || listed.split("\0").includes(`locked ${setupLock}`)) {
      for (const script of (yield* scriptsOf(path)).filter((s) => s.runOnWorktreeCreate)) {
        const ran = yield* runScript(script.command, path);
        if (ran.code !== 0)
          return yield* Effect.fail(new Error(`${script.name} in ${path} exited ${ran.code}: ${ran.out.slice(-2000)}`));
      }
      yield* git(repo, "worktree", "unlock", path);
    }
    if (place && (yield* git(path, "rev-parse", "--abbrev-ref", "HEAD")) !== branch) yield* git(path, "switch", branch);
    return path;
  });

export const worktreeOf = (repo, branch, base, place, owner) =>
  Effect.gen(function* () {
    let commit;
    if (base !== undefined) {
      commit = yield* commitOf(repo, base);
      if (!commit) return { stop: `the base "${base}" names no commit in ${repo}` };
    }
    const path = yield* prepareWorktree(repo, branch, commit, place, owner);
    if (path === null) return { stop: `${place} is no worktree of ${repo}` };
    // The base is where the branch left the history it started from, also when the step runs again.
    return { path, base: yield* git(path, "merge-base", "HEAD", commit ?? (yield* git(repo, "rev-parse", "HEAD"))) };
  });
