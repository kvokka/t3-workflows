// The worktrees a run makes for itself or borrows: created under a lock, marked with their creator, set up by the
// project's scripts, and removed only when they are the run's own.
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { exec, forgetTrace, quoted, runScript, traceOf } from "../engine/exec.mjs";
import { t3Path } from "../engine/files.mjs";
import { inTurn } from "../engine/executions.mjs";
import { patiently } from "../engine/network.mjs";
import { forPerson, tryPromise, withAdvice } from "../engine/step.mjs";
import { changedIn, isAncestor, movedAlone, optional, statusIn, textOf } from "../git/read.mjs";
import { commonOf, registering } from "../git/registry.mjs";
import { endOf, gone, MARK, markOf, requireStill, underWay } from "../git/holders.mjs";
import { beforeMove, beforeRemoval } from "../git/obstacles.mjs";
import { git, gitAfter, gitRegistering, hasBranch, newerPath, stillHere, tree } from "../git/tree.mjs";
import { authorIn } from "../project/host.mjs";
import { scriptsIn } from "../project/scripts.mjs";
import { forgetWord, noted } from "./checkouts.mjs";
import { asLeft, canonical, claim, madeFor, onBranch, placeAt, privateDir, verifyMade, verifyTree, worktrees } from "./ownership.mjs";
import { acceptanceOf } from "./runs.mjs";

export const scriptsOf = (cwd, commit) => tryPromise(() => scriptsIn(cwd, commit, !!commit));

// The lock of the registrations, before the folder that carries it: Git reads or changes them and then starts a hook.
const locked = (options) => registering("", { ...options, hooks: true }).slice(0, -1).join(" ");

const NEW = "t3-new"; // the file in the private Git folder of a worktree whose setup has not ended
// Git leaves a locked registration even when post-checkout fails. Record success
// under the same flock as the add, even if the worker waiting for its reply dies.
const addWorktree = (repo, path, branch, setupLock, creator) => Effect.gen(function* () {
  yield* Effect.promise(() => mkdir(path, { recursive: true }));
  const common = yield* tryPromise(() => commonOf(repo));
  const result = yield* exec("sh", ["-eC", "-c", `
    ${locked()} "$5" git worktree add --lock --reason "$1" "$2" "$3"
    dir=$(git -C "$2" rev-parse --absolute-git-dir)
    printf %s "$4" >"$dir/${MARK}"
    : >"$dir/${NEW}"
  `, "setup", setupLock, path, branch, markOf(path, creator), common], repo, undefined, path);
  if (result.code) return yield* Effect.fail(new Error(`git worktree add ${path} exited ${result.code}: ${result.out.trim()}`));
});

// Git leaves the folder of a submodule at its commit when the checkout goes to another one, and shows that as a change. This takes each one along that is
// there and has no other change, with its own submodules. Git can do that itself, but not in a linked worktree. The hooks of a submodule have to pass too, so
// the private folder of the checkout has a list of those that are under way.
const alongIn = (path) => Effect.map(git(path, "rev-parse", "--absolute-git-dir"), (dir) => join(dir, "t3-along"));
// Whether a switch there, or the update of the submodules after it, has begun and not ended, and nothing else has changed.
export const goingAlong = (path) => Effect.flatMap(alongIn(path), (list) => tryPromise(async () =>
  (!!await stat(list).catch(optional) || !!await stat(join(dirname(list), "t3-switch")).catch(optional)) && changedIn(await statusIn(path)).every(movedAlone)));
