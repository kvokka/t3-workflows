// What `/t3 resume` finds on an issue (github-comment.mjs): the runs there that cannot go on by themselves, and the
// work an ended epic leaves for the epic that goes on with it.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { EpicResult } from "./epic-schema.mjs";
import { readConfig, worktreePath } from "./epic-repos.mjs";
import { EPIC, PROGRAM, branchOf } from "./program-keys.mjs";
import { leftOf } from "./program-left.mjs";
import { shelve } from "./program-places.mjs";
import { listed } from "./program-resume.mjs";
import { LOOP, exec, git, readResult } from "./shell.mjs";

const S = Schema;

// `tree`: the unfinished runs, those of `live` and all they wait for: a program's builds, an epic's loops. `paused`:
// those of them a failed step holds. `retired`: whether T3 no longer has the version of one. `passed`: an epic that
// is done.
export const Stuck = S.Struct({ tree: S.Array(S.String), paused: S.Array(S.String), retired: S.Boolean, passed: S.Boolean });
export const stuckOf = ({ workflow, id }, live) =>
  Effect.gen(function* () {
    const others = [...(yield* T3.runs({ workflow: EPIC })), ...(yield* T3.runs({ workflow: LOOP }))].filter((r) => r.endedAt === null);
    const under = (starts) => others.filter((r) => starts.some((start) => r.key.startsWith(start)));
    const started = under([...live.map((run) => `${run}/`), ...(workflow === PROGRAM ? [`${id}/m`] : [])]);
    const tree = [...new Set([...live, ...[...started, ...under(started.map((r) => `${r.id}/`))].map((r) => r.id)])];
    const known = (yield* listed).filter((r) => tree.includes(r.runId));
    return {
      tree,
      paused: known.filter((r) => r.status === "paused").map((r) => r.runId),
      retired: known.some((r) => r.retired),
      passed: workflow === EPIC && (yield* readResult(id, EpicResult))?.disposition === "passed",
    };
  });

export const wake = (run) =>
  Effect.flatMap(exec("t3", ["workflow", "resume", run], homedir()), (r) =>
    r.code === 0 ? Effect.void : Effect.fail(new Error(`t3 workflow resume ${run}: ${r.out.trim()}`)),
  );

// The work the epics `ids` of one issue left in the repositories of `root`, as the text of a task; null when they left
// none. What a session had not committed goes to a stash first, as a stopped milestone's does.
export const begunBy = (root, ids) =>
  Effect.gen(function* () {
    const epics = (yield* T3.runs({ workflow: EPIC })).filter((r) => ids.includes(r.id));
    const { repos } = yield* readConfig(root, true);
    const places = { ...Object.fromEntries(Object.entries(repos).map(([name, repo]) => [name, repo.path])), root };
    for (const path of Object.values(places))
      for (const branch of epics.map(branchOf)) {
        const tree = worktreePath(path, branch);
        if (existsSync(tree) && (yield* git(tree, "rev-parse", "--abbrev-ref", "HEAD")) === branch) yield* shelve(tree, branch);
      }
    return yield* leftOf(places, "HEAD", epics);
  });
