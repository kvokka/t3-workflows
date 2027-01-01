// The runs of another workflow: found, started, waited for, cancelled and cleaned up, and the agents' threads they leave.
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { exec, traceOf } from "../engine/exec.mjs";
import { forgetClosed, looks, wanted, watched } from "../engine/executions.mjs";
import { patiently } from "../engine/network.mjs";
import { plainKey, uniqueKey } from "../engine/keys.mjs";
import { live } from "../engine/live.mjs";
import { closeScratch, removeScratch, scratchOf } from "../engine/scratch.mjs";
import { forPeople, parsed } from "../engine/secrets.mjs";
import { step, tryPromise } from "../engine/step.mjs";
import { forgetOrigins } from "../project/host.mjs";
import { versions } from "../engine/versions.mjs";
import { removeDetached } from "../git/snapshot.mjs";
import { Tree } from "../git/tree.mjs";
import { forgetSettings, unendedRuns } from "../settings/run.mjs";

const S = Schema;
export const LOOP = "review-loop";
export const EPIC = "epic";
export const PROGRAM = "program";

const told = (one) => one.detail ? { ...one, detail: forPeople(one.detail) } : one;
// T3 lists newest first. A known run can be on any page, even with its key prefix or tag.
export const runsOf = (filter, until) =>
  Effect.gen(function* () {
    const runs = [];
    const limit = 500;
    for (;;) {
      const page = yield* T3.runs({ ...filter, limit, before: runs.at(-1)?.id });
      runs.push(...page.map(told));
      if (page.length < limit || (until && page.some(until))) return runs;
    }
  });
export const findRun = (filter, match) => Effect.map(runsOf(filter, match), (runs) => runs.find(match));

// Only the CLI gives a run's steps and whether its version is retired. What T3 says of a failure is for people.
export const showRun = (runId) =>
  Effect.flatMap(patiently(exec("t3", ["workflow", "show", runId, "--json"])), (shown) =>
    shown.code === 0 ? tryPromise(async () => {
      const { run, steps, ...more } = parsed("t3 workflow show", shown.stdout);
      return { ...more, run: told(run), steps: steps.map(told) };
    }) : Effect.fail(new Error(`t3 workflow show ${runId}: ${shown.out.trim()}`)),
  );

// Inside a step: a run of another workflow started, and not waited for. The latest version of it is taken, and the same
// key is the same run. What a run leaves for others is in the store (`resultOf`).
export const startRun = (workflow, key, input) => Effect.map(T3.start({ name: workflow }, input, { key }), (started) => started.runId);
// A waited run keeps its own searchable row and id, including when it stops. The caller uses the id
// to read its result and wait for cancellation cleanup. The child's tag can differ from its parent's.
// `issue`: the one whose closing ends the work of them all.
export const Parent = S.Struct({ run: S.String, tag: S.String, key: S.String, issue: S.optional(S.String) });
// T3 deduplicates by workflow and key. Reserve that pair before dispatch so even
// a restart between dispatch and the reply leaves an exact lookup for onEnd.
const Child = S.Struct({ parent: S.String, workflow: S.String, key: S.String, id: S.NullOr(S.String) });
export const binding = ({ workflow, key }) => T3.store.entry(`children/${workflow}/${key}`, Child);
export const byKey = (workflow, key) => findRun({ workflow, keyPrefix: key }, (r) => r.workflow === workflow && r.key === key);
// Which run started the one with this key, for good (`uniqueKey`). It is recorded before the start.
const starts = (workflow) => `started-by/${workflow}/`;
export const starterOf = ({ workflow, key }) => Effect.map(T3.store.entry(starts(workflow) + key, S.String).get, Option.getOrNull);
export const vouchStart = (self, workflow, key) => T3.store.entry(starts(workflow) + key, S.String).set(self);
// The runs of `workflow` that a run started for something that begins with `prefix`, newest first, each with its plain key.
export const startedRuns = (workflow, prefix) => Effect.gen(function* () {
  const known = new Set((yield* T3.store.entries(starts(workflow) + prefix, S.String)).map(({ key }) => key.slice(starts(workflow).length)));
  if (!known.size) return [];
  return (yield* runsOf({ workflow, keyPrefix: prefix })).filter((run) => known.has(run.key)).map((run) => ({ ...run, key: plainKey(run.key) }));
});
// The key under which the run `self` starts another one for `key`. After a lost request or a lost reply it is the same.
const reserve = (self, workflow, key) => Effect.gen(function* () {
  for (const { key: held, value } of yield* T3.store.entries(starts(workflow) + key, S.String)) {
    const full = held.slice(starts(workflow).length);
    if (plainKey(full) !== key) continue;
    return value === self ? full : yield* Effect.fail(new Error(`${workflow} ${key} already belongs to run ${value}`));
  }
  const full = uniqueKey(key);
  yield* vouchStart(self, workflow, full);
  return full;
});
// Starts a run that goes on after this one has ended.
export const startNext = (self, workflow, key, input) =>
  Effect.flatMap(Effect.andThen(wanted(self), T3.store.transaction(reserve(self, workflow, key))), (full) => startRun(workflow, full, input));
