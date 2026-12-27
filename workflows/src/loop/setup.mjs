// The place a review loop works in: found, claimed and verified before its first session.
import { exec } from "../engine/exec.mjs";
import { patiently } from "../engine/network.mjs";
import { parsed } from "../engine/secrets.mjs";
import { forPerson, tryPromise } from "../engine/step.mjs";
import { git } from "../git/tree.mjs";
import { unfit } from "../project/checkout.mjs";
import { authorIn } from "../project/host.mjs";
import { lastWord, noted, takenOver } from "../runs/checkouts.mjs";
import { ancestor, asLeft, canonical, claim, onBranch, verifyTree, worktrees } from "../runs/ownership.mjs";
import { LOOP } from "../runs/runs.mjs";

const refuse = (reason) => Effect.fail(new Error(reason));

// `inherited`: what the run takes over from another one, or with `again` from an attempt of its own whose result T3 lost.
export const placeOf = (input, inherited, id, { again } = {}) =>
  Effect.gen(function* () {
    const { parent } = input;
    const creator = parent?.lender;
    let path = input.worktree ?? input.project;
    if (!input.worktree && input.thread) {
      const shown = yield* patiently(exec("t3", ["thread", "show", input.thread, "--json"]));
      if (shown.code !== 0) return yield* refuse(`t3 thread show ${input.thread}: ${shown.out.trim()}`);
      path = parsed("t3 thread show", shown.stdout).thread.worktreePath ?? input.project;
    }
    const project = yield* canonical(input.project);
    // Whatever somebody put in the place of a lent worktree, the run that waits for this one can't go on without the first.
    const worktree = parent ? path : yield* canonical(path);
    const checked = verifyTree(project, worktree);
    const common = yield* parent ? asLeft(id, checked) : checked;
    if (!(yield* worktrees(project)).some((entry) => entry.path === worktree)) return yield* refuse(`${worktree} is not registered in ${project}`);
    yield* tryPromise(() => authorIn(worktree)); // a checkout can have an author of its own
    yield* claim(worktree, { id, parent: parent?.run, workflow: LOOP, key: parent?.key });
    // The run that lends a worktree says which branch it handed over (`onBranch` below).
    const branch = parent?.branch ?? (again ? inherited.branch : yield* git(worktree, "branch", "--show-current"));
    if (!branch) return yield* refuse(unfit(worktree, { branch }));
    if (inherited && (inherited.common !== common || inherited.worktree !== worktree || inherited.branch !== branch))
      return yield* refuse(`Continue in ${inherited.worktree} on ${inherited.branch} in the original repository`);
    const base = yield* git(worktree, "rev-parse", "--verify", "--end-of-options", `${input.base ?? inherited?.base ?? "HEAD"}^{commit}`);
    // Between the loops of an epic the worktree stays as the one before left it, with its unfinished work. A person can
    // commit to one of their own before they continue a loop.
    const place = { project, common, worktree, branch, base, creator };
    const word = yield* lastWord(worktree, branch);
    // T3 can also have stopped between the end of this step and its result. Nothing of the run has touched the checkout since then.
    const unfinished = word?.run === id || (inherited && parent?.epic);
    const found = unfinished ? takenOver(id, place, word ?? { run: input.continue }) : onBranch({ ...place, clean: !!parent }, parent?.head);
    // The run that lends a worktree has seen the state it hands over.
    const at = yield* parent ? asLeft(id, found) : found;
    if (at.dirty && !unfinished) return yield* refuse(unfit(worktree, { branch, dirty: at.dirty }));
    // A stand repair can advance the review base. It cannot erase the original ancestry check.
    if (inherited && inherited.base !== base && !(yield* ancestor(worktree, inherited.base, base)))
      return yield* refuse(`Review base ${base} does not descend from saved base ${inherited.base} in ${worktree}`);
    return { base, branch, worktree, common, project, ...(creator && { creator }), at };
  });

// The loop before can have left a commit that keeps every session out, `lawful` fails for it, so no coder can repair that. The checkout once a person has,
// with their commits on top of the one of `taken`. As before any session, the uncommitted work of `taken` has to be there or in these commits, and nothing else.
export const repaired = (id, { base: _, at: __, ...place }, taken, lawful) => Effect.gen(function* () {
  const found = yield* asLeft(id, onBranch({ ...place, base: taken.head, left: taken, mended: true }));
  yield* Effect.catch(lawful, ({ message }) => Effect.fail(forPerson(new Error(
    `${message}. No session can start in ${place.worktree} until somebody repairs that. Commit the repair there, then run t3 workflow resume ${id}`))));
  yield* noted(id, place, found);
  return found;
});
