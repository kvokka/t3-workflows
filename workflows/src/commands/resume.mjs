// What `/t3 resume` finds on an issue: the runs there that cannot go on by themselves, and the
// work an ended epic leaves for the epic that goes on with it.
import { isDeepStrictEqual } from "node:util";
import { exec, quoted } from "../engine/exec.mjs";
import { forPeople } from "../engine/secrets.mjs";
import { forPerson, tryPromise } from "../engine/step.mjs";
import { stashing } from "../git/obstacles.mjs";
import { STATUS } from "../git/read.mjs";
import { commonAt } from "../git/registry.mjs";
import { git, tree } from "../git/tree.mjs";
import { branchOf } from "../program/keys.mjs";
import { beforeTaking, leftOf } from "../program/left.mjs";
import { shelve } from "../program/places.mjs";
import { membersAt, PLATFORM } from "../project/platform.mjs";
import { askingAway, ignoredBefore, noted, stashed, stashName, strayed } from "../runs/checkouts.mjs";
import { afterRun, claim, madeFor, treeOfOwn, verifyStill, verifyTree, worktrees } from "../runs/ownership.mjs";
import { acceptanceOf, childrenOf, drainChildren, EPIC, findRun, LOOP, settled, showRun } from "../runs/runs.mjs";

const S = Schema;

// `tree`: the unfinished runs, those of `live` and then all they wait for (a program's builds, an epic's loops), which a
// run T3 no longer has the version of cancels no more. `paused`: those of them a failed step holds; `retired`: whether
// T3 no longer has the version of one.
const Pause = S.Struct({
  id: S.String, pauses: S.Number, updatedAt: S.String,
  failed: S.Array(S.Struct({ name: S.String, attempts: S.Number })),
});
export const Stuck = S.Struct({ tree: S.Array(S.String), paused: S.Array(Pause), retired: S.Boolean });
export const runTree = (live) =>
  Effect.gen(function* () {
    const tree = new Set(live);
    const parents = new Set(live);
    for (const parent of parents)
      for (const { run } of yield* childrenOf(parent)) {
        if (run?.endedAt !== null) continue;
        tree.add(run.id);
        if (run.workflow !== LOOP) parents.add(run.id);
      }
    return [...tree];
  });
// T3 checks pauses and updatedAt for automatic retries. A successful step resets
// pauses. Keep every failed attempt, since sibling steps can fail together.
const pauseOf = ({ run, steps }) => run.status === "paused" && !run.retired ? {
  id: run.runId, pauses: run.pauses, updatedAt: run.updatedAt,
  failed: steps.filter((s) => s.status === "failed").map(({ name, attempts }) => ({ name, attempts })),
} : null;
export const stuckOf = (live) =>
  Effect.gen(function* () {
    const tree = yield* runTree(live);
    const paused = [];
    let retired = false;
    for (const id of tree) {
      const shown = yield* showRun(id);
      if (shown.run.retired) retired = true;
      const pause = pauseOf(shown);
      if (pause) paused.push(pause);
    }
    return { tree, paused, retired };
  });

// The CLI accepts only a run id. Recheck inside the write step, including on
// replay after a lost response, as close to the call as possible.
export const wake = (pause) => Effect.gen(function* () {
  if (!isDeepStrictEqual(pause, pauseOf(yield* showRun(pause.id)))) return false;
  const r = yield* exec("t3", ["workflow", "resume", pause.id]);
  if (r.code !== 0) return yield* Effect.fail(new Error(`t3 workflow resume ${pause.id}: ${r.out.trim()}`));
  return true;
});

// The epics `ids` with their loops, once nothing of them is at work.
export const endEpics = (ids) =>
  Effect.gen(function* () {
    for (const id of ids) {
      const previous = yield* findRun({ workflow: EPIC }, (r) => r.id === id);
      if (previous?.endedAt === null || previous?.status === "cancelled") yield* settled(id);
      yield* drainChildren(id);
    }
  });
// An epic left uncommitted work of `branch` in a checkout, and a session or somebody else has switched that or moved it away. The new epic would
// miss that work.
const strayedFrom = (self, branch, { run, at, cwd, there }) => Effect.gen(function* () {
  const { yes, command } = yield* acceptanceOf(afterRun(run), cwd, { left: at, ...(there && { current: yield* tree(cwd) }) });
  if (yes) return;
  const [where, back] = there ? [`and that is on ${there.branch ?? "no branch"}`, `Switch it to ${branch} with that work`]
    : ["which is no worktree of the epic any more", "Move that back with git worktree move"];
  return yield* Effect.fail(forPerson(new Error(`The run ${run} left ${at.dirty} uncommitted paths of ${branch} in ${cwd}, ${where}. ` +
    `${back}, then run t3 workflow resume ${self}. If the new epic can go on without it, first run ${command}`)));
});
// The worktrees whose uncommitted work the command `run` has put into a stash, for its answer.
export const stashedBy = (run) => T3.store.entry(`stashes/${run}`, S.Array(S.String));
// The work those epics of one issue, newest first, left in the repositories of `project`, by repository; null
// when they left none. Git can still identify a checkout after T3 loses the run. Only the epic's
// own checkout may be stashed. Leave edits in a borrowed checkout for its owner.
export const begunBy = (project, ids, self, base = "HEAD") =>
  Effect.gen(function* () {
    const epics = ids.map((id) => ({ id, workflow: EPIC }));
    const { members } = yield* tryPromise(() => membersAt(project, base, { required: true }));
    const places = { [PLATFORM]: project, ...Object.fromEntries(Object.entries(members).map(([name, { path }]) => [name, path])) };
    const branches = epics.map(branchOf);
    const checkouts = [];
    for (const path of new Set(Object.values(places))) for (const there of yield* worktrees(path)) checkouts.push({ ...there, project: path, repo: commonAt(path) });
    for (const branch of branches) for (const one of yield* strayed(branch, checkouts)) yield* strayedFrom(self, branch, one);
    for (const { project: path, path: cwd, branch } of checkouts) {
      const i = branches.indexOf(branch);
      if (i < 0) continue;
      const common = yield* verifyTree(path, cwd);
      yield* claim(cwd, { id: self });
      const owned = yield* madeFor(cwd, `epic/${ids[i]}`);
      const place = { worktree: cwd, common, ...(owned && { creator: `epic/${ids[i]}` }) };
      const current = yield* treeOfOwn(place);
      if (current.branch !== branch)
        return yield* Effect.fail(new Error(`${cwd} moved off ${branch} during recovery`));
      yield* beforeTaking(self, cwd, branch, current);
      if (owned) {
        yield* shelve(place, current, self);
        if (current.dirty) yield* stashedBy(self).update((known) => [...new Set([...(Option.getOrNull(known) ?? []), cwd])]);
        yield* stashed(self, { ...place, branch });
      } else if (current.dirty) {
        yield* verifyStill(place);
        const ignored = yield* ignoredBefore({ ...place, branch }, current);
        yield* askingAway(self, { ...place, branch }, current, stashing(self, cwd, (check) => tryPromise(() => check({ other: true }))));
        yield* noted(self, { ...place, branch }, current, undefined, { ignored }); // what the commit or the stash of the person has to have
        return yield* Effect.fail(new Error(
          `Uncommitted changes in ${cwd} on ${branch}, which the new epic takes over from a commit or a stash. Commit them, or run git -C ${quoted(cwd)} stash push --include-untracked ` +
          `--message ${quoted(stashName(branch))}, then resume.\n${forPeople(yield* git(cwd, ...STATUS, "--porcelain"))}`,
        ));
      }
    }
    return yield* leftOf(places, base, epics, self, "begun");
  });
