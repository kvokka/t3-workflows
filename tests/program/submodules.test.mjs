// A milestone that changes a submodule: the folder of that goes along with each branch, on the way home and into a merge.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../support/runtime.mjs";
import { PROGRAM, stand, UP } from "../support/stand.mjs";

const { tree } = await import("../../workflows/src/git/tree.mjs");
const { beforeTaking } = await import("../../workflows/src/program/left.mjs");
const { home } = await import("../../workflows/src/program/places.mjs");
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
      await assert.rejects(go(), /found program\/p .*with 1 uncommitted paths\. Move your work away, then run t3 workflow resume run1/);
      renameSync(join(s.root, "part"), join(s.dir, "part-away"));
    }
    assert.equal(await go(), choice);
    assert.deepEqual([s.git("branch", "--show-current"), s.git("status", "--porcelain"), existsSync(join(s.root, "part/work"))], [PROGRAM, "", choice === "merge"]);
  }
});

for (const recurse of [false, true]) for (const there of [true, false]) test(`in a linked worktree a submodule ${there ? "goes along with its branch and its own submodules" : "that nobody has fetched there stays empty"}${recurse ? ", also where Git moves submodules by itself" : ""}`, async (t) => {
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
  if (recurse) s.git("config", "submodule.recurse", "true");
  const text = () => existsSync(join(linked, "part/work")) ? readFileSync(join(linked, "part/work"), "utf8") : undefined;
  assert.equal((await switchTo(linked, "ahead", "other").run()).dirty, 0);
  assert.equal(text(), there ? "two" : undefined);
  assert.equal((await switchTo(linked, "other", "ahead").run()).dirty, 0);
  assert.equal(text(), there ? "one" : undefined);
  await forward({ worktree: linked }, "ahead", { seen: await tree(linked).run(), id: "run" }).run();
  assert.deepEqual([text(), git(linked, "status", "--porcelain"), git(linked, "rev-parse", "other")], [there ? "two" : undefined, "", git(linked, "rev-parse", "ahead")]);
});

// A milestone with another commit of the submodule `part`, which `change` makes. `go(choice)`: the owner's choice about it.
const parted = (t, change, names = ["part"]) => {
  const s = stand(t);
  const own = join(s.root, "part");
  s.part = join(s.dir, "o/part");
  git(s.dir, "init", "-q", s.part);
  writeFileSync(join(s.part, "local"), "tracked");
  commit(s.part, "one");
  for (const name of names) s.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", s.part, name);
  s.git("commit", "-qm", "feat: add the part");
  const at = s.milestone(1, {}, UP);
  change(own);
  commit(own, "two");
  s.git("commit", "-qam", "feat: move the part");
  at.stored.repos[0].head = s.git("rev-parse", "HEAD");
  at.stored.disposition = "failed";
  return { s, own, at, go: async () => (s.restart(), (await s.settle(at, await s.check(at), () => "drop")).choice) };
};

test("a file that a submodule ignores stays where its earlier commit has one of that name, also after somebody has switched the checkout back", async (t) => {
  for (const switched of [false, true]) {
    const { s, own, at } = parted(t, (own) => { git(own, "rm", "-q", "local"); writeFileSync(join(own, ".gitignore"), "local\n"); });
    writeFileSync(join(own, "local"), "mine");
    if (switched) s.git("switch", "-q", PROGRAM);
    const back = () => home(s.root, PROGRAM, [at.stored.branch], "next").run();
    for (let i = 0; i < 2; i++) await assert.rejects(back(), /Git would write over local in \S+part, and has no copy of it/);
    assert.equal(readFileSync(join(own, "local"), "utf8"), "mine");
    renameSync(join(own, "local"), join(s.dir, "local"));
    await back();
    assert.deepEqual([readFileSync(join(own, "local"), "utf8"), s.git("status", "--porcelain")], ["tracked", ""]);
  }
});

