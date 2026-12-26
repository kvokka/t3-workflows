// What Git would delete, or could not bring back, right before a command that writes the tracked files of a checkout. A stash puts them back,
// a switch and a merge bring others. All of them delete what is in their way without a word, where Git ignores it or has no copy of it. Git
// 2.56.1 keeps to `--no-overwrite-ignore` in a fast-forward and a switch alone, and there not for a submodule. Each check here throws an
// error for a person, who has to act first. `gitAfter` runs it once the command has its turn.
import { readdir } from "node:fs/promises";
import { quoted } from "../engine/exec.mjs";
import { forPerson, withAdvice } from "../engine/step.mjs";
import { bytesOf, changedIn, statusIn, textOf } from "./read.mjs";
import { placeOf, statsOf } from "./tree.mjs";

const SUBMODULE = "160000";
const ABSENT = "000000";
const fields = (stdout) => stdout.split("\0").filter(Boolean);
const indexOf = async (cwd) => fields(await bytesOf(cwd, ["ls-files", "-z"]));
// A path as a person can write it: a name that is no text as a word of a shell.
const isText = (path) => Buffer.from(textOf(path)).toString("latin1") === path;
const nameOf = (path) => isText(path) ? textOf(path)
  : `$'${path.replace(/[\\']/g, "\\$&").replace(/[^ -~]/g, (byte) => `\\x${byte.charCodeAt(0).toString(16).padStart(2, "0")}`)}'`;
const wordOf = (path) => isText(path) ? quoted(textOf(path)) : nameOf(path);
const refuse = (message, advice) => { throw forPerson(withAdvice(message, advice)); };
const AWAY = "Move it away";
const EMPTIED = "Move that folder away and leave an empty one in its place";

// What has to go before Git can write or delete the file `path`: that one, or the first above it that is no folder.
const standingAt = async (cwd, path) => {
  const names = path.split("/");
  for (const i of names.keys()) {
    const at = names.slice(0, i + 1).join("/");
    const file = await statsOf(placeOf(cwd, at));
    if (at === path || !file?.isDirectory()) return { at, file };
  }
};
// The first path there of which Git has no copy, by those it `known` has. An empty folder has nothing to lose.
const unknownIn = async (cwd, known, { at, file }) => {
  if (!file?.isDirectory()) return file && !known.has(at) ? at : undefined;
  for (const name of await readdir(placeOf(cwd, at), "latin1")) {
    const path = `${at}/${name}`;
    const found = await unknownIn(cwd, known, { at: path, file: await statsOf(placeOf(cwd, path)) });
    if (found !== undefined) return found;
  }
};
// The first of these files whose content Git would not give back as it is, by a filter or by the ends of its lines. Git reads a path in quotes
// from its input. Most files keep their content on the way in, so only the others need a look at the way back.
const BACK = 'git cat-file --filters --path="$1" "$2" | git hash-object --no-filters --stdin';
const changedByGit = async (cwd, paths) => {
  if (!paths.length) return;
  const input = paths.map((path) => `"${path.replace(/[\\"]/g, "\\$&").replaceAll("\n", "\\n")}"\n`).join("");
  const [raw, stored] = await Promise.all([["--no-filters"], ["-w"]].map(async (how) => (await bytesOf(cwd, ["hash-object", ...how, "--stdin-paths"], { input })).split("\n")));
  for (const [i, path] of paths.entries())
    if (raw[i] !== stored[i] && (!isText(path) || (await bytesOf(cwd, ["-c", BACK, "sh", textOf(path), stored[i]], { file: "sh" })).trim() !== raw[i])) return path;
};

