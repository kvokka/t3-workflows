// Git for the steps of a workflow: a command in a checkout, its state, and a copy of a pinned commit.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { exec } from "../engine/exec.mjs";
import { tryPromise } from "../engine/step.mjs";
import { changedIn, git as read, stateOf, TREE_STATUS } from "./read.mjs";
import { commonOf, registering } from "./registry.mjs";

const S = Schema;

const under = (before, worktree, cwd, args) => {
  const [file, ...line] = [...before, "git", ...args];
  return Effect.flatMap(exec(file, line, cwd, undefined, worktree), (r) =>
    r.code === 0 ? Effect.succeed(r.stdout.trim()) : Effect.fail(new Error(`git ${args.join(" ")}: ${r.out.trim()}`)),
  );
};
// Git can create or remove a different checkout than the one it runs in.
const gitFor = (worktree, cwd, ...args) => under([], worktree, cwd, args);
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
  // Git says of a submodule that it changed, and nothing of what.
  if (file.isDirectory() && await statsOf(join(path, ".git"))) return JSON.stringify(await treeIn(path));
  if (!file.isFile()) return "no file";
  const content = createHash("sha256");
  await pipeline(createReadStream(path), content);
  return `${file.mode & 0o111 ? "executable" : "file"} ${content.digest("hex")}`;
};
const treeOf = async (cwd, status) => {
  const state = stateOf(status, cwd);
  const work = [];
  for (const { row, path } of changedIn(status)) work.push(createHash("sha256").update(`${row}\0${await contentOf(join(cwd, path))}`).digest("hex").slice(0, 16));
  return state.dirty ? { ...state, work: work.sort() } : state;
};
const treeIn = async (cwd) => treeOf(cwd, await read(cwd, TREE_STATUS));
export const tree = (cwd) => Effect.flatMap(git(cwd, ...TREE_STATUS), (status) => tryPromise(() => treeOf(cwd, status)));

// Whether somebody touched one of these files after `time`, in milliseconds.
const newer = (files, time) => files.some((file) => file?.ctimeMs > time);
// The stats of `path` and of the folders above it, from `cwd` on, as far as they are there. A link can lead elsewhere, so it
// ends the way.
const wayTo = async (cwd, path) => {
  const way = [await statsOf(cwd)];
  for (const [i] of path.split("/").entries()) {
    const file = await statsOf(join(cwd, ...path.split("/").slice(0, i + 1)));
    if (file) way.push(file);
    if (!file?.isDirectory()) break;
  }
  return way;
};
// An uncommitted path that can have changed after `time`; null for none. An archive or a move keeps the time of a file, so
// the time counts at which the system saw its last change. A folder that somebody moved here keeps even those of its files,
// and a deleted path has none. So each folder above it counts too. That can blame a path for the file beside it, and the
// caller has to leave the last word to a person.
export const newerPath = (cwd, time) => Effect.gen(function* () {
  const rows = changedIn(yield* git(cwd, ...TREE_STATUS));
  if (!rows.length) return null;
  const index = resolve(cwd, yield* git(cwd, "rev-parse", "--git-path", "index"));
  return yield* tryPromise(async () => {
    // `git rm --cached` changes a path and none of its files.
    const staged = rows.find(({ row }) => /^(?:[12] [^.]|u)/.test(row));
    if (staged && newer([await statsOf(index)], time)) return staged.path;
    for (const { row, path } of rows) {
      // The files of a submodule have a repository of their own, and a name that is no text leads to no file.
      if (/^[12u] \S+ S/.test(row) || path.includes("\uFFFD")) return path;
      const [root, ...way] = await wayTo(cwd, path);
      if (newer(way.length ? way : [root], time)) return path;
    }
    return null;
  });
});
// Where HEAD stood at `time`: `{ head }`, with `now` where it stands elsewhere since; without `head` where Git doesn't show
// it. A commit tells nothing of this, since a branch can move to an old one and a commit can name any date. A move of HEAD
// writes its own file or that of the branch. The files that a repository shares, of packed branches or of all, change for
// other reasons too. If one of these is newer, Git's log of HEAD decides, whose dates have to be in order.
export const headAt = (cwd, time) => Effect.gen(function* () {
  const [now, pointer, shared, branch] = (yield* git(cwd, "rev-parse", "HEAD", "--git-path", "HEAD", "--git-common-dir", "--symbolic-full-name", "HEAD")).split("\n");
  const at = (...path) => statsOf(resolve(cwd, ...path));
  const [own, others] = yield* tryPromise(async () => {
    const tables = await Promise.all([dirname(pointer), shared].map((folder) => at(folder, "reftable/tables.list")));
    if (tables[1]) return [[], tables];
    if (branch === "HEAD") return [[await at(pointer)], []]; // as in the middle of a rebase
    const loose = await at(shared, branch);
    return [[await at(pointer), loose], loose ? [] : [await at(shared, "packed-refs")]];
  });
  const written = newer(own, time);
  if (!written && others.every(Boolean) && !newer(others, time)) return { head: now, now };
  const log = (yield* git(cwd, "reflog", "show", "--no-show-signature", "--date=unix", "--format=%H %gd", "HEAD", "--")).split("\n")
    .map((row) => /^(\w+) .*@\{(\d+)\}$/.exec(row)).filter(Boolean).map(([, commit, seconds]) => ({ commit, at: seconds * 1000 + 999 })); // whole seconds
  const then = log.findIndex(({ at }) => at <= time);
  const inOrder = log.slice(0, then + 2).every(({ at }, i, all) => !i || at <= all[i - 1].at);
  // A file of its own was written, so the log has to say by what.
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
