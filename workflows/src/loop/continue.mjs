// How a run of review-loop.mjs continues an ended one: what a run keeps in the store for it, and what the new run takes
// over.
import { scriptEnd } from "../ci/ci.mjs";
import { ciLogs } from "../engine/files.mjs";
import { Tree, vanished } from "../git/tree.mjs";
import { afterCut, afterRun, asLeft, onBranch, privateDir } from "../runs/ownership.mjs";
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
// What tells the work of the ended loop `run` in its checkout from a later change. `at`: the state it knew last, if it knew one. `writer`: the
// session or script that has had the checkout since then.
const Word = S.Struct({ run: S.String, at: S.optional(Tree), writer: S.optional(S.String) });
// What a run takes over from the run it continues.
const { at: _, writer: __, ...inherited } = keptFields;
export const Inherited = S.Struct({
  ...inherited,
  ended: S.String, // how that run ended
  word: S.optional(Word), // for a run that takes over its uncommitted work too
});

// The word of the loop `run`, null where it ended before it had a place to work in. `kept`: what it kept.
const wordOf = (run, { result, kept }) => result?.left ? { run, at: result.left } : kept && { run, ...(kept.at && { at: kept.at }), ...(kept.writer && { writer: kept.writer }) };
const keptOf = (runId) => Effect.gen(function* () {
  return { result: yield* readResult(runId, LoopResult), kept: Option.getOrNull(yield* T3.store.entry(keptKey(runId), Kept).get) };
});

// What a run that continues the ended run `runId` takes over. `unfinished`: its uncommitted work too, as in an epic.
export const inherit = (runId, unfinished) =>
  Effect.gen(function* () {
    const shown = yield* showRun(runId);
    const { run } = shown;
    if (run.workflow !== LOOP) return yield* Effect.fail(new Error(`run ${runId} is a run of ${run.workflow}`));
    yield* settled(runId, { shown });
    const { result, kept } = yield* keptOf(runId);
    const ended = result?.outcome ?? run.detail ?? run.status;
    if (!kept) return yield* Effect.fail(new Error(`run ${runId} ended before it had a place to work in`));
    const { at: _, writer: __, ...rest } = kept;
    return { ...rest, ended, ...(unfinished && { word: wordOf(runId, { result, kept }) }) };
  });

// The end of the session or script `name` of the ended run `runId`, in milliseconds: undefined where it never began, null where nobody can tell.
const endOf = (runId, name) => Effect.gen(function* () {
  if (/^(?:ci-\d+|check-\d+-\d+)$/.test(name)) return yield* scriptEnd(ciLogs(runId), name);
  const { steps } = yield* showRun(runId);
  const { threadId, endedAt } = steps.find((step) => step.name === name && step.kind === "agent") ?? {};
  if (!threadId) return undefined;
  // Somebody can have deleted a thread that the run had seen stop. Its step has the time then.
  const stopped = steps.some((step) => step.name === `${name}/idle` && step.status === "completed");
  const over = yield* stopped ? Effect.catch(lastWordOf(threadId), () => Effect.succeed(endedAt)) : lastWordOf(threadId);
  return (yield* endOfSession(runId, name, over)) + SOON;
});
// The checkout `place` that the run `self` takes over from an ended loop, by the word of that one. A later change waits for whoever made it.
export const afterLoop = (self, place, { run, at, writer }) => Effect.gen(function* () {
  // A script can outlive its loop and still say when it ends. From here on nothing of that loop is at work.
  yield* asLeft(self, privateDir(place.worktree));
  const end = writer && (yield* endOf(run, writer));
  if (at && end === undefined) return yield* asLeft(self, onBranch({ ...place, left: at }, at.head), "", afterRun(run));
  const found = yield* asLeft(self, onBranch(place));
  yield* afterCut(self, place.worktree, found, { run, at, end: end ?? null });
  return found;
});
// For a run that takes over all uncommitted work in `worktree`, whoever made it: what the last of the ended loops `runs` had left there and
// somebody has taken out since. `runs`: newest first. `found`: the state of the worktree. Gives `{ run, at, paths }`, null for nothing.
export const goneAfter = (worktree, found, runs) => Effect.gen(function* () {
  for (const run of runs) {
    const { result, kept } = yield* keptOf(run);
    if (kept?.worktree !== worktree) continue;
    const { at, writer } = wordOf(run, { result, kept });
    const end = writer && (yield* endOf(run, writer));
    const paths = at ? yield* vanished(worktree, found, at, end ?? undefined) : [];
    return paths.length ? { run, at, paths } : null;
  }
  return null;
});
// The same for the run `self` that started the loop `runId` and waited for it. `before`: the checkout as that loop got it.
export const leftByLoop = (self, runId, place, before) => Effect.gen(function* () {
  return yield* afterLoop(self, place, wordOf(runId, yield* keptOf(runId)) ?? { run: runId, at: before });
});
