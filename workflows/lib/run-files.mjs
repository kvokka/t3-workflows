// A paused run needs its inputs after the container's temporary directory is gone.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const runFiles = (id) => join(homedir(), ".t3", "workflow-files", id);
const scratch = (id) => join(runFiles(id), "scratch");

// The journal may point here until onEnd. Keep original evidence, logs and stand state outside.
export const workingCopy = async (id, prefix) => {
  const folder = scratch(id);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  return mkdtemp(join(folder, prefix));
};

export const discardCopies = (id) =>
  Effect.tryPromise({ try: () => rm(scratch(id), { recursive: true, force: true }), catch: (cause) => cause });
