// What the workflows share to reach outside the engine: a command in a folder, git and a project's t3.json scripts.
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { TREE_STATUS, scriptsIn, stateOf } from "./project-map.mjs";
import { CI_LIMIT } from "./parallel.mjs";
import { runFiles } from "./run-files.mjs";
import { step, tryPromise } from "./step.mjs";

const S = Schema;
const MAX_OUTPUT = 64 << 20;

const execute = (file, args, options) => new Promise((resolve) => {
  execFile(file, args, { maxBuffer: MAX_OUTPUT, ...options }, (error, stdout, stderr) =>
    resolve({ error, stdout, stderr }));
});
const exitCode = (error) => error ? (typeof error.code === "number" ? error.code : 124) : 0;
const failure = (error) => error ? `Command failed (${error.signal ?? error.code})` : "";

// T3 can give a cancelled run's slot to a new CI while its command is still running.
// Hold one of the same number of locks through the command, even across a server restart.
// Only contention warrants another look. Other flock failures must reach the run.
const takeSlot = `
  while :; do
    for slot in ${Array.from({ length: CI_LIMIT }, (_, i) => i).join(" ")}; do
      exec 4>>"$1/$slot"
      flock -n -E 100 4 && break 2
      test "$?" = 100 || exit 1
    done
    sleep .2
  done
  shift
`;

// The shell holds the checkout and CI locks until the process group stops. Capture
// timeout's diagnostics here so the pipe still has a reader after the Node worker dies.
// Only the command gets the original streams. Close the locks before starting it.
const writer = (lock, seconds, script, args, options, slots) => execute("sh", [
  "-c", `set -e
    exec 3<"$0"
    flock 3
    ${slots ? takeSlot : ""}
    exec 5>&1 6>&2
    status=0
    diagnostic=$(exec timeout --verbose --kill-after=10 "$@" 2>&1) || status=$?
    printf '%s' "$diagnostic" >&2
    exit "$status"`,
  lock, ...(slots ? [slots] : []), String(seconds), "sh", "-c",
  // A script that exits on TERM can leave descendants ignoring it. Finish the group
  // before timeout exits and disarms its kill-after timer.
  `exec 3<&- 4>&-
   trap 'test "$PPID" -gt 1 && kill -KILL "-$PPID"' TERM
   ${script}`, ...args,
], options);

// A command of the workflow itself. A transfer, a checkout and a commit with hooks get more time than a local read.
export const execSeconds = (file, args) => file === "gh" || (file === "git" &&
  ["clone", "fetch", "push", "ls-remote", "worktree", "checkout", "switch", "commit", "merge"].includes(args[0])) ? 600 : 60;
export const exec = (file, args, cwd, env, lock) => Effect.promise(async () => {
  const writes = file === "git" && (["add", "commit", "merge", "switch"].includes(args[0]) || (args[0] === "stash" && args[1] === "push"));
  const seconds = execSeconds(file, args);
  const command = lock || writes ? writer(lock ?? cwd, seconds, '(exec "$0" "$@" >&5 2>&6 5>&- 6>&-)', [file, ...args], { cwd, env })
    : execute(file, args, { cwd, env, timeout: seconds * 1000 });
  const { error, stdout, stderr } = await command;
  return { code: exitCode(error), out: stdout + stderr || failure(error), stdout };
});

