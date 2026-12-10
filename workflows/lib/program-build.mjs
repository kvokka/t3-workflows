// The run that builds a milestone (program.mjs), started and waited for: an epic, which plans the milestone across
// the repositories of the root, or, where the root is the only repository (`loop` of the setup), a review loop of the
// root, which gets the architect's task as it is, on a branch the program makes for the milestone.
import { child } from "./persist.mjs";
import { EPIC, EpicResult, LOOP, builtOf, loopBranch } from "./program-keys.mjs";
import { epicOf } from "./program-resume.mjs";
import { exec, fill, git } from "./shell.mjs";

const { step, title } = T3;
const S = Schema;

// The branch `name` of a milestone checked out in the root's worktree `path`: made from the program's `base`, or found
// again as it was left. A run whose loop could not be started leaves it behind, and the owner may have worked on it
// since: it takes in what `base` got meanwhile (the roadmap), so the milestone still joins the program's branch
// forward. What it holds over `base`, for the loop's task; empty for a branch just made.
const branchFor = (path, name, base) =>
  Effect.gen(function* () {
    const exists = (yield* exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], path)).code === 0;
    yield* git(path, "switch", ...(exists ? [name] : ["-c", name, base]));
    if (exists) yield* git(path, "merge", "--no-edit", base);
    const commits = yield* git(path, "rev-list", "--count", `${base}..${name}`);
    // What was not committed on it went to a stash named after it (`home` of lib/program-places.mjs).
    const stashes = (yield* git(path, "stash", "list", "--format=%H %gs")).split("\n").filter((s) => s.endsWith(`: left on ${name}`));
    if (commits === "0" && stashes.length === 0) return "";
    return (
      `## This branch was begun before\n\n\`${name}\` holds ${commits} commits over \`${base}\` from before this loop` +
      (stashes.length ? `, and what was not committed on it is in the stash ${stashes.map((s) => `\`${s.split(" ")[0]}\``).join(", ")}: \`git stash apply\` it first, unless its changes are there already` : "") +
      `. A commit of the owner there is their word, and is kept. Keep what holds, build what is missing or wrong.`
    );
  });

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
    const here = setup.loop && !before ? yield* step(`${name}/branch`, { returns: S.String }, branchFor(setup.worktree, loopBranch(key), branch)) : "";
    const task = [milestone.task, more, here].filter(Boolean).join("\n\n");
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
    const stored = yield* step(`${name}/result`, { returns: S.NullOr(EpicResult) }, builtOf({ id: built.runId, workflow, key }, input.root));
    return { built, stored };
  });
