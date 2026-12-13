// What the workflows share to reach outside the engine: a command in a folder, git, a project's t3.json scripts,
// prompts, and the runs of another workflow.
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { TREE_STATUS, scriptsIn, stateOf } from "./project.mjs";
import { live } from "./live.mjs";
import { step } from "./step.mjs";
import { versions } from "./versions.mjs";

const S = Schema;
const MAX_OUTPUT = 64 << 20;

const execute = (file, args, options) => new Promise((resolve) => {
  execFile(file, args, { maxBuffer: MAX_OUTPUT, ...options }, (error, stdout, stderr) =>
    resolve({ error, stdout, stderr }));
});
const exitCode = (error) => error ? (typeof error.code === "number" ? error.code : 124) : 0;
const failure = (error) => error ? `Command failed (${error.signal ?? error.code})` : "";

// A worker can die while its command still runs. Lock the checkout directory (also through
// aliases) before starting the budget. exec keeps timeout as the process group leader and
// lock holder. Close its descriptor before a hook or a service can inherit it.
// If the script exits on TERM, timeout would finish before kill-after reaches a child
// ignoring TERM. The waiting shell finishes that group even if the worker is gone.
const writer = (lock, seconds, script, args, options) => execute("sh", [
  "-c", 'exec 3<"$0" && flock 3 && exec timeout --verbose --kill-after=10 "$@"',
  lock, String(seconds), "sh", "-c", `exec 3<&-; trap 'test "$PPID" -gt 1 && kill -KILL "-$PPID"' TERM; ${script}`, ...args,
], options);

// A short command of the workflow itself.
export const exec = (file, args, cwd, env, lock) => Effect.promise(async () => {
  const writes = file === "git" && (["add", "commit", "merge", "switch"].includes(args[0]) ||
    (args[0] === "stash" && args[1] === "push"));
  const command = lock || writes ? writer(lock ?? cwd, 60, '"$0" "$@"', [file, ...args], { cwd, env })
    : execute(file, args, { cwd, env, timeout: 60_000 });
  const { error, stdout, stderr } = await command;
  return { code: exitCode(error), out: stdout + stderr || failure(error), stdout };
});

