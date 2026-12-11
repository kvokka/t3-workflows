import { homedir } from "node:os";
import { exec, git, tree } from "./shell.mjs";

// The place of a run: the thread's worktree or the project's checkout, its branch, and the base the work is reviewed
// from; `inherited` is what it takes over of the run it continues.
export const placeOf = (input, inherited) =>
  Effect.gen(function* () {
    let worktree = input.worktree ?? input.project;
    if (!input.worktree && input.thread) {
      const shown = yield* exec("t3", ["thread", "show", input.thread, "--json"], homedir());
      if (shown.code !== 0)
        return yield* Effect.fail(new Error(`t3 thread show ${input.thread}: ${shown.out.trim()}`));
      worktree = JSON.parse(shown.stdout).thread.worktreePath ?? input.project;
    }
    // The coders commit everything in the tree: the owner's uncommitted work stays out of their commits. An
    // epic's worktree holds only the epic's own work, which the first coder takes over.
    const { dirty } = yield* tree(worktree);
    if (dirty > 0 && !input.epic)
      return yield* Effect.fail(new Error(`${worktree} has ${dirty} uncommitted paths: commit or stash them first`));
    const branch = yield* git(worktree, "rev-parse", "--abbrev-ref", "HEAD");
    const base =
      input.base || !inherited
        ? yield* git(worktree, "rev-parse", "--verify", `${input.base ?? "HEAD"}^{commit}`)
        : inherited.base;
    return { base, branch, worktree };
  });
