// The state of a checkout: its branch, its commit, and what tells one state of its uncommitted paths from another.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { repo, cleanup } = sandbox("tree");
after(cleanup);
const { lost, newerPath, tree, vanished } = await import("../../workflows/src/git/tree.mjs");

test("each change of the uncommitted paths gives another state, whatever their names, and a look changes nothing", async () => {
  const path = repo("shop", { files: { "a.txt": "a", "b.txt": "b", "c.txt": "c", "folder/part": "d" } });
  const head = git(path, "rev-parse", "HEAD");
  const at = (name) => join(path, name);
  assert.deepEqual(await tree(path).run(), { head, branch: "main", dirty: 0 });
  const latin = Buffer.concat([Buffer.from(`${path}/caf`), Buffer.from([0xe9])]);
  const seen = new Set();
  for (const [change, dirty] of [
    [() => writeFileSync(at("a.txt"), "x"), 1],
    [() => writeFileSync(at("a.txt"), "y"), 1], // of the same length
    [() => git(path, "add", "a.txt"), 1],
    [() => writeFileSync(at("a.txt"), "z"), 1], // staged, and changed again
    [() => writeFileSync(at("new\nfile \"ü\""), "x"), 2],
    [() => writeFileSync(at("new\nfile \"ü\""), "y"), 2],
    [() => { git(path, "mv", "b.txt", "with space.txt"); }, 3],
    [() => writeFileSync(at("with space.txt"), "x"), 3],
    [() => rmSync(at("c.txt")), 4],
    [() => { rmSync(at("a.txt")); symlinkSync("elsewhere", at("a.txt")); }, 4],
    [() => { rmSync(at("a.txt")); symlinkSync("other", at("a.txt")); }, 4],
    [() => { const { atime, mtime } = statSync(at("with space.txt")); writeFileSync(at("with space.txt"), "z"); utimesSync(at("with space.txt"), atime, mtime); }, 4],
    [() => chmodSync(at("with space.txt"), 0o755), 4],
    [() => renameSync(at("with space.txt"), at("moved")), 5],
    [() => { rmSync(at("folder"), { recursive: true }); writeFileSync(at("folder"), "x"); }, 7], // a file where the folder was
    [() => writeFileSync(latin, "x"), 8], // a name that is no text
    [() => writeFileSync(latin, "y"), 8],
    [() => chmodSync(at("moved"), 0), 8], // nobody can read it any more, such as a file of another user
  ]) {
    change();
    const state = await tree(path).run();
    assert.deepEqual([state.head, state.branch, state.dirty], [head, "main", dirty], String(change));
    assert.equal(state.work.length, dirty, String(change));
    assert.ok(!seen.has(state.work.join()), String(change));
    seen.add(state.work.join());
    assert.deepEqual(await tree(path).run(), state);
  }
});

test("a commit of other files and a new time leave the state of the uncommitted paths as it is, and so does the same text again", async () => {
  const path = repo("same", { files: { "a.txt": "a", "guide.md": "broken" } });
  const file = join(path, "a.txt");
  writeFileSync(file, "x");
  const { work } = await tree(path).run();
  writeFileSync(join(path, "guide.md"), "mended");
  git(path, "commit", "-qm", "docs: mend", "guide.md");
  utimesSync(file, 0, 0);
  assert.deepEqual((await tree(path).run()).work, work);
  git(path, "stash", "-q");
  git(path, "stash", "pop", "-q");
  assert.deepEqual((await tree(path).run()).work, work);
});

test("two changes differ also where Git tells them by the old name alone, or by a target that is no text", async () => {
  const path = repo("twins", { files: { a: "same", b: "same" } });
  git(path, "mv", "a", "c");
  const first = await tree(path).run();
  git(path, "mv", "c", "a");
  git(path, "mv", "b", "c");
  assert.notDeepEqual(await tree(path).run(), first);
  git(path, "reset", "-q", "--hard");
  const states = [0xfe, 0xff].map((byte) => () => symlinkSync(Buffer.from([byte]), join(path, "link")));
  const seen = [];
  for (const link of states) {
    link();
    seen.push(await tree(path).run());
    rmSync(join(path, "link"));
  }
  assert.notDeepEqual(seen[0], seen[1]);
});

