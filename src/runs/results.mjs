// The limits of the runs, and what a finished child left for the run that waited for it.
import { publicStep } from "../engine/links.mjs";
import { readResult } from "./runs.mjs";

const S = Schema;

// The store is written before onEnd. A cancelled run can leave a complete-looking report. `reader` is the run that asks.
export const childResult = ({ runId, outcome }, reader, schema, branch, worktree) => Effect.gen(function* () {
  const result = yield* readResult(runId, schema);
  const stopped = result?.disposition === "stopped";
  if (!result || (outcome !== "completed" && !(outcome === "stopped" && stopped))) return null;
  // A loop stopped before setup has no checkout to report. A later stop reports where it actually ended, which can be another
  // branch that its coder switched to.
  const unplaced = stopped && result.head === null && result.branch === null && result.worktree === null;
  if (!stopped && result.branch !== branch)
    return yield* Effect.fail(new Error(`Expected ${branch} from ${runId}, found ${result.branch}`));
  if (!unplaced && worktree && result.worktree !== worktree)
    return yield* Effect.fail(new Error(`Expected ${worktree} from ${runId}, found ${result.worktree}`));
  // Parent reports and questions may be public. Keep raw step errors in the child's journal.
  return stopped ? { ...result, outcome: publicStep(runId, "result", "Child run stopped", reader) } : result;
});
export const loopPassed = (result) => result?.disposition === "passed";
export const limitFields = { ciCycles: S.optional(S.Number), reviews: S.optional(S.Number) };
export const loopLimits = ({ ciCycles = 15, reviews = 3 } = {}) => ({ ciCycles, reviews });
export const invalidLimits = ({ milestones, ciCycles, reviews }) => {
  const positive = (n) => n === undefined || (Number.isSafeInteger(n) && n > 0);
  if (!positive(milestones)) return "milestones must be a positive integer";
  if (!positive(ciCycles) || !positive(reviews)) return "ciCycles and reviews must be positive integers";
};
