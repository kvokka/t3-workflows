// Git for the steps of a workflow: a command in a checkout, its state, and a copy of a pinned commit.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { exec } from "../engine/exec.mjs";
import { tryPromise } from "../engine/step.mjs";
import { changedIn, stateOf, TREE_STATUS } from "./read.mjs";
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
// `work` tells one state of the uncommitted paths from another, and a clean tree has none: for each path what Git says of it
// with the content of its file, as a short digest. Commits of other paths and the times of the files change nothing in it.
export const Tree = S.Struct({ head: S.String, branch: S.String, dirty: S.Number, work: S.optional(S.Array(S.String)) });
// A file can stand where a folder above the path was.
const statsOf = (path) => lstat(path).catch((cause) => { if (!["ENOENT", "ENOTDIR"].includes(cause.code)) throw cause; });
const contentOf = async (path) => {
  const file = await statsOf(path);
  if (!file) return "gone";
  if (file.isSymbolicLink()) return `link ${await readlink(path)}`;
  if (!file.isFile()) return "no file";
  const content = createHash("sha256");
  await pipeline(createReadStream(path), content);
  return `${file.mode & 0o111 ? "executable" : "file"} ${content.digest("hex")}`;
};
const uncommitted = (cwd) => Effect.map(git(cwd, ...TREE_STATUS, "-z"), changedIn);
const workOf = (cwd) => Effect.flatMap(uncommitted(cwd), (rows) => tryPromise(async () => {
  const work = [];
  for (const { row, path } of rows) work.push(createHash("sha256").update(`${row}\0${await contentOf(join(cwd, path))}`).digest("hex").slice(0, 16));
  return work.sort();
}));
export const tree = (cwd) => Effect.gen(function* () {
  const state = stateOf(yield* git(cwd, ...TREE_STATUS), cwd);
  return state.dirty ? { ...state, work: yield* workOf(cwd) } : state;
});
// What of a checkout is newer than `time` in milliseconds, null for nothing: its commit, or an uncommitted path. A commit can
// name any date, and an archive or a move keeps that of a file. So the file that Git made for the commit tells its time, and a
// path tells when the system saw its last change, or that of the nearest folder where it is gone.
export const changedAfter = (cwd, time) => Effect.gen(function* () {
  const [head, objects] = (yield* git(cwd, "rev-parse", "HEAD", "--git-path", "objects")).split("\n");
  const object = resolve(cwd, objects, head.slice(0, 2), head.slice(2));
  const rows = yield* uncommitted(cwd);
  return yield* tryPromise(async () => {
    // Git packs old commits.
    if ((await statsOf(object))?.mtimeMs > time) return "the last commit";
    for (const { path } of rows) {
      let at = join(cwd, path), file;
      while (!(file = await statsOf(at))) at = dirname(at);
      if (file.ctimeMs > time) return path;
    }
    return null;
  });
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
