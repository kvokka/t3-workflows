// The last word on a checkout: how a session or a script of any run left it. A run can end in any step, and somebody can change the checkout
// after that. So whoever takes it over compares it with this word. T3 shows only the beginning of a long result, so the journal of a run
// can't give it.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { traceOf } from "../engine/exec.mjs";
import { ciLogs } from "../engine/files.mjs";
import { tryPromise } from "../engine/step.mjs";
import { optional } from "../git/read.mjs";
import { Tree, vanished } from "../git/tree.mjs";
import { afterCut, afterRun, asLeft, asLeftOn, onBranch, privateDir } from "./ownership.mjs";
import { endOfSession, lastWordOf, proofOfStop, showRun, SOON } from "./runs.mjs";

// `run`: whose word it is. `at`: the state it knew last. `writer`: its session or script that has had the checkout since then.
const Word = Schema.Struct({ run: Schema.String, at: Schema.optional(Tree), writer: Schema.optional(Schema.String) });
const wordOf = (worktree) => T3.store.entry(`checkouts${worktree}`, Word);
export const lastWord = (worktree) => Effect.map(wordOf(worktree).get, Option.getOrNull);
export const forgetWord = (worktree) => wordOf(worktree).delete;
// The run `id` found the checkout at `at`: right after a session or a script of its own, or before the one named `writer` begins there. It says so
// at once, since somebody can cancel it before its next step.
export const noted = (id, worktree, { head, branch, dirty, work }, writer) =>
  wordOf(worktree).set({ run: id, at: { head, branch, dirty, ...(work && { work }) }, ...(writer && { writer }) });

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
// made it. `place.branch`: where the run needs it, left out for any.
export const takenOver = (self, place, { run, at, writer }) => Effect.gen(function* () {
  // A script can outlive its run and still say when it ends. From here on nothing of that run is at work.
  yield* asLeft(self, privateDir(place.worktree));
  const end = writer && (yield* endOf(run, writer));
  let found;
  if (at && end === undefined) found = yield* asLeftOn(self, place, at, "", run === self ? self : afterRun(run));
  else {
    found = yield* asLeft(self, onBranch(place));
    yield* afterCut(self, place.worktree, found, { run, at, end: end ?? null });
  }
  yield* noted(self, place.worktree, found);
  return found;
});
// The same after the run `child`, which `self` started and waited for. `before`: the checkout as that one got it, for a child that never
// began to work.
export const leftByChild = (self, child, place, before) => Effect.gen(function* () {
  const word = yield* lastWord(place.worktree);
  return yield* takenOver(self, place, word && [self, child].includes(word.run) ? word : { run: child, at: before });
});
// For a run that takes over all uncommitted work in `worktree`, whoever made it: what the last word has and somebody has taken out since. `found`:
// the state of the worktree now. Gives `{ run, at, paths }`, null for nothing.
export const takenAway = (worktree, found) => Effect.gen(function* () {
  const { run, at, writer } = (yield* lastWord(worktree)) ?? {};
  if (!at?.dirty) return null;
  // Without a time nobody can tell what that session or script took out itself.
  const end = writer && (yield* Effect.catch(endOf(run, writer), () => Effect.succeed(undefined)));
  const paths = yield* vanished(worktree, found, at, end ?? undefined);
  return paths.length ? { run, at, paths } : null;
});
