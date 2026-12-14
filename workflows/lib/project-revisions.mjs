// Resolve launch commits without changing a branch or checkout. Both the bootstrap CLI
// and the workflow need to select the same source before reading its map and gates.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const git = async (cwd, args, absent) => {
  try {
    // A transfer over the network gets more time than a local read.
    const timeout = args[0] === "ls-remote" || args[0] === "fetch" ? 600_000 : 60_000;
    return (await run("git", args, { cwd, timeout })).stdout.trim();
  } catch (cause) {
    if (absent && cause.code === absent) return null;
    if (args[0] === "ls-remote" || args[0] === "fetch")
      throw new Error(`git ${args[0]} origin ${args.at(-1)} in ${cwd} exited ${cause.code ?? cause.signal}`);
    throw new Error(`git ${args[0]} in ${cwd}: ${cause.stderr?.trim() || cause.message}`);
  }
};

const resolve = (cwd, ref) => git(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`], 1);
export const commitOf = async (cwd, base) => {
  const commit = await resolve(cwd, base);
  if (!commit) throw new Error(`the base "${base}" names no commit in ${cwd}`);
  return commit;
};

export const isAncestor = async (cwd, from, to) => (await git(cwd, ["merge-base", "--is-ancestor", from, to], 1)) !== null;

// Use the advertised object even in a single-branch clone. Neither a tracking ref nor
// FETCH_HEAD (which a concurrent fetch can change) says what origin holds.
export const tipOf = async (cwd, branch) => {
  const ref = `refs/heads/${branch}`;
  const line = await git(cwd, ["ls-remote", "--exit-code", "origin", ref], 2);
  if (!line) return null;
  const [tip, name] = line.split("\t");
  if (name !== ref || !/^[0-9a-f]{40}$/.test(tip)) throw new Error(`Unexpected origin response for ${ref} in ${cwd}`);
  if (!await resolve(cwd, tip)) {
    await git(cwd, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-prune", "--no-auto-maintenance",
      "--no-recurse-submodules", "--refmap=", "origin", ref]);
    await commitOf(cwd, tip);
  }
  return tip;
};

export const selectSource = async (path, branch, issue, record, base, { localOnly = false } = {}) => {
  const local = await resolve(path, `refs/heads/${branch}`);
  const remote = !localOnly && (issue || await git(path, ["remote", "get-url", "origin"], 2));
  const tip = remote ? await tipOf(path, branch) : null;
  if (!record && (local || tip)) throw new Error(`Missing starting commit for existing ${branch} in ${path}`);
  let head = local ?? tip;
  if (issue && local && tip && local !== tip && !await isAncestor(path, tip, local)) {
    if (!await isAncestor(path, local, tip)) throw new Error(`${branch} in ${path} diverged from origin (${tip})`);
    head = tip;
  }
  if (!head) head = await commitOf(path, record?.head ?? base ?? "HEAD");
  else if (record.head !== head && !await isAncestor(path, record.head, head))
    throw new Error(`The starting commit ${record.head} is not an ancestor of ${branch} in ${path}`);
  return { local, tip, head };
};
