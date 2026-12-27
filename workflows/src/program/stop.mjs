// The first run or an explicit restart owns the chain. The key of a successor that a run of the chain
// started identifies that chain even before the run has a tag or its predecessor has a start reply.
import { tagOf } from "../engine/keys.mjs";
import { runLink } from "../engine/links.mjs";
import { findRun, PROGRAM, runsOf, startedRuns } from "../runs/runs.mjs";

const stopOf = (chain) => T3.store.entry(`program-stops/${chain}`, Schema.Struct({
  url: Schema.NullOr(Schema.String), hard: Schema.Boolean, command: Schema.optional(Schema.Number),
}));
export const stopUrl = (chain) => Effect.map(stopOf(chain).get, (intent) => Option.getOrNull(intent)?.url ?? null);

export const successorKey = (id, n, chain) => `${id}/m${n}/${chain}`;
const chainIn = (id, key) => /^\d+\/([^/]+)$/.exec(key.slice(`${id}/m`.length))?.[1];
// Each with its `chain`. A run to which somebody else gave such a key is none of them.
export const successors = (id) => Effect.map(startedRuns(PROGRAM, `${id}/m`), (runs) =>
  runs.map((r) => ({ ...r, chain: chainIn(id, r.key) })).filter((r) => r.chain));
// The chain of the run `self`: the one its input names (`given`) if a run there handed it the milestone, else its own.
export const chainOf = (id, given, self) => Effect.gen(function* () {
  if (!given) return self;
  const key = successorKey(id, given.milestone, given.first);
  const handed = (yield* startedRuns(PROGRAM, key)).some((run) => run.id === self && run.key === key);
  return handed ? given.first : self;
});

// The first run gives the program its id, and has its tag soon after. One with a tag is of the program that the tag names.
// Several runs can begin with the same id, and the issue tells them apart.
export const untagged = (id) => Effect.map(runsOf({ workflow: PROGRAM }), (runs) => runs.filter((r) => r.id.slice(0, 8) === id && !r.tags?.length));

export const inTime = (run, boundary) =>
  !boundary || (!boundary.rejected.has(run.id) &&
    Date.parse(run.startedAt) < boundary.at + (run.id === boundary.marked ? 1000 : 0));

// The runs of the program `id` that a command on an issue is for, by `reporters` of that issue. The run `started`, which the
// issue names as started there, counts with its successors whatever the issue of the program is.
export const programRuns = ({ id, started }, boundary, { own, here }) => Effect.gen(function* () {
  const runs = yield* runsOf({ workflow: PROGRAM, tag: tagOf(id) });
  if (started ? !runs.some((r) => r.id === started) : own && !runs.length)
    runs.push(...yield* (started ? Effect.map(findRun({ workflow: PROGRAM }, (r) => r.id === started), (run) => run ? [run] : []) : untagged(id)));
  const next = yield* successors(id);
  runs.push(...next);
  const chains = new Map(next.map((r) => [r.id, r.chain]));
  const chain = (r) => chains.get(r.id) ?? r.id;
  const meant = new Set();
  for (const r of runs) if (r.endedAt === null && ((started && chain(r) === started) || (yield* here(r.id)))) meant.add(r.id);
  let active = runs.filter((r) => meant.has(r.id));
  if (boundary) {
    // A direct restart or a command on another issue has no entry in this
    // issue's cursor. Only automatic milestones can follow the stop in time.
    const candidates = new Set(active.map(chain));
    const first = runs.filter((r) => candidates.has(r.id) && inTime(r, boundary));
    const target = first.find((r) => r.id === started) ?? first[0];
    active = active.filter((r) => chain(r) === target?.id);
  }
  return {
    live: [...new Set(active.map((r) => r.id))],
    chains: [...new Set(active.map(chain))],
  };
});

const hardStop = (chains, url) =>
  Effect.asVoid(Effect.all(chains.map((chain) => stopOf(chain).update((current) =>
    Option.getOrNull(current)?.hard ? current.value : { url, hard: true }))));

// The same by a command. False where a newer command has decided about one of the chains since. A stop that this command has
// set already holds, whatever came later.
export const stopNow = (chains, { id, url }, newest) => T3.store.transaction(Effect.gen(function* () {
  const last = [];
  for (const chain of chains) last.push(Option.getOrNull(yield* stopOf(chain).get));
  if (last.every((stop) => stop?.hard && stop.url === url)) return true;
  if ((yield* newest) === null || last.some((stop) => stop && !stop.hard && stop.command > id)) return false;
  yield* hardStop(chains, url);
  return true;
}));

// A parent and its sub-issues share the chain but have separate start slots.
// Withdrawing a stop must keep the command ID even when there was no stop.
export const setStop = (chains, { id, url }, stop) => T3.store.transaction(Effect.gen(function* () {
  for (const chain of chains) {
    const last = Option.getOrNull(yield* stopOf(chain).get);
    if (last?.hard || last?.command > id) return false;
  }
  for (const chain of chains)
    yield* stopOf(chain).set({ command: id, url: stop ? url : null, hard: false });
  return true;
}));

export const afterResume = (chains, id, action) => Effect.gen(function* () {
  for (const chain of chains)
    if (Option.getOrNull(yield* stopOf(chain).get)?.command !== id) return null;
  return yield* action;
});

// Once the intent is durable, a later successor stops at entry. One which
// already passed that check must be included in the cancellation tree.
export const includeSuccessors = (id, chains, live) => Effect.gen(function* () {
  const next = yield* successors(id);
  const targets = new Set(live);
  for (const run of next)
    if (run.endedAt === null && chains.includes(run.chain)) targets.add(run.id);
  return [...targets];
});

// next may have been accepted even if its reply never reached this run.
export const cancelHandoff = (id, chain, self) => Effect.gen(function* () {
  yield* hardStop([chain], runLink(self, "Cancelled run"));
  for (const successor of yield* includeSuccessors(id, [chain], []))
    if (successor !== self) yield* T3.cancel(successor, `Program run ${self} was cancelled during handoff`);
});
