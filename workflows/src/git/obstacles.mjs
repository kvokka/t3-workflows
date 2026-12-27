// What Git would delete, or could not bring back, right before a command that writes the tracked files of a checkout. A stash puts them back,
// a switch and a merge bring others. All of them delete what is in their way without a word, where Git ignores it or has no copy of it. Git
// 2.56.1 keeps to `--no-overwrite-ignore` in a fast-forward and a switch alone, and there not for a submodule. Each check here throws an
// error for a person, who has to act first. `gitAfter` runs it once the command has its turn.
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { quoted } from "../engine/exec.mjs";
import { forPeople } from "../engine/secrets.mjs";
import { forPerson, withAdvice } from "../engine/step.mjs";
import { bytesOf, changedIn, textOf, TREE_STATUS } from "./read.mjs";
import { contentOf, placeOf, statsOf } from "./tree.mjs";

const READS = 32; // files that a check reads at once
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
// A name can have a credential in it. `away`: the paths that a person takes out of the work by that advice.
const refuse = (message, advice, ...away) => { throw forPerson(withAdvice(forPeople(message), forPeople(advice), { away: away.map(textOf) })); };
const AWAY = "Move it away";
const EMPTIED = "Move it away and leave an empty folder in its place";

// The folders above these paths.
const foldersOf = (paths) => {
  const folders = new Set();
  for (const path of paths) for (let end = path.indexOf("/"); end > 0; end = path.indexOf("/", end + 1)) folders.add(path.slice(0, end));
  return folders;
};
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
// Whether the folder `at` is a repository. One without a checkout has its parts in the folder itself.
const isRepositoryAt = async (cwd, at) => {
  const [own, ...parts] = await Promise.all([".git", "HEAD", "objects"].map((name) => statsOf(placeOf(cwd, `${at}/${name}`))));
  return !!own || parts.every(Boolean);
};
// The first path there of which Git has no copy, by those it `known` has: a file, or a whole repository. An empty folder has nothing to lose.
const unknownIn = async (cwd, known, { at, file }) => {
  if (!file?.isDirectory()) return file && !known.has(at) ? at : undefined;
  if (known.has(`${at}/`)) return; // another repository, as Git lists it
  if (await isRepositoryAt(cwd, at)) return at;
  for (const name of await readdir(placeOf(cwd, at), "latin1")) {
    const path = `${at}/${name}`;
    const found = await unknownIn(cwd, known, { at: path, file: await statsOf(placeOf(cwd, path)) });
    if (found !== undefined) return found;
  }
};
// The first of these files that Git would not give back as it is, such as by a filter or by the ends of its lines. Each goes the way of a stash
// for that: into the index of `env`, and out of it to another folder.
const changedByGit = async (cwd, folder, env, paths) => {
  if (!paths.length) return;
  const taking = (some) => bytesOf(cwd, ["update-index", "--add", "--replace", "-z", "--stdin"], { input: listed(some), env });
  await taking(paths).catch(async (cause) => {
    let path;
    for (const one of paths) if (path === undefined) await taking([one]).catch(() => { path = one; });
    refuse(`Git can't take an uncommitted file in ${cwd}: ${cause.message}`, "Change that file or move it away", ...(path === undefined ? [] : [path]));
  });
  await bytesOf(cwd, ["checkout-index", "-z", "--stdin", `--prefix=${folder}/files/`], { input: listed(paths), env });
  const differs = async (path) => await contentOf(placeOf(cwd, path)) !== await contentOf(placeOf(`${folder}/files`, path));
  for (let i = 0; i < paths.length; i += READS) {
    const some = paths.slice(i, i + READS);
    const found = (await Promise.all(some.map(differs))).indexOf(true);
    if (found >= 0) return some[found];
  }
};

