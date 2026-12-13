// The run that builds a milestone (program.mjs), started and waited for: an epic, which plans the milestone across
// the repositories of the root, or, where the root is the only repository (`loop` of the setup), a review loop of the
// root, which gets the architect's task as it is, on a branch the program makes for the milestone.
import { EpicResult } from "./epic-schema.mjs";
import { EPIC, LoopIntent, builtOf, loopBranch, tagOf } from "./program-keys.mjs";
import { LOOP, loopLimits, child, fill, git, hasBranch } from "./shell.mjs";
import { READ_RETRY, step } from "./step.mjs";

const { title } = T3;
const S = Schema;

// The branch `name` of a milestone checked out in the root's worktree `path`: made from the program's `base`, or found
// again as it was left. A run whose loop could not be started leaves it behind, and the owner may have worked on it
// since: it takes in what `base` got meanwhile (the roadmap), so the milestone still joins the program's branch
// forward. What it holds over `base`, for the loop's task; empty for a branch just made.
const branchFor = ({ setup: { worktree: path }, branch: base, m, input: { root }, run: { id: parent } }, key) =>
  Effect.gen(function* () {
    const name = loopBranch(key);
    const intent = T3.store.entry(`${base}/loops/${m}`, LoopIntent);
    const owner = Option.getOrNull(yield* intent.get);
    const exists = yield* hasBranch(path, name);
    if (owner ? owner.parent !== parent || owner.root !== root : exists)
      return yield* Effect.fail(new Error(`Cannot take over ${name} in ${path} without a matching build reservation`));
    // Cancellation can interrupt even the switch itself, before child() has a run to find.
    if (!owner) yield* intent.set({ parent, root });
    yield* git(path, "switch", "--no-overwrite-ignore", ...(exists ? [name] : ["-c", name, base]));
    if (exists) yield* git(path, "merge", "--no-overwrite-ignore", "--no-edit", base);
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
// milestone's task when a stand sends it back. `before` is the build this one builds again
// (`{ built, stored }`): an epic starts from its branch, a loop continues its run, on the same branch and with its
// history. `{ built, stored }`: the run, and its result as an epic's (null when it left none).
export const buildOf = (c) => (suffix, more, before) =>
  Effect.gen(function* () {
    const { input, run, id, n, m, branch, ticket, setup, milestone, prompts } = c;
    const key = `${id}/${m}${suffix}`;
    const workflow = setup.loop ? LOOP : EPIC;
    const name = `${setup.loop ? "loop" : "epic"}-${n}${suffix.replace("/", "-")}`;
    const here = setup.loop && !before ? yield* step(`${name}/branch`, { returns: S.String }, branchFor(c, key)) : "";
    const task = [milestone.task, more, here].filter(Boolean).join("\n\n");
    yield* title(`${m} · it is built${suffix ? " again" : ""} · ${milestone.title}`);
    const built = yield* child(
      { run: run.id, tag: m, parentTag: tagOf(id) },
      name,
      workflow,
      key,
      {
        ...(setup.loop
          ? {
              project: input.root,
              worktree: setup.worktree,
              ...loopLimits(input.epic),
              // The whole milestone is reviewed, the work begun before included: from the program's branch.
              ...(before ? { continue: before.built.runId, task: more } : { base: branch, task: fill(prompts.task, { title: milestone.title, n, task }) }),
              ...(ticket ? { issue: ticket } : {}),
            }
          : { ...(input.epic ?? {}), root: input.root, task, base: before?.stored.branch ?? branch, worktrees: setup.places, ...(ticket ? { issue: ticket, push: false } : {}) }),
        ...(!milestone.fresh && setup.left && { begun: setup.left }),
        ...(input.thread ? { watcher: input.thread } : {}),
      },
    );
    const stored = yield* step(`${name}/result`, { returns: S.NullOr(EpicResult), retry: READ_RETRY }, builtOf({ id: built.runId, status: built.outcome, workflow, key }, input.root));
    return { built, stored };
  });
