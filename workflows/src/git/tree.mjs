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
// An uncommitted path that changed after `time`, in milliseconds; null for none. An archive or a move keeps the time of a
// file. So a path tells when the system saw its last change, or that of the nearest folder where it is gone.
export const newerPath = (cwd, time) => Effect.flatMap(uncommitted(cwd), (rows) => tryPromise(async () => {
  for (const { path } of rows) {
    let at = join(cwd, path), file;
    while (!(file = await statsOf(at))) at = dirname(at);
    if (file.ctimeMs > time) return path;
  }
  return null;
}));
// Where HEAD stood at `time`: `{ head }`, with `now` where it stands elsewhere since; without `head` where Git doesn't show
// it. A commit tells nothing of this, since a branch can move to an old one and a commit can name any date. A move of HEAD
// writes the file of the branch or of HEAD. Where all is older than `time`, nothing has moved. Git packs the branches at any
// moment, and a person can come back to where they began. Then its log of HEAD decides, whose dates have to be in order.
export const headAt = (cwd, time) => Effect.gen(function* () {
  const [now, own, shared, branch] = (yield* git(cwd, "rev-parse", "HEAD", "--git-path", "HEAD", "--git-common-dir", "--symbolic-full-name", "HEAD")).split("\n");
  const detached = branch === "HEAD"; // as in the middle of a rebase
  const [pointer, packed, loose] = yield* tryPromise(() => Promise.all([own, join(shared, "packed-refs"), ...(detached ? [] : [join(shared, branch)])]
    .map((file) => statsOf(resolve(cwd, file)))));
  const written = [pointer, loose].some((file) => file?.ctimeMs > time);
  if (!written && (loose || detached || packed?.ctimeMs <= time)) return { head: now, now };
  const log = (yield* git(cwd, "reflog", "show", "--no-show-signature", "--date=unix", "--format=%H %gd", "HEAD")).split("\n")
    .map((row) => /^(\w+) .*@\{(\d+)\}$/.exec(row)).filter(Boolean).map(([, commit, seconds]) => ({ commit, at: seconds * 1000 + 999 })); // whole seconds
  const then = log.findIndex(({ at }) => at <= time);
  const inOrder = log.slice(0, then + 2).every(({ at }, i, all) => !i || at <= all[i - 1].at);
  // A file was written, so the log has to say by what.
  return then >= 0 && inOrder && log[0].commit === now && (then > 0 || !written) ? { head: log[then].commit, now } : { now };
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
