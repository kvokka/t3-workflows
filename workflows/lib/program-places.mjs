// The program's branches and the worktrees its milestones are built in (program.mjs).
import { prepareWorktree, readConfig, resolveCommit } from "./epic-repos.mjs";
import { branchOf } from "./program-keys.mjs";
import { leftOf } from "./program-left.mjs";
import { checkProjects, loopOnly } from "./project.mjs";
import { LOOP, changesIn, git, hasBranch } from "./shell.mjs";
import { comment, marker, ownComments } from "./github.mjs";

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

const sourceOf = (path, branch, base) => Effect.map(hasBranch(path, branch),
  (exists) => exists ? `refs/heads/${branch}` : base ?? "HEAD");

// A program publishes and verifies every repository it has taken into its ledger.
export const checkMembers = (members, repos) => {
  const missing = Object.keys(members).filter((name) => name !== "root" && !Object.hasOwn(repos, name));
  return missing.length
    ? Effect.fail(new Error(`Restore ${missing.join(", ")} in epic.json. A program cannot remove or rename its repositories.`))
    : Effect.void;
};

export const checkMap = (root, head, setup) => Effect.gen(function* () {
  const { repos } = yield* readConfig(root, false, head);
  yield* checkMembers(setup.places, repos);
  for (const [name, path] of Object.entries(setup.repos ?? {}))
    if (name !== "root" && path !== repos[name].path)
      return yield* Effect.fail(new Error(`Restore the path for ${name} in epic.json. Expected ${path}.`));
});

export const programMap = (root, branch, base) => Effect.gen(function* () {
  const { commit, roadmap, repos } = yield* readConfig(root, false, yield* sourceOf(root, branch, base));
  return { commit, roadmap, repos: Object.fromEntries(Object.entries(repos).map(([name, repo]) => [name, repo.path])) };
});

export const programHead = (path, branch, base) =>
  Effect.flatMap(sourceOf(path, branch, base), (source) => resolveCommit(path, source));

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
export const setupOf = (root, branch, base, id, resume, issue) =>
  Effect.gen(function* () {
    const bases = yield* basesOf(root, branch, issue);
    const { repos, roadmap, commit } = resume ?? (yield* programMap(root, branch, bases.root ?? base));
    // A journalled history read can precede a long pause. Check every synchronized
    // revision before preparing a checkout, including the one that supplied the map.
    const paths = Object.entries({ ...repos, root });
    if (resume) {
      for (const [name, path] of paths)
        if ((yield* programHead(path, branch, bases[name] ?? base)) !== resume.heads[name])
          return yield* Effect.fail(new Error(`${name} changed during recovery. Start a new run to read the program history again.`));
    }
    yield* checkMembers(bases, repos);
    const added = [];
    for (const [name, path] of paths) {
      if (!Object.hasOwn(bases, name)) {
        if (yield* hasBranch(path, branch))
          return yield* Effect.fail(new Error(`Missing starting commit for existing ${branch} in ${path}`));
        bases[name] = resume ? resume.heads[name] : name === "root" ? commit : yield* resolveCommit(path, base ?? "HEAD");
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
      const builds = resume?.builds?.filter((r) => !r.inferred && (r.workflow !== LOOP || name === "root")) ?? [];
      yield* home(places[name], branch, builds.map(branchOf));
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
      bases,
      loop: loopOnly(repos),
    };
  });