// Somebody can tell Git to show no change of a file, by one of these. `kinds`: those that a command doesn't keep to. `paths`: what it writes to,
// left out for everything.
const HIDING = { h: "assume-unchanged", S: "skip-worktree" };
const hashOf = async (cwd, path) => (await bytesOf(cwd, ["hash-object", "--stdin-paths"], { input: `"${path.replace(/[\\"]/g, "\\$&").replaceAll("\n", "\\n")}"\n` })).trim();
const nothingHidden = async (cwd, kinds, paths) => {
  for (const row of fields(await bytesOf(cwd, ["ls-files", "-v", "-z"]))) {
    const path = row.slice(2);
    if (!kinds.includes(row[0]) || (paths && !paths.has(path))) continue;
    const file = await statsOf(placeOf(cwd, path));
    if (!file) continue;
    const [, stored] = (await bytesOf(cwd, ["--literal-pathspecs", "ls-files", "-s", "-z", "--", path])).split(" ");
    if (!file.isFile() || await hashOf(cwd, path) !== stored)
      refuse(`Git was told to show no change of ${nameOf(path)} in ${cwd}, and it has one`, `Run git -C ${quoted(cwd)} update-index --no-${HIDING[row[0]]} -- ${wordOf(path)} and look at that change`);
  }
};
// The uncommitted paths, each with the two letters of Git for the index and the folder and the modes there. Without a look for renames each
// path has a row of its own.
const rowsIn = async (cwd, env) => changedIn(await bytesOf(cwd, TREE_STATUS, { env })).map(({ row, path }) => {
  if (row[0] === "?") return { path, state: "?" };
  const [, state, , inHead, inIndex, inFolder, old] = row.split(" ", 7);
  return { path, state, inHead, inIndex, inFolder, old };
});
// The files that the index only means to have, such as after `git add --intent-to-add` for a look at them in a diff. Git leaves them out of a tree,
// and its status can show them like others.
const intendedIn = async (cwd) => {
  if (!(await rowsIn(cwd)).some(({ state }) => /^(?:\.A|[.D]D|D[AMT])$/.test(state))) return [];
  const tree = (await bytesOf(cwd, ["write-tree"])).trim();
  const added = new Set(fields(await bytesOf(cwd, ["ls-tree", "-r", "-z", "--name-only", tree])));
  return (await indexOf(cwd)).filter((path) => !added.has(path));
};
// A merge that nobody has ended keeps Git from another branch and, with a conflict, from a stash. A stash of the rest would forget the other side.
const BEGUN = { MERGE_HEAD: ["merge", "commit --no-edit"], CHERRY_PICK_HEAD: ["cherry-pick", "cherry-pick --continue"], REVERT_HEAD: ["revert", "revert --continue"] };
const nothingBegun = async (cwd) => {
  const conflicts = fields(await bytesOf(cwd, ["diff", "--name-only", "--diff-filter=U", "-z"]));
  const first = conflicts.length ? `Resolve the conflicts in ${conflicts.map(nameOf).join(", ")} and stage these files. Then run` : "Run";
  for (const [file, [what, end]] of Object.entries(BEGUN)) {
    if (!await bytesOf(cwd, ["rev-parse", "--verify", "--quiet", file], { most: 1 })) continue;
    // It began with a clean index, and its end the other way takes all of that out, also what somebody has added since.
    const its = (await rowsIn(cwd)).filter(({ state }) => !/^[.?]/.test(state)).map(({ path }) => path);
    const theirs = new Set(fields(await bytesOf(cwd, file === "MERGE_HEAD" ? ["diff", "--name-only", "--no-renames", "-z", "HEAD", file]
      : ["diff-tree", "--root", "-r", "-m", "--no-commit-id", "--name-only", "--no-renames", "-z", file])));
    const own = its.filter((path) => !theirs.has(path)).map(nameOf).join(", ");
    refuse(`Nobody has ended the ${what} in ${cwd}`, `${first} git -C ${quoted(cwd)} ${end} to end it, or ${own && `move ${own} away and run `}git -C ${quoted(cwd)} ${what} --abort to take it back`, ...its);
  }
  if (conflicts.length) refuse(`Git stashes nothing in ${cwd} beside the conflicts in ${conflicts.map(nameOf).join(", ")}`, "Resolve them and stage these files");
};
// Before a stash of all uncommitted work: it has to take all of that and leave a clean checkout, and `git stash apply --index` has to bring the
// index and the files back. `other`: a person makes the stash, so the index stays as it is. `look`: the same for a look that comes before.
export const beforeStash = async (cwd, { other, look } = {}) => {
  await nothingBegun(cwd);
  await nothingHidden(cwd, "h");
  // One folder for each checkout, so a check goes on where another one was cut short, and leaves nothing.
  const [own, index] = textOf(await bytesOf(cwd, ["rev-parse", "--path-format=absolute", "--absolute-git-dir", "--git-path", "index"])).split("\n");
  const folder = join(own, "t3-stash");
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder);
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(folder, "index") };
    await copyFile(index, env.GIT_INDEX_FILE);
    // A stash fails with such a file. Out of the index it stays in the folder, and the stash takes it as an untracked one.
    const intended = await intendedIn(cwd);
    const forget = (env) => bytesOf(cwd, ["update-index", "--force-remove", "-z", "--stdin"], { input: listed(intended), env });
    if (intended.length && other) refuse(`A stash in ${cwd} fails with ${intended.map(nameOf).join(", ")}, which the index only means to have`, `Run git -C ${quoted(cwd)} --literal-pathspecs rm --cached --quiet -- ${intended.map(wordOf).join(" ")}`);
    if (intended.length) await forget(env);
    await stashable(cwd, folder, env);
    // A filter can take its time over the copies.
    await stashable(cwd, null, env);
    if (intended.length && !look) await forget();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};
