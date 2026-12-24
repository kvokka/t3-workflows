import { ancestor, canonical, claim, onBranch, verifyTree, worktrees } from "../runs/ownership.mjs";
import { sharedRoot } from "../project/map.mjs";
import { LOOP } from "../runs/runs.mjs";
import { exec, git } from "../engine/shell.mjs";
import { tryPromise } from "../engine/step.mjs";

export const placeOf = (input, inherited, id) =>
  Effect.gen(function* () {
    let path = input.worktree ?? input.project;
    if (!input.worktree && input.thread) {
      const shown = yield* exec("t3", ["thread", "show", input.thread, "--json"]);
      if (shown.code !== 0)
        return yield* Effect.fail(new Error(`t3 thread show ${input.thread}: ${shown.out.trim()}`));
      path = JSON.parse(shown.stdout).thread.worktreePath ?? input.project;
    }
    const project = yield* canonical(input.project);
    const worktree = yield* canonical(path);
    const common = yield* verifyTree(project, worktree);
    if (!(yield* worktrees(project)).some((entry) => entry.path === worktree))
      return yield* Effect.fail(new Error(`${worktree} is not registered in ${project}`));
    const parent = input.waited?.run;
    yield* claim(worktree, { id, parent, workflow: LOOP, key: input.waited?.key });
    const branch = yield* git(worktree, "branch", "--show-current");
    if (!branch) return yield* Effect.fail(new Error(`${worktree} has a detached HEAD: check out the working branch first`));
    if (inherited && (inherited.common !== common || inherited.worktree !== worktree || inherited.branch !== branch))
      return yield* Effect.fail(new Error(`Continue in ${inherited.worktree} on ${inherited.branch} in the original repository`));
    // Unfinished work belongs to a previous loop with a checkpoint, never to a completed seam.
    const seam = parent && input.epic && parent.slice(0, 8) === input.epic.id && branch === `epic/${input.epic.id}`;
    if (parent && input.epic && !seam) return yield* Effect.fail(new Error(`Expected the worktree of epic/${input.epic.id}`));
    if (parent && !input.epic && input.branch !== branch)
      return yield* Effect.fail(new Error(`Expected ${input.branch ?? "a program build branch"} in ${worktree}, found ${branch}`));
    const base = yield* git(worktree, "rev-parse", "--verify", "--end-of-options", `${input.base ?? inherited?.base ?? "HEAD"}^{commit}`);
    const expected = seam && !inherited ? input.epic.head ?? base : undefined;
    const { dirty } = yield* onBranch({ project, common, worktree, branch, base }, expected);
    if (dirty && !(seam && inherited))
      return yield* Effect.fail(new Error(`${worktree} has ${dirty} uncommitted paths: commit or stash them first`));
    // A stand repair can advance the review base. It cannot erase the original ancestry check.
    if (inherited && inherited.base !== base && !(yield* ancestor(worktree, inherited.base, base)))
      return yield* Effect.fail(new Error(`Review base ${base} does not descend from saved base ${inherited.base} in ${worktree}`));
    const shared = input.shared ?? inherited?.shared;
    if (shared && (input.epic || input.waited)) return yield* Effect.fail(new Error("shared is a standalone input only"));
    const place = { base, branch, worktree, common, project };
    if (shared) place.shared = yield* tryPromise(() => sharedRoot(shared, project));
    return place;
  });
