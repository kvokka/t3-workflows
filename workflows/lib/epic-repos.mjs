// The repositories of an epic or program and their worktrees.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { exec, git, hasBranch, runScript, scriptsOf } from "./shell.mjs";

export const readConfig = (root, required) =>
  Effect.gen(function* () {
    const text = yield* Effect.tryPromise({
      try: () => readFile(join(root, "epic.json"), "utf8").catch((cause) => {
        if (!required && cause.code === "ENOENT") return "{}";
        throw cause;
      }),
      catch: (cause) =>
        new Error(
          `${root} has no readable epic.json (${cause.message}): the root repository names its repositories there, ` +
            `as {"repos": {"<name>": {"path": "<folder, relative to the root>", "about": "<what it is>"}}}.`,
        ),
    });
    const { repos: entries = {}, roadmap } = JSON.parse(text);
    if (!entries || typeof entries !== "object" || Array.isArray(entries))
      return yield* Effect.fail(new Error("epic.json: repos must be an object keyed by repository name"));
    const repos = {};
    const rootPath = resolve(root);
    const folders = new Map([[basename(rootPath), `root (${rootPath})`]]);
    for (const [name, repo] of Object.entries(entries)) {
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(name))
        return yield* Effect.fail(new Error(`epic.json: "${name}" is no name of a repository (a-z, 0-9, - and _)`));
      const path = resolve(root, repo.path);
      // The root's worktree is kept as `root`: a second name for it would give one tree two loops.
      if ((name === "root") !== (path === rootPath))
        return yield* Effect.fail(new Error(`epic.json: the name "root" and the path "." go together, for the root repository itself`));
      const folder = basename(path);
      const other = folders.get(folder);
      if (other && name !== "root")
        return yield* Effect.fail(new Error(`epic.json: ${other} and ${name} (${path}) share the worktree folder "${folder}"`));
      folders.set(folder, `${name} (${path})`);
      yield* git(path, "rev-parse", "--git-dir");
      repos[name] = { ...repo, path, about: repo.about ?? "" };
    }
    if (required && Object.keys(repos).length === 0) return yield* Effect.fail(new Error("epic.json names no repositories"));
    return { repos, roadmap: roadmap ?? "engineering/roadmap.md" };
  });

export const configOf = (root) => Effect.map(readConfig(root, true), ({ repos }) => ({ repos }));

const setupLock = "T3 worktree setup";

// shortcut: the worktrees go under ~/.t3/worktrees, T3's default; read T3's own folder once T3CODE_HOME is set here.
export const worktreePath = (repo, branch) => join(homedir(), ".t3", "worktrees", basename(repo), branch.replace("/", "-"));

// Returns null when the caller's place is absent from git's worktree list. A new worktree is locked as it is added,
// so even a stop before the first script leaves the setup pending. Only the setup that took this lock releases it.
export const prepareWorktree = (repo, branch, base, place) =>
  Effect.gen(function* () {
    const path = place ?? worktreePath(repo, branch);
    const listed = (yield* git(repo, "worktree", "list", "--porcelain", "-z")).split("\0\0")
      .find((entry) => entry.startsWith(`worktree ${path}\0`));
    if (place !== undefined && !listed) return null;
    if (!(yield* hasBranch(repo, branch))) yield* git(repo, "branch", branch, `${base ?? "HEAD"}^{commit}`);
    if (!listed) yield* git(repo, "worktree", "add", "--lock", "--reason", setupLock, path, branch);
    if (!listed || listed.split("\0").includes(`locked ${setupLock}`)) {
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

export const worktreeOf = (repo, branch, base, place) =>
  Effect.gen(function* () {
    let commit;
    if (base !== undefined) {
      const ref = yield* exec("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", `${base}^{commit}`], repo);
      if (ref.code === 1) return { stop: `the base "${base}" names no commit in ${repo}` };
      if (ref.code !== 0) return yield* Effect.fail(new Error(`git rev-parse in ${repo}: ${ref.out.trim()}`));
      commit = ref.stdout.trim();
    }
    const path = yield* prepareWorktree(repo, branch, commit, place);
    if (path === null) return { stop: `${place} is no worktree of ${repo}` };
    // The base is where the branch left the history it started from, also when the step runs again.
    return { path, base: yield* git(path, "merge-base", "HEAD", commit ?? (yield* git(repo, "rev-parse", "HEAD"))) };
  });
