// The run that builds a milestone, started and waited for. It is an epic, which plans the milestone across the
// repositories. Where there is only one repository (`loop` of the setup), it is a review loop, which gets the
// architect's task as it is, on a branch the program makes for the milestone.
import { tagOf } from "../engine/keys.mjs";
import { READ_RETRY, step, withAdvice } from "../engine/step.mjs";
import { fill } from "../engine/text.mjs";
import { Begun, buildOptions, EpicResult, joined } from "../epic/schema.mjs";
import { requireStill } from "../git/holders.mjs";
import { beforeMerge, beforeMove } from "../git/obstacles.mjs";
import { git, gitAfter, gitRegistering, hasBranch, stillFit } from "../git/tree.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { stillAsLeft } from "../runs/checkouts.mjs";
import { onBranch, treeOfOwn, verifyMade, verifyTree } from "../runs/ownership.mjs";
import { loopLimits } from "../runs/results.mjs";
import { child, EPIC, LOOP } from "../runs/runs.mjs";
import { takeAlong } from "../runs/worktrees.mjs";
import { begunFor } from "../sessions/brief.mjs";
import { builtOf, loopBranch, LoopIntent, milestonePlan } from "./keys.mjs";
import { leftOf } from "./left.mjs";

const { title } = T3;
const S = Schema;

