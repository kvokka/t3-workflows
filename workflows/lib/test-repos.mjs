// The folder of a test and its repositories: nothing of a test is made outside it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git } from "./test-runtime.mjs";

// A project whose CI passes.
export const GATE = '{"scripts":[{"name":"ci","command":"true"}]}';

// A temporary folder `dir`, which is HOME with a git identity of its own from here on, and `cleanup()` that removes it.
// `repo(name, options)` makes the repository `o/<name>` and gives its path: on `branch`, with `files` (path -> text) in
// its first commit, and with `origin: true` a bare copy at `<path>.git` as its remote `origin`.
export const sandbox = (name) => {
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  process.env.HOME = dir;
  process.env.GIT_CONFIG_GLOBAL = join(dir, ".gitconfig");
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = t\n\temail = t@example.org\n");
  const repo = (name, { branch = "main", files = {}, origin = false } = {}) => {
    const path = join(dir, "o", name);
    mkdirSync(path, { recursive: true });
    git(path, "init", "-qb", branch);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(path, file)), { recursive: true });
      writeFileSync(join(path, file), text);
    }
    git(path, "add", ".");
    git(path, "commit", "--allow-empty", "-qm", "test: start");
    if (origin) {
      git(dir, "clone", "-q", "--bare", path, `${path}.git`);
      git(path, "remote", "add", "origin", `${path}.git`);
      git(path, "fetch", "-q", "origin");
    }
    return path;
  };
  return { dir, repo, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
};
