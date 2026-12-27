// A milestone that changes a submodule: the folder of that goes along with each branch, on the way home and into a merge.
import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../support/runtime.mjs";
import { PROGRAM, stand, UP } from "../support/stand.mjs";

const { tree } = await import("../../workflows/src/git/tree.mjs");
const { forward, switchTo } = await import("../../workflows/src/runs/worktrees.mjs");
const commit = (path, text) => {
  writeFileSync(join(path, "work"), text);
  git(path, "add", ".");
  git(path, "commit", "-qm", `feat: ${text}`);
};
// `change`: what the milestone makes of the submodule. `after`: the text there once it is merged.
for (const [what, change, after] of [
  ["moves a submodule", (s, own) => { commit(own, "two"); s.git("add", "part"); }, "two"],
  ["removes a submodule", (s) => s.git("rm", "-q", "part"), undefined],
]) for (const choice of ["merge", "drop"]) test(`a milestone that ${what} goes ${choice === "merge" ? "into a merge" : "home after a drop"} without a question`, async (t) => {
  const s = stand(t);
  s.part = join(s.dir, "o/part");
  const own = join(s.root, "part");
  git(s.dir, "init", "-q", s.part);
  commit(s.part, "one");
  s.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", s.part, "part");
  s.git("commit", "-qm", "feat: add the part");
  const at = s.milestone(1, {}, UP);
  change(s, own);
  s.git("commit", "-qm", "feat: change the part");
  at.stored.repos[0].head = s.git("rev-parse", "HEAD");
  if (choice === "drop") at.stored.disposition = "failed";
  s.restart();
  assert.equal((await s.settle(at, await s.check(at), () => "drop")).choice, choice);
  assert.deepEqual([s.git("branch", "--show-current"), s.git("status", "--porcelain")], [PROGRAM, ""]);
  // Git makes an empty folder for one that comes back.
  const text = choice === "merge" ? after : after && "one";
  assert.equal(existsSync(join(own, "work")) ? readFileSync(join(own, "work"), "utf8") : undefined, text);
  assert.equal(s.git("rev-parse", PROGRAM) === at.stored.repos[0].head, choice === "merge");
});

test("a milestone that adds a submodule goes into a merge without a question, and home after a drop once its folder has moved away", async (t) => {
  for (const choice of ["merge", "drop"]) {
    const s = stand(t);
    s.part = join(s.dir, "o/part");
    git(s.dir, "init", "-q", s.part);
    commit(s.part, "one");
    const at = s.milestone(1, {}, UP);
    s.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", s.part, "part");
    s.git("commit", "-qm", "feat: add the part");
    at.stored.repos[0].head = s.git("rev-parse", "HEAD");
    if (choice === "drop") at.stored.disposition = "failed";
    const go = async () => (s.restart(), (await s.settle(at, await s.check(at), () => "drop")).choice);
    if (choice === "drop") {
      // Git leaves the folder where the other branch has nothing.
      await assert.rejects(go(), /found program\/p .*with 1 uncommitted paths\. Move your work away, then resume the run/);
      renameSync(join(s.root, "part"), join(s.dir, "part-away"));
    }
    assert.equal(await go(), choice);
    assert.deepEqual([s.git("branch", "--show-current"), s.git("status", "--porcelain"), existsSync(join(s.root, "part/work"))], [PROGRAM, "", choice === "merge"]);
  }
});

for (const there of [true, false]) test(`in a linked worktree a submodule ${there ? "goes along with its branch and its own submodules" : "that nobody has fetched there stays empty"}`, async (t) => {
  const s = stand(t);
  const fetch = (path, ...args) => git(path, "-c", "protocol.file.allow=always", "submodule", ...args);
  const [part, deep, linked] = ["o/part", "o/deep", "linked"].map((name) => join(s.dir, name));
  for (const path of [part, deep]) git(s.dir, "init", "-q", path), commit(path, "one");
  fetch(part, "add", "-q", deep, "deep");
  git(part, "commit", "-qm", "feat: deep");
  fetch(s.root, "add", "-q", part, "part");
  fetch(s.root, "update", "-q", "--init", "--recursive");
  s.git("commit", "-qm", "feat: part");
  s.git("branch", "other");
  s.git("worktree", "add", "-q", linked, "other");
  if (there) fetch(linked, "update", "-q", "--init", "--recursive");
  commit(join(s.root, "part"), "two");
  s.git("commit", "-qam", "feat: move the part");
  s.git("branch", "ahead");
  if (there) git(join(linked, "part"), "fetch", "-q", join(s.root, "part"), "HEAD");
  const text = () => existsSync(join(linked, "part/work")) ? readFileSync(join(linked, "part/work"), "utf8") : undefined;
  assert.equal((await switchTo(linked, "ahead", "other").run()).dirty, 0);
  assert.equal(text(), there ? "two" : undefined);
  assert.equal((await switchTo(linked, "other", "ahead").run()).dirty, 0);
  assert.equal(text(), there ? "one" : undefined);
  await forward(linked, "ahead", { seen: await tree(linked).run(), id: "run" }).run();
  assert.deepEqual([text(), git(linked, "status", "--porcelain"), git(linked, "rev-parse", "other")], [there ? "two" : undefined, "", git(linked, "rev-parse", "ahead")]);
});
