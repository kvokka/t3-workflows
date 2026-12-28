// Git as this process reads it, without the engine: `bin/` uses it as well as the workflows.
import { execFile } from "node:child_process";
import { lstat, readFile, readlink, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, posix } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { attempts, pauseAfter } from "../engine/network.mjs";
import { forPeople } from "../engine/secrets.mjs";

// The error of `execFile` has all that Git and its hooks and helpers printed to standard error. Some print the cause to the other stream.
const execute = promisify(execFile);
const failing = (running, encoding) => running.catch(({ code, signal, message, stdout = "", stderr = "" }) => {
  const said = stderr.trim() || stdout.trim().slice(-2000);
  const told = (text) => forPeople(encoding === "latin1" ? textOf(text) : text);
  throw Object.assign(new Error(told(stderr.trim() ? message : `${message.trim()}\n${said}`.trim())), { code, signal, stderr: told(said) });
});
const run = (file, args, options) => failing(execute(file, args, options));
// Whoever moved the folder of a repository can put it back, so a run waits for them with this advice (engine/step.mjs).
export const whereThere = (cwd) => stat(cwd).catch((cause) => {
  throw cause.code === "ENOENT" ? Object.assign(new Error(`The folder ${cwd} is gone`), { forPerson: true, advice: "Put it back there" }) : cause;
});
const NETWORK = ["ls-remote", "fetch"];
const CHECKOUT = ["worktree", "reset"];
// `absent`: the exit code that means there is no such thing, answered with null. `under`: a command that runs Git, such as
// one that takes a lock first.
export const git = async (cwd, args, absent, under = [], tries = 1) => {
  const [file, ...line] = [...under, "git", ...args];
  try {
    // A transfer over the network and a checkout get more time than a local read.
    const timeout = [...NETWORK, ...CHECKOUT].includes(args[0]) ? 600_000 : 60_000;
    return (await run(file, line, { cwd, timeout, maxBuffer: 64 << 20 })).stdout;
  } catch (cause) {
    if (absent && cause.code === absent) return null;
    await whereThere(cwd);
    if (cause.code === "ENOENT") throw new Error(`${file} is not on PATH`, { cause });
    const said = cause.stderr?.trim();
    if (NETWORK.includes(args[0])) {
      const pause = pauseAfter(tries, said);
      if (pause !== undefined) return delay(pause).then(() => git(cwd, args, absent, under, tries + 1));
      throw new Error(`git ${args[0]} origin ${args.at(-1)} in ${cwd} exited ${cause.code ?? cause.signal}${said ? `: ${said}` : ""}${attempts(tries)}`, { cause });
    }
    throw new Error(`git ${args[0]} in ${cwd}: ${said || cause.message}`, { cause });
  }
};
// What a command of Git prints, with each byte as a character: a file name can be no text. `input`: what it reads, in the same form.
// `most`: the last exit code that is no failure.
export const bytesOf = async (cwd, args, { env, input, most = 0 } = {}) => {
  const running = execute("git", args, { cwd, env, encoding: "latin1", timeout: 600_000, maxBuffer: 256 << 20 });
  if (input !== undefined) running.child.stdin.on("error", () => {}).end(input, "latin1"); // its exit code says why it read no more
  const ended = running.catch((cause) => { if (!(cause.code > 0 && cause.code <= most)) throw cause; return cause; });
  return (await failing(ended, "latin1")).stdout;
};
export const statusIn = (cwd) => bytesOf(cwd, TREE_STATUS);
const line = async (...args) => (await git(...args))?.trim() ?? null;

// For a catch: a file that may be absent reads as undefined.
export const optional = (cause) => {
  if (cause.code !== "ENOENT") throw cause;
};

// Git would write the index otherwise, whose time tells whether somebody changed it.
export const STATUS = ["--no-optional-locks", "status", "--untracked-files=all"];
// With `-z`, which leaves the names of files as they are. The settings of a person can keep Git from telling a change: of a file
// that got its old time and size back, or in a submodule. A renamed file is a new one and a removed one, whatever a person sets.
export const TREE_STATUS = ["-c", "core.trustctime=true", "-c", "core.checkStat=default", ...STATUS, "--ignore-submodules=none", "--no-renames", "--porcelain=v2", "--branch", "--no-ahead-behind", "-z"];
// The uncommitted paths in that status, each with what Git says of it.
const FIELDS = { 1: 8, u: 10, "?": 1 }; // those before the path, by the kind of the row
export const changedIn = (stdout) => {
  return stdout.split("\0").filter((row) => Object.hasOwn(FIELDS, row[0])).map((row) => ({ row, path: row.split(" ").slice(FIELDS[row[0]]).join(" ") }));
};
// A submodule at another commit, with no change of its own.
export const movedAlone = ({ row }) => /^1 \.M SC\.\. /.test(row);
export const textOf = (bytes) => Buffer.from(bytes, "latin1").toString();
export const stateOf = (stdout, cwd) => {
  const [head, branch] = ["# branch.oid ", "# branch.head "].map((name) => stdout.split("\0").find((row) => row.startsWith(name))?.slice(name.length));
  if (!head || !branch) throw new Error(`Cannot read Git status in ${cwd}`);
  return { head, branch, dirty: changedIn(stdout).length };
};

