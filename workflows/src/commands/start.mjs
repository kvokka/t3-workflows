// A paused command gives up its concurrency slot. Reserve before reading the
// issue so that no other start can act on a journalled view of a free issue.
import { isDeepStrictEqual } from "node:util";
import { includeSuccessors } from "../program/stop.mjs";
import { findRun, retiredWithoutCleanup, showRun, startRun } from "../runs/runs.mjs";

const S = Schema;
const Claim = S.Struct({
  owner: S.NullOr(S.String), key: S.String, workflow: S.optional(S.String), program: S.optional(S.String),
});
const slot = (issue) => T3.store.entry(`github-starts/${encodeURIComponent(issue)}`, Claim);
const reservation = (issue) => Effect.map(slot(issue).get, Option.getOrNull);
const lookup = ({ workflow, key }) =>
  findRun({ workflow, keyPrefix: key }, (r) => r.key === key && r.workflow === workflow);

// Keep the veto through another command taking the issue. A replay can be at
// dispatch or already at the step posting its start marker.
const veto = (owner) => T3.store.entry(`github-stops/${owner}`, S.Struct({ key: S.String, url: S.String }));
const stopped = (owner, key) => Effect.map(veto(owner).get, (saved) =>
  Option.getOrNull(saved)?.key === key ? saved.value.url : null);
export const unlessStopped = (owner, key, action) =>
  Effect.flatMap(stopped(owner, key), (stop) => stop ? Effect.succeed(null) : action);

// Cancellation releases the command slot while an accepted start can still be
// in flight. The step and onEnd both reconcile a lost reply before cleanup.
const cancelStopped = ({ owner, key, workflow }) => Effect.gen(function* () {
  const url = yield* stopped(owner, key);
  if (!url) return;
  const run = yield* lookup({ workflow, key });
  if (run?.endedAt === null) yield* T3.cancel(run.id, `The owner stopped it: ${url}`);
});

// GitHub's numeric comment id orders commands even when the first read failed.
// Keep one cursor per issue after both the reservation and the veto are gone.
const latest = (issue) => T3.store.entry(`github-commands/${encodeURIComponent(issue)}`, S.Number);
export const current = ({ issue, id }, action) => Effect.flatMap(latest(issue).get, (last) =>
  Option.getOrNull(last) === id ? action : Effect.succeed(null));

export const Admission = S.NullOr(S.Struct({ busy: S.NullOr(S.String), held: S.NullOr(Claim) }));
export const admit = ({ issue, id, url }, owner, key, command) => {
  const stopping = command === "stop" || command === "stop!";
  const action = Effect.gen(function* () {
    const last = yield* latest(issue).update((saved) => Math.max(id, Option.getOrNull(saved) ?? 0));
    if (last.value !== id) return null;
    const busy = stopping ? null : yield* reserve(issue, owner, key, command === "resume");
    const held = stopping || busy ? yield* reservation(issue) : null;
    if (command === "stop!" && held?.owner) yield* veto(held.owner).set({ key: held.key, url });
    return { busy, held };
  });
  // A stop records its position and its veto together. A start also needs
  // non-store reads to reconcile the previous dispatch.
  return stopping ? T3.store.transaction(action) : action;
};

const reserve = (issue, owner, key, going) => Effect.gen(function* () {
  const held = yield* reservation(issue);
  if (held?.owner === owner) return null;
  if (held?.owner) {
    const { run, steps } = yield* showRun(held.owner);
    const retired = run.retired || retiredWithoutCleanup(run, steps.find((s) => s.name === "onEnd"));
    if (!retired && steps.some((s) => s.name === "start" && s.status === "running"))
      return `Start still in progress. Check \`t3 workflow show ${held.owner}\`.`;
    if (run.endedAt === null && !retired && !(yield* stopped(held.owner, held.key)))
      return `Another command holds this issue. Check \`t3 workflow show ${held.owner}\` and resume it if paused.`;
  }
  if (held?.workflow) {
    const pending = yield* pendingStart(held);
    if (pending && !(going && (yield* showRun(pending.live[0])).run.retired))
      return `The ${held.workflow} \`${pending.live[0]}\` is still under way on this issue.`;
  }
  // onEnd can release a cancelled command while we inspect it. A retired
  // command, once cancelled, never runs onEnd at all.
  const next = yield* slot(issue).update((current) =>
    isDeepStrictEqual(Option.getOrNull(current), held) ? { owner, key } : Option.getOrNull(current) ?? undefined);
  if (Option.getOrNull(next)?.owner !== owner)
    return yield* Effect.fail(new Error(`The start reservation changed for ${issue}`));
  return null;
});

// `refusal` is the last look at the command before its run starts: what speaks against it, or null. A run it has started
// already is found first.
export const Started = S.NullOr(S.Struct({ run: S.optional(S.String), ended: S.optional(S.String), told: S.optional(S.String) }));
export const dispatch = (owner, workflow, key, input, refusal) => unlessStopped(owner, key, Effect.gen(function* () {
  const entry = slot(input.issue);
  // T3 takes the same key for the same run, and a person can give theirs any. This command starts nothing before it has
  // recorded what it starts.
  const before = yield* reservation(input.issue);
  const other = before?.owner === owner && !before.workflow ? yield* lookup({ workflow, key }) : null;
  if (other) return { ended: `Nothing started. The run ${other.id} has the key ${key} of this command, and another start gave it that` };
  const held = yield* entry.update((current) => {
    const claim = Option.getOrNull(current);
    if (claim?.owner !== owner || claim.key !== key || (claim.workflow && claim.workflow !== workflow)) return claim ?? undefined;
    return { owner, workflow, key, ...(input.program ? { program: input.program } : {}) };
  });
  if (Option.getOrNull(held)?.owner !== owner || held.value.key !== key || held.value.workflow !== workflow)
    return yield* Effect.fail(new Error(`Lost the start reservation for ${input.issue}`));
  const prior = yield* lookup(held.value);
  if (prior) return { run: prior.id };
  const refused = yield* refusal;
  if (refused) return refused;
  return { run: yield* Effect.ensuring(startRun(workflow, key, input), Effect.orDie(cancelStopped(held.value))) };
}));

// A stop or resume can arrive before the reply on the issue, even after a lost start response.
export const pendingStart = (held) => Effect.gen(function* () {
  const run = yield* lookup(held);
  if (!run) return null;
  const program = held.workflow === "program";
  const id = program ? held.program ?? run.id.slice(0, 8) : run.id;
  const found = { workflow: held.workflow, id, started: run.id, part: false };
  const current = run.endedAt === null ? [run.id] : [];
  const chains = [run.id];
  const live = program ? yield* includeSuccessors(id, chains, current) : current;
  return live.length ? { found, live, chains } : null;
});

// Only a completed command has delivered its marker. Keep an interrupted
// dispatch discoverable by exact key until the run ends.
export const finishCommand = (end) => Effect.gen(function* () {
  for (const { key, value } of yield* T3.store.entries("github-starts/", Claim)) {
    if (value.owner !== end.id) continue;
    if (value.workflow) yield* cancelStopped(value);
    yield* T3.store.entry(key, Claim).update((current) => {
      const claim = Option.getOrNull(current);
      if (!isDeepStrictEqual(claim, value)) return claim ?? undefined;
      if (claim.workflow && end.outcome !== "completed") return { ...claim, owner: null };
    });
  }
  yield* veto(end.id).delete;
});
