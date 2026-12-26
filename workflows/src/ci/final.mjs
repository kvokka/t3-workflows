// The final gate checks a reviewed commit as it stands.
import { join } from "node:path";
import { ciLogs } from "../engine/files.mjs";
import { publicStep } from "../engine/links.mjs";
import { live } from "../engine/live.mjs";
import { asLeft, onBranch } from "../runs/ownership.mjs";
import { budgetsOf, Ci, ciOf, ciOfProject } from "./ci.mjs";

// The CI command of the commit, once the checkout is clean there, as the run left it. Somebody can change the file with the command
// right after that look.
export const gateFor = (run, { worktree, head, creator }, branch) => {
  const ready = asLeft(run.id, onBranch({ worktree, branch, clean: true, creator }, head));
  return Effect.andThen(ready, Effect.catch(ciOfProject(worktree, head), (cause) => Effect.andThen(ready, Effect.fail(cause))));
};
export const finalCI = ({ repo, worktree, head, creator }, branch, ci, run, prints) =>
  Effect.gen(function* () {
    return yield* ciOf("final", {
      ci, prints, head, run: run.id, setup: { worktree, branch, creator }, budgets: yield* budgetsOf(worktree), logs: join(ciLogs(run.id), repo),
    });
  });

export const passedCI = (result, head) =>
  result.head === head && result.stable && !result.code && !result.timedOut;

// A commit no loop has checked, such as the architect's in the platform: its CI as a step of the run; "" when it passed.
export const recheck = (run, branch, project) =>
  Effect.gen(function* () {
    const { repo, head } = project;
    const name = `final-ci-${repo}`;
    const check = yield* live(name, { returns: Ci }, (prints) => Effect.gen(function* () {
      return yield* finalCI(project, branch, yield* gateFor(run, project, branch), run, prints);
    }));
    return passedCI(check, head) ? "" : publicStep(run.id, name, `${repo} at ${head} failed CI (exit ${check.code})`);
  });
