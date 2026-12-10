// The program's branches and the worktrees its milestones are built in (program.mjs).
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { STACK_TIMEOUT_MS, exec, git, scriptsOf } from "./shell.mjs";

// A kept folder back on the program's branch. What a milestone left there uncommitted is that milestone's: it goes to
// a stash named after its branch, not into the next one. Added first: git stashes no conflict a stopped session left open.
export const home = (path, branch) =>
  Effect.gen(function* () {
    const on = yield* git(path, "rev-parse", "--abbrev-ref", "HEAD");
    if (on === branch) return;
    if ((yield* git(path, "status", "--porcelain")) !== "") {
      yield* git(path, "add", "--all");
      yield* git(path, "stash", "push", "--message", `left on ${on}`);
    }
    yield* git(path, "switch", branch);
  });

// The program's branch in the root and in every repository of epic.json, and a worktree of it in each: the root's is
// where the architect keeps the roadmap, and every milestone is built in them, on its own branch, so one folder
// per repository holds the builds of the whole program. All of it is made once and found again by the runs after.
// A root without epic.json, or whose epic.json names no repository but the root itself, is the whole product: no
// epic plans across repositories there, and a review loop of the root builds each milestone (`loop`).
export const setupOf = (root, branch, base) =>
  Effect.gen(function* () {
    const config = JSON.parse(
      yield* Effect.tryPromise({
        try: () => readFile(join(root, "epic.json"), "utf8").catch((cause) => (cause.code === "ENOENT" ? "{}" : Promise.reject(cause))),
        catch: (cause) => new Error(`${root} has no readable epic.json (${cause.message})`),
      }),
    );
    const repos = Object.fromEntries(Object.entries(config.repos ?? {}).map(([name, repo]) => [name, resolve(root, repo.path)]));
    const alone = Object.values(repos).every((path) => path === resolve(root));
    // As an epic reads it (`configOf` of lib/epic-repos.mjs), which this root never runs.
    if (alone && Object.keys(repos).some((name) => name !== "root"))
      return yield* Effect.fail(new Error(`epic.json: the name "root" and the path "." go together, for the root repository itself`));
    const { ci, coder, reviewer } = config.repos?.root ?? {};
    for (const path of [root, ...Object.values(repos)])
      if ((yield* exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], path)).code !== 0)
        yield* git(path, "branch", branch, yield* git(path, "rev-parse", "--verify", `${base ?? "HEAD"}^{commit}`));
    // shortcut: the worktrees go under ~/.t3/worktrees, T3's default; read T3's own folder once T3CODE_HOME is set here.
    const places = {};
    // epic.json may name the root itself: one folder for both names.
    for (const [name, path] of Object.entries({ ...repos, root })) {
      const place = join(homedir(), ".t3", "worktrees", basename(path), branch.replace("/", "-"));
      places[name] = place;
      if (!`${yield* git(path, "worktree", "list", "--porcelain")}\n`.includes(`worktree ${place}\n`)) {
        yield* git(path, "worktree", "add", place, branch);
        // What T3 runs in a worktree it makes itself: the epics find the folder made and run none.
        for (const script of (yield* scriptsOf(place)).filter((s) => s.runOnWorktreeCreate)) {
          const ran = yield* exec("sh", ["-c", script.command], place, STACK_TIMEOUT_MS);
          if (ran.code !== 0) return yield* Effect.fail(new Error(`${script.name} in ${place} exited ${ran.code}: ${ran.out.slice(-2000)}`));
        }
      }
      yield* home(place, branch);
    }
    return {
      worktree: places.root,
      roadmap: config.roadmap ?? "docs/roadmap.md",
      repos,
      places,
      ...(alone ? { loop: { ...(ci && { ci }), ...(coder && { coder }), ...(reviewer && { reviewer }) } } : {}),
    };
  });
