// What Git would delete, or could not bring back, right before a command that writes the tracked files of a checkout. A stash puts them back,
// a switch and a merge bring others. All of them delete what is in their way without a word, where Git ignores it or has no copy of it. Git
// 2.56.1 keeps to `--no-overwrite-ignore` in a fast-forward and a switch alone, and there not for a submodule. Each check here throws an
// error for a person, who has to act first. `gitAfter` runs it once the command has its turn.
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { quoted } from "../engine/exec.mjs";
import { forPeople } from "../engine/secrets.mjs";
import { forPerson, withAdvice } from "../engine/step.mjs";
import { bytesOf, changedIn, textOf, TREE_STATUS } from "./read.mjs";
import { contentOf, placeOf, statsOf } from "./tree.mjs";

const SUBMODULE = "160000";
const ABSENT = "000000";
const listed = (paths) => paths.map((path) => `${path}\0`).join("");
const fields = (stdout) => stdout.split("\0").filter(Boolean);
const indexOf = async (cwd, env) => fields(await bytesOf(cwd, ["ls-files", "-z"], { env }));
// A path as a person can write it: a name that is no text as a word of a shell.
const isText = (path) => Buffer.from(textOf(path)).toString("latin1") === path;
const nameOf = (path) => isText(path) ? textOf(path)
  : `$'${path.replace(/[\\']/g, "\\$&").replace(/[^ -~]/g, (byte) => `\\x${byte.charCodeAt(0).toString(16).padStart(2, "0")}`)}'`;
const wordOf = (path) => isText(path) ? quoted(textOf(path)) : nameOf(path);
// A name can have a credential in it.
const refuse = (message, advice) => { throw forPerson(withAdvice(forPeople(message), forPeople(advice))); };
const AWAY = "Move it away";
const EMPTIED = "Move it away and leave an empty folder in its place";

// What has to go before Git can write or delete the file `path`: that one, or the first above it that is no folder.
const standingAt = async (cwd, path) => {
  const names = path.split("/");
  for (const i of names.keys()) {
    const at = names.slice(0, i + 1).join("/");
    const file = await statsOf(placeOf(cwd, at));
    if (at === path || !file?.isDirectory()) return { at, file };
  }
};
const isEmpty = async (cwd, path) => {
  const file = await statsOf(placeOf(cwd, path));
  return !file || (file.isDirectory() && !(await readdir(placeOf(cwd, path))).length);
};
// The first path there of which Git has no copy, by those it `known` has. An empty folder has nothing to lose.
const unknownIn = async (cwd, known, { at, file }) => {
  if (!file?.isDirectory()) return file && !known.has(at) ? at : undefined;
  if (known.has(`${at}/`)) return; // another repository, as Git lists it
  for (const name of await readdir(placeOf(cwd, at), "latin1")) {
    const path = `${at}/${name}`;
    const found = await unknownIn(cwd, known, { at: path, file: await statsOf(placeOf(cwd, path)) });
    if (found !== undefined) return found;
  }
};
// The first of these files that Git would not give back as it is, such as by a filter or by the ends of its lines. Each goes the way of a stash
// for that: into an index, and out of it to another folder.
const changedByGit = async (cwd, folder, paths) => {
  if (!paths.length) return;
  const env = { ...process.env, GIT_INDEX_FILE: join(folder, "copies") };
  await bytesOf(cwd, ["update-index", "--add", "-z", "--stdin"], { input: listed(paths), env });
  await bytesOf(cwd, ["checkout-index", "--all", `--prefix=${folder}/files/`], { env });
  for (const path of paths) if (await contentOf(placeOf(cwd, path)) !== await contentOf(placeOf(`${folder}/files`, path))) return path;
};

