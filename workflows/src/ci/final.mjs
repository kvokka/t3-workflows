// The final gate checks a reviewed commit as it stands.
import { join } from "node:path";
import { traceOf } from "../engine/exec.mjs";
import { ciLogs } from "../engine/files.mjs";
import { publicStep } from "../engine/links.mjs";
import { live } from "../engine/live.mjs";
import { asLeft, onBranch, privateDir, unlessMoved } from "../runs/ownership.mjs";
import { scriptOf } from "../runs/runs.mjs";
import { budgetsOf, Ci, ciOf, ciOfProject } from "./ci.mjs";

// `effect` for the last CI, once the checkout is clean at its commit, as the run left it. `name`: the step of that. An attempt whose CI has ended and whose
// result T3 has lost needs no other one, and what it left there is its own.
export const onceReady = (run, { worktree, head, creator }, branch, name, effect) => Effect.gen(function* () {
  const { begun } = yield* scriptOf(run.id, name);
  if (begun) yield* asLeft(run.id, privateDir(worktree)); // it can still be at work
  if (begun && (yield* traceOf(begun)).ran) return yield* effect;
  const ready = asLeft(run.id, onBranch({ worktree, branch, clean: true, creator }, head));
  return yield* Effect.andThen(ready, unlessMoved(ready, effect));
});
export const finalCI = ({ repo, worktree, head, creator }, branch, name, run, prints) =>
  Effect.gen(function* () {
    // CI itself can have changed the file of its command.
    const { begun } = yield* scriptOf(run.id, name);
    return yield* ciOf("final", {
      name, prints, head, run: run.id, setup: { worktree, branch, creator }, ci: yield* ciOfProject(worktree, head, !!begun), budgets: yield* budgetsOf(worktree, head),
      logs: join(ciLogs(run.id), repo),
    });
  });

export const passedCI = (result, head) =>
  result.head === head && result.stable && !result.code && !result.timedOut;

// A commit no loop has checked, such as the architect's in the platform: its CI as a step of the run. Gives how that `failed`, ""
// when it passed, and the worktree as it left that (`left`).
export const recheck = (run, branch, project) =>
  Effect.gen(function* () {
    const { repo, head } = project;
    const name = `final-ci-${repo}`;
    const check = yield* live(name, { returns: Ci }, (prints) => onceReady(run, project, branch, name, finalCI(project, branch, name, run, prints)));
    return { failed: passedCI(check, head) ? "" : publicStep(run.id, name, `${repo} at ${head} failed CI (exit ${check.code})`), left: check.left };
  });
