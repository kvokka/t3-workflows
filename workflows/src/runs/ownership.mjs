// A paused run keeps its checkout. A T3 pool alone returns the slot on pause and on
// cancellation, before the last script has left. Keep the chain of waiting runs per real path.
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterOthers, exec, traceOf } from "../engine/exec.mjs";
import { forPerson, step, tryPromise, withAdvice } from "../engine/step.mjs";
import { bearsMark, endOf, heldFrom, isStill } from "../git/holders.mjs";
import { commonDir, isAncestor, optional } from "../git/read.mjs";
import { worktreesIn } from "../git/registry.mjs";
import { besideCommits, git, headAt, lacks, lost as wentAfter, newerPath, tree } from "../git/tree.mjs";
import { acceptanceOf, binding, byKey, settled, showRun, SOON } from "./runs.mjs";
import { keepIgnored, noted } from "./words.mjs";

export const worktrees = (path) => tryPromise(() => worktreesIn(path));

export const canonical = (path) => tryPromise(async () => {
  if (!isAbsolute(path)) throw new Error(`Expected an absolute path: ${path}`);
  return realpath(path);
});

const commonOf = (path) => tryPromise(() => commonDir(path));

// A person can move the worktree of a run away or put something else there.
const lost = (message, advice, more) => withAdvice(message, advice, { lost: true, ...more });
const noRepository = (said) => /not a git repository/.test(said);
const commonAt = (path) => Effect.mapError(Effect.flatMap(placeAt(path), commonOf), (cause) => noRepository(cause.message) ? lost(`${path} is no Git repository`, "Put the one of the run back") : cause);
export const placeAt = (path) => Effect.mapError(canonical(path), (cause) => cause.code === "ENOENT"
  ? lost(`Missing worktree ${path}`, "Put it back there", { missing: true }) : cause);
// Check both roots even if Git lists the path. A folder may have been replaced on disk.
export const verifyTree = (repo, path) => Effect.gen(function* () {
  const common = yield* commonAt(repo);
  if ((yield* placeAt(path)) !== path || (path !== repo && (yield* commonAt(path)) !== common))
    return yield* Effect.fail(lost(`${path} is not a worktree of ${repo}`, "Put the one of the run back"));
  return common;
});

// Git's private folder for this checkout, once nothing works there any more: neither a post-checkout hook nor a script that
// outlived its worker. What a caller sees of the checkout after that is no half of something.
export const privateDir = (path) => Effect.flatMap(Effect.andThen(placeAt(path), afterOthers(path, "git", ["rev-parse", "--absolute-git-dir"])), ({ code, stdout, out }) =>
  code === 0 ? Effect.succeed(stdout.replace(/\n$/, "")) : Effect.fail(noRepository(out)
    ? lost(`${path} is no worktree any more`, "Put the one of the run back") : new Error(`git rev-parse in ${path}: ${out.trim()}`)));
export const madeFor = (path, creator) => Effect.gen(function* () {
  const dir = yield* privateDir(path);
  return yield* tryPromise(() => bearsMark(dir, path, creator));
});
// A person can have put another worktree at the place of one that a workflow made.
const foreign = (path, creator) => Effect.fail(forPerson(new Error(`${path} was not created by ${creator}, so nothing in it changes. Put that worktree back and retry. If it is gone, cancel this run, free the path and go on in a new run.`)));
export const verifyMade = (path, creator) => Effect.flatMap(madeFor(path, creator), (made) => made ? Effect.void : foreign(path, creator));
const stands = ({ worktree, creator, common }) => Effect.flatMap(tryPromise(() => isStill(worktree, { creator, common })), (still) =>
  still ? Effect.void : creator ? foreign(worktree, creator) : Effect.fail(lost(`${worktree} is in another repository now`, "Restore the original repository there")));
// The state of the checkout `place`, whose creator or repository the caller has just verified. That can have gone right before this look at its files, and
// what the run then takes for its own work would be of somebody else.
export const treeOfOwn = (place) => Effect.tap(tree(place.worktree), () => stands(place));
// The same once more before the run writes something about that state or beside it, when nothing works there any more.
export const verifyStill = (place) => Effect.andThen(privateDir(place.worktree), stands(place));

export const ancestor = (path, from, to) => tryPromise(() => isAncestor(path, from, to));
// Why the work of a run can't go on from `head`, null for nothing: it belongs on top of `base`.
export const belowBase = ({ worktree, base }, head) => Effect.map(head === base ? Effect.succeed(true) : ancestor(worktree, base, head), (yes) =>
  yes ? null : `HEAD ${head} in ${worktree} does not descend from ${base}`);
