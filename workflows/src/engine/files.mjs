// A paused run needs its inputs after the container's temporary directory is gone.
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { tryPromise } from "./step.mjs";

// Match T3's base directory, including a home-relative value set outside a shell.
export const t3Path = (...parts) => {
  const base = process.env.T3CODE_HOME?.trim() || "~/.t3";
  const dir = /^~([/\\]|$)/.test(base) ? join(homedir(), base.slice(2)) : resolve(base);
  return join(dir, ...parts);
};

export const runFiles = (id) => t3Path("workflow-files", id);
export const ciLogs = (id) => join(runFiles(id), "ci");
export const scratchFolder = (id) => join(runFiles(id), "scratch");
// A session that only reads works in a copy of its own (`src/sessions/reading.mjs`). Its hook knows the copy by this path.
export const readingFolder = (id) => join(scratchFolder(id), "reading");
export const readingCopy = (id, name) => join(readingFolder(id), name.replaceAll("/", "-"));
export const inReading = (cwd) => /[\\/]workflow-files[\\/][^\\/]+[\\/]scratch[\\/]reading(?:[\\/]|$)/.test(cwd);

// The journal may point here until onEnd. Keep original evidence, logs and stand state outside.
export const workingCopy = async (id, prefix) => {
  const folder = scratchFolder(id);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  return mkdtemp(join(folder, prefix));
};

export const inputFile = (runId, text) => tryPromise(async () => {
  const path = join(await workingCopy(runId, "brief-"), "input.md");
  await writeFile(path, text, { mode: 0o400, flag: "wx" });
  return path;
});

// The runs that still have such files an hour after they last got one. A younger run is at work or about to end. What
// else is in the folder of all runs, or cannot be read, belongs to nobody here.
const LATE = 60 * 60_000;
export const withScratch = async () => {
  const ids = await readdir(t3Path("workflow-files")).catch(() => []);
  const found = await Promise.all(ids.map((id) => stat(scratchFolder(id)).catch(() => null)));
  return ids.filter((_, i) => found[i] && Date.now() - found[i].mtimeMs > LATE);
};
// `keep`: names in the folder that stay.
export const discardCopies = async (id, keep = []) => {
  const folder = scratchFolder(id);
  if (!keep.length) return rm(folder, { recursive: true, force: true });
  for (const name of await readdir(folder)) if (!keep.includes(name)) await rm(join(folder, name), { recursive: true, force: true });
};
