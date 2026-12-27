// A recovery where somebody has put another checkout in the place of the program's: nothing there changes, and nothing goes into a stash.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { provenTo, sandbox } from "../support/repos.mjs";
import { commands, git, records } from "../support/runtime.mjs";

const { tree } = await import("../../workflows/src/git/tree.mjs");
const { home } = await import("../../workflows/src/program/places.mjs");
const { forward } = await import("../../workflows/src/runs/worktrees.mjs");
const { dir, repo, cleanup } = sandbox("replaced");
after(cleanup);
const program = "program/p", build = "epic/11111111";

// Two repositories, each with a worktree on the branch of a build. The program made the one of `own`, and the person that of `other`. `swap()` gives the
// place of the first to the second, and `back()` returns it.
let made = 0;
const two = () => {
  records.clear();
  const n = ++made, aside = join(dir, `aside-${n}`);
  const [own, other] = ["own", "other"].map((name) => {
    const path = repo(`${name}-${n}`, { files: { f: "base" } }), tree = join(dir, `${name}-tree-${n}`);
    git(path, "branch", program);
    git(path, "worktree", "add", "-q", "-b", build, tree);
    return { path, tree };
  });
  const place = own.tree;
  provenTo(place, program);
  writeFileSync(join(other.tree, "mine"), "personal");
  git(other.tree, "add", "--intent-to-add", "mine");
  return {
    own: own.path, other: other.path, place, aside,
    swap: () => { git(own.path, "worktree", "move", place, aside); git(other.path, "worktree", "move", other.tree, place); },
    back: () => { git(other.path, "worktree", "move", place, other.tree); git(own.path, "worktree", "move", aside, place); },
  };
};
// `act()` right before the first command that `is` one.
const before = (is, act) => {
  commands.on = (file, args) => {
    if (!is(file, args)) return;
    commands.on = null;
    act();
  };
};
const [look, stash] = [(file, args) => file === "git" && args.includes("--porcelain=v2"), (file, args) => file === "sh" && args.includes("stash") && args.includes("push")];

for (const [when, is, draft] of [["before the first look at it", look, false], ["before the first look at one with work", look, true], ["while the stash waits for its turn", stash, true]])
  test(`a checkout that takes the place of the program's ${when} keeps its file and its index, and no repository gets a stash`, async () => {
    const s = two();
    if (draft) writeFileSync(join(s.place, "draft"), "work");
    before(is, s.swap);
    await assert.rejects(home(s.place, program, [build], "next").run(), /was not created by program\/p, so nothing in it changes|Another worktree took the place of \S+ while a command waited for its turn/);
    assert.equal(commands.on, null);
    assert.deepEqual([git(s.own, "stash", "list"), git(s.other, "stash", "list")], ["", ""]);
    assert.equal(readFileSync(join(s.place, "mine"), "utf8"), "personal");
    assert.equal(git(s.place, "diff", "--name-only", "--diff-filter=A"), "mine", "the index still means to have it");
    assert.equal(git(s.place, "branch", "--show-current"), build);
    if (draft) assert.equal(readFileSync(join(s.aside, "draft"), "utf8"), "work");
    // The recovery goes on once the program's has come back.
    s.back();
    assert.equal((await home(s.place, program, [build], "next").run()).branch, program);
    assert.equal(git(s.own, "stash", "list", "--format=%gs"), draft ? `On ${build}: left on ${build}` : "");
    assert.equal(existsSync(join(s.place, "draft")), false);
  });

test("a recovery writes nothing about a checkout, or into it, that takes the place of the program's while the run looks at what the last one had left there", async () => {
  const s = two();
  writeFileSync(join(s.place, "draft"), "work");
  const own = () => join(git(s.place, "rev-parse", "--absolute-git-dir"));
  let before, then;
  await assert.rejects(home(s.place, program, [build], "next", () => Effect.sync(() => {
    s.swap();
    before = [...records.keys()];
    then = statSync(own()).mtimeMs;
  })).run(), /was not created by program\/p, so nothing in it changes/);
  assert.deepEqual([[...records.keys()], statSync(own()).mtimeMs], [before, then]);
  assert.deepEqual([git(s.own, "stash", "list"), git(s.other, "stash", "list"), readFileSync(join(s.place, "mine"), "utf8")], ["", "", "personal"]);
});

test("a clone that takes the place of the program's checkout while its branch waits to go ahead stays at its commit, though it has the same one", async () => {
  const s = two(), clone = join(dir, `clone-${made}`), tree1 = `${clone}-tree`;
  const next = git(s.own, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "feat: more");
  git(dir, "clone", "-q", s.own, clone);
  git(clone, "fetch", "-q", "origin", `${next}:refs/heads/next`);
  git(clone, "worktree", "add", "-q", "-b", build, tree1);
  const seen = await tree(s.place).run();
  const place = { worktree: s.place, creator: program };
  before((file, args) => file === "sh" && args.includes("--ff-only"), () => { git(s.own, "worktree", "move", s.place, s.aside); git(clone, "worktree", "move", tree1, s.place); });
  await assert.rejects(forward(place, next, { seen, id: "next" }).run(), /Another worktree took the place of \S+ while a command waited for its turn/);
  assert.deepEqual([s.place, s.aside].map((path) => git(path, "rev-parse", "HEAD")), [seen.head, seen.head]);
  git(clone, "worktree", "move", s.place, tree1);
  git(s.own, "worktree", "move", s.aside, s.place);
  await forward(place, next, { seen, id: "next" }).run();
  assert.equal(git(s.place, "rev-parse", "HEAD"), next);
});
