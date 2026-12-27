// A command run outside the engine: in a folder, under a limit, and with the locks that outlive this process.
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { runFiles } from "./files.mjs";
import { forPeople, withoutCredentials } from "./secrets.mjs";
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
// What a command with the environment `env` gave. A caller parses `stdout`. The other texts are for people.
// `encoding`: that of the two streams. A person reads text, and a caller can need each byte of the first one.
const resultOf = ({ error, stdout, stderr }, env, encoding = "utf8") => {
  const [out, err] = [stdout, stderr].map((text) => encoding === "latin1" ? Buffer.from(text, "latin1").toString() : text);
  return { code: exitCode(error), out: forPeople(out + err, env) || failure(error), stdout, stderr: forPeople(err, env) };
};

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

// A word of a shell line, whatever it holds.
export const quoted = (word) => `'${word.replaceAll("'", `'\\''`)}'`;
const WITHHOLD = fileURLToPath(new URL("../../bin/withhold.mjs", import.meta.url));

// The first line of a shell that has all its locks and asks for its turn.
const READY = "ready\n";
// The answer to that shell. `check()` throws where the command may not begin any more, and `refusal` has what it threw.
const turnOf = (check) => {
  const turn = {
    asked: async (answer) => {
      answer.on("error", () => {}); // the shell is gone, which its exit tells
      await check().then(() => answer.end("go\n"), (cause) => { turn.refusal = cause; answer.end(); });
    },
  };
  return turn;
};

// Makes the file whose path is the word `path` of a shell, with what the command `says` prints. Where it can't, the command is worth more than its trace.
const mark = (path, says = ":") => `(${says} >${path}) 2>/dev/null`;

// The shell holds the checkout and CI locks until the process group stops. Capture
// timeout's diagnostics here so the pipe still has a reader after the Node worker dies.
// Only the command gets the original streams. Close the locks before starting it. The shell itself would call a command
// killed, and that is no word of timeout.
// `asked`: called with the shell once it has them all. The command begins when the shell reads a line, and not without this
// process, whose end closes the input. `ended`: the shell makes this file once the command is over, whatever stopped it, with the exit code and the length
// of what timeout said. `before`
// and `behind`: lines that it runs around the command, the second one also after this process has gone. `shared`: another folder that the shell
// locks after the checkout, `path`, for a command that `reads` alone or for one that changes something.
const writer = (lock, seconds, script, args, options, { slots, asked, ended, shared, before = "", behind = "" } = {}) => execute("sh", [
  "-c", `set -e
    ${ended ? "ended=$1; shift" : ""}
    ${shared ? "shared=$1; shift" : ""}
    exec 3<"$0"
    flock 3
    ${shared ? `exec 9<"$shared"; flock ${shared.reads ? "--shared " : ""}9` : ""}
    ${slots ? takeSlot : ""}
    ${asked ? "echo ready; read -r go || exit 1" : ""}
    ${before}
    exec 5>&1 6>&2 2>/dev/null
    status=0
    diagnostic=$(exec timeout --verbose --kill-after=10 "$@" 2>&1) || status=$?
    ${ended ? `${mark('"$ended"', `printf '%s %s' "$status" "\${#diagnostic}"`)} || :` : ""}
    ${behind}
    printf '%s' "$diagnostic" >&6
    exit "$status"`,
  lock, ...(ended ? [ended] : []), ...(shared ? [shared.path] : []), ...(slots ? [slots] : []), String(seconds), "sh", "-c",
  // A script that exits on TERM can leave descendants ignoring it. Finish the group
  // before timeout exits and disarms its kill-after timer.
  `exec 3<&- 4>&- 9<&-
   trap 'test "$PPID" -gt 1 && kill -KILL "-$PPID"' TERM
   ${script}`, ...args,
], options, asked && ((shell) => shell.stdout?.once("data", () => asked(shell.stdin))));

// A command of the workflow itself. A transfer, a checkout and a commit with hooks get more time than a local read, and so
// does a wait for a lock. A shell runs a checkout under such a lock.
export const execSeconds = (file, args) => ["gh", "flock", "sh"].includes(file) || (file === "git" &&
  ["clone", "fetch", "push", "ls-remote", "worktree", "checkout", "switch", "submodule", "commit", "merge"].includes(args[0])) ? 600 : 60;
// `check()`: as `runScript` takes it. What it threw comes back as `refusal`, and the command never began then. `shared`: as `writer` takes it, for
// a command whose `check` has to come after that lock too.
export const exec = (file, args, cwd, env, lock, { encoding, check, shared } = {}) => Effect.promise(async () => {
  const writes = check || (file === "git" && (["add", "commit", "merge", "rm", "submodule", "switch"].includes(args[0]) || (args[0] === "stash" && args[1] === "push")));
  const seconds = execSeconds(file, args);
  const turn = check && turnOf(check);
  const command = lock || writes ? writer(lock ?? cwd, seconds, '(exec "$0" "$@" >&5 2>&6 5>&- 6>&-)', [file, ...args], { cwd, env }, { ...turn, shared })
    : execute(file, args, { cwd, env, ...(encoding && { encoding }), timeout: seconds * 1000 });
  const ended = await command;
  if (turn?.refusal) return { code: 1, out: "", stdout: "", stderr: "", refusal: turn.refusal };
  return resultOf(turn ? { ...ended, stdout: ended.stdout.replace(READY, "") } : ended, env, encoding);
});

// The same for a command that only reads, once nothing works in the checkout `path` any more. An orphan can take an hour.
export const afterOthers = (path, file, args) => Effect.promise(async () => {
  return resultOf(await execute("flock", [path, file, ...args], { cwd: path }));
});

// A script of a project gets the server's environment without its credentials. One that needs a secret loads it itself.
const projectEnv = () => withoutCredentials(process.env);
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
const limited = (code, diagnostic) => (code === 124 || code === 137) && diagnostic > 0;
// `{ begun, ended, ran }`: whether the script has begun, the time of its end in milliseconds or undefined, and how it ended, where the shell could say that.
export const traceOf = (trace) => tryPromise(async () => {
  const [begun, ended] = await Promise.all([BEGUN, ENDED].map((kind) => timeOf(trace + kind)));
  const said = ended === undefined ? "" : await readFile(trace + ENDED, "utf8").catch(() => "");
  const [code, diagnostic] = said.split(" ").map(Number);
  const timedOut = limited(code, diagnostic);
  // Another word of timeout is about its own start.
  return { begun: (begun ?? ended) !== undefined, ended, ...(said && (timedOut || !diagnostic) && { ran: { code, timedOut, seconds: Math.round((ended - (begun ?? ended)) / 1000) } }) };
});
export const forgetTrace = async (trace) => {
  for (const kind of [BEGUN, ENDED]) await rm(trace + kind, { force: true });
};
// A wrapper that fails before the script starts gives no result of the script: with `log` it is thrown, or a coder would
// be sent to mend it. `secrets`: the variables of `env` whose values nothing that the script prints may keep. `check()`: throws where the script
// may not begin, and the error then has `unstarted`, as any other where the script never began. A wait for a lock or a place can take an hour, so it runs after that. A
// script whose worker is gone by then never begins.
export const runScript = (command, cwd, { seconds = SCRIPT_SECONDS, env = projectEnv(), log, trace = log, check, prints, lock = cwd, keep, secrets = [] } = {}) => tryPromise(async () => {
  const { folder, issue } = log ? {} : await captureIn(keep);
  let retained = false;
  try {
    const files = log ? [log] : [join(folder, "out"), join(folder, "err")];
    prints?.(...(keep?.private ? files.slice(1) : files));
    const given = secrets.filter((name) => env[name]);
    // Redirect the whole group so a shell reporting a killed script writes to its log.
    const script = `${trace ? mark(`"$2${BEGUN}"`) : ""}
      ${given.length ? `sh -c "$1" "$0" >&7 2>&${log ? 7 : 8} 5>&- 6>&- 7>&- 8>&-`
      : log ? '{ sh -c "$1" "$0"; } >"$0" 2>&1 5>&- 6>&-'
      : 'mask=$(umask); umask 077; { umask "$mask"; sh -c "$1"; } >"$0" 2>"$3" 5>&- 6>&-'}
      exit "$?"`;
    const slots = log && runFiles("project-ci");
    if (slots) await mkdir(slots, { recursive: true, mode: 0o700 });
    const turn = check && turnOf(check);
    // The output with a secret stands in files that have lost their name before the script begins. So nothing of it is left once
    // all these processes are gone. A service that the script leaves can go on writing there.
    const raw = given.length ? files.map((file, i) => [7 + i, file]) : [];
    const before = raw.map(([fd, file]) => `rm -f ${quoted(file)}; (umask 077; : >${quoted(`${file}.raw`)}); exec ${fd}<>${quoted(`${file}.raw`)}; rm -f ${quoted(`${file}.raw`)}`).join("\n");
    const behind = raw.length ? `${[process.execPath, WITHHOLD, given.join(","), ...raw.map(([fd, file]) => `${fd}:${file}`)].map(quoted).join(" ")} >/dev/null 2>&1 || :` : "";
    const { error, stderr } = await writer(lock, seconds, script, [files[0], command, trace ?? "", ...files.slice(1)], { cwd, env }, { slots, asked: turn?.asked, ended: trace && trace + ENDED, before, behind });
    if (turn?.refusal) throw Object.assign(turn.refusal, { unstarted: true });
    const code = error?.signal === "SIGKILL" ? 137 : exitCode(error);
    const timedOut = limited(code, stderr.length);
    const unstarted = !timedOut && (stderr.trim() || (typeof error?.code === "string" && failure(error)));
    if ((log || check) && unstarted) throw Object.assign(new Error(`Could not run the script in ${cwd}: ${unstarted}`), { unstarted: true });
    const lost = (what) => `The ${what} of the script could not be written without its credentials, so it is lost.`;
    if (log) return { code, timedOut, ...(given.length && !await timeOf(log) && { warning: lost("output") }) };
    const diagnostic = timedOut ? `Script reached its limit of ${seconds} seconds.` : stderr.trim();
    const streams = await Promise.all(files.map(async (file, i) => {
      const gone = given.length && !await timeOf(file);
      const result = gone ? { text: "", error: lost(i ? "error output" : "output") }
        : await ending(file, !i && keep?.private).catch((cause) => ({ text: "", error: cause.message }));
      if (keep && !gone) {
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