// The files that the index only means to have, such as after `git add --intent-to-add` for a look at them in a diff. A stash fails with one.
export const intendedIn = async (cwd) => changedIn(await statusIn(cwd)).filter(({ row, path }) => row.startsWith("1 .A") && isText(path)).map(({ path }) => `:(literal)${textOf(path)}`);
// Before a stash of all uncommitted work: it has to take all of that and leave a clean checkout, and `git stash apply --index` has to bring the
// index and the files back.
export const beforeStash = async (cwd) => {
  const rows = changedIn(await statusIn(cwd));
  const fails = (path, why, advice) => refuse(`No stash can keep ${nameOf(path)} in ${cwd} and bring it back, since ${why}`, advice);
  const git = (path, ...args) => `git -C ${quoted(cwd)} ${args.join(" ")} -- ${wordOf(path)}`;
  const tracked = [];
  for (const { row, path, from } of rows) {
    if (row[0] === "?") {
      if (path.endsWith("/")) fails(path, "it is a repository of its own", AWAY);
      continue;
    }
    const [, state, , ...modes] = row.split(" ", 5);
    // Only the removal of one goes into a stash, and one that the index doesn't have needs other work beside it.
    if (modes.includes(SUBMODULE) && state !== "D." && !(state === ".D" && rows.some((other) => !/^\d .D S/.test(other.row)))) fails(path, "it is a submodule", `${EMPTIED}, run ${git(path, "reset", "--quiet")}`);
    if (/^[ARC]D/.test(state)) fails(path, "it is new in the index and gone from the folder", `Run ${git(path, "restore")} to get it back, or ${git(path, "rm", "--cached", "--quiet")} to leave it out`);
    tracked.push(...(from === undefined ? [path] : [path, from]));
  }
  const index = new Set(await indexOf(cwd));
  // The stash takes the file at a changed path also where the index has none.
  const known = new Set([...index, ...tracked, ...rows.map(({ path }) => path)]);
  for (const path of tracked) {
    const there = await standingAt(cwd, path);
    // Git can't restore a folder where the index still has the file, and it takes no file from behind a link.
    const lost = there.at === path ? there.file?.isDirectory() && index.has(path) : there.file?.isSymbolicLink();
    const other = lost ? there.at : await unknownIn(cwd, known, there);
    if (other !== undefined) fails(other, "it is in the place of a tracked file or folder", AWAY);
  }
  const files = [];
  for (const path of new Set(rows.map(({ path }) => path))) if ((await statsOf(placeOf(cwd, path)))?.isFile()) files.push(path);
  const other = await changedByGit(cwd, files);
  if (other !== undefined) fails(other, "the attributes of the repository change its content", AWAY);
};

// The folders of other repositories at `at` or below it. A link leads elsewhere.
const repositoriesAt = async (cwd, at) => {
  const entries = await readdir(placeOf(cwd, at), { encoding: "latin1", withFileTypes: true });
  const found = entries.some(({ name }) => name === ".git") ? [at] : [];
  for (const entry of entries) if (entry.isDirectory() && entry.name !== ".git") found.push(...await repositoriesAt(cwd, `${at}/${entry.name}`));
  return found;
};
// Whether another repository may have the only copy of something: a change, a stash, or a commit that none of its remotes had. The build of a
// project can fetch a part of itself as a repository, and that has nothing of its own. Where Git can't tell, it may.
const hasOwnWork = async (path) => {
  try {
    const said = (...args) => bytesOf(path, args);
    if (await said("status", "--porcelain", "--ignore-submodules=none") || await said("stash", "list")) return true;
    return !!await said("rev-list", "-1", "HEAD", "--branches", ...(await said("remote") ? ["--not", "--remotes", "--tags"] : []));
  } catch {
    return true;
  }
};
// Before the folder of a clean worktree goes, with all that Git ignores there.
export const beforeRemoval = async (cwd) => {
  for (const at of fields(await bytesOf(cwd, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]))) {
    if (!at.endsWith("/")) continue;
    for (const path of await repositoriesAt(cwd, at.slice(0, -1)))
      if (await hasOwnWork(placeOf(cwd, path).toString())) refuse(`${nameOf(path)} in ${cwd} is a repository with work of its own`, AWAY);
  }
};

// Before a clean checkout goes to the tree or commit `to`.
export const beforeMove = async (cwd, to) => {
  const changes = fields(await bytesOf(cwd, ["diff-tree", "-r", "-z", "--raw", "--no-renames", "HEAD", to, "--"]));
  const known = new Set(await indexOf(cwd));
  const fails = (path, advice) => refuse(`Git would write over ${nameOf(path)} in ${cwd}, and has no copy of it`, advice);
  for (let i = 0; i < changes.length; i += 2) {
    const [before, after] = changes[i].slice(1).split(" ");
    const path = changes[i + 1];
    const folder = (await statsOf(placeOf(cwd, path)))?.isDirectory();
    // Git leaves the folder of a submodule alone, unless a file comes to its place.
    if (folder && (after === SUBMODULE || (before === SUBMODULE && after === ABSENT))) continue;
    if (folder && before === SUBMODULE) {
      if ((await readdir(placeOf(cwd, path))).length) fails(path, EMPTIED);
      continue;
    }
    const other = await unknownIn(cwd, known, await standingAt(cwd, path));
    if (other !== undefined) fails(other, AWAY);
  }
};
// Before a clean checkout takes in the commit `from` by a merge.
export const beforeMerge = async (cwd, from) => {
  // A conflict gives the exit code 1 as well, and the merge then writes the files of this tree too.
  const [merged] = (await bytesOf(cwd, ["merge-tree", "--write-tree", "-z", "--no-messages", "HEAD", from], { most: 1 })).split("\0");
  if (!merged) throw new Error(`Git can't merge ${from} in ${cwd}`);
  await beforeMove(cwd, merged);
};
