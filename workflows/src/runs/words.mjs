// The records of the last word on a checkout (checkouts.mjs), one for each branch that some work needs there.
import { commonAt } from "../git/registry.mjs";
import { Tree } from "../git/tree.mjs";

// `run`: whose word it is. `repo`: the Git folder of the repository. `at`: the state it knew last. `writer`: its session or script that has had the
// checkout since then. `time`: of this word, in milliseconds. `away`: what a check has told a person to take out of that work. `ignored`: what Git
// ignored there before a stash took a rule for that.
const Paths = Schema.optional(Schema.Array(Schema.String));
const Word = Schema.Struct({ run: Schema.String, repo: Schema.optional(Schema.String), at: Schema.optional(Tree), writer: Schema.optional(Schema.String), time: Schema.optional(Schema.Number), away: Paths, ignored: Paths });
const wordOf = (worktree, branch) => T3.store.entry(`checkouts/${encodeURIComponent(branch)}${worktree}`, Word);
// Somebody can have put a checkout of another repository in the place of the one it is about.
export const lastWord = (worktree, branch) => Effect.map(wordOf(worktree, branch).get, (entry) => {
  const word = Option.getOrNull(entry);
  return word?.repo && (commonAt(worktree) ?? word.repo) !== word.repo ? null : word;
});
export const forgetWord = (worktree, branch) => wordOf(worktree, branch).delete;
// The run `id`, whose work needs `branch` in `worktree`, found that at `at`: right after a session or a script of its own, or before the one named
// `writer` begins there. It says so at once, since somebody can cancel it before its next step.
export const noted = (id, { worktree, branch }, { head, branch: on, dirty, work }, writer, ignored) =>
  Effect.gen(function* () {
    const repo = commonAt(worktree);
    return yield* wordOf(worktree, branch ?? on).set({ run: id, ...(repo && { repo }), at: { head, branch: on, dirty, ...(work && { work }) }, ...(writer && { writer }), time: Date.now(), ...(ignored?.length && { ignored }) });
  });
// Runs a check before a stash of the work of `branch` in `worktree`. Its error can ask a person to take something out, which then is no loss. The rule
// for what Git ignores there, `ignored`, can go with that.
export const askingAway = (worktree, branch, ignored, check) => Effect.catch(check, (cause) => Effect.gen(function* () {
  const word = cause?.away?.length ? yield* lastWord(worktree, branch) : null;
  if (word) yield* wordOf(worktree, branch).set({ ...word, away: [...new Set([...(word.away ?? []), ...cause.away])], ...(ignored.length && { ignored }) });
  return yield* Effect.fail(cause);
}));
// All of them on the work of `branch`, as `[worktree, word]`.
export const wordsOn = (branch) => {
  const prefix = `checkouts/${encodeURIComponent(branch)}`;
  return Effect.map(T3.store.entries(`${prefix}/`, Word), (all) => all.map(({ key, value }) => [key.slice(prefix.length), value]));
};