// The branch `name` of a milestone checked out in the worktree `path`: made from the program's `base`, or found
// again as it was left. A run whose loop could not be started leaves it behind, and the owner may have worked on it
// since. It takes in what `base` got meanwhile (the roadmap), so the milestone still joins the program's branch
// forward. What it holds over `base`, for the private handoff; empty for a branch just made.
const branchFor = ({ setup: { worktree: path }, branch: base, milestone, m, input: { project }, run: { id: parent } }, key) =>
  Effect.gen(function* () {
    const name = loopBranch(key);
    const place = { worktree: path, creator: base, common: yield* verifyTree(project, path) };
    yield* verifyMade(path, base);
    const intent = T3.store.entry(`${base}/loops/${m}`, LoopIntent);
    const owner = Option.getOrNull(yield* intent.get);
    const exists = yield* hasBranch(path, name);
    if (owner ? owner.parent !== parent || owner.project !== project : exists)
      return yield* Effect.fail(new Error(`Cannot take over ${name} in ${path} without a matching build reservation`));
    const from = yield* git(path, "rev-parse", `refs/heads/${base}`);
    if (from !== milestone.heads[PLATFORM])
      return yield* Effect.fail(withAdvice(`Expected ${base} at the planned commit ${milestone.heads[PLATFORM]}, found ${from}`, "Move that branch back"));
    const current = yield* treeOfOwn(place);
    if (current.dirty || (current.branch !== base && !(owner && current.branch === name)))
      return yield* Effect.fail(withAdvice(`Expected a clean ${base} in ${path}, found ${current.branch} with ${current.dirty} uncommitted paths`, "Move your work away"));
    // Cancellation can interrupt even the switch itself, before child() has a run to find.
    if (!owner) yield* intent.set({ parent, project });
    yield* gitRegistering({ reads: true, hooks: true, check: stillFit(place, current, parent, () => beforeMove(path, exists ? `refs/heads/${name}` : from)) }, path, path, "switch", "--no-overwrite-ignore", "--no-recurse-submodules", ...(exists ? [name] : ["-c", name, from]));
    const along = takeAlong(path, () => requireStill(path, place));
    yield* along;
    const seen = yield* onBranch({ project, ...place, branch: name, clean: true });
    if (exists) yield* gitAfter({ place, seen, id: parent, check: () => beforeMerge(path, from) }, "merge", "--no-overwrite-ignore", "--no-edit", from);
    if (exists) yield* along;
    const commits = yield* git(path, "rev-list", "--count", `${from}..${name}`);
    // What was not committed on it went to a stash named after it (`home` of places.mjs).
    const stashes = (yield* git(path, "stash", "list", "--format=%H %gs")).split("\n").filter((s) => s.endsWith(`: left on ${name}`));
    const begun = commits === "0" && stashes.length === 0 ? "" : (
      `## This branch was begun before\n\n\`${name}\` holds ${commits} commits over \`${base}\` from before this loop` +
      (stashes.length ? `, and what was not committed on it is in the stash ${stashes.map((s) => `\`${s.split(" ")[0]}\``).join(", ")}` : "") +
      `. Owner commits are binding.`
    );
    return { from, begun, head: yield* git(path, "rev-parse", "HEAD") };
  });

// `build(suffix, more, before)` of a run's context `c`: the run of the key `<id>/<m><suffix>`. `more` goes under the
// milestone's task when a stand sends it back. `before` is the build this one builds again
// (`{ built, stored }`): an epic starts from its branch, a loop continues its run, on the same branch and with its
// history. `{ built, stored }`: the run, and its result as an epic's (null when it left none).
export const buildOf = (c) => {
  const builds = []; // the epics of this milestone in this run, newest first
  return (suffix, more, before) => Effect.gen(function* () {
    const { input, run, id, n, m, branch, ticket, setup, milestone, prompts } = c;
    const key = `${id}/${m}${suffix}`;
    const workflow = setup.loop ? LOOP : EPIC;
    const name = `${setup.loop ? "loop" : "epic"}-${n}${suffix.replace("/", "-")}`;
    const here = setup.loop && !before ? yield* step(`${name}/branch`, {
      returns: S.Struct({ from: S.String, begun: S.String, head: S.String }),
    }, branchFor(c, key)) : null;
    if (!setup.loop) yield* step(`${name}/places`, { returns: S.Void, retry: READ_RETRY },
      Effect.asVoid(Effect.all(Object.values(setup.places).map((path) => verifyMade(path, branch)))));
    const left = !milestone.fresh && setup.left;
    // A review loop goes on with its own history. A new epic starts from the commits of the one before, and gets what the owner told that one and where its loops stood.
    const earlier = setup.loop || !builds.length ? null : yield* step(`${name}/left`, { returns: S.NullOr(Begun), retry: READ_RETRY }, leftOf({}, branch, builds, run.id, `${name}/left`));
    const begun = setup.loop ? [begunFor(left, [PLATFORM]), here?.begun].filter(Boolean).join("\n\n") : joined(left, earlier);
    const task = [milestone.task, more].filter(Boolean).join("\n\n");
    yield* title(`${m} · it is built${suffix ? " again" : ""} · ${milestone.title}`);
    const built = yield* child(
      { run: run.id, tag: m, parentTag: tagOf(id) },
      name,
      workflow,
      key,
      {
        project: input.project,
        issue: ticket,
        ...(input.thread && { thread: input.thread }),
        ...(setup.loop
          ? {
              worktree: setup.worktree,
              ...loopLimits(input),
              // The whole milestone is reviewed, the work begun before included: from the program's branch.
              ...(before ? { continue: before.built.runId, task: more } : { base: here.from, task: fill(prompts.task, { title: milestone.title, n, task }) }),
              parent: { branch: loopBranch(key), head: here?.head ?? before.stored.repos.find((r) => r.repo === PLATFORM)?.head, lender: branch, ...(begun && { begun }) },
            }
          : {
              ...Object.fromEntries(Object.keys(buildOptions).filter((name) => name !== "roles" && input[name] !== undefined).map((name) => [name, input[name]])),
              task, push: false, base: before?.stored.branch ?? branch, worktrees: setup.places,
              ...(begun && { begun }),
              parent: {
                lender: branch,
                plan: milestonePlan(input, milestone),
                heads: before ? Object.fromEntries(before.stored.repos.map(({ repo, head }) => [repo, head])) : milestone.heads,
              },
            }),
      },
    );
    builds.unshift({ id: built.runId, workflow, key });
    const stored = yield* step(`${name}/result`, { returns: S.NullOr(EpicResult), retry: READ_RETRY }, Effect.gen(function* () {
      const found = yield* builtOf({ id: built.runId, status: built.outcome, workflow, key }, run.id, input.project);
      if (!found) return null;
      const { left: at, ...result } = found;
      // The loop can have ended on another branch.
      if (at) {
        const { head } = yield* stillAsLeft(run.id, { project: input.project, worktree: setup.worktree, branch: result.branch }, at);
        result.repos = result.repos.map((r) => ({ ...r, head }));
      }
      // It can have ended before it worked, such as without the hooks of a client or without GitHub. The build that it goes on from still stands then.
      if (!result.repos.length && before) Object.assign(result, { branch: before.stored.branch, repos: before.stored.repos });
      for (const { repo, path, worktree, head } of result.repos) {
        const project = repo === PLATFORM ? input.project : setup.repos[repo];
        if (!project || project !== path || setup.places[repo] !== worktree)
          return yield* Effect.fail(new Error(`Unexpected checkout for ${repo} in ${built.runId}: ${path} at ${worktree}`));
        yield* onBranch({ project, worktree, branch: result.branch, base: here?.from ?? `refs/heads/${branch}` }, head);
      }
      if (setup.loop && !result.repos.length) yield* onBranch({ project: input.project, worktree: setup.worktree, branch: result.branch });
      return result;
    }));
    return { built, stored };
  });
};
