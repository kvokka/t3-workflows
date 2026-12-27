// The full CI of a project and the checks its coders request: run outside the sessions, into a log, under the project's
// budget of time; and what a session is shown of that log.
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { exec, runScript } from "../engine/exec.mjs";
import { live } from "../engine/live.mjs";
import { forPeople } from "../engine/secrets.mjs";
import { tryPromise } from "../engine/step.mjs";
import { STATUS } from "../git/read.mjs";
import { Tree } from "../git/tree.mjs";
import { budgetsIn } from "../project/budgets.mjs";
import { gateIn } from "../project/scripts.mjs";
import { noted } from "../runs/checkouts.mjs";
import { afterScript, afterThis, asLeft, asRecorded, onBranch, stillHere } from "../runs/ownership.mjs";
import { scriptOf } from "../runs/runs.mjs";

const S = Schema;

const CHECK_SECONDS = 60 * 60; // a check the coder requested
// What a session is shown of the CI's log: the lines that name a result or an error, and its end. The file holds the rest.
const CI_FOUND = 40;
export const RESULT_HEADING = "The lines that name a result or an error:";
const RESULT_LINE = /test result|\b(passed|failed|FAILED|FAIL|panicked)\b|\b(error|warning)(\[\w+\])?:|\bError:/;
// shortcut: picked by words, so a runner that words its results otherwise shows only in the end of the log; let the
// project name the pattern once one does.
const found = (text) =>
  text
    .split("\n")
    .filter((line) => RESULT_LINE.test(line) && !/\bok$/.test(line.trim()))
    .slice(-CI_FOUND)
    .map((line) => line.slice(0, 300))
    .join("\n");
// A limit is exact, since a session keeps its own work within it.
export const minutes = (seconds) => seconds < 120 ? `${seconds} seconds` : `${Math.floor(seconds / 60)} minutes${seconds % 60 ? ` ${seconds % 60} seconds` : ""}`;
const folderOf = (logs, name) => tryPromise(async () => {
  await mkdir(logs, { recursive: true, mode: 0o700 });
  return mkdtemp(join(logs, `${name}-`));
});
// A command in a folder, both streams to one file as they come, so a result stands next to what led to it. The limit
// stops it with every process of its group, so a suite cut short leaves no test running.
const logged = (run, command, log, setup, start, seconds, prints) =>
  Effect.gen(function* () {
    const began = Date.now();
    const { code, timedOut } = yield* runScript(command, setup.worktree, { seconds, log, check: stillHere(setup, start, run), prints });
    return { code, timedOut, seconds: Math.round((Date.now() - began) / 1000), log };
  });
export const Budgets = S.Struct({ ci: S.Number, test: S.Number });
export const budgetsOf = (cwd, commit) => tryPromise(() => budgetsIn(cwd, commit));
// What a commit needs before anything can test it: its CI command, unless the run has one of its own (`fixed`), and its budgets.
export const Gate = S.Struct({ ci: S.String, budgets: Budgets });
export const gateOf = (project, head, fixed) => Effect.gen(function* () {
  return { ci: fixed ?? (yield* ciOfProject(project, head)), budgets: yield* budgetsOf(project, head) };
});
// A green CI needs only its log path unless reading that log failed.
const shown = (log, cwd, end) =>
  Effect.map(exec("tail", ["-c", String(end ? 8 << 20 : 1), log], cwd), ({ code, out, stdout, stderr }) => {
    if (code !== 0) return { unreadable: true, excerpt: `\n\nReading \`${log}\` with tail exited ${code}: ${(stderr || out).trim()}` };
    const text = forPeople(stdout);
    return { excerpt: end ? `\n\n${RESULT_HEADING}\n${found(text) || "(none)"}\n\nThe end of the log:\n${text.slice(-end)}` : "" };
  });