// Git deletes a commit some day that no ref has, and it can have none in a submodule, where a commit goes to no branch by default. This keeps one that this
// repository names. No other one goes without the word of a person.
const keepCommit = (path, part, at) => Effect.gen(function* () {
  const head = yield* git(at, "rev-parse", "HEAD");
  if (yield* git(at, "for-each-ref", "--count=1", "--contains", head)) return;
  if (!(yield* git(path, "log", "--all", "-m", "--format=", "--raw", "--no-abbrev", "--ignore-submodules=none", "--", `:(literal)${part}`)).includes(head))
    return yield* Effect.fail(withAdvice(`The submodule ${part} in ${path} is at ${head}, which no branch has`, `Keep it with git -C ${quoted(at)} branch left-${head.slice(0, 8)} ${head}`));
  yield* git(at, "update-ref", `refs/t3-workflows/${head}`, head);
});
const has = (at, commit) => Effect.map(exec("git", ["cat-file", "-e", `${commit}^{commit}`], at), ({ code }) => !code);
// `still()`: throws where another checkout has taken the place of the one that the caller knows.
export const takeAlong = (path, still) => Effect.gen(function* () {
  const list = yield* alongIn(path);
  const begun = JSON.parse((yield* tryPromise(() => readFile(list, "utf8").catch(optional))) || "[]");
  const moved = changedIn(yield* tryPromise(() => statusIn(path))).filter(movedAlone).map((one) => textOf(one.path));
  const parts = new Set([...begun, ...moved]);
  if (!parts.size) return;
  yield* tryPromise(still);
  if (moved.length) yield* tryPromise(() => writeFile(list, JSON.stringify([...parts])));
  const going = [];
  for (const part of parts) {
    const at = join(path, part);
    const [mode, commit] = (yield* git(path, "ls-files", "--stage", "--", `:(literal)${part}`)).split(/\s/);
    // Another branch since then can have no submodule there.
    if (mode !== "160000" || !(yield* tryPromise(() => stat(join(at, ".git")).catch(optional)))) continue;
    // A person can have committed there since an attempt before.
    yield* keepCommit(path, part, at);
    // Its branch comes to the commit that a rebase ends at, and a hook can write over a file.
    const what = yield* tryPromise(() => underWay(at));
    if (what) return yield* Effect.fail(withAdvice(`Nobody has ended the ${what} in the submodule ${part} of ${path}`, endOf(what, at)));
    if (!changedIn(yield* tryPromise(() => statusIn(at))).every(movedAlone)) return yield* Effect.fail(withAdvice(`The submodule ${part} in ${path} has uncommitted changes`, "Commit them there or move them away"));
    going.push({ part, at, commit });
  }
  for (const { part, at, commit } of going) {
    if (!(yield* has(at, commit))) {
      const [flock, ...lock] = registering(yield* tryPromise(() => commonOf(at)), { reads: true, hooks: true });
      yield* patiently(exec(flock, [...lock, "git", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "origin", commit], at));
      // That command leaves the files alone, so the look below comes before they change.
      if (!(yield* has(at, commit)))
        return yield* Effect.fail(withAdvice(`The submodule ${part} in ${path} lacks its commit ${commit}`, `Fetch that commit there, such as with git -C ${quoted(at)} fetch origin`));
    }
    const { refusal, code, out } = yield* exec("git", ["checkout", "--quiet", "--detach", "--no-recurse-submodules", commit], at, undefined, path, { check: async () => { await still(); await beforeMove(at, commit); } });
    if (refusal) return yield* Effect.fail(refusal);
    if (code) return yield* Effect.fail(new Error(`git checkout of the submodule ${part} in ${path} exited ${code}: ${out.trim()}`));
    yield* takeAlong(at, still);
  }
  yield* tryPromise(() => rm(list, { force: true }));
});

