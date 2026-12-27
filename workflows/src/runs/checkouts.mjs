// The last word on a checkout: how a session or a script of any run left it, for each branch that some work needed there. A run can end in any
// step, and somebody can change the checkout after that. So whoever goes on with that work compares the checkout with this word. T3 shows only
// the beginning of a long result, so the journal of a run can't give it.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { traceOf } from "../engine/exec.mjs";
import { ciLogs } from "../engine/files.mjs";
import { forPeople } from "../engine/secrets.mjs";
import { forPerson, resultIn, tryPromise, withAdvice } from "../engine/step.mjs";
import { bytesOf, optional, STATUS, textOf } from "../git/read.mjs";
import { commonAt } from "../git/registry.mjs";
import { git, Tree, tree, uncommitted, vanished } from "../git/tree.mjs";
import { partOf } from "../git/work.mjs";
import { afterCut, afterRun, asLeft, asLeftOn, onBranch, privateDir } from "./ownership.mjs";
import { endOfSession, lastWordOf, proofOfStop, showRun, SOON } from "./runs.mjs";
import { forgetWord, lastWord, noted, wordsOn } from "./words.mjs";

export { forgetWord, lastWord, noted } from "./words.mjs";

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
// The same after the run `child`, which `self` started and waited for. `before`: the checkout as that one got it (`lent`), for a child that
// never began to work.
export const leftByChild = (self, child, place, before) => Effect.gen(function* () {
  const word = yield* lastWord(place.worktree, place.branch);
  return yield* takenOver(self, place, word && [self, child].includes(word.run) ? word : { run: child, at: before });
});

// The stashes of the work of `branch` from after the last word on it, `time`. A recovery names them like this (`shelve` in program/places.mjs), and a
// stop can come before its own word.
export const stashName = (branch) => `left on ${branch}`;
const stashesSince = (cwd, branch, time = Infinity) => Effect.map(git(cwd, "stash", "list", "--format=%ct %H %P %gs"), (list) => list.split("\n")
  .filter((line) => line.endsWith(`: ${stashName(branch)}`)).map((line) => line.split(" "))
  .filter(([seconds]) => Number(seconds) * 1000 + 999 >= time)
  .map(([, commit, ...more]) => ({ commit, parents: more.slice(0, more.findIndex((word) => !/^[0-9a-f]{40,}$/.test(word))) })));
// The paths of the uncommitted work in the word `at` that are neither in the checkout, as `found`, nor in a commit on `branch` or in such a stash.
// `cwd`: a checkout of that repository. `end`: only what went away after that.
const isIn = (folders, path) => folders.some((at) => `${path}/`.startsWith(`${at.replace(/\/$/, "")}/`));
const lackingOf = (cwd, branch, { at, time, away = [] }, found, end) => Effect.gen(function* () {
  const paths = yield* vanished(cwd, found, at, branch, { time: end, stashes: yield* stashesSince(cwd, branch, time) });
  return paths.filter((path) => !isIn(away, path));
});
// The paths that Git gives in a status with this mark: "? " for a file it shows and nobody has added, "! " for what it ignores. A folder counts as one if
// a rule is about it. A name is without a credential, as in the state of a checkout (git/tree.mjs).
const marked = (worktree, mark, ...options) => Effect.map(tryPromise(() => bytesOf(worktree, [...STATUS, ...options, "--porcelain=v2", "-z"])), (said) =>
  textOf(said).split("\0").filter((row) => row.startsWith(mark)).map((row) => forPeople(row.slice(mark.length))));
