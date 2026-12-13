import { homedir } from "node:os";
import { canonical, claim, verifyTree } from "./ownership.mjs";
import { LOOP, exec, git, tree } from "./shell.mjs";

export const placeOf = (input, inherited, id) =>
  Effect.gen(function* () {
    let path = input.worktree ?? input.project;
    if (!input.worktree && input.thread) {
      const shown = yield* exec("t3", ["thread", "show", input.thread, "--json"], homedir());
      if (shown.code !== 0)
        return yield* Effect.fail(new Error(`t3 thread show ${input.thread}: ${shown.out.trim()}`));
      path = JSON.parse(shown.stdout).thread.worktreePath ?? input.project;
    }
    const project = yield* canonical(input.project);
    const worktree = yield* canonical(path);
    const common = yield* verifyTree(project, worktree);
    const listed = yield* git(project, "worktree", "list", "--porcelain", "-z");
    if (!listed.split("\0\0").some((entry) => entry.startsWith(`worktree ${worktree}\0`)))
      return yield* Effect.fail(new Error(`${worktree} is not registered in ${project}`));
    const parent = input.waited?.run;
    yield* claim(worktree, { id, parent, workflow: LOOP, key: input.waited?.key });
    const branch = yield* git(worktree, "branch", "--show-current");
    if (!branch) return yield* Effect.fail(new Error(`${worktree} has a detached HEAD: check out the working branch first`));
    if (inherited && (inherited.common !== common || inherited.worktree !== worktree || inherited.branch !== branch))
      return yield* Effect.fail(new Error(`Continue in ${inherited.worktree} on ${inherited.branch} in the original repository`));
    const { dirty } = yield* tree(worktree);
    // Only a verified handoff from the epic can include unfinished seam work.
    const seam = parent && input.epic && parent.slice(0, 8) === input.epic.id && branch === `epic/${input.epic.id}`;
    if (parent && input.epic && !seam) return yield* Effect.fail(new Error(`Expected the worktree of epic/${input.epic.id}`));
    if (dirty && !seam)
      return yield* Effect.fail(new Error(`${worktree} has ${dirty} uncommitted paths: commit or stash them first`));
    const base = yield* git(worktree, "rev-parse", "--verify", "--end-of-options", `${input.base ?? inherited?.base ?? "HEAD"}^{commit}`);
    // A stand repair can advance the review base. It cannot erase the original ancestry check.
    for (const ancestor of new Set([inherited?.base ?? base, base]))
      if ((yield* exec("git", ["merge-base", "--is-ancestor", ancestor, "HEAD"], worktree)).code !== 0)
        return yield* Effect.fail(new Error(`HEAD in ${worktree} does not descend from ${ancestor}`));
    return { base, branch, worktree, common, project };
  });
