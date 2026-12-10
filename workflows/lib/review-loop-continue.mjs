// How a run of review-loop.mjs continues an ended one: what a run keeps in the store for it, and what the new run takes
// over.
import { homedir } from "node:os";
import { LoopResult, exec, resultOf } from "./shell.mjs";

const S = Schema;

// What a run keeps in the store for a run that continues it.
const keptFields = {
  task: S.String,
  base: S.String,
  history: S.Array(S.String),
  answers: S.Array(S.String),
  scores: S.Array(S.Number), // the scores of its reviews and of the runs it continued, oldest first
  round: S.Number, // the last round it reached
};
export const Kept = S.Struct(keptFields);
export const keptKey = (runId) => `review-loop/runs/${runId}`;
// What a run takes over from the run it continues.
export const Inherited = S.Struct({
  ...keptFields,
  ended: S.String, // how that run ended
});

// What a run that continues the ended run `runId` takes over.
export const inherit = (runId) =>
  Effect.gen(function* () {
    const shown = yield* exec("t3", ["workflow", "show", runId, "--json"], homedir());
    if (shown.code !== 0) return yield* Effect.fail(new Error(`t3 workflow show ${runId}: ${shown.out.trim()}`));
    const { run } = JSON.parse(shown.stdout);
    if (run.workflow !== "review-loop") return yield* Effect.fail(new Error(`run ${runId} is a run of ${run.workflow}`));
    // A run writes its result before its `onEnd` signals the parent, and shows as ended only after that.
    const result = yield* resultOf(runId, LoopResult).get;
    if (Option.isNone(result) && !["completed", "stopped", "cancelled", "skipped"].includes(run.status))
      return yield* Effect.fail(new Error(`run ${runId} is ${run.status}: continue it once it has ended`));
    const ended = Option.isSome(result) ? result.value.outcome : (run.detail ?? run.status);
    const kept = yield* T3.store.entry(keptKey(runId), Kept).get;
    if (Option.isNone(kept)) return yield* Effect.fail(new Error(`run ${runId} ended before it had a place to work in`));
    return { ...kept.value, ended };
  });