const startChild = (parent, workflow, plain, inputOf) => Effect.gen(function* () {
  const saved = yield* T3.store.transaction(Effect.gen(function* () {
    const key = yield* reserve(parent, workflow, plain);
    const entry = binding({ workflow, key });
    const link = Option.getOrNull(yield* entry.get) ?? { parent, workflow, key, id: null };
    yield* entry.set(link);
    return link;
  }));
  if (saved.id) return saved.id;
  yield* wanted(parent);
  const id = yield* startRun(workflow, saved.key, inputOf(saved.key));
  yield* binding(saved).set({ ...saved, id });
  return id;
});
const forgetChild = (parent, child) => binding(child).update((old) => {
  const current = Option.getOrNull(old);
  return current?.parent === parent ? undefined : current ?? undefined;
});
export const pace = { look: 5000 }; // ms between checks for parent cancellation; a test sets fewer
const IDLE_TICKS = 6; // read unchanged waits and pauses every 30 seconds
const unchanged = (row, last) => (row.status === "waiting" || row.status === "paused") &&
  row.status === last?.status && row.title === last.title && row.detail === last.detail;
const Ended = S.Struct({ title: S.String, outcome: S.String });

// Share one timer across the wave. A late waiter joins the next read, never an old result.
// Milestone tags recur across programs. Use the indexed key range for the wave, and
// T3's status and tag index for cancellation. Both searches can span several pages.
export const wavePoll = ({ run, tag }, keyPrefix) => Effect.gen(function* () {
  let next, previous = new Map(), ticks = 1;
  const poll = Effect.gen(function* () {
    let cancelled;
    for (let tick = 0; tick < ticks && !cancelled; tick++) {
      yield* Effect.promise(() => delay(pace.look));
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
export const launch = ({ run, tag, parentTag = tag }, name, workflow, key, input) =>
  Effect.gen(function* () {
    const issue = watched(run);
    const handed = (unique) => ({ ...input, parent: { ...input.parent, run, tag, key: unique, ...(issue && { issue }) } });
    const runId = yield* step(`${name}/start`, { returns: S.String }, startChild(run, workflow, key, handed));
    return (poll) => Effect.gen(function* () {
      const { outcome } = yield* live(name, { returns: Ended }, (_, report) =>
        endOf(run, parentTag, runId, workflow, key, report, poll), pace.look);
      return { runId, outcome };
    });
  });
export const child = (...args) => Effect.flatMap(launch(...args), (wait) => wait());

// T3 calls onEnd only once the steps are over. Cancel the child here while waiting.
const endOf = (waiting, parentTag, runId, workflow, key, report, poll) =>
  Effect.gen(function* () {
    const lookup = () => findRun({ workflow, keyPrefix: key }, (r) => r.id === runId);
    let row = yield* lookup();
    for (let before, shown; ; ) {
      const { title, status, detail, endedAt } = row;
      if (endedAt !== null) {
        if (status === "cancelled") {
          yield* settled(runId);
          yield* drainChildren(runId);
        }
        yield* forgetChild(waiting, row);
        return { title, outcome: status };
      }
      const now = status === "paused" ? `${title} · paused: ${detail}` : title;
      if (now !== shown) report(now);
      shown = now;
      let cancelled;
      if (poll) {
        const wave = yield* poll();
        cancelled = wave.cancelled;
        row = wave.rows.get(runId) ?? (yield* lookup());
      } else {
        // A program has a different tag from its build and waits for just one child.
        const ticks = unchanged(row, before) ? IDLE_TICKS : 1;
        before = row;
        for (let tick = 0; tick < ticks; tick++) {
          cancelled = yield* findRun({ status: "cancelled", tag: parentTag }, (r) => r.id === waiting);
          if (cancelled) break;
          yield* Effect.promise(() => delay(pace.look));
        }
        row = yield* lookup();
      }
      if (cancelled && row.endedAt === null) {
        yield* T3.cancel(runId, cancelled.detail ?? `the run ${waiting}, which waited for it, was cancelled`);
        // Read the outcome immediately. If another caller is still cancelling, the wave paces its own retry.
        row = yield* lookup();
        if (!poll && row.endedAt === null) yield* Effect.promise(() => delay(pace.look));
      }
    }
  });
// T3 keeps the thread id on its agent step, even when cancellation cuts the body
// off before it can check the turn. A failed step does not prove a successful stop.
export const stopUnconfirmed = (reason) => /could not be stopped|may still be at work/.test(reason);
export const idle = (thread, id) =>
  thread?.threadId === id && thread.activeRunId === null &&
  ["completed", "failed", "interrupted", "cancelled", "rolled_back", "idle"].includes(thread.status) &&
  !thread.pendingBackgroundTasks?.length; // T3 leaves the list out of a thread that has none

// The time at which the thread of a session did something last, once nothing of it is at work. T3 also moves it on when
// background work of the thread ends. `busy`: called where something of it still is.
export const lastWordOf = (id, busy = Effect.void) => Effect.gen(function* () {
  if (!id) return yield* Effect.fail(new Error("Cannot verify the agent stop without its thread id"));
  const shown = yield* patiently(exec("t3", ["thread", "show", id, "--json", "--messages", "0"]));
  const thread = shown.code === 0 ? parsed("t3 thread show", shown.stdout).thread : null;
  if (idle(thread, id)) return thread.updatedAt;
  if (thread) yield* busy;
  const hint = thread?.pendingBackgroundTasks?.some((task) => task?.kind === "command")
    ? " Check pendingBackgroundTasks for a running command. If the agent left a shell open, ask it to exit that shell."
    : "";
  const message = `Agent stop unconfirmed. Check t3 thread show ${id} --json --messages 0 before resuming.${hint}`;
  return yield* Effect.fail(Object.assign(new Error(message), { unread: !thread }));
});
export const confirmStop = (id) => Effect.asVoid(lastWordOf(id));
// The end of the session `name` of the run `id`. T3 has the end of its step, and `over`, the last word of its thread, which
// also moves on when a person pins the thread or gives it a title. So that one counts only for a session whose background
// work a look has seen (`busyAfter`).
export const SOON = 5000; // ms after the end of a session or a script in which a change still counts as its own
const background = (id) => `background/${id}/`;
export const busyAfter = (id, name) => T3.store.entry(background(id) + name, S.Boolean).set(true);
export const endOfSession = (id, name, over) => Effect.gen(function* () {
  const word = Date.parse(over);
  if (Option.isSome(yield* T3.store.entry(background(id) + name, S.Boolean).get)) return word;
  const step = (yield* showRun(id)).steps.find((s) => s.name === name);
  return Math.min(word, Date.parse(step?.endedAt) || word);
});

const cancelling = (id) => T3.store.entry(`cancellation/${id}`, S.Literals(["draining", "idle"]));
// The steps that end once the thread of the session `name` has nothing at work (sessions/brief.mjs, sessions/persist.mjs). Somebody can
// delete that thread later.
const proofsOf = (name) => {
  const [, first, again, n] = /^(.*?)(-again(?:-(\d+))?)?$/.exec(name);
  return [...["idle", "ended", "unfinished", "left", "stopped"].map((kind) => `${name}/${kind}`), `${first}/attempt-${again ? Number(n ?? 1) + 1 : 1}/stopped`];
};
// When such a step had seen the session `name` stop, or the clean-up of its run; undefined for never. The first ones give the last word of
// the thread.
export const proofOfStop = (steps, name) => {
  const completed = steps.filter((s) => s.status === "completed");
  const seen = proofsOf(name).map((proof) => completed.find((s) => s.name === proof)).find(Boolean);
  const said = typeof seen?.result === "string" && seen.result.replaceAll('"', "");
  return said && !Number.isNaN(Date.parse(said)) ? said : (seen ?? completed.find((s) => s.name === "onEnd"))?.endedAt;
};
const checkAgents = (steps, cancelled) => Effect.gen(function* () {
  const agents = steps.filter((s) => s.kind === "agent");
  if (agents.some((s) => s.status === "running")) return false;
  // Cancellation can cut the body off between a submitted result and its idle check.
  const completed = new Set(steps.filter((s) => s.status === "completed").map((s) => s.name));
  const unchecked = agents.filter((s) => (s.status === "completed" ? cancelled : s.status === "failed" && (s.threadId || stopUnconfirmed(s.detail))) &&
    !proofsOf(s.name).some((proof) => completed.has(proof)));
  // The clean-up of a cancelled run has seen each session stop, and somebody can have deleted a thread since then.
  const cleaned = cancelled && completed.has("onEnd");
  for (const id of new Set(unchecked.map((s) => s.threadId)))
    yield* Effect.catch(confirmStop(id), (cause) => id && cleaned && cause.unread ? Effect.void : Effect.fail(cause));
  return true;
});

// A step that runs a script of the run `id` can run again, and a script that was cut short leaves files behind. Its trace lies
// beside its log (`traceOf`). So the step says right before the shell where that log goes and how the checkout stands (`starting`), and
// right after it how the script left that (`ended`). An attempt whose shell still waits can begin its script later, so all of them stay.
// `begun`: the log of the last script that has. `at`: the checkout by the last of these words, and `over` where that came after a script. `first`: the
// checkout before the first script. `ran`: how the last one ended, where the step saw that. `stable` of it: whether that left a clean commit as the run knew
// it before the first script, and had found it so itself. Later nothing else tells of a file that an earlier script had left and this one took away.
const scripts = (id) => `scripts/${id}/`;
const Script = S.Struct({ logs: S.Array(S.String), first: S.optional(Tree), at: S.optional(Tree), over: S.optional(S.Boolean),
  ran: S.optional(S.Struct({ code: S.Number, timedOut: S.Boolean, seconds: S.Number, stable: S.optional(S.Boolean) })) });
export const scriptOf = (id, name) => Effect.gen(function* () {
  const entry = T3.store.entry(scripts(id) + name, Script);
  const { logs, first, at, over, ran } = Option.getOrNull(yield* entry.get) ?? { logs: [] };
  let begun;
  for (const log of logs) if ((yield* traceOf(log)).begun) begun = log;
  return {
    begun, first, at, over, ran,
    starting: (log, at, first) => entry.set({ logs: [...logs, log], first, at }),
    ended: (log, at, first, { code, timedOut, seconds, stable }) => entry.set({ logs: [...logs.filter((one) => one !== log), log], first, at, over: true, ran: { code, timedOut, seconds, stable } }),
  };
});
// The checkouts as the look after the session `name` found them, from before T3 has the result of that look. A second one compares.
const lefts = (id) => `left/${id}/`;
export const leftAfter = (id, name, schema) => T3.store.entry(lefts(id) + name, schema);

// What the setup of a program found when it began to make its branches: their commits and the map of the repositories. An attempt
// after a pause compares with it.
const setups = (id) => `setup/${id}/`;
const Began = S.Struct({ heads: S.Record(S.String, S.String), repos: S.Record(S.String, S.String) });
export const startOfSetup = (id) => T3.store.entry(`${setups(id)}began`, Began);

// Nobody can always tell who changed a checkout while the run `id` was away. Then a person says it: with `command` its present
// state counts as the run's, and any other state doesn't. `yes`: whether they have. A `false` there is a no.
const accepted = (id) => `accepted/${id}/`;
export const acceptanceOf = (id, worktree, state) => Effect.gen(function* () {
  const key = accepted(id) + createHash("sha256").update(JSON.stringify([worktree, state])).digest("hex").slice(0, 16);
  return { yes: Option.getOrNull(yield* T3.store.entry(key, S.Unknown).get) === true, command: `t3 workflow store set '${key}' true` };
});

// The files a run made for its sessions, among them linked worktrees that Git has to forget. Its sessions and those of the
// runs it started may read them until each has stopped with its helpers. What others put among them stays, and the log of
// the server names it.
export const discard = (id) => Effect.gen(function* () {
  for (const { path, made, record } of yield* scratchOf(id)) {
    yield* made.copy ? tryPromise(() => removeDetached({ path, ...made.copy })) : removeScratch(path, made);
    yield* record.delete;
  }
  for (const [prefix, schema] of [[scripts(id), S.Unknown], [lefts(id), S.Unknown], [setups(id), Began], [accepted(id), S.Unknown], [background(id), S.Boolean], [looks(id), S.Unknown]])
    for (const { key } of yield* T3.store.entries(prefix, schema)) yield* T3.store.entry(key, schema).delete;
  yield* forgetClosed(id);
  yield* forgetOrigins(id);
  const others = yield* closeScratch(id);
  if (others.length) console.warn("The end of a workflow run left what it cannot prove to be its own", { run: id, paths: others });
});

// A program enters cleanup only after closing its successor handoff. The stand
// remains a separate claim on the checkout until its saved stop succeeds.
export const finishWork = ({ id, outcome }, { children = false } = {}) => Effect.gen(function* () {
  const cancelled = outcome === "cancelled";
  if (cancelled) yield* cancelling(id).set("draining");
  if (children) yield* drainChildren(id);
  // The body of any other run has seen each of its sessions stop, with its helpers.
  if (cancelled && !(yield* checkAgents((yield* showRun(id)).steps, true)))
    return yield* Effect.fail(new Error(`Agents still running: t3 workflow show ${id}`));
  yield* discard(id);
  if (cancelled) yield* cancelling(id).set("idle");
  yield* discardLeft(id);
});

// A background writer can outlive every onEnd attempt. T3 runs onEnd once and retries it three
// times; a restart can add to the count. After those, verify its whole outstanding chain without taking it over.
const END_TRIES = 4;
const endStep = ({ steps }) => steps.find((s) => s.name === "onEnd");
const gaveUp = (end) => end?.status === "failed" && end.attempts >= END_TRIES;
// The next claim on the checkout removes what such a run left, or one that T3 retired. But nobody claims the folder that an
// epic made for itself. So each run looks for them at its own end, which nothing here may fail. The settings that a run
// keeps until its own end tell which ones these workflows still have to clean up. What cannot go yet waits for the run after.
const discardLeft = (self) => Effect.catch(Effect.gen(function* () {
  const late = (yield* unendedRuns()).filter((id) => id !== self);
  if (!late.length) return;
  // The list of T3 costs far less than a look at one run. Only a run at work behind the newest 500 gets that look for nothing.
  const atWork = new Set((yield* T3.runs({ limit: 500 })).filter((run) => run.endedAt === null).map((run) => run.id));
  for (const id of late) {
    if (atWork.has(id)) continue;
    yield* Effect.catch(Effect.gen(function* () {
      const shown = yield* showRun(id);
      const end = endStep(shown);
      if (!gaveUp(end) && !(shown.run.status === "cancelled" && retiredWithoutCleanup(shown.run, end))) return;
      if (!(yield* isQuiet(id, shown))) return;
      yield* discard(id);
      for (const { link } of yield* childrenOf(id)) yield* forgetChild(id, link);
      yield* forgetSettings(id);
    }), () => Effect.void);
  }
}), () => Effect.void);
// Whether an ended run has no reader of its files left: neither a session or a helper of its own nor one of a run it
// started. It fails where that cannot be told.
const isQuiet = (id, shown) => Effect.gen(function* () {
  const { run, steps } = shown ?? (yield* showRun(id));
  if (run.endedAt === null || !(yield* checkAgents(steps, run.status === "cancelled"))) return false;
  for (const child of yield* childrenOf(id)) if (child.run && !(yield* isQuiet(child.run.id))) return false;
  return true;
});
const checkDrain = (id, end) => Effect.gen(function* () {
  const phase = Option.getOrNull(yield* cancelling(id).get);
  if (phase === "idle") return;
  if (phase !== "draining" || end.attempts < END_TRIES)
    return yield* Effect.fail(new Error(`Cleanup failed: t3 workflow show ${id}`));
  for (const { run } of yield* childrenOf(id)) {
    if (run?.endedAt === null) return yield* Effect.fail(new Error(`Cleanup failed: child ${run.id} still active`));
    if (run?.status === "cancelled") yield* settled(run.id);
  }
});

export const retiredWithoutCleanup = (run, end) => !end && run.version < versions[run.workflow];

// A restart can precede the cancelled run's first onEnd. Its definition is gone
// only if the server has replaced it. Leave a long cleanup to the next resume.
export const settled = (runId, { shown } = {}) =>
  Effect.gen(function* () {
    for (let n = 0; ; n++) {
      const { run, steps } = shown ?? (yield* showRun(runId));
      shown = undefined;
      const cancelled = run.status === "cancelled";
      if (!cancelled && !["completed", "stopped", "skipped"].includes(run.status))
        return yield* Effect.fail(new Error(`Run ${runId} is ${run.status}`));
      const end = endStep({ steps });
      if (end?.status === "failed") {
        if (!cancelled) return yield* Effect.fail(new Error(`Cleanup failed: t3 workflow show ${runId}`));
        yield* checkDrain(runId, end);
      }
      const retired = cancelled && retiredWithoutCleanup(run, end);
      const ready = !cancelled || retired || ["completed", "failed"].includes(end?.status);
      if (ready && (yield* checkAgents(steps, cancelled))) {
        // Its onEnd never runs, or gave up while a session was still at work. The runs it started read its files as well.
        if (retired || (cancelled && gaveUp(end))) {
          yield* drainChildren(runId);
          yield* Effect.andThen(discard(runId), forgetSettings(runId));
        }
        return;
      }
      if (n >= 60) return yield* Effect.fail(new Error(`Cleanup pending: t3 workflow show ${runId}`));
      yield* Effect.promise(() => delay(pace.look));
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
