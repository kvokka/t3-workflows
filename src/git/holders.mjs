// Who has a checkout or a branch: the workflow that made a worktree, and whoever keeps Git from checking out a branch elsewhere.
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { quoted } from "../engine/exec.mjs";
import { withAdvice } from "../engine/step.mjs";
import { bytesOf, git, optional } from "./read.mjs";
import { commonAt, privateAt, worktreesIn } from "./registry.mjs";

// A claim allows a writer in a borrowed tree too. So whoever makes a worktree leaves a proof of it in Git's private folder
// for this checkout: `markOf` in the file `MARK` there. Removing and recreating the checkout loses that proof.
export const MARK = "t3-workflow";
export const markOf = (path, creator) => `${creator}\n${path}`;
export const bearsMark = async (dir, path, creator) => (await readFile(join(dir, MARK), "utf8").catch(optional)) === markOf(path, creator);
// Whether the checkout at `path` is still the one that `creator` made, of the repository with the folder `common`. Each counts where the caller knows it. A
// person can have put another one there, also with the same branch, commit, and files.
export const isStill = async (path, { creator, common }) => {
  const own = privateAt(path);
  return !!own && (!creator || await bearsMark(own, path, creator)) && (!common || commonAt(path) === common);
};
export const requireStill = async (path, place) => {
  if (!await isStill(path, place)) throw withAdvice(`Another worktree took the place of ${path}`, `Put that of ${place.creator ?? "the run"} back`);
};
export const gone = (repo, at) => `If it is gone for good, run git -C ${quoted(repo)} worktree remove --force --force ${quoted(at)}`;

// What somebody has begun in the checkout `cwd` and not ended, beside a merge: "rebase" or "bisect"; undefined for nothing. HEAD is on no branch meanwhile.
const BEGUN = { "rebase-merge": "rebase", "rebase-apply": "rebase", BISECT_LOG: "bisect" };
export const underWay = async (cwd) => {
  for (const [file, what] of Object.entries(BEGUN))
    if (await stat((await git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", file])).replace(/\n$/, "")).catch(optional)) return what;
};
// How a person ends that.
export const endOf = (what, cwd, branch) => what === "bisect" ? `End the bisection there with git -C ${quoted(cwd)} bisect reset`
  : `Finish the rebase${branch ? ` of ${branch}` : ""} there: resolve and stage each conflict, then run git -C ${quoted(cwd)} rebase --continue. To take it back, first copy what you need from there, ` +
    `since Git resets each changed file, and can write over a file it ignores or show it as a new one. Then run git -C ${quoted(cwd)} rebase --abort`;

// Why `own`, a worktree of the repository of `cwd`, can't get `branch`, or that branch another commit: another checkout has it, or a rebase or a bisection has set
// it aside. Git also counts a checkout whose folder has gone. `{ why, advice }`, null for nothing.
export const heldFrom = async (cwd, branch, own) => {
  const all = (await worktreesIn(cwd)).filter((entry) => entry.branch === branch);
  let at = all.find(({ path }) => path !== own)?.path;
  if (!at && !all.length) {
    // Before a fetch Git looks at all of these, and its dry run changes nothing.
    const ref = `refs/heads/${branch}`;
    const said = await bytesOf(cwd, ["-c", "protocol.file.allow=always", "fetch", "--dry-run", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance", "--no-recurse-submodules", ".", `${ref}:${ref}`],
      { env: { ...process.env, LC_ALL: "C" } }).then(() => "", ({ stderr }) => stderr);
    at = / checked out at '(.*)'$/s.exec(said)?.[1];
    if (said && !at && !said.includes("couldn't find remote ref")) throw new Error(`Git can't tell in ${cwd} who has ${branch}: ${said}`);
  }
  if (!at) return null;
  const there = !!await stat(at).catch(optional), what = there && await underWay(at);
  if (at === own) return { why: `Nobody has ended the ${what || "work"} of ${branch} in ${own}`, advice: endOf(what, at, branch) };
  return { why: `${at} has ${branch}, and the run works on that in ${own}`,
    advice: !there ? `Put that worktree back. ${gone(cwd, at)}` : what ? `${endOf(what, at)}. Then switch that checkout to another branch` : "Switch that checkout to another branch" };
};
