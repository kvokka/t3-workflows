// Working copies of a commit that hold no branch: for a session that only reads, and for a look at a repository at the
// commit a run starts from. They are linked worktrees, since the tools of a project find the main checkout from there.
//
// Only what was made here is removed again. The registration of a copy in its repository, `common`, proves it: it gives the
// place of the copy as the reason of its lock, which Git writes first and keeps, and the copy links to it. So a copy cut
// short at any moment is recognized, and another worktree or folder that took its place is not. Whoever makes a copy keeps
// its place and its repository.
import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { git, optional } from "./read.mjs";
import { commonOf, registering } from "./registry.mjs";

const run = promisify(execFile);
const text = (file) => readFile(file, "utf8").catch(optional);

const MARK = "T3 workflow copy at ";
const reason = (path) => MARK + path;
// The folder of the registration made here for `path`. Git can't always name it: one cut short lists nowhere.
const registrationOf = async (common, path) => {
  const folder = join(common, "worktrees");
  for (const name of await readdir(folder).catch(optional) ?? [])
    if ((await text(join(folder, name, "locked")))?.trimEnd() === reason(path)) return join(folder, name);
};
// Whether something of others is at `path`: neither the worktree of the registration `own` nor a folder without files.
// With `worktree.useRelativePaths` the link of a worktree starts at its folder.
const taken = async (path, own) => {
  const found = await lstat(path).catch(optional);
  if (!found) return false;
  if (!found.isDirectory()) return true;
  const link = await text(join(path, ".git")).catch((cause) => { if (cause.code !== "EISDIR") throw cause; });
  const to = link && /^gitdir: (.+)$/m.exec(link)?.[1];
  return to ? resolve(await realpath(path), to) !== own : (await readdir(path)).length > 0;
};
// The link goes last. A folder that was half removed still proves whose it is.
const erase = async (path) => {
  for (const name of await readdir(path).catch(optional) ?? [])
    if (name !== ".git") await rm(join(path, name), { recursive: true, force: true });
  await rm(join(path, ".git"), { force: true });
  await rmdir(path).catch(optional);
};

// Takes from the repository `common` the registration made here for `path`, and those of copies whose folder is gone: of a
// look that was interrupted, or of a run whose files somebody deleted. The folder of a registration is all that `git
// worktree remove` deletes beside the files. That command takes a path, which can lead to the worktree of others by now,
// and `git worktree prune` also forgets the ones on a drive that is away. The marks are read under the lock, since another
// process could give the name of a registration that is gone to a new one. A folder can also be out of this process's reach
// while a session works in it, so only a registration of yesterday counts as left.
const FORGET = `
  for own in "$1"/worktrees/*; do
    test -f "$own/locked" || continue
    place=$(cat "$own/locked")
    case "$place" in
      "$2$3") ;;
      "$2"*) test ! -e "\${place#"$2"}" && test -n "$(find "$own/locked" -mmin +1440)" || continue ;;
      *) continue ;;
    esac
    rm -rf -- "$own"
  done`;
const forget = (common, path) => {
  const [flock, ...lock] = registering(common);
  return run(flock, [...lock, "sh", "-c", FORGET, "sh", common, MARK, path], { timeout: 600_000 });
};

// Removes the copy at `path` with its registration in `common`, whole or not. What others put at that place stays: true.
export const removeDetached = async (common, path) => {
  const own = await registrationOf(common, path);
  const others = await taken(path, own);
  if (!others) await erase(path);
  if (own) await forget(common, path);
  return others;
};
export const dropDetached = async (common, path) => {
  if (await removeDetached(common, path)) throw new Error(`${path} was not made by this workflow, so it stays. Move it to another place, then resume the run`);
};

// A copy of `commit` at `path`. An earlier one there, whole or not, goes first. The files come by `reset`, which runs no
// post-checkout hook: nothing is built or installed in a copy that is only read.
export const detach = async (repo, commit, path) => {
  const common = await commonOf(repo);
  await dropDetached(common, path);
  await forget(common, path);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await git(repo, ["worktree", "add", "--quiet", "--detach", "--no-checkout", "--lock", "--reason", reason(path), path, commit],
    undefined, registering(common));
  await git(path, ["reset", "--quiet", "--hard", commit]);
  return path;
};

// `use(path)` in a copy of `commit` that is gone afterwards.
export const withDetached = async (repo, commit, use) => {
  const common = await commonOf(repo);
  const folder = await mkdtemp(join(tmpdir(), "t3-detached-"));
  const path = join(folder, "checkout");
  try {
    return await use(await detach(repo, commit, path));
  } finally {
    await dropDetached(common, path);
    await rmdir(folder);
  }
};
