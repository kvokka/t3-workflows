// Git for the steps of a workflow: a command in a checkout, its state, and a copy of a pinned commit.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { exec } from "../engine/exec.mjs";
import { tryPromise } from "../engine/step.mjs";
import { changedIn, optional, stateOf, TREE_STATUS } from "./read.mjs";
import { commonOf, registering } from "./registry.mjs";

const S = Schema;

const under = (before, worktree, cwd, args) => {
  const [file, ...line] = [...before, "git", ...args];
  return Effect.flatMap(exec(file, line, cwd, undefined, worktree), (r) =>
    r.code === 0 ? Effect.succeed(r.stdout.trim()) : Effect.fail(new Error(`git ${args.join(" ")}: ${r.out.trim()}`)),
  );
};
// Git can create or remove a different checkout than the one it runs in.
export const gitFor = (worktree, cwd, ...args) => under([], worktree, cwd, args);
// The same for a command that changes the registrations of the linked worktrees or reads them (`registering`).
export const gitRegistering = (options, worktree, cwd, ...args) =>
  Effect.flatMap(tryPromise(() => commonOf(cwd)), (common) => under(registering(common, options), worktree, cwd, args));
export const git = (cwd, ...args) => gitFor(undefined, cwd, ...args);
export const hasBranch = (cwd, branch) =>
  Effect.map(exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], cwd), (r) => r.code === 0);
// `work` tells one state of the uncommitted paths from another, and a clean tree has none: what Git says of each path, with
// the content of its file. Commits of other paths and the times of the files change nothing in it.
export const Tree = S.Struct({ head: S.String, branch: S.String, dirty: S.Number, work: S.optional(S.String) });
const contentOf = async (path) => {
  const file = await lstat(path).catch(optional);
  if (!file) return "gone";
  if (file.isSymbolicLink()) return `link ${await readlink(path)}`;
  if (!file.isFile()) return "no file";
  const content = createHash("sha256");
  await pipeline(createReadStream(path), content);
  return `${file.mode & 0o111 ? "executable" : "file"} ${content.digest("hex")}`;
};
const workOf = (cwd) => Effect.flatMap(git(cwd, ...TREE_STATUS, "-z"), (out) => tryPromise(async () => {
  const state = createHash("sha256");
  for (const { row, path } of changedIn(out)) state.update(`${row}\0${await contentOf(join(cwd, path))}\0`);
  return state.digest("hex");
}));
export const tree = (cwd) => Effect.gen(function* () {
  const state = stateOf(yield* git(cwd, ...TREE_STATUS), cwd);
  return state.dirty ? { ...state, work: yield* workOf(cwd) } : state;
});

// Give a command its own checkout of a pinned commit. No branch or worktree registration
// survives the command and a parallel writer cannot change the files it reads.
export const withSnapshot = (repo, head, use) => Effect.gen(function* () {
  const path = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "t3-snapshot-")));
  return yield* Effect.ensuring(Effect.gen(function* () {
    yield* git(repo, "clone", "--quiet", "--shared", "--no-checkout", "--", repo, path);
    yield* git(path, "checkout", "--quiet", "--detach", head);
    const at = yield* tree(path);
    if (at.head !== head || at.dirty) return yield* Effect.fail(new Error(`Cannot check out ${repo} at ${head}`));
    return yield* use(path);
  }), Effect.promise(() => rm(path, { recursive: true, force: true })));
});
