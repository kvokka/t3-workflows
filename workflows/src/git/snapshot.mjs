// Working copies of a commit that hold no branch: for a session that only reads, and for a look at a repository at the
// commit a run starts from. They are linked worktrees, since the tools of a project find the main checkout from there.
//
// Only what was made here is removed again. The registration of a copy in its repository, `common`, proves it. The reason of
// its lock, which Git writes first and keeps, gives the place of the copy and a random word, `mark`. The copy links to it.
// So a copy cut short at any moment is recognized, and another worktree or folder that took its place is not. Git also
// writes into the registration where the copy is, so one that somebody moved is theirs, also while its drive is away.
// Whoever makes a copy keeps its place, its repository and its mark.
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { identityOf } from "../engine/files.mjs";
import { git, optional } from "./read.mjs";
import { commonOf, registering, whileLocked } from "./registry.mjs";

// For a catch: that nothing is there. A file can stand where a folder above it was.
const absent = (cause) => { if (!["ENOENT", "ENOTDIR"].includes(cause.code)) throw cause; };
const text = (file) => readFile(file, "utf8").catch(absent);
const line = async (file) => (await text(file))?.replace(/\n$/, "");
const statsOf = (path) => lstat(path, { bigint: true }).catch(absent);

const COPY = /^T3 workflow copy (\S+) at (\/[^]*)$/;
export const newMark = () => randomUUID();
const reason = ({ path, mark }) => `T3 workflow copy ${mark} at ${path}`;
// In the registration, once Git has made it whole: the mark again and the `identityOf` of the folder. A person can give a
// worktree the same words for its lock. A seal of an earlier version has the mark alone.
const SEAL = "t3-workflow";
const sealOf = async (at) => {
  const [mark, folder] = (await text(join(at, SEAL)))?.split("\n") ?? [];
  return { mark, folder };
};
// Where a folder is, whatever stands there now: links are followed above it, as far as somebody can read there, and never
// at the place itself. A person can leave a link where a copy was.
const real = (path) => realpath(path).catch(async () => dirname(path) === path ? path : placeOf(path));
const placeOf = async (path) => join(await real(dirname(path)), basename(path));
// Whether Git has the checkout of the registration `at` somewhere else than at `path`. It writes a path that starts at the
// registration with `worktree.useRelativePaths`, and none before the first moment of a worktree is over.
const movedFrom = async (at, path) => {
  const link = await line(join(at, "gitdir"));
  return !!link && await placeOf(dirname(resolve(at, link))) !== await placeOf(path);
};
// The reason of a lock. What nobody can read here is of another user, whose worktrees can share the repository.
const lockOf = (at) => line(join(at, "locked")).catch(() => undefined);
// The registration made here for a copy. `at`: its folder. `sealed` and `folder`: what the seal says. `moved`: Git has its
// checkout elsewhere by now. A copy that somebody moved has none. But the copy itself can still stand at its place. Then
// T3's data directory has another path, or a person registered a copy of theirs under it. Git can't always name a
// registration. One cut short lists nowhere.
const registrationOf = async (copy) => {
  const folder = join(copy.common, "worktrees");
  const there = await statsOf(copy.path);
  let own, left;
  for (const name of await readdir(folder).catch(optional) ?? []) {
    const at = join(folder, name);
    if (await lockOf(at) !== reason(copy)) continue;
    const seal = await sealOf(at);
    const found = { at, sealed: seal.mark === copy.mark, folder: seal.folder, moved: await movedFrom(at, copy.path) };
    if (found.sealed && !found.moved) return found;
    if (found.sealed && there && seal.folder === identityOf(there)) left = found;
    if (!found.sealed && !found.moved) own ??= found;
  }
  return left ?? own;
};
// What is at `path`: nothing, `ours`, which is the worktree of the registration `own`, or something of `others`. An empty
// folder that nothing proves is `empty`. It stays, and Git can put a worktree into it. The link of a worktree starts at its
// folder with `worktree.useRelativePaths`.
const standing = async (path, own) => {
  const found = await statsOf(path);
  if (!found) return "nothing";
  if (!found.isDirectory()) return "others";
  if (own?.sealed && own.folder === identityOf(found)) return "ours";
  const link = await text(join(path, ".git")).catch((cause) => { if (cause.code !== "EISDIR") throw cause; });
  const to = link && /^gitdir: (.+)$/m.exec(link)?.[1];
  const files = await readdir(path);
  if (!to) return files.length ? "others" : "empty";
  if (resolve(await realpath(path), to) !== own?.at) return "others";
  // The files come after the seal.
  return (own.sealed ? !own.folder : files.length === 1) ? "ours" : "others";
};
// The link goes last. A folder that was half removed still proves whose it is.
const erase = async (path) => {
  for (const name of await readdir(path).catch(optional) ?? [])
    if (name !== ".git") await rm(join(path, name), { recursive: true, force: true });
  await rm(join(path, ".git"), { force: true });
  await rmdir(path).catch(optional);
};