const CHECKS = 3; // runs per session
const check = { command: S.String, why: S.String };
export const Check = S.Struct(check);
const output = { excerpt: S.String, unreadable: S.optional(S.Boolean) };
const attempt = { code: S.Number, timedOut: S.Boolean, seconds: S.Number, log: S.String };
const Checked = S.Struct({ ...check, ...attempt, ...output, head: S.String, stable: S.Boolean, left: Tree });
export const Ci = S.Struct({ ...attempt, ci: S.String, ...output, stable: S.Boolean, ...Tree.fields, left: Tree });

// A line of a log that names a fault.
export const FAULT_LINE = /error|fail|panic|exception|fatal|assert/i;
// Compare the diagnostic, never the timing, log path or coder's description.
// Different faults can share an exit code. A timeout can cut off different tests.
export const failureKey = (run, ready) => {
  const { head, ci, code, timedOut, stable, dirty, excerpt, unreadable } = run;
  const lines = excerpt.replace(RESULT_HEADING, "").trim().split("\n");
  const diagnostic = timedOut || unreadable ? "" :
    (lines.find((line) => FAULT_LINE.test(line)) ?? lines.at(-1))
      .replace(/(?:\d{4}-\d\d-\d\dT)?\d\d:\d\d:\d\d(?:\.\d+)?|\b\d+(?:\.\d+)?\s*(?:ms|s|seconds)\b/g, "");
  return JSON.stringify([head, ci, code, timedOut, stable, dirty, ready.head, ready.dirty, diagnostic]);
};

// Green CI of a program's branch, for the final gate alone: it need not run again on the same commit and command.
export const checkedGate = (worktree, branch) => T3.store.entry(`ci-proof/${encodeURIComponent(branch)}${worktree}`,
  S.Struct({ ci: S.String, head: S.String, log: S.String }));
// `begun`: the checkout has unfinished work of a session, which can have changed that file.
export const ciOfProject = (project, head, begun = false) => tryPromise(async () => {
  try {
    return await gateIn(project, head, !begun);
  } catch (cause) {
    throw new Error(`No CI command for ${project} (${cause.message}). ${cause.differs ? "Restore that file" : 'Define one ci script in t3.json or pass "ci" for a standalone run'}.`, { cause });
  }
});

const sameCommit = (one, other) => one.branch === other.branch && one.head === other.head;
const unchanged = (start, end) => sameCommit(start, end) && !start.dirty && !end.dirty;