// A checkout hook runs after Git moves HEAD. Keep the pending flag in this
// checkout's private directory until Git exits successfully, under the same lock.
// `creator`: who made the worktree, undefined for one that a person lent. Another worktree in its place stays on its branch. `ahead`: a commit that the
// branch goes ahead to by this. Without a way over its old commit, no file there changes that the new one has as well, or that Git ignores by it.
export const switchTo = (path, branch, from, creator, ahead) => Effect.gen(function* () {
  if (creator) yield* verifyMade(path, creator);
  const common = yield* tryPromise(() => commonOf(path));
  const check = async () => {
    if (ahead && !await isAncestor(path, `refs/heads/${branch}`, ahead)) throw new Error(`${branch} in ${path} can't go ahead to ${ahead}`);
    await beforeMove(path, ahead ?? `refs/heads/${branch}`);
  };
  const result = yield* exec("sh", ["-e", "-c", `
    dir=$(git rev-parse --absolute-git-dir)
    pending=$dir/t3-switch
    test -z "$4" || test "$(cat "$dir/${MARK}")" = "$4" || { echo "Another worktree took its place" >&2; exit 1; }
    current=$(git branch --show-current)
    test "$current" = "$2" || { echo "Expected $2, found $current" >&2; exit 1; }
    if test "$current" != "$1" || test -d "$pending"; then
      mkdir -p "$pending"
      if test -n "$5"; then set -- "$1" "$2" "$3" "$4" -C "$1" "$5"; else set -- "$1" "$2" "$3" "$4" "$1"; fi
      common=$3
      shift 4
      ${locked({ reads: true })} "$common" git switch --no-overwrite-ignore --no-recurse-submodules "$@"
      rmdir "$pending"
    fi
  `, "checkout", branch, from, common, creator ? markOf(path, creator) : "", ahead ?? ""], path, undefined, path, { check, shared: { path: common, reads: true } });
  if (result.refusal) return yield* Effect.fail(result.refusal);
  if (result.code) return yield* Effect.fail(new Error(`git switch ${branch} in ${path} exited ${result.code}: ${result.out.trim()}`));
  yield* takeAlong(path, () => requireStill(path, { creator, common }));
  return yield* onBranch({ worktree: path, branch, clean: true, creator });
});

// Moves the checked-out branch ahead to the commit `to`, where the run `id` has seen the checkout `place` as `seen`.
export const forward = (place, to, { seen, id }) => Effect.andThen(
  gitAfter({ place, seen, id, check: () => beforeMove(place.worktree, to) }, "merge", "--no-overwrite-ignore", "--ff-only", to), takeAlong(place.worktree, () => requireStill(place.worktree, place)));

const lockOf = (creator) => `T3 worktree setup ${creator}`; // the reason of the lock during a setup
// Who the mark of a worktree names. An epic has its whole id there, since the branch has only the beginning.
const creatorOf = (branch, { id }) => branch.startsWith("epic/") ? `epic/${id}` : branch;

// The server home may be a symlink. Resolve its parent directories, never the checkout itself.
export const worktreePath = (repo, branch, create = false) => Effect.gen(function* () {
  // By the name of the repository itself, which no other one of the product has (project/platform.mjs), also where `repo` is a link to it.
  const parent = t3Path("worktrees", basename(yield* canonical(repo)));
  if (create) yield* Effect.promise(() => mkdir(parent, { recursive: true }));
  return join(yield* canonical(parent), branch.replace("/", "-"));
});

