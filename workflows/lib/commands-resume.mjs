// What `/t3 resume` finds on an issue (github-comment.mjs): the runs there that cannot go on by themselves, and the
// work an ended epic leaves for the epic that goes on with it.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { readConfig, worktreePath } from "./epic-repos.mjs";
import { EPIC, PROGRAM, branchOf } from "./program-keys.mjs";
import { leftOf } from "./program-left.mjs";
import { recover, shelve } from "./program-places.mjs";
import { milestoneEpics } from "./program-resume.mjs";
import { claim, verifyTree } from "./ownership.mjs";
import { LOOP, drainLoops, exec, findRun, git, runsOf, settled, showRun } from "./shell.mjs";

const S = Schema;

// `tree`: the unfinished runs, those of `live` and then all they wait for (a program's builds, an epic's loops), which a
// run T3 no longer has the version of cancels no more. `paused`: those of them a failed step holds; `retired`: whether
// T3 no longer has the version of one.
export const Stuck = S.Struct({ tree: S.Array(S.String), paused: S.Array(S.String), retired: S.Boolean });
export const runTree = ({ workflow, id }, live) =>
  Effect.gen(function* () {
    const builds = workflow === PROGRAM ? (yield* milestoneEpics(id)).filter((r) => r.endedAt === null) : [];
    const tree = new Set([...live, ...builds.map((r) => r.id)]);
    // A program can have its own stand and e2e loops as well as the loops of its milestone's epic.
    for (const parent of [...tree])
      for (const loop of yield* runsOf({ workflow: LOOP, keyPrefix: `${parent}/` }))
        if (loop.endedAt === null) tree.add(loop.id);
    return [...tree];
  });
export const stuckOf = (found, live) =>
  Effect.gen(function* () {
    const tree = yield* runTree(found, live);
    const known = [];
    for (const id of tree) known.push((yield* showRun(id)).run);
    return {
      tree,
      paused: known.filter((r) => r.status === "paused").map((r) => r.runId),
      retired: known.some((r) => r.retired),
    };
  });

export const wake = (run) =>
  Effect.flatMap(exec("t3", ["workflow", "resume", run], homedir()), (r) =>
    r.code === 0 ? Effect.void : Effect.fail(new Error(`t3 workflow resume ${run}: ${r.out.trim()}`)),
  );

// The work the epics `ids` of one issue, newest first, left in the repositories of `root`, as the text of a task; null
// when they left none. The ids are the issue's, not T3's, which may not know the runs. What a session had not committed goes to a stash first, as a stopped milestone's does.
export const begunBy = (root, ids, self, base = "HEAD") =>
  Effect.gen(function* () {
    for (const id of ids) {
      const previous = yield* findRun({ workflow: EPIC }, (r) => r.id === id);
      if (previous?.endedAt === null || previous?.status === "cancelled") yield* settled(id);
      yield* drainLoops(id);
    }
    const epics = ids.map((id) => ({ id, workflow: EPIC }));
    const { repos } = yield* readConfig(root, true, base);
    const places = { ...Object.fromEntries(Object.entries(repos).map(([name, repo]) => [name, repo.path])), root };
    for (const path of new Set(Object.values(places))) {
      yield* recover(path, epics.map(branchOf));
      for (const branch of epics.map(branchOf)) {
        const tree = worktreePath(path, branch);
        if (!existsSync(tree)) continue;
        yield* verifyTree(path, tree);
        yield* claim(tree, { id: self });
        if ((yield* git(tree, "branch", "--show-current")) === branch) yield* shelve(tree, branch);
      }
    }
    return yield* leftOf(places, base, epics);
  });