const DETACHED = "(detached)"; // the branch in the status of Git
// Whether Git is in the middle of a rebase of `branch` there. It then has no branch checked out and keeps the name aside.
export const rebasing = (worktree, branch) => Effect.gen(function* () {
  for (const state of ["rebase-merge", "rebase-apply"]) {
    const file = yield* git(worktree, "rev-parse", "--path-format=absolute", "--git-path", `${state}/head-name`);
    if ((yield* tryPromise(() => readFile(file, "utf8").catch(optional)))?.trim() === `refs/heads/${branch}`) return true;
  }
  return false;
});
// How a person gets the checkout there back to `branch`, the first of `branches`, where one of them can be in a rebase.
export const wayBack = (worktree, branches) => Effect.gen(function* () {
  for (const branch of branches) if (yield* rebasing(worktree, branch)) {
    yield* keepIgnored(worktree, branch); // the rule for a file can go with the rebase
    return endOf("rebase", worktree, branch);
  }
  return branches.length > 1 ? "Switch back" : `Switch back to ${branches[0]}`;
});

// Fails while the worktree `own` can't get `branch`, before anything there changes for it (`heldFrom`).
export const freeIn = (repo, branch, own) => Effect.flatMap(tryPromise(() => heldFrom(repo, branch, own)), (held) => held ? Effect.fail(withAdvice(held.why, held.advice)) : Effect.void);

// A caller can accept unfinished work. Neither that nor a shared base authorizes another checkout. `creator`: who made the
// worktree, where a workflow did. `left`: the uncommitted paths have to be as in this `Tree`, none with `clean`. With
// `mended` a person can have committed some of them, and no other can be missing. `rebase`: also in the middle of a rebase of that branch, as a
// session that was cut short can leave it.
export const onBranch = ({ project, common, worktree, branch, base, clean, left = clean ? { dirty: 0 } : undefined, mended, creator, rebase }, head) => Effect.gen(function* () {
  let actual;
  if (project) {
    actual = yield* verifyTree(project, worktree);
    if (common && actual !== common) return yield* Effect.fail(lost(`${worktree} is in another repository now`, "Restore the original repository there"));
  } else yield* placeAt(worktree);
  if (creator) yield* verifyMade(worktree, creator);
  const current = yield* treeOfOwn({ worktree, creator, common: actual });
  const elsewhere = branch && current.branch !== branch && !(rebase && current.branch === DETACHED && (yield* rebasing(worktree, branch)));
  const { work = [] } = current;
  const since = left && mended && current.head !== left.head ? yield* besideCommits(worktree, current, left) : null;
  const known = !left || (since ? !since.strange : work.every((path) => left.work?.includes(path))); // nothing of somebody else is there
  const same = left && known && (current.dirty === left.dirty || (since && !since.gone));
  const changed = left && !same;
  if (elsewhere || (head && current.head !== head) || changed)
    return yield* Effect.fail(withAdvice(`Expected ${left?.dirty === 0 ? "a clean " : ""}${branch} in ${worktree}${head ? " at " + head : ""}${left?.dirty ? ` with ${left.dirty} uncommitted paths as they were` : ""}, ` +
      `found ${current.branch} at ${current.head} with ${current.dirty} uncommitted paths${changed && current.dirty === left.dirty ? ", changed since" : ""}`, !elsewhere ? "Move your work away"
        : current.branch === DETACHED && (yield* rebasing(worktree, branch)) ? yield* wayBack(worktree, [branch]) : `Move your work away and switch back to ${branch}`, {
      ...(elsewhere && { on: current.branch }),
      ...(left?.dirty && !elsewhere && (!head || current.head === head) && { work: { worktree, branch, left, current, gone: known } }) }));
  if (base && base !== current.head && !(yield* ancestor(worktree, base, current.head)))
    return yield* Effect.fail(new Error(`HEAD ${current.head} in ${worktree} does not descend from ${base}`));
  return current;
});

