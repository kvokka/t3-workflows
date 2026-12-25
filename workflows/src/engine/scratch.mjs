// The private files a run makes for its sessions: long briefs, revision files, copies of a commit. A paused run needs them
// after the container's temporary directory is gone, so they lie in the run's own folder until its end. Original evidence,
// logs and the state of a stand are kept elsewhere.
//
// The run records each one before it makes it, and the clean-up takes what is recorded. What lies in the folder says
// nothing: others can have put something there, under any name.
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rmdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { readingCopy, readingFolder, scratchFolder } from "./files.mjs";
import { tryPromise } from "./step.mjs";

const S = Schema;

// `common`: for a copy of a commit, the folder of the repository that has its registration. Files alone have none.
const Made = S.Struct({ common: S.optional(S.String) });
const recordsOf = (run) => `scratch/${run}/`;
const recordOf = (run, path) => T3.store.entry(recordsOf(run) + relative(scratchFolder(run), path), Made);

// A new folder of the run.
export const workingCopy = (run, prefix) => Effect.gen(function* () {
  const path = join(scratchFolder(run), prefix + randomUUID());
  yield* recordOf(run, path).set({});
  yield* tryPromise(async () => {
    await mkdir(scratchFolder(run), { recursive: true, mode: 0o700 });
    await mkdir(path, { mode: 0o700 });
  });
  return path;
});
export const inputFile = (run, text) => Effect.flatMap(workingCopy(run, "brief-"), (folder) => tryPromise(async () => {
  const path = join(folder, "input.md");
  await writeFile(path, text, { mode: 0o400, flag: "wx" });
  return path;
}));

// The record of the copy of a commit that the session `name` reads. Its place is `readingCopy`.
export const copyRecord = (run, name) => recordOf(run, readingCopy(run, name));

// What the run recorded and nobody has removed yet: each with its place and its record.
export const scratchOf = (run) => Effect.map(T3.store.entries(recordsOf(run), Made), (all) => all.map(({ key, value: { common } }) => {
  const path = join(scratchFolder(run), key.slice(recordsOf(run).length));
  return { path, common, record: recordOf(run, path) };
}));

// Removes the folders of the run that are empty by now. Gives what others put into them, which stays.
const emptied = async (folder) => {
  try {
    await rmdir(folder);
    return [];
  } catch (cause) {
    if (cause.code === "ENOENT") return [];
    if (cause.code !== "ENOTEMPTY") throw cause;
    return (await readdir(folder)).map((name) => join(folder, name));
  }
};
export const closeScratch = (run) => tryPromise(async () => {
  const reading = readingFolder(run);
  return [...await emptied(reading), ...(await emptied(scratchFolder(run))).filter((path) => path !== reading)];
});
