// T3 runs the body of a workflow again after each pause and restart, also after a wait for a place in a pool, and gives it
// the results in its journal. So what a step has seen can be days old when the next step begins, and nothing in the result
// says so. Each time a body begins it gets a name here, which a step can put into its result.
import { randomUUID } from "node:crypto";
import { exec } from "./exec.mjs";
import { patiently } from "./network.mjs";
import { parsed } from "./secrets.mjs";

const executions = new Map();
// `id`: the name of the present execution. `begun`: the sessions that this process knows T3 has started. `again`: the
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
// The issue whose closing ends the work of the run. `wanted` fails then. Whatever costs much or lasts begins with it: a session, another run, a
// script of a stand, a question, a publication. So it also counts for a step that has waited for a person.
export const watch = (runId, issue, wanted) => { Object.assign(executions.get(runId) ?? {}, { issue, wanted }); };
export const watched = (runId) => executionOf(runId).issue;
// What the last answer about that issue was, for a look that gets none: only an answer opens again what this process has seen closed.
export const knownClosed = (runId, closed) => {
  const execution = executions.get(runId);
  if (execution && closed !== undefined) execution.closed = closed;
  return execution?.closed ?? false;
};
export const wanted = (runId) => executionOf(runId).wanted ?? Effect.void;
// The same for the `check` of a script, which can wait an hour for its turn.
export const stillWanted = async (runId) => {
  if (!watched(runId)) return;
  const refusal = await Effect.runPromise(Effect.catch(Effect.as(wanted(runId), null), Effect.succeed));
  if (refusal) throw refusal;
};

// The sessions with a last look before their start (sessions/brief.mjs) that T3 has started in this run, by its own list.
export const startedSessions = (runId) => Effect.flatMap(patiently(exec("t3", ["workflow", "show", runId, "--json"])), ({ code, stdout, out }) => {
  if (code !== 0) return Effect.fail(new Error(`t3 workflow show ${runId}: ${out.trim()}`));
  const names = new Set(parsed("t3 workflow show", stdout).steps.map(({ name }) => name));
  return Effect.succeed([...names].filter((name) => ["checkout", "hints", "words", "writers", "open"].some((what) => names.has(`${name}/${what}`))));
});
