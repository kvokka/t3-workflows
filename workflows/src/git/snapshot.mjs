// Working copies of a commit that hold no branch: for a session that only reads, and for a look at a repository at the
// commit a run starts from. They are linked worktrees, since the tools of a project find the main checkout from there.
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { git, optional } from "./read.mjs";

// The repository of a working copy, by the link Git keeps in it; undefined where there is none. With
// `worktree.useRelativePaths` the link starts at the copy.
const commonOf = async (path) => {
  const link = await readFile(join(path, ".git"), "utf8").catch(optional);
  const own = link && /^gitdir: (.+)$/m.exec(link)?.[1];
  return own && dirname(dirname(resolve(path, own)));
};
const drop = async (path) => {
  const common = await commonOf(path);
  // Its files belong to nobody. `--force` twice takes a copy whose creation was cut short, which Git keeps locked.
  if (common) await git(common, ["worktree", "remove", "--force", "--force", path]);
  await rm(path, { recursive: true, force: true });
  if (common) await git(common, ["worktree", "prune"]);
};

// A copy of `commit` at `path`. An earlier one there, whole or not, goes first. The files come by `reset`, which runs no
// post-checkout hook: nothing is built or installed in a copy that is only read.
export const detach = async (repo, commit, path) => {
  await drop(path);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await git(repo, ["worktree", "add", "--quiet", "--detach", "--no-checkout", path, commit]);
  await git(path, ["reset", "--quiet", "--hard", commit]);
  return path;
};
export { drop as dropDetached };
export const dropDetachedIn = async (folder) => {
  for (const name of await readdir(folder).catch(optional) ?? []) await drop(join(folder, name));
};

// `use(path)` in a copy of `commit` that is gone afterwards.
export const withDetached = async (repo, commit, use) => {
  const folder = await mkdtemp(join(tmpdir(), "t3-detached-"));
  const path = join(folder, "checkout");
  try {
    return await use(await detach(repo, commit, path));
  } finally {
    await drop(path);
    await rm(folder, { recursive: true, force: true });
  }
};
