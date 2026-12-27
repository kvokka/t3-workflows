// A milestone that changes a submodule: the folder of that goes along with each branch, on the way home and into a merge.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../support/runtime.mjs";
import { PROGRAM, stand, UP } from "../support/stand.mjs";

const { tree } = await import("../../workflows/src/git/tree.mjs");
const { forward } = await import("../../workflows/src/runs/worktrees.mjs");
const commit = (path, text) => {
  writeFileSync(join(path, "work"), text);
  git(path, "add", ".");
  git(path, "commit", "-qm", `feat: ${text}`);
};
// `before`: what the program's branch has of the submodule. `change`: what the milestone makes of that. `after`: the text there once it is merged.
for (const [what, before, change, after] of [
  ["moves a submodule", true, (s, own) => { commit(own, "two"); s.git("add", "part"); }, "two"],
  ["adds a submodule", false, (s) => s.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", s.part, "part"), "one"],
  ["removes a submodule", true, (s) => s.git("rm", "-q", "part"), undefined],
]) for (const choice of ["merge", "drop"]) test(`a milestone that ${what} goes ${choice === "merge" ? "into a merge" : "home after a drop"} without a question`, async (t) => {
  const s = stand(t);
  s.part = join(s.dir, "o/part");
  const own = join(s.root, "part");
  git(s.dir, "init", "-q", s.part);
  commit(s.part, "one");
  if (before) {
    s.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", s.part, "part");
    s.git("commit", "-qm", "feat: add the part");
  }
  const at = s.milestone(1, {}, UP);
  change(s, own);
  s.git("commit", "-qm", "feat: change the part");
  at.stored.repos[0].head = s.git("rev-parse", "HEAD");
  if (choice === "drop") at.stored.disposition = "failed";
  s.restart();
  assert.equal((await s.settle(at, await s.check(at), () => "drop")).choice, choice);
  assert.deepEqual([s.git("branch", "--show-current"), s.git("status", "--porcelain")], [PROGRAM, ""]);
  const text = choice === "merge" ? after : before ? "one" : undefined;
  assert.equal(existsSync(join(own, "work")) ? readFileSync(join(own, "work"), "utf8") : undefined, text);
  assert.equal(s.git("rev-parse", PROGRAM) === at.stored.repos[0].head, choice === "merge");
});

test("a branch moves ahead alone, and one that has gone another way stays where it is", async (t) => {
  const s = stand(t);
  const start = s.git("rev-parse", "HEAD");
  s.git("commit", "-q", "--allow-empty", "-m", "feat: ahead");
  const ahead = s.git("rev-parse", "HEAD");
  s.git("reset", "-q", "--hard", start);
  s.git("commit", "-q", "--allow-empty", "-m", "feat: another way");
  const other = s.git("rev-parse", "HEAD");
  const go = async () => forward(s.root, PROGRAM, ahead, { seen: await tree(s.root).run(), id: "run" }).run();
  await assert.rejects(go(), /program\/p in \S+ at \w+ can't move ahead to \w+/);
  assert.equal(s.git("rev-parse", PROGRAM), other);
  s.git("reset", "-q", "--hard", start);
  await go();
  assert.equal(s.git("rev-parse", PROGRAM), ahead);
});
