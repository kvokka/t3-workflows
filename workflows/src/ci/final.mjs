// The final gate checks a reviewed commit as it stands. A fixer would invalidate the review.
import { ciLogs } from "../engine/files.mjs";
import { join } from "node:path";
import { rootAt, ruleFailures } from "../epic/rules.mjs";
import { CI_LIMIT } from "../engine/slots.mjs";
import { live } from "../engine/live.mjs";
import { changedChecks } from "../project/map.mjs";
import { Ci, budgetsOf, ciOf, ciOfProject } from "./ci.mjs";
import { publicStep } from "../engine/shell.mjs";
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";

// The members whose gate must run again at this root: it changed what their checks consume (`sharedChecks`) since the
// root commit their last CI saw, `since` by member. An independent gate never runs again for the root.
export const outdated = (name, { worktree, head }, since) => {
  const bases = Map.groupBy(Object.keys(since).filter((repo) => since[repo] !== head), (repo) => since[repo]);
  return bases.size === 0 ? Effect.succeed([]) :
    step(name, { returns: Schema.Array(Schema.String), retry: READ_RETRY }, tryPromise(async () =>
      (await Promise.all([...bases].map(([base, members]) => changedChecks(worktree, base, head, members)))).flat()));
};

export const finalCI = ({ repo, worktree }, root, branch, ci, run, prints) =>
  Effect.gen(function* () {
    const shared = repo === "root" ? undefined : { root: root.worktree, head: root.head };
    return yield* ciOf("final", {
      ci, prints, setup: { worktree, branch, shared }, budgets: yield* budgetsOf(worktree), logs: join(ciLogs(run.id), repo),
    });
  });

export const passedCI = (result, head) =>
  result.head === head && result.stable && !result.code && !result.timedOut;

// A rule change needs a new plan. Only check and record new pairs under the approved rules.
export const recheck = ({ run, branch, root, pending, approved, tag }) =>
  Effect.gen(function* () {
    const previous = approved.filter(({ head }) => head !== root.head);
    if (previous.length) {
      const failures = yield* ruleFailures(run, tag ? `build-rules-${tag}` : "final-rules", root, branch, previous);
      if (failures.length) return failures;
    }
    const prefix = tag ? `build-ci-${tag}` : "final-ci";
    const checks = yield* Effect.all(pending.map((project) => {
      const { repo, worktree, head } = project;
      const name = `${prefix}-${repo}`;
      return live(name, { returns: Ci }, (prints) => Effect.gen(function* () {
        yield* rootAt(worktree, branch, head);
        const { ci } = yield* ciOfProject(worktree, head);
        return yield* finalCI(project, root, branch, ci, run, prints);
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
