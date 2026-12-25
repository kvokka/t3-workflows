// Where a branch goes on: by what is here, on origin and in a record of its start.
import { commitOf, git, isAncestor, resolve } from "./read.mjs";
import { commonOf, registering } from "./registry.mjs";

// Use the advertised object even in a single-branch clone. Neither a tracking ref nor
// FETCH_HEAD (which a concurrent fetch can change) says what origin holds.
export const tipOf = async (cwd, branch) => {
  const ref = `refs/heads/${branch}`;
  const row = await git(cwd, ["ls-remote", "--exit-code", "origin", ref], 2);
  if (!row) return null;
  const [tip, name] = row.trim().split("\t");
  if (name !== ref || !/^[0-9a-f]{40}$/.test(tip)) throw new Error(`Unexpected origin response for ${ref} in ${cwd}`);
  if (!await resolve(cwd, tip)) {
    await git(cwd, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-prune", "--no-auto-maintenance",
      "--no-recurse-submodules", "--refmap=", "origin", ref], undefined, registering(await commonOf(cwd), { reads: true, hooks: true }));
    await commitOf(cwd, tip);
  }
  return tip;
};

// The commit a program's branch goes on from, by what is here, on origin and in the record of its start.
export const selectSource = async (path, branch, record, base, { localOnly = false } = {}) => {
  const local = await resolve(path, `refs/heads/${branch}`);
  const tip = localOnly ? null : await tipOf(path, branch);
  if (!record && (local || tip)) throw new Error(`Missing starting commit for existing ${branch} in ${path}`);
  let head = local ?? tip;
  if (local && tip && local !== tip && !await isAncestor(path, tip, local)) {
    if (!await isAncestor(path, local, tip)) throw new Error(`${branch} in ${path} diverged from origin (${tip})`);
    head = tip;
  }
  if (!head) head = await commitOf(path, record?.head ?? base ?? "HEAD");
  else if (record.head !== head && !await isAncestor(path, record.head, head))
    throw new Error(`The starting commit ${record.head} is not an ancestor of ${branch} in ${path}`);
  return { local, tip, head };
};