// A project's script. Only timeout writes diagnostics to the pipe. The script writes to files so a service it
// leaves running can inherit stdout and stderr without holding the workflow's pipes open.
const SCRIPT_SECONDS = 60 * 60;
// `prints` hears which files those are before it starts: its log, or its output and its errors apart (lib/live.mjs).
export const runScript = (command, cwd, { seconds = SCRIPT_SECONDS, env, log, prints, lock = cwd } = {}) => Effect.promise(async () => {
  const folder = log ? null : await mkdtemp(join(tmpdir(), "t3-script-"));
  try {
    const outputPath = log ?? join(folder, "out");
    const script = log ? 'sh -c "$1" "$0" >"$0" 2>&1' : 'sh -c "$1" >"$0" 2>"$2"';
    const args = [outputPath, command];
    if (folder) args.push(join(folder, "err"));
    prints?.(...(folder ? [outputPath, join(folder, "err")] : [log]));
    const { error, stderr } = await writer(lock, seconds, script, args, { cwd, env });
    const code = error?.signal === "SIGKILL" ? 137 : exitCode(error);
    const timedOut = (code === 124 || code === 137) && stderr.length > 0;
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

// Failure details belong to the journal. Public reports name the failing step and how to inspect it.
export const runLink = (runId, label) => `[${label}](http://localhost:3773/workflows?run=${encodeURIComponent(runId)})`;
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
export const changesIn = (cwd) => Effect.map(tree(cwd), (state) => state.dirty);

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

export const scriptsOf = (cwd, commit) => Effect.tryPromise({ try: () => scriptsIn(cwd, commit, !!commit), catch: (cause) => cause });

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
    const shared = { publication: "publication", reviewPolicy: "review", hintsPolicy: "hints", observations: "observations", spending: "spending" };
    const loaded = {};
    return Object.fromEntries(await Promise.all(names.map(async (name) => {
      let prompt = await readFile(new URL(`${name}.md`, folder), "utf8");
      for (const [key, file] of Object.entries(shared)) {
        const slot = `{{${key}}}`;
        if (!prompt.includes(slot)) continue;
        loaded[key] ??= readFile(new URL(`./${file}.md`, import.meta.url), "utf8");
        prompt = prompt.replace(slot, (await loaded[key]).trim());
      }
      return [name, prompt];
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
export const Waited = S.Struct({ run: S.String, tag: S.String, key: S.String });
// T3 deduplicates by workflow and key. Reserve that pair before dispatch so even
// a restart between dispatch and the reply leaves an exact lookup for onEnd.
const Child = S.Struct({ parent: S.String, workflow: S.String, key: S.String, id: S.NullOr(S.String) });
export const binding = ({ workflow, key }) => T3.store.entry(`children/${workflow}/${key}`, Child);
const byKey = (workflow, key) => findRun({ workflow, keyPrefix: key }, (r) => r.workflow === workflow && r.key === key);
const startChild = (parent, workflow, key, input) => Effect.gen(function* () {
  const entry = binding({ workflow, key });
  const saved = yield* T3.store.transaction(Effect.gen(function* () {
    const prior = Option.getOrNull(yield* entry.get);
    if (prior) return prior;
    // start returns an earlier run even when somebody else started it.
    const other = yield* byKey(workflow, key);
    if (other) return yield* Effect.fail(new Error(`${workflow} ${key} is already run ${other.id} outside this handoff`));
    const link = { parent, workflow, key, id: null };
    yield* entry.set(link);
    return link;
  }));
  if (saved.parent !== parent) return yield* Effect.fail(new Error(`${workflow} ${key} already belongs to run ${saved.parent}`));
  if (saved.id) return saved.id;
  const id = yield* startRun(workflow, key, input);
  yield* entry.set({ ...saved, id });
  return id;
});
const forgetChild = (parent, child) => binding(child).update((old) => {
  const current = Option.getOrNull(old);
  return current?.parent === parent ? undefined : current ?? undefined;
});
// An epic shares its tag with its loops. A program has its own tag and gives its builds the milestone tag.
export const child = ({ parentTag, ...waited }, name, workflow, key, input, every = LOOK) =>
  Effect.gen(function* () {
    const runId = yield* step(`${name}/start`, { returns: S.String }, startChild(waited.run, workflow, key, { ...input, waited: { ...waited, key } }));
    const { outcome } = yield* live(name, { returns: Ended }, (prints) => endOf(waited.run, parentTag ?? waited.tag, runId, workflow, key, prints, every), every);
    return { runId, outcome };
  });
const LOOK = 5000; // ms between checks for parent cancellation
const PAUSED_TICKS = 6; // read an unchanged pause every 30 seconds
const Ended = S.Struct({ title: S.String, outcome: S.String });
// T3 calls the `onEnd` of a cancelled run only once its steps are over, so the cancel of the started run is done here.
const endOf = (waiting, parentTag, runId, workflow, key, prints, every) =>
  Effect.gen(function* () {
    const said = join(tmpdir(), `t3-run-${runId}`);
    prints(said);
    for (let before; ; ) {
      const { title, status, detail, endedAt } = yield* findRun({ workflow, keyPrefix: key }, (r) => r.id === runId);
      if (endedAt !== null) {
        if (status === "cancelled") {
          yield* settled(runId, { every });
          yield* drainChildren(runId);
        }
        yield* forgetChild(waiting, { workflow, key });
        yield* Effect.promise(() => rm(said, { force: true }));
        return { title, outcome: status };
      }
      const now = status === "paused" ? `${title} · paused: ${detail}` : title;
      // After a restart of T3 the step begins anew, and so does its file.
      if (now !== before) yield* Effect.promise(() => writeFile(said, `${now}\n`, { flag: before === undefined ? "w" : "a" }));
      const ticks = status === "paused" && now === before ? PAUSED_TICKS : 1;
      before = now;
      for (let tick = 0; tick < ticks; tick++) {
        const cancelled = yield* findRun({ status: "cancelled", tag: parentTag }, (r) => r.id === waiting);
        if (cancelled) {
          // During a long pause, refresh the child first. It may already have ended.
          if (tick > 0) break;
          yield* T3.cancel(runId, cancelled.detail ?? `the run ${waiting}, which waited for it, was cancelled`);
        }
        yield* Effect.promise(() => delay(every));
        if (cancelled) break;
      }
    }
  });
// T3 keeps the thread id on its agent step, even when cancellation cuts the body
// off before it can check the turn. A failed step does not prove a successful stop.
export const stopUnconfirmed = (reason) => /could not be stopped|may still be at work/.test(reason);
export const idle = (thread, id) =>
  thread?.threadId === id && thread.activeRunId === null &&
  ["completed", "failed", "interrupted", "cancelled", "rolled_back", "idle"].includes(thread.status) &&
  !thread.pendingBackgroundTasks?.length;

export const confirmStop = (id) => Effect.gen(function* () {
  if (!id) return yield* Effect.fail(new Error("Cannot verify the agent stop without its thread id"));
  const shown = yield* exec("t3", ["thread", "show", id, "--json", "--messages", "0"], homedir());
  if (shown.code !== 0 || !idle(JSON.parse(shown.stdout).thread, id))
    return yield* Effect.fail(new Error(`Agent stop unconfirmed. Check t3 thread show ${id} before resuming.`));
});

const cleaned = (id) => T3.store.entry(`cleanup/${id}`, S.Boolean);
const checkAgents = (steps) => Effect.gen(function* () {
  const agents = steps.filter((s) => s.kind === "agent");
  if (agents.some((s) => s.status === "running")) return false;
  const failed = agents.filter((s) => s.status === "failed" && (s.threadId || stopUnconfirmed(s.detail)));
  for (const id of new Set(failed.map((s) => s.threadId))) yield* confirmStop(id);
  return true;
});

// The remaining work in onEnd is delivery. T3 retries any failure of that step.
export const confirmCleanup = (id) => Effect.gen(function* () {
  if (!(yield* checkAgents((yield* showRun(id)).steps)))
    return yield* Effect.fail(new Error(`Agents still running: t3 workflow show ${id}`));
  yield* cleaned(id).set(true);
});

export const retiredWithoutCleanup = (run, end) => !end && run.version < versions[run.workflow];

// A restart can precede the cancelled run's first onEnd. Its definition is gone
// only if the server has replaced it. Leave a long cleanup to the next resume.
export const settled = (runId, { every = LOOK, shown } = {}) =>
  Effect.gen(function* () {
    for (let n = 0; ; n++) {
      const { run, steps } = shown ?? (yield* showRun(runId));
      shown = undefined;
      const cancelled = run.status === "cancelled";
      if (!cancelled && !["completed", "stopped", "skipped"].includes(run.status))
        return yield* Effect.fail(new Error(`Run ${runId} is ${run.status}`));
      const end = steps.find((s) => s.name === "onEnd");
      const confirmed = cancelled && end?.status === "failed" && Option.getOrNull(yield* cleaned(runId).get);
      if (end?.status === "failed" && !confirmed) return yield* Effect.fail(new Error(`Cleanup failed: t3 workflow show ${runId}`));
      const retired = retiredWithoutCleanup(run, end);
      if ((!cancelled || retired || confirmed || end?.status === "completed") && (yield* checkAgents(steps))) return;
      if (n >= 60) return yield* Effect.fail(new Error(`Cleanup pending: t3 workflow show ${runId}`));
      yield* Effect.promise(() => delay(every));
    }
  });
// Only an outstanding start can lack an id. Never substitute another attempt
// of the same milestone for the run that this parent actually started.
export const childrenOf = (parent) => Effect.gen(function* () {
  const children = [];
  for (const { value } of yield* T3.store.entries("children/", Child)) {
    if (value.parent !== parent) continue;
    const { workflow, key, id } = value;
    const run = yield* byKey(workflow, key);
    if (id && run?.id !== id) return yield* Effect.fail(new Error(`Cannot verify ${workflow} ${key} as run ${id}`));
    children.push({ link: value, run });
  }
  return children;
});

// Cancel every outstanding child before waiting for any one cleanup. A retired
// epic cannot run its own onEnd, so finish its handoffs here as well.
export const drainChildren = (parent) => Effect.gen(function* () {
  const children = yield* childrenOf(parent);
  for (const { run } of children)
    if (run?.endedAt === null) yield* T3.cancel(run.id, `The run ${parent} that started it ended`);
  for (const { link, run } of children) {
    if (run?.endedAt === null || run?.status === "cancelled") {
      yield* settled(run.id);
      yield* drainChildren(run.id);
    }
    yield* forgetChild(parent, link);
  }
});
export const resultOf = (runId, schema) => T3.store.entry(`run-results/${runId}`, schema);
export const readResult = (runId, schema) => Effect.map(resultOf(runId, schema).get, Option.getOrNull);
// The stand of a program's milestone (the root's stack scripts, the folder and the bare environment they run in), kept
// while it may be up: a run that ends cancelled stops it in its `onEnd`, where the body's values are gone.
export const Stand = S.Struct({ head: S.String, cwd: S.String, env: S.Record(S.String, S.String), up: S.String, down: S.String });
export const standOf = (runId) => T3.store.entry(`stands/${runId}`, Stand);
export const onStand = (stand, command, prints) => runScript(command, stand.cwd, { env: stand.env, prints, lock: stand.lock });

export const LOOP = "review-loop";
// The store is written before onEnd. A cancelled run can leave a complete-looking report.
export const childResult = ({ runId, outcome }, schema) => Effect.map(readResult(runId, schema), (result) => {
  // Parent reports and questions may be public. Keep raw step errors in the child's journal.
  if (result?.disposition === "stopped" && (outcome === "stopped" || outcome === "completed"))
    return { ...result, outcome: publicStep(runId, "result", "Child run stopped") };
  return outcome === "completed" ? result : null;
});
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
  rootHead: S.optional(S.String), // the root commit used by a member that passed
  score: S.NullOr(S.Number),
  summary: S.NullOr(S.String),
});
