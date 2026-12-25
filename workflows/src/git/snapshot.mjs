// Working copies of a commit that hold no branch: for a session that only reads, and for a look at a repository at the
// commit a run starts from. They are linked worktrees, since the tools of a project find the main checkout from there.
//
// Only what was made here is removed again, and it is known by two marks. A file beside the place of a copy names its
// repository, from before the copy is made. The registration in that repository gives the place as the reason of its
// lock, which Git writes first and keeps. So a copy cut short at any moment is recognized, and another worktree or
// folder that took its place is not.
import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { git, optional } from "./read.mjs";
import { commonOf, registering } from "./registry.mjs";

const run = promisify(execFile);
// Endings that no name of a copy has: of the file that names its repository, and of a copy on its way out.
const ORIGIN = "~repository";
const GONE = "~gone";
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

// Removes the copy at `path` with its registration, whole or not. What others put at that place stays: true.
const remove = async (path) => {
  const common = await text(path + ORIGIN);
  const own = common && await registrationOf(common, path);
  const left = await taken(path, own);
  // Its files belong to nobody. They leave their place at once, since a folder that was half deleted proves nothing.
  if (!left && own) await rename(path, path + GONE).catch(optional);
  else if (!left) await rmdir(path).catch(optional);
  if (own) await forget(common, path);
  await rm(path + GONE, { recursive: true, force: true });
  for (const file of [`${path}~new`, path + ORIGIN]) await rm(file, { force: true });
  return left;
};
export const dropDetached = async (path) => {
  if (await remove(path)) throw new Error(`${path} was not made by this workflow, so it stays. Move it to another place, then resume the run`);
};

// A copy of `commit` at `path`. An earlier one there, whole or not, goes first. The files come by `reset`, which runs no
// post-checkout hook: nothing is built or installed in a copy that is only read.
export const detach = async (repo, commit, path) => {
  await dropDetached(path);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const common = await commonOf(repo);
  await forget(common, path);
  await writeFile(`${path}~new`, common);
  await rename(`${path}~new`, path + ORIGIN);
  await git(repo, ["worktree", "add", "--quiet", "--detach", "--no-checkout", "--lock", "--reason", reason(path), path, commit],
    undefined, registering(common));
  await git(path, ["reset", "--quiet", "--hard", commit]);
  return path;
};
// Removes every copy in `folder`. Gives what else is there, which stays.
export const dropDetachedIn = async (folder) => {
  const names = await readdir(folder).catch(optional) ?? [];
  const copies = new Set(names.map((name) => name.replace(/~[^~]*$/, "")));
  const left = [];
  for (const name of copies) if (await remove(join(folder, name))) left.push(join(folder, name));
  return left;
};

// `use(path)` in a copy of `commit` that is gone afterwards.
export const withDetached = async (repo, commit, use) => {
  const folder = await mkdtemp(join(tmpdir(), "t3-detached-"));
  const path = join(folder, "checkout");
  try {
    return await use(await detach(repo, commit, path));
  } finally {
    await dropDetached(path);
    await rm(folder, { recursive: true, force: true });
  }
};
