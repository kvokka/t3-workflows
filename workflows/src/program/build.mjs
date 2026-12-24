// The run that builds a milestone (program.mjs), started and waited for: an epic, which plans the milestone across
// the repositories of the root, or, where the root is the only repository (`loop` of the setup), a review loop of the
// root, which gets the architect's task as it is, on a branch the program makes for the milestone.
import { EpicResult } from "../epic/schema.mjs";
import { begunFor } from "../sessions/brief.mjs";
import { onBranch, verifyTree } from "../runs/ownership.mjs";
import { EPIC, LoopIntent, builtOf, loopBranch, milestonePlan, tagOf } from "./keys.mjs";
import { loopLimits } from "../runs/results.mjs";
import { fill } from "../sessions/prompts.mjs";
import { LOOP, child } from "../runs/runs.mjs";
import { git, hasBranch, tree } from "../engine/shell.mjs";
import { READ_RETRY, step } from "../engine/step.mjs";

const { title } = T3;
const S = Schema;

// The branch `name` of a milestone checked out in the root's worktree `path`: made from the program's `base`, or found
// again as it was left. A run whose loop could not be started leaves it behind, and the owner may have worked on it
// since: it takes in what `base` got meanwhile (the roadmap), so the milestone still joins the program's branch
// forward. What it holds over `base`, for the private handoff; empty for a branch just made.
const branchFor = ({ setup: { worktree: path }, branch: base, milestone, m, input: { root }, run: { id: parent } }, key) =>
  Effect.gen(function* () {
    const name = loopBranch(key);
    yield* verifyTree(root, path);
    const intent = T3.store.entry(`${base}/loops/${m}`, LoopIntent);
    const owner = Option.getOrNull(yield* intent.get);
    const exists = yield* hasBranch(path, name);
    if (owner ? owner.parent !== parent || owner.root !== root : exists)
      return yield* Effect.fail(new Error(`Cannot take over ${name} in ${path} without a matching build reservation`));
    const from = yield* git(path, "rev-parse", `refs/heads/${base}`);
    if (from !== milestone.heads.root)
      return yield* Effect.fail(new Error(`Expected ${base} at the planned root ${milestone.heads.root}, found ${from}.`));
    const current = yield* tree(path);
    if (current.dirty || (current.branch !== base && !(owner && current.branch === name)))
      return yield* Effect.fail(new Error(`Expected a clean ${base} in ${path}, found ${current.branch} with ${current.dirty} uncommitted paths`));
    // Cancellation can interrupt even the switch itself, before child() has a run to find.
    if (!owner) yield* intent.set({ parent, root });
    yield* git(path, "switch", "--no-overwrite-ignore", ...(exists ? [name] : ["-c", name, from]));
    yield* onBranch({ worktree: path, branch: name, clean: true });
    if (exists) yield* git(path, "merge", "--no-overwrite-ignore", "--no-edit", from);
    const commits = yield* git(path, "rev-list", "--count", `${from}..${name}`);
    // What was not committed on it went to a stash named after it (`home` of lib/program-places.mjs).
    const stashes = (yield* git(path, "stash", "list", "--format=%H %gs")).split("\n").filter((s) => s.endsWith(`: left on ${name}`));
    const begun = commits === "0" && stashes.length === 0 ? "" : (
      `## This branch was begun before\n\n\`${name}\` holds ${commits} commits over \`${base}\` from before this loop` +
      (stashes.length ? `, and what was not committed on it is in the stash ${stashes.map((s) => `\`${s.split(" ")[0]}\``).join(", ")}` : "") +
      `. Owner commits are binding.`
    );
    return { from, begun };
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
    const here = setup.loop && !before ? yield* step(`${name}/branch`, {
      returns: S.Struct({ from: S.String, begun: S.String }),
    }, branchFor(c, key)) : null;
    const left = !milestone.fresh && setup.left;
    const begun = setup.loop ? [begunFor(left, ["root"]), here?.begun].filter(Boolean).join("\n\n") : left;
    const task = [milestone.task, more].filter(Boolean).join("\n\n");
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
              branch: loopBranch(key),
              ...loopLimits(input.epic),
              // The whole milestone is reviewed, the work begun before included: from the program's branch.
              ...(before ? { continue: before.built.runId, task: more } : { base: here.from, task: fill(prompts.task, { title: milestone.title, n, task }) }),
              issue: ticket,
            }
          : {
              ...(input.epic ?? {}), root: input.root, task, milestonePlan: milestonePlan(input, milestone),
              plannedHeads: before ? Object.fromEntries(before.stored.repos.map(({ repo, head }) => [repo, head])) : milestone.heads,
              base: before?.stored.branch ?? branch, worktrees: setup.places, issue: ticket, push: false,
            }),
        ...(begun && { begun }),
        ...(input.thread ? { watcher: input.thread } : {}),
      },
    );
    const stored = yield* step(`${name}/result`, { returns: S.NullOr(EpicResult), retry: READ_RETRY }, Effect.gen(function* () {
      const result = yield* builtOf({ id: built.runId, status: built.outcome, workflow, key }, input.root);
      if (!result) return null;
      for (const { repo, path, worktree, head } of result.repos) {
        const project = repo === "root" ? input.root : setup.repos[repo];
        if (!project || project !== path || setup.places[repo] !== worktree)
          return yield* Effect.fail(new Error(`Unexpected checkout for ${repo} in ${built.runId}: ${path} at ${worktree}`));
        yield* onBranch({ project, worktree, branch: result.branch, base: here?.from ?? `refs/heads/${branch}` }, head);
      }
      if (setup.loop && !result.repos.length) yield* onBranch({ project: input.root, worktree: setup.worktree, branch: result.branch });
      return result;
    }));
    return { built, stored };
  });
