// How a run of review-loop.mjs continues an ended one: what a run keeps in the store for it, and what the new run takes
// over.
import { scriptEnd } from "../ci/ci.mjs";
import { ciLogs } from "../engine/files.mjs";
import { resultIn } from "../engine/step.mjs";
import { Tree } from "../git/tree.mjs";
import { endOfSession, lastWordOf, LOOP, readResult, settled, showRun, SOON } from "../runs/runs.mjs";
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
  at: S.optional(Tree), // the worktree as the run left it by then
};
export const Kept = S.Struct(keptFields);
export const keptKey = (runId) => `review-loop/runs/${runId}`;
// What a run takes over from the run it continues.
const { at: _, ...inherited } = keptFields;
export const Inherited = S.Struct({
  ...inherited,
  ended: S.String, // how that run ended
  left: S.optional(Tree), // the worktree as that run left it, where nothing of it was at work any more
  // Where it could not say that, what tells its work there from a later change (`afterCut`).
  cut: S.optional(S.Struct({ run: S.String, at: S.optional(Tree), end: S.NullOr(S.Number) })),
});

const SHOWN = 8000; // characters of a result that `t3 workflow show` gives
// The steps after the last word that the run kept, and the ends of the sessions and scripts among them that changed the worktree.
const unkept = (steps) => steps.slice(steps.findLastIndex(({ name, status }) => name.startsWith("keep-") && status === "completed") + 1);
const endsOf = (runId, steps) => Effect.gen(function* () {
  const ends = [];
  for (const { name, kind, threadId, endedAt } of unkept(steps)) {
    // A summary can also run where nobody knows the worktree. It then looks at none before it starts, and its end shows nothing.
    if (kind === "agent" && (name.startsWith("coder-") || (name.startsWith("summary") && steps.some((step) => step.name === `${name}/checkout`)))) {
      if (!threadId) continue;
      // Somebody can have deleted a thread that the run had seen stop. Its step has the time then.
      const stopped = steps.some((step) => step.name === `${name}/idle` && step.status === "completed");
      const over = yield* stopped ? Effect.catch(lastWordOf(threadId), () => Effect.succeed(endedAt)) : lastWordOf(threadId);
      ends.push((yield* endOfSession(runId, name, over)) + SOON);
    } else if (/^(?:ci-\d+|check-\d+-\d+)$/.test(name)) ends.push(yield* scriptEnd(ciLogs(runId), name));
  }
  return ends.filter((end) => end !== undefined);
});

// What a run that continues the ended run `runId` takes over. `unfinished`: its uncommitted work too, as in an epic.
export const inherit = (runId, unfinished) =>
  Effect.gen(function* () {
    const shown = yield* showRun(runId);
    const { run } = shown;
    if (run.workflow !== LOOP) return yield* Effect.fail(new Error(`run ${runId} is a run of ${run.workflow}`));
    yield* settled(runId, { shown });
    const result = yield* readResult(runId, LoopResult);
    const ended = result?.outcome ?? run.detail ?? run.status;
    const kept = yield* T3.store.entry(keptKey(runId), Kept).get;
    if (Option.isNone(kept)) return yield* Effect.fail(new Error(`run ${runId} ended before it had a place to work in`));
    const { at: known, ...word } = kept.value;
    if (!unfinished) return { ...word, ended };
    if (result?.left) return { ...word, ended, left: result.left };
    // A session can have ended since then, and its step has the worktree as that left it.
    const last = unkept(shown.steps).findLast(({ name, status }) => name.endsWith("/left") && status === "completed");
    const at = last?.result?.length <= SHOWN ? yield* resultIn(Tree, last) : known;
    const ends = yield* endsOf(runId, shown.steps);
    return { ...word, ended, ...(ends.length || !at ? { cut: { run: runId, ...(at && { at }), end: ends.includes(null) || !ends.length ? null : Math.max(...ends) } } : { left: at }) };
  });
