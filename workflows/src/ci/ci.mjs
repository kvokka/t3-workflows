// The full CI of review-loop.mjs and the checks its coders request: the project's CI command and budgets of time, a run
// into its log, and what a session is shown of that log.
import { STATUS, gateIn } from "../project/map.mjs";
import { onBranch } from "../runs/ownership.mjs";
import { commitOf } from "../git/revisions.mjs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { Tree, exec, runScript, tree, withSnapshot } from "../engine/shell.mjs";

const S = Schema;

const CHECK_SECONDS = 60 * 60; // a check the coder requested
// The budgets of time of a project: variables of its environment, each with the seconds a project that sets none gets.
const BUDGETS = { ci: ["CI_BUDGET_SECONDS", 300], test: ["TEST_BUDGET_SECONDS", 20] };
// Small mechanical edits used to cost 3–5k context tokens each. Only the dedicated fixer
// can supply staged edits. Tests, even successful ones, never authorize a commit.
const CI_FIXES = "style: apply lint fixes";
const CI_FIX_RUNS = 2;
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
// A command in a folder, both streams to one file as they come, so a result stands next to what led to it. `timeout`
// stops it after `seconds` with every process of its group, so a suite cut short leaves no test running.
const logged = (command, log, cwd, seconds, prints, env) =>
  Effect.gen(function* () {
    const began = Date.now();
    const { code, timedOut } = yield* runScript(command, cwd, { seconds, log, prints, env });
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
  S.Struct({ ...check, ...attempt, ...output, head: S.String, stable: S.Boolean }),
]);
export const Ci = S.Struct({
  ...attempt,
  ci: S.String,
  fix: S.optional(S.String),
  rootHead: S.optional(S.String),
  previous: S.Array(S.Struct({ ...attempt, head: S.String })),
  phase: S.Literals(["ci", "ci-fix"]),
  ...output,
  stable: S.Boolean,
  ...Tree.fields,
});

// A line of a log that names a fault.
export const FAULT_LINE = /error|fail|panic|exception|fatal|assert/i;
// Compare the diagnostic, never the timing, log path or coder's description.
// Different faults can share an exit code. A timeout can cut off different tests.
export const failureKey = (run, ready) => {
  const { head, rootHead, ci, fix, phase, code, timedOut, stable, dirty, excerpt, unreadable } = run;
  const lines = excerpt.replace(RESULT_HEADING, "").trim().split("\n");
  const diagnostic = timedOut || unreadable ? "" :
    (lines.find((line) => FAULT_LINE.test(line)) ?? lines.at(-1))
      .replace(/\/t3-snapshot-[a-zA-Z0-9]{6}(?=\/|\b)/g, "/t3-snapshot")
      .replace(/(?:\d{4}-\d\d-\d\dT)?\d\d:\d\d:\d\d(?:\.\d+)?|\b\d+(?:\.\d+)?\s*(?:ms|s|seconds)\b/g, "");
  return JSON.stringify([head, rootHead, ci, fix, phase, code, timedOut, stable, dirty, ready.head, ready.dirty, diagnostic]);
};

export const Gate = S.Struct({ ci: S.String, fix: S.optional(S.String) });
// Only finalGate reads this evidence. Fast-forwarding a build changes the branch CI sees.
export const checkedGate = (worktree, branch) => T3.store.entry(`ci-proof/${encodeURIComponent(branch)}${worktree}`,
  S.Struct({ ...Gate.fields, head: S.String, rootHead: S.optional(S.String), log: S.String }));
export const ciOfProject = (project, head) => Effect.tryPromise({
  try: async () => gateIn(project, head ?? await commitOf(project, "HEAD"), true),
  catch: (cause) => new Error(`No CI command for ${project} (${cause.message}). Define one ci script in t3.json or pass "ci" for a standalone run.`),
});

const unchanged = (start, end) => start.branch === end.branch && start.head === end.head && !start.dirty && !end.dirty;

// The fixer stages only its own edits to tracked files. Do not sweep up any other change,
// including an unstaged edit to the same file. A hook refusal must reach the next session.
const commitFixes = (cwd, env) => Effect.gen(function* () {
  const status = yield* exec("git", [...STATUS, "--porcelain"], cwd, env);
  if (status.code) return status;
  if (!status.stdout || !status.stdout.trimEnd().split("\n").every((line) => line.startsWith("M  ")))
    return { code: 1, out: `ci-fix must stage only its own tracked modifications.\n${status.stdout}` };
  const summary = yield* exec("git", ["diff", "--cached", "--summary"], cwd, env);
  if (summary.code || summary.stdout) return { code: summary.code || 1, out: summary.out };
  return yield* exec("git", ["commit", "--message", CI_FIXES], cwd, env);
});

