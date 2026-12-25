// T3 runs the body of a workflow again after each pause and restart, also after a wait for a place in a pool, and gives it
// the results in its journal. So what a step has seen can be days old when the next step begins, and nothing in the result
// says so. Each time a body begins it gets a name here, which a step can put into its result.
import { randomUUID } from "node:crypto";
import { exec } from "./exec.mjs";

const executions = new Map();
// `id`: the name of the present execution. `begun`: the sessions that this process knows T3 has started, each with the time
// of its end, null where this process does not know one. `again`: the process has seen the body before. The empty one is for
// what runs outside a run.
const NONE = { id: "", begun: new Map(), again: true };
export const executionOf = (runId) => executions.get(runId) ?? NONE;
export const beginExecution = (runId) => {
  const before = executions.get(runId);
  const execution = { id: randomUUID().slice(0, 8), begun: before?.begun ?? new Map(), again: !!before };
  executions.set(runId, execution);
  return execution;
};
export const endExecution = (runId) => executions.delete(runId);

// The sessions with a look at their worktree (sessions/brief.mjs) that T3 has started in this run, by its own list.
export const startedSessions = (runId) => Effect.flatMap(exec("t3", ["workflow", "show", runId, "--json"]), ({ code, stdout, out }) => {
  if (code !== 0) return Effect.fail(new Error(`t3 workflow show ${runId}: ${out.trim()}`));
  const { steps } = JSON.parse(stdout);
  const names = new Set(steps.map(({ name }) => name));
  return Effect.succeed(steps.filter(({ name }) => names.has(`${name}/checkout`)).map(({ name, endedAt }) => ({ name, ended: endedAt ?? null })));
});
export const Started = Schema.Array(Schema.Struct({ name: Schema.String, ended: Schema.NullOr(Schema.String) }));
