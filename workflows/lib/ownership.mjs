// A paused run keeps its checkout. A T3 pool alone returns the slot on pause and on
// cancellation, before the last script has left. Keep the chain of waiting runs per real path.
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { worktreesIn } from "./project.mjs";
import { Stand, git, settled, showRun } from "./shell.mjs";

export const worktrees = (path) => Effect.tryPromise({ try: () => worktreesIn(path), catch: (cause) => cause });

export const canonical = (path) => Effect.tryPromise({
  try: async () => {
    if (!isAbsolute(path)) throw new Error(`Expected an absolute path: ${path}`);
    return realpath(path);
  },
  catch: (cause) => cause,
});

const commonDir = (path) => Effect.gen(function* () {
  const [top, common] = (yield* git(path, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir")).split("\n");
  if (top !== path) return yield* Effect.fail(new Error(`${path} is not a Git root`));
  return yield* canonical(common);
});

// Check both roots even if Git lists the path. A folder may have been replaced on disk.
export const verifyTree = (repo, path) => Effect.gen(function* () {
  const common = yield* commonDir(yield* canonical(repo));
  if ((yield* canonical(path)) !== path || (yield* commonDir(path)) !== common)
    return yield* Effect.fail(new Error(`${path} is not a worktree of ${repo}`));
  return common;
});

// A payload naming a parent is no proof of a handoff. The child can reach setup while
// T3.start is still returning its id to the parent's step.
const handoff = (parent, id) => Effect.gen(function* () {
  for (let i = 0; ; i++) {
    const { run, steps } = yield* showRun(parent);
    if (run.endedAt !== null || run.retired) break;
    const starts = steps.filter((s) => s.name.endsWith("/start"));
    if (starts.some((s) => s.status === "completed" && s.result === id)) return;
    if (i >= 10 || !starts.some((s) => s.status === "running" || s.result === null)) break;
    yield* Effect.promise(() => delay(200));
  }
  return yield* Effect.fail(new Error(`Run ${parent} did not hand the worktree to ${id}`));
});

const owners = (path) => T3.store.entry(`worktrees${path}`, Schema.Array(Schema.String));
const same = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);

// Check the journal outside the transaction. Replace exactly the chain we checked, or
// lose the race. The same step replayed before its result was recorded already owns it.
export const claim = (path, { id, parent }) => Effect.gen(function* () {
  if (!id) return yield* Effect.fail(new Error("A worktree claim needs a run id"));
  const entry = owners(path);
  const before = Option.getOrNull(yield* entry.get) ?? [];
  const stack = [...before];
  while (stack.length && stack.at(-1) !== parent) {
    const other = stack.at(-1);
    if (other === id) return;
    const shown = yield* showRun(other);
    if (shown.run.endedAt === null)
      return yield* Effect.fail(new Error(`${path} belongs to run ${other} (${shown.run.status})`));
    yield* settled(other, { shown });
    if ((yield* T3.store.entries(`stands/${other}/`, Stand)).length)
      return yield* Effect.fail(new Error(`${path} still belongs to a stand of run ${other}. Check t3 workflow show ${other}`));
    stack.pop();
  }
  if (parent) {
    if (stack.at(-1) !== parent) return yield* Effect.fail(new Error(`${parent} does not own ${path}`));
    yield* handoff(parent, id);
  }
  const after = [...stack, id];
  const current = yield* entry.update((value) => {
    const held = Option.getOrNull(value) ?? [];
    return same(held, before) ? after : held;
  });
  if (!same(current.value, after)) return yield* Effect.fail(new Error(`Another run claimed ${path}`));
});

// Normal cleanup removes just this run. A cancelled or retired owner stays visible until
// the next claimant has checked its cleanup, including turns T3 is still trying to stop.
export const release = (id) => Effect.gen(function* () {
  for (const { key, value } of yield* T3.store.entries("worktrees/", Schema.Array(Schema.String))) {
    if (!value.includes(id)) continue;
    yield* T3.store.entry(key, Schema.Array(Schema.String)).update((current) => {
      const rest = Option.getOrNull(current)?.filter((other) => other !== id);
      return rest?.length ? rest : undefined;
    });
  }
});
