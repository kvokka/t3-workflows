// The full CI of review-loop.mjs and the runs its sessions ask for: the project's CI command and budgets of time, a run
// into its log, and what a session is shown of that log.
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { exec, tree } from "./shell.mjs";

const S = Schema;

const CHECK_SECONDS = 60 * 60; // a run a session asked for
// The budgets of time of a project: variables of its environment, each with the seconds a project that sets none gets.
export const BUDGETS = { ci: ["CI_BUDGET_SECONDS", 300], test: ["TEST_BUDGET_SECONDS", 20] };
export const CI_RETURNS = 3; // red CI runs in a row that go back to a coder without a review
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
const logged = (command, log, cwd, seconds) =>
  Effect.gen(function* () {
    const began = Date.now();
    const args = ["--kill-after=10", String(seconds), "sh", "-c", `{ ${command}\n} > "$0" 2>&1`, log];
    const { code } = yield* exec("timeout", args, cwd, (seconds + 30) * 1000);
    return { code, seconds: Math.round((Date.now() - began) / 1000) };
  });
// The budgets of a project where the run works, as mise gives its environment there (`[env]` of its mise.toml).
export const Budgets = S.Struct({ ci: S.Number, test: S.Number });
export const budgetsOf = (cwd) =>
  Effect.map(exec("mise", ["env", "--json"], cwd), ({ code, stdout }) => {
    const env = code === 0 ? JSON.parse(stdout) : {};
    return Object.fromEntries(Object.entries(BUDGETS).map(([key, [name, seconds]]) => [key, Number(env[name]) > 0 ? Number(env[name]) : seconds]));
  });
// What a session is shown of such a file. Its end is enough for that; the file may be of any size.
const shown = (log, cwd, end) =>
  Effect.map(exec("tail", ["-c", String(8 << 20), log], cwd), ({ stdout }) => ({ found: found(stdout), tail: stdout.slice(-end) }));
// A run a session asks the workflow to make after it: one that outlives the session's prompt cache.
export const CHECKS = 3; // the runs of one round
export const Check = S.Struct({ command: S.String, why: S.String });
export const Checked = S.Struct({
  command: S.String,
  why: S.String,
  by: S.String, // who asked for it
  code: S.Number,
  seconds: S.Number,
  log: S.String,
  found: S.String,
  tail: S.String,
});
// `fixed`: the workflow committed what the first run of the CI changed, and this is the run after it. `log`: the file
// with its whole output; `found`: the lines of it that name a result or an error.
export const Ci = S.Struct({
  code: S.Number,
  seconds: S.Number,
  log: S.String,
  found: S.String,
  tail: S.String,
  head: S.String,
  dirty: S.Number,
  fixed: S.optional(S.Boolean),
});

// The project's own CI: the script named `ci` of its t3.json, which T3 also shows among the project's actions.
// shortcut: t3.json is read as strict JSON, T3 itself accepts comments in it; parse it leniently once a project has them.
export const ciOfProject = (project) =>
  Effect.tryPromise({
    try: async () => {
      const scripts = JSON.parse(await readFile(join(project, "t3.json"), "utf8")).scripts ?? [];
      const ci = scripts.find((script) => script.name === "ci");
      if (!ci) throw new Error("its t3.json has no script named ci");
      return ci.command;
    },
    catch: (cause) =>
      new Error(
        `No CI command for ${project} (${cause.message}). Add {"scripts":[{"name":"ci","command":"<the full CI>"}]} ` +
          `to t3.json at the root of the repository, or pass "ci" in the input.`,
      ),
  });

// The full CI of a round, `ci` where the run works under its budget, into a log in the folder `logs`.
export const ciOf = (round, { ci, logs, setup, budgets }) =>
  Effect.gen(function* () {
    const log = join(logs, `ci-${round}.log`);
    yield* Effect.promise(() => mkdir(logs, { recursive: true }));
    const once = logged(ci, log, setup.worktree, budgets.ci);
    const clean = (yield* tree(setup.worktree)).dirty === 0;
    let r = yield* once;
    // What the CI fixed in tracked files (a linter's own fixes) is committed for it, and the CI runs once more on
    // that commit: no coder round goes to them. A second run may fix what the first stopped short of, so it goes on
    // while a run fixes something, CI_FIX_RUNS times at most. Only from a clean tree: a coder's unfinished work is
    // not the CI's. Staged and committed plainly, not by `commit --all`: the commit hook stages its own fixes only
    // then. A commit with nothing to take, or one a hook refuses, changes nothing here.
    let fixed = false;
    for (let i = 0; clean && i < CI_FIX_RUNS; i++) {
      yield* exec("git", ["add", "--update"], setup.worktree);
      if ((yield* exec("git", ["commit", "--message", CI_FIXES], setup.worktree)).code !== 0) break;
      fixed = true;
      r = yield* once;
    }
    return { ...r, log, ...(yield* shown(log, setup.worktree, r.code === 0 ? 1500 : 6000)), fixed, ...(yield* tree(setup.worktree)) };
  });

// The runs the sessions of a round asked for, one by one, each into a log of its own in the folder `logs`.
export const checksOf = (round, runs, { logs, setup }) =>
  Effect.gen(function* () {
    const ran = [];
    for (const [i, k] of runs.entries()) {
      const log = join(logs, `check-${round}-${i + 1}.log`);
      const r = yield* logged(k.command, log, setup.worktree, CHECK_SECONDS);
      ran.push({ ...k, ...r, log, ...(yield* shown(log, setup.worktree, r.code === 0 ? 1500 : 3000)) });
    }
    return ran;
  });
