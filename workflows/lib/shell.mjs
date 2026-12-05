// What the workflows share to reach outside the engine: a command in a folder, git, a project's t3.json scripts,
// prompts, and the runs of another workflow.
// T3 reads an imported file once: a change here needs a restart of the server.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const S = Schema;

// A command in a folder: its exit code and output. It never fails; a command that could not run or ran out of time
// exits 124. `env` is added to the server's environment.
export const exec = (file, args, cwd, timeoutMs = 60_000, env) =>
  Effect.promise(
    () =>
      new Promise((resolve) =>
        execFile(
          file,
          args,
          { cwd, timeout: timeoutMs, maxBuffer: 64 << 20, ...(env ? { env: { ...process.env, ...env } } : {}) },
          (error, stdout, stderr) =>
            resolve({
              code: error ? (typeof error.code === "number" ? error.code : 124) : 0,
              out: `${stdout}${stderr}` || (error?.message ?? ""),
              stdout,
            }),
        ),
      ),
  );
export const git = (cwd, ...args) =>
  Effect.flatMap(exec("git", args, cwd), (r) =>
    r.code === 0 ? Effect.succeed(r.out.trim()) : Effect.fail(new Error(`git ${args.join(" ")}: ${r.out.trim()}`)),
  );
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
  Effect.promise(async () => {
    const text = await readFile(join(project, "t3.json"), "utf8").catch(() => null);
    return text === null ? [] : (JSON.parse(text).scripts ?? []);
  });

// `{{name}}` of a prompt becomes its value. A value is not read again, so a task may hold braces of its own.
export const fill = (prompt, values) =>
  prompt.replace(/\{\{(\w+)\}\}/g, (_, name) => {
    if (!(name in values)) throw new Error(`the prompt names {{${name}}}, which the workflow does not give`);
    return String(values[name]);
  });
export const bullets = (lines) => lines.map((line) => `- ${line}`).join("\n");
// The prompts of a workflow: the files `<name>.md` of its folder, read at the start of a run.
export const readPrompts = (folder, names) =>
  Effect.promise(async () =>
    Object.fromEntries(await Promise.all(names.map(async (name) => [name, await readFile(new URL(`${name}.md`, folder), "utf8")]))),
  );

// A run of another workflow. The engine's `invoke` takes a definition of the same file, so a workflow of another file
// is started by its name through the CLI; the same key is the same run. The started run gets `parent` in its input
// and signals its end there (`signalParent` in its `onEnd`); what it leaves for its parent is in the store (`resultOf`).
export const RunEnd = S.Struct({ outcome: S.String, reason: S.NullOr(S.String) });
export const Parent = S.Struct({ runId: S.String, wait: S.String });
export const startRun = (workflow, key, input) =>
  Effect.flatMap(
    exec("t3", ["workflow", "start", workflow, "--key", key, "--input", JSON.stringify(input), "--json"], homedir()),
    (r) =>
      r.code === 0
        ? Effect.succeed(JSON.parse(r.stdout).run.runId)
        : Effect.fail(new Error(`t3 workflow start ${workflow}: ${r.out.trim()}`)),
  );
export const signalParent = (parent, end) =>
  parent
    ? T3.signal({ runId: parent.runId, wait: parent.wait }, { outcome: end.outcome, reason: end.reason ?? null })
    : Effect.void;
export const resultOf = (runId, schema) => T3.store.entry(`run-results/${runId}`, schema);
// Body only: start a run and wait for its end. `None` when it has not ended within `timeout`. `started` gets the started
// run's id before the wait: the engine links no run started through the CLI to its parent, so the parent names it itself.
export const child = (name, self, workflow, key, input, started = () => Effect.void, timeout = "7 days") =>
  Effect.gen(function* () {
    const runId = yield* T3.step(
      `${name}/start`,
      { returns: S.String },
      startRun(workflow, key, { ...input, parent: { runId: self, wait: name } }),
    );
    yield* started(runId);
    const ended = yield* T3.wait(name, { returns: RunEnd, timeout });
    return { runId, outcome: Option.isSome(ended) ? ended.value.outcome : "timeout" };
  });

// What a run of review-loop leaves for the run that waits for it. `passed` is a review that passed; `accepted` is the owner taking
// the work as it is when the score stalled; `stopped` is every other end.
export const LoopResult = S.Struct({
  disposition: S.Literals(["passed", "accepted", "stopped"]),
  outcome: S.String,
  worktree: S.NullOr(S.String),
  branch: S.NullOr(S.String),
  head: S.NullOr(S.String),
  score: S.NullOr(S.Number),
  summary: S.NullOr(S.String),
});
