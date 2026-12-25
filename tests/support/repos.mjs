// The folder of a test and its repositories: nothing of a test is made outside it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { git } from "./runtime.mjs";

// A project whose CI passes.
export const GATE = '{"scripts":[{"name":"ci","command":"true"}]}';
// The map of a platform whose members lie beside it, `o/<name>` each, by their short names.
export const mapOf = (...names) => names.length === 0 ? "" :
  `repositoriesPath = "../.."\n\n[repositories]\n${names.map((name) => `${name} = "o/${name}"`).join("\n")}\n`;

// `act()` while another process changes the worktrees of the repository `path`, or only reads them when `act` is to change
// them itself (`changes`). It has to wait for that one to finish.
export const waitsFor = async (path, act, what, { changes } = {}) => {
  const other = spawn("flock", [...(changes ? ["--shared"] : []), join(path, ".git"), "sh", "-c", "echo held; read -r _"], { stdio: ["pipe", "pipe", "inherit"] });
  await once(other.stdout, "data");
  let over = false;
  const acted = act().finally(() => { over = true; });
  try {
    await Promise.race([acted, delay(200)]);
    assert.equal(over, false, `${what} did not wait`);
  } finally {
    other.stdin.end();
    await once(other, "exit");
  }
  return acted;
};

// The proof that `creator` made the worktree `path`, as src/runs/worktrees.mjs leaves it. A program makes its own as
// `program/<id>`.
export const provenTo = (path, creator) => writeFileSync(join(git(path, "rev-parse", "--absolute-git-dir"), "t3-workflow"), `${creator}\n${path}`);

// A temporary folder `dir`, which is HOME with a git identity of its own from here on, and `cleanup()` that removes it.
// `repo(name, options)` makes the repository `o/<name>` and gives its path. It is on `branch`, with `files` (path ->
// text) in its first commit. With `origin: true` it has a bare copy at `<path>.git` as its remote `origin`, which
// otherwise names a repository that nothing reaches.
export const sandbox = (name) => {
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  process.env.HOME = dir;
  process.env.XDG_CONFIG_HOME = join(dir, ".config");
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
    git(path, "remote", "add", "origin", `${path}.git`);
    if (origin) {
      git(dir, "clone", "-q", "--bare", path, `${path}.git`);
      git(path, "fetch", "-q", "origin");
    }
    return path;
  };
  return { dir, repo, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
};
