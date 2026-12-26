// What stands where Git is about to write. A stash puts the tracked files back, and a merge brings new ones. Both delete whatever is in
// their way that Git ignores, without a word: Git 2.56.1 keeps to `--no-overwrite-ignore` in a fast-forward and a switch alone.
import { readdir } from "node:fs/promises";
import { exec } from "../engine/exec.mjs";
import { tryPromise } from "../engine/step.mjs";
import { changedIn, textOf } from "./read.mjs";
import { placeOf, statsOf, status } from "./tree.mjs";

// The fields that a command of Git ends with a zero byte. `most`: the last exit code that is no failure.
const fields = (cwd, args, most = 0) => Effect.flatMap(exec("git", args, cwd, undefined, undefined, "latin1"), ({ code, stdout, out }) =>
  code > most ? Effect.fail(new Error(`git ${args.join(" ")} in ${cwd}: ${out.trim()}`)) : Effect.succeed(stdout.split("\0").filter(Boolean)));
// What has to go before Git can write or delete the file `path`: that one, or the first above it that is no folder.
const standingAt = async (cwd, path) => {
  const names = path.split("/");
  for (const i of names.keys()) {
    const at = names.slice(0, i + 1).join("/");
    const file = await statsOf(placeOf(cwd, at));
    if (at === path || !file?.isDirectory()) return { at, file };
  }
};
// Whether Git has a copy of all that is there, by the paths it `known` has. An empty folder has nothing to lose.
const isKept = async (cwd, known, { at, file }) => {
  if (!file?.isDirectory()) return !file || known.has(at);
  for (const name of await readdir(placeOf(cwd, at), "latin1")) {
    const path = `${at}/${name}`;
    if (!await isKept(cwd, known, { at: path, file: await statsOf(placeOf(cwd, path)) })) return false;
  }
  return true;
};

// An uncommitted path that a stash can't keep and bring back, null for none. That is another repository. It is also what took the place of
// a tracked file and has something that Git ignores. Git also fails to restore a folder where the index still has the file, and
// takes no file from behind a link.
export const unstashable = (cwd) => Effect.gen(function* () {
  const rows = changedIn(yield* status(cwd));
  const repository = rows.find(({ row, path }) => row[0] === "?" && path.endsWith("/"));
  if (repository) return textOf(repository.path);
  const index = new Set(yield* fields(cwd, ["ls-files", "-z"]));
  const paths = rows.filter(({ row }) => row[0] !== "?").flatMap(({ path, from }) => from === undefined ? [path] : [path, from]);
  // The stash takes the file at a changed path also where the index has none.
  const known = new Set([...index, ...paths, ...rows.map(({ path }) => path)]);
  return yield* tryPromise(async () => {
    for (const path of paths) {
      const there = await standingAt(cwd, path);
      const fails = there.at === path ? there.file?.isDirectory() && index.has(path) : there.file?.isSymbolicLink();
      if (fails || !await isKept(cwd, known, there)) return textOf(there.at);
    }
    return null;
  });
});

// What a merge of `from` into the clean checkout would write over, null for nothing.
export const overwrittenBy = (cwd, from) => Effect.gen(function* () {
  // A conflict gives the exit code 1 as well, and the merge then writes the files of this tree too.
  const [merged] = yield* fields(cwd, ["merge-tree", "--write-tree", "-z", "--no-messages", "HEAD", from], 1);
  if (!merged) return yield* Effect.fail(new Error(`Git can't merge ${from} in ${cwd}`));
  const paths = yield* fields(cwd, ["diff-tree", "-r", "-z", "--name-only", "--no-renames", "HEAD", merged]);
  const entries = (yield* fields(cwd, ["ls-files", "-z", "--stage"])).map((entry) => ({ path: entry.slice(entry.indexOf("\t") + 1), submodule: entry.startsWith("160000") }));
  const known = new Set(entries.map(({ path }) => path));
  // A merge leaves the folder of a submodule alone.
  const submodules = new Set(entries.filter(({ submodule }) => submodule).map(({ path }) => path));
  return yield* tryPromise(async () => {
    for (const path of paths) {
      if (submodules.has(path)) continue;
      const there = await standingAt(cwd, path);
      if (!await isKept(cwd, known, there)) return textOf(there.at);
    }
    return null;
  });
});
