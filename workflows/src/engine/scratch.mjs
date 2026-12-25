// The private files a run makes for its sessions: long briefs, revision files, copies of a commit. A paused run needs them
// after the container's temporary directory is gone, so they lie in the run's own folder until its end. Original evidence,
// logs and the state of a stand are kept elsewhere.
//
// The run records each one before it makes it, and the clean-up takes what is recorded. What lies in the folder says
// nothing: others can have put something there, under any name, also in the place of what the run made.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { readingCopy, readingFolder, scratchFolder } from "./files.mjs";
import { tryPromise } from "./step.mjs";

const S = Schema;

// `file`: one file, by the digest of its text. `folder`: a folder, by the random word in its file `OWN`. `copy`: a copy of a commit, by the folder of
// the repository that has its registration and by its mark there (src/git/snapshot.mjs).
const Made = S.Union([
  S.Struct({ file: S.String }), S.Struct({ folder: S.String }), S.Struct({ copy: S.Struct({ common: S.String, mark: S.String }) }),
]);
const recordsOf = (run) => `scratch/${run}/`;
const recordOf = (run, path) => T3.store.entry(recordsOf(run) + relative(scratchFolder(run), path), Made);
const room = (run) => mkdir(scratchFolder(run), { recursive: true, mode: 0o700 });
const OWN = ".t3-workflow";
const digest = (text) => createHash("sha256").update(text).digest("hex");
// For a catch: that something is not there, or is something else than expected.
const unless = (...codes) => (cause) => { if (!["ENOENT", ...codes].includes(cause.code)) throw cause; };

// A new file of the run with this text, that nobody else can read. `name` stands at its beginning and `type` at its end.
export const privateFile = (run, name, type, text) => Effect.gen(function* () {
  const path = join(scratchFolder(run), `${name}-${randomUUID()}.${type}`);
  yield* recordOf(run, path).set({ file: digest(text) });
  yield* tryPromise(async () => {
    await room(run);
    await writeFile(path, text, { mode: 0o400, flag: "wx" });
  });
  return path;
});
export const inputFile = (run, text) => privateFile(run, "brief", "md", text);
// A new folder of the run.
export const workingCopy = (run, name) => Effect.gen(function* () {
  const path = join(scratchFolder(run), `${name}-${randomUUID()}`);
  const word = randomUUID();
  yield* recordOf(run, path).set({ folder: word });
  yield* tryPromise(async () => {
    await room(run);
    await mkdir(path, { mode: 0o700 });
    await writeFile(join(path, OWN), word, { flag: "wx" });
  });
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
  if (file) {
    // One that a stop left without its text is empty.
    const text = await readFile(path).catch(unless("EISDIR", "ENOTDIR"));
    return text && (!text.length || digest(text) === file) ? unlink(path) : undefined;
  }
  if (await readFile(join(path, OWN), "utf8").catch(unless("ENOTDIR", "EISDIR")) === folder) return rm(path, { recursive: true, force: true });
  // One that a stop left without its word is empty.
  return rmdir(path).catch(unless("ENOTEMPTY", "ENOTDIR"));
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
    if (cause.code === "ENOTDIR") return [folder];
    if (cause.code !== "ENOTEMPTY") throw cause;
    return (await readdir(folder)).map((name) => join(folder, name));
  }
};
export const closeScratch = (run) => tryPromise(async () => {
  const reading = readingFolder(run);
  return [...await emptied(reading), ...(await emptied(scratchFolder(run))).filter((path) => path !== reading)];
});
