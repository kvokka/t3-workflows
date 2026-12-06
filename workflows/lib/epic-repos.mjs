// The repositories of an epic: epic.json, which names them, and the worktree of each on the epic's branch.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { STACK_TIMEOUT_MS, exec, git, scriptsOf } from "./shell.mjs";

export const configOf = (root) =>
  Effect.gen(function* () {
    const text = yield* Effect.tryPromise({
      try: () => readFile(join(root, "epic.json"), "utf8"),
      catch: (cause) =>
        new Error(
          `${root} has no readable epic.json (${cause.message}): the root repository names its repositories there, ` +
            `as {"repos": {"<name>": {"path": "<folder, relative to the root>", "about": "<what it is>"}}}.`,
        ),
    });
    const repos = {};
    for (const [name, repo] of Object.entries(JSON.parse(text).repos ?? {})) {
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(name))
        return yield* Effect.fail(new Error(`epic.json: "${name}" is no name of a repository (a-z, 0-9, - and _)`));
      const path = resolve(root, repo.path);
      // The root's worktree is kept as `root`: a second name for it would give one tree two loops.
      if ((name === "root") !== (path === resolve(root)))
        return yield* Effect.fail(new Error(`epic.json: the name "root" and the path "." go together, for the root repository itself`));
      yield* git(path, "rev-parse", "--git-dir");
      repos[name] = { ...repo, path, about: repo.about ?? "" };
    }
    if (Object.keys(repos).length === 0) return yield* Effect.fail(new Error("epic.json names no repositories"));
    return { repos };
  });

// A repository's worktree of the epic, on the epic's branch from `base`. T3 makes none here: an agent step makes a
// worktree only together with its first session, and a loop needs the place before its first coder.
// In `place`, a folder the caller keeps, the branch is checked out instead: what the work before left there that git
// does not track (a build cache) serves this epic, and one folder holds it for all of them.
// shortcut: the worktrees go under ~/.t3/worktrees, T3's default; read T3's own folder once T3CODE_HOME is set here.
export const worktreeOf = (repo, branch, base, place) =>
  Effect.gen(function* () {
    const path = place ?? join(homedir(), ".t3", "worktrees", basename(repo), branch.replace("/", "-"));
    const listed = `${yield* git(repo, "worktree", "list", "--porcelain")}\n`.includes(`worktree ${path}\n`);
    if (place && !listed) return yield* Effect.fail(new Error(`${place} is no worktree of ${repo}`));
    const made = place ? (yield* git(path, "rev-parse", "--abbrev-ref", "HEAD")) === branch : listed;
    if (!made) {
      const start = yield* git(repo, "rev-parse", "--verify", `${base ?? "HEAD"}^{commit}`);
      const exists = (yield* exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo)).code === 0;
      if (place) yield* git(path, "switch", ...(exists ? [branch] : ["-c", branch, start]));
      else yield* git(repo, "worktree", "add", ...(exists ? [path, branch] : ["-b", branch, path, start]));
    }
    if (!made && !place) {
      // What T3 runs in a worktree it makes itself.
      for (const script of (yield* scriptsOf(path)).filter((s) => s.runOnWorktreeCreate)) {
        const ran = yield* exec("sh", ["-c", script.command], path, STACK_TIMEOUT_MS);
        if (ran.code !== 0)
          return yield* Effect.fail(new Error(`${script.name} in ${path} exited ${ran.code}: ${ran.out.slice(-2000)}`));
      }
    }
    // The base is where the branch left the history it started from, also when the step runs again.
    return { path, base: yield* git(path, "merge-base", "HEAD", base ?? (yield* git(repo, "rev-parse", "HEAD"))) };
  });