// The scripts of a new worktree can write anywhere in it. So each one begins only where the worktree is as the setup left it
// (`ready`). That is how it was before a script that never began, which the setup has kept (`t3-setup`). It is also what a
// script left until its end (`trace`), or Git with the hooks of the project (`MARK`). Nobody can tell the work of a script
// without an end from that of a person. What they took out again has nothing to lose.
const setUp = (repo, path, branch, base, owner) => Effect.gen(function* () {
  const own = yield* privateDir(path);
  const [file, trace] = ["t3-setup", "t3-setup-script"].map((name) => join(own, name));
  const place = { project: repo, worktree: path, branch };
  const ready = Effect.gen(function* () {
    const found = yield* asLeft(owner.id, onBranch(place, base));
    const { begun, ended } = yield* traceOf(trace);
    const [kept, made] = yield* tryPromise(() => Promise.all([readFile(file, "utf8").then(JSON.parse, optional), stat(join(own, MARK))]));
    const since = begun ? ended : kept ? undefined : made.mtimeMs;
    const { work = [] } = found;
    const known = work.every((one) => kept?.work?.includes(one)) || (since !== undefined && !(yield* newerPath(path, since)));
    const { yes, command } = yield* acceptanceOf(owner.id, path, found);
    if (!known && !yes) return yield* Effect.fail(forPerson(new Error((begun && ended === undefined
      ? `A script of the setup in ${path} was cut short, so its ${found.dirty} uncommitted paths can be of the script or of somebody else. The next one could overwrite them. `
      : `${path} changed while its setup waited, and the scripts could overwrite that. `) +
      `Move your work away, then run t3 workflow resume ${owner.id}. If all of it belongs to the run, first run ${command}`)));
    yield* tryPromise(async () => {
      await writeFile(`${file}.new`, JSON.stringify(found));
      await rename(`${file}.new`, file);
      await forgetTrace(trace);
    });
    return found;
  });
  const at = yield* ready;
  // Even a setup interrupted after changing its own definition must resume with the committed command.
  const scripts = yield* Effect.mapError(scriptsOf(path, base), (cause) => cause.differs === undefined ? cause
    : forPerson(new Error(`${cause.message}. Restore the committed task files, then run t3 workflow resume ${owner.id}`, { cause })));
  const setup = scripts["worktree:setup"];
  if (setup) {
    const still = stillHere({ worktree: path, creator: creatorOf(branch, owner) }, at, owner.id);
    const ran = yield* inTurn(owner.id, still, (check) => runScript(setup, path, { trace, check }));
    if (ran.code !== 0) {
      const said = `worktree:setup in ${path} exited ${ran.code}: ${ran.out.slice(-2000)}`;
      // The next attempt compares with what this one left, where that is known. A person has to answer first where it is not.
      yield* Effect.catch(ready, (cause) => cause.forPerson ? Effect.fail(forPerson(new Error(`${said}\n\n${cause.message}`))) : Effect.void);
      return yield* Effect.fail(new Error(said));
    }
    yield* ready;
  }
  // Both callers check the tree again once the lock is gone, so none follows the last script here.
  if ((yield* worktrees(repo)).find((entry) => entry.path === path)?.lock === lockOf(creatorOf(branch, owner))) yield* gitRegistering({}, undefined, repo, "worktree", "unlock", path);
  yield* tryPromise(async () => { for (const old of [file, join(own, NEW)]) await rm(old, { force: true }); });
});

