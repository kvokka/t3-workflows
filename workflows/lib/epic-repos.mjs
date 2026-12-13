// The repositories of an epic or program and their worktrees.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import { canonical, claim, verifyTree, worktrees } from "./ownership.mjs";
import { git, gitFor, hasBranch, runScript, scriptsOf, tree } from "./shell.mjs";
import { checkProjects, commitOf, mapAt, selectBases } from "./project.mjs";

export const resolveCommit = (repo, base) =>
  Effect.tryPromise({ try: () => commitOf(repo, base), catch: (cause) => cause });

// Paths are relative to the main checkout even when a different commit supplies the map.
export const readConfig = (root, required, base) =>
  Effect.tryPromise({ try: () => mapAt(root, required, base), catch: (cause) => cause });

// Journal the commits before setup or planning. A later draft can add any project to the scouts.
export const configOf = (root, base = "HEAD") => Effect.tryPromise({
  try: async () => {
    const { repos, commit } = await mapAt(root, true, base);
    await selectBases(repos, commit, base);
    await checkProjects(repos);
    return { repos };
  },
  catch: (cause) => cause,
});

// A claim allows a writer in a borrowed tree too. Keep proof of creation in Git's private
// directory for this checkout. Removing and recreating the checkout loses that proof.
export const madeFor = (path, creator, mark = false) => Effect.gen(function* () {
  // A replay can find the registration while the post-checkout hook still runs.
  const file = join(yield* gitFor(path, path, "rev-parse", "--absolute-git-dir"), "t3-workflow");
  const tag = `${creator}\n${path}`;
  return yield* Effect.tryPromise({
    try: async () => {
      if (mark) await writeFile(file, tag, { flag: "wx" }).catch((e) => { if (e.code !== "EEXIST") throw e; });
      return (await readFile(file, "utf8").catch((e) => { if (e.code !== "ENOENT") throw e; })) === tag;
    },
    catch: (cause) => cause,
  });
});

// shortcut: the worktrees go under ~/.t3/worktrees, T3's default; read T3's own folder once T3CODE_HOME is set here.
export const worktreePath = (repo, branch) => join(homedir(), ".t3", "worktrees", basename(repo), branch.replace("/", "-"));

// Returns null when the caller's place is absent from git's worktree list. A new worktree is locked as it is added,
// so even a stop before the first script leaves the setup pending. Only the setup that took this lock releases it.
export const prepareWorktree = (repo, branch, base, place, owner) =>
  Effect.gen(function* () {
    let path;
    if (place !== undefined) {
      path = yield* Effect.catch(canonical(place), (cause) => cause.code === "ENOENT" ? Effect.succeed(null) : Effect.fail(cause));
      if (!path) return null;
    } else {
      const target = worktreePath(repo, branch);
      yield* Effect.promise(() => mkdir(dirname(target), { recursive: true }));
      path = join(yield* canonical(dirname(target)), basename(target));
    }
    const listed = (yield* worktrees(repo)).find((entry) => entry.path === path);
    if (place !== undefined && !listed) return null;
    if (listed) yield* verifyTree(repo, path);
    yield* claim(path, owner);
    if (place && (yield* tree(path)).dirty)
      return yield* Effect.fail(new Error(`${path} has uncommitted changes: commit or stash them before starting the epic`));
    const epic = branch.startsWith("epic/");
    const creator = epic ? `epic/${owner.id}` : branch;
    const setupLock = `T3 worktree setup ${creator}`;
    const pending = !listed || listed.lock === setupLock;
    if (listed && !place && epic && listed.branch !== branch)
      return yield* Effect.fail(new Error(`${path} is not on ${branch}`));
    if (!place && listed && !(yield* madeFor(path, creator, pending)))
      return yield* Effect.fail(new Error(`${path} was not created by ${creator}. Save your work, then free the directory and branch ${branch} before retrying.`));
    if (!(yield* hasBranch(repo, branch))) yield* git(repo, "branch", branch, `${base ?? "HEAD"}^{commit}`);
    else if ((yield* git(repo, "rev-parse", `refs/heads/${branch}`)) !== base)
      return yield* Effect.fail(new Error(`${branch} in ${repo} is no longer at ${base}`));
    if (!listed) {
      yield* Effect.promise(() => mkdir(path, { recursive: true }));
      yield* gitFor(path, repo, "worktree", "add", "--lock", "--reason", setupLock, path, branch);
      if (!(yield* madeFor(path, creator, true))) return yield* Effect.fail(new Error(`Cannot record ownership of ${path}`));
    }
    if (!place && pending) {
      for (const script of (yield* scriptsOf(path, base)).filter((s) => s.runOnWorktreeCreate)) {
        const ran = yield* runScript(script.command, path);
        if (ran.code !== 0)
          return yield* Effect.fail(new Error(`${script.name} in ${path} exited ${ran.code}: ${ran.out.slice(-2000)}`));
      }
      yield* git(repo, "worktree", "unlock", path);
    }
    if (place && (yield* git(path, "rev-parse", "--abbrev-ref", "HEAD")) !== branch) yield* git(path, "switch", "--no-overwrite-ignore", branch);
    return path;
  });

export const worktreeOf = (repo, branch, base, place, owner) =>
  Effect.gen(function* () {
    const path = yield* prepareWorktree(repo, branch, base, place, owner);
    if (path === null) return { stop: `${place} is no worktree of ${repo}` };
    const { head, dirty } = yield* tree(path);
    if (head !== base || dirty)
      return yield* Effect.fail(new Error(`${path} must be clean at ${base}, found ${head} with ${dirty} uncommitted paths`));
    return { path, base, created: place === undefined };
  });

export const removeWorktree = ({ path, worktree, head }, branch, id) =>
  Effect.gen(function* () {
    yield* claim(worktree, { id });
    yield* verifyTree(path, worktree);
    if (!(yield* madeFor(worktree, `epic/${id}`)) || (yield* git(worktree, "branch", "--show-current")) !== branch)
      return yield* Effect.fail(new Error(`Cannot confirm ownership of ${worktree} on ${branch}`));
    const current = yield* tree(worktree);
    if (current.dirty || current.head !== head)
      return yield* Effect.fail(new Error(`${worktree} changed since publication of ${head}`));
    return yield* gitFor(worktree, path, "worktree", "remove", worktree);
  });
