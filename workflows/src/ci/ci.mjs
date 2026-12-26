// The full CI of a project and the checks its coders request: run outside the sessions, into a log, under the project's
// budget of time; and what a session is shown of that log.
import { mkdir, mkdtemp, readdir } from "node:fs/promises";
import { join } from "node:path";
import { exec, runScript, traceOf } from "../engine/exec.mjs";
import { live } from "../engine/live.mjs";
import { forPeople } from "../engine/secrets.mjs";
import { tryPromise } from "../engine/step.mjs";
import { optional, STATUS } from "../git/read.mjs";
import { Tree } from "../git/tree.mjs";
import { budgetsIn } from "../project/budgets.mjs";
import { gateIn } from "../project/scripts.mjs";
import { afterScript, afterThis, asLeft, asRecorded, noted, onBranch, stillHere } from "../runs/ownership.mjs";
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
export const minutes = (seconds) => (seconds < 90 ? `${seconds} seconds` : `${Math.round(seconds / 60)} minutes`);
const folderOf = (logs, name) => tryPromise(async () => {
  await mkdir(logs, { recursive: true, mode: 0o700 });
  return mkdtemp(join(logs, `${name}-`));
});
// The end of the script `name` of a run whose `logs` lie there, in milliseconds: undefined where it never began, null where
// nobody can tell. Each attempt of it has a folder.
export const scriptEnd = (logs, name) => Effect.gen(function* () {
  const all = (yield* tryPromise(() => readdir(logs).catch(optional))) ?? [];
  const ends = [];
  for (const folder of all.filter((folder) => folder.slice(0, folder.lastIndexOf("-")) === name)) {
    const { begun, ended } = yield* traceOf(join(logs, folder, name.startsWith("ci-") ? "ci.log" : "check.log"));
    if (begun) ends.push(ended ?? null);
  }
  return ends.includes(null) ? null : ends.length ? Math.max(...ends) : undefined;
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
export const ciOfProject = (project, head) => tryPromise(async () => {
  try {
    return await gateIn(project, head, true);
  } catch (cause) {
    throw new Error(`No CI command for ${project} (${cause.message}). ${cause.differs ? "Restore that file" : 'Define one ci script in t3.json or pass "ci" for a standalone run'}.`, { cause });
  }
});

const unchanged = (start, end) => start.branch === end.branch && start.head === end.head && !start.dirty && !end.dirty;

// The worktree before the script `name` of the run `run`: as the run left it, `at`, or as an earlier attempt of the script did.
// Without `at` it has to be clean at `head`, where the caller names that. `starting` tells the store before the script where
// its log goes, and `ended` how the script left the worktree.
const startOf = (run, name, setup, at, head) => Effect.gen(function* () {
  if (!at) return { start: yield* asLeft(run, onBranch(setup, head)), starting: () => Effect.void, ended: () => Effect.void };
  // T3 can have stopped after the script and before the result of this step. Nothing of the run has changed the worktree since then.
  const { begun, at: known = at, over, starting, ended } = yield* scriptOf(run, name);
  const start = yield* (begun && !over ? afterScript(run, setup, known, begun) : asRecorded(run, setup, known));
  return {
    start,
    starting: (log) => Effect.andThen(starting(log, start), noted(setup, start, name)),
    ended: (log, left) => Effect.andThen(ended(log, left), noted(setup, left)),
  };
});
// The command `ci` on the checkout as it stands; with `project` the one its commit names. Only a clean commit that CI
// left as it was can pass, and nothing CI wrote is ever committed. `at`: the worktree as the coder left it, for the CI of a
// loop. `head`: the commit that the last CI of a run is for. The result has the worktree that CI left (`left`).
export const ciOf = (round, { ci, project, logs, setup, run: id, at, head, budgets, prints }) =>
  Effect.gen(function* () {
    if (head) setup = { ...setup, clean: true };
    const { worktree } = setup;
    const folder = yield* folderOf(logs, `ci-${round}`);
    const { start, starting, ended } = yield* startOf(id, `ci-${round}`, setup, at, head);
    if (project) ci = yield* ciOfProject(worktree, start.head);
    const proof = project && start.branch.startsWith("program/") && checkedGate(worktree, start.branch);
    if (proof) yield* proof.delete;
    const log = join(folder, "ci.log");
    yield* starting(log);
    const run = yield* logged(id, ci, log, setup, start, budgets.ci, prints);
    const end = yield* Effect.tap(afterThis(id, setup, start, log), (left) => ended(log, left));
    const stable = unchanged(start, end);
    if (proof && stable && !run.code && !run.timedOut) yield* proof.set({ head: start.head, ci, log });
    const feedback = yield* shown(log, worktree, run.code || !stable ? 6000 : 0);
    if (!stable) {
      const changes = (yield* exec("git", [...STATUS, "--porcelain"], worktree)).out;
      feedback.excerpt += `\nCI needs a clean, unchanged HEAD. Ended on ${end.branch} at ${end.head}.\n${changes.slice(-2000)}`;
    }
    return { ...run, ...start, ci, stable, left: end, ...feedback };
  });

// The checks `asked` of a coder, each in a step of its own, so none runs again for the sake of a later one. One can run after a
// failed gate or another check that changed the tree, and has a revision of its own. `at`: the worktree as CI left it.
export const checksOf = (round, asked, { logs, setup, run: id, at }) =>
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
        const { start, starting, ended } = yield* startOf(id, name, setup, last);
        yield* starting(log);
        const ran = yield* logged(id, one.command, log, setup, start, CHECK_SECONDS, prints);
        const left = yield* Effect.tap(afterThis(id, setup, start, log), (left) => ended(log, left));
        return { ...one, ...ran, head: start.head, stable: unchanged(start, left), left, ...(yield* shown(log, worktree, ran.code === 0 ? 1500 : 3000)) };
      })));
      ({ left: at } = checked.at(-1));
    }
    return checked;
  });
