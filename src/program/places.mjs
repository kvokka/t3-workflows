// The program's branches and the worktrees its milestones are built in.
import { forPerson, tryPromise } from "../engine/step.mjs";
import { requireStill } from "../git/holders.mjs";
import { stashing } from "../git/obstacles.mjs";
import { commonOf } from "../git/registry.mjs";
import { selectSource } from "../git/source.mjs";
import { git, gitAfter } from "../git/tree.mjs";
import { accountComments, comment } from "../github/comments.mjs";
import { marker } from "../github/gh.mjs";
import { planningOf } from "../planning/changes.mjs";
import { checkRoadmap, goalPath, goalStands } from "../project/goal.mjs";
import { accessOf } from "../project/host.mjs";
import { MAP, membersAt, PLATFORM } from "../project/platform.mjs";
import { writeRefs } from "../project/refs.mjs";
import { checkGates, gateIn } from "../project/scripts.mjs";
import { askingAway, forgetWord, ignoredBefore, noted, stashed, stashName } from "../runs/checkouts.mjs";
import { asLeft, freeIn, onBranch, treeOfOwn, verifyMade, verifyStill, wayBack, whileThere } from "../runs/ownership.mjs";
import { LOOP, startOfSetup } from "../runs/runs.mjs";
import { prepareWorktree, switchTo, takeAlong } from "../runs/worktrees.mjs";
import { basePair, movedOn, requireMembers, selectProjects, startsOf } from "./bases.mjs";
import { branchOf } from "./keys.mjs";
import { beforeTaking, leftOf } from "./left.mjs";

// Keep unfinished work in a stash named for its branch so leftOf can find it. `own`: the checkout, its creator and the folder of its repository. `current`: its
// state by `treeOfOwn`.
export const shelve = (own, current, id) =>
  Effect.gen(function* () {
    const { branch, dirty } = current;
    if (!dirty) return;
    const { worktree: path } = own, place = { ...own, branch };
    yield* verifyStill(own); // the look at the work can have taken its time
    const ignored = yield* ignoredBefore(place, current);
    yield* stashing(id, path, (check) => Effect.gen(function* () {
      yield* askingAway(id, place, current, tryPromise(() => check({ look: true })));
      // A person can have changed the work, or said that it can go on without a part. The stash has it as it is now, for an attempt after a stop as well.
      yield* noted(id, place, current, undefined, { ignored });
      yield* askingAway(id, place, current, gitAfter({ place, seen: current, id, check }, "stash", "push", "--include-untracked", "--message", stashName(branch)));
    }));
    yield* stashed(id, place);
  });
// A kept folder back on the program's branch. What a milestone left there uncommitted is that milestone's: it goes to
// a stash, not into the next one. `check(build, current)`: a look at the work of the branch `build` before it goes.
export const home = (path, branch, builds, id, check = () => Effect.void) =>
  Effect.gen(function* () {
    yield* verifyMade(path, branch);
    const own = { worktree: path, creator: branch, common: yield* tryPromise(() => commonOf(path)) };
    // What a person has in the way of a switch shows only behind it, such as a file that the other branch ignores.
    const asked = (effect) => Effect.catch(effect, (cause) => cause.forPerson ? Effect.fail(cause) : asLeft(id, Effect.fail(cause)));
    let current = yield* treeOfOwn(own);
    if (current.branch === branch && current.dirty) {
      yield* asked(takeAlong(path, () => requireStill(path, own))); // a stop can come between the switch and that
      current = yield* treeOfOwn(own);
    }
    if (current.branch !== branch) yield* asLeft(id, freeIn(path, branch, path)); // the work there stays until the switch can come
    for (const build of builds) yield* check(build, current);
    if (current.branch !== branch) {
      if (!builds.includes(current.branch))
        return yield* Effect.fail(forPerson(new Error(`Unexpected branch ${current.branch} in ${path}, expected ${branch} or its build. ${yield* wayBack(path, [branch, ...builds])}, then run t3 workflow resume ${id}`)));
      yield* shelve(own, current, id);
    } else if (current.dirty) return yield* Effect.fail(forPerson(new Error(`Uncommitted changes on ${branch} in ${path}, where a milestone begins clean. Move them away, then run t3 workflow resume ${id}. ` +
      "If a script of the setup makes them, let the project ignore them")));
    const going = asked(switchTo(path, branch, current.branch, branch));
    const at = yield* current.branch === branch ? going : askingAway(id, { ...own, branch: current.branch }, current, going);
    yield* noted(id, { ...own, branch }, at);
    for (const build of builds) yield* forgetWord(path, build, own);
    return at;
  });

