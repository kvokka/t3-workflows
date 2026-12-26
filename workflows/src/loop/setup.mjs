// The place a review loop works in: found, claimed and verified before its first session.
import { exec } from "../engine/exec.mjs";
import { parsed } from "../engine/secrets.mjs";
import { forPerson } from "../engine/step.mjs";
import { git } from "../git/tree.mjs";
import { unfit } from "../project/checkout.mjs";
import { afterCut, ancestor, asLeft, canonical, claim, onBranch, verifyTree, worktrees } from "../runs/ownership.mjs";
import { LOOP } from "../runs/runs.mjs";

const refuse = (reason) => Effect.fail(new Error(reason));

export const placeOf = (input, inherited, id) =>
  Effect.gen(function* () {
    const { parent } = input;
    const creator = parent?.lender;
    let path = input.worktree ?? input.project;
    if (!input.worktree && input.thread) {
      const shown = yield* exec("t3", ["thread", "show", input.thread, "--json"]);
      if (shown.code !== 0) return yield* refuse(`t3 thread show ${input.thread}: ${shown.out.trim()}`);
      path = parsed("t3 thread show", shown.stdout).thread.worktreePath ?? input.project;
    }
    const project = yield* canonical(input.project);
    // Whatever somebody put in the place of a lent worktree, the run that waits for this one can't go on without the first.
    const { worktree, common } = yield* Effect.mapError(Effect.gen(function* () {
      const worktree = yield* canonical(path);
      const common = yield* verifyTree(project, worktree);
      if (!(yield* worktrees(project)).some((entry) => entry.path === worktree)) return yield* refuse(`${worktree} is not registered in ${project}`);
      return { worktree, common };
    }), (cause) => parent ? forPerson(new Error(`${cause.message}. Put the worktree of the run ${parent.run} back, then run t3 workflow resume ${id}`)) : cause);
    yield* claim(worktree, { id, parent: parent?.run, workflow: LOOP, key: parent?.key });
    // The run that lends a worktree says which branch it handed over (`onBranch` below).
    const branch = parent?.branch ?? (yield* git(worktree, "branch", "--show-current"));
    if (!branch) return yield* refuse(unfit(worktree, { branch }));
    if (inherited && (inherited.common !== common || inherited.worktree !== worktree || inherited.branch !== branch))
      return yield* refuse(`Continue in ${inherited.worktree} on ${inherited.branch} in the original repository`);
    const base = yield* git(worktree, "rev-parse", "--verify", "--end-of-options", `${input.base ?? inherited?.base ?? "HEAD"}^{commit}`);
    // Between the loops of an epic the worktree stays as the one before left it, with its unfinished work. A person can
    // commit to one of their own before they continue a loop.
    const unfinished = parent?.epic && inherited;
    const left = unfinished ? inherited.left : undefined;
    const found = onBranch({ project, common, worktree, branch, base, creator, left, clean: !!parent && !unfinished }, left?.head ?? parent?.head);
    // The run that lends a worktree has seen the state it hands over.
    const at = yield* parent ? asLeft(id, found) : found;
    if (unfinished && inherited.cut) yield* afterCut(id, worktree, at, inherited.cut);
    if (at.dirty && !unfinished) return yield* refuse(unfit(worktree, { branch, dirty: at.dirty }));
    // A stand repair can advance the review base. It cannot erase the original ancestry check.
    if (inherited && inherited.base !== base && !(yield* ancestor(worktree, inherited.base, base)))
      return yield* refuse(`Review base ${base} does not descend from saved base ${inherited.base} in ${worktree}`);
    return { base, branch, worktree, common, project, ...(creator && { creator }), at };
  });
