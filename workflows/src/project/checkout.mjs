// The files a run starts with: the checkout a person gives a review loop, and any other repository at a commit.
import { commitOf, commonDir, git, isAncestor, stateOf, TREE_STATUS } from "../git/read.mjs";
import { worktreesIn } from "../git/registry.mjs";
import { withDetached } from "../git/snapshot.mjs";

export const stateIn = async (path) => stateOf(await git(path, TREE_STATUS), path);

// `use(folder)` with the files of `path` at `commit`, in a passing copy. An error names the repository and not the copy.
export const inCopy = (path, commit, use) => withDetached(path, commit, (copy) => use(copy).catch((cause) => {
  throw new Error(cause.message.replaceAll(copy, `${path} at ${commit}`), { cause });
}));
// The same without a copy where the checkout itself has just these files.
export const atCommit = async (path, commit, use) => {
  const { head, dirty } = await stateIn(path);
  return head === commit && !dirty ? use(path) : inCopy(path, commit, use);
};

// A review loop commits in the checkout it is given, so that one is on a branch, clean, and holds the review base.

// Why no loop can work in `worktree` as Git shows it, null where one can.
export const unfit = (worktree, { branch, dirty }) => !branch || branch === "(detached)"
  ? `${worktree} has a detached HEAD: check out the working branch first`
  : dirty ? `${worktree} has ${dirty} uncommitted paths: commit or stash them first` : null;

// The branch a loop would work on in `worktree`, a checkout of the repository that T3 knows at `project`. Reads alone:
// the run looks again when it claims the checkout (`src/loop/setup.mjs`).
export const loopBranchIn = async (project, worktree, base) => {
  if (await commonDir(project) !== await commonDir(worktree)) throw new Error(`${worktree} is not a worktree of ${project}`);
  if (!(await worktreesIn(project)).some(({ path }) => path === worktree)) throw new Error(`${worktree} is not registered in ${project}`);
  const state = await stateIn(worktree);
  const why = unfit(worktree, state);
  if (why) throw new Error(why);
  const from = await commitOf(worktree, base);
  if (!await isAncestor(worktree, from, state.head)) throw new Error(`HEAD ${state.head} in ${worktree} does not descend from ${from}`);
  return state.branch;
};
