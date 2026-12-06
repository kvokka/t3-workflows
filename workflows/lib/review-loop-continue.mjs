// How a run of review-loop.mjs continues an ended one: what a run keeps in the store for it, and what the new run takes
// over, from the store or from the journal of an older run.
import { homedir } from "node:os";
import { LoopResult, exec, resultOf } from "./shell.mjs";
import { coderEntry, deadCoderEntry, reviewEntry } from "./review-loop-history.mjs";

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
  task: S.NullOr(S.String), // null when the run kept no whole task
});

// `t3 workflow show` cuts a result longer than this to a string that ends in an ellipsis.
const SHOWN = 8000;
const cut = (result) => typeof result === "string" && result.length > SHOWN && result.endsWith("…");

// An ended run of review-loop: what a run that continues it takes over. A run of version 5 or later kept it in the
// store; an older one is read back from what `t3 workflow show` gives of its steps, where a cut result is lost.
export const inherit = (runId) =>
  Effect.gen(function* () {
    const shown = yield* exec("t3", ["workflow", "show", runId, "--json"], homedir());
    if (shown.code !== 0) return yield* Effect.fail(new Error(`t3 workflow show ${runId}: ${shown.out.trim()}`));
    const { run, steps } = JSON.parse(shown.stdout);
    if (run.workflow !== "review-loop") return yield* Effect.fail(new Error(`run ${runId} is a run of ${run.workflow}`));
    // A run writes its result before its `onEnd` signals the parent, and shows as ended only after that.
    const result = yield* resultOf(runId, LoopResult).get;
    if (Option.isNone(result) && !["completed", "stopped", "cancelled", "skipped"].includes(run.status))
      return yield* Effect.fail(new Error(`run ${runId} is ${run.status}: continue it once it has ended`));
    const ended = Option.isSome(result) ? result.value.outcome : (run.detail ?? run.status);
    const kept = yield* T3.store.entry(keptKey(runId), Kept).get;
    if (Option.isSome(kept)) return { ...kept.value, ended };

    const done = Object.fromEntries(steps.filter((s) => s.status === "completed").map((s) => [s.name, s.result]));
    // A step.try's journal holds `{ outcome, value }`; `setup` was a plain step before version 4.
    const setup = done.setup?.outcome ? done.setup.value : done.setup;
    if (!setup) return yield* Effect.fail(new Error(`run ${runId} ended before it started its rounds`));
    const lost = cut(done.inherit);
    const before = (lost ? null : done.inherit?.value) ?? { history: [], answers: [], scores: [], round: 0 };
    const history = lost ? ["### The rounds of the runs it continued: lost, cut in the journal"] : [...before.history];
    const answers = [...before.answers];
    const scores = [...(before.scores ?? [])];
    let round = before.round;
    for (const s of steps) {
      const coder = /^coder-(\d+)(-again(-\d+)?)?$/.exec(s.name);
      const reviewer = /^reviewer-(\d+)(-again(-\d+)?)?$/.exec(s.name);
      const gone = (who) => `### Round ${(coder ?? reviewer)[1]}, ${who}: lost, cut in the journal`;
      if (coder) {
        round = Math.max(round, Number(coder[1]));
        if (s.status === "completed") history.push(cut(s.result) ? gone("coder") : coderEntry(coder[1], s.result));
        else if (s.status === "failed") history.push(deadCoderEntry(coder[1], s.detail));
      } else if (reviewer && s.status === "completed") {
        if (cut(s.result)) history.push(gone("review"));
        else {
          history.push(reviewEntry(reviewer[1], s.result));
          scores.push(s.result.score);
        }
      } else if (s.name.startsWith("answer-") && s.status === "completed" && !cut(s.result)) answers.push(s.result);
    }
    const task = typeof done.task === "string" && !cut(done.task) ? done.task : null;
    return { ended, task, base: setup.base, history, answers, scores, round };
  });