export const resolve = (cwd, ref) => line(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`], 1);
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
const LINK = "120000", FOLDER = "040000"; // modes of Git
const LINKS = 40; // how many Linux follows at most
// The way of `file` at `commit` through the links there, also those of its folders. `links`: each with its `path`, its `target`, and whether it is the
// `last` part of the name. `place`: where the way ends, with its `mode` if the commit has it, undefined where it breaks off or leaves the repository.
const wayAt = async (cwd, commit, file) => {
  const links = [];
  for (let names = file.split("/"), from = ""; ;) {
    const paths = names.map((_, i) => posix.join(from, ...names.slice(0, i + 1)));
    const out = paths.findIndex((path) => path === ".." || path.startsWith("../"));
    const inside = out < 0 ? paths : paths.slice(0, out), asked = inside.filter((path) => path !== ".");
    const modes = asked.length ? await modesAt(cwd, commit, asked) : new Map();
    const i = inside.findIndex((path) => modes.get(path) === LINK);
    const isWay = inside.slice(0, i < 0 ? paths.length - 1 : i).every((path) => path === "." || modes.get(path) === FOLDER);
    if (!isWay || (i < 0 && out >= 0)) return { links };
    if (i < 0) return { links, place: paths.at(-1), mode: modes.get(paths.at(-1)) };
    const path = inside[i], target = await bytesOf(cwd, ["cat-file", "blob", `${commit}:${path}`]);
    links.push({ path, target, last: i === names.length - 1 });
    if (target.startsWith("/") || links.length > LINKS) return { links };
    names = [...textOf(target).split("/"), ...names.slice(i + 1)];
    from = posix.dirname(path);
  }
};
// The text of a file at a commit, undefined when it has none. A link counts as the file it leads to, inside the repository alone.
export const textAt = async (cwd, commit, file) => {
  const { links, place, mode } = await wayAt(cwd, commit, file);
  if (mode?.startsWith("100")) return git(cwd, ["cat-file", "blob", `${commit}:${place}`]);
  if (links.length) throw new Error(`${file} at ${commit} in ${cwd} is a link to no file of the repository`);
  if (mode) throw new Error(`${file} at ${commit} in ${cwd} is no file`);
};

// Whether the working file is the one at a commit, as Git compares them: a checkout can write other ends of lines or the text of a filter. Each link on
// the way to it has to lead where the commit says. Where Git makes no links, it writes a file with the target.
export const isCommitted = async (cwd, commit, file) => {
  const { links, place, mode } = await wayAt(cwd, commit, file);
  for (const { path, target, last } of links) {
    const there = await lstat(join(cwd, path)).catch(optional);
    if (!there?.isSymbolicLink()) return last && !!there?.isFile() && target === await readFile(join(cwd, path), "latin1");
    if (target !== await readlink(join(cwd, path), "latin1")) return false;
  }
  const there = place && await lstat(join(cwd, place)).catch(optional);
  if (!there || !mode) return !there && !mode;
  // Git knows each form that it gives a file in a checkout, unless somebody told it not to look.
  const hidden = /^[a-zS] /.test(await git(cwd, ["--literal-pathspecs", "ls-files", "-v", "--", place]));
  if (!hidden && await git(cwd, ["--literal-pathspecs", "diff", "--quiet", "--no-ext-diff", commit, "--", place], 1) !== null) return true;
  if (await readFile(join(cwd, place), "latin1") === await bytesOf(cwd, ["cat-file", "--filters", `${commit}:${place}`])) return true;
  // Git keeps the ends of lines that a commit already has, though a later rule wants others.
  const blob = await line(cwd, ["rev-parse", `${commit}:${place}`]);
  for (const how of ["--no-filters", `--path=${place}`]) if (blob === await line(cwd, ["hash-object", how, "--", place])) return true;
  return false;
};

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