test("a submodule has gone along only once its own checkout hook has passed", async (t) => {
  const { s, own, go } = parted(t, () => {});
  const hook = join(git(own, "rev-parse", "--absolute-git-dir"), "hooks/post-checkout"), calls = join(s.dir, "calls");
  mkdirSync(join(hook, ".."), { recursive: true });
  writeFileSync(calls, "");
  writeFileSync(hook, `#!/bin/sh\necho call >>'${calls}'\nexit 9\n`, { mode: 0o755 });
  for (let i = 1; i < 3; i++) {
    await assert.rejects(go(), /git checkout of the submodule part in \S+ exited \d/);
    assert.equal(readFileSync(calls, "utf8").split("call").length - 1, i);
  }
  writeFileSync(hook, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  assert.equal(await go(), "drop");
  assert.deepEqual([readFileSync(join(own, "work"), "utf8"), s.git("status", "--porcelain")], ["one", ""]);
});

test("a checkout gets a commit of its submodule that it doesn't have, past the files that this one ignores, and waits for one that its origin lacks as well", async (t) => {
  const { s, own, at } = parted(t, () => {});
  const back = () => home(s.root, PROGRAM, [at.stored.branch], "next").run();
  s.git("switch", "-q", PROGRAM);
  git(own, "switch", "-q", "--detach", git(s.part, "rev-parse", "HEAD"));
  git(own, "rm", "-q", "--cached", "local");
  commit(s.part, "three");
  const next = git(s.part, "rev-parse", "HEAD");
  s.git("update-index", "--cacheinfo", `160000,${next},part`);
  s.git("commit", "-qm", "feat: take the part of its origin");
  git(own, "reset", "-q", "--hard");
  renameSync(s.part, `${s.part}-away`);
  await assert.rejects(back(), /The submodule part in \S+ lacks its commit \w+\. Fetch that commit there, such as with git -C '\S+part' fetch origin, then run t3 workflow resume next/);
  renameSync(`${s.part}-away`, s.part);
  await back();
  assert.equal(readFileSync(join(own, "work"), "utf8"), "three");
});

test("a commit in a submodule that no branch has waits for a person, who can keep it by the command of the error", async (t) => {
  const { s, own, at } = parted(t, () => {});
  s.git("switch", "-q", PROGRAM);
  git(own, "switch", "-q", "--detach", git(s.part, "rev-parse", "HEAD"));
  commit(own, "private");
  const head = git(own, "rev-parse", "HEAD");
  const back = () => home(s.root, PROGRAM, [at.stored.branch], "next").run();
  const { message } = await back().then(assert.fail, (cause) => cause);
  assert.equal(git(own, "rev-parse", "HEAD"), head);
  const [, command] = /which no branch has\. Keep it with (git -C .*), then run t3 workflow resume next$/.exec(message) ?? assert.fail(message);
  execFileSync("sh", ["-ec", command]);
  await back();
  assert.deepEqual([readFileSync(join(own, "work"), "utf8"), git(own, "branch", "--contains", head).trim()], ["one", `left-${head.slice(0, 8)}`]);
});

for (const choice of ["merge", "drop"]) test(`a ${choice} goes on where the hook of one of two submodules had cut it short`, async (t) => {
  const { s, own, at } = parted(t, (own) => commit(join(own, "../other"), "two"), ["other", "part"]);
  if (choice === "merge") at.stored.disposition = "passed";
  const end = await s.check(at);
  // Where the branches go together, the submodules move only for a checkout that a person has put on the program's branch.
  if (choice === "merge") for (const args of [["switch", "-q", PROGRAM], ["submodule", "update", "-q"]]) s.git(...args);
  const go = async () => (s.restart(), (await s.settle(at, end, () => "drop")).choice);
  const hook = join(git(join(own, "../other"), "rev-parse", "--absolute-git-dir"), "hooks/post-checkout");
  mkdirSync(join(hook, ".."), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\nexit 9\n", { mode: 0o755 });
  await assert.rejects(go(), /git checkout of the submodule/);
  rmSync(hook);
  assert.equal(await go(), choice);
  for (const path of [own, join(own, "../other")]) assert.equal(readFileSync(join(path, "work"), "utf8"), choice === "merge" ? "two" : "one");
});

test("a commit that a person makes in a submodule after its hook had cut a merge or a drop short waits for them", async (t) => {
  for (const choice of ["merge", "drop"]) {
    const { s, own, at } = parted(t, () => {});
    if (choice === "merge") at.stored.disposition = "passed";
    const end = await s.check(at);
    if (choice === "merge") for (const args of [["switch", "-q", PROGRAM], ["submodule", "update", "-q"]]) s.git(...args);
    const go = async () => (s.restart(), (await s.settle(at, end, () => "drop")).choice);
    const hook = join(git(own, "rev-parse", "--absolute-git-dir"), "hooks/post-checkout");
    mkdirSync(join(hook, ".."), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nexit 9\n", { mode: 0o755 });
    await assert.rejects(go(), /git checkout of the submodule/);
    rmSync(hook);
    git(own, "switch", "-q", "--detach");
    commit(own, "private");
    const head = git(own, "rev-parse", "HEAD");
    const { message } = await go().then(assert.fail, (cause) => cause);
    const [, command] = /which no branch has\. Keep it with (git -C '.*' branch \S+ \w+)/.exec(message) ?? assert.fail(message);
    execFileSync("sh", ["-ec", command]);
    assert.equal(await go(), choice);
    assert.match(git(own, "branch", "--contains", head), /left-/);
  }
});

test("the work of a person in a submodule that they commit there and here by the advice of the error outlasts the clean-up of Git", async (t) => {
  const { s, own, at } = parted(t, () => {});
  git(own, "switch", "-q", "--detach");
  writeFileSync(join(own, "work"), "mine");
  const back = async () => home(s.root, PROGRAM, [at.stored.branch], "next", (build, current) => beforeTaking("next", s.root, build, current)).run();
  await assert.rejects(back(), { advice: "Commit the work in it, then commit it here" });
  git(own, "commit", "-qam", "feat: mine");
  s.git("commit", "-qam", "feat: take mine");
  await back();
  git(own, "reflog", "expire", "--expire-unreachable=now", "--all");
  git(own, "gc", "-q", "--prune=now");
  s.git("switch", "-q", at.stored.branch);
  s.git("submodule", "update", "-q");
  assert.equal(readFileSync(join(own, "work"), "utf8"), "mine");
});

test("a drop goes on where the hook of the checkout itself had cut its switch short", async (t) => {
  const { s, own, at } = parted(t, () => {});
  const hook = join(s.root, ".git/hooks/post-checkout");
  mkdirSync(join(hook, ".."), { recursive: true });
  const end = await s.check(at);
  writeFileSync(hook, "#!/bin/sh\nexit 9\n", { mode: 0o755 });
  s.restart();
  await assert.rejects(s.settle(at, end, () => "drop"), /git switch program\/p in \S+ exited 1/);
  rmSync(hook);
  s.restart();
  assert.equal((await s.settle(at, end, () => "drop")).choice, "drop");
  assert.deepEqual([readFileSync(join(own, "work"), "utf8"), s.git("status", "--porcelain")], ["one", ""]);
});

test("a milestone that changes a submodule alone can go into a merge, whatever Git is told to leave out of a diff", async (t) => {
  const { s, at } = parted(t, () => {});
  at.stored.disposition = "passed";
  s.git("branch", "-f", PROGRAM, `${at.stored.branch}~1`); // it has the scripts of the milestone already
  s.git("config", "submodule.part.ignore", "all");
  at.c.input.autoMerge = false;
  s.restart();
  const { choice } = await s.settle(at, await s.check(at), (spec) => (assert.deepEqual(spec.choices.map(({ value }) => value), ["merge", "drop", "stop"]), "merge"));
  assert.deepEqual([choice, s.merged()], ["merge", at.stored.repos[0].head]);
});

test("an edit of a person after the hook of a checkout had cut a switch short waits for them, before that hook runs again", async (t) => {
  for (const choice of ["merge", "drop"]) {
    const { s, at } = parted(t, () => {});
    if (choice === "merge") at.stored.disposition = "passed";
    s.git("branch", "-f", PROGRAM, `${at.stored.branch}~1`);
    const hook = join(s.root, ".git/hooks/post-checkout");
    mkdirSync(join(hook, ".."), { recursive: true });
    const end = await s.check(at);
    const go = async () => (s.restart(), (await s.settle(at, end, () => choice)).choice);
    writeFileSync(hook, "#!/bin/sh\nexit 9\n", { mode: 0o755 });
    await assert.rejects(go(), /git switch program\/p in \S+ exited 1/);
    writeFileSync(hook, `#!/bin/sh\ngit show HEAD:t3.json >t3.json\n`, { mode: 0o755 });
    writeFileSync(join(s.root, "t3.json"), "mine");
    await assert.rejects(go(), /Move your work away|Uncommitted changes/, choice);
    assert.equal(readFileSync(join(s.root, "t3.json"), "utf8"), "mine");
  }
});

test("a drop asks nobody about the commit of a submodule that the milestone names, whatever Git is told to leave out of a history", async (t) => {
  const { s, own, go } = parted(t, (own) => git(own, "switch", "-q", "--detach"));
  s.git("config", "submodule.part.ignore", "all");
  s.git("config", "diff.ignoreSubmodules", "all");
  const head = git(own, "rev-parse", "HEAD");
  assert.equal(await go(), "drop");
  assert.equal(git(own, "rev-parse", `refs/t3-workflows/${head}`), head);
});

test("a commit in a submodule waits for its author also beside a draft, and the run goes on from there without another question", async (t) => {
  for (const next of [false, true]) {
    const { s, own, at } = parted(t, () => {});
    const end = await s.check(at);
    // The end of this milestone, and the beginning of the next one.
    const go = next ? async () => (await home(s.root, PROGRAM, [at.stored.branch], "next").run(), "drop") : async () => (s.restart(), (await s.settle(at, end, () => "drop")).choice);
    const hook = join(git(own, "rev-parse", "--absolute-git-dir"), "hooks/post-checkout");
    mkdirSync(join(hook, ".."), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nexit 9\n", { mode: 0o755 });
    await assert.rejects(go(), /git checkout of the submodule/);
    rmSync(hook);
    git(own, "switch", "-q", "--detach");
    commit(own, "private");
    const head = git(own, "rev-parse", "HEAD");
    writeFileSync(join(own, "draft"), "mine");
    const said = [];
    for (let i = 0; i < 4; i++) {
      const { message } = await go().then((choice) => ({ message: choice }), (cause) => cause);
      said.push(message);
      if (message === "drop") break;
      const [, command] = /which no branch has\. Keep it with (git -C '.*' branch \S+ \w+)/.exec(message) ?? [];
      if (command) execFileSync("sh", ["-ec", command]);
      else renameSync(join(own, "draft"), join(s.dir, "draft"));
    }
    assert.equal(said.at(-1), "drop", said.join("\n"));
    assert.ok(said.length <= 3, said.join("\n"));
    assert.match(git(own, "branch", "--contains", head), /left-/);
  }
});

test("a submodule stays where it is while a person rebases in it, and while a file there waits for them after its hook had failed", async (t) => {
  const { s, own, at } = parted(t, () => {});
  const back = () => home(s.root, PROGRAM, [at.stored.branch], "next").run();
  git(own, "switch", "-qc", "personal");
  commit(own, "private");
  const head = git(own, "rev-parse", "HEAD");
  s.git("commit", "-qam", "feat: take it");
  execFileSync("git", ["-c", "sequence.editor=sed -i 1s/pick/edit/", "-c", "user.name=t", "-c", "user.email=t@example.org", "rebase", "-qi", "HEAD~1"], { cwd: own, stdio: "pipe" });
  await assert.rejects(back(), /Nobody has ended the rebase in the submodule part of \S+\. Finish the rebase there: .* git -C '\S+part' rebase --continue\./);
  assert.equal(git(own, "rev-parse", "HEAD"), head);
  git(own, "rebase", "--quit");
  git(own, "switch", "-q", "personal");
  const hook = join(git(own, "rev-parse", "--absolute-git-dir"), "hooks/post-checkout");
  mkdirSync(join(hook, ".."), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\nexit 9\n", { mode: 0o755 });
  await assert.rejects(back(), /git checkout of the submodule/);
  writeFileSync(hook, "#!/bin/sh\ngit show HEAD:work >work\n", { mode: 0o755 });
  writeFileSync(join(own, "work"), "mine");
  await assert.rejects(back(), /The submodule part in \S+ has uncommitted changes\. Commit them there or move them away/);
  assert.equal(readFileSync(join(own, "work"), "utf8"), "mine");
  git(own, "restore", "work");
  await back();
  assert.deepEqual([s.git("status", "--porcelain"), git(own, "rev-parse", "personal")], ["", head]);
});

test("a drop asks nobody about a commit of a submodule that a merge alone names", async (t) => {
  const { s, own, at, go } = parted(t, () => {});
  const ours = git(own, "rev-parse", "HEAD");
  s.git("switch", "-qc", "beside", `${at.stored.branch}~1`);
  git(own, "switch", "-q", "--detach", `${ours}~1`);
  commit(own, "three");
  s.git("commit", "-qam", "feat: move the part elsewhere");
  s.git("switch", "-q", at.stored.branch);
  assert.throws(() => s.git("merge", "-q", "beside"));
  git(own, "switch", "-q", "--detach", ours);
  commit(own, "both");
  const head = git(own, "rev-parse", "HEAD");
  s.git("add", "part");
  s.git("commit", "-qm", "feat: merge both");
  at.stored.repos[0].head = s.git("rev-parse", "HEAD");
  assert.equal(await go(), "drop");
  assert.equal(git(own, "rev-parse", `refs/t3-workflows/${head}`), head);
});

test("a switch goes on after the hook of a submodule had failed, also where that has a submodule of its own to take along", async (t) => {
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
  fetch(linked, "update", "-q", "--init", "--recursive");
  const own = join(s.root, "part"), there = join(linked, "part");
  commit(join(own, "deep"), "two");
  git(own, "commit", "-qam", "feat: move the deep one");
  s.git("commit", "-qam", "feat: move the part");
  s.git("branch", "ahead");
  git(there, "fetch", "-q", "--no-recurse-submodules", own, "HEAD");
  git(join(there, "deep"), "fetch", "-q", join(own, "deep"), "HEAD");
  const hook = join(git(there, "rev-parse", "--absolute-git-dir"), "hooks/post-checkout");
  mkdirSync(join(hook, ".."), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\nexit 9\n", { mode: 0o755 });
  const go = () => switchTo(linked, "ahead", git(linked, "branch", "--show-current")).run();
  await assert.rejects(go(), /git checkout of the submodule part/);
  writeFileSync(join(there, "deep/work"), "mine");
  writeFileSync(hook, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await assert.rejects(go(), /uncommitted changes|Move/);
  assert.equal(readFileSync(join(there, "deep/work"), "utf8"), "mine");
  git(join(there, "deep"), "restore", "work");
  assert.equal((await go()).dirty, 0);
  assert.equal(readFileSync(join(there, "deep/work"), "utf8"), "two");
});
