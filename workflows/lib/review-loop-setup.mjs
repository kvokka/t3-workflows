import { homedir } from "node:os";
import { canonical, claim, onBranch, verifyTree, worktrees } from "./ownership.mjs";
import { mapAt } from "./project.mjs";
import { LOOP, exec, git } from "./shell.mjs";

// A standalone member pins its checks to the selected map, even if the root checkout moves.
const sharedRoot = ({ root, head }, project) => Effect.gen(function* () {
  root = yield* canonical(root);
  if ((yield* worktrees(root))[0].path !== root) return yield* Effect.fail(new Error(`Use the main checkout of ${root}`));
  const { repos, commit } = yield* Effect.tryPromise({ try: () => mapAt(root, true, head), catch: (cause) => cause });
  if (commit !== head) return yield* Effect.fail(new Error("shared.head must be the full root commit SHA"));
  for (const [name, repo] of Object.entries(repos))
    if (name !== "root" && (yield* canonical(repo.path)) === project) return { root, head };
  return yield* Effect.fail(new Error(`${project} is not a member of ${root} at ${head}`));
});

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
    if (!(yield* worktrees(project)).some((entry) => entry.path === worktree))
      return yield* Effect.fail(new Error(`${worktree} is not registered in ${project}`));
    const parent = input.waited?.run;
    yield* claim(worktree, { id, parent, workflow: LOOP, key: input.waited?.key });
    const branch = yield* git(worktree, "branch", "--show-current");
    if (!branch) return yield* Effect.fail(new Error(`${worktree} has a detached HEAD: check out the working branch first`));
    if (inherited && (inherited.common !== common || inherited.worktree !== worktree || inherited.branch !== branch))
      return yield* Effect.fail(new Error(`Continue in ${inherited.worktree} on ${inherited.branch} in the original repository`));
    // Only a verified handoff from the epic can include unfinished seam work.
    const seam = parent && input.epic && parent.slice(0, 8) === input.epic.id && branch === `epic/${input.epic.id}`;
    if (parent && input.epic && !seam) return yield* Effect.fail(new Error(`Expected the worktree of epic/${input.epic.id}`));
    if (parent && !input.epic && input.branch !== branch)
      return yield* Effect.fail(new Error(`Expected ${input.branch ?? "a program build branch"} in ${worktree}, found ${branch}`));
    const base = yield* git(worktree, "rev-parse", "--verify", "--end-of-options", `${input.base ?? inherited?.base ?? "HEAD"}^{commit}`);
    const { dirty, head } = yield* onBranch({ worktree, branch, base });
    if (dirty && !seam)
      return yield* Effect.fail(new Error(`${worktree} has ${dirty} uncommitted paths: commit or stash them first`));
    // A stand repair can advance the review base. It cannot erase the original ancestry check.
    if (inherited && inherited.base !== base) yield* onBranch({ worktree, branch, base: inherited.base }, head);
    const shared = input.shared ?? inherited?.shared;
    if (shared && (input.epic || input.waited)) return yield* Effect.fail(new Error("shared is a standalone input only"));
    return { base, branch, worktree, common, project, ...(shared && { shared: yield* sharedRoot(shared, project) }) };
  });
