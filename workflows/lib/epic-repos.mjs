// The repositories of an epic or program and their worktrees.
import { mkdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { t3Path } from "./run-files.mjs";
import { canonical, claim, onBranch, verifyTree, worktrees } from "./ownership.mjs";
import { exec, git, gitFor, hasBranch, runScript, scriptsOf, tree } from "./shell.mjs";
import { mapAt, selectBases } from "./project-map.mjs";
import { checkProjects } from "./project-system.mjs";
import { commitOf } from "./project-revisions.mjs";
import { tryPromise } from "./step.mjs";

export const resolveCommit = (repo, base) =>
  tryPromise(() => commitOf(repo, base));

// Paths are relative to the main checkout even when a different commit supplies the map.
export const readConfig = (root, required, base) =>
  tryPromise(() => mapAt(root, required, base));

// Journal the commits before setup or planning. A later draft can add any project to the scouts.
export const configOf = (root, base = "HEAD", plannedHeads) => Effect.tryPromise({
  try: async () => {
    const { repos, commit } = await mapAt(root, true, base);
    await selectBases(repos, commit, base);
    if (plannedHeads) {
      for (const [repo, project] of Object.entries(repos))
        if (project.base !== plannedHeads[repo])
          throw new Error(`Expected ${base} at the planned ${repo} ${plannedHeads[repo]}, found ${project.base}.`);
    }
    await checkProjects(repos);
    return { repos };
  },
  catch: (cause) => cause,
});

// A claim allows a writer in a borrowed tree too. Keep proof of creation in Git's private
// directory for this checkout. Removing and recreating the checkout loses that proof.
const tag = (path, creator) => `${creator}\n${path}`;
export const madeFor = (path, creator) => Effect.gen(function* () {
  // A replay can find the registration while the post-checkout hook still runs.
  const file = join(yield* gitFor(path, path, "rev-parse", "--absolute-git-dir"), "t3-workflow");
  return yield* Effect.tryPromise({
    try: async () => (await readFile(file, "utf8").catch((e) => { if (e.code !== "ENOENT") throw e; })) === tag(path, creator),
    catch: (cause) => cause,
  });
});

// Git leaves a locked registration even when post-checkout fails. Record success
// under the same flock as the add, even if the worker waiting for its reply dies.
const addWorktree = (repo, path, branch, setupLock, creator) => Effect.gen(function* () {
  yield* Effect.promise(() => mkdir(path, { recursive: true }));
  const result = yield* exec("sh", ["-eC", "-c", `
    git worktree add --lock --reason "$1" "$2" "$3"
    dir=$(git -C "$2" rev-parse --absolute-git-dir)
    printf %s "$4" >"$dir/t3-workflow"
  `, "setup", setupLock, path, branch, tag(path, creator)], repo, undefined, path);
  if (result.code) return yield* Effect.fail(new Error(`git worktree add ${path} exited ${result.code}: ${result.out.trim()}`));
});

// A checkout hook runs after Git moves HEAD. Keep the pending flag in this
// checkout's private directory until Git exits successfully, under the same lock.
export const switchTo = (path, branch, from) => Effect.gen(function* () {
  const result = yield* exec("sh", ["-e", "-c", `
    pending=$(git rev-parse --absolute-git-dir)/t3-switch
    current=$(git branch --show-current)
    test "$current" = "$2" || { echo "Expected $2, found $current" >&2; exit 1; }
    if test "$current" != "$1" || test -d "$pending"; then
      mkdir -p "$pending"
      git switch --no-overwrite-ignore "$1"
      rmdir "$pending"
    fi
  `, "checkout", branch, from], path, undefined, path);
  if (result.code) return yield* Effect.fail(new Error(`git switch ${branch} in ${path} exited ${result.code}: ${result.out.trim()}`));
  return yield* onBranch({ worktree: path, branch, clean: true });
});

// The server home may be a symlink. Resolve its parent directories, never the checkout itself.
export const worktreePath = (repo, branch, create = false) => Effect.gen(function* () {
  const parent = t3Path("worktrees", basename(repo));
  if (create) yield* Effect.promise(() => mkdir(parent, { recursive: true }));
  return join(yield* canonical(parent), branch.replace("/", "-"));
});

// Returns null when the caller's place is absent from git's worktree list. A new worktree is locked as it is added,
// so even a stop before the first script leaves the setup pending. Only the setup that took this lock releases it.
export const prepareWorktree = (repo, branch, base, place, owner) =>
  Effect.gen(function* () {
    let path;
    if (place !== undefined) {
      path = yield* Effect.catch(canonical(place), (cause) => cause.code === "ENOENT" ? Effect.succeed(null) : Effect.fail(cause));
      if (!path) return null;
    } else path = yield* worktreePath(repo, branch, true);
    const registered = yield* worktrees(repo);
    const listed = registered.find((entry) => entry.path === path);
    if (place !== undefined && !listed) return null;
    const occupied = listed ?? registered.find((entry) => entry.branch === branch);
    if (occupied) yield* verifyTree(repo, occupied.path);
    yield* claim(path, owner);
    if (place && (yield* tree(path)).dirty)
      return yield* Effect.fail(new Error(`${path} has uncommitted changes: commit or stash them before starting the epic`));
    const epic = branch.startsWith("epic/");
    const creator = epic ? `epic/${owner.id}` : branch;
    const setupLock = `T3 worktree setup ${creator}`;
    const pending = !listed || listed.lock === setupLock;
    if (listed && !place && epic && listed.branch !== branch)
      return yield* Effect.fail(new Error(`${path} is not on ${branch}`));
    if (!place && listed && !(yield* madeFor(path, creator)))
      return yield* Effect.fail(new Error(pending
        ? `Cannot confirm git worktree add in ${path}. Check post-checkout, save any work, then unlock and remove this worktree before retrying.`
        : `${path} was not created by ${creator}. Save your work, then free the directory and branch ${branch} before retrying.`));
    if (!(yield* hasBranch(repo, branch))) yield* git(repo, "branch", branch, `${base ?? "HEAD"}^{commit}`);
    else if ((yield* git(repo, "rev-parse", `refs/heads/${branch}`)) !== base)
      return yield* Effect.fail(new Error(`${branch} in ${repo} is no longer at ${base}`));
    if (!listed) yield* addWorktree(repo, path, branch, setupLock, creator);
    if (!place && pending) {
      const check = () => onBranch({ project: repo, worktree: path, branch }, base);
      for (const script of (yield* scriptsOf(path, base)).filter((s) => s.runOnWorktreeCreate)) {
        yield* check();
        const ran = yield* runScript(script.command, path);
        if (ran.code !== 0)
          return yield* Effect.fail(new Error(`${script.name} in ${path} exited ${ran.code}: ${ran.out.slice(-2000)}`));
      }
      yield* check();
      yield* git(repo, "worktree", "unlock", path);
    }
    if (place) yield* switchTo(path, branch, listed.branch ?? "");
    return path;
  });

export const worktreeOf = (repo, branch, base, place, owner) =>
  Effect.gen(function* () {
    const path = yield* prepareWorktree(repo, branch, base, place, owner);
    if (path === null) return { stop: `${place} is no worktree of ${repo}` };
    yield* onBranch({ project: repo, worktree: path, branch, clean: true }, base);
    return { path, base, created: place === undefined };
  });

export const removeWorktree = ({ path, worktree, head }, branch, id) =>
  Effect.gen(function* () {
    yield* claim(worktree, { id });
    yield* verifyTree(path, worktree);
    const owned = yield* madeFor(worktree, `epic/${id}`);
    const current = yield* tree(worktree);
    if (!owned || current.branch !== branch)
      return yield* Effect.fail(new Error(`Cannot confirm ownership of ${worktree} on ${branch}`));
    if (current.dirty || current.head !== head)
      return yield* Effect.fail(new Error(`${worktree} changed since publication of ${head}`));
    return yield* gitFor(worktree, path, "worktree", "remove", worktree);
  });
