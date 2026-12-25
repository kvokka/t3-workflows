// The checkout a person starts a review loop in: the check before the run and the first step of the run agree on it.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { git, records } from "../support/runtime.mjs";

const { placeOf } = await import("../../workflows/src/loop/setup.mjs");
const { loopBranchIn } = await import("../../workflows/src/project/checkout.mjs");
beforeEach(() => records.clear());

// What the run and the check say of a loop in `worktree`: its branch, or why it can't start.
const said = async (project, worktree, base) => {
  const word = (promise) => promise.then((branch) => ({ branch }), ({ message }) => ({ message }));
  const run = await word(placeOf({ project, worktree, base }, null, "loop").run().then(({ branch }) => branch));
  return { run, check: await word(loopBranchIn(project, worktree, base ?? "HEAD")) };
};
const setup = (t) => {
  const { dir, repo, cleanup } = sandbox("checkout");
  t.after(cleanup);
  const shop = repo("shop", { files: { "price.txt": "1" } });
  const feature = join(dir, "feature");
  git(shop, "worktree", "add", "-qb", "feature", feature);
  return { dir, repo, shop, feature };
};

test("a clean checkout on a branch takes a loop, in the main folder and in a worktree", async (t) => {
  const { shop, feature } = setup(t);
  assert.deepEqual(await said(shop, shop), { run: { branch: "main" }, check: { branch: "main" } });
  git(feature, "commit", "-qm", "later", "--allow-empty");
  assert.deepEqual(await said(shop, feature, "main"), { run: { branch: "feature" }, check: { branch: "feature" } });
});

test("a detached HEAD, an edit, an untracked file and a base outside the branch are refused with the same words by both", async (t) => {
  const { shop, feature } = setup(t);
  const refused = async (message, base) => {
    const { run, check } = await said(shop, feature, base);
    assert.match(run.message, message);
    assert.deepEqual(check, run);
  };
  git(feature, "switch", "-q", "--detach");
  await refused(/feature has a detached HEAD: check out the working branch first$/);
  git(feature, "switch", "-q", "feature");
  writeFileSync(join(feature, "price.txt"), "2");
  await refused(/feature has 1 uncommitted paths: commit or stash them first$/);
  git(feature, "restore", ".");
  // A person can hide untracked files from `git status`. They would still get in the way of the loop.
  git(feature, "config", "status.showUntrackedFiles", "no");
  writeFileSync(join(feature, "draft"), "");
  await refused(/feature has 1 uncommitted paths/);
  rmSync(join(feature, "draft"));
  git(shop, "commit", "-qm", "elsewhere", "--allow-empty");
  await refused(/HEAD \w+ in .*feature does not descend from \w+$/, "main");
});

test("a checkout of another repository is no place for a loop of this one", async (t) => {
  const { repo, shop } = setup(t);
  const { run, check } = await said(shop, repo("api"));
  for (const { message } of [run, check]) assert.match(message, /api is not a worktree of .*shop$/);
});
