// A repository keeps one registration for each of its linked worktrees. Git fails when it reads them all while one of
// them is made or removed, as `worktree add`, `list`, `switch` and `fetch` do (tried with Git 2.56.1). So a change waits for the
// other changes in the same repository and for the reads, and a read waits for the changes, in every run and process.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { git, whereThere } from "./read.mjs";

// The folder that all worktrees of a repository share. It carries the lock, which ends with the last process under it.
export const commonOf = async (cwd) =>
  realpath((await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).replace(/\n$/, ""));
// Git's private folder of the checkout `cwd`, without a command. Undefined where nothing of Git is.
export const privateAt = (cwd) => {
  const own = join(cwd, ".git");
  if (!existsSync(own)) return undefined;
  return statSync(own).isDirectory() ? realpathSync(own) : resolve(cwd, readFileSync(own, "utf8").replace(/^gitdir: /, "").replace(/\n$/, ""));
};
// The same for the folder that its worktrees share, such as for a write of the store.
export const commonAt = (cwd) => {
  const folder = privateAt(cwd), common = folder && join(folder, "commondir");
  return common && existsSync(common) ? realpathSync(resolve(folder, readFileSync(common, "utf8").replace(/\n$/, ""))) : folder;
};

// What goes in front of a command that changes the registrations, or with `reads` only reads them. `hooks`: the command can
// start a hook of the project or a helper of Git, such as its credential cache. A service that one leaves running must not
// keep the lock.
export const registering = (common, { reads, hooks } = {}) =>
  ["flock", ...(reads ? ["--shared"] : []), ...(hooks ? ["--close"] : []), common];

// `act()` while no other process reads the registrations or changes them, for a change that Git has no command for. The lock
// ends with this process as well.
export const whileLocked = async (common, act) => {
  const [flock, ...lock] = registering(common);
  const holder = spawn(flock, [...lock, "sh", "-c", "echo held; read -r _"], { stdio: ["pipe", "pipe", "ignore"], timeout: 600_000 });
  const ended = once(holder, "exit");
  holder.stdin.on("error", () => {}); // it has ended, which `ended` tells
  try {
    await Promise.race([once(holder.stdout, "data"), ended.then(async ([code, signal]) => {
      await whereThere(common);
      throw new Error(`${flock} of ${common} ended with ${code ?? signal}`);
    })]);
    return await act();
  } finally {
    holder.stdin.end();
    await ended;
  }
};

// Git separates fields and records with NULs. Paths and lock reasons can contain newlines. The main checkout is first.
export const worktreesIn = async (cwd) => {
  const stdout = await git(cwd, ["worktree", "list", "--porcelain", "-z"], undefined, registering(await commonOf(cwd), { reads: true }));
  return stdout.split("\0\0").filter(Boolean).map((record) => {
    const fields = record.split("\0");
    const value = (key) => fields.find((field) => field.startsWith(key))?.slice(key.length);
    return { path: value("worktree "), branch: value("branch refs/heads/"), lock: value("locked ") };
  });
};
