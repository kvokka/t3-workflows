// The program's branches and the worktrees its milestones are built in (program.mjs).
import { comment, marker, ownComments } from "./github.mjs";
import { commitOf, prepareWorktree, readConfig } from "./epic-repos.mjs";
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

// Record the starting commits before creating any branch. A new clone can recover
// them even when the owner has moved the named base or switched the main checkout.
const ledger = (branch) => T3.store.entry(`${branch}/bases`, Schema.Record(Schema.String, Schema.String));
export const basesOf = (root, branch, issue) => Effect.gen(function* () {
  if (!issue) return Option.getOrNull(yield* ledger(branch).get) ?? {};
  const bases = Object.create(null);
  for (const body of yield* ownComments(root, issue)) {
    const match = /<!-- t3 program ([^ ]+) bases (.+) -->$/.exec(body.trimEnd());
    if (!match || `program/${match[1]}` !== branch) continue;
    for (const pair of match[2].split(" ")) {
      const entry = /^([\w-]+)=([0-9a-f]{40})$/.exec(pair);
      if (!entry || (Object.hasOwn(bases, entry[1]) && bases[entry[1]] !== entry[2]))
        return yield* Effect.fail(new Error(`Invalid or conflicting starting commits for ${branch} on ${issue}`));
      bases[entry[1]] = entry[2];
    }
  }
  return bases;
});

// The program's branch in the root and in every repository of epic.json, and a worktree of it in each: the root's is
// where the architect keeps the roadmap, and every milestone is built in them, on its own branch, so one folder
// per repository holds the builds of the whole program. All of it is made once and found again by the runs after.
// A root without epic.json, or whose epic.json names no repository but the root itself, is the whole product: no
// epic plans across repositories there, and a review loop of the root builds each milestone (`loop`).
export const setupOf = (root, branch, base, id, issue) =>
  Effect.gen(function* () {
    const bases = yield* basesOf(root, branch, issue);
    const config = yield* readConfig(root, false, (yield* hasBranch(root, branch)) ? branch : bases.root ?? base);
    const repos = Object.fromEntries(Object.entries(config.repos).map(([name, repo]) => [name, repo.path]));
    const alone = Object.keys(repos).every((name) => name === "root");
    const paths = Object.entries({ ...repos, root });
    const added = [];
    for (const [name, path] of paths) {
      if (!Object.hasOwn(bases, name)) {
        if (yield* hasBranch(path, branch))
          return yield* Effect.fail(new Error(`Missing starting commit for existing ${branch} in ${path}`));
        bases[name] = name === "root" ? config.commit : yield* commitOf(path, base ?? "HEAD");
        added.push(`${name}=${bases[name]}`);
      } else if (yield* hasBranch(path, branch)) {
        yield* git(path, "merge-base", "--is-ancestor", bases[name], `refs/heads/${branch}`);
      }
    }
    if (added.length) {
      if (issue) yield* comment(root, issue, marker(...branch.split("/"), "bases", ...added),
        `Starting commits for \`${branch}\`\n\n${added.map((pair) => "- " + pair).join("\n")}`);
      else yield* ledger(branch).set(bases);
    }
    const places = {};
    for (const [name, path] of paths) {
      places[name] = yield* prepareWorktree(path, branch, bases[name], undefined, { id });
      yield* home(places[name], branch);
    }
    yield* Effect.tryPromise({ try: () => checkProjects(places.root, places), catch: (cause) => cause });
    return {
      worktree: places.root,
      roadmap: config.roadmap,
      repos,
      places,
      bases,
      loop: alone,
    };
  });
