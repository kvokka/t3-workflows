// The last word on a checkout: how a session or a script of any run left it, for each branch that some work needed there. A run can end in any
// step, and somebody can change the checkout after that. So whoever goes on with that work compares the checkout with this word. T3 shows only
// the beginning of a long result, so the journal of a run can't give it.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { traceOf } from "../engine/exec.mjs";
import { ciLogs } from "../engine/files.mjs";
import { tryPromise } from "../engine/step.mjs";
import { optional } from "../git/read.mjs";
import { git, Tree, vanished } from "../git/tree.mjs";
import { afterCut, afterRun, asLeft, asLeftOn, onBranch, privateDir } from "./ownership.mjs";
import { endOfSession, lastWordOf, proofOfStop, showRun, SOON } from "./runs.mjs";

// `run`: whose word it is. `at`: the state it knew last. `writer`: its session or script that has had the checkout since then. `time`: of this
// word, in milliseconds.
const Word = Schema.Struct({ run: Schema.String, at: Schema.optional(Tree), writer: Schema.optional(Schema.String), time: Schema.optional(Schema.Number) });
const wordOf = (worktree, branch) => T3.store.entry(`checkouts/${encodeURIComponent(branch)}${worktree}`, Word);
export const lastWord = (worktree, branch) => Effect.map(wordOf(worktree, branch).get, Option.getOrNull);
export const forgetWord = (worktree, branch) => wordOf(worktree, branch).delete;
// The run `id`, whose work needs `branch` in `worktree`, found that at `at`: right after a session or a script of its own, or before the one named
// `writer` begins there. It says so at once, since somebody can cancel it before its next step.
export const noted = (id, { worktree, branch }, { head, branch: on, dirty, work }, writer) =>
  wordOf(worktree, branch ?? on).set({ run: id, at: { head, branch: on, dirty, ...(work && { work }) }, ...(writer && { writer }), time: Date.now() });

// The end of the script `name` of a run whose `logs` lie there, in milliseconds: undefined where it never began, null where
// nobody can tell. Each attempt of it has a folder.
const scriptEnd = (logs, name) => Effect.gen(function* () {
  const all = (yield* tryPromise(() => readdir(logs).catch(optional))) ?? [];
  const ends = [];
  for (const folder of all.filter((folder) => folder.slice(0, folder.lastIndexOf("-")) === name)) {
    const { begun, ended } = yield* traceOf(join(logs, folder, name.startsWith("ci-") ? "ci.log" : "check.log"));
    if (begun) ends.push(ended ?? null);
  }
  return ends.includes(null) ? null : ends.length ? Math.max(...ends) : undefined;
});
// The same for the session or script `name` of the run `id`.
const endOf = (id, name) => Effect.gen(function* () {
  if (/^(?:ci-\d+|check-\d+-\d+)$/.test(name)) return yield* scriptEnd(ciLogs(id), name);
  const { steps } = yield* showRun(id);
  const { threadId } = steps.find((step) => step.name === name && step.kind === "agent") ?? {};
  if (!threadId) return undefined;
  // Somebody can have deleted a thread that its run had seen stop.
  const proof = proofOfStop(steps, name);
  const over = yield* proof ? Effect.catch(lastWordOf(threadId), () => Effect.succeed(proof)) : lastWordOf(threadId);
  return (yield* endOfSession(id, name, over)) + SOON;
});

// The checkout `place` that the run `self` takes over by the last word on it, with all uncommitted work there. A later change waits for whoever
// made it. `anyBranch`: where the run can go on from the branch of that word as well.
export const takenOver = (self, place, word, { anyBranch } = {}) => Effect.gen(function* () {
  const { run, at, writer } = word ?? {};
  // A script can outlive its run and still say when it ends. From here on nothing of that run is at work.
  yield* asLeft(self, privateDir(place.worktree));
  const end = writer && (yield* endOf(run, writer));
  const there = anyBranch ? { ...place, branch: undefined } : place;
  let found;
  if (at && end === undefined) found = yield* asLeftOn(self, there, at, "", run === self ? self : afterRun(run));
  else {
    found = yield* asLeft(self, onBranch(there));
    if (word) yield* afterCut(self, place.worktree, found, { run, at, end: end ?? null });
  }
  yield* noted(self, place, found);
  return found;
});
// The same where the run knows the state `at` itself. Somebody can have said that another one belongs to the run.
export const stillAsLeft = (self, place, at) => Effect.tap(asLeftOn(self, place, at), (now) => noted(self, place, now));
// The same after the run `child`, which `self` started and waited for. `before`: the checkout as that one got it, for a child that never
// began to work.
export const leftByChild = (self, child, place, before) => Effect.gen(function* () {
  const word = yield* lastWord(place.worktree, place.branch);
  return yield* takenOver(self, place, word && [self, child].includes(word.run) ? word : { run: child, at: before });
});

// Whether somebody put the work of `branch` into a stash after the last word on it, `time`. A recovery names it like this (`shelve` in
// program/places.mjs), and a stop can come before its own word.
export const stashName = (branch) => `left on ${branch}`;
const stashedSince = (worktree, branch, time = Infinity) => Effect.map(git(worktree, "stash", "list", "--format=%ct %gs"), (list) =>
  list.split("\n").some((line) => line.endsWith(`: ${stashName(branch)}`) && Number(line.split(" ")[0]) * 1000 + 999 >= time));
// The last word on the work of `branch` in `worktree`, where that left something uncommitted which no stash has; null for none. A loop of an
// earlier version kept it with its own position.
export const uncommittedBy = (worktree, branch) => Effect.gen(function* () {
  const word = (yield* lastWord(worktree, branch)) ?? (yield* earlierWord(worktree, branch));
  return word?.at?.dirty && !(yield* stashedSince(worktree, branch, word.time)) ? word : null;
});
const earlierWord = (worktree, branch) => Effect.gen(function* () {
  let last = null;
  for (const { key, value } of yield* T3.store.entries("review-loop/runs/", Schema.Unknown)) {
    if (value.worktree !== worktree || value.branch !== branch || !value.at) continue;
    const { at, writer } = value, run = key.split("/").at(-1);
    const { startedAt } = (yield* showRun(run)).run;
    if (!last || startedAt > last.startedAt) last = { run, at, writer, startedAt };
  }
  return last;
});
// For a run that takes over all uncommitted work in `worktree`, whoever made it: what the last word on the work of `branch` has and somebody has
// taken out since. `found`: the state of the worktree now. Gives `{ run, at, paths }`, null for nothing.
export const takenAway = (worktree, branch, found) => Effect.gen(function* () {
  const word = yield* uncommittedBy(worktree, branch);
  if (!word) return null;
  const { run, at, writer } = word;
  // Without a time nobody can tell what that session or script took out itself.
  const end = writer && (yield* Effect.catch(endOf(run, writer), () => Effect.succeed(undefined)));
  const paths = yield* vanished(worktree, found, at, end ?? undefined);
  return paths.length ? { run, at, paths } : null;
});