// `env`: with another index than that of the checkout. `folder`: for copies of files, null for a look without them.
const stashable = async (cwd, folder, env) => {
  const rows = await rowsIn(cwd, env);
  const fails = (path, why, advice) => refuse(`No stash can keep ${nameOf(path)} in ${cwd} and bring it back, since ${why}`, advice, ...(/^Commit/.test(advice) ? [] : [path]));
  const git = (path, ...args) => `git -C ${quoted(cwd)} --literal-pathspecs ${args.join(" ")} -- ${wordOf(path)}`;
  const index = new Set(await indexOf(cwd, env));
  const known = new Set([...index, ...rows.map(({ path }) => path)]);
  // Git ignores a file whose name the last commit has and the index no longer. No other check may read that into the repository first.
  const shown = new Set(rows.filter(({ state }) => state === "?").map(({ path }) => path));
  for (const { path, state, old } of rows) {
    if (state !== "D." || shown.has(path)) continue;
    const file = await statsOf(placeOf(cwd, path));
    if (file && !file.isDirectory() && (!file.isFile() || await hashOf(cwd, path) !== old))
      refuse(`Git ignores ${nameOf(path)} in ${cwd}, and a stash would take it, since the last commit has a file of that name`, `${AWAY}, or commit that removal`, path);
  }
  // What lies in the way comes first, since no other advice helps before that has gone.
  const folders = foldersOf(rows.map(({ path }) => path));
  // A stash leaves out the empty folders that one without a checkout needs.
  for (const at of folders) if (await isRepositoryAt(cwd, at)) fails(at, "it is a repository of its own", AWAY);
  for (const { path, state, inFolder } of rows) {
    if (inFolder === SUBMODULE || (state === "?" && path.endsWith("/"))) continue;
    const there = await standingAt(cwd, path);
    // A stash fails with it.
    if (state === "D." && there.at !== path && there.file?.isSymbolicLink()) fails(there.at, "it is a link in the place of a folder", "Commit it");
    // Git can't restore a folder where the index still has the file, and it takes no file from behind a link.
    const lost = index.has(path) && (there.at === path ? there.file?.isDirectory() : there.file?.isSymbolicLink());
    const other = lost ? there.at : await unknownIn(cwd, known, there);
    if (other === undefined) continue;
    // Git takes a folder with files that it shows once they are in the index. That puts them in the place of a text that the index alone has.
    const inside = rows.filter((row) => row.path.startsWith(`${other}/`)), apart = rows.some((row) => (row.path === other || inside.includes(row)) && /^[^.D][^.]$/.test(row.state));
    fails(other, "it is in the place of a tracked file or folder", !lost || !inside.length ? AWAY
      : `${AWAY}, or ${apart ? "commit what the index has" : `run ${git(other, "add", "--all")} to keep it with the work`}`);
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
    } else if (inIndex === SUBMODULE) {
      // Git keeps the index and the commits of one in the folder of this repository, so it can't move away whole.
      fails(path, "it is a submodule", await isRepositoryAt(cwd, path) ? "Commit the work in it, then commit it here"
        : `${await isEmpty(cwd, path) ? "Run" : `${EMPTIED}, then run`} ${git(path, "reset", "--quiet")} to leave its change out`);
    }
  }
  const attributes = rows.length > 1 && rows.find(({ path }) => /(?:^|\/)\.gitattributes$/.test(path));
  if (attributes) fails(attributes.path, "it decides how Git stores the other files", "Commit it");
  if (!folder) return;
  const files = [];
  for (const path of new Set(rows.map(({ path }) => path))) {
    const file = await statsOf(placeOf(cwd, path));
    if (file && !file.isDirectory()) files.push(path);
  }
  const changed = await changedByGit(cwd, folder, env, files);
  if (changed !== undefined) fails(changed, "the attributes of the repository change its content", AWAY);
};

