// How a run of review-loop.mjs continues an ended one: what a run keeps in the store for it, and what the new run takes
// over.
import { Tree } from "../git/tree.mjs";
import { LOOP, readResult, settled, showRun } from "../runs/runs.mjs";
import { Gaps } from "./board.mjs";
import { locationFields, LoopResult } from "./schemas.mjs";

const S = Schema;

// What a run keeps in the store for a run that continues it.
const keptFields = {
  task: S.String,
  begun: S.optional(S.String),
  program: S.optional(S.String),
  ...locationFields,
  history: S.Array(S.String),
  gaps: Gaps,
  summarized: S.optional(S.Struct({ through: S.Number, text: S.String, run: S.String })),
  evidence: S.Array(S.String), // CI and check results with log paths, kept separate from reports and summaries
  feedback: S.String, // last attempt with a bounded diagnostic for the next coder
  answers: S.Array(S.String),
  round: S.Number, // the last round it reached
};
export const Kept = S.Struct(keptFields);
export const keptKey = (runId) => `review-loop/runs/${runId}`;
// What a run takes over from the run it continues.
export const Inherited = S.Struct({
  ...keptFields,
  ended: S.String, // how that run ended
  left: S.optional(Tree), // the worktree at its end
});

// What a run that continues the ended run `runId` takes over.
export const inherit = (runId) =>
  Effect.gen(function* () {
    const shown = yield* showRun(runId);
    const { run } = shown;
    if (run.workflow !== LOOP) return yield* Effect.fail(new Error(`run ${runId} is a run of ${run.workflow}`));
    yield* settled(runId, { shown });
    const result = yield* readResult(runId, LoopResult);
    const ended = result?.outcome ?? run.detail ?? run.status;
    const kept = yield* T3.store.entry(keptKey(runId), Kept).get;
    if (Option.isNone(kept)) return yield* Effect.fail(new Error(`run ${runId} ended before it had a place to work in`));
    return { ...kept.value, ended, ...(result?.left && { left: result.left }) };
  });
