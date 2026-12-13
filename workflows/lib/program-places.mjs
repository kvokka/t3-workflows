// The program's branches and the worktrees its milestones are built in (program.mjs).
import { commitOf, prepareWorktree, readConfig } from "./epic-repos.mjs";
import { leftOf } from "./program-left.mjs";
import { remoteTip } from "./program-publish.mjs";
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
      const tip = yield* remoteTip(path, name);
      if (tip) yield* git(path, "branch", name, tip);
    }
  });

const sourceOf = (path, branch, base) => Effect.map(hasBranch(path, branch),
  (exists) => exists ? `refs/heads/${branch}` : base ?? "HEAD");

export const programMap = (root, branch, base) => Effect.gen(function* () {
  const { commit, roadmap, repos } = yield* readConfig(root, false, yield* sourceOf(root, branch, base));
  return { commit, roadmap, repos: Object.fromEntries(Object.entries(repos).map(([name, repo]) => [name, repo.path])) };
});

export const programHead = (path, branch, base) =>
  Effect.flatMap(sourceOf(path, branch, base), (source) => commitOf(path, source));

// The program's branch in the root and in every repository of epic.json, and a worktree of it in each: the root's is
// where the architect keeps the roadmap, and every milestone is built in them, on its own branch, so one folder
// per repository holds the builds of the whole program. All of it is made once and found again by the runs after.
// A root without epic.json, or whose epic.json names no repository but the root itself, is the whole product: no
// epic plans across repositories there, and a review loop of the root builds each milestone (`loop`).
export const setupOf = (root, branch, base, id, resume) =>
  Effect.gen(function* () {
    const { repos, roadmap } = resume ?? (yield* programMap(root, branch, base));
    // A journalled history read can precede a long pause. Check every synchronized
    // revision before preparing a checkout, including the one that supplied the map.
    const paths = Object.entries({ ...repos, root });
    if (resume) {
      for (const [name, path] of paths)
        if ((yield* programHead(path, branch, base)) !== resume.heads[name])
          return yield* Effect.fail(new Error(`${name} changed during recovery. Start a new run to read the program history again.`));
    }
    const places = {};
    for (const [name, path] of paths) {
      places[name] = yield* prepareWorktree(path, branch, base, undefined, { id });
      yield* home(places[name], branch);
      if (resume && (yield* git(places[name], "rev-parse", "HEAD")) !== resume.heads[name])
        return yield* Effect.fail(new Error(`${name} changed during worktree setup. Start a new run to read the program history again.`));
    }
    yield* Effect.tryPromise({ try: () => checkProjects(places.root, places), catch: (cause) => cause });
    return {
      worktree: places.root,
      roadmap,
      // Only now have the stopped sessions' uncommitted changes reached their stashes.
      left: resume?.builds ? yield* leftOf(places, branch, resume.builds) : null,
      repos,
      places,
      loop: paths.length === 1,
    };
  });
