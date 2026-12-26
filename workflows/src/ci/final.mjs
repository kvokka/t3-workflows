// The final gate checks a reviewed commit as it stands.
import { join } from "node:path";
import { ciLogs } from "../engine/files.mjs";
import { publicStep } from "../engine/links.mjs";
import { live } from "../engine/live.mjs";
import { asLeft, onBranch, unlessMoved } from "../runs/ownership.mjs";
import { budgetsOf, Ci, ciOf, ciOfProject } from "./ci.mjs";

// `effect` for the last CI, once the checkout is clean at its commit, as the run left it.
export const onceReady = (run, { worktree, head, creator }, branch, effect) => {
  const ready = asLeft(run.id, onBranch({ worktree, branch, clean: true, creator }, head));
  return Effect.andThen(ready, unlessMoved(ready, effect));
};
export const finalCI = ({ repo, worktree, head, creator }, branch, ci, run, prints) =>
  Effect.gen(function* () {
    return yield* ciOf("final", {
      ci, prints, head, run: run.id, setup: { worktree, branch, creator }, budgets: yield* budgetsOf(worktree, head), logs: join(ciLogs(run.id), repo),
    });
  });

export const passedCI = (result, head) =>
  result.head === head && result.stable && !result.code && !result.timedOut;

// A commit no loop has checked, such as the architect's in the platform: its CI as a step of the run. Gives how that `failed`, ""
// when it passed, and the worktree as it left that (`left`).
export const recheck = (run, branch, project) =>
  Effect.gen(function* () {
    const { repo, worktree, head } = project;
    const name = `final-ci-${repo}`;
    const check = yield* live(name, { returns: Ci }, (prints) => onceReady(run, project, branch,
      Effect.flatMap(ciOfProject(worktree, head), (ci) => finalCI(project, branch, ci, run, prints))));
    return { failed: passedCI(check, head) ? "" : publicStep(run.id, name, `${repo} at ${head} failed CI (exit ${check.code})`), left: check.left };
  });
