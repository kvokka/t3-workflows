// Git for the steps of a workflow: a command in a checkout, its state, and a copy of a pinned commit.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, readFile, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { isDeepStrictEqual } from "node:util";
import { exec } from "../engine/exec.mjs";
import { forPeople } from "../engine/secrets.mjs";
import { forPerson, tryPromise } from "../engine/step.mjs";
import { isStill } from "./holders.mjs";
import { bytesOf, changedIn, stateOf, statusIn, textOf, TREE_STATUS, whereThere } from "./read.mjs";
import { commonOf, registering } from "./registry.mjs";
import { executable, keptAs, keptWork, partOf } from "./work.mjs";

const S = Schema;

const failed = (cwd, message) => Effect.andThen(tryPromise(() => whereThere(cwd)), Effect.fail(new Error(message)));
const under = (before, worktree, cwd, args, check, shared) => {
  const [file, ...line] = [...before, "git", ...args];
  return Effect.flatMap(exec(file, line, cwd, undefined, worktree, { check, shared }), (r) =>
    r.refusal ? Effect.fail(r.refusal) : r.code === 0 ? Effect.succeed(r.stdout.trim()) : failed(cwd, forPeople(`git ${args.join(" ")}: ${r.out.trim()}`)),
  );
};
// Git can create or remove a different checkout than the one it runs in.
const gitFor = (worktree, cwd, ...args) => under([], worktree, cwd, args);
// The same for a command that changes the registrations of the linked worktrees or reads them (`registering`). `check`: as below.
export const gitRegistering = ({ check, ...options }, worktree, cwd, ...args) =>
  Effect.flatMap(tryPromise(() => commonOf(cwd)), (common) => check ? under([], worktree, cwd, args, check, { path: common, reads: options.reads })
    : under(registering(common, options), worktree, cwd, args));
export const git = (cwd, ...args) => gitFor(undefined, cwd, ...args);
// A command of the run `id` that can delete work, and that belongs on the checkout `place` as the run has seen it, `seen`. `check()` looks at the checkout
// right before it, once nothing else works there, and throws where the command may not begin (obstacles.mjs).
export const gitAfter = ({ place, seen, id, check }, ...args) => under([], place.worktree, place.worktree, args, stillFit(place, seen, id, check));
export const hasBranch = (cwd, branch) =>
  Effect.map(exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], cwd), (r) => r.code === 0);
// `work` tells one state of the uncommitted paths from another, and a clean tree has none. For each path it has a short digest, the two
// letters of Git for the index and the file, and the path with a byte in each character (work.mjs). The digest is of what Git says of the
// path with the content of its file. Commits of other paths and the times of the files change nothing in it.
export const Tree = S.Struct({ head: S.String, branch: S.String, dirty: S.Number, work: S.optional(S.Array(S.String)) });
export const uncommitted = ({ work = [] }) => work.map((one) => textOf(partOf(one).path));
// A path in the status has a byte in each character (`statusIn`), and so has the place of its file here.
export const placeOf = (cwd, path) => Buffer.concat([Buffer.from(`${cwd}/`), Buffer.from(path, "latin1")]);
// A file can stand where a folder above the path was.
export const statsOf = (path) => lstat(path).catch((cause) => { if (!["ENOENT", "ENOTDIR"].includes(cause.code)) throw cause; });
const isRepository = async (path, file) => file?.isDirectory() && !!await statsOf(placeOf(path, ".git"));
export const contentOf = async (path) => {
  const file = await statsOf(path);
  if (!file) return "gone";
  if (file.isSymbolicLink()) return `link ${await readlink(path, "latin1")}`;
  // Git says of a submodule that it changed, and nothing of what. Of another repository in the checkout it says still less.
  if (await isRepository(path, file)) return JSON.stringify(await treeIn(path.toString()));
  if (!file.isFile()) return "no file";
  const content = createHash("sha256");
  const read = await pipeline(createReadStream(path), content).then(() => true, (cause) => { if (!["EACCES", "EPERM"].includes(cause.code)) throw cause; });
  // Such as one of another user, which a container left.
  return `${executable(file.mode)} ${read ? content.digest("hex") : `unreadable ${file.size} ${file.mtimeMs}`}`;
};
// The file at a path of the checkout with the mode and the ID that Git would give it.
const versionAt = async (cwd, path) => {
  const place = placeOf(cwd, path), content = await contentOf(place);
  const mode = { gone: "000000", link: "120000", executable: "100755", file: "100644" }[content.split(" ")[0]];
  const bytes = mode === "120000" ? await readlink(place, "latin1") : mode?.startsWith("100") && await readFile(place, "latin1").catch(() => undefined);
  if (typeof bytes !== "string") return { mode: mode ?? "000000", content };
  return { mode, content, blob: (await bytesOf(cwd, ["hash-object", ...(mode === "120000" ? [] : [`--path=${textOf(path)}`]), "--stdin"], { input: bytes })).trim() };
};
// The store and the page of a run show these paths. Git finds none by a name without its credential, so a person decides about such a file.
const hidden = (path) => {
  const text = textOf(path), shown = forPeople(text);
  return shown === text ? path : Buffer.from(shown).toString("latin1");
};
const treeOf = async (cwd, status) => {
  const { head, branch, dirty } = stateOf(status, cwd);
  const state = { head, branch: textOf(branch), dirty };
  const work = [], changes = changedIn(status), paths = changes.map(({ path }) => path).join("\0");
  const shown = hidden(paths) === paths ? (path) => path : hidden;
  for (const change of changes) work.push(keptAs({ ...change, path: shown(change.path) }, await contentOf(placeOf(cwd, change.path))));
  return dirty ? { ...state, work: work.sort() } : state;
};
const treeIn = async (cwd) => treeOf(cwd, await statusIn(cwd));
const status = (cwd) => Effect.flatMap(exec("git", TREE_STATUS, cwd, undefined, undefined, { encoding: "latin1" }), (r) =>
  r.code === 0 ? Effect.succeed(r.stdout) : failed(cwd, `git ${TREE_STATUS.join(" ")}: ${r.out.trim()}`));
