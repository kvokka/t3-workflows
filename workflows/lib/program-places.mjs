// The program's branches and the worktrees its milestones are built in (program.mjs).
import { prepareWorktree, switchTo } from "./epic-repos.mjs";
import { branchOf } from "./program-keys.mjs";
import { leftOf } from "./program-left.mjs";
import { planningOf } from "./plan-changes.mjs";
import { basePair, basesFrom, requireMembers } from "./program-bases.mjs";
import { checkProjects, checkRoadmap, loopOnly, mapAt, selectProjects } from "./project.mjs";
import { LOOP, git, tree } from "./shell.mjs";
import { comment, marker, ownComments } from "./github.mjs";

// Keep unfinished work in a stash named for its branch so leftOf can find it.
// Staging before the stash would replace the original index, including conflict stages.
export const shelve = (path, { branch, dirty }) =>
  Effect.gen(function* () {
    if (!dirty) return;
    if (yield* git(path, "ls-files", "--unmerged"))
      return yield* Effect.fail(new Error(`Resolve the conflicts on ${branch} in ${path} before retrying. Git cannot stash an unmerged index.`));
    yield* git(path, "stash", "push", "--include-untracked", "--message", `left on ${branch}`);
  });
// A kept folder back on the program's branch. What a milestone left there uncommitted is that milestone's: it goes to
// a stash, not into the next one.
export const home = (path, branch, builds) =>
  Effect.gen(function* () {
    const current = yield* tree(path);
    if (current.branch !== branch) {
      if (!builds.includes(current.branch))
        return yield* Effect.fail(new Error(`Unexpected branch ${current.branch} in ${path}, expected ${branch} or its build`));
      yield* shelve(path, current);
    } else if (current.dirty) return yield* Effect.fail(new Error(`Uncommitted changes on ${branch} in ${path}`));
    return yield* switchTo(path, branch, current.branch);
  });

export const checkMap = ({ root, goal }, head, setup) => Effect.tryPromise({
  try: async () => {
    const { repos } = await mapAt(root, false, head, goal);
    requireMembers(setup.places, repos);
    for (const [name, path] of Object.entries(setup.repos ?? {}))
      if (name !== "root" && path !== repos[name].path)
        throw new Error(`Restore the path for ${name} in epic.json. Expected ${path}.`);
  },
  catch: (cause) => cause,
});

const ledger = (branch) => T3.store.entry(`${branch}/bases`,
  Schema.Record(Schema.String, Schema.Struct({ head: Schema.String, path: Schema.String })));

export const sourcesOf = (root, branch, issue, base, options) => Effect.gen(function* () {
  const bodies = issue ? yield* ownComments(root, issue) : null;
  const records = bodies ? yield* Effect.try({ try: () => basesFrom(branch, bodies), catch: (cause) => cause })
    : Option.getOrNull(yield* ledger(branch).get) ?? {};
  const plan = yield* Effect.tryPromise({
    try: () => selectProjects(root, branch, issue, records, base, options), catch: (cause) => cause,
  });
  const repos = Object.fromEntries(Object.entries(plan.repos).map(([name, repo]) => [name, repo.path ?? repo]));
  return { ...plan, records, repos, bodies };
});

// The program's branch in the root and in every repository of epic.json, and a worktree of it in each: the root's is
// where the architect keeps the roadmap, and every milestone is built in them, on its own branch, so one folder
// per repository holds the builds of the whole program. All of it is made once and found again by the runs after.
// A root without epic.json, or whose epic.json names no repository but the root itself, is the whole product: no
// epic plans across repositories there, and a review loop of the root builds each milestone (`loop`).
export const setupOf = (root, branch, base, id, resume, issue, { initialRoot, goal } = {}) =>
  Effect.gen(function* () {
    const { records, repos, roadmap, projects, paths } =
      yield* sourcesOf(root, branch, issue, base, { localOnly: true, resume, initialRoot, goal });
    const check = (places) => Effect.tryPromise({ try: () => checkProjects(projects, places), catch: (cause) => cause });
    yield* check();
    // Publish the starting records before creating branches so a replay can distinguish
    // a partial setup from a branch the program never owned.
    const added = [];
    for (const [name, project] of Object.entries(projects)) {
      if (records[name]) continue;
      records[name] = { head: project.base, path: paths[name] };
      added.push(name);
    }
    if (added.length) {
      if (issue) yield* comment(root, issue, marker(...branch.split("/"), "bases", ...added.map((name) => basePair(name, records[name]))),
        `Starting commits for \`${branch}\`\n\n${added.map((name) => `- ${name}=${records[name].head}`).join("\n")}`);
      else yield* ledger(branch).set(records);
    }
    const places = {};
    for (const [name, { path }] of Object.entries(projects)) {
      places[name] = yield* prepareWorktree(path, branch, projects[name].base, undefined, { id });
      const builds = resume?.builds?.filter((r) => !r.inferred && (r.workflow !== LOOP || name === "root")) ?? [];
      const current = yield* home(places[name], branch, builds.map(branchOf));
      if (current.head !== projects[name].base)
        return yield* Effect.fail(new Error(`${name} changed during worktree setup. Start a new run to read the program history again.`));
    }
    yield* check(places);
    yield* Effect.tryPromise({ try: () => checkRoadmap(places.root, roadmap, undefined, goal), catch: (cause) => cause });
    const planning = yield* planningOf(branch).update((prior) =>
      Option.getOrNull(prior) ?? Object.fromEntries(Object.entries(projects).map(([name, { base }]) => [name, base])));
    return {
      planning: planning.value,
      worktree: places.root,
      roadmap,
      // Only now have the stopped sessions' uncommitted changes reached their stashes.
      left: resume?.builds ? yield* leftOf(places, branch, resume.builds, id, "setup") : null,
      repos,
      places,
      bases: Object.fromEntries(Object.entries(records).map(([name, { head }]) => [name, head])),
      loop: loopOnly(repos),
    };
  });