// The folders of other repositories at `at` or below it. A link leads elsewhere. One without a checkout has its parts in the folder itself.
const repositoriesAt = async (cwd, at) => {
  const entries = await readdir(placeOf(cwd, at), { encoding: "latin1", withFileTypes: true });
  const names = new Set(entries.map(({ name }) => name));
  if (["HEAD", "objects"].every((name) => names.has(name))) return [at];
  const found = names.has(".git") ? [at] : [];
  for (const entry of entries) if (entry.isDirectory() && entry.name !== ".git") found.push(...await repositoriesAt(cwd, `${at}/${entry.name}`));
  return found;
};
// Whether another repository may have the only copy of something: a change, a stash, a commit that no branch of its remotes had, or another
// repository. The build of a project can fetch a part of itself, and that copy has nothing of its own. Where Git can't tell, it may. A tag or a
// log says nothing of where a commit comes from.
const hasOwnWork = async (path) => {
  try {
    const said = async (...args) => textOf(await bytesOf(path, args)).trim();
    await nothingHidden(path, "hS");
    if (changedIn(await bytesOf(path, TREE_STATUS)).length || await said("stash", "list")) return true;
    if ((await said("worktree", "list", "--porcelain")).split("\n\n").length > 1 || await statsOf(await said("rev-parse", "--path-format=absolute", "--git-path", "modules"))) return true;
    return !!await said("rev-list", "-1", "--all", "--reflog", "HEAD", "--not", "--remotes");
  } catch {
    return true;
  }
};
// Before the folder of a clean worktree goes, with all that Git ignores there.
export const beforeRemoval = async (cwd) => {
  await nothingHidden(cwd, "hS");
  const ignored = fields(await bytesOf(cwd, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]));
  const found = [];
  for (const at of ignored) if (at.endsWith("/")) found.push(...await repositoriesAt(cwd, at.slice(0, -1)));
  // Git says nothing of a repository in a folder whose files it tracks here as well.
  for (const at of foldersOf(await indexOf(cwd))) if (await statsOf(placeOf(cwd, `${at}/.git`))) found.push(at);
  for (const path of found) if (await hasOwnWork(placeOf(cwd, path).toString())) refuse(`${nameOf(path)} in ${cwd} is a repository that can have work of its own`, AWAY);
  // Git removes no worktree with a submodule. The folder of one that nobody has fetched is empty, and Git says of no file in it.
  for (const row of fields(await bytesOf(cwd, ["ls-files", "-z", "--stage"]))) {
    if (!row.startsWith(SUBMODULE)) continue;
    const path = row.slice(row.indexOf("\t") + 1);
    const names = (await statsOf(placeOf(cwd, path)))?.isDirectory() ? await readdir(placeOf(cwd, path)) : [];
    if (names.length && !names.includes(".git")) refuse(`The folder of the submodule ${nameOf(path)} in ${cwd} has files that Git does not show`, AWAY);
  }
};

// Before a clean checkout goes to the tree or commit `to`. `along`: `true` where Git moves each submodule along, and writes over what that ignores, or
// "after" where an update of those with another commit follows (`takeAlong` in runs/worktrees.mjs). By default
// the setting of a person says so. It holds for the submodules of a submodule too.
export const beforeMove = async (cwd, to, along) => {
  await nothingBegun(cwd);
  const changes = fields(await bytesOf(cwd, ["diff-tree", "-r", "-z", "--raw", "--no-renames", "--no-abbrev", "--ignore-submodules=none", "HEAD", to, "--"]));
  await nothingHidden(cwd, "hS", new Set(changes.filter((_, i) => i % 2)));
  const known = new Set(await indexOf(cwd));
  const recurses = along === true || (await bytesOf(cwd, ["config", "--type=bool", "--get", "submodule.recurse"], { most: 1 })).trim() === "true";
  const fails = (path, advice) => refuse(`Git would write over ${nameOf(path)} in ${cwd}, and has no copy of it`, advice);
  for (let i = 0; i < changes.length; i += 2) {
    const [before, after, , commit] = changes[i].slice(1).split(" ");
    const path = changes[i + 1];
    const names = (await statsOf(placeOf(cwd, path)))?.isDirectory() && await readdir(placeOf(cwd, path));
    if (names && before === SUBMODULE) {
      // Git leaves the folder of a submodule alone, unless a file comes to its place.
      if (after !== SUBMODULE && after !== ABSENT) {
        if (names.length) fails(path, EMPTIED);
      } else if ((recurses || (along && after !== ABSENT)) && names.includes(".git")) {
        const at = placeOf(cwd, path).toString();
        const target = after === ABSENT ? (await bytesOf(at, ["hash-object", "-t", "tree", "--stdin"], { input: "" })).trim() : commit; // a tree without a file
        // Without that commit Git itself refuses.
        if (after === ABSENT || await bytesOf(at, ["cat-file", "-e", commit]).then(() => true, () => false)) await beforeMove(at, target, recurses || along);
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
  await beforeMove(cwd, merged, "after");
};
