// T3 runs the body of a workflow again after each pause and restart, also after a wait for a place in a pool, and gives it
// the results in its journal. So what a step has seen can be days old when the next step begins, and nothing in the result
// says so. Each time a body begins it gets a name here, which a step can put into its result.
import { randomUUID } from "node:crypto";
import { exec } from "./exec.mjs";
import { patiently } from "./network.mjs";
import { parsed } from "./secrets.mjs";
import { READ_RETRY, step } from "./step.mjs";

const executions = new Map();
// `id`: the name of the present execution. `begun`: the sessions and questions that this process knows T3 has. `again`: the
// process has seen the body before. The empty one is for what runs outside a run.
const NONE = { id: "", begun: new Set(), again: true };
export const executionOf = (runId) => executions.get(runId) ?? NONE;
export const beginExecution = (runId) => {
  const before = executions.get(runId);
  const execution = { id: randomUUID().slice(0, 8), begun: before?.begun ?? new Set(), again: !!before, closed: before?.closed };
  executions.set(runId, execution);
  return execution;
};
export const endExecution = (runId) => executions.delete(runId);
// The issue whose closing ends the work of the run. `look`: an effect with whether somebody has closed it, null where it is gone. It fails where nobody can tell.
// `refusal()`: what `wanted` fails with once it is closed. Whatever costs much or lasts begins with that: a session, another run, a question, a publication. So it
// also counts for a step that has waited for a person. Only an answer opens again what a run has seen closed, also after a restart (`closed/<run>`).
export const watch = (runId, issue, look, refusal) => { Object.assign(executions.get(runId) ?? {}, { issue, look, refusal }); };
export const watched = (runId) => executionOf(runId).issue;
const kept = (runId) => T3.store.entry(`closed/${runId}`, Schema.Boolean);
export const forgetClosed = (runId) => kept(runId).delete;
const recall = (runId) => Effect.gen(function* () {
  const execution = executionOf(runId);
  if (execution.closed === undefined) execution.closed = Option.getOrNull(yield* kept(runId).get) === true;
});
const looked = (runId) => Effect.map(Effect.catch(executionOf(runId).look, (cause) => executionOf(runId).closed ? Effect.succeed(true) : Effect.fail(cause)), (seen) => {
  const execution = executionOf(runId);
  return execution.closed = seen ?? execution.closed;
});
export const hasClosed = (runId) => Effect.gen(function* () {
  if (!watched(runId)) return false;
  yield* recall(runId);
  const before = executionOf(runId).closed, closed = yield* looked(runId);
  if (closed !== before) yield* kept(runId).set(closed);
  return closed;
});
export const wanted = (runId) => Effect.flatMap(hasClosed(runId), (closed) => closed ? Effect.fail(executionOf(runId).refusal()) : Effect.void);
// The same for a script, which can wait an hour for its turn and looks after that. `still`: its other look at that moment. `run(check)`: the script.
export const inTurn = (runId, still, run) => Effect.gen(function* () {
  if (!watched(runId)) return yield* run(still);
  yield* recall(runId);
  const before = executionOf(runId).closed;
  const keep = Effect.gen(function* () { if (executionOf(runId).closed !== before) yield* kept(runId).set(executionOf(runId).closed); });
  const result = yield* Effect.catch(run(async () => {
    if (await Effect.runPromise(looked(runId))) throw executionOf(runId).refusal();
    await still();
  }), (cause) => Effect.andThen(keep, Effect.fail(cause)));
  yield* keep;
  return result;
});

// The sessions and questions with a last look before their start (`lastLook`) that T3 has started in this run, by its own list.
export const startedIn = (runId) => Effect.flatMap(patiently(exec("t3", ["workflow", "show", runId, "--json"])), ({ code, stdout, out }) => {
  if (code !== 0) return Effect.fail(new Error(`t3 workflow show ${runId}: ${out.trim()}`));
  const names = new Set(parsed("t3 workflow show", stdout).steps.map(({ name }) => name));
  return Effect.succeed([...names].filter((name) => ["checkout", "hints", "words", "writers", "open"].some((what) => names.has(`${name}/${what}`))));
});
// The last look before T3 gets the session or the question `name`, as the step `<name>/<what>`. The run can pause after it and before that start. The next
// execution then looks again. Once T3 has the session or the question, each later execution gets what that one saw. The store has this until the clean-up.
export const looks = (runId) => `looks/${runId}/`;
const Look = Schema.Struct({ id: Schema.String, seen: Schema.optional(Schema.String) });
export const lastLook = (runId, name, what, look) => Effect.gen(function* () {
  const { id, begun } = executionOf(runId);
  const kept = T3.store.entry(`${looks(runId)}${name}/${what}`, Schema.String);
  const again = Effect.gen(function* () {
    const seen = yield* look;
    if (seen !== undefined) yield* kept.set(seen);
    return { id, ...(seen !== undefined && { seen }) };
  });
  const first = yield* step(`${name}/${what}`, { returns: Look, retry: READ_RETRY }, again);
  if (first.id === id || (begun.has(name) && first.seen === undefined)) return first.seen;
  return (yield* step(`${name}/${what}/${id}`, { returns: Look, retry: READ_RETRY }, Effect.gen(function* () {
    if (!begun.has(name) && !(yield* startedIn(runId)).includes(name)) return yield* again;
    return first.seen === undefined ? { id } : { id, seen: Option.getOrNull(yield* kept.get) ?? first.seen };
  }))).seen;
});
// The one at the issue of the run, where it has one.
export const stillWanted = (runId, name) => watched(runId) ? lastLook(runId, name, "open", Effect.asVoid(wanted(runId))) : Effect.void;
