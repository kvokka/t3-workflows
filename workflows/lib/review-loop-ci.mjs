// The full CI of review-loop.mjs and the runs its sessions ask for: the project's CI command and budgets of time, a run
// into its log, and what a session is shown of that log.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { exec, runScript, scriptsOf, tree } from "./shell.mjs";

const S = Schema;

const CHECK_SECONDS = 60 * 60; // a run a session asked for
// The budgets of time of a project: variables of its environment, each with the seconds a project that sets none gets.
const BUDGETS = { ci: ["CI_BUDGET_SECONDS", 300], test: ["TEST_BUDGET_SECONDS", 20] };
// Only the timing crosses runs. A passing result is usable within one run on the tested commit.
const SUITE_SECONDS = 250;
export const Timing = S.Struct({ seconds: S.Number, passed: S.Boolean });
export const timingOf = (project, ci) =>
  T3.store.entry(`review-loop/timing/${createHash("sha256").update(JSON.stringify([project, ci])).digest("hex")}`, Timing);
export const durationOf = (r) => ({
  seconds: r.previous.reduce((sum, attempt) => sum + attempt.seconds, r.seconds),
  passed: r.code === 0 && !r.timedOut && r.cleanStart && r.dirty === 0,
});
export const suiteRule = (timing) => {
  const last = timing ? `The last full CI cycle took ${timing.seconds} seconds and ${timing.passed ? "passed" : "did not pass"}.` : "No full CI timing is available.";
  return last + (timing?.passed && timing.seconds < SUITE_SECONDS
    ? ` You may also run the whole test suite locally under a ${SUITE_SECONDS} second timeout if it helps. Leave full CI to the workflow.`
    : " Run targeted tests only. Leave the whole suite to the workflow.");
};
export const CI_FIXES = "style: apply the fixes of the full CI"; // the commit of what the CI changed in the files
const CI_FIX_RUNS = 2;
// What a session is shown of the CI's log: the lines that name a result or an error, and its end. The file holds the rest.
const CI_FOUND = 40;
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
// A command in a folder, both streams to one file as they come, so a result stands next to what led to it. `timeout`
// stops it after `seconds` with every process of its group, so a suite cut short leaves no test running.
const logged = (command, log, cwd, seconds, prints) =>
  Effect.gen(function* () {
    const began = Date.now();
    const { code, timedOut } = yield* runScript(command, cwd, { seconds, log, prints });
    return { code, timedOut, seconds: Math.round((Date.now() - began) / 1000), log };
  });
// The budgets of a project where the run works, as mise gives its environment there (`[env]` of its mise.toml).
export const Budgets = S.Struct({ ci: S.Number, test: S.Number });
export const budgetsOf = (cwd) =>
  Effect.gen(function* () {
    const { code, out, stdout } = yield* exec("mise", ["env", "--json"], cwd);
    if (code !== 0) return yield* Effect.fail(new Error(`mise env --json exited ${code}: ${(out.slice(stdout.length) || out).trim()}`));
    const env = yield* Effect.try({ try: () => JSON.parse(stdout), catch: (cause) => new Error(`mise env --json: ${cause.message}`) });
    return Object.fromEntries(Object.entries(BUDGETS).map(([key, [name, seconds]]) => [key, Number(env[name]) > 0 ? Number(env[name]) : seconds]));
  });
// A green CI needs only its log path unless reading that log failed.
const shown = (log, cwd, end) =>
  Effect.map(exec("tail", ["-c", String(8 << 20), log], cwd), ({ code, out, stdout }) => {
    if (code !== 0) return `\n\nReading \`${log}\` with tail exited ${code}: ${(out.slice(stdout.length) || out).trim()}`;
    return end ? `\n\nThe lines that name a result or an error:\n${found(stdout) || "(none)"}\n\nThe end of the log:\n${stdout.slice(-end)}` : "";
  });
