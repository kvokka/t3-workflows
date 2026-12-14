// A paused run keeps its checkout. A T3 pool alone returns the slot on pause and on
// cancellation, before the last script has left. Keep the chain of waiting runs per real path.
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { commonDir, worktreesIn } from "./project.mjs";
import { isAncestor } from "./project-revisions.mjs";
import { step } from "./step.mjs";
import { Stand, binding, exec, findRun, settled, showRun, tree } from "./shell.mjs";

export const worktrees = (path) => Effect.tryPromise({ try: () => worktreesIn(path), catch: (cause) => cause });

export const canonical = (path) => Effect.tryPromise({
  try: async () => {
    if (!isAbsolute(path)) throw new Error(`Expected an absolute path: ${path}`);
    return realpath(path);
  },
  catch: (cause) => cause,
});

const commonOf = (path) => Effect.tryPromise({ try: () => commonDir(path), catch: (cause) => cause });

// Check both roots even if Git lists the path. A folder may have been replaced on disk.
export const verifyTree = (repo, path) => Effect.gen(function* () {
  const common = yield* commonOf(yield* canonical(repo));
  const actual = yield* Effect.mapError(canonical(path), (cause) => cause.code === "ENOENT"
    ? new Error(`Missing worktree ${path}. Restore the directory or run git worktree repair with its new path in ${repo}, then retry.`)
    : cause);
  if (actual !== path || (yield* commonOf(path)) !== common)
    return yield* Effect.fail(new Error(`${path} is not a worktree of ${repo}`));
  return common;
});

export const ancestor = (path, from, to) =>
  Effect.tryPromise({ try: () => isAncestor(path, from, to), catch: (cause) => cause });

// A caller can accept unfinished work. Neither that nor a shared base authorizes another checkout.
export const onBranch = ({ project, common, worktree, branch, base, clean }, head) => Effect.gen(function* () {
  if (project) {
    const actual = yield* verifyTree(project, worktree);
    if (common && actual !== common) return yield* Effect.fail(new Error(`Restore the original repository in ${worktree}`));
  }
  const current = yield* tree(worktree);
  if ((branch && current.branch !== branch) || (head && current.head !== head) || (clean && current.dirty))
    return yield* Effect.fail(new Error(`Expected ${clean ? "a clean " : ""}${branch} in ${worktree}${head ? " at " + head : ""}, found ${current.branch} at ${current.head} with ${current.dirty} uncommitted paths`));
  if (base && base !== current.head && !(yield* ancestor(worktree, base, current.head)))
    return yield* Effect.fail(new Error(`HEAD ${current.head} in ${worktree} does not descend from ${base}`));
  return current;
});

// A lost start reply can pause the parent. Only a matching reservation waits for it.
// The wait survives a restart and ends on cancellation. No checkout is claimed while waiting.
// A parent that stays paused pauses this run too: its last check fails, and a resume repeats it.
const HANDOFF_WAITS = 23; // three of a second, then ten minutes
export const awaitHandoff = ({ run: parent, key }, workflow, id) => Effect.gen(function* () {
  for (let i = 0; ; i++) {
    const ready = yield* step(`handoff/${i}`, { returns: Schema.Boolean }, Effect.gen(function* () {
      const link = Option.getOrNull(yield* binding({ workflow, key }).get);
      if (link?.parent !== parent || link.workflow !== workflow || link.key !== key || (link.id && link.id !== id))
        return yield* Effect.fail(new Error(`No reservation for ${workflow} ${key} from ${parent} to ${id}`));
      if (link.id === id) return true;
      if (!(yield* findRun({ workflow, keyPrefix: key }, (r) => r.key === key && r.id === id)))
        return yield* Effect.fail(new Error(`Cannot verify ${workflow} ${key} as ${id}`));
      if (i >= HANDOFF_WAITS)
        return yield* Effect.fail(new Error(`Run ${parent} has not recorded that it started ${id}. Resume it, then resume this run.`));
      return false;
    }));
    if (ready) return;
    yield* T3.sleep(`handoff/wait/${i}`, i < 3 ? "1 second" : "30 seconds");
  }
});

const owners = (path) => T3.store.entry(`worktrees${path}`, Schema.Array(Schema.String));
const same = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);

// Check the journal outside the transaction. Replace exactly the chain we checked, or
// lose the race. The same step replayed before its result was recorded already owns it.
export const claim = (path, { id, parent, workflow, key }) => Effect.gen(function* () {
  if (!id) return yield* Effect.fail(new Error("A worktree claim needs a run id"));
  const entry = owners(path);
  const before = Option.getOrNull(yield* entry.get) ?? [];
  const stack = [...before];
  while (stack.length && stack.at(-1) !== parent) {
    const other = stack.at(-1);
    if (other === id) break;
    const shown = yield* showRun(other);
    if (shown.run.endedAt === null)
      return yield* Effect.fail(new Error(`${path} belongs to run ${other} (${shown.run.status})`));
    yield* settled(other, { shown });
    if ((yield* T3.store.entries(`stands/${other}/`, Stand)).length)
      return yield* Effect.fail(new Error(`${path} still belongs to a stand of run ${other}. Check t3 workflow show ${other}`));
    stack.pop();
  }
  // An orphaned command can hold the checkout past onEnd. Keep the old claim until
  // the same lock admits us. A cancelled setup may never have created the directory.
  if (stack.length < before.length) {
    const actual = yield* Effect.catch(canonical(path), (e) => e.code === "ENOENT" ? Effect.succeed(null) : Effect.fail(e));
    if (actual) {
      if (actual !== path) return yield* Effect.fail(new Error(`Expected ${path}, found ${actual}`));
      const waited = yield* exec("true", [], path, undefined, path);
      if (waited.code) return yield* Effect.fail(new Error(`Cannot lock ${path}: ${waited.out.trim()}`));
    }
  }
  if (stack.at(-1) === id) return;
  if (parent) {
    if (stack.at(-1) !== parent) return yield* Effect.fail(new Error(`${parent} does not own ${path}`));
    const { run } = yield* showRun(parent);
    const link = Option.getOrNull(yield* binding({ workflow, key }).get);
    if (run.endedAt !== null || run.retired || link?.parent !== parent || link.id !== id)
      return yield* Effect.fail(new Error(`Run ${parent} did not hand the worktree to ${id}`));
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