// The worktree before the script `name` of the run `run`: as the run left it, `at`, or as an earlier attempt of the script did.
// Without `at` it has to be clean at `head`, where the caller names that. `starting` tells the store before the script where
// its log goes, and `ended` how the script left the worktree. `judged`: the worktree that the script is for, before any attempt. `gone`: the result of an
// attempt that went to another commit or branch. Nothing runs there, and nothing there passes. `known`: that of one which ended, where T3 has lost the result of this step alone. `again`: whether an earlier attempt has begun.
const runIn = (id, { start, gone, known, starting, ended }, command, log, setup, seconds, prints) => Effect.gen(function* () {
  if (gone ?? known) return { run: gone ?? known, end: start };
  yield* starting(log);
  const run = yield* logged(id, command, log, setup, start, seconds, prints);
  return { run, end: yield* Effect.tap(afterThis(id, setup, start, log), (left) => ended(log, left, run)) };
});
const startOf = (run, name, setup, at, head) => Effect.gen(function* () {
  if (!at) {
    const start = yield* asLeft(run, onBranch(setup, head));
    return { start, judged: start, starting: () => Effect.void, ended: (_, left) => noted(run, setup, left) };
  }
  // T3 can have stopped after the script and before the result of this step. Nothing of the run has changed the worktree since then.
  const { begun, first, at: known = at, over, ran, starting, ended } = yield* scriptOf(run, name);
  const start = yield* (begun && !over ? afterScript(run, setup, known, begun) : asRecorded(run, setup, known));
  const judged = first ?? start;
  return {
    // A signal is no word of the script itself: the server can have stopped it.
    start, judged, again: !!begun, ...(over && ran && (ran.timedOut || ran.code < 128) && { known: { ...ran, log: begun } }),
    ...(!sameCommit(start, judged) && { gone: { code: 1, timedOut: false, seconds: 0, ...ran, log: begun } }),
    // The next attempt of this step needs the one, and the next run the other.
    starting: (log) => T3.store.transaction(Effect.andThen(starting(log, start, judged), noted(run, setup, start, name))),
    ended: (log, left, how) => T3.store.transaction(Effect.andThen(ended(log, left, judged, how), noted(run, setup, left))),
  };
});
// The command `ci` on the checkout as it stands; with `project` the one its commit names, which `ci` then is as well. Only a clean commit that CI
// left as it was can pass, and nothing CI wrote is ever committed. `at`: the worktree as the coder left it, for the CI of a
// loop. `head`: the commit that the last CI of a run is for. The result has the worktree that CI left (`left`).
export const ciOf = (round, { ci, project, logs, setup, run: id, at, head, budgets, prints }) =>
  Effect.gen(function* () {
    if (head) setup = { ...setup, clean: true };
    const { worktree } = setup;
    const folder = yield* folderOf(logs, `ci-${round}`);
    const began = yield* startOf(id, `ci-${round}`, setup, at, head);
    const { start, judged, again } = began;
    // An earlier attempt can have changed the file of the command, and that is no change of a person.
    if (!ci || (project && !again)) ci = yield* ciOfProject(worktree, judged.head);
    const proof = project && start.branch.startsWith("program/") && checkedGate(worktree, start.branch);
    if (proof) yield* proof.delete;
    const { run, end } = yield* runIn(id, began, ci, join(folder, "ci.log"), setup, budgets.ci, prints);
    const { log } = run;
    const stable = unchanged(start, end) && unchanged(judged, end);
    if (proof && stable && !run.code && !run.timedOut) yield* proof.set({ head: start.head, ci, log });
    const feedback = yield* shown(log, worktree, run.code || !stable ? 6000 : 0);
    if (!stable) {
      const changes = (yield* exec("git", [...STATUS, "--porcelain"], worktree)).out;
      feedback.excerpt += `\nCI needs a clean, unchanged HEAD. Ended on ${end.branch} at ${end.head}.\n${changes.slice(-2000)}`;
    }
    return { ...run, ...start, head: judged.head, branch: judged.branch, ci, stable, left: end, ...feedback };
  });

// The checks `asked` of a coder, each in a step of its own, so none runs again for the sake of a later one. One can run after a
// failed gate or another check that changed the tree, and has a revision of its own. `at`: the worktree as CI left it. `each(checked)` keeps
// the results so far, before the next one can run for an hour.
export const checksOf = (round, asked, { logs, setup, run: id, at, each = () => Effect.void }) =>
  Effect.gen(function* () {
    const { worktree } = setup;
    const checked = [];
    for (const [i, one] of asked.entries()) {
      const skipped = i >= CHECKS ? `the limit is ${CHECKS} runs per session` : at.branch !== setup.branch ? `the worktree is on ${at.branch}` : null;
      if (skipped) {
        checked.push({ ...one, skipped });
        continue;
      }
      const name = `check-${round}-${i + 1}`;
      const last = at;
      checked.push(yield* live(name, { returns: Checked }, (prints) => Effect.gen(function* () {
        const log = join(yield* folderOf(logs, name), "check.log");
        const began = yield* startOf(id, name, setup, last);
        const { start, judged } = began;
        const { run: ran, end: left } = yield* runIn(id, began, one.command, log, setup, CHECK_SECONDS, prints);
        return { ...one, ...ran, head: judged.head, stable: unchanged(start, left) && unchanged(judged, left), left, ...(yield* shown(ran.log, worktree, ran.code === 0 ? 1500 : 3000)) };
      })));
      ({ left: at } = checked.at(-1));
      yield* each(checked);
    }
    return checked;
  });
