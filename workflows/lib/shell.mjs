// What the workflows share to reach outside the engine: a command in a folder, git, a project's t3.json scripts,
// prompts, and the runs of another workflow.
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { TREE_STATUS, scriptsIn, stateOf } from "./project.mjs";
import { live } from "./live.mjs";
import { ownerLanguage } from "./owner-language.mjs";
import { CI_LIMIT } from "./parallel.mjs";
import { discardCopies, runFiles } from "./run-files.mjs";
import { step } from "./step.mjs";
import { versions } from "./versions.mjs";
import { Comparison } from "./comparison.mjs";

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
// Read just enough UTF-8 for the last 3000 characters. Check the full size even for private output.
const ending = async (path, hidden) => {
  const { size } = await stat(path);
  const start = Math.max(0, size - 12000);
  const text = hidden || !size ? "" : (await buffer(createReadStream(path, { start, end: size - 1 }))).toString();
  return { text, overflow: size > MAX_OUTPUT };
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
    const shared = {
      publication: "publication", reviewPolicy: "review", hintsPolicy: "hints", observations: "observations",
      spending: "spending", submission: "submission", taskSize: "task-size", questionFormat: "question",
      planFindings: "plan-findings", planHints: "plan-hints", milestoneStates: "milestone-states", ownerWords: "owner-words",
    };
    const loaded = {};
    return Object.fromEntries(await Promise.all(names.map(async (name) => {
      let prompt = await readFile(new URL(`${name}.md`, folder), "utf8");
      for (const key of [...Object.keys(shared), "ownerLanguage"]) { // a shared rule can name the language
        const slot = `{{${key}}}`;
        if (!prompt.includes(slot)) continue;
        loaded[key] ??= key in shared ? readFile(new URL(`./${shared[key]}.md`, import.meta.url), "utf8") : ownerLanguage(folder);
        const text = (await loaded[key]).trim();
        prompt = prompt.replaceAll(slot, () => text);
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
  Effect.flatMap(exec("t3", ["workflow", "show", runId, "--json"]), (shown) =>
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
const LOOK = 5000; // ms between checks for parent cancellation
const IDLE_TICKS = 6; // read unchanged waits and pauses every 30 seconds
const unchanged = (row, last) => (row.status === "waiting" || row.status === "paused") &&
  row.status === last?.status && row.title === last.title && row.detail === last.detail;
const Ended = S.Struct({ title: S.String, outcome: S.String });

// Share one timer across the wave. A late waiter joins the next read, never an old result.
// Milestone tags recur across programs. Use the indexed key range for the wave, and
// T3's status and tag index for cancellation. Both searches can span several pages.
export const wavePoll = ({ run, tag }, keyPrefix, every = LOOK) => Effect.gen(function* () {
  let next, previous = new Map(), ticks = 1;
  const poll = Effect.gen(function* () {
    let cancelled;
    for (let tick = 0; tick < ticks && !cancelled; tick++) {
      yield* Effect.promise(() => delay(every));
      cancelled = yield* findRun({ status: "cancelled", tag }, (r) => r.id === run);
    }
    const runs = yield* runsOf({ workflow: LOOP, keyPrefix });
    const active = runs.filter((r) => r.endedAt === null);
    ticks = active.length && active.every((r) => unchanged(r, previous.get(r.id))) ? IDLE_TICKS : 1;
    previous = new Map(runs.map((r) => [r.id, r]));
    next = yield* Effect.cached(poll);
    return { cancelled, rows: previous };
  });
  next = yield* Effect.cached(poll);
  return () => next;
});

// Bound dispatch separately. A child waiting for the owner must leave other starts free.
export const launch = ({ parentTag, ...waited }, name, workflow, key, input, every = LOOK) =>
  Effect.gen(function* () {
    const runId = yield* step(`${name}/start`, { returns: S.String }, startChild(waited.run, workflow, key, { ...input, waited: { ...waited, key } }));
    return (poll) => Effect.gen(function* () {
      const { outcome } = yield* live(name, { returns: Ended }, (_, report) =>
        endOf(waited.run, parentTag ?? waited.tag, runId, workflow, key, report, every, poll), every);
      return { runId, outcome };
    });
  });
export const child = (...args) => Effect.flatMap(launch(...args), (wait) => wait());

// T3 calls onEnd only once the steps are over. Cancel the child here while waiting.
const endOf = (waiting, parentTag, runId, workflow, key, report, every, poll) =>
  Effect.gen(function* () {
    const lookup = () => findRun({ workflow, keyPrefix: key }, (r) => r.id === runId);
    const stop = (parent) => T3.cancel(runId, parent.detail ?? `the run ${waiting}, which waited for it, was cancelled`);
    let row = yield* lookup();
    for (let before, shown; ; ) {
      const { title, status, detail, endedAt } = row;
      if (endedAt !== null) {
        if (status === "cancelled") {
          yield* settled(runId, { every });
          yield* drainChildren(runId);
        }
        yield* forgetChild(waiting, { workflow, key });
        return { title, outcome: status };
      }
      const now = status === "paused" ? `${title} · paused: ${detail}` : title;
      if (now !== shown) report(now);
      shown = now;
      if (poll) {
        const { cancelled, rows } = yield* poll();
        row = rows.get(runId) ?? (yield* lookup());
        if (cancelled && row.endedAt === null) yield* stop(cancelled);
        continue;
      }
      // A program has a different tag from its build and waits for just one child.
      const ticks = unchanged(row, before) ? IDLE_TICKS : 1;
      before = row;
      for (let tick = 0; tick < ticks; tick++) {
        const cancelled = yield* findRun({ status: "cancelled", tag: parentTag }, (r) => r.id === waiting);
        if (cancelled) {
          if (tick > 0) break;
          yield* stop(cancelled);
        }
        yield* Effect.promise(() => delay(every));
        if (cancelled) break;
      }
      row = yield* lookup();
    }
  });
// T3 keeps the thread id on its agent step, even when cancellation cuts the body
// off before it can check the turn. A failed step does not prove a successful stop.
export const stopUnconfirmed = (reason) => /could not be stopped|may still be at work/.test(reason);
export const idle = (thread, id) =>
  thread?.threadId === id && thread.activeRunId === null &&
  ["completed", "failed", "interrupted", "cancelled", "rolled_back", "idle"].includes(thread.status) &&
  !thread.pendingBackgroundTasks?.length; // T3 leaves the list out of a thread that has none

export const confirmStop = (id) => Effect.gen(function* () {
  if (!id) return yield* Effect.fail(new Error("Cannot verify the agent stop without its thread id"));
  const shown = yield* exec("t3", ["thread", "show", id, "--json", "--messages", "0"]);
  if (shown.code !== 0 || !idle(JSON.parse(shown.stdout).thread, id))
    return yield* Effect.fail(new Error(`Agent stop unconfirmed. Check t3 thread show ${id} before resuming.`));
});

const cancelling = (id) => T3.store.entry(`cancellation/${id}`, S.Literals(["draining", "idle"]));
const checkAgents = (steps, cancelled) => Effect.gen(function* () {
  const agents = steps.filter((s) => s.kind === "agent");
  if (agents.some((s) => s.status === "running")) return false;
  // Cancellation can cut the body off between a submitted result and its idle check.
  const completed = new Set(steps.filter((s) => s.status === "completed").map((s) => s.name));
  const unchecked = agents.filter((s) => s.status === "completed"
    ? cancelled && !completed.has(`${s.name}/idle`)
    : s.status === "failed" && (s.threadId || stopUnconfirmed(s.detail)));
  for (const id of new Set(unchecked.map((s) => s.threadId))) yield* confirmStop(id);
  return true;
});

// A program enters cleanup only after closing its successor handoff. The stand
// remains a separate claim on the checkout until its saved stop succeeds.
export const finishWork = ({ id, outcome }, { children = false } = {}) => Effect.gen(function* () {
  const cancelled = outcome === "cancelled";
  if (cancelled) yield* cancelling(id).set("draining");
  if (children) yield* drainChildren(id);
  yield* discardCopies(id);
  if (!cancelled) return;
  if (!(yield* checkAgents((yield* showRun(id)).steps, true)))
    return yield* Effect.fail(new Error(`Agents still running: t3 workflow show ${id}`));
  yield* cancelling(id).set("idle");
});

// A background writer can outlive every onEnd attempt. T3 runs onEnd once and retries it three
// times; a restart can add to the count. After those, verify its whole outstanding chain without taking it over.
const END_TRIES = 4;
const checkDrain = (id, end, every) => Effect.gen(function* () {
  const phase = Option.getOrNull(yield* cancelling(id).get);
  if (phase === "idle") return;
  if (phase !== "draining" || end.attempts < END_TRIES)
    return yield* Effect.fail(new Error(`Cleanup failed: t3 workflow show ${id}`));
  for (const { run } of yield* childrenOf(id)) {
    if (run?.endedAt === null) return yield* Effect.fail(new Error(`Cleanup failed: child ${run.id} still active`));
    if (run?.status === "cancelled") yield* settled(run.id, { every });
  }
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
      if (end?.status === "failed") {
        if (!cancelled) return yield* Effect.fail(new Error(`Cleanup failed: t3 workflow show ${runId}`));
        yield* checkDrain(runId, end, every);
      }
      const ready = !cancelled || retiredWithoutCleanup(run, end) || ["completed", "failed"].includes(end?.status);
      if (ready && (yield* checkAgents(steps, cancelled))) return;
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
export const onStand = (stand, command, prints, keep) => runScript(command, stand.cwd, { env: stand.env, prints, keep, lock: stand.lock });

export const LOOP = "review-loop";
// The store is written before onEnd. A cancelled run can leave a complete-looking report.
export const childResult = ({ runId, outcome }, schema, branch, worktree) => Effect.gen(function* () {
  const result = yield* readResult(runId, schema);
  const stopped = result?.disposition === "stopped";
  if (!result || (outcome !== "completed" && !(outcome === "stopped" && stopped))) return null;
  // A loop stopped before setup has no checkout to report. A later stop reports where it actually ended.
  const unplaced = stopped && result.head === null && result.branch === null && result.worktree === null;
  if (!unplaced && result.branch !== branch)
    return yield* Effect.fail(new Error(`Expected ${branch} from ${runId}, found ${result.branch}`));
  if (!unplaced && worktree && result.worktree !== worktree)
    return yield* Effect.fail(new Error(`Expected ${worktree} from ${runId}, found ${result.worktree}`));
  // Parent reports and questions may be public. Keep raw step errors in the child's journal.
  return stopped ? { ...result, outcome: publicStep(runId, "result", "Child run stopped") } : result;
});
export const loopPassed = (result) => result?.disposition === "passed";
export const loopFields = { ciCycles: S.optional(S.Number), reviews: S.optional(S.Number) };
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
  worktree: S.NullOr(S.String), branch: S.NullOr(S.String), head: S.NullOr(S.String),
  rootHead: S.optional(S.String), // the root commit used by a member that passed
  comparison: S.optional(Comparison),
  score: S.NullOr(S.Number), summary: S.NullOr(S.String),
});