// The map at the commit `head` keeps every repository of the program in its place. A new one needs what the next setup takes from it. `branch`: the program's.
export const checkMap = ({ project, base }, head, setup, branch) => tryPromise(async () => {
  const { members } = await membersAt(project, head);
  requireMembers(setup.places, members);
  for (const [name, path] of Object.entries(setup.repos))
    if (path !== members[name].path) throw new Error(`Restore the place of ${name} in ${MAP}. Expected ${path}.`);
  const added = Object.entries(members).filter(([name]) => !Object.hasOwn(setup.repos, name));
  await checkGates(Object.fromEntries(await Promise.all(added.map(async ([name, { path }]) => [name, { path, base: (await selectSource(path, branch, undefined, base)).head }]))));
});

// The program takes only commits from which the next milestone can start: with the goal, a usable map of the repositories, and a usable t3.json and mise.toml in
// each. Only the architect retires a goal, once the program has reached it.
export const startable = (c, repos) => Effect.gen(function* () {
  const { places } = c.setup, { head } = repos.find((r) => r.repo === PLATFORM);
  if (yield* git(places[PLATFORM], "diff", "--name-only", `refs/heads/${c.branch}`, head, "--", MAP)) yield* checkMap(c.input, head, c.setup, c.branch);
  const goal = (at) => tryPromise(() => goalStands(c.input.project, c.input.goal, at));
  const known = (c.goalFile && c.goalFile === goalPath(c.input.project, c.input.goal)) || (yield* goal(`refs/heads/${c.branch}`)) || (c.setup.bases && (yield* goal(c.setup.bases[PLATFORM])));
  if (known && !(yield* goal(head))) return yield* Effect.fail(new Error(`${c.input.goal} has no text at ${head}, and the program has not reached that goal`));
  yield* tryPromise(() => checkRoadmap(places[PLATFORM], head, c.input.goal, c.input.project));
  yield* tryPromise(() => checkGates(Object.fromEntries(repos.map((r) => [r.repo, { path: places[r.repo], base: r.head }]))));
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
    const begun = startOfSetup(id);
    const { records, repos, projects, paths } =
      yield* sourcesOf(project, branch, issue, base, { localOnly: true, seen: resume ?? Option.getOrNull(yield* begun.get), id, start, goal, identity });
    const heads = Object.fromEntries(Object.entries(projects).map(([name, { base: head }]) => [name, head]));
    yield* tryPromise(() => checkGates(projects));
    yield* accessOf(Object.values(projects).map(({ path }) => path), { pushes: true, run: id });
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
    // From here on the branches exist. Whatever moves one of them before this step is over is no work of the run.
    if (!resume) yield* begun.set({ heads, repos });
    const places = {};
    // `read` takes files of the worktree that a person can change right before that.
    const asMade = (name, read) => whileThere(asLeft(id, onBranch({ worktree: places[name], branch, clean: true, creator: branch }, heads[name])), tryPromise(read));
    for (const [name, { path, base: head }] of Object.entries(projects)) {
      places[name] = yield* prepareWorktree(path, branch, head, undefined, { id });
      const builds = resume?.builds?.filter((r) => !r.inferred && (r.workflow !== LOOP || name === PLATFORM)) ?? [];
      const current = yield* home(places[name], branch, builds.map(branchOf), id, (build, current) => beforeTaking(id, places[name], build, current));
      if (current.head !== head) return yield* Effect.fail(movedOn(branch, path, head, current.head, id));
      yield* asMade(name, () => gateIn(places[name], head, true));
    }
    yield* asMade(PLATFORM, () => checkRoadmap(places[PLATFORM], undefined, goal, project));
    // A person can have added a repository to the map since the planning that did not end.
    const planning = yield* planningOf(branch).update((prior) => ({ ...heads, ...Option.getOrNull(prior) }));
    return {
      planning: planning.value,
      worktree: places[PLATFORM],
      heads,
      // Only now have the stopped sessions' uncommitted changes reached their stashes.
      left: resume?.builds ? yield* leftOf(places, branch, resume.builds, id, "setup") : null,
      repos,
      places,
      bases: Object.fromEntries(Object.entries(records).map(([name, { head }]) => [name, head])),
      loop: !Object.keys(repos).length,
    };
  });

// The revision files of the sessions in the repositories: each at the branch it stands on, the program's where `branches` names no other. `heads`: the commits
// of those others. The commit says whether a repository takes such a file.
export const refsOf = ({ input: { project }, setup, run, branch }, branches = {}, heads = {}) => {
  const projects = Object.fromEntries(Object.entries({ [PLATFORM]: project, ...setup.repos }).map(([repo, path]) => [repo, { path, base: heads[repo] ?? setup.heads[repo] }]));
  return writeRefs(run.id, projects, Object.fromEntries(Object.keys(projects).map((repo) => [repo, branches[repo] ?? branch])));
};