// Returns null when the caller's place is absent from git's worktree list. A new worktree is locked as it is added,
// so even a stop before the first script leaves the setup pending. Only the setup that took this lock releases it.
// `owner`: the run that takes it, as `claim` takes it. `lender`: who made the place that the parent of that run lends, on the
// branch `from`.
export const prepareWorktree = (repo, branch, base, place, owner) =>
  Effect.gen(function* () {
    const lent = place !== undefined && !!owner.parent; // its lender goes on in it, so the run needs this one
    let path;
    if (lent) path = yield* asLeft(owner.id, placeAt(place));
    else if (place !== undefined) {
      path = yield* Effect.catch(canonical(place), (cause) => cause.code === "ENOENT" ? Effect.succeed(null) : Effect.fail(cause));
      if (!path) return null;
    } else path = yield* worktreePath(repo, branch, true);
    const registered = yield* worktrees(repo);
    const listed = registered.find((entry) => entry.path === path);
    if (lent && !listed) return yield* asLeft(owner.id, Effect.andThen(verifyTree(repo, path), Effect.fail(new Error(`Git has no registration of ${path} in ${repo}`))));
    if (place !== undefined && !listed) return null;
    const occupied = listed ?? registered.find((entry) => entry.branch === branch);
    if (occupied) yield* asLeft(owner.id, Effect.mapError(verifyTree(repo, occupied.path), (cause) => cause.missing && !lent
      ? Object.assign(cause, { advice: `${cause.advice}. ${gone(repo, occupied.path)}` }) : cause));
    if (place === undefined && occupied && !listed) return yield* Effect.fail(forPerson(new Error(`${occupied.path} has ${branch}, and the run works on it in ${path}. ` +
      `Move that worktree there or switch it to another branch, then run t3 workflow resume ${owner.id}`)));
    yield* claim(path, owner);
    if (place && owner.parent) {
      if (!owner.lender) return yield* Effect.fail(new Error(`The run ${owner.parent} did not say who made ${path}`));
      // `from`: the branch that it was lent on. After a stop in the middle it can have the new one.
      yield* asLeft(owner.id, onBranch({ worktree: path, branch: listed.branch === branch ? branch : owner.from, clean: true, creator: owner.lender }, base));
    }
    if (place && (yield* tree(path)).dirty)
      return yield* Effect.fail(new Error(`${path} has uncommitted changes: commit or stash them before starting the epic`));
    const epic = branch.startsWith("epic/");
    const creator = creatorOf(branch, owner);
    const setupLock = lockOf(creator);
    // A person can have taken the lock away. Only the end of a setup takes the file as well.
    const pending = !listed || listed.lock === setupLock ||
      (!place && !!(yield* Effect.flatMap(privateDir(path), (dir) => tryPromise(() => stat(join(dir, NEW)).catch(optional)))));
    if (listed && !place && epic && listed.branch !== branch)
      return yield* Effect.fail(forPerson(new Error(`${path} is not on ${branch}. Switch it back, then run t3 workflow resume ${owner.id}`)));
    if (!place && listed && !(yield* madeFor(path, creator)))
      return yield* Effect.fail(forPerson(new Error((pending
        ? `Cannot confirm git worktree add in ${path}. Check post-checkout, save any work, then unlock and remove this worktree`
        : `${path} was not created by ${creator}. Put that worktree back, or save your work and free the directory and the branch ${branch}`) +
        `. Then run t3 workflow resume ${owner.id}`)));
    if (!(yield* hasBranch(repo, branch))) yield* git(repo, "branch", branch, `${base ?? "HEAD"}^{commit}`);
    else if ((yield* git(repo, "rev-parse", `refs/heads/${branch}`)) !== base)
      return yield* Effect.fail(forPerson(new Error(`${branch} in ${repo} is no longer at ${base}. Move it back, then run t3 workflow resume ${owner.id}`)));
    if (!listed) yield* addWorktree(repo, path, branch, setupLock, creator);
    // A person can have given it to the main checkout alone, or to a branch.
    if (!place) yield* tryPromise(() => authorIn(path));
    if (!place && pending) yield* setUp(repo, path, branch, base, owner);
    if (place) yield* Effect.andThen(switchTo(path, branch, listed.branch ?? "", owner.lender), tryPromise(() => authorIn(path)));
    return path;
  });

// `creator` of the result: who made the worktree, left out for one that a person lent.
export const worktreeOf = (repo, branch, base, place, owner) =>
  Effect.gen(function* () {
    const path = yield* prepareWorktree(repo, branch, base, place, owner);
    if (path === null) return { stop: `${place} is no worktree of ${repo}` };
    const created = place === undefined;
    const creator = created ? creatorOf(branch, owner) : owner.lender;
    yield* noted(owner.id, { project: repo, worktree: path, branch }, yield* onBranch({ project: repo, worktree: path, branch, clean: true, creator }, base));
    return { path, base, created, ...(creator && { creator }) };
  });

export const removeWorktree = ({ path, worktree, head }, branch, id) =>
  Effect.gen(function* () {
    yield* claim(worktree, { id });
    const common = yield* verifyTree(path, worktree);
    const creator = creatorOf(branch, { id });
    const owned = yield* madeFor(worktree, creator);
    const current = yield* tree(worktree);
    if (!owned || current.branch !== branch)
      return yield* Effect.fail(new Error(`Cannot confirm ownership of ${worktree} on ${branch}`));
    if (current.dirty || current.head !== head)
      return yield* Effect.fail(new Error(`${worktree} changed since publication of ${head}`));
    // Nothing in a clean worktree needs that word any more.
    yield* forgetWord(worktree, branch, { common });
    // The wait for the locks can take long, and somebody can have changed the worktree or put another one there.
    const check = async () => {
      await stillHere({ worktree, creator, common }, current, id)();
      await beforeRemoval(worktree);
    };
    return yield* gitRegistering({ check }, worktree, path, "worktree", "remove", worktree);
  });
