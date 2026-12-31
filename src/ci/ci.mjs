// The full CI of a project and the checks its coders request: run outside the sessions, into a log, under the project's
// budget of time; and what a session is shown of that log.
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { exec, runScript, traceOf } from "../engine/exec.mjs";
import { inTurn } from "../engine/executions.mjs";
import { live } from "../engine/live.mjs";
import { forPeople } from "../engine/secrets.mjs";
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";
import { STATUS } from "../git/read.mjs";
import { stillHere, Tree } from "../git/tree.mjs";
import { budgetsIn } from "../project/budgets.mjs";
import { gateIn } from "../project/scripts.mjs";
import { noted } from "../runs/checkouts.mjs";
import { afterThis, asLeft, asRecorded, belowBase, foundAfter, onBranch, privateDir } from "../runs/ownership.mjs";
import { scriptOf } from "../runs/runs.mjs";

const S = Schema;

const CHECK_SECONDS = 60 * 60; // a check the coder requested
// What a session is shown of the CI's log: the lines that name a result or an error, and its end. The file holds the rest.
const CI_FOUND = 40;
export const RESULT_HEADING = "The lines that name a result or an error:";
const RESULT_LINE = /test result|\b(passed|failed|FAILED|FAIL|panicked)\b|\b(error|warning)(\[\w+\])?:|\bError:/;
// How runners mark a test that failed, whose line need not say so. Jest marks what a file printed as well.
const FAILED = /^\s*(?:[✖✗✘✕×]|●(?! Console\b)|not ok\b|FAIL(?:ED)?\b(?! *\()|ERROR: \w+ \(|ERROR (?:(?! - ).)*(?:\.py::|\btest_\w*\.py\b|_test\.py\b)|--- FAIL\b)|\bFAILED$/;
// What mise, turbo and their like put before each line of a task that runs beside others.
const TASK = /^(?:\[[^\]\s]+\] |[\w@/-]+:[a-z][\w-]*: )/;
const isFailed = (line) => FAILED.test(line.replace(TASK, ""));
// shortcut: picked by words, so a runner that words its results otherwise shows only in the end of the log; let the
// project name the pattern once one does.
const found = (text) => {
  const lines = text.split("\n").filter((line) => isFailed(line) || (RESULT_LINE.test(line) && !/\bok$/.test(line.trim())));
  // The tests that failed come first, since those that passed can have such a word in their names.
  const last = (which, count) => count ? lines.flatMap((line, at) => isFailed(line) === which ? [at] : []).slice(-count) : [];
  const failed = last(true, CI_FOUND);
  return [...failed, ...last(false, CI_FOUND - failed.length)].sort((a, b) => a - b).map((at) => lines[at].slice(0, 300)).join("\n");
};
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
    const { code, timedOut } = yield* inTurn(run, stillHere(setup, start, run), (check) => runScript(command, setup.worktree, { seconds, log, check, prints }));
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
// The counts of a suite, such as "23 passed; 0 failed" or "fail 1", name no fault.
const COUNTS = /\b(?:\d+|no) (?:tests? |suites? )?(?:fail(?:ed|ing|ures?)?|errors?)\b|\b(?:fail(?:ed|ures?)?|errors?)[:=]? ?\d+\b/gi;
// How runners mark a test that passed. Its name can have any word.
const PASSED = /^\s*(?:[✔✓√]|ok\b|PASS\b|--- PASS\b)|\bok$|\bPASSED\b/;
const NAMED = 5; // the lines that tell one failure without such marks from another
// What changes from one run to the next: times, addresses in memory, ports, and the folder of a test.
const CHANCE = [
  [/(?:\d{4}-\d\d-\d\dT)?\d\d:\d\d:\d\d(?:\.\d+)?|\b\d+(?:\.\d+)?\s*(?:ms|s|seconds)\b|\b0x[\da-f]+\b/gi, ""],
  [/(\/tmp|\/var\/folders\/[^/\s]+\/[^/\s]+\/T)\/[^/\s'"`:,)]+/g, "$1"],
  [/\btmp\.\w+(?=\/)|(?<=-)(?=[^/]*[A-Z])(?=[^/]*[a-z\d])[A-Za-z\d]{6}(?=\/)/g, ""],
  [/(localhost|\b\d+\.\d+\.\d+\.\d+|\]):\d+/g, "$1"],
];
// Where Node says that a failed test stands, whose name can be that of another one.
const PLACE = /^\s*(?:test at |location: )/;
// What a runner adds to the name of a test: how long it took, its number in the order of TAP, and what pytest says after it.
const ADDED = [[/\s*\([\d.]+ ?m?s\)\s*$|\t[\d.]+s\s*$/, ""], [/^(\s*not ok) \d+/, "$1"], [/^((?:FAILED|ERROR) (?:(?:(?! - ).)*?::[^\s[]+(?:\[.*?\])?|\S+)) - .*/, "$1"]];
const without = (all, line) => all.reduce((text, [what, kept]) => text.replace(what, kept), line);
// Compare the diagnostic, never the timing, log path or coder's description. The shell names the log in its own errors.
// Different faults can share an exit code. A timeout can cut off different tests. The tests that failed say more than any other line, and suites that run
// side by side print them in any order.
export const failureKey = (run, ready) => {
  const { head, ci, code, timedOut, stable, dirty, excerpt, unreadable } = run;
  const lines = excerpt.replace(RESULT_HEADING, "").replaceAll(run.log, "").trim().split("\n");
  const pick = (which, change = (line) => without(CHANCE, line)) => [...new Set(lines.filter(which).map(change))].sort();
  // Two tasks can have a test of the same name.
  const named = (line) => {
    const [task] = TASK.exec(line) ?? [""];
    return task + without(ADDED, line.slice(task.length));
  };
  const failed = [...pick(isFailed, named), ...pick((line) => PLACE.test(line.replace(TASK, "")))];
  const faults = failed.length ? failed : pick((line) => FAULT_LINE.test(line.replace(COUNTS, "")) && !PASSED.test(line.replace(TASK, ""))).slice(0, NAMED);
  const diagnostic = timedOut || unreadable ? "" : (faults.length ? faults : lines.slice(-1).map((line) => without(CHANCE, line))).join("\n");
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
    throw new Error(`No CI command for ${project} (${cause.message}). ${cause.differs ? "Restore that file" : 'Define the mise check task, set ci in t3.json or pass "ci" for a standalone run'}.`, { cause });
  }
});

const sameCommit = (one, other) => one.branch === other.branch && one.head === other.head;
const unchanged = (start, end) => sameCommit(start, end) && !start.dirty && !end.dirty;

// The worktree before the script `name` of the run `run`: as the run left it, `at`, or as an earlier attempt of the script did.
// Without `at` it has to be clean at `head`, where the caller names that. `starting` tells the store before the script where
// its log goes, and `ended` how the script left the worktree. `judged`: the worktree that the script is for, before any attempt. `gone`: the result of an
// attempt that went to another commit or branch. Nothing runs there, and nothing there passes. `known`: that of one which ended, where T3 has lost no more than
// the result of this step, with the worktree `was` right after it. `again`: whether an earlier attempt has begun. `stable` of the result: `scriptOf` says it.
const runIn = (id, { start, judged, gone, known, was = start, starting, ended }, command, log, setup, seconds, prints) => Effect.gen(function* () {
  if (known) yield* ended(known.log, was, known); // the run that goes on after a cancellation needs the same
  if (gone ?? known) return { run: gone ?? known, end: start, stable: !gone && known.stable };
  yield* starting(log);
  const run = yield* logged(id, command, log, setup, start, seconds, prints);
  const stable = (end) => unchanged(start, end) && unchanged(judged, end);
  const end = yield* Effect.tap(afterThis(id, setup, start, log), (left) => ended(log, left, { ...run, stable: stable(left) }));
  return { run, end, stable: stable(end) };
});
// As `asRecorded`, for the last CI: nobody can leave a change there to the run.
const asWas = (id, { clean: _, ...place }, at) => asLeft(id, Effect.mapError(onBranch({ ...place, branch: at.branch, left: at }, at.head), (cause) => Object.assign(cause, { work: undefined })));
// The signals by which a server or a person stops a script. By any other end it has said something of the project.
const STOPPED = [129, 130, 137, 143];
const startOf = (run, name, setup, at, head) => Effect.gen(function* () {
  // T3 can have stopped after the script and before the result of this step. Nothing of the run has changed the worktree since then.
  const { begun, first, at: known = at, over, ran, starting, ended } = yield* scriptOf(run, name);
  // The shell of a script writes down its end also where the server has gone. The script can still be at work.
  if (begun && !over) yield* asLeft(run, privateDir(setup.worktree));
  const how = over || !begun ? ran : (yield* traceOf(begun)).ran;
  const whole = how && (how.timedOut || !STOPPED.includes(how.code));
  const { found: start, yes } = yield* (!at && !whole ? Effect.map(asLeft(run, onBranch(setup, head)), (found) => ({ found }))
    : begun && !over ? foundAfter(run, setup, known, begun) : Effect.map(at ? asRecorded(run, setup, known) : asWas(run, setup, known), (found) => ({ found })));
  const judged = first ?? start;
  // By the word of a person the worktree can be another one than the script left. And what a green one left there, a person can have taken away before the run saw it.
  const sure = whole && !yes && (over ? how.stable !== undefined : how.code !== 0 || !unchanged(judged, start));
  // Without that look `known` is the worktree as that attempt found it.
  const stable = over ? how?.stable : !!begun && unchanged(known, start) && unchanged(judged, start);
  return {
    start, judged, again: !!begun, ...(sure && { known: { ...how, stable, log: begun }, was: over ? known : start }),
    ...(!sameCommit(start, judged) && { gone: { code: 1, timedOut: false, seconds: 0, ...how, log: begun } }),
    // The next attempt of this step needs the one, and the next run the other.
    starting: (log) => at ? T3.store.transaction(Effect.andThen(starting(log, start, judged), noted(run, setup, start, name))) : starting(log, start, judged),
    ended: (log, left, how) => T3.store.transaction(Effect.andThen(ended(log, left, judged, how), noted(run, setup, left))),
  };
});
// The command `ci` on the checkout as it stands; with `project` the one its commit names, which `ci` then is as well. Only a clean commit that CI
// left as it was can pass, and nothing CI wrote is ever committed. `at`: the worktree as the coder left it, for the CI of a
// loop. `head`: the commit that the last CI of a run is for. `name`: that of its script in the store. The result has the worktree that CI left (`left`).
export const ciOf = (round, { ci, project, logs, setup, run: id, at, head, name = `ci-${round}`, budgets, prints }) =>
  Effect.gen(function* () {
    if (head) setup = { ...setup, clean: true };
    const { worktree } = setup;
    const folder = yield* folderOf(logs, `ci-${round}`);
    const began = yield* startOf(id, name, setup, at, head);
    const { start, judged, again } = began;
    // An earlier attempt can have changed the file of the command, and that is no change of a person.
    if (!ci || (project && !again)) ci = yield* ciOfProject(worktree, judged.head);
    const proof = project && start.branch.startsWith("program/") && checkedGate(worktree, start.branch);
    if (proof) yield* proof.delete;
    const { run, end, stable } = yield* runIn(id, began, ci, join(folder, "ci.log"), setup, budgets.ci, prints);
    const { log } = run;
    if (proof && stable && !run.code && !run.timedOut) yield* proof.set({ head: start.head, ci, log });
    const feedback = yield* shown(log, worktree, run.code || !stable ? 6000 : 0);
    if (!stable) {
      const changes = (yield* exec("git", [...STATUS, "--porcelain"], worktree)).out;
      feedback.excerpt += `\nCI needs a clean, unchanged HEAD. Ended on ${end.branch} at ${end.head}.\n${changes.slice(-2000)}`;
    }
    return { ...run, ...judged, ci, stable, left: end, ...feedback };
  });

// The checks `asked` of a coder, each in a step of its own, so none runs again for the sake of a later one. One can run after a
// failed gate or another check that changed the tree, and has a revision of its own. `at`: the worktree as CI left it. `head`: the last one known to be on top of the base. `each(checked)` keeps
// the results so far, before the next one can run for an hour.
export const checksOf = (round, asked, { logs, setup, run: id, at, head = at.head, each = () => Effect.void }) =>
  Effect.gen(function* () {
    const { worktree } = setup;
    const checked = [];
    for (const [i, one] of asked.entries()) {
      const name = `check-${round}-${i + 1}`;
      const skipped = i >= CHECKS ? `the limit is ${CHECKS} runs per session` : at.branch !== setup.branch ? `the worktree is on ${at.branch}`
        : at.head !== head ? yield* step(`${name}/base`, { returns: S.NullOr(S.String), retry: READ_RETRY }, belowBase(setup, at.head)) : null;
      if (skipped) {
        checked.push({ ...one, skipped });
        continue;
      }
      ({ head } = at);
      const last = at;
      checked.push(yield* live(name, { returns: Checked }, (prints) => Effect.gen(function* () {
        const log = join(yield* folderOf(logs, name), "check.log");
        const began = yield* startOf(id, name, setup, last);
        const { run: ran, end: left, stable } = yield* runIn(id, began, one.command, log, setup, CHECK_SECONDS, prints);
        return { ...one, ...ran, head: began.judged.head, stable, left, ...(yield* shown(ran.log, worktree, ran.code === 0 ? 1500 : 3000)) };
      })));
      ({ left: at } = checked.at(-1));
      yield* each(checked);
    }
    return checked;
  });
