// Where the runs keep their files in T3's data directory, for the workflows and for the tools beside them.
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
export const scratchFolder = (id) => join(runFiles(id), "scratch");
// A session that only reads works in a copy of its own (`src/sessions/reading.mjs`). Its hook knows the copy by this path.
export const readingFolder = (id) => join(scratchFolder(id), "reading");
export const readingCopy = (id, name) => join(readingFolder(id), name.replaceAll("/", "-"));
export const inReading = (cwd) => /[\\/]workflow-files[\\/][^\\/]+[\\/]scratch[\\/]reading(?:[\\/]|$)/.test(cwd);
