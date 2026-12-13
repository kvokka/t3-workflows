// The final gate checks a reviewed commit as it stands. A fixer would invalidate the review.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rootAt } from "./epic-rules.mjs";
import { CI_LIMIT } from "./parallel.mjs";
import { live } from "./live.mjs";
import { changedChecks } from "./project.mjs";
import { Ci, budgetsOf, ciOf, ciOfProject } from "./review-loop-ci.mjs";
import { publicStep } from "./shell.mjs";
import { READ_RETRY, step } from "./step.mjs";

export const consumers = (name, { worktree, head }, base, members) =>
  base === head || members.length === 0 ? Effect.succeed([]) :
    step(name, { returns: Schema.Array(Schema.String), retry: READ_RETRY }, Effect.tryPromise({
      try: () => changedChecks(worktree, base, head, members), catch: (cause) => cause,
    }));

export const finalCI = ({ repo, worktree }, root, branch, ci, logs, prints) =>
  Effect.gen(function* () {
    const shared = repo === "root" ? undefined : { root: root.worktree, head: root.head };
    return yield* ciOf("final", {
      ci, prints, setup: { worktree, branch, shared }, budgets: yield* budgetsOf(worktree), logs: join(logs, repo),
    });
  });

export const passedCI = (result, head) =>
  result.head === head && result.stable && !result.code && !result.timedOut;

// Only the copies assembled for this result acquire the new root on success.
export const recheck = (run, prefix, branch, root, pending) =>
  Effect.gen(function* () {
    const checks = yield* Effect.all(pending.map((project) => {
      const { repo, worktree, head } = project;
      const name = `${prefix}-${repo}`;
      return live(name, { returns: Ci }, (prints) => Effect.gen(function* () {
        yield* rootAt(worktree, branch, head);
        const { ci } = yield* ciOfProject(worktree, head);
        return yield* finalCI(project, root, branch, ci, join(tmpdir(), `epic-ci-${run.id.slice(0, 8)}`), prints);
      }));
    }), { concurrency: CI_LIMIT });
    const failures = [];
    for (const [i, project] of pending.entries()) {
      const { repo, head } = project;
      const check = checks[i];
      if (!passedCI(check, head)) {
        const pair = repo === "root" ? "" : ` with root ${root.head}`;
        failures.push(publicStep(run.id, `${prefix}-${repo}`, `${repo} at ${head} failed CI${pair} (exit ${check.code})`));
      } else if (repo !== "root") project.rootHead = root.head;
    }
    return failures;
  });