export const tree = (cwd) => Effect.flatMap(status(cwd), (said) => tryPromise(() => treeOf(cwd, said)));
// For the `check` of a script or a command of the run `id` that had to wait: whether the checkout is still the same one (`isStill`) and as the run saw it.
export const stillHere = ({ worktree, creator, common }, seen, id) => async () => {
  if (!await isStill(worktree, { creator, common })) throw forPerson(new Error(`Another worktree took the place of ${worktree} while a command waited for its turn. ` +
    `Put that of ${creator ?? "the run"} back, then run t3 workflow resume ${id}`));
  if (!isDeepStrictEqual(await treeIn(worktree), seen)) throw forPerson(new Error(`${worktree} changed while a command waited for its turn. Move your work away, then run t3 workflow resume ${id}`));
};
export const stillFit = (place, seen, id, check) => async () => {
  await stillHere(place, seen, id)();
  await check();
};

// Whether somebody touched one of these files after `time`, in milliseconds.
const newer = (files, time) => files.some((file) => file?.ctimeMs > time);
// The stats of `path` and of the folders above it, from `cwd` on, as far as they are there. A link can lead elsewhere, so it
// ends the way.
const wayTo = async (cwd, path) => {
  const way = [await statsOf(cwd)];
  for (const [i] of path.split("/").entries()) {
    const file = await statsOf(placeOf(cwd, path.split("/").slice(0, i + 1).join("/")));
    if (file) way.push(file);
    if (!file?.isDirectory()) break;
  }
  return way;
};
// The folder of the checkout counts only for a file that is gone from there, since much else changes it.
const touched = async (cwd, path, time) => {
  const [root, ...way] = await wayTo(cwd, path);
  return newer(way.length ? way : [root], time);
};
// `git rm --cached` and `git restore --staged` change a path and none of its files.
const newerIndex = (cwd, time) => Effect.flatMap(git(cwd, "rev-parse", "--git-path", "index"), (index) =>
  tryPromise(async () => newer([await statsOf(resolve(cwd, index))], time)));
