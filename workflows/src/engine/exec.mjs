// A command run outside the engine: in a folder, under a limit, and with the locks that outlive this process.
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { runFiles } from "./files.mjs";
import { CI_LIMIT } from "./slots.mjs";
import { tryPromise } from "./step.mjs";

const MAX_OUTPUT = 64 << 20;

const execute = (file, args, options, started) => new Promise((resolve) => {
  const child = execFile(file, args, { maxBuffer: MAX_OUTPUT, ...options }, (error, stdout, stderr) =>
    resolve({ error, stdout, stderr }));
  started?.(child);
});
const exitCode = (error) => error ? (typeof error.code === "number" ? error.code : 124) : 0;
const failure = (error) => !error ? "" : error.code === "ENOENT" && error.path ? `${error.path} is not on the PATH of the T3 server, or its folder is gone`
  : `Command failed (${error.signal ?? error.code})`;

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

// Makes the empty file whose path is the word `path` of a shell. Where it can't, the command is worth more than its trace.
const mark = (path) => `(: >${path}) 2>/dev/null`;

// The shell holds the checkout and CI locks until the process group stops. Capture
// timeout's diagnostics here so the pipe still has a reader after the Node worker dies.
// Only the command gets the original streams. Close the locks before starting it. The shell itself would call a command
// killed, and that is no word of timeout.
// `asked`: called with the shell once it has them all. The command begins when the shell reads a line, and not without this
// process, whose end closes the input. `ended`: the shell makes this file once the command is over, whatever stopped it.
const writer = (lock, seconds, script, args, options, { slots, asked, ended } = {}) => execute("sh", [
  "-c", `set -e
    ${ended ? "ended=$1; shift" : ""}
    exec 3<"$0"
    flock 3
    ${slots ? takeSlot : ""}
    ${asked ? "echo ready; read -r go || exit 1" : ""}
    exec 5>&1 6>&2 2>/dev/null
    status=0
    diagnostic=$(exec timeout --verbose --kill-after=10 "$@" 2>&1) || status=$?
    ${ended ? `${mark('"$ended"')} || :` : ""}
    printf '%s' "$diagnostic" >&6
    exit "$status"`,
  lock, ...(ended ? [ended] : []), ...(slots ? [slots] : []), String(seconds), "sh", "-c",
  // A script that exits on TERM can leave descendants ignoring it. Finish the group
  // before timeout exits and disarms its kill-after timer.
  `exec 3<&- 4>&-
   trap 'test "$PPID" -gt 1 && kill -KILL "-$PPID"' TERM
   ${script}`, ...args,
], options, asked && ((shell) => shell.stdout?.once("data", () => asked(shell.stdin))));

// A command of the workflow itself. A transfer, a checkout and a commit with hooks get more time than a local read, and so
// does a wait for a lock. A shell runs a checkout under such a lock.
export const execSeconds = (file, args) => ["gh", "flock", "sh"].includes(file) || (file === "git" &&
  ["clone", "fetch", "push", "ls-remote", "worktree", "checkout", "switch", "commit", "merge"].includes(args[0])) ? 600 : 60;
export const exec = (file, args, cwd, env, lock, encoding) => Effect.promise(async () => {
  const writes = file === "git" && (["add", "commit", "merge", "switch"].includes(args[0]) || (args[0] === "stash" && args[1] === "push"));
  const seconds = execSeconds(file, args);
  const command = lock || writes ? writer(lock ?? cwd, seconds, '(exec "$0" "$@" >&5 2>&6 5>&- 6>&-)', [file, ...args], { cwd, env })
    : execute(file, args, { cwd, env, ...(encoding && { encoding }), timeout: seconds * 1000 });
  const { error, stdout, stderr } = await command;
  return { code: exitCode(error), out: stdout + stderr || failure(error), stdout };
});

// The same for a command that only reads, once nothing works in the checkout `path` any more. An orphan can take an hour.
export const afterOthers = (path, file, args) => Effect.promise(async () => {
  const { error, stdout, stderr } = await execute("flock", [path, file, ...args], { cwd: path });
  return { code: exitCode(error), out: stdout + stderr || failure(error), stdout };
});