const ignoredIn = (worktree) => marked(worktree, "! ", "--ignored=matching");
const union = (some = [], more = []) => [...new Set([...some, ...more])];
// What Git ignores in the checkout and shows once a stash has taken `current`, the uncommitted work there: a file with such a rule can be a part of that. No
// later stash may take these files, so this fails for a person while Git shows one.
export const ignoredBefore = (worktree, branch, current) => Effect.gen(function* () {
  const paths = uncommitted(current), { ignored = [] } = (yield* lastWord(worktree, branch)) ?? {};
  const untracked = (current.work ?? []).map(partOf).filter(({ letters }) => letters === "??").map(({ path }) => textOf(path));
  const shown = ignored.filter((at) => untracked.some((path) => isIn([at], path)));
  if (shown.length) return yield* Effect.fail(forPerson(withAdvice(forPeople(`Git ignored ${shown.join(", ")} in ${worktree}, and the rule for that has gone`),
    `Move that away, or give each of these a line in ${join(commonAt(worktree) ?? ".git", "info/exclude")}`)));
  return paths.some((path) => /(?:^|\/)\.gitignore$/.test(path)) ? union(ignored, yield* ignoredIn(worktree)) : ignored;
});
const CLEAN = { dirty: 0, work: undefined };
// Runs a check before a stash of `current`, the uncommitted work of `place`. Its error can ask a person to take something out, which then is no loss. The
// rule for what Git ignores there can go with that, also one of a commit.
export const askingAway = (id, place, current, check) => Effect.catch(check, (cause) => Effect.gen(function* () {
  if (cause?.forPerson) {
    const word = yield* lastWord(place.worktree, place.branch);
    const ignored = union(word?.ignored, yield* Effect.catch(ignoredIn(place.worktree), () => Effect.succeed([])));
    if (word || ignored.length) yield* noted(word?.run ?? id, place, word?.at ?? { ...current, ...CLEAN }, word?.writer, { ...(word?.time && { time: word.time }), away: union(word?.away, cause.away), ignored });
  }
  return yield* Effect.fail(cause);
}));
// The work of `place` is in a stash now, so nobody misses it there. What the stash has left and Git shows, Git ignored before.
export const stashed = (id, place) => Effect.gen(function* () {
  const word = yield* lastWord(place.worktree, place.branch);
  const { ignored = [] } = word ?? {};
  const left = word ? (yield* marked(place.worktree, "? ")).filter((path) => !isIn(ignored, path)) : [];
  yield* ignored.length || left.length ? noted(id, place, { ...word.at, ...CLEAN }, undefined, { ignored: union(ignored, left) }) : forgetWord(place.worktree, place.branch);
});
// The last word on the work of `branch` in `worktree`, where that left something uncommitted; null for none. A loop of an earlier version kept it
// with its own position.
const uncommittedBy = (worktree, branch) => Effect.gen(function* () {
  const word = (yield* lastWord(worktree, branch)) ?? (yield* earlierWord(worktree, branch));
  return word?.at?.dirty ? word : null;
});
// The words on the work of `branch` whose checkout has another branch now or has gone from its place, where a part of that work is missing. Each comes
// with that place, `cwd`, and the checkout `there`. `places`: all checkouts of these repositories, each with its Git folder `repo`, its `path`, and its
// `branch`.
export const strayed = (branch, places) => Effect.gen(function* () {
  const found = [];
  const words = new Map((yield* wordsOn(branch)).filter(([, { at }]) => at?.dirty));
  for (const { repo, path } of places) {
    const word = words.has(path) ? null : yield* uncommittedBy(path, branch);
    if (word) words.set(path, { ...word, repo });
  }
  for (const [cwd, word] of words) {
    const home = word.repo ?? places.find(({ path }) => path === cwd)?.repo;
    const own = places.filter(({ repo }) => repo === home);
    // Whoever takes over the work of the branch looks at the checkout that has it (`takenAway`).
    const on = own.find((place) => place.branch === branch);
    if (on?.path === cwd) continue;
    const { path } = on ?? own[0] ?? {};
    if (!path || (yield* lackingOf(path, branch, word, on ? yield* tree(path) : null)).length) found.push({ cwd, ...word, there: own.find((place) => place.path === cwd) });
  }
  return found;
});
const SHOWN = 8000; // characters of a result that `t3 workflow show` gives
const earlierWord = (worktree, branch) => Effect.gen(function* () {
  let last = null;
  for (const { key, value } of yield* T3.store.entries("review-loop/runs/", Schema.Unknown)) {
    if (value.worktree !== worktree || value.branch !== branch || !value.at) continue;
    const id = key.split("/").at(-1);
    const shown = yield* showRun(id);
    if (!last || shown.run.startedAt > last.run.startedAt) last = { id, value, ...shown };
  }
  if (!last) return null;
  const { id, run, steps, value: { at, writer } } = last;
  // A session can have ended after the last time that the loop kept its position. Its step has the checkout as that left it.
  const since = steps.slice(steps.findLastIndex(({ name, status }) => name.startsWith("keep-") && status === "completed") + 1);
  const left = since.findLast(({ name, status, result }) => name.endsWith("/left") && status === "completed" && result?.length <= SHOWN);
  return { run: id, at: left ? yield* resultIn(Tree, left) : at, ...(writer && { writer }), time: Date.parse(run.endedAt) };
});
// For a run that takes over all uncommitted work in `worktree`, whoever made it: what the last word on the work of `branch` has and somebody has
// taken out since. `found`: the state of the worktree now. Gives `{ run, at, paths }`, null for nothing.
export const takenAway = (worktree, branch, found) => Effect.gen(function* () {
  const word = yield* uncommittedBy(worktree, branch);
  if (!word) return null;
  const { run, at, writer } = word;
  // Without a time nobody can tell what that session or script took out itself.
  const end = writer && (yield* Effect.catch(endOf(run, writer), () => Effect.succeed(undefined)));
  const paths = yield* lackingOf(worktree, branch, word, found, end ?? undefined);
  return paths.length ? { run, at, paths } : null;
});
