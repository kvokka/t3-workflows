// The program's branches and the worktrees its milestones are built in (program.mjs).
import { prepareWorktree, readConfig } from "./epic-repos.mjs";
import { checkProjects, loopOnly } from "./project.mjs";
import { changesIn, exec, git, hasBranch } from "./shell.mjs";

// What is uncommitted in `path`, on the branch `on`, in a stash named after it, where `leftOf` of lib/program-left.mjs
// finds it. Added first: git stashes no conflict a stopped session left open.
export const shelve = (path, on) =>
  Effect.gen(function* () {
    if (!(yield* changesIn(path))) return;
    yield* git(path, "add", "--all");
    yield* git(path, "stash", "push", "--message", `left on ${on}`);
  });
// A kept folder back on the program's branch. What a milestone left there uncommitted is that milestone's: it goes to
// a stash, not into the next one.
export const home = (path, branch, builds) =>
  Effect.gen(function* () {
    const on = yield* git(path, "rev-parse", "--abbrev-ref", "HEAD");
    if (on === branch) {
      if (yield* changesIn(path)) return yield* Effect.fail(new Error(`Uncommitted changes on ${branch} in ${path}`));
      return;
    }
    if (!builds.includes(on))
      return yield* Effect.fail(new Error(`Unexpected branch ${on} in ${path}, expected ${branch} or its build`));
    yield* shelve(path, on);
    yield* git(path, "switch", "--no-overwrite-ignore", branch);
  });

// The branches `names` that only GitHub holds, in the repository `path` too, and its worktrees that are gone from the
// disk forgotten: what goes on may run in a new T3, or beside a new clone.
export const recover = (path, names) =>
  Effect.gen(function* () {
    yield* git(path, "worktree", "prune");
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

// The program's branch in the root and in every repository of epic.json, and a worktree of it in each: the root's is
// where the architect keeps the roadmap, and every milestone is built in them, on its own branch, so one folder
// per repository holds the builds of the whole program. All of it is made once and found again by the runs after.
// A root without epic.json, or whose epic.json names no repository but the root itself, is the whole product: no
// epic plans across repositories there, and a review loop of the root builds each milestone (`loop`).
export const setupOf = (root, branch, base, id, builds = []) =>
  Effect.gen(function* () {
    const config = yield* readConfig(root, false, (yield* hasBranch(root, branch)) ? branch : base);
    const repos = Object.fromEntries(Object.entries(config.repos).map(([name, repo]) => [name, repo.path]));
    const places = {};
    for (const [name, path] of Object.entries({ ...repos, root })) {
      places[name] = yield* prepareWorktree(path, branch, base, undefined, { id });
      yield* home(places[name], branch, builds);
    }
    yield* Effect.tryPromise({ try: () => checkProjects(places.root, places), catch: (cause) => cause });
    return {
      worktree: places.root,
      roadmap: config.roadmap,
      repos,
      places,
      loop: loopOnly(repos),
    };
  });
