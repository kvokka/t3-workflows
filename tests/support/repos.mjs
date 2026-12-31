// The folder of a test and its repositories: nothing of a test is made outside it.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { git } from "./runtime.mjs";

// A project whose CI passes.
export const MISE = '[task_config]\nincludes = ["tasks.toml"]\n';
export const tasks = (commands) => Object.entries(commands)
  .map(([name, run]) => `[${JSON.stringify(name)}]\nrun = ${JSON.stringify(run)}\n`).join("");
export const GATE = tasks({ check: "true" });
// The map of a platform whose members lie beside it, `o/<name>` each, by their short names.
export const mapOf = (...names) => names.length === 0 ? "" :
  `repositoriesPath = "../.."\n\n[repositories]\n${names.map((name) => `${name} = "o/${name}"`).join("\n")}\n`;

// `act()` while another process changes the worktrees of the repository `path`, or only reads them when `act` is to change
// them itself (`changes`). It has to wait for that one to finish.
export const waitsFor = async (path, act, what, { changes, meanwhile } = {}) => {
  const other = spawn("flock", [...(changes ? ["--shared"] : []), join(path, ".git"), "sh", "-c", "echo held; read -r _"], { stdio: ["pipe", "pipe", "inherit"] });
  await once(other.stdout, "data");
  let over = false;
  const acted = act().finally(() => { over = true; });
  try {
    await Promise.race([acted, delay(200)]);
    assert.equal(over, false, `${what} did not wait`);
    await meanwhile?.();
  } finally {
    other.stdin.end();
    await once(other, "exit");
  }
  return acted;
};

// The end of a script that goes down with the shells above it, down to the one that holds its locks, as with the machine.
export const CRASH = `up() { cut -d " " -f 4 "/proc/$1/stat"; }; limit=$(up "$PPID"); kill -9 "$(up "$limit")" "$limit" "$PPID"; exit`;

// mise adds its own shells. Identify the workflow's timeout before interrupting this test's writers.
export const MISE_CRASH = `up() { cut -d " " -f 4 "/proc/$1/stat"; }
pid=$PPID
parents=""
while test "$pid" -gt 1; do
  parents="$pid $parents"
  if test "$(cat "/proc/$pid/comm")" = timeout; then
    case "$(tr '\\0' ' ' < "/proc/$pid/cmdline")" in
      "timeout --verbose --kill-after=10 "*)
        writer=$(up "$pid")
        test "$writer" -gt 1 && kill -9 "$writer" $parents
        exit ;;
    esac
    break
  fi
  pid=$(up "$pid")
done
exit 1`;

// The proof that `creator` made the worktree `path`, as src/runs/ownership.mjs reads it. A program makes its own as
// `program/<id>`.
export const provenTo = (path, creator) => writeFileSync(join(git(path, "rev-parse", "--absolute-git-dir"), "t3-workflow"), `${creator}\n${path}`);

// A temporary folder `dir`, which is HOME with a git identity of its own from here on, and `cleanup()` that removes it.
// `repo(name, options)` makes the repository `o/<name>` and gives its path. It is on `branch`, with `files` (path ->
// text) in its first commit. With `origin: true` it has a bare copy at `<path>.git` as its remote `origin`, which
// otherwise names a repository that nothing reaches. One shell makes it all. A process of its own for each command costs a
// test about four times as much, and the tests make some 800 repositories.
const MAKE = `
  mkdir -p ../.template/hooks ../.template/info
  git init -q --template=../.template -b "$1"
  git add .
  git commit --allow-empty -qm "test: start"
  git remote add origin "$2.git"
  test -z "$3" || { git clone -q --template=../.template --bare "$2" "$2.git"; git fetch -q origin; }
`;
export const sandbox = (name) => {
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  process.env.HOME = dir;
  process.env.XDG_CONFIG_HOME = join(dir, ".config");
  process.env.GIT_CONFIG_GLOBAL = join(dir, ".gitconfig");
  // The maintenance that Git starts behind each commit holds a file which a clone right after it can't copy.
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = t\n\temail = t@example.org\n[maintenance]\n\tauto = false\n");
  const repo = (name, { branch = "main", files = {}, origin = false } = {}) => {
    const path = join(dir, "o", name);
    mkdirSync(path, { recursive: true });
    if ("tasks.toml" in files && !("mise.toml" in files)) writeFileSync(join(path, "mise.toml"), MISE);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(path, file)), { recursive: true });
      writeFileSync(join(path, file), text);
    }
    execFileSync("sh", ["-ec", MAKE, "make", branch, path, origin ? "origin" : ""], { cwd: path, stdio: "pipe" });
    return path;
  };
  return { dir, repo, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
};

// A commit in the checkout `path` with a submodule `part` that nobody initialized, and `next`, a commit on top with a file in its place. Git
// deletes what lies in the folder of that submodule as it goes there, without a word.
export const submoduleGone = (path) => {
  git(path, "update-index", "--add", "--cacheinfo", `160000,${git(path, "rev-parse", "HEAD")},part`);
  git(path, "commit", "-qm", "feat: link a part");
  writeFileSync(join(path, ".git-part"), "theirs");
  const blob = git(path, "hash-object", "-w", ".git-part");
  rmSync(join(path, ".git-part"));
  git(path, "update-index", "--cacheinfo", `100644,${blob},part`);
  const next = git(path, "commit-tree", git(path, "write-tree"), "-p", "HEAD", "-m", "feat: replace the part");
  git(path, "reset", "-q");
  mkdirSync(join(path, "part"), { recursive: true });
  writeFileSync(join(path, "part/local"), "mine");
  return next;
};

// A project with the task layout of Engineering Principles. Only the commit, not the test process, supplies the tasks.
export const useMise = (path, source, config = "") => {
  writeFileSync(join(path, "mise.toml"), MISE + config);
  writeFileSync(join(path, "tasks.toml"), source);
  git(path, "add", "mise.toml", "tasks.toml");
  git(path, "commit", "--allow-empty", "-qm", "test: configure the project checks");
  return git(path, "rev-parse", "HEAD");
};