// `effect` finds the checkout as the run `id` left it (`onBranch`). Another state there is of somebody else, whom `advice` of the error
// tells what to do. What the run had left uncommitted (`work`) can be gone for good, by an edit or a deletion. So the person can
// also let the run go on with what is there now, and the effect then gives that. `because`: what would happen otherwise.
// `holder`: whose word of a person counts, where that is not the run `id` alone.
const moveAway = (id, command) => `Move your work away, then run t3 workflow resume ${id}${command ? `. If all of it belongs to the run, first run ${command}` : ""}`;
export const asLeft = (id, effect, because = "", holder = id) => Effect.catch(effect, (cause) => Effect.gen(function* () {
  if (!cause.advice) return yield* Effect.fail(cause);
  const { worktree, branch, left, current, gone } = cause.work ?? {};
  const { yes, command } = current ? yield* acceptanceOf(holder, worktree, { left, current }) : {}; // for the loss of that work alone
  if (yes) {
    yield* noted(id, { worktree, branch }, current); // the run that goes on after this one asks nobody again
    return current;
  }
  return yield* Effect.fail(forPerson(new Error(`${cause.message}. ${cause.lost ? "" : because}${gone ? "Put the files of the run back" : cause.advice}, then run t3 workflow resume ${id}` +
    (command ? `. If ${gone ? "the run can go on without them" : "all of it belongs to the run"}, first run ${command}` : ""), { cause })));
}));

// The checkout is as the run `id` recorded it last, `at`. Every step that relies on it begins with this, and then goes on with what
// this gives. The rules for a branch, a base or a clean tree are for what the run itself left, so they come after it.
export const asRecorded = (id, { project, common, worktree, creator, branch }, at, because) =>
  asLeft(id, onBranch({ project, common, worktree, creator, branch: at.branch ?? branch, left: at }, at.head), because);

// The same for a run that needs the checkout on `place.branch`, while a session can have ended on another one, `at`. Nobody but a person can bring
// that back, and they decide which commits come along. So there the head doesn't count, only a `base` below it and the uncommitted work.
export const asLeftOn = (id, { branch, ...place }, at, because, holder) => {
  if (!branch || !at.branch || at.branch === branch) return asLeft(id, onBranch({ ...place, branch: at.branch ?? branch, left: at }, at.head), because, holder);
  return asLeft(id, Effect.catch(onBranch({ ...place, branch, left: at }), (cause) => cause.on !== at.branch ? Effect.fail(cause) : Effect.gen(function* () {
    return yield* Effect.fail(withAdvice(`The last session in ${place.worktree} left it on ${at.branch} instead of ${branch}`, (yield* wayBack(place.worktree, [branch])) +
      (at.branch === DETACHED ? "" : `, and merge ${at.branch} there if its commits belong to the work`)));
  })), because, holder);
};

// `effect` relies on the checkout that `look` looks at, and somebody can change that right before. A failure counts unless the look
// finds the checkout in another state than the run left. The change counts then.
export const unlessMoved = (look, effect) => Effect.catch(effect, (cause) => cause.forPerson ? Effect.fail(cause)
  : Effect.andThen(Effect.catch(look, (other) => other.forPerson ? Effect.fail(other) : Effect.void), Effect.fail(cause)));
// The same for an `effect` that reads files there and changes none. It can succeed by the change as well, such as with a budget
// that somebody has just edited, and the run would keep that.
export const whileThere = (look, effect) => Effect.flatMap(unlessMoved(look, effect), (value) => Effect.as(look, value));
// The same for `read(at)`, which needs the state of the checkout too. Between two reads somebody can write a file and take it back.
// `since`: right before the first look, in milliseconds. Whoever touched a file after that can have had another text in it for the read.
export const lookingAt = (look, read) => Effect.gen(function* () {
  const since = Date.now();
  return yield* whileThere(look, read(yield* look, since));
});

// What shows that somebody changed the checkout `worktree` after the time `end`, in milliseconds, in the words of an error; null for
// nothing. `found`: as it is now. `at`: as the run knew it before the work that ended then, as far as it did. `files`: only what is
// uncommitted there matters.
const gone = (where) => `a part of the work that the run had left uncommitted ${where} before is gone or changed`;
export const changedAfter = (worktree, found, at, end, files) => Effect.gen(function* () {
  const path = yield* newerPath(worktree, end);
  if (path) return `${path} in ${worktree} is newer`;
  if (yield* wentAfter(worktree, found, at, end)) return gone(`in ${worktree}`);
  if (files) return null;
  const { head, now, switched } = yield* headAt(worktree, end);
  // Where Git doesn't show it, that work can have left the commit it began at. Then nobody's commit is there.
  const stood = head ?? (at?.head === now ? now : undefined);
  if (stood !== now || now !== found.head)
    return head ? `HEAD in ${worktree} stood at ${head} then, and at ${now} since` : `Git does not show where HEAD in ${worktree} stood then. It is at ${now} now`;
  return at?.branch && at.branch !== found.branch && (switched ?? found.branch !== DETACHED) ? `${worktree} can have gone from ${at.branch} to ${found.branch} since` : null;
});

