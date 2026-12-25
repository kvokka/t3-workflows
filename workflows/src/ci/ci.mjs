// The full CI of a project and the checks its coders request: run outside the sessions, into a log, under the project's
// budget of time; and what a session is shown of that log.
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { exec, runScript } from "../engine/exec.mjs";
import { tryPromise } from "../engine/step.mjs";
import { commitOf, STATUS } from "../git/read.mjs";
import { tree, Tree } from "../git/tree.mjs";
import { budgetsIn } from "../project/budgets.mjs";
import { gateIn } from "../project/scripts.mjs";
import { onBranch } from "../runs/ownership.mjs";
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
const folderOf = (logs, name) => Effect.promise(async () => {
  await mkdir(logs, { recursive: true, mode: 0o700 });
  return mkdtemp(join(logs, `${name}-`));
});
// A command in a folder, both streams to one file as they come, so a result stands next to what led to it. The limit
// stops it with every process of its group, so a suite cut short leaves no test running.
const logged = (command, log, cwd, seconds, prints) =>
  Effect.gen(function* () {
    const began = Date.now();
    const { code, timedOut } = yield* runScript(command, cwd, { seconds, log, prints });
    return { code, timedOut, seconds: Math.round((Date.now() - began) / 1000), log };
  });
export const Budgets = S.Struct({ ci: S.Number, test: S.Number });
export const budgetsOf = (cwd) => tryPromise(() => budgetsIn(cwd));
// A green CI needs only its log path unless reading that log failed.
const shown = (log, cwd, end) =>
  Effect.map(exec("tail", ["-c", String(end ? 8 << 20 : 1), log], cwd), ({ code, out, stdout }) => {
    if (code !== 0) return { unreadable: true, excerpt: `\n\nReading \`${log}\` with tail exited ${code}: ${(out.slice(stdout.length) || out).trim()}` };
    return { excerpt: end ? `\n\n${RESULT_HEADING}\n${found(stdout) || "(none)"}\n\nThe end of the log:\n${stdout.slice(-end)}` : "" };
  });
const CHECKS = 3; // runs per session
const check = { command: S.String, why: S.String };
export const Check = S.Struct(check);
const output = { excerpt: S.String, unreadable: S.optional(S.Boolean) };
const attempt = { code: S.Number, timedOut: S.Boolean, seconds: S.Number, log: S.String };
export const Checked = S.Union([
  S.Struct({ ...check, skipped: S.String }),
  S.Struct({ ...check, ...attempt, ...output, head: S.String, stable: S.Boolean, left: Tree }),
]);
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
    return await gateIn(project, head ?? await commitOf(project, "HEAD"), true);
  } catch (cause) {
    throw new Error(`No CI command for ${project} (${cause.message}). Define one ci script in t3.json or pass "ci" for a standalone run.`, { cause });
  }
});

const unchanged = (start, end) => start.branch === end.branch && start.head === end.head && !start.dirty && !end.dirty;

// The worktree before the script `name` of the run `run`: as the run left it, `at`, unless the script has begun already.
// `begin` says that it does, right before.
const startOf = (run, name, setup, at) => Effect.gen(function* () {
  if (!at) return { start: yield* onBranch(setup), begin: Effect.void };
  const { begun, begin } = yield* scriptOf(run, name);
  return { start: yield* (begun ? onBranch(setup) : onBranch({ ...setup, left: at }, at.head)), begin };
});
// The command `ci` on the checkout as it stands; with `project` the one its commit names. Only a clean commit that CI
// left as it was can pass, and nothing CI wrote is ever committed. `at`: the worktree as the coder left it, for the CI of a
// loop. The result has the one that CI left (`left`).
export const ciOf = (round, { ci, project, logs, setup, run: id, at, budgets, prints }) =>
  Effect.gen(function* () {
    const { worktree } = setup;
    const folder = yield* folderOf(logs, `ci-${round}`);
    const { start, begin } = yield* startOf(id, `ci-${round}`, setup, at);
    if (project) ci = yield* ciOfProject(worktree, start.head);
    const proof = project && start.branch.startsWith("program/") && checkedGate(worktree, start.branch);
    if (proof) yield* proof.delete;
    yield* begin;
    const run = yield* logged(ci, join(folder, "ci.log"), worktree, budgets.ci, prints);
    const end = yield* tree(worktree);
    const stable = unchanged(start, end);
    if (proof && stable && !run.code && !run.timedOut) yield* proof.set({ head: start.head, ci, log: run.log });
    const feedback = yield* shown(run.log, worktree, run.code || !stable ? 6000 : 0);
    if (!stable) {
      const changes = (yield* exec("git", [...STATUS, "--porcelain"], worktree)).out;
      feedback.excerpt += `\nCI needs a clean, unchanged HEAD. Ended on ${end.branch} at ${end.head}.\n${changes.slice(-2000)}`;
    }
    return { ...run, ...start, ci, stable, left: end, ...feedback };
  });

// A check can run after a failed gate or another check that changed the tree. Record its own revision. `at`: the worktree
// as CI left it.
export const checksOf = (round, runs, { logs, setup, run: id, at, prints }) =>
  Effect.gen(function* () {
    const { worktree } = setup;
    const ran = [];
    const folder = yield* folderOf(logs, `checks-${round}`);
    for (const [i, k] of runs.entries()) {
      if (i >= CHECKS) {
        ran.push({ ...k, skipped: `the limit is ${CHECKS} runs per session` });
        continue;
      }
      const { start, begin } = yield* startOf(id, `checks-${round}-${i + 1}`, setup, at);
      const log = join(folder, `check-${i + 1}.log`);
      yield* begin;
      const r = yield* logged(k.command, log, worktree, CHECK_SECONDS, prints);
      at = yield* tree(worktree);
      ran.push({ ...k, ...r, head: start.head, stable: unchanged(start, at), left: at, ...(yield* shown(log, worktree, r.code === 0 ? 1500 : 3000)) });
    }
    return ran;
  });