const CHECKS = 3; // runs per session
export const checksFrom = (checks, by) => checks.map((k, i) => ({
  ...k, by, ...(i >= CHECKS ? { skipped: `the limit is ${CHECKS} runs per session` } : {}),
}));
const check = { command: S.String, why: S.String };
export const Check = S.Struct(check);
const request = { ...check, by: S.String };
const attempt = { code: S.Number, timedOut: S.Boolean, seconds: S.Number, log: S.String };
export const Checked = S.Union([
  S.Struct({ ...request, skipped: S.String }),
  S.Struct({ ...request, ...attempt, excerpt: S.String }),
]);
export const Ci = S.Struct({
  ...attempt,
  previous: S.Array(S.Struct(attempt)),
  excerpt: S.String,
  cleanStart: S.Boolean,
  head: S.String,
  dirty: S.Number,
});

// The project's own CI: the script named `ci` of its t3.json, also shown among the project's actions.
export const ciOfProject = (project) =>
  Effect.mapError(Effect.flatMap(scriptsOf(project), (scripts) => {
    const ci = scripts.find((script) => script.name === "ci");
    return ci ? Effect.succeed(ci.command) : Effect.fail(new Error("its t3.json has no script named ci"));
  }), (cause) => new Error(
    `No CI command for ${project} (${cause.message}). Add {"scripts":[{"name":"ci","command":"<the full CI>"}]} ` +
      `to t3.json at the root of the repository, or pass "ci" in the input.`,
  ));

// The full CI of a round, `ci` where the run works under its budget, into a log in the folder `logs`, which `prints`
// hears of (lib/live.mjs).
export const ciOf = (round, { ci, logs, setup, budgets, prints }) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => mkdir(logs, { recursive: true }));
    const folder = yield* Effect.promise(() => mkdtemp(join(logs, `ci-${round}-`)));
    const previous = [];
    const once = () => logged(ci, join(folder, `${previous.length + 1}.log`), setup.worktree, budgets.ci, prints);
    let start = yield* tree(setup.worktree);
    const cleanStart = start.dirty === 0;
    let r = yield* once();
    // What the CI fixed in tracked files (a linter's own fixes) is committed for it, and the CI runs once more on
    // that commit: no coder round goes to them. A second run may fix what the first stopped short of, so it goes on
    // while a run fixes something, CI_FIX_RUNS times at most. Only from a clean tree: a coder's unfinished work is
    // not the CI's. Staged and committed plainly, not by `commit --all`: the commit hook stages its own fixes only
    // then. A commit with nothing to take, or one a hook refuses, changes nothing here.
    for (let i = 0; cleanStart && i < CI_FIX_RUNS; i++) {
      if ((yield* tree(setup.worktree)).head !== start.head) break;
      yield* exec("git", ["add", "--update"], setup.worktree);
      if ((yield* exec("git", ["commit", "--message", CI_FIXES], setup.worktree)).code !== 0) break;
      const fixed = yield* tree(setup.worktree);
      if (fixed.dirty) break;
      previous.push(r);
      start = fixed;
      r = yield* once();
    }
    const { dirty } = yield* tree(setup.worktree);
    return { ...r, previous, cleanStart, head: start.head, dirty, excerpt: yield* shown(r.log, setup.worktree, r.code === 0 ? 0 : 6000) };
  });

// The runs the sessions of a round asked for, one by one, each into a log of its own in the folder `logs`.
export const checksOf = (round, runs, { logs, setup, prints }) =>
  Effect.gen(function* () {
    const ran = [];
    for (const [i, k] of runs.entries()) {
      if (k.skipped) {
        ran.push(k);
        continue;
      }
      const log = join(logs, `check-${round}-${i + 1}.log`);
      const r = yield* logged(k.command, log, setup.worktree, CHECK_SECONDS, prints);
      ran.push({ ...k, ...r, excerpt: yield* shown(log, setup.worktree, r.code === 0 ? 1500 : 3000) });
    }
    return ran;
  });
