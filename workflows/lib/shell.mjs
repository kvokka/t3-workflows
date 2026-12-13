// What the workflows share to reach outside the engine: a command in a folder, git, a project's t3.json scripts,
// prompts, and the runs of another workflow.
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { scriptsIn } from "./project.mjs";
import { live } from "./live.mjs";
import { step } from "./step.mjs";

const S = Schema;
const MAX_OUTPUT = 64 << 20;

const execute = (file, args, options) => {
  const { promise, resolve } = Promise.withResolvers();
  const child = execFile(file, args, { maxBuffer: MAX_OUTPUT, ...options }, (error, stdout, stderr) =>
    resolve({ error, stdout, stderr }));
  return { child, done: promise };
};
const exitCode = (error) => error ? (typeof error.code === "number" ? error.code : 124) : 0;
const failure = (error) => error ? `Command failed (${error.signal ?? error.code})` : "";

// A short command of the workflow itself.
export const exec = (file, args, cwd) => Effect.promise(async () => {
  const { error, stdout, stderr } = await execute(file, args, { cwd, timeout: 60_000 }).done;
  return { code: exitCode(error), out: stdout + stderr || failure(error), stdout };
});

// A project's script. Only timeout writes diagnostics to the pipe. The script writes to files so a service it
// leaves running can inherit stdout and stderr without holding the workflow's pipes open.
const SCRIPT_SECONDS = 60 * 60;
// `prints` hears which files those are before it starts: its log, or its output and its errors apart (lib/live.mjs).
export const runScript = (command, cwd, { seconds = SCRIPT_SECONDS, env, log, prints } = {}) => Effect.promise(async () => {
  const folder = log ? null : await mkdtemp(join(tmpdir(), "t3-script-"));
  try {
    const outputPath = log ?? join(folder, "out");
    const script = log ? 'exec sh -c "$1" "$0" >"$0" 2>&1' : 'exec sh -c "$1" >"$0" 2>"$2"';
    const args = ["--verbose", "--kill-after=10", String(seconds), "sh", "-c", script, outputPath, command];
    if (folder) args.push(join(folder, "err"));
    prints?.(...(folder ? [outputPath, join(folder, "err")] : [log]));
    const { child, done } = execute("timeout", args, { cwd, env });
    const { error, stderr } = await done;
    const code = error?.signal === "SIGKILL" ? 137 : exitCode(error);
    const timedOut = (code === 124 || code === 137) && stderr.length > 0;
    // timeout can finish as soon as the shell dies, before its kill-after reaches a child that ignored TERM.
    if (timedOut) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (cause) {
        if (cause.code !== "ESRCH") throw cause;
      }
    }
    if (log) return { code, timedOut };
    const diagnostic = timedOut ? `Script reached its limit of ${seconds} seconds.` : stderr.trim();
    const read = (name) => buffer(createReadStream(join(folder, name), { end: MAX_OUTPUT })).catch((cause) => {
      if (cause.code !== "ENOENT") throw cause;
      return Buffer.alloc(0);
    });
    const [out, err] = await Promise.all([read("out"), read("err")]);
    const stdout = out.toString("utf8", 0, MAX_OUTPUT);
    const output = stdout + err.toString("utf8", 0, MAX_OUTPUT);
    if (Math.max(out.length, err.length) > MAX_OUTPUT)
      return { code: code || 1, timedOut, stdout, out: `${output}\nScript output exceeded ${MAX_OUTPUT} bytes. ${diagnostic}`.trimEnd() };
    return { code, timedOut, stdout, out: output + (diagnostic ? `\n${diagnostic}` : "") || failure(error) };
  } finally {
    if (folder) await rm(folder, { recursive: true, force: true });
  }
});

// onEnd propagates a send failure. A body step journals it and lets the run go on.
export const send = (thread, text) =>
  Effect.flatMap(exec("t3", ["thread", "send", thread, `${text}\n\nGive the owner this in the language you speak with them. Do nothing else.`], homedir()), (r) =>
    r.code === 0 ? Effect.void : Effect.fail(new Error(`t3 thread send ${thread} exited ${r.code}: ${r.out.trim()}`)),
  );
export const notify = (name, thread, text) =>
  thread ? step.try(name, { returns: S.Void }, send(thread, text)) : Effect.void;