// The checkout after a script of the run `id` whose step has no result, by the `trace` of that script. `at`: the checkout as
// the script found it. Whatever the script did until its end is the run's own. Without that end nobody can tell its files from
// those of a person. `clean`: the next attempt needs a clean checkout at the same commit, so nobody can leave a change there to the
// run. Gives the checkout as `found`, and with `yes` it is that by the word of a person.
const afterScript = (...args) => Effect.map(foundAfter(...args), ({ found }) => found);
export const foundAfter = (id, { clean, ...place }, at, trace) => Effect.gen(function* () {
  const { worktree } = place;
  yield* asLeft(id, privateDir(worktree)); // the script can outlive its worker
  const found = yield* asLeft(id, onBranch({ ...place, branch: undefined }));
  if (isDeepStrictEqual(found, at)) return { found };
  const { yes, command } = clean ? {} : yield* acceptanceOf(id, worktree, { left: at, current: found });
  if (yes) return { found, yes };
  const { ended } = yield* traceOf(trace);
  let why;
  const moved = found.head !== at.head || found.branch !== at.branch;
  if (moved && ended === undefined) why = `Expected ${worktree} on ${at.branch} at ${at.head} after a script, found ${found.branch} at ${found.head}`;
  else if (ended !== undefined) {
    // A script leaves HEAD alone, and whoever moved it can have moved it back.
    const change = yield* changedAfter(worktree, found, at, ended, !moved);
    why = change && `A script in ${worktree} ended at ${new Date(ended).toISOString()}, and ${change}`;
  } else if (lacks(found, at)) why = `A script in ${worktree} was cut short, and ${gone("there")}, by the script or by somebody else`;
  // Without an uncommitted path nobody has anything to lose there.
  else if (found.dirty) why = `A script in ${worktree} was cut short, so its ${found.dirty} uncommitted paths can be of the script or of somebody else`;
  if (!why) return { found };
  return yield* Effect.fail(forPerson(new Error(`${why}. ${moveAway(id, command)}`)));
});

// Whose word of a person counts for what the ended run `id` left. The clean-up of that run can come after this word, and more than one run
// can go on there.
export const afterRun = (id) => `after-${id}`;
// The same for the checkout `found` that the run `self` takes over from the run `id`, which was cut short. `at`: as that one last
// knew it. `end`: of its last session or script there, in milliseconds, null where nobody can tell. A session can have committed.
export const afterCut = (self, worktree, found, { run: id, at, end }) => Effect.gen(function* () {
  if (isDeepStrictEqual(found, at)) return;
  const { yes, command } = yield* acceptanceOf(id === self ? self : afterRun(id), worktree, { left: at, current: found });
  if (yes) return;
  const change = end !== null ? yield* changedAfter(worktree, found, at, end)
    : lacks(found, at) ? gone(`in ${worktree}`)
    : found.dirty || found.head !== at?.head ? `nobody can tell its work in ${worktree} from that of somebody else` : null;
  if (!change) return;
  return yield* Effect.fail(forPerson(new Error(`The run ${id} was cut short${end === null ? "" : ` at ${new Date(end).toISOString()}`}, and ${change}. ` +
    `Move your work away, then run t3 workflow resume ${self}. If all of it belongs to that run, first run ${command}`)));
});

// The checkout right after a script, in the step that ran it, by the `trace` of that script. `start`: as the script found it. A
// process that the script left behind can go on writing, so the first moments count as the script's: a question after each
// CI would stop such a project. A server that comes late, or a script whose shells went down, leaves the same doubt as a stop.
export const afterThis = (id, place, start, trace) => Effect.gen(function* () {
  const left = yield* tree(place.worktree);
  const seen = Date.now();
  const { begun, ended } = yield* traceOf(trace);
  return !begun || seen <= ended + SOON ? left : yield* afterScript(id, place, start, trace);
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
      if ((yield* byKey(workflow, key))?.id !== id)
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
    if ((yield* T3.store.entries(`stands/${other}/`, Schema.Unknown)).length)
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