// An uncommitted path that can have changed after `time`; null for none. An archive or a move keeps the time of a file, so
// the time counts at which the system saw its last change. A folder that somebody moved here keeps even those of its files,
// and a deleted path has none. So each folder above it counts too. That can blame a path for the file beside it, and the
// caller has to leave the last word to a person.
export const newerPath = (cwd, time) => Effect.gen(function* () {
  const rows = changedIn(yield* status(cwd));
  if (!rows.length) return null;
  const indexed = yield* newerIndex(cwd, time);
  const found = yield* tryPromise(async () => {
    const staged = indexed && rows.find(({ row }) => /^(?:[12] [^.]|u)/.test(row));
    if (staged) return staged.path;
    for (const { row, path } of rows) {
      // Nothing here shows a change in another repository: a submodule, or one that Git lists as a folder.
      if (/^[12u] \S+ S/.test(row) || path.endsWith("/") || await touched(cwd, path, time)) return path;
    }
  });
  return found === undefined ? null : forPeople(textOf(found));
});
// Whether a part of the uncommitted work at `at` is no longer in the later state `found` as it was.
export const lacks = (found, at) => !!at?.work?.some((one) => !found.work?.includes(one));
// The same for a part that somebody can have taken away or changed after `time`, whether or not a commit has it since. The status of
// Git need not name such a path any more.
export const lost = (cwd, found, at, time) => Effect.gen(function* () {
  if (!lacks(found, at)) return false;
  const indexed = yield* newerIndex(cwd, time);
  return yield* tryPromise(async () => {
    for (const { staged, path } of at.work.filter((one) => !found.work?.includes(one)).map(partOf)) {
      const file = placeOf(cwd, path);
      // As above, nothing shows a change in another repository, but a commit can have taken in that of a submodule.
      if ((staged && indexed) || (found.head === at.head && await isRepository(file, await statsOf(file))) || await touched(cwd, path, time)) return true;
    }
    return false;
  });
});
const nowIn = (cwd) => (path) => versionAt(cwd, path);
const missingFrom = (found, at) => {
  const now = (found?.work ?? []).map(partOf);
  const pathsOf = (parts) => new Set(parts.map(({ path }) => path));
  const [any, inFolder, twice] = [now, now.filter(({ gone }) => !gone), now.filter(({ apart }) => apart)].map(pathsOf);
  return (at.work ?? []).map(partOf).filter(({ path, gone, apart }) => !(gone ? any : inFolder).has(path) || (apart && !twice.has(path)));
};
// The uncommitted paths of `at` that the later state `found` has no more, and that no commit on `branch` has since. A deletion of a file has none of
// its work. Also those with another content in the index than in the folder, where one of the two is left. `cwd`: a checkout of that repository, and the
// one of the work unless `found` is null. `time`: only what somebody took away there after that. `stashes`: those that can have the work, each with
// its parents.
export const vanished = (cwd, found, at, branch, { time = -Infinity, stashes = [] } = {}) => Effect.flatMap(newerIndex(cwd, time), (indexed) => tryPromise(async () => {
  const missing = missingFrom(found, at);
  if (!missing.length) return [];
  const tip = (await bytesOf(cwd, ["for-each-ref", "--format=%(objectname)", `refs/heads/${Buffer.from(branch).toString("latin1")}`])).trim() || found?.head || at.head;
  const there = await keptWork(cwd, missing, at.head, tip, { nowAt: found && nowIn(cwd), stashes });
  const gone = [];
  for (const { one, staged, path } of missing) if (!there.has(one) && (!found || (staged && indexed) || await touched(cwd, path, time))) gone.push(textOf(path));
  return gone;
}));
// What a person changed in the uncommitted work of `at` beside the commits they made since. `strange`: whether `found` has something else than that
// work. `gone`: whether it lacks a part that no commit has. A part can stand there on its own once the rest of its file is in a commit.
export const besideCommits = (cwd, found, at) => tryPromise(async () => {
  const missing = missingFrom(found, at), there = await keptWork(cwd, missing, at.head, found.head, { nowAt: nowIn(cwd) });
  const rests = new Set(missing.filter(({ one }) => there.get(one)?.rest).map(({ path }) => path));
  const parts = (found.work ?? []).filter((one) => !at.work?.includes(one)).map(partOf);
  return { strange: parts.some(({ path, staged }) => staged || !rests.has(path)), gone: missing.some(({ one }) => !there.has(one)) };
});
// Where HEAD stood at `time`: `{ head }`, with `now` where it stands elsewhere since; without `head` where Git doesn't show
// it. `switched`: whether another branch was checked out since, undefined where Git doesn't show that. A commit tells nothing of this, since a branch can
// move to an old one and a commit can name any date. A move of HEAD writes its own file or that of the branch. The files that a
// repository shares, of packed branches or of all, change for other reasons too. If one of these is newer, Git's log of HEAD
// decides, whose dates have to be in order.
export const headAt = (cwd, time) => Effect.gen(function* () {
  const [now, pointer, shared, branch] = (yield* git(cwd, "rev-parse", "HEAD", "--git-path", "HEAD", "--git-common-dir", "--symbolic-full-name", "HEAD")).split("\n");
  const at = (...path) => statsOf(resolve(cwd, ...path));
  let [own, others, switched] = yield* tryPromise(async () => {
    const tables = await Promise.all([dirname(pointer), shared].map((folder) => at(folder, "reftable/tables.list")));
    if (tables[1]) return [[], tables]; // the log tells of a switch
    const file = await at(pointer);
    const switched = newer([file], time);
    if (branch === "HEAD") return [[file], [], switched]; // as in the middle of a rebase
    const loose = await at(shared, branch);
    return [[file, loose], loose ? [] : [await at(shared, "packed-refs")], switched];
  });
  const written = newer(own, time);
  if (!written && others.every(Boolean) && !newer(others, time)) return { head: now, now, switched: false };
  const log = (yield* git(cwd, "reflog", "show", "--no-show-signature", "--date=unix", "--format=%H %gd", "HEAD", "--")).split("\n")
    .map((row) => /^(\w+) .*@\{(\d+)\}$/.exec(row)).filter(Boolean).map(([, commit, seconds]) => ({ commit, at: seconds * 1000 + 999 })); // whole seconds
  const then = log.findIndex(({ at }) => at <= time);
  const inOrder = log.slice(0, then + 2).every(({ at }, i, all) => !i || at <= all[i - 1].at);
  if (switched === undefined && then === 0) switched = false;
  // A file of its own was written, so the log has to say by what.
  return then >= 0 && inOrder && log[0].commit === now && (then > 0 || !written) ? { head: log[then].commit, now, switched } : { now, switched };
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
