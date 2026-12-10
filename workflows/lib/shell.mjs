// What the workflows share to reach outside the engine: a command in a folder, git, a project's t3.json scripts,
// prompts, and the runs of another workflow.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const S = Schema;

// A command in a folder: its exit code and output. It never fails; a command that could not run or ran out of time
// exits 124. A supplied `env` is the child's whole environment.
export const exec = (file, args, cwd, timeoutMs = 60_000, env) =>
  Effect.promise(
    () =>
      new Promise((resolve) =>
        execFile(
          file,
          args,
          { cwd, timeout: timeoutMs, maxBuffer: 64 << 20, env },
          (error, stdout, stderr) =>
            resolve({
              code: error ? (typeof error.code === "number" ? error.code : 124) : 0,
              out: `${stdout}${stderr}` || (error ? `Command failed (${error.signal ?? error.code})` : ""),
              stdout,
            }),
        ),
      ),
  );

// onEnd propagates a send failure. A body step journals it and lets the run go on.
export const send = (thread, text) =>
  Effect.flatMap(exec("t3", ["thread", "send", thread, `${text}\n\nGive the owner this in the language you speak with them. Do nothing else.`], homedir()), (r) =>
    r.code === 0 ? Effect.void : Effect.fail(new Error(`t3 thread send ${thread} exited ${r.code}: ${r.out.trim()}`)),
  );
export const notify = (name, thread, text) =>
  thread ? T3.step.try(name, { returns: S.Void }, send(thread, text)) : Effect.void;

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
    const status = yield* git(cwd, "status", "--porcelain");
    return { head, dirty: status ? status.split("\n").length : 0 };
  });

// The scripts of a project's t3.json; none when it has no t3.json.
// shortcut: t3.json is read as strict JSON, T3 itself accepts comments in it; parse it leniently once a project has them.
export const scriptsOf = (project) =>
  Effect.tryPromise({
    try: async () => {
      try {
        return JSON.parse(await readFile(join(project, "t3.json"), "utf8")).scripts ?? [];
      } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
      }
    },
    catch: (cause) => cause,
  });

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
  Effect.promise(async () =>
    Object.fromEntries(await Promise.all(names.map(async (name) => [name, await readFile(new URL(`${name}.md`, folder), "utf8")]))),
  );

// A run of another workflow. The engine's `invoke` takes the definition, and a file that imports another workflow's file
// defines that workflow twice, which T3 refuses: so a workflow of another file is started by its name, in the server
// (`T3.start` takes the latest version of it); the same key is the same run. The started run gets `parent` in its
// input and signals its end there (`signalParent` in its `onEnd`): the engine links no run started so to its parent.
// What it leaves for its parent is in the store (`resultOf`). `child` of lib/persist.mjs starts one and waits for it.
export const RunEnd = S.Struct({ outcome: S.String, reason: S.NullOr(S.String) });
export const Parent = S.Struct({ runId: S.String, wait: S.String });
export const startRun = (workflow, key, input) => Effect.map(T3.start({ name: workflow }, input, { key }), (started) => started.runId);
export const signalParent = (parent, end) =>
  parent
    ? T3.signal({ runId: parent.runId, wait: parent.wait }, { outcome: end.outcome, reason: end.reason ?? null })
    : Effect.void;
export const resultOf = (runId, schema) => T3.store.entry(`run-results/${runId}`, schema);
export const readResult = (runId, schema) => Effect.map(resultOf(runId, schema).get, Option.getOrNull);
// The stand of a program's milestone (the root's stack scripts, the folder and the bare environment they run in), kept
// while it may be up: a run that ends cancelled stops it in its `onEnd`, where the body's values are gone.
export const Stand = S.Struct({ cwd: S.String, env: S.Record(S.String, S.String), up: S.String, down: S.NullOr(S.String) });
export const standOf = (runId) => T3.store.entry(`stands/${runId}`, Stand);
export const STACK_TIMEOUT_MS = 60 * 60_000; // a stack may be a deployment: a database in a cloud takes its time
export const onStand = (stand, command) =>
  exec("sh", ["-c", command], stand.cwd, STACK_TIMEOUT_MS, stand.env);

export const LOOP = "review-loop";
export const LOOP_ROUNDS = 10;
export const loopPassed = (result) => ["passed", "accepted"].includes(result?.disposition);

// What a run of review-loop leaves for the run that waits for it. `passed` is a review that passed;
// `accepted` is the work taken as it is, by the run when nothing that affects it is left and the score stalls or no
// round is left, or by the owner at a stalled score; `stopped` is every other end.
export const LoopResult = S.Struct({
  disposition: S.Literals(["passed", "accepted", "stopped"]),
  outcome: S.String,
  worktree: S.NullOr(S.String),
  branch: S.NullOr(S.String),
  head: S.NullOr(S.String),
  score: S.NullOr(S.Number),
  summary: S.NullOr(S.String),
});