// Repeat the fix phase after each commit. Only a clean fixed point can start the full gate.
// Its duration is evidence for this SHA, never permission to run suites in a session.
const withRoot = ({ epic, setup }, run) => {
  const shared = epic && epic.repo !== "root" ? { root: epic.rulesRoot, head: epic.rootHead } : setup.shared;
  return shared ? withSnapshot(shared.root, shared.head, (root) =>
    run({ ...process.env, EPIC_ROOT: root, EPIC_ROOT_SHA: shared.head })) : run();
};
const rootError = "\nEPIC_ROOT must stay clean at EPIC_ROOT_SHA.";
const pinned = (env) => env
  ? Effect.map(tree(env.EPIC_ROOT), ({ head, dirty }) => head === env.EPIC_ROOT_SHA && !dirty)
  : Effect.succeed(true);
export const ciOf = (round, options) => withRoot(options, (env) => cycle(round, options, env));
const cycle = (round, { ci, fix, project, logs, setup, budgets, prints }, env) =>
  Effect.gen(function* () {
    const { worktree } = setup;
    const folder = yield* folderOf(logs, `ci-${round}`);
    const previous = [];
    let start = yield* onBranch(setup);
    const result = (phase, run, stable, error = "") => Effect.gen(function* () {
      const feedback = yield* shown(run.log, worktree, run.code || !stable ? 6000 : 0);
      return { ...run, ...start, ci, ...(fix ? { fix } : {}), ...(env && { rootHead: env.EPIC_ROOT_SHA }),
        previous, phase, stable, ...feedback, excerpt: feedback.excerpt + error };
    });
    if (project) ({ ci, fix } = yield* ciOfProject(worktree, start.head));
    const proof = project && start.branch.startsWith("program/") && checkedGate(worktree, start.branch);
    if (proof) yield* proof.delete;
    if (fix && !start.dirty) {
      for (;;) {
        const run = yield* logged(fix, join(folder, `fix-${previous.length + 1}.log`), worktree, budgets.ci, prints, env);
        const end = yield* tree(worktree);
        if (!(yield* pinned(env))) return yield* result("ci-fix", run, false, rootError);
        if (start.branch !== end.branch) return yield* result("ci-fix", run, false, "\nci-fix switched branches");
        if (run.code || run.timedOut || start.head !== end.head)
          return yield* result("ci-fix", run, false, start.head !== end.head ? "\nci-fix moved HEAD" : "");
        if (!end.dirty) {
          previous.push({ ...run, head: start.head });
          break;
        }
        if (previous.length === CI_FIX_RUNS)
          return yield* result("ci-fix", run, false, "\nci-fix did not converge");
        const commit = yield* commitFixes(worktree, env);
        if (commit.code)
          return yield* result("ci-fix", run, false, `\nGit exited ${commit.code}: ${commit.out.slice(-4000)}`);
        if (!(yield* pinned(env))) return yield* result("ci-fix", run, false, rootError);
        const next = yield* onBranch(setup);
        if (next.dirty || next.head === start.head || next.branch !== start.branch)
          return yield* result("ci-fix", run, false, "\nThe fix commit did not leave a new clean HEAD");
        previous.push({ ...run, head: start.head });
        start = next;
        const gate = yield* Effect.catch(ciOfProject(worktree, start.head), (cause) => Effect.succeed({ error: cause.message }));
        if (gate.error) return yield* result("ci-fix", run, false, `\n${gate.error}`);
        ({ ci, fix } = gate);
        if (!fix) break;
      }
    }
    if (!(yield* pinned(env))) return yield* Effect.fail(new Error(rootError.trim()));
    const run = yield* logged(ci, join(folder, "ci.log"), worktree, budgets.ci, prints, env);
    const end = yield* tree(worktree);
    if (!(yield* pinned(env))) return yield* result("ci", run, false, rootError);
    const stable = unchanged(start, end);
    if (proof && stable && !run.code && !run.timedOut)
      yield* proof.set({ head: start.head, ...(env && { rootHead: env.EPIC_ROOT_SHA }), ci, ...(fix && { fix }), log: run.log });
    const changes = stable ? "" : (yield* exec("git", [...STATUS, "--porcelain"], worktree)).out;
    return yield* result("ci", run, stable, stable ? "" : `\nCI needs a clean, unchanged HEAD. Ended on ${end.branch} at ${end.head}.\n${changes.slice(-2000)}`);
  });

// A check can run after a failed gate or another check that changed the tree. Record its own revision.
export const checksOf = (round, runs, options) => withRoot(options, (env) =>
  Effect.gen(function* () {
    const { logs, setup: { worktree }, prints } = options;
    const ran = [];
    const folder = yield* folderOf(logs, `checks-${round}`);
    let intact = true;
    for (const [i, k] of runs.entries()) {
      if (!intact || i >= CHECKS) {
        ran.push({ ...k, skipped: intact ? `the limit is ${CHECKS} runs per session` : rootError.trim() });
        continue;
      }
      const start = yield* onBranch(options.setup);
      const log = join(folder, `check-${i + 1}.log`);
      const r = yield* logged(k.command, log, worktree, CHECK_SECONDS, prints, env);
      intact = yield* pinned(env);
      const stable = intact && unchanged(start, yield* tree(worktree));
      const feedback = yield* shown(log, worktree, r.code === 0 ? 1500 : 3000);
      if (!intact) feedback.excerpt += rootError;
      ran.push({ ...k, ...r, head: start.head, stable, ...feedback });
    }
    return ran;
  }));
