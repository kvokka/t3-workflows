// The program's branches and the worktrees its milestones are built in (program.mjs).
import { prepareWorktree, readConfig } from "./epic-repos.mjs";
import { checkProjects } from "./project.mjs";
import { exec, git, hasBranch } from "./shell.mjs";

// What is uncommitted in `path`, on the branch `on`, in a stash named after it, where `leftOf` of lib/program-left.mjs
// finds it. Added first: git stashes no conflict a stopped session left open.
export const shelve = (path, on) =>
  Effect.gen(function* () {
    if ((yield* git(path, "status", "--porcelain")) === "") return;
    yield* git(path, "add", "--all");
    yield* git(path, "stash", "push", "--message", `left on ${on}`);
  });
// A kept folder back on the program's branch. What a milestone left there uncommitted is that milestone's: it goes to
// a stash, not into the next one.
export const home = (path, branch) =>
  Effect.gen(function* () {
    const on = yield* git(path, "rev-parse", "--abbrev-ref", "HEAD");
    if (on === branch) return;
    yield* shelve(path, on);
    yield* git(path, "switch", branch);
  });

// The branches `names` that only GitHub holds, in the repository `path` too, and its worktrees that are gone from the
// disk forgotten: what goes on may run in a new T3, or beside a new clone.
export const recover = (path, names) =>
  Effect.gen(function* () {
    yield* git(path, "worktree", "prune");
    if ((yield* exec("git", ["remote", "get-url", "origin"], path)).code !== 0) return;
    for (const name of names) {
      if (yield* hasBranch(path, name)) continue;
      const there = yield* exec("git", ["ls-remote", "--exit-code", "origin", `refs/heads/${name}`], path);
      // 2: GitHub has no such branch. Any other failure is no answer: the work may be there.
      if (there.code === 2) continue;
      if (there.code !== 0) return yield* Effect.fail(new Error(`git ls-remote in ${path}: ${there.out.trim()}`));
      yield* git(path, "fetch", "origin", `refs/heads/${name}:refs/heads/${name}`);
    }
  });

// The program's branch in the root and in every repository of epic.json, and a worktree of it in each: the root's is
// where the architect keeps the roadmap, and every milestone is built in them, on its own branch, so one folder
// per repository holds the builds of the whole program. All of it is made once and found again by the runs after.
// A root without epic.json, or whose epic.json names no repository but the root itself, is the whole product: no
// epic plans across repositories there, and a review loop of the root builds each milestone (`loop`).
export const setupOf = (root, branch, base) =>
  Effect.gen(function* () {
    const config = yield* readConfig(root, false, (yield* hasBranch(root, branch)) ? branch : base);
    const repos = Object.fromEntries(Object.entries(config.repos).map(([name, repo]) => [name, repo.path]));
    const alone = Object.keys(repos).every((name) => name === "root");
    const places = {};
    for (const [name, path] of Object.entries({ ...repos, root })) {
      places[name] = yield* prepareWorktree(path, branch, base);
      yield* home(places[name], branch);
    }
    yield* Effect.tryPromise({ try: () => checkProjects(places.root, places), catch: (cause) => cause });
    return {
      worktree: places.root,
      roadmap: config.roadmap,
      repos,
      places,
      loop: alone,
    };
  });
