// What a review loop takes as its limits and leaves for the run that waits for it.
import { Comparison } from "../evidence/comparison.mjs";
import { readResult } from "./runs.mjs";
import { publicStep } from "../engine/shell.mjs";

const S = Schema;

// The store is written before onEnd. A cancelled run can leave a complete-looking report.
export const childResult = ({ runId, outcome }, schema, branch, worktree) => Effect.gen(function* () {
  const result = yield* readResult(runId, schema);
  const stopped = result?.disposition === "stopped";
  if (!result || (outcome !== "completed" && !(outcome === "stopped" && stopped))) return null;
  // A loop stopped before setup has no checkout to report. A later stop reports where it actually ended.
  const unplaced = stopped && result.head === null && result.branch === null && result.worktree === null;
  if (!unplaced && result.branch !== branch)
    return yield* Effect.fail(new Error(`Expected ${branch} from ${runId}, found ${result.branch}`));
  if (!unplaced && worktree && result.worktree !== worktree)
    return yield* Effect.fail(new Error(`Expected ${worktree} from ${runId}, found ${result.worktree}`));
  // Parent reports and questions may be public. Keep raw step errors in the child's journal.
  return stopped ? { ...result, outcome: publicStep(runId, "result", "Child run stopped") } : result;
});
export const loopPassed = (result) => result?.disposition === "passed";
export const loopFields = { ciCycles: S.optional(S.Number), reviews: S.optional(S.Number) };
export const loopLimits = ({ ciCycles = 15, reviews = 3 } = {}) => ({ ciCycles, reviews });
export const invalidLimits = ({ milestones, ciCycles, reviews }) => {
  const positive = (n) => n === undefined || (Number.isSafeInteger(n) && n > 0);
  if (!positive(milestones)) return "milestones must be a positive integer";
  if (!positive(ciCycles) || !positive(reviews)) return "ciCycles and reviews must be positive integers";
};

// What the loop leaves for the run that waits for it.
export const LoopResult = S.Struct({
  disposition: S.Literals(["passed", "stopped"]),
  outcome: S.String,
  worktree: S.NullOr(S.String),
  branch: S.NullOr(S.String),
  head: S.NullOr(S.String),
  rootHead: S.optional(S.String), // the root commit used by a member that passed
  comparison: S.optional(Comparison),
  score: S.NullOr(S.Number),
  summary: S.NullOr(S.String),
});
