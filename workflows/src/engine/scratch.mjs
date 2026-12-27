// The private files a run makes for its sessions: long briefs, revision files, copies of a commit. A paused run needs them
// after the container's temporary directory is gone, so they lie in the run's own folder until its end. Original evidence,
// logs and the state of a stand are kept elsewhere.
//
// The run records each one before it makes it, and the clean-up takes what is recorded. What lies in the folder says
// nothing: others can have put something there, under any name, also in the place of what the run made. So the record has
// what tells it from every other file and folder. Where the server stopped before that was known, it stays as well.
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, rm, rmdir, unlink } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { identityOf, readingCopy, readingFolder, scratchFolder } from "./files.mjs";
import { tryPromise } from "./step.mjs";

const S = Schema;

// `file`: one file, by its `identityOf` and the digest of the text it gets. `folder`: a folder with all in it, by its
// `identityOf`. Neither has one before the run made it. `copy`: a copy of a commit, by the folder of the repository that has its
// registration and by its mark there (src/git/snapshot.mjs).
const Made = S.Union([
  S.Struct({ file: S.Struct({ id: S.optional(S.String), digest: S.optional(S.String) }) }),
  S.Struct({ folder: S.Struct({ id: S.optional(S.String) }) }),
  S.Struct({ copy: S.Struct({ common: S.String, mark: S.String }) }),
]);
const recordsOf = (run) => `scratch/${run}/`;
// By the name in the folder of the run, and by the whole path elsewhere.
const recordOf = (run, path) => {
  const name = relative(scratchFolder(run), path);
  return T3.store.entry(recordsOf(run) + (name.startsWith("..") ? path : name), Made);
};
const room = (run) => mkdir(scratchFolder(run), { recursive: true, mode: 0o700 });
const digestOf = (text) => createHash("sha256").update(text).digest("hex");
// A file can stand where a folder above it was.
const statsOf = (path) => lstat(path, { bigint: true }).catch((cause) => { if (!["ENOENT", "ENOTDIR"].includes(cause.code)) throw cause; });

// A new file of the run with this text, that nobody else can read. `name` stands at its beginning and `type` at its end.
// The text goes in at once, before anybody can have written there. A stop before the run has recorded both leaves the file.
export const privateFile = (run, name, type, text) => Effect.gen(function* () {
  const path = join(scratchFolder(run), `${name}-${randomUUID()}.${type}`);
  const record = recordOf(run, path);
  yield* record.set({ file: {} });
  const file = yield* tryPromise(async () => {
    await room(run);
    const file = await open(path, "wx", 0o400);
    try {
      await file.writeFile(text);
      return file;
    } catch (cause) {
      await file.close();
      throw cause;
    }
  });
  yield* Effect.ensuring(Effect.gen(function* () {
    const id = yield* tryPromise(async () => identityOf(await file.stat({ bigint: true })));
    yield* record.set({ file: { id, digest: digestOf(text) } });
  }), Effect.promise(() => file.close()));
  return path;
});
export const inputFile = (run, text) => privateFile(run, "brief", "md", text);
// A new folder of the run. `parent`: where it lies, for one that needs another file system.
export const workingCopy = (run, name, parent = scratchFolder(run)) => Effect.gen(function* () {
  const path = join(parent, `${name}-${randomUUID()}`);
  const record = recordOf(run, path);
  yield* record.set({ folder: {} });
  const id = yield* tryPromise(async () => {
    await room(run);
    await mkdir(path, { mode: 0o700 });
    return identityOf(await statsOf(path));
  });
  yield* record.set({ folder: { id } });
  return path;
});
// The record of the copy of a commit that the session `name` reads. Its place is `readingCopy`.
export const copyRecord = (run, name) => recordOf(run, readingCopy(run, name));

// What the run recorded and nobody has removed yet: each with its place and its record. A record in another form is of an
// earlier version. What it is about can't be told from others and stays, and the clean-up goes on.
const known = ({ file, folder, copy }) => [file, folder, copy].some((made) => made && typeof made === "object");
export const scratchOf = (run) => Effect.map(T3.store.entries(recordsOf(run), S.Json), (all) => all.map(({ key, value }) => {
  const path = resolve(scratchFolder(run), key.slice(recordsOf(run).length));
  return { path, made: known(value) ? value : { file: {} }, record: recordOf(run, path) };
}));
// Removes a file or a folder that the run made. Another one in its place stays, and so does a file with any other text than
// the run gave it: of a person, or cut short by a stop.
export const removeScratch = (path, { file, folder }) => tryPromise(async () => {
  const { id, digest } = file ?? folder;
  const found = await statsOf(path);
  if (!found || !id || identityOf(found) !== id) return;
  if (folder) await rm(path, { recursive: true, force: true });
  else if (digestOf(await readFile(path)) === digest) await unlink(path);
});
// The same for one of them before the end of the run.
export const discardCopy = (run, path) => Effect.gen(function* () {
  const record = recordOf(run, path);
  const made = Option.getOrNull(yield* record.get);
  if (!made) return;
  yield* removeScratch(path, made);
  yield* record.delete;
});

// `use(path)` with a new folder of the run in `parent` that is gone afterwards. Where that fails, or the server stops before it, the clean-up of the run has
// the record.
export const withWorkingCopy = (run, name, parent, use) => Effect.flatMap(workingCopy(run, name, parent), (path) =>
  Effect.ensuring(use(path), Effect.catch(discardCopy(run, path), () => Effect.void)));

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
