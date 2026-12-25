// The private files a run makes for its sessions: long briefs, revision files, copies of a commit. A paused run needs them
// after the container's temporary directory is gone, so they lie in the run's own folder until its end. Original evidence,
// logs and the state of a stand are kept elsewhere.
//
// The run records each one before it makes it, and the clean-up takes what is recorded. What lies in the folder says
// nothing: others can have put something there, under any name, also in the place of what the run made.
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { readingCopy, readingFolder, scratchFolder } from "./files.mjs";
import { tryPromise } from "./step.mjs";

const S = Schema;

// `file`: one file. `folder`: a folder by what its file system knows it by, "" until it is made. `copy`: a copy of a
// commit, by the folder of the repository that has its registration and by its mark there (src/git/snapshot.mjs).
const Made = S.Union([
  S.Struct({ file: S.Literal(true) }), S.Struct({ folder: S.String }), S.Struct({ copy: S.Struct({ common: S.String, mark: S.String }) }),
]);
const recordsOf = (run) => `scratch/${run}/`;
const recordOf = (run, path) => T3.store.entry(recordsOf(run) + relative(scratchFolder(run), path), Made);
const room = (run) => mkdir(scratchFolder(run), { recursive: true, mode: 0o700 });
const absent = (cause) => { if (cause.code !== "ENOENT") throw cause; };
// A folder keeps its number when it is moved, and another one in its place has another number or an earlier birth.
const identityOf = async (path) => {
  const found = await lstat(path, { bigint: true }).catch(absent);
  return found?.isDirectory() ? `${found.dev} ${found.ino} ${found.birthtimeNs}` : "";
};

// A new file of the run with this text, that nobody else can read. `name` stands at its beginning and `type` at its end.
export const privateFile = (run, name, type, text) => Effect.gen(function* () {
  const path = join(scratchFolder(run), `${name}-${randomUUID()}.${type}`);
  yield* recordOf(run, path).set({ file: true });
  yield* tryPromise(async () => {
    await room(run);
    await writeFile(path, text, { mode: 0o400, flag: "wx" });
  });
  return path;
});
export const inputFile = (run, text) => privateFile(run, "brief", "md", text);
// A new empty folder of the run.
export const workingCopy = (run, name) => Effect.gen(function* () {
  const path = join(scratchFolder(run), `${name}-${randomUUID()}`);
  yield* recordOf(run, path).set({ folder: "" });
  yield* tryPromise(async () => {
    await room(run);
    await mkdir(path, { mode: 0o700 });
  });
  yield* recordOf(run, path).set({ folder: yield* tryPromise(() => identityOf(path)) });
  return path;
});
// The record of the copy of a commit that the session `name` reads. Its place is `readingCopy`.
export const copyRecord = (run, name) => recordOf(run, readingCopy(run, name));

// What the run recorded and nobody has removed yet: each with its place and its record.
export const scratchOf = (run) => Effect.map(T3.store.entries(recordsOf(run), Made), (all) => all.map(({ key, value }) => {
  const path = join(scratchFolder(run), key.slice(recordsOf(run).length));
  return { path, made: value, record: recordOf(run, path) };
}));
// Removes a file or a folder that the run made. Another file or folder in its place stays.
export const removeScratch = (path, { file, folder }) => tryPromise(async () => {
  if (file) return unlink(path).catch((cause) => { if (!["EISDIR", "EPERM"].includes(cause.code)) absent(cause); });
  if (folder && await identityOf(path) === folder) return rm(path, { recursive: true, force: true });
  // One that was made and not yet known is empty.
  if (!folder) return rmdir(path).catch((cause) => { if (!["ENOTEMPTY", "ENOTDIR"].includes(cause.code)) absent(cause); });
});
// The same for one of them before the end of the run.
export const discardCopy = (run, path) => Effect.gen(function* () {
  const record = recordOf(run, path);
  const made = Option.getOrNull(yield* record.get);
  if (!made) return;
  yield* removeScratch(path, made);
  yield* record.delete;
});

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