export const git = (cwd, ...args) =>
  Effect.flatMap(exec("git", args, cwd), (r) =>
    r.code === 0 ? Effect.succeed(r.out.trim()) : Effect.fail(new Error(`git ${args.join(" ")}: ${r.out.trim()}`)),
  );
export const hasBranch = (cwd, branch) =>
  Effect.map(exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], cwd), (r) => r.code === 0);
export const Tree = S.Struct({ head: S.String, dirty: S.Number });
export const tree = (cwd) =>
  Effect.gen(function* () {
    const head = yield* git(cwd, "rev-parse", "HEAD");
    const status = yield* git(cwd, "status", "--porcelain", "--untracked-files=normal");
    return { head, dirty: status ? status.split("\n").length : 0 };
  });

export const scriptsOf = (cwd) => Effect.tryPromise({ try: () => scriptsIn(cwd), catch: (cause) => cause });

// `{{name}}` of a prompt becomes its value. A value is not read again, so a task may hold braces of its own.
export const fill = (prompt, values) =>
  prompt.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    if (!(name in values)) throw new Error(`the prompt names {{${name}}}, which the workflow does not give`);
    return String(values[name]);
  });
export const bullets = (lines) => lines.map((line) => `- ${line}`).join("\n");
export const numbered = (lines) => lines.map((line, i) => `${i + 1}. ${line}`).join("\n");
// The prompts of a workflow: the files `<name>.md` of its folder, read at the start of a run.
export const readPrompts = (folder, names) =>
  Effect.promise(async () => {
    let policy;
    return Object.fromEntries(await Promise.all(names.map(async (name) => {
      const prompt = await readFile(new URL(`${name}.md`, folder), "utf8");
      if (!prompt.includes("{{reviewPolicy}}")) return [name, prompt];
      policy ??= readFile(new URL("./review.md", import.meta.url), "utf8");
      return [name, prompt.replace("{{reviewPolicy}}", (await policy).trim())];
    })));
  });

// T3 lists newest first. A known run can be on any page, even with its key prefix or tag.
export const runsOf = (filter, until) =>
  Effect.gen(function* () {
    const runs = [];
    const limit = 500;
    for (;;) {
      const page = yield* T3.runs({ ...filter, limit, before: runs.at(-1)?.id });
      runs.push(...page);
      if (page.length < limit || (until && page.some(until))) return runs;
    }
  });
export const findRun = (filter, match) => Effect.map(runsOf(filter, match), (runs) => runs.find(match));

// Only the CLI gives a run's steps and whether its version is retired.
export const showRun = (runId) =>
  Effect.flatMap(exec("t3", ["workflow", "show", runId, "--json"], homedir()), (shown) =>
    shown.code === 0 ? Effect.succeed(JSON.parse(shown.stdout)) : Effect.fail(new Error(`t3 workflow show ${runId}: ${shown.out.trim()}`)),
  );

// Inside a step: a run of another workflow started, and not waited for. The latest version of it is taken, and the same
// key is the same run. What a run leaves for others is in the store (`resultOf`).
export const startRun = (workflow, key, input) => Effect.map(T3.start({ name: workflow }, input, { key }), (started) => started.runId);
// A waited run keeps its own searchable row and id, including when it stops. The caller uses the id
// to read its result and wait for cancellation cleanup. The child's tag can differ from its parent's.
export const Waited = S.Struct({ run: S.String, tag: S.String });
// An epic shares its tag with its loops. A program has its own tag and gives its builds the milestone tag.
export const child = ({ parentTag, ...waited }, name, workflow, key, input, every = LOOK) =>
  Effect.gen(function* () {
    const runId = yield* step(`${name}/start`, { returns: S.String }, startRun(workflow, key, { ...input, waited }));
    const { outcome } = yield* live(name, { returns: Ended }, (prints) => endOf(waited.run, parentTag ?? waited.tag, runId, workflow, key, prints, every), every);
    return { runId, outcome };
  });