// Somebody can tell Git to show no change of a file, by one of these. `kinds`: those that a command doesn't keep to. `paths`: what it writes to,
// left out for everything.
const HIDING = { h: "assume-unchanged", S: "skip-worktree" };
const nothingHidden = async (cwd, kinds, paths) => {
  for (const row of fields(await bytesOf(cwd, ["ls-files", "-v", "-z"]))) {
    const path = row.slice(2);
    if (!kinds.includes(row[0]) || (paths && !paths.has(path))) continue;
    const file = await statsOf(placeOf(cwd, path));
    if (!file) continue;
    const [, stored] = (await bytesOf(cwd, ["--literal-pathspecs", "ls-files", "-s", "-z", "--", path])).split(" ");
    if (!file.isFile() || (await bytesOf(cwd, ["hash-object", "--stdin-paths"], { input: `"${path.replace(/[\\"]/g, "\\$&").replaceAll("\n", "\\n")}"\n` })).trim() !== stored)
      refuse(`Git was told to show no change of ${nameOf(path)} in ${cwd}, and it has one`, `Run git -C ${quoted(cwd)} update-index --no-${HIDING[row[0]]} -- ${wordOf(path)} and look at that change`);
  }
};
// The uncommitted paths, each with the two letters of Git for the index and the folder and the modes there. Without a look for renames each
// path has a row of its own.
const rowsIn = async (cwd, env) => changedIn(await bytesOf(cwd, [...TREE_STATUS, "--no-renames"], { env })).map(({ row, path }) => {
  if (row[0] === "?") return { path, state: "?" };
  const [, state, , inHead, inIndex, inFolder] = row.split(" ", 6);
  return { path, state, inHead, inIndex, inFolder };
});
// The files that the index only means to have, such as after `git add --intent-to-add` for a look at them in a diff. Git leaves them out of a tree,
// and its status can show them like others.
const intendedIn = async (cwd) => {
  if (!(await rowsIn(cwd)).some(({ state }) => /^(?:\.A|[.D]D|D[AMT])$/.test(state))) return [];
  const tree = (await bytesOf(cwd, ["write-tree"])).trim();
  const added = new Set(fields(await bytesOf(cwd, ["ls-tree", "-r", "-z", "--name-only", tree])));
  return (await indexOf(cwd)).filter((path) => !added.has(path));
};
// Before a stash of all uncommitted work: it has to take all of that and leave a clean checkout, and `git stash apply --index` has to bring the
// index and the files back.
export const beforeStash = async (cwd) => {
  await nothingHidden(cwd, "h");
  const folder = await mkdtemp(join(tmpdir(), "t3-stash-"));
  try {
    // A stash fails with such a file. Out of the index it stays in the folder, and the stash takes it as an untracked one.
    const intended = await intendedIn(cwd);
    const forget = (env) => bytesOf(cwd, ["update-index", "--force-remove", "-z", "--stdin"], { input: listed(intended), env });
    let env;
    if (intended.length) {
      env = { ...process.env, GIT_INDEX_FILE: join(folder, "index") };
      await copyFile(textOf(await bytesOf(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).replace(/\n$/, ""), env.GIT_INDEX_FILE);
      await forget(env);
    }
    await stashable(cwd, folder, env);
    if (intended.length) await forget();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};
// `env`: with another index than that of the checkout. `folder`: for copies of files.
const stashable = async (cwd, folder, env) => {
  const rows = await rowsIn(cwd, env);
  const fails = (path, why, advice) => refuse(`No stash can keep ${nameOf(path)} in ${cwd} and bring it back, since ${why}`, advice);
  const git = (path, ...args) => `git -C ${quoted(cwd)} --literal-pathspecs ${args.join(" ")} -- ${wordOf(path)}`;
  const index = new Set(await indexOf(cwd, env));
  const known = new Set([...index, ...rows.map(({ path }) => path)]);
  // What lies in the way comes first, since no other advice helps before that has gone.
  const folders = new Set();
  for (const { path } of rows) for (let end = path.indexOf("/"); end > 0; end = path.indexOf("/", end + 1)) folders.add(path.slice(0, end));
  for (const at of folders) if (await statsOf(placeOf(cwd, `${at}/.git`))) fails(at, "it is a repository of its own", AWAY);
  for (const { path, state, inFolder } of rows) {
    if (inFolder === SUBMODULE || (state === "?" && path.endsWith("/"))) continue;
    const there = await standingAt(cwd, path);
    // A stash fails with it.
    if (state === "D." && there.at !== path && there.file?.isSymbolicLink()) fails(there.at, "it is a link in the place of a folder", "Commit it");
    // Git can't restore a folder where the index still has the file, and it takes no file from behind a link.
    const lost = index.has(path) && (there.at === path ? there.file?.isDirectory() : there.file?.isSymbolicLink());
    const other = lost ? there.at : await unknownIn(cwd, known, there);
    if (other !== undefined) fails(other, "it is in the place of a tracked file or folder", AWAY);
  }
  // The index alone has the content of such a file.
  for (const { path, state, inIndex } of rows) {
    if (state !== "AD" || inIndex === SUBMODULE) continue;
    const { at, file } = await standingAt(cwd, path);
    if (file) fails(at, "it is in the place of a tracked file or folder", AWAY);
    fails(path, "it is new in the index and gone from the folder", `Run ${git(path, "restore")} to get it back, or ${git(path, "rm", "--cached", "--quiet")} to leave it out`);
  }
  const isSubmodule = ({ inHead, inIndex }) => [inHead, inIndex].includes(SUBMODULE);
  for (const row of rows) {
    const { path, state, inIndex, inFolder } = row;
    if (inFolder === SUBMODULE && inIndex !== SUBMODULE) fails(path, "it is a repository of its own", AWAY);
    // Only the removal of one goes into a stash, and only with other work beside it.
    if (isSubmodule(row) && /^(?:D\.|\.D)$/.test(state)) {
      if (rows.every(isSubmodule)) fails(path, "it is a submodule", "Commit its removal");
    } else if (inIndex === SUBMODULE) fails(path, "it is a submodule", `${await isEmpty(cwd, path) ? "Run" : `${EMPTIED}, then run`} ${git(path, "reset", "--quiet")}`);
  }
  const attributes = rows.length > 1 && rows.find(({ path }) => /(?:^|\/)\.gitattributes$/.test(path));
  if (attributes) fails(attributes.path, "it decides how Git stores the other files", "Commit it");
  const files = [];
  for (const { path } of rows) {
    const file = await statsOf(placeOf(cwd, path));
    if (file && !file.isDirectory()) files.push(path);
  }
  const changed = await changedByGit(cwd, folder, files);
  if (changed !== undefined) fails(changed, "the attributes of the repository change its content", AWAY);
};

// The folders of other repositories at `at` or below it. A link leads elsewhere. One without a checkout has its parts in the folder itself.
const repositoriesAt = async (cwd, at) => {
  const entries = await readdir(placeOf(cwd, at), { encoding: "latin1", withFileTypes: true });
  const names = new Set(entries.map(({ name }) => name));
  if (["HEAD", "objects", "refs"].every((name) => names.has(name))) return [at];
  const found = names.has(".git") ? [at] : [];
  for (const entry of entries) if (entry.isDirectory() && entry.name !== ".git") found.push(...await repositoriesAt(cwd, `${at}/${entry.name}`));
  return found;
};
// Whether another repository may have the only copy of something: a change, a stash, or a commit that none of its remotes had. The build of a
// project can fetch a part of itself as a repository, and that has nothing of its own. Where Git can't tell, it may.
const hasOwnWork = async (path) => {
  try {
    const said = (...args) => bytesOf(path, args);
    if (await said("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none") || await said("stash", "list")) return true;
    // A copy of one tag has its commit on no branch of a remote. Such a tag counts for where nobody has committed since.
    const moves = (await said("reflog", "show", "--format=%gs", "HEAD")).split("\n").filter(Boolean);
    const copied = moves.length && moves.every((move) => /^(?:clone|checkout): /.test(move));
    return !!await said("rev-list", "-1", "HEAD", "--branches", "--tags", ...(await said("remote") ? ["--not", "--remotes", ...(copied ? ["--tags"] : [])] : []));
  } catch {
    return true;
  }
};
// Before the folder of a clean worktree goes, with all that Git ignores there.
export const beforeRemoval = async (cwd) => {
  await nothingHidden(cwd, "hS");
  for (const at of fields(await bytesOf(cwd, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]))) {
    if (!at.endsWith("/")) continue;
    for (const path of await repositoriesAt(cwd, at.slice(0, -1)))
      if (await hasOwnWork(placeOf(cwd, path).toString())) refuse(`${nameOf(path)} in ${cwd} is a repository with work of its own`, AWAY);
  }
  // Git removes no worktree with a submodule. The folder of one that nobody has fetched is empty, and Git says of no file in it.
  for (const row of fields(await bytesOf(cwd, ["ls-files", "-z", "--stage"]))) {
    if (!row.startsWith(SUBMODULE)) continue;
    const path = row.slice(row.indexOf("\t") + 1);
    const names = (await statsOf(placeOf(cwd, path)))?.isDirectory() ? await readdir(placeOf(cwd, path)) : [];
    if (names.length && !names.includes(".git")) refuse(`The folder of the submodule ${nameOf(path)} in ${cwd} has files that Git does not show`, AWAY);
  }
};

// Before a clean checkout goes to the tree or commit `to`.
export const beforeMove = async (cwd, to) => {
  const changes = fields(await bytesOf(cwd, ["diff-tree", "-r", "-z", "--raw", "--no-renames", "--no-abbrev", "HEAD", to, "--"]));
  await nothingHidden(cwd, "hS", new Set(changes.filter((_, i) => i % 2)));
  const known = new Set(await indexOf(cwd));
  // Git then also moves each submodule along, and writes over what that ignores.
  const recurses = (await bytesOf(cwd, ["config", "--type=bool", "--get", "submodule.recurse"], { most: 1 })).trim() === "true";
  const fails = (path, advice) => refuse(`Git would write over ${nameOf(path)} in ${cwd}, and has no copy of it`, advice);
  for (let i = 0; i < changes.length; i += 2) {
    const [before, after, , commit] = changes[i].slice(1).split(" ");
    const path = changes[i + 1];
    const names = (await statsOf(placeOf(cwd, path)))?.isDirectory() && await readdir(placeOf(cwd, path));
    if (names && before === SUBMODULE) {
      // Git leaves the folder of a submodule alone, unless a file comes to its place.
      if (after !== SUBMODULE && after !== ABSENT) {
        if (names.length) fails(path, EMPTIED);
      } else if (recurses && names.includes(".git")) {
        const at = placeOf(cwd, path).toString();
        const target = after === ABSENT ? (await bytesOf(at, ["hash-object", "-t", "tree", "--stdin"], { input: "" })).trim() : commit; // a tree without a file
        // Without that commit Git itself refuses.
        if (after === ABSENT || await bytesOf(at, ["cat-file", "-e", commit]).then(() => true, () => false)) await beforeMove(at, target);
      }
      continue;
    }
    if (names && after === SUBMODULE && !recurses) continue;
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
