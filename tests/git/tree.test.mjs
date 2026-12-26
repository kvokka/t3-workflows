// The state of a checkout: its branch, its commit, and what tells one state of its uncommitted paths from another.
import assert from "node:assert/strict";
import { chmodSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { repo, cleanup } = sandbox("tree");
after(cleanup);
const { tree } = await import("../../workflows/src/git/tree.mjs");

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
