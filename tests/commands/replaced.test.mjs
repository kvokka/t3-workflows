// A resume of an ended epic where somebody has put another checkout in the place of the epic's, and what others keep in Git's folder of a checkout.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { apiRepo, at, command, did, home, made, on, removeFiles, root, run, save, scene, stage } from "../support/commands.mjs";
import { commands, git, records } from "../support/runtime.mjs";

after(removeFiles);
const { workingCopy } = await import("../../workflows/src/engine/scratch.mjs");
const { worktreeOf } = await import("../../workflows/src/runs/worktrees.mjs");
const feature = () => at(made("Feature", false), [made("<!-- t3 epic e1 started e1 -->")]);
const played = commands.on;

// An ended epic with an uncommitted file in its own worktree of `api`, whose path this gives.
// The repositories hold nothing of another test.
const left = async () => {
  rmSync(join(home, ".t3/worktrees"), { recursive: true, force: true });
  for (const path of [root, apiRepo]) {
    for (const [, tree] of [...git(path, "worktree", "list", "--porcelain").matchAll(/^worktree (.+)$/gm)].slice(1)) git(path, "worktree", "remove", "--force", "--force", tree);
    if (git(path, "branch", "--list", "epic/e1")) git(path, "branch", "-qD", "epic/e1");
    git(path, "stash", "clear");
  }
  scene(feature(), [run("epic", "e1", { endedAt: "then" })]);
  const { path } = await worktreeOf(apiRepo, "epic/e1", git(apiRepo, "rev-parse", "HEAD"), undefined, { id: "e1" }).run();
  writeFileSync(join(path, "open"), "work");
  stage.issue.comments.nodes.push(await save("epic", "e1", { push: false, task: "private task" }));
  return path;
};

for (const [when, is] of [["before the first look at it", (file, args) => file === "git" && args.includes("--porcelain=v2")], ["while the stash waits for its turn", (file, args) => file === "sh" && args.includes("push")]])
  test(`a checkout that takes the place of an epic's worktree ${when} of a resume keeps its file, and no repository gets a stash`, async (t) => {
    const path = await left(), aside = join(home, `aside-${when.length}`);
    // Another clone, on a branch of that name with a file of that name and text.
    const theirs = join(home, `theirs-${when.length}`), tree = `${theirs}-tree`;
    git(home, "clone", "-q", apiRepo, theirs);
    git(theirs, "worktree", "add", "-q", "-b", "epic/e1", tree, git(path, "rev-parse", "HEAD"));
    writeFileSync(join(tree, "open"), "work");
    let looks = 0;
    commands.on = (file, args, options) => {
      if (options?.cwd === path && is(file, args) && !looks++) {
        git(apiRepo, "worktree", "move", path, aside);
        git(theirs, "worktree", "move", tree, path);
      }
      return played(file, args, options);
    };
    t.after(() => { commands.on = played; });
    await assert.rejects(on("/t3 resume"), /was not created by epic\/e1, so nothing in it changes|Another worktree took the place of \S+ while a command waited for its turn/);
    assert.ok(looks);
    assert.deepEqual([git(apiRepo, "stash", "list"), git(theirs, "stash", "list"), did()], ["", "", ["seen"]]);
    assert.deepEqual([path, aside].map((at) => readFileSync(join(at, "open"), "utf8")), ["work", "work"]);
    git(theirs, "worktree", "move", path, tree);
    git(apiRepo, "worktree", "move", aside, path);
    await on("/t3 resume");
    assert.deepEqual([git(apiRepo, "stash", "list", "--format=%gs"), git(theirs, "stash", "list")], ["On epic/e1: left on epic/e1", ""]);
  });

test("a resume looks at a checkout that somebody had lent and leaves what they keep in Git's folder of it", async () => {
  await left();
  const lent = join(home, "lent");
  git(root, "worktree", "add", "-q", "-b", "epic/e1", lent);
  writeFileSync(join(lent, "draft"), "work");
  const own = join(git(lent, "rev-parse", "--absolute-git-dir"), "t3-stash");
  mkdirSync(own);
  writeFileSync(join(own, "mine"), "personal");
  await assert.rejects(on("/t3 resume"), /Uncommitted changes in \S+lent on epic\/e1/);
  assert.equal(readFileSync(join(own, "mine"), "utf8"), "personal");
});

test("the end of a command takes the copies that a stop of the server left in Git's folder of a checkout, and nothing of others there", async () => {
  const path = await left(), own = git(path, "rev-parse", "--absolute-git-dir");
  const cut = await workingCopy("run", "t3-stash", own).run();
  writeFileSync(join(cut, "index"), "copy");
  mkdirSync(join(own, "t3-stash-mine"));
  await command.onEnd({}, { id: "run", outcome: "completed" }).run();
  assert.deepEqual(readdirSync(own).filter((name) => name.startsWith("t3-stash")), ["t3-stash-mine"]);
  assert.deepEqual([...records.keys()].filter((key) => key.startsWith("scratch/")), []);
});