// Takes from the repository `common` the registration made here for a copy, and those of copies whose folder is gone: of a
// look that was interrupted, or of a run whose files somebody deleted. The folder of a registration is all that `git
// worktree remove` deletes beside the files. That command takes a path, which can lead to the worktree of others by now,
// and `git worktree prune` also forgets the ones on a drive that is away. All is read under the lock, since another
// process could give the name of a registration that is gone to a new one. A folder can also be out of this process's reach
// while a session works in it, so only a registration of yesterday counts as left.
const DAY = 24 * 60 * 60 * 1000;
const aged = async (at) => Date.now() - ((await stat(join(at, "locked")).catch(() => {}))?.mtimeMs ?? Infinity) > DAY;
const forget = async (copy, own) => {
  const folder = join(copy.common, "worktrees");
  const registered = async () => (await readdir(folder).catch(optional) ?? []).map((name) => join(folder, name));
  // Most often there is none of yesterday, and then nobody has to wait for the lock.
  if (!own && !(await Promise.all((await registered()).map(aged))).some(Boolean)) return;
  await whileLocked(copy.common, async () => {
    for (const at of await registered()) {
      const said = await lockOf(at);
      const [, mark, path] = COPY.exec(said ?? "") ?? [];
      if (!mark) continue;
      const mine = at === own?.at && said === reason(copy);
      const left = async () => (await sealOf(at)).mark === mark && !await statsOf(path) && await aged(at);
      const drop = async () => { if ((mine || await left()) && !await movedFrom(at, path)) await rm(at, { recursive: true, force: true }); };
      // What nobody can read here, such as the copy of another user, stays and is in nobody's way.
      await (mine ? drop() : drop().catch(() => {}));
    }
  });
};

// Removes the copy `{ path, common, mark }` with its registration, whole or not. What others put at that place stays: true.
export const removeDetached = async (copy) => {
  const own = await registrationOf(copy);
  const there = await standing(copy.path, own);
  if (there === "ours") await erase(copy.path);
  if (own && !own.moved && (own.sealed || there !== "others")) await forget(copy, own);
  return there === "others";
};
export const dropDetached = async (copy) => {
  if (await removeDetached(copy)) throw new Error(`${copy.path} was not made by this workflow, so it stays. Move it to another place, then resume the run`);
};

// Makes that copy, of `commit`. An earlier attempt at it, whole or not, goes first. The files come by `reset`, which runs no
// post-checkout hook: nothing is built or installed in a copy that is only read.
export const detach = async (repo, commit, copy) => {
  const { path, common } = copy;
  await dropDetached(copy);
  await forget(copy);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await git(repo, ["worktree", "add", "--quiet", "--detach", "--no-checkout", "--lock", "--reason", reason(copy), path, commit],
    undefined, registering(common));
  await writeFile(join((await registrationOf(copy)).at, SEAL), `${copy.mark}\n${identityOf(await statsOf(path))}`);
  await git(path, ["reset", "--quiet", "--hard", "--no-recurse-submodules", commit]);
  return path;
};

// `use(path)` in a copy of `commit` that is gone afterwards.
export const withDetached = async (repo, commit, use) => {
  const common = await commonOf(repo);
  const folder = await mkdtemp(join(tmpdir(), "t3-detached-"));
  const copy = { path: join(folder, "checkout"), common, mark: newMark() };
  try {
    return await use(await detach(repo, commit, copy));
  } finally {
    await dropDetached(copy);
    // An empty folder that somebody put there stays.
    await rmdir(folder).catch((cause) => { if (cause.code !== "ENOTEMPTY") throw cause; });
  }
};
