// Git as this process reads it, without the engine: `bin/` uses it as well as the workflows.
import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const NETWORK = ["ls-remote", "fetch"];
const CHECKOUT = ["worktree", "reset"];
// `absent`: the exit code that means there is no such thing, answered with null.
export const git = async (cwd, args, absent) => {
  try {
    // A transfer over the network and a checkout get more time than a local read.
    const timeout = [...NETWORK, ...CHECKOUT].includes(args[0]) ? 600_000 : 60_000;
    return (await run("git", args, { cwd, timeout, maxBuffer: 64 << 20 })).stdout;
  } catch (cause) {
    if (absent && cause.code === absent) return null;
    if (NETWORK.includes(args[0]))
      throw new Error(`git ${args[0]} origin ${args.at(-1)} in ${cwd} exited ${cause.code ?? cause.signal}`, { cause });
    throw new Error(`git ${args[0]} in ${cwd}: ${cause.stderr?.trim() || cause.message}`, { cause });
  }
};
const line = async (...args) => (await git(...args))?.trim() ?? null;

// For a catch: a file that may be absent reads as undefined.
export const optional = (cause) => {
  if (cause.code !== "ENOENT") throw cause;
};

export const STATUS = ["status", "--untracked-files=all"];
export const TREE_STATUS = ["--no-optional-locks", ...STATUS, "--porcelain=v2", "--branch", "--no-ahead-behind"];
export const stateOf = (stdout, cwd) => {
  const head = /^# branch\.oid (.+)$/m.exec(stdout)?.[1];
  const branch = /^# branch\.head (.+)$/m.exec(stdout)?.[1];
  if (!head || !branch) throw new Error(`Cannot read Git status in ${cwd}`);
  return { head, branch, dirty: stdout.split("\n").filter((row) => row && !row.startsWith("#")).length };
};

const resolve = (cwd, ref) => line(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`], 1);
export const commitOf = async (cwd, base) => {
  const commit = await resolve(cwd, base);
  if (!commit) throw new Error(`the base "${base}" names no commit in ${cwd}`);
  return commit;
};
export const isAncestor = async (cwd, from, to) => (await git(cwd, ["merge-base", "--is-ancestor", from, to], 1)) !== null;

// The files `paths` at `commit`, each with its mode. A path that is absent has none.
const modesAt = async (cwd, commit, paths) => {
  const rows = await git(cwd, ["--literal-pathspecs", "ls-tree", "-tz", commit, "--", ...paths]);
  return new Map(rows.split("\0").filter(Boolean).map((row) => [row.slice(row.indexOf("\t") + 1), row.slice(0, 6)]));
};
const blob = (cwd, commit, file) => git(cwd, ["cat-file", "blob", `${commit}:${file}`]);
// The text of a file at a commit, undefined when it has none.
export const textAt = async (cwd, commit, file) =>
  (await modesAt(cwd, commit, [file])).has(file) ? blob(cwd, commit, file) : undefined;

// A missing file or parent is fine. A link can turn a later write into a change of another file or checkout, even when
// the leaf does not exist yet.
export const regularPath = async (cwd, file, commit, label) => {
  const parts = file.split("/");
  const paths = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
  const modes = commit && await modesAt(cwd, commit, paths);
  for (const path of paths) {
    const entry = modes ? modes.get(path) : await lstat(join(cwd, path)).catch(optional);
    if (!entry) return false;
    const valid = path === file
      ? modes ? entry.startsWith("100") : entry.isFile()
      : modes ? entry === "040000" : entry.isDirectory();
    if (!valid) throw new Error(`${label} needs a regular file inside the repository, without symlinks: ${path}`);
  }
  return true;
};

// Git separates fields and records with NULs. Paths and lock reasons can contain newlines. The main checkout is first.
export const worktreesIn = async (cwd) => {
  const stdout = await git(cwd, ["worktree", "list", "--porcelain", "-z"]);
  return stdout.split("\0\0").filter(Boolean).map((record) => {
    const fields = record.split("\0");
    const value = (key) => fields.find((field) => field.startsWith(key))?.slice(key.length);
    return { path: value("worktree "), branch: value("branch refs/heads/"), lock: value("locked ") };
  });
};
export const commonDir = async (cwd) => {
  const path = await realpath(cwd);
  const stdout = await git(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
  // Match the known root first. Either absolute path can itself contain a newline.
  const prefix = path + "\n";
  if (!stdout.startsWith(prefix)) throw new Error(`${cwd} is not a Git root`);
  const common = stdout.slice(prefix.length, -1);
  if (!isAbsolute(common)) throw new Error(`Expected an absolute path: ${common}`);
  return realpath(common);
};

// Use the advertised object even in a single-branch clone. Neither a tracking ref nor
// FETCH_HEAD (which a concurrent fetch can change) says what origin holds.
export const tipOf = async (cwd, branch) => {
  const ref = `refs/heads/${branch}`;
  const row = await line(cwd, ["ls-remote", "--exit-code", "origin", ref], 2);
  if (!row) return null;
  const [tip, name] = row.split("\t");
  if (name !== ref || !/^[0-9a-f]{40}$/.test(tip)) throw new Error(`Unexpected origin response for ${ref} in ${cwd}`);
  if (!await resolve(cwd, tip)) {
    await git(cwd, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-prune", "--no-auto-maintenance",
      "--no-recurse-submodules", "--refmap=", "origin", ref]);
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
