// Working copies of a commit that hold no branch: for a session that only reads, and for a look at a repository at the
// commit a run starts from. They are linked worktrees, since the tools of a project find the main checkout from there.
//
// Only what was made here is removed again. The registration of a copy in its repository, `common`, proves it. The reason of
// its lock, which Git writes first and keeps, gives the place of the copy and a random word, `mark`. The copy links to it.
// So a copy cut short at any moment is recognized, and another worktree or folder that took its place is not. Whoever makes
// a copy keeps its place, its repository and its mark.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { git, optional } from "./read.mjs";
import { commonOf, registering } from "./registry.mjs";

const run = promisify(execFile);
const text = (file) => readFile(file, "utf8").catch(optional);

const COPY = "T3 workflow copy ";
// In the registration, once Git has made it whole: the mark again. A person can give a worktree the same words for its lock.
const SEAL = "t3-workflow";
export const newMark = () => randomUUID();
const reason = ({ path, mark }) => `${COPY}${mark} at ${path}`;
// The folder of the registration made here for a copy, and whether it has the seal. Git can't always name it: one cut short
// lists nowhere.
const registrationOf = async (copy) => {
  const folder = join(copy.common, "worktrees");
  let own;
  for (const name of await readdir(folder).catch(optional) ?? []) {
    const at = join(folder, name);
    if ((await text(join(at, "locked")))?.trimEnd() !== reason(copy)) continue;
    if (await text(join(at, SEAL)) === copy.mark) return { at, sealed: true };
    own ??= { at, sealed: false };
  }
  return own;
};
// Whether something of others is at `path`: neither the worktree of the registration `own` nor a folder without files.
// With `worktree.useRelativePaths` the link of a worktree starts at its folder.
const taken = async (path, own) => {
  const found = await lstat(path).catch(optional);
  if (!found) return false;
  if (!found.isDirectory()) return true;
  const link = await text(join(path, ".git")).catch((cause) => { if (cause.code !== "EISDIR") throw cause; });
  const to = link && /^gitdir: (.+)$/m.exec(link)?.[1];
  const files = await readdir(path);
  if (!to) return files.length > 0;
  if (resolve(await realpath(path), to) !== own?.at) return true;
  // The files come after the seal.
  return files.length > 1 && !own.sealed;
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
// and `git worktree prune` also forgets the ones on a drive that is away. The marks are read under the lock, since another
// process could give the name of a registration that is gone to a new one. A folder can also be out of this process's reach
// while a session works in it, so only a registration of yesterday counts as left. One whose checkout lies elsewhere stays,
// since somebody has moved it there.
const FORGET = `
  for own in "$1"/worktrees/*; do
    test -f "$own/locked" || continue
    said=$(cat "$own/locked")
    link=$(cat "$own/gitdir" 2>/dev/null) || link=
    case "$link" in ""|/*) ;; *) link=$own/$link ;; esac
    if test "$own" = "$2" && test "$said" = "$6"; then
      test -n "$link" && test -e "$link" && ! test "$link" -ef "$5/.git" && continue
    else
      case "$said" in "$3"*" at /"*) ;; *) continue ;; esac
      test -f "$own/$4" && test ! -e "$link" && test ! -e "\${said#* at }" && test -n "$(find "$own/locked" -mmin +1440)" || continue
    fi
    rm -rf -- "$own"
  done`;
const forget = (copy, own) => {
  const [flock, ...lock] = registering(copy.common);
  return run(flock, [...lock, "sh", "-c", FORGET, "sh", copy.common, own?.at ?? "", COPY, SEAL, copy.path, reason(copy)], { timeout: 600_000 });
};

// Removes the copy `{ path, common, mark }` with its registration, whole or not. What others put at that place stays: true.
export const removeDetached = async (copy) => {
  const own = await registrationOf(copy);
  const others = await taken(copy.path, own);
  if (!others) await erase(copy.path);
  if (own && (own.sealed || !others)) await forget(copy, own);
  return others;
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
  await writeFile(join((await registrationOf(copy)).at, SEAL), copy.mark);
  await git(path, ["reset", "--quiet", "--hard", commit]);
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
    await rmdir(folder);
  }
};
