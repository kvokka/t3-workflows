// The records of the last word on a checkout (checkouts.mjs), one for each branch that some work needs there.
import { forPeople } from "../engine/secrets.mjs";
import { tryPromise } from "../engine/step.mjs";
import { bytesOf, STATUS, textOf } from "../git/read.mjs";
import { commonAt } from "../git/registry.mjs";
import { Tree } from "../git/tree.mjs";

// `run`: whose word it is. `repo`: the Git folder of the repository. `at`: the state it knew last. `writer`: its session or script that has had the
// checkout since then. `time`: of this word, in milliseconds. `away`: what a check has told a person to take out of that work. `ignored`: what Git
// ignored there before a stash took a rule for that.
const Paths = Schema.optional(Schema.Array(Schema.String));
const word = { run: Schema.String, repo: Schema.optional(Schema.String), at: Schema.optional(Tree), writer: Schema.optional(Schema.String), time: Schema.optional(Schema.Number), away: Paths, ignored: Paths };
// Somebody can put a checkout of another repository, with a branch of that name, in the place of the one it is about, and return the first one later. So each
// repository has a word of its own. `others`: those of the other ones, which the newest word leaves alone.
const Words = Schema.Struct({ ...word, others: Schema.optional(Schema.Array(Schema.Struct(word))) });
const wordsAt = (worktree, branch) => T3.store.entry(`checkouts/${encodeURIComponent(branch)}${worktree}`, Words);
const apart = (record) => {
  if (!record) return [];
  const { others = [], ...newest } = record;
  return [newest, ...others];
};
const together = ([newest, ...others]) => newest && { ...newest, ...(others.length && { others }) };
// The one about the repository `repo`. An earlier version could leave that out, and without a checkout there the newest one counts.
const about = (words, repo) => words.find((one) => one.repo === repo) ?? words.find((one) => !one.repo || !repo);
// `known`: the folder of the repository, `common`, or `project`, a checkout of it, where the caller knows one. Somebody can have put another checkout there
// since it looked.
const repoOf = (worktree, { common, project } = {}) => common ?? (project && commonAt(project)) ?? commonAt(worktree);
export const lastWord = (worktree, branch, known) => Effect.map(wordsAt(worktree, branch).get, (entry) => about(apart(Option.getOrNull(entry)), repoOf(worktree, known)) ?? null);
export const forgetWord = (worktree, branch, known) => Effect.asVoid(wordsAt(worktree, branch).update((entry) => {
  const words = apart(Option.getOrNull(entry)), gone = about(words, repoOf(worktree, known));
  return together(words.filter((one) => one !== gone));
}));
// The run `id`, whose work needs `branch` in `worktree`, found that at `at`: right after a session or a script of its own, or before the one named
// `writer` begins there. It says so at once, since somebody can cancel it before its next step.
export const noted = (id, { worktree, branch, ...known }, { head, branch: on, dirty, work }, writer, more) =>
  Effect.asVoid(wordsAt(worktree, branch ?? on).update((entry) => {
    const repo = repoOf(worktree, known), words = apart(Option.getOrNull(entry)), old = about(words, repo);
    return together([{ run: id, ...(repo && { repo }), at: { head, branch: on, dirty, ...(work && { work }) }, ...(writer && { writer }), time: Date.now(), ...more }, ...words.filter((one) => one !== old)]);
  }));
// The paths that Git gives in a status with this mark: "? " for a file it shows and nobody has added, "! " for what it ignores. A folder counts as one if
// a rule is about it. A name is without a credential, as in the state of a checkout (git/tree.mjs).
export const marked = (worktree, mark, ...options) => Effect.map(tryPromise(() => bytesOf(worktree, [...STATUS, ...options, "--porcelain=v2", "-z"])), (said) =>
  textOf(said).split("\0").filter((row) => row.startsWith(mark)).map((row) => forPeople(row.slice(mark.length))));
export const ignoredIn = (worktree) => marked(worktree, "! ", "--ignored=matching");
export const union = (some = [], more = []) => [...new Set([...some, ...more])];
// What Git ignores there now joins the last word, before a person takes back something that brought a rule for it.
export const keepIgnored = (worktree, branch) => Effect.gen(function* () {
  const word = yield* lastWord(worktree, branch);
  if (!word?.at) return;
  const { run, at, writer, time, away, ignored } = word;
  const now = yield* Effect.orElseSucceed(ignoredIn(worktree), () => []);
  yield* noted(run, { worktree, branch }, at, writer, { ...(time && { time }), ...(away && { away }), ignored: union(ignored, now) });
});
// All of them on the work of `branch`, as `[worktree, word]`.
export const wordsOn = (branch) => {
  const prefix = `checkouts/${encodeURIComponent(branch)}`;
  return Effect.map(T3.store.entries(`${prefix}/`, Words), (all) => all.flatMap(({ key, value }) => apart(value).map((one) => [key.slice(prefix.length), one])));
};