test("no setting of a person hides a change: not in a submodule, and not of a file that has its old time and size", async () => {
  const part = repo("part", { files: { config: "x" } });
  const path = repo("whole", { files: { fixture: "original" } });
  git(path, "-c", "protocol.file.allow=always", "submodule", "add", "-q", part, "part");
  git(path, "commit", "-qm", "feat: add a part");
  for (const setting of ["submodule.part.ignore", "diff.ignoreSubmodules"]) {
    git(path, "config", setting, "all");
    writeFileSync(join(path, "part/config"), "mine");
    assert.equal((await tree(path).run()).dirty, 1, setting);
    git(join(path, "part"), "checkout", "-q", "config");
    git(path, "config", "--unset", setting);
  }
  git(path, "config", "core.trustctime", "false");
  git(path, "config", "core.checkStat", "minimal");
  const file = join(path, "fixture"), old = new Date("2020-01-01");
  utimesSync(file, old, old);
  git(path, "update-index", "--refresh");
  assert.equal((await tree(path).run()).dirty, 0);
  // Git compares the time of the change that the system keeps by whole seconds.
  await setTimeout(1010);
  writeFileSync(file, "personal");
  utimesSync(file, old, old);
  assert.equal(git(path, "status", "--porcelain"), "");
  assert.equal((await tree(path).run()).dirty, 1);
});

test("uncommitted work that went after a moment counts by its own time, by that of its folder, or by the index, and not what went before", async () => {
  const path = repo("gone", { files: { tracked: "x", staged: "x", "folder/kept": "x" } });
  const at = (name) => typeof name === "string" ? join(path, name) : Buffer.concat([Buffer.from(`${path}/`), name]);
  writeFileSync(at(".git/info/exclude"), "built");
  const latin = Buffer.from([0xe9]); // a name that is no text
  mkdirSync(at(latin));
  for (const name of ["tracked", "staged", "über", "folder/draft", Buffer.concat([latin, Buffer.from("/draft")])]) writeFileSync(at(name), "work");
  git(path, "add", "staged");
  writeFileSync(at("staged"), "x"); // the work is in the index alone
  symlinkSync("elsewhere", at("link"));
  mkdirSync(at("nested"));
  git(at("nested"), "init", "-q");
  git(at("nested"), "commit", "--allow-empty", "-qm", "work");
  const left = await tree(path).run();
  assert.equal(left.dirty, 7);
  const since = async (change) => {
    await setTimeout(20); // the clock of a file system ticks every few milliseconds
    const then = Date.now();
    await setTimeout(20);
    change();
    return lost(path, await tree(path).run(), left, then).run();
  };
  for (const change of [
    () => git(path, "restore", "tracked"),
    () => writeFileSync(at("über"), "mine"),
    () => rmSync(at("folder/draft")),
    () => rmSync(at(Buffer.concat([latin, Buffer.from("/draft")]))),
    () => { rmSync(at("link")); symlinkSync(".", at("link")); }, // no other repository
    () => git(path, "restore", "--staged", "staged"),
  ]) {
    assert.equal(await since(change), true, String(change));
    assert.equal(await since(() => writeFileSync(at("built"), "")), false, `before: ${change}`); // this changes the folder of the checkout alone
    rmSync(at("built"));
  }
  // Nobody can tell when another repository in the checkout changed.
  git(at("nested"), "commit", "--allow-empty", "-qm", "mine");
  assert.equal(await since(() => {}), true);
  git(at("nested"), "reset", "-q", "--soft", "HEAD~");
  // A commit of something else has no part of that work.
  assert.equal(await since(() => { git(path, "commit", "-qm", "docs: other", "--allow-empty"); rmSync(at("über")); }), true);
  assert.equal(await since(() => {}), false);
});

test("a credential in the name of a file stays out of the state of the checkout and of what a person reads", async (t) => {
  const path = repo("named", { files: { kept: "x" } });
  process.env.NPM_TOKEN = "synthetic-name";
  t.after(() => { delete process.env.NPM_TOKEN; });
  const [mine, other] = [`of ${process.env.NPM_TOKEN}`, "über"];
  writeFileSync(join(path, mine), "work");
  assert.equal(await newerPath(path, 0).run(), "of [secret]");
  writeFileSync(join(path, other), "work");
  const left = await tree(path).run();
  assert.deepEqual(left.work.map((one) => Buffer.from(one.slice(20), "latin1").toString()).sort(), ["of [secret]", other]);
  assert.deepEqual(await tree(path).run(), left);
  assert.deepEqual(await vanished(path, left, left, "main").run(), []);
  writeFileSync(join(path, mine), "more");
  assert.notDeepEqual(await tree(path).run(), left);
  rmSync(join(path, mine));
  assert.deepEqual(await vanished(path, await tree(path).run(), left, "main").run(), ["of [secret]"]);
});
