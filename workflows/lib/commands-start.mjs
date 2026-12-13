// A paused command gives up its concurrency slot. Reserve before reading the
// issue so that no other start can act on a journalled view of a free issue.
import { findRun, startRun } from "./shell.mjs";

const S = Schema;
const Claim = S.Struct({
  owner: S.NullOr(S.String), key: S.String, workflow: S.optional(S.String), program: S.optional(S.String),
});
const slot = (issue) => T3.store.entry(`github-starts/${encodeURIComponent(issue)}`, Claim);
const lookup = ({ workflow, key }) =>
  findRun({ workflow, keyPrefix: key }, (r) => r.key === key && r.workflow === workflow);

export const reserve = (issue, owner, key) => T3.store.transaction(Effect.gen(function* () {
  const entry = slot(issue);
  const held = Option.getOrNull(yield* entry.get);
  if (held?.owner === owner) return null;
  if (held?.owner) return `Another command holds this issue. Check \`t3 workflow show ${held.owner}\` and resume it if paused.`;
  if (held) {
    const run = yield* lookup(held);
    if (run?.endedAt === null) return `The ${held.workflow} \`${run.id}\` is still under way on this issue.`;
  }
  yield* entry.set({ owner, key });
  return null;
}));

export const dispatch = (owner, workflow, key, input) => Effect.gen(function* () {
  const entry = slot(input.issue);
  const held = yield* entry.update((current) => {
    const claim = Option.getOrNull(current);
    if (claim?.owner !== owner || claim.key !== key || (claim.workflow && claim.workflow !== workflow)) return claim ?? undefined;
    return { owner, workflow, key, ...(input.program ? { program: input.program } : {}) };
  });
  if (Option.getOrNull(held)?.owner !== owner || held.value.key !== key || held.value.workflow !== workflow)
    return yield* Effect.fail(new Error(`Lost the start reservation for ${input.issue}`));
  const prior = yield* lookup(held.value);
  return prior?.id ?? (yield* startRun(workflow, key, input));
});

// A stop can arrive before the reply on the issue, even after a lost start response.
export const pendingStart = (issue) => Effect.gen(function* () {
  const held = Option.getOrNull(yield* slot(issue).get);
  if (!held?.workflow) return null;
  const run = yield* lookup(held);
  if (run?.endedAt !== null) return null;
  const id = held.workflow === "program" ? held.program ?? run.id.slice(0, 8) : run.id;
  return { workflow: held.workflow, id, started: run.id, part: false };
});

// Only a completed command has delivered its marker. Keep an interrupted
// dispatch discoverable by exact key until the run ends.
export const finishCommand = (end) => Effect.gen(function* () {
  for (const { key, value } of yield* T3.store.entries("github-starts/", Claim)) {
    if (value.owner !== end.id) continue;
    yield* T3.store.entry(key, Claim).update((current) => {
      const claim = Option.getOrNull(current);
      if (claim?.owner !== end.id) return claim ?? undefined;
      if (claim.workflow && end.outcome !== "completed") return { ...claim, owner: null };
    });
  }
});
