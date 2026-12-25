// The program's branches and the worktrees its milestones are built in.
import { tryPromise } from "../engine/step.mjs";
import { git, tree } from "../git/tree.mjs";
import { accountComments, comment } from "../github/comments.mjs";
import { marker } from "../github/gh.mjs";
import { planningOf } from "../planning/changes.mjs";
import { checkRoadmap } from "../project/goal.mjs";
import { accessOf } from "../project/host.mjs";
import { MAP, membersAt, PLATFORM } from "../project/platform.mjs";
import { writeRefs } from "../project/refs.mjs";
import { checkGates, gateIn } from "../project/scripts.mjs";
import { LOOP } from "../runs/runs.mjs";
import { madeFor, prepareWorktree, switchTo } from "../runs/worktrees.mjs";
import { basePair, requireMembers, selectProjects, startsOf } from "./bases.mjs";
import { branchOf } from "./keys.mjs";
import { leftOf } from "./left.mjs";

// Keep unfinished work in a stash named for its branch so leftOf can find it.
// Staging before the stash would replace the original index, including conflict stages.
export const shelve = (path, { branch, dirty }) =>
  Effect.gen(function* () {
    if (!dirty) return;
    if (yield* git(path, "ls-files", "--unmerged"))
      return yield* Effect.fail(new Error(`Resolve the conflicts on ${branch} in ${path} before retrying. Git cannot stash an unmerged index.`));
    yield* git(path, "stash", "push", "--include-untracked", "--message", `left on ${branch}`);
  });
// The worktrees of a program are its own. A person can have put another one at the place of one since.
export const verifyOwn = (path, branch) => Effect.gen(function* () {
  if (!(yield* madeFor(path, branch)))
    return yield* Effect.fail(new Error(`${path} was not created by ${branch}, so nothing in it changes. Put the worktree of the program back and retry. If it is gone, cancel this run, free the path and go on with the program in a new run.`));
});
// A kept folder back on the program's branch. What a milestone left there uncommitted is that milestone's: it goes to
// a stash, not into the next one.
export const home = (path, branch, builds) =>
  Effect.gen(function* () {
    yield* verifyOwn(path, branch);
    const current = yield* tree(path);
    if (current.branch !== branch) {
      if (!builds.includes(current.branch))
        return yield* Effect.fail(new Error(`Unexpected branch ${current.branch} in ${path}, expected ${branch} or its build`));
      yield* shelve(path, current);
    } else if (current.dirty) return yield* Effect.fail(new Error(`Uncommitted changes on ${branch} in ${path}`));
    return yield* switchTo(path, branch, current.branch);
  });

export const checkMap = ({ project }, head, setup) => tryPromise(async () => {
  const { members } = await membersAt(project, head);
  requireMembers(setup.places, members);
  for (const [name, path] of Object.entries(setup.repos))
    if (path !== members[name].path) throw new Error(`Restore the place of ${name} in ${MAP}. Expected ${path}.`);
});

export const sourcesOf = (project, branch, issue, base, { identity, ...options }) => Effect.gen(function* () {
  const { own: bodies, claimed } = yield* accountComments(project, issue, identity);
  const records = yield* Effect.try({ try: () => startsOf(branch, issue, bodies, claimed), catch: (cause) => cause });
  const plan = yield* tryPromise(() => selectProjects(project, branch, records, base, options));
  return { ...plan, records, bodies };
});

// The program's branch in every repository of the map, and a worktree of it in each. The platform's is where the
// architect keeps the roadmap. Every milestone is built in these worktrees, on its own branch, so one folder per
// repository holds the builds of the whole program. All of it is made once and found again by the runs after.
// A project whose map names no other repository is the whole product: no epic plans across repositories there, and a
// review loop builds each milestone (`loop`).
export const setupOf = (project, branch, base, id, resume, issue, { start, goal, identity } = {}) =>
  Effect.gen(function* () {
    const { records, repos, projects, paths } =
      yield* sourcesOf(project, branch, issue, base, { localOnly: true, resume, start, goal, identity });
    yield* tryPromise(() => checkGates(projects));
    yield* accessOf(Object.values(projects).map(({ path }) => path), { pushes: true });
    // Publish the starting records before creating branches so a replay can distinguish
    // a partial setup from a branch the program never owned.
    const added = [];
    for (const [name, { base: head }] of Object.entries(projects)) {
      if (records[name]) continue;
      records[name] = { head, path: paths[name] };
      added.push(name);
    }
    if (added.length)
      yield* comment(id, project, issue, marker(...branch.split("/"), "bases", ...added.map((name) => basePair(name, records[name]))),
        `Starting commits for \`${branch}\`\n\n${added.map((name) => `- ${name}=${records[name].head}`).join("\n")}`);
    const places = {};
    for (const [name, { path, base: head }] of Object.entries(projects)) {
      places[name] = yield* prepareWorktree(path, branch, head, undefined, { id });
      const builds = resume?.builds?.filter((r) => !r.inferred && (r.workflow !== LOOP || name === PLATFORM)) ?? [];
      const current = yield* home(places[name], branch, builds.map(branchOf));
      if (current.head !== head)
        return yield* Effect.fail(new Error(`${name} changed during worktree setup. Start a new run to read the program history again.`));
      yield* tryPromise(() => gateIn(places[name], head, true));
    }
    yield* tryPromise(() => checkRoadmap(places[PLATFORM], undefined, goal, project));
    const planning = yield* planningOf(branch).update((prior) =>
      Option.getOrNull(prior) ?? Object.fromEntries(Object.entries(projects).map(([name, { base: head }]) => [name, head])));
    return {
      planning: planning.value,
      worktree: places[PLATFORM],
      // Only now have the stopped sessions' uncommitted changes reached their stashes.
      left: resume?.builds ? yield* leftOf(places, branch, resume.builds, id, "setup") : null,
      repos,
      places,
      bases: Object.fromEntries(Object.entries(records).map(([name, { head }]) => [name, head])),
      loop: !Object.keys(repos).length,
    };
  });

// Every repository with the commit the program started it from, and the revision files of the sessions in them: each
// repository at the branch it stands on, the program's where `branches` names no other.
export const refsOf = ({ input: { project }, setup: { repos, bases }, run, branch }, branches = {}) => {
  const projects = Object.fromEntries(Object.entries({ [PLATFORM]: project, ...repos }).map(([repo, path]) => [repo, { path, base: bases[repo] }]));
  return writeRefs(run.id, projects, Object.fromEntries(Object.keys(projects).map((repo) => [repo, branches[repo] ?? branch])));
};