const LOOK = 5000; // ms between two looks at a started run
const Ended = S.Struct({ title: S.String, outcome: S.String });
// T3 calls the `onEnd` of a cancelled run only once its steps are over, so the cancel of the started run is done here.
const endOf = (waiting, parentTag, runId, workflow, key, prints, every) =>
  Effect.gen(function* () {
    const said = join(tmpdir(), `t3-run-${runId}`);
    prints(said);
    for (let before; ; ) {
      const { title, status, detail, endedAt } = yield* findRun({ workflow, keyPrefix: key }, (r) => r.id === runId);
      if (endedAt !== null) {
        if (status === "cancelled") yield* settled(runId, { every });
        yield* Effect.promise(() => rm(said, { force: true }));
        return { title, outcome: status };
      }
      const now = status === "paused" ? `${title} · paused: ${detail}` : title;
      // After a restart of T3 the step begins anew, and so does its file.
      if (now !== before) yield* Effect.promise(() => writeFile(said, `${now}\n`, { flag: before === undefined ? "w" : "a" }));
      before = now;
      const cancelled = yield* findRun({ status: "cancelled", tag: parentTag }, (r) => r.id === waiting);
      if (cancelled) yield* T3.cancel(runId, cancelled.detail ?? `the run ${waiting}, which waited for it, was cancelled`);
      yield* Effect.promise(() => delay(every));
    }
  });
// Cancellation is visible before scripts drain. T3 starts cleanup after in-flight steps,
// and can still be retrying an agent interrupt. A retired definition gets no onEnd.
export const settled = (runId, { every = LOOK, shown } = {}) =>
  Effect.gen(function* () {
    const began = Date.now() - process.uptime() * 1000;
    for (;;) {
      const { run, steps } = shown ?? (yield* showRun(runId));
      shown = undefined;
      if (["completed", "stopped", "skipped"].includes(run.status)) return;
      if (run.status !== "cancelled") return yield* Effect.fail(new Error(`Run ${runId} is ${run.status}`));
      const end = steps.find((s) => s.name === "onEnd");
      if (end?.status === "failed") return yield* Effect.fail(new Error(`Cleanup failed: t3 workflow show ${runId}`));
      if (!steps.some((s) => s.kind === "agent" && s.status === "running") &&
          (end ? end.status === "completed" : steps.every((s) => Date.parse(s.startedAt) < began))) return;
      yield* Effect.promise(() => delay(every));
    }
  });
// A cancelled parent may never reach its next step. Look again for children after
// its last start has drained, including loops already marked cancelled by a stop.
export const drainLoops = (parent) => Effect.gen(function* () {
  for (const loop of yield* runsOf({ workflow: LOOP, keyPrefix: `${parent}/` })) {
    if (loop.endedAt === null) yield* T3.cancel(loop.id, `The run ${parent} that started it ended`);
    if (loop.endedAt === null || loop.status === "cancelled") yield* settled(loop.id);
  }
});
export const resultOf = (runId, schema) => T3.store.entry(`run-results/${runId}`, schema);
export const readResult = (runId, schema) => Effect.map(resultOf(runId, schema).get, Option.getOrNull);
// The stand of a program's milestone (the root's stack scripts, the folder and the bare environment they run in), kept
// while it may be up: a run that ends cancelled stops it in its `onEnd`, where the body's values are gone.
export const Stand = S.Struct({ cwd: S.String, env: S.Record(S.String, S.String), up: S.String, down: S.String });
export const standOf = (runId) => T3.store.entry(`stands/${runId}`, Stand);
export const onStand = (stand, command, prints) => runScript(command, stand.cwd, { env: stand.env, prints });

export const LOOP = "review-loop";
export const loopPassed = (result) => result?.disposition === "passed";
export const loopFields = {
  ciCycles: S.optional(S.Number),
  reviews: S.optional(S.Number),
};
export const loopLimits = ({ ciCycles = 15, reviews = 3 } = {}) => ({ ciCycles, reviews });
export const invalidLimits = ({ milestones, ciCycles, reviews }) => {
  const positive = (n) => n === undefined || (Number.isSafeInteger(n) && n > 0);
  if (!positive(milestones)) return "milestones must be a positive integer";
  if (!positive(ciCycles) || !positive(reviews)) return "ciCycles and reviews must be positive integers";
};

// What the loop leaves for the run that waits for it.
export const LoopResult = S.Struct({
  disposition: S.Literals(["passed", "stopped"]),
  outcome: S.String,
  worktree: S.NullOr(S.String),
  branch: S.NullOr(S.String),
  head: S.NullOr(S.String),
  score: S.NullOr(S.Number),
  summary: S.NullOr(S.String),
});