// A service can inherit the script's output files without keeping a pipe open.
const SCRIPT_SECONDS = 60 * 60;
// The end of a file: at most `most` bytes of it, none before the offset `from`. `size` is of the whole file.
export const fileEnd = async (path, most, from = 0) => {
  const { size } = await stat(path);
  const start = Math.max(from, size - most);
  return { size, start, bytes: start < size ? await buffer(createReadStream(path, { start, end: size - 1 })) : Buffer.alloc(0) };
};
// Read just enough UTF-8 for the last 3000 characters. Check the full size even for private output.
const ending = async (path, hidden) => {
  const { size, bytes } = await fileEnd(path, hidden ? 0 : 12000);
  return { text: bytes.toString(), overflow: size > MAX_OUTPUT };
};
// A service from a previous attempt can still write to its inherited descriptors. Start with fresh
// files for each attempt. A broken log directory must never prevent a stand from stopping.
const captureIn = async (keep) => {
  if (keep) {
    try {
      await mkdir(keep.folder, { recursive: true, mode: 0o700 });
      return { folder: await mkdtemp(join(keep.folder, "t3-script-")) };
    } catch (cause) {
      return { folder: await mkdtemp(join(tmpdir(), "t3-script-")), issue: cause.message };
    }
  }
  return { folder: await mkdtemp(join(tmpdir(), "t3-script-")) };
};
export const runScript = (command, cwd, { seconds = SCRIPT_SECONDS, env, log, prints, lock = cwd, keep } = {}) => Effect.promise(async () => {
  const { folder, issue } = log ? {} : await captureIn(keep);
  let retained = false;
  try {
    const files = log ? [log] : [join(folder, "out"), join(folder, "err")];
    prints?.(...(keep?.private ? files.slice(1) : files));
    // Redirect the whole group so a shell reporting a killed script writes to its log.
    const script = log ? '{ sh -c "$1" "$0"; } >"$0" 2>&1 5>&- 6>&-'
      : 'mask=$(umask); umask 077; { umask "$mask"; sh -c "$1"; } >"$0" 2>"$2" 5>&- 6>&-';
    const slots = log && runFiles("project-ci");
    if (slots) await mkdir(slots, { recursive: true, mode: 0o700 });
    const { error, stderr } = await writer(lock, seconds, script, [files[0], command, ...files.slice(1)], { cwd, env }, slots);
    const code = error?.signal === "SIGKILL" ? 137 : exitCode(error);
    const timedOut = (code === 124 || code === 137) && stderr.length > 0;
    if (log) return { code, timedOut };
    const diagnostic = timedOut ? `Script reached its limit of ${seconds} seconds.` : stderr.trim();
    const streams = await Promise.all(files.map(async (file, i) => {
      const result = await ending(file, !i && keep?.private).catch((cause) => ({ text: "", error: cause.message }));
      if (keep) {
        const to = join(keep.folder, `${keep.name}.${i ? "log" : "out"}`);
        try {
          if (issue) throw new Error(issue);
          // Only a stop appends to the previous attempt's logs.
          if (keep.append) await pipeline(createReadStream(file), createWriteStream(to, { flags: "a", mode: 0o600 }));
          else await rename(file, to);
        } catch (cause) {
          retained = true;
          result.unsaved = file;
          result.error = `Could not save ${to} (${cause.message}). Inspect ${file}.`;
        }
      }
      return result;
    }));
    const overflow = streams.some((s) => s.overflow);
    const errors = streams.map((s) => s.error).filter(Boolean);
    const messages = [overflow && `Script output exceeded ${MAX_OUTPUT} bytes.`, diagnostic, ...errors].filter(Boolean);
    const output = streams[0].text + streams[1].text + messages.map((msg) => "\n" + msg).join("");
    return {
      code: code || (overflow ? 1 : 0), timedOut, stdout: streams[0].text, out: output || failure(error),
      ...(errors.length && { warning: errors.join("\n") }),
      ...(streams[0].unsaved && { unsaved: streams[0].unsaved }),
    };
  } finally {
    if (folder && !retained) await rm(folder, { recursive: true, force: true });
  }
});

// Failure details belong to the journal. Public reports name the failing step and how to inspect it.
// The address the owner opens T3 at: the daemon's line can name another one.
export const runLink = (runId, label) =>
  `[${label}](${process.env.T3_WORKFLOWS_URL ?? "http://localhost:3773"}/workflows?run=${encodeURIComponent(runId)})`;
export const publicStep = (runId, name, kind) => `${kind}. Inspect ${runLink(runId, name)} in T3.`;

export const cancellation = (end, private_) => private_
  ? end.reason ?? "No reason was given."
  : publicStep(end.id, "onEnd", "Cancellation recorded");

// A chat message can answer an unrelated question, even after an idle check.
// Keep the notice in T3 under a stable key so retries leave one copy.
export const pendingNotice = (name, thread, runId, text) => Effect.gen(function* () {
  const key = ["notifications", thread, runId, name].map(encodeURIComponent).join("/");
  yield* T3.store.entry(key, S.String).set(text);
  return `Pending for the owner in T3 at ${key}`;
});
export const notify = (name, thread, runId, text) =>
  thread ? step(name, { returns: S.String }, pendingNotice(name, thread, runId, text)) : Effect.void;

// Git can create or remove a different checkout than the one it runs in.
export const gitFor = (worktree, cwd, ...args) =>
  Effect.flatMap(exec("git", args, cwd, undefined, worktree), (r) =>
    r.code === 0 ? Effect.succeed(r.stdout.trim()) : Effect.fail(new Error(`git ${args.join(" ")}: ${r.out.trim()}`)),
  );
export const git = (cwd, ...args) => gitFor(undefined, cwd, ...args);
export const hasBranch = (cwd, branch) =>
  Effect.map(exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], cwd), (r) => r.code === 0);
export const Tree = S.Struct({ head: S.String, branch: S.String, dirty: S.Number });
export const tree = (cwd) => Effect.map(git(cwd, ...TREE_STATUS), (out) => stateOf(out, cwd));

// Give a command its own checkout of a pinned commit. No branch or worktree registration
// survives the command and a parallel writer cannot change the files it reads.
export const withSnapshot = (repo, head, use) => Effect.gen(function* () {
  const path = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "t3-snapshot-")));
  return yield* Effect.ensuring(Effect.gen(function* () {
    yield* git(repo, "clone", "--quiet", "--shared", "--no-checkout", "--", repo, path);
    yield* git(path, "checkout", "--quiet", "--detach", head);
    const at = yield* tree(path);
    if (at.head !== head || at.dirty) return yield* Effect.fail(new Error(`Cannot check out ${repo} at ${head}`));
    return yield* use(path);
  }), Effect.promise(() => rm(path, { recursive: true, force: true })));
});

export const scriptsOf = (cwd, commit) => tryPromise(() => scriptsIn(cwd, commit, !!commit));

// The stand of a program's milestone (the root's stack scripts, the folder and the bare environment they run in), kept
// while it may be up: a run that ends cancelled stops it in its `onEnd`, where the body's values are gone.
export const Stand = S.Struct({ head: S.String, cwd: S.String, env: S.Record(S.String, S.String), up: S.String, down: S.String });
export const onStand = (stand, command, prints, keep) => runScript(command, stand.cwd, { env: stand.env, prints, keep, lock: stand.lock });
