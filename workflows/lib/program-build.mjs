// The run that builds a milestone (program.mjs), started and waited for: an epic, which plans the milestone across
// the repositories of the root, or, where the root is the only repository (`loop` of the setup), a review loop of the
// root, which gets the architect's task as it is, on a branch the program makes for the milestone.
import { child } from "./persist.mjs";
import { EPIC, EpicResult, LOOP, builtOf, loopBranch } from "./program-keys.mjs";
import { epicOf } from "./program-resume.mjs";
import { fill, git } from "./shell.mjs";

const { step, title } = T3;
const S = Schema;

// `build(suffix, more, before)` of a run's context `c`: the run of the key `<id>/<m><suffix>`. `more` goes under the
// milestone's task: the work begun before, or what the stand showed. `before` is the build this one builds again
// (`{ built, stored }`): an epic starts from its branch, a loop continues its run, on the same branch and with its
// history. `{ built, stored }`: the run, and its result as an epic's (null when it left none).
export const buildOf = (c) => (suffix, more, before) =>
  Effect.gen(function* () {
    const { input, run, id, n, m, branch, issue, ticket, setup, where, milestone, prompts } = c;
    const key = `${id}/${m}${suffix}`;
    const workflow = setup.loop ? LOOP : EPIC;
    const name = `${setup.loop ? "loop" : "epic"}-${n}${suffix.replace("/", "-")}`;
    const task = [milestone.task, more].filter(Boolean).join("\n\n");
    // `-C`: a step that runs twice finds the branch it made, with nothing on it yet.
    if (setup.loop && !before) yield* step(`${name}/branch`, { returns: S.String }, git(setup.worktree, "switch", "-C", loopBranch(key), branch));
    const built = yield* child(
      name,
      run.id,
      workflow,
      key,
      {
        ...(setup.loop
          ? {
              project: input.root,
              worktree: setup.worktree,
              ...setup.loop,
              ...(input.epic?.rounds ? { rounds: input.epic.rounds } : {}),
              ...(input.epic?.passScore ? { passScore: input.epic.passScore } : {}),
              // The whole milestone is reviewed, the work begun before included: from the program's branch.
              ...(before ? { continue: before.built.runId, task: more } : { base: branch, task: fill(prompts.task, { title: milestone.title, n, task }) }),
              ...(ticket ? { issue: ticket } : {}),
            }
          : { ...(input.epic ?? {}), root: input.root, task, base: before?.stored.branch ?? branch, worktrees: setup.places, ...(ticket ? { issue: ticket, push: false } : {}) }),
        ...(input.thread ? { watcher: input.thread } : {}),
      },
      { runId: run.id, cwd: input.root, issue, thread: input.thread, where },
      (runId) =>
        Effect.flatMap(step(`${name}/kept`, { returns: S.Void }, Effect.asVoid(epicOf(run.id).set(runId))), () => title(`${m} · ${setup.loop ? "loop" : "epic"} ${runId} · ${milestone.title}`)),
    );
    const stored = yield* step(`${name}/result`, { returns: S.NullOr(EpicResult) }, builtOf({ id: built.runId, workflow }, input.root));
    return { built, stored };
  });
