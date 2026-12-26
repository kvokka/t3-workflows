// What a stash and a merge of Git take away without a word, and what a stash can't bring back. Each case also shows what Git itself does.
import assert from "node:assert/strict";
import { appendFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { repo, cleanup } = sandbox("obstacles");
after(cleanup);
const { overwrittenBy, unstashable } = await import("../../workflows/src/git/obstacles.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const FILES = { file: "base", other: "base", "folder/one": "base", "folder/two": "base" };

// All files of a checkout with what they hold. Nothing is left out for its name or for the rules of Git.
const filesOf = (path) => Object.fromEntries(readdirSync(path, { recursive: true, encoding: "buffer" }).filter((name) => !/^\.git(?:\/|$)/.test(name)).sort(Buffer.compare)
  .map((name) => [name.toString("latin1"), Buffer.concat([Buffer.from(`${path}/`), name])]).map(([name, at]) => [name, lstatSync(at)])
  .filter(([, file]) => !file.isDirectory())
  .map(([name, file]) => { const at = Buffer.from(`${path}/${name}`, "latin1"); return [name, file.isSymbolicLink() ? readlinkSync(at) : readFileSync(at, "utf8")]; }));

// `change(at, run, ignore)` leaves uncommitted work behind.
const put = (at, text = "mine") => writeFileSync(at, text);
const KEPT = {
  "a folder in the place of a file, all of it staged": (at, run) => { rmSync(at("file")); mkdirSync(at("file")); put(at("file/part")); run("add", "-A"); },
  "a folder in the place of a file whose deletion is staged": (at, run) => { run("rm", "-q", "file"); mkdirSync(at("file")); put(at("file/part")); },
  "a file in the place of a folder": (at) => { rmSync(at("folder"), { recursive: true }); put(at("folder")); },
  "a file in the place of a folder, staged": (at, run) => { rmSync(at("folder"), { recursive: true }); put(at("folder")); run("add", "-A"); },
  "a link in the place of a file": (at) => { rmSync(at("file")); symlinkSync("other", at("file")); },
  "a file that the index has lost and Git ignores": (at, run, ignore) => { run("rm", "-q", "--cached", "file"); put(at("file")); ignore("file"); },
  "a file at the old name of a renamed one, which Git ignores": (at, run, ignore) => { run("mv", "file", "renamed"); put(at("file")); ignore("file"); },
  "a file that Git ignores beside an edit": (at, run, ignore) => { put(at("folder/one")); put(at("folder/local")); ignore("folder/local"); },
  "a file whose name is no text": (at) => put(Buffer.concat([Buffer.from(at("folder/")), Buffer.from([0xe9])])),
};
const LOST = {
  "a folder in the place of a file": ["file", (at) => { rmSync(at("file")); mkdirSync(at("file")); put(at("file/part")); }],
  "a folder that Git ignores in the place of a file": ["file", (at, run, ignore) => { rmSync(at("file")); mkdirSync(at("file/deep"), { recursive: true }); put(at("file/deep/local")); ignore("file/deep/"); }],
  "a staged folder in the place of a file, with a file that Git ignores": ["file", (at, run, ignore) => {
    rmSync(at("file")); mkdirSync(at("file")); put(at("file/part")); put(Buffer.concat([Buffer.from(at("file/")), Buffer.from([0xe9])])); ignore("file/[^p]*"); run("add", "-A");
  }],
  "a folder in the place of a file that was renamed into it, with a file that Git ignores": ["file", (at, run, ignore) => {
    run("mv", "file", "moved"); mkdirSync(at("file")); run("mv", "moved", "file/part"); put(at("file/local")); ignore("file/local");
  }],
  "a folder in the place of a file that was new in the index": ["new", (at, run) => { put(at("new")); run("add", "new"); rmSync(at("new")); mkdirSync(at("new")); put(at("new/part")); }],
  "a file that Git ignores in the place of a folder": ["folder", (at, run, ignore) => { rmSync(at("folder"), { recursive: true }); put(at("folder")); ignore("folder"); }],
  "a link in the place of a folder": ["folder", (at) => { renameSync(at("folder"), at("moved")); symlinkSync("moved", at("folder")); }],
  "a repository in the place of a file, which Git ignores": ["file", (at, run, ignore) => {
    rmSync(at("file")); mkdirSync(at("file/deep"), { recursive: true }); ignore("file/deep/");
    git(at("file/deep"), "init", "-q"); put(at("file/deep/work")); git(at("file/deep"), "add", "."); git(at("file/deep"), "commit", "-qm", "work");
  }],
};
let made = 0;
const checkout = () => {
  const path = repo(`shop-${++made}`, { files: FILES });
  const run = (...args) => git(path, ...args);
  return { path, run, at: (name) => join(path, name), ignore: (line) => appendFileSync(join(path, ".git/info/exclude"), `${line}\n`) };
};
// Whether a stash brings the checkout back as it was.
const returns = async ({ path, run }) => {
  const [state, files] = [await tree(path).run(), filesOf(path)];
  try {
    run("stash", "push", "-q", "--include-untracked");
    run("stash", "apply", "-q", "--index");
  } catch {
    return false;
  }
  assert.deepEqual([(await tree(path).run()).head, typeof files], [state.head, "object"]);
  return JSON.stringify([await tree(path).run(), filesOf(path)]) === JSON.stringify([state, files]);
};

for (const [what, change] of Object.entries(KEPT)) test(`a stash may take ${what}, and it comes back whole`, async () => {
  const s = checkout();
  change(s.at, s.run, s.ignore);
  assert.equal(await unstashable(s.path).run(), null);
  assert.equal(await returns(s), true);
});

for (const [what, [where, change]] of Object.entries(LOST)) test(`no stash may take ${what}, since it doesn't come back`, async () => {
  const s = checkout();
  change(s.at, s.run, s.ignore);
  assert.equal(await unstashable(s.path).run(), where);
  assert.equal(await returns(s), false);
});

test("no stash takes the work of another repository in the checkout, or of a submodule", async () => {
  const s = checkout();
  s.run("-c", "protocol.file.allow=always", "submodule", "add", "-q", repo(`part-${made}`, { files: { work: "x" } }), "part");
  s.run("commit", "-qm", "feat: add a part");
  put(s.at("part/work"));
  assert.equal(await unstashable(s.path).run(), "part");
  s.run("submodule", "-q", "update", "--force");
  assert.equal(await unstashable(s.path).run(), null);
  mkdirSync(s.at("own"));
  git(s.at("own"), "init", "-q");
  put(s.at("own/work"));
  assert.equal(await unstashable(s.path).run(), "own/");
  s.run("stash", "push", "-q", "--include-untracked");
  assert.equal(s.run("ls-tree", "-r", "--name-only", "stash^3"), "");
});

// The branch `next` changes what the checkout has, which then gets a commit of its own.
const merging = (change) => {
  const s = checkout();
  s.run("switch", "-qc", "next");
  change(s.at, s.run);
  s.run("add", "-A");
  s.run("commit", "-qm", "feat: next");
  s.run("switch", "-q", "main");
  s.run("commit", "-q", "--allow-empty", "-m", "feat: own");
  return s;
};
const merge = ({ run }) => run("merge", "-q", "--no-overwrite-ignore", "--no-edit", "next");

test("a merge would write over a file or a folder that Git ignores, and Git does that without a word", async () => {
  for (const [change, local, where] of [
    [(at) => put(at("new"), "theirs"), "new", "new"],
    [(at) => { mkdirSync(at("deep")); put(at("deep/new"), "theirs"); }, "deep", "deep"],
    [(at) => { rmSync(at("folder"), { recursive: true }); put(at("folder"), "theirs"); }, "folder/local", "folder"],
  ]) {
    const s = merging(change);
    put(s.at(local));
    s.ignore(local);
    assert.equal(s.run("status", "--porcelain"), "", where);
    assert.equal(await overwrittenBy(s.path, "next").run(), where);
    merge(s);
    assert.ok(!Object.values(filesOf(s.path)).includes("mine"), where);
  }
});

test("a merge takes a folder that Git ignores along where the branch renamed the one above it", async () => {
  const s = checkout();
  s.run("switch", "-qc", "next");
  put(s.at("folder/new"), "theirs");
  s.run("add", "-A");
  s.run("commit", "-qm", "feat: next");
  s.run("switch", "-q", "main");
  s.run("mv", "folder", "renamed");
  s.run("commit", "-qm", "refactor: rename");
  put(s.at("renamed/new"));
  s.ignore("renamed/new");
  assert.equal(await overwrittenBy(s.path, "next").run(), "renamed/new");
});

test("a merge leaves other files that Git ignores alone, and it may go on with a conflict, a new state of a submodule, or nothing to do", async () => {
  const s = checkout();
  s.run("-c", "protocol.file.allow=always", "submodule", "add", "-q", repo(`part-${made}`, { files: { a: "x" } }), "part");
  s.run("commit", "-qm", "feat: add a part");
  s.run("branch", "next");
  s.run("switch", "-q", "next");
  git(s.at("part"), "commit", "-q", "--allow-empty", "-m", "feat: more");
  put(s.at("file"), "theirs");
  s.run("commit", "-qam", "feat: next");
  s.run("switch", "-q", "main");
  s.run("submodule", "-q", "update");
  put(s.at("file"), "ours");
  s.run("commit", "-qam", "feat: own");
  put(s.at("part/local"));
  writeFileSync(git(s.at("part"), "rev-parse", "--git-path", "info/exclude"), "local\n");
  put(s.at("folder/local"));
  s.ignore("folder/local");
  assert.equal((await tree(s.path).run()).dirty, 0);
  assert.equal(await overwrittenBy(s.path, "next").run(), null);
  assert.equal(await overwrittenBy(s.path, "HEAD~").run(), null);
  await assert.rejects(overwrittenBy(s.path, "nowhere").run(), /can't merge nowhere/);
});
