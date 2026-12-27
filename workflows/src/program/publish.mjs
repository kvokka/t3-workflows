// A milestone is recoverable only once each accepted commit is on the program branch in its own origin.
import { exec } from "../engine/exec.mjs";
import { tryPromise, withAdvice } from "../engine/step.mjs";
import { git as look } from "../git/read.mjs";
import { commonOf, registering } from "../git/registry.mjs";
import { tipOf } from "../git/source.mjs";
import { git, hasBranch } from "../git/tree.mjs";
import { platformFirst, pushCommit } from "../github/pulls.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { ancestor, asLeft, claim, madeFor, onBranch, rebasing, verifyTree, wayBack, worktrees } from "../runs/ownership.mjs";
import { forward, worktreePath } from "../runs/worktrees.mjs";

// Fetch attempt tips together. Create missing local branches without moving existing ones.
export const recover = (path, names) =>
  Effect.gen(function* () {
    const tips = new Map();
    if (!names.length || (yield* exec("git", ["remote", "get-url", "origin"], path)).code !== 0) return tips;
    // A missing exact ref would fail the whole fetch. Prefix patterns allow missing attempts.
    // Trust only exact destinations reported by this fetch, including up-to-date refs.
    const refs = new Map(names.map((name) => [`refs/remotes/origin/${name}`, name]));
    // The owner may have rewritten a branch and pushed it by force. "+" takes its new tip into the tracking ref alone.
    const specs = [...refs].map(([ref, name]) => `+refs/heads/${name}*:${ref}*`);
    const fetched = yield* tryPromise(async () => look(path, ["fetch", "--porcelain", "--verbose", "--no-tags", "--no-prune", "--no-auto-maintenance",
      "--no-write-fetch-head", "--refmap=", "origin", ...specs], undefined, registering(await commonOf(path), { reads: true, hooks: true })));
    for (const line of fetched.trimEnd().split("\n")) {
      const [, sha, ref] = line.slice(2).split(" ");
      if (refs.has(ref)) tips.set(refs.get(ref), sha);
    }
    for (const [name, tip] of tips)
      if (!(yield* hasBranch(path, name))) yield* git(path, "branch", name, tip);
    return tips;
  });

const remoteTip = (path, branch) => tryPromise(() => tipOf(path, branch));

// A paused publication may find earlier pushes already on origin, even under newer commits.
// Push only the accepted SHA. A normal push refuses divergence and concurrent unrelated changes.
export const publishHeads = (run, branch, repos, places) =>
  Effect.gen(function* () {
    if (!repos.some((r) => r.repo === PLATFORM) || repos.some((r) => !/^[0-9a-f]{40}$/.test(r.head)))
      return yield* Effect.fail(new Error(`Cannot publish ${branch} without the accepted commits`));
    for (const { repo, path, head } of platformFirst(repos)) {
      const tip = yield* remoteTip(path, branch);
      if (!tip || !(yield* ancestor(path, head, tip))) {
        yield* onBranch({ project: path, worktree: places[repo], branch, clean: true }, head);
        yield* pushCommit(run, path, branch, head);
      }
    }
  });

// Only apply a validated plan. The local update must still find the ref it
// inspected, and the advertised commit can change while GitHub history is read.
export const syncProgram = (branch, self, { path, local, tip }) =>
  Effect.gen(function* () {
    if ((yield* remoteTip(path, branch)) !== tip)
      return yield* Effect.fail(new Error(`origin/${branch} changed during recovery in ${path}. Retry recovery.`));
    if (!local) yield* git(path, "branch", branch, tip);
    else yield* advance(path, branch, self, tip, local);
  });

// Never move a branch under another checkout or switch the owner's checkout.
const advance = (path, branch, self, tip, local) =>
  Effect.gen(function* () {
    const ref = `refs/heads/${branch}`;
    const all = yield* worktrees(path);
    const checkout = all.find((entry) => entry.branch === branch);
    const held = (at, advice) => Effect.fail(withAdvice(`${branch} can't go ahead to its commit on origin, since ${at} has it`, advice));
    if (!checkout) {
      // A rebase keeps the name of its branch aside, and the checkout has none meanwhile.
      // Git also lists one whose folder has gone.
      for (const { path: at } of all) if (yield* Effect.orElseSucceed(rebasing(at, branch), () => false)) return yield* held(at, yield* wayBack(at, [branch]));
      yield* git(path, "update-ref", ref, tip, local);
    } else {
      const cwd = yield* worktreePath(path, branch, true);
      yield* verifyTree(path, checkout.path);
      if (checkout.path !== cwd) return yield* held(checkout.path, `Switch that checkout to another branch, and ${cwd} back to ${branch} if that worktree is there`);
      yield* claim(cwd, { id: self });
      if (!(yield* madeFor(cwd, branch)))
        return yield* Effect.fail(new Error(`Cannot fast-forward ${branch} in ${path}: check its worktree`));
      const seen = yield* asLeft(self, onBranch({ worktree: cwd, branch, clean: true }, local));
      yield* forward(cwd, tip, { seen, id: self });
    }
  });

// Whether `ref` holds `head`. A new clone lacks a commit that no branch of its origin holds any more.
const holds = (cwd, head, ref) => Effect.flatMap(exec("git", ["cat-file", "-e", `${head}^{commit}`], cwd), (known) =>
  known.code ? Effect.succeed(false) : ancestor(cwd, head, ref));

export const verifyHeads = (branch, repos, projects) =>
  Effect.gen(function* () {
    for (const { repo, path, head } of repos) {
      const source = projects?.[repo];
      const tip = projects ? source?.tip : yield* remoteTip(path, branch);
      const cwd = source?.path ?? path;
      const local = source?.base ?? `refs/heads/${branch}`;
      if (!tip || !(yield* holds(cwd, head, tip)) || (local !== tip && !(yield* holds(cwd, head, local))))
        return yield* Effect.fail(new Error(`${repo}: ${head} must be reachable on both ${branch} and origin/${branch}`));
    }
  });