// A script of a project gets the server's environment without its credentials. One that needs a secret loads it itself.
// shortcut: a credential is known by the name of its variable; let the settings name more once one goes by another name.
const CREDENTIAL = /TOKEN|SECRET|PASSW|PASSPHRASE|CREDENTIAL|API_?KEY|(?:^|_)(?:KEY|PAT)(?:_|$)/i;
const projectEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !CREDENTIAL.test(name)));
// The secrets a script was given, taken out of a file it wrote before anyone reads it. One can lie across two chunks.
const withhold = async (file, secrets) => {
  const longest = Math.max(...secrets.map((secret) => secret.length));
  await pipeline(createReadStream(file, "latin1"), async function* (chunks) {
    let rest = "";
    for await (const chunk of chunks) {
      const text = secrets.reduce((all, secret) => all.replaceAll(secret, "[secret]"), rest + chunk);
      const end = Math.max(0, text.length - longest + 1);
      yield Buffer.from(text.slice(0, end), "latin1");
      rest = text.slice(end);
    }
    yield Buffer.from(rest, "latin1");
  }, createWriteStream(`${file}.clean`, { mode: 0o600 }));
  await rename(`${file}.clean`, file);
};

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
// Whoever repeats a script that was cut short has to know what it can have changed. So `<trace>.begun` appears right before
// the script, after all waits for a place or a lock, and `<trace>.ended` right after it. The shell that holds the locks makes
// the second one, also for a script that somebody killed or that reached its limit. It is missing where that shell went too.
const BEGUN = ".begun", ENDED = ".ended";
const timeOf = (path) => stat(path).then(({ mtimeMs }) => mtimeMs, (cause) => { if (cause.code !== "ENOENT") throw cause; });
// `{ begun, ended }`: whether the script has, and the time in milliseconds or undefined.
export const traceOf = (trace) => tryPromise(async () => {
  const [begun, ended] = await Promise.all([BEGUN, ENDED].map((kind) => timeOf(trace + kind)));
  return { begun: (begun ?? ended) !== undefined, ended };
});
export const forgetTrace = async (trace) => {
  for (const kind of [BEGUN, ENDED]) await rm(trace + kind, { force: true });
};
// A wrapper that fails before the script starts gives no result of the script: with `log` it is thrown, or a coder would
// be sent to mend it. `secrets`: values of `env` that nothing the script prints may keep. `check()`: throws where the script
// may not begin, and the error then has `unstarted`, as any other where the script never began. A wait for a lock or a place can take an hour, so it runs after that. A
// script whose worker is gone by then never begins.
export const runScript = (command, cwd, { seconds = SCRIPT_SECONDS, env = projectEnv(), log, trace = log, check, prints, lock = cwd, keep, secrets = [] } = {}) => tryPromise(async () => {
  const { folder, issue } = log ? {} : await captureIn(keep);
  let retained = false;
  try {
    const files = log ? [log] : [join(folder, "out"), join(folder, "err")];
    prints?.(...(keep?.private ? files.slice(1) : files));
    // Redirect the whole group so a shell reporting a killed script writes to its log.
    const script = `${trace ? mark(`"$2${BEGUN}"`) : ""}
      ${log ? '{ sh -c "$1" "$0"; } >"$0" 2>&1 5>&- 6>&-'
      : 'mask=$(umask); umask 077; { umask "$mask"; sh -c "$1"; } >"$0" 2>"$3" 5>&- 6>&-'}
      exit "$?"`;
    const slots = log && runFiles("project-ci");
    if (slots) await mkdir(slots, { recursive: true, mode: 0o700 });
    let refusal;
    const asked = check && (async (answer) => {
      answer.on("error", () => {}); // the shell is gone, which its exit tells
      await check().then(() => answer.end("go\n"), (cause) => { refusal = cause; answer.end(); });
    });
    const { error, stderr } = await writer(lock, seconds, script, [files[0], command, trace ?? "", ...files.slice(1)], { cwd, env }, { slots, asked, ended: trace && trace + ENDED });
    if (refusal) throw Object.assign(refusal, { unstarted: true });
    const code = error?.signal === "SIGKILL" ? 137 : exitCode(error);
    const timedOut = (code === 124 || code === 137) && stderr.length > 0;
    if (secrets.length) for (const file of files) await withhold(file, secrets);
    const unstarted = !timedOut && (stderr.trim() || (typeof error?.code === "string" && failure(error)));
    if ((log || check) && unstarted) throw Object.assign(new Error(`Could not run the script in ${cwd}: ${unstarted}`), { unstarted: true });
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
