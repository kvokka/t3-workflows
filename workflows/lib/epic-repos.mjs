// The repositories of an epic or program and their worktrees.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import { canonical, claim, verifyTree, worktrees } from "./ownership.mjs";
import { exec, git, hasBranch, runScript, scriptsOf, tree } from "./shell.mjs";
import { gateIn, projectMap } from "./project.mjs";

export const commitOf = (repo, base) => Effect.gen(function* () {
  const ref = yield* exec("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", `${base}^{commit}`], repo);
  if (ref.code === 1) return yield* Effect.fail(new Error(`the base "${base}" names no commit in ${repo}`));
  if (ref.code !== 0) return yield* Effect.fail(new Error(`git rev-parse in ${repo}: ${ref.out.trim()}`));
  return ref.stdout.trim();
});

// Paths are relative to the main checkout even when a different commit supplies the map.
export const readConfig = (root, required, base = "HEAD") =>
  Effect.gen(function* () {
    const commit = yield* commitOf(root, base);
    const listed = yield* git(root, "ls-tree", "--name-only", commit, "--", "epic.json");
    const source = listed ? yield* git(root, "show", `${commit}:epic.json`) : undefined;
    if (required && source === undefined) return yield* Effect.fail(new Error(`${root} has no readable epic.json`));
    const map = yield* Effect.tryPromise({ try: () => projectMap(root, source), catch: (cause) => cause });
    return { ...map, commit };
  });

// Journal the commits before setup or planning. A later draft can add any project to the scouts.
export const configOf = (root, base = "HEAD") => Effect.gen(function* () {
  const { repos, commit } = yield* readConfig(root, true, base);
  for (const [name, repo] of Object.entries(repos)) {
    repo.base = name === "root" ? commit : yield* commitOf(repo.path, base);
    yield* Effect.tryPromise({
      try: () => gateIn(repo.path, repo.base),
      catch: (cause) => new Error(`${name} at ${repo.base} in ${repo.path}: ${cause.message}`),
    });
  }
  return { repos };
});

// A claim allows a writer in a borrowed tree too. Keep proof of creation in Git's private
// directory for this checkout. Removing and recreating the checkout loses that proof.
export const madeFor = (path, creator, mark = false) => Effect.gen(function* () {
  const file = join(yield* git(path, "rev-parse", "--absolute-git-dir"), "t3-workflow");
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
    else if (epic && (yield* git(repo, "rev-parse", `refs/heads/${branch}`)) !== base)
      return yield* Effect.fail(new Error(`${branch} in ${repo} is no longer at ${base}`));
    if (!listed) {
      yield* git(repo, "worktree", "add", "--lock", "--reason", setupLock, path, branch);
      if (!(yield* madeFor(path, creator, true))) return yield* Effect.fail(new Error(`Cannot record ownership of ${path}`));
    }
    if (!place && pending) {
      for (const script of (yield* scriptsOf(path)).filter((s) => s.runOnWorktreeCreate)) {
        const ran = yield* runScript(script.command, path);
        if (ran.code !== 0)
          return yield* Effect.fail(new Error(`${script.name} in ${path} exited ${ran.code}: ${ran.out.slice(-2000)}`));
      }
      yield* git(repo, "worktree", "unlock", path);
    }
    if (place && (yield* git(path, "rev-parse", "--abbrev-ref", "HEAD")) !== branch) yield* git(path, "switch", branch);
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
    return yield* git(path, "worktree", "remove", worktree);
  });
