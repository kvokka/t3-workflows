// A paused run needs its inputs after the container's temporary directory is gone.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// Match T3's base directory, including a home-relative value set outside a shell.
export const t3Path = (...parts) => {
  const base = process.env.T3CODE_HOME?.trim() || "~/.t3";
  const dir = /^~([/\\]|$)/.test(base) ? join(homedir(), base.slice(2)) : resolve(base);
  return join(dir, ...parts);
};

export const runFiles = (id) => t3Path("workflow-files", id);
export const ciLogs = (id) => join(runFiles(id), "ci");
const scratch = (id) => join(runFiles(id), "scratch");

// The journal may point here until onEnd. Keep original evidence, logs and stand state outside.
export const workingCopy = async (id, prefix) => {
  const folder = scratch(id);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  return mkdtemp(join(folder, prefix));
};

export const inputFile = (runId, text) => Effect.tryPromise({
  try: async () => {
    const path = join(await workingCopy(runId, "brief-"), "input.md");
    await writeFile(path, text, { mode: 0o400, flag: "wx" });
    return path;
  },
  catch: (cause) => cause,
});

export const discardCopies = (id) =>
  Effect.tryPromise({ try: () => rm(scratch(id), { recursive: true, force: true }), catch: (cause) => cause });
