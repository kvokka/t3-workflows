// The first run or an explicit restart owns the chain. A successor's key identifies
// that chain even before the run has a tag or its predecessor has a start reply.
import { PROGRAM, tagOf } from "./program-keys.mjs";
import { findRun, runLink, runsOf } from "./shell.mjs";

export const stopOf = (chain) => T3.store.entry(`program-stops/${chain}`, Schema.Struct({
  url: Schema.String, hard: Schema.Boolean,
}));

export const successorKey = (id, n, chain) => `${id}/m${n}/${chain}`;
const successorChain = (id, key) => key?.startsWith(`${id}/m`)
  ? /^\d+\/([^/]+)$/.exec(key.slice(id.length + 2))?.[1] : undefined;
const successors = (id) => Effect.map(runsOf({ workflow: PROGRAM, keyPrefix: `${id}/m` }), (runs) =>
  runs.filter((r) => successorChain(id, r.key)));

export const programRuns = ({ id, started }) => Effect.gen(function* () {
  const runs = yield* runsOf({ workflow: PROGRAM, tag: tagOf(id) });
  if (started ? !runs.some((r) => r.id === started) : !runs.length) {
    const first = yield* findRun({ workflow: PROGRAM }, (r) => started ? r.id === started : r.id.startsWith(id));
    if (first) runs.push(first);
  }
  runs.push(...(yield* successors(id)));
  const active = runs.filter((r) => r.endedAt === null);
  return {
    live: [...new Set(active.map((r) => r.id))],
    chains: [...new Set(active.map((r) => successorChain(id, r.key) ?? r.id))],
  };
});

export const stopProgram = (chains, url, hard) =>
  Effect.asVoid(Effect.all(chains.map((chain) => stopOf(chain).update((current) =>
    Option.getOrNull(current)?.hard ? current.value : { url, hard }))));

export const continueProgram = (chains) =>
  Effect.asVoid(Effect.all(chains.map((chain) => stopOf(chain).update((current) =>
    Option.getOrNull(current)?.hard ? current.value : undefined))));

// Once the intent is durable, a later successor stops at entry. One which
// already passed that check must be included in the cancellation tree.
export const includeSuccessors = (id, chains, live) => Effect.gen(function* () {
  const next = yield* successors(id);
  const targets = new Set(live);
  for (const run of next)
    if (run.endedAt === null && chains.includes(successorChain(id, run.key))) targets.add(run.id);
  return [...targets];
});

// next may have been accepted even if its reply never reached this run.
export const cancelHandoff = (id, chain, self) => Effect.gen(function* () {
  yield* stopProgram([chain], runLink(self, "Cancelled run"), true);
  for (const successor of yield* includeSuccessors(id, [chain], []))
    if (successor !== self) yield* T3.cancel(successor, `Program run ${self} was cancelled during handoff`);
});
