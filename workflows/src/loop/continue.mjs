// How a run of review-loop.mjs continues an ended one: what a run keeps in the store for it, and what the new run takes
// over.
import { scriptEnd } from "../ci/ci.mjs";
import { ciLogs } from "../engine/files.mjs";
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
  at: S.optional(Tree), // the worktree as the run last knew it
  writer: S.optional(S.String), // the session or script that has the worktree since then
};
export const Kept = S.Struct(keptFields);
export const keptKey = (runId) => `review-loop/runs/${runId}`;
// Each step that finds the worktree right before a session or a script (`writer`), or as one left it, says so here at once. Somebody
// can cancel the run before its next step. T3 shows the beginning of a long result alone, so the journal can't give this.
export const recorder = (runId) => (at, writer) => Effect.asVoid(T3.store.entry(keptKey(runId), Kept).update((kept) => {
  const { writer: _, ...word } = kept.value;
  return { ...word, at, ...(writer && { writer }) };
}));
// What a run takes over from the run it continues.
const { at: _, writer: __, ...inherited } = keptFields;
export const Inherited = S.Struct({
  ...inherited,
  ended: S.String, // how that run ended
  left: S.optional(Tree), // the worktree as that run left it, where nothing of it was at work any more
  // Where it could not say that, what tells its work there from a later change (`afterCut`).
  cut: S.optional(S.Struct({ run: S.String, at: S.optional(Tree), end: S.NullOr(S.Number) })),
});

// The end of the session or script `name` of an ended run, in milliseconds: undefined where it never began, null where nobody can tell.
const endOf = (runId, name, steps) => Effect.gen(function* () {
  if (/^(?:ci-\d+|check-\d+-\d+)$/.test(name)) return yield* scriptEnd(ciLogs(runId), name);
  const { threadId, endedAt } = steps.find((step) => step.name === name && step.kind === "agent") ?? {};
  if (!threadId) return undefined;
  // Somebody can have deleted a thread that the run had seen stop. Its step has the time then.
  const stopped = steps.some((step) => step.name === `${name}/idle` && step.status === "completed");
  const over = yield* stopped ? Effect.catch(lastWordOf(threadId), () => Effect.succeed(endedAt)) : lastWordOf(threadId);
  return (yield* endOfSession(runId, name, over)) + SOON;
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
    const { at, writer, ...word } = kept.value;
    if (!unfinished) return { ...word, ended };
    if (result?.left) return { ...word, ended, left: result.left };
    const end = writer && (yield* endOf(runId, writer, shown.steps));
    if (end === undefined && at) return { ...word, ended, left: at };
    return { ...word, ended, cut: { run: runId, ...(at && { at }), end: end ?? null } };
  });
