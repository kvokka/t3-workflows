// The copies of a commit that sessions read: what was made here goes again, whole or cut short, and nothing of others does.
// Real repositories, with other processes at work on the same one.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { after, test } from "node:test";
import { sandbox, waitsFor } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("snapshot");
after(cleanup);
const { worktreesIn } = await import("../../workflows/src/git/registry.mjs");
const { tipOf } = await import("../../workflows/src/git/source.mjs");
const { detach, dropDetached, dropDetachedIn, withDetached } = await import("../../workflows/src/git/snapshot.mjs");

let count = 0;
// A repository, its commit, and the place of a copy with the folder it lies in.
const project = () => {
  const path = repo(`shop-${++count}`, { files: { "a.txt": "reviewed\n" } });
  const folder = join(dir, `copies-${count}`);
  return { path, commit: git(path, "rev-parse", "HEAD"), folder, copy: join(folder, "review"), registry: join(path, ".git/worktrees") };
};
const listed = async (path) => (await worktreesIn(path)).slice(1).map((entry) => entry.path);

test("a worktree or a folder that others put at the place of a copy stays with all its edits, and the refusal names it", async () => {
  const { commit, copy, folder, path } = project();
  git(path, "worktree", "add", "-qb", "owner", copy);
  writeFileSync(join(copy, "notes"), "editing");
  const kept = () => {
    assert.equal(readFileSync(join(copy, "notes"), "utf8"), "editing");
    return true;
  };
  const refusal = ({ message }) => kept() && message.startsWith(`${copy} was not made by this workflow, so it stays.`);
  await assert.rejects(detach(path, commit, copy), refusal);
  await assert.rejects(dropDetached(copy), refusal);
  assert.deepEqual(await dropDetachedIn(folder), [copy]);
  assert.ok(kept());
  assert.deepEqual(await listed(path), [copy]);
  // The same for a folder without Git, also after a copy had stood there.
  git(path, "worktree", "remove", "--force", copy);
  for (const before of [() => {}, () => detach(path, commit, copy)]) {
    await before();
    rmSync(copy, { recursive: true, force: true });
    mkdirSync(copy, { recursive: true });
    writeFileSync(join(copy, "notes"), "editing");
    await assert.rejects(detach(path, commit, copy), refusal);
    assert.deepEqual(await listed(path), []);
    rmSync(copy, { recursive: true });
  }
  assert.equal(await detach(path, commit, copy), copy);
  await dropDetached(copy);
  assert.deepEqual([await listed(path), readdirSync(folder)], [[], []]);
});

test("a worktree whose folder is away keeps its registration while copies come and go", async () => {
  const { commit, copy, path } = project();
  const drive = join(dir, `drive-${count}`);
  git(path, "worktree", "add", "-qb", "travelling", drive);
  renameSync(drive, `${drive}-away`);
  await detach(path, commit, copy);
  await dropDetached(copy);
  assert.equal(await withDetached(path, commit, (at) => readFileSync(join(at, "a.txt"), "utf8")), "reviewed\n");
  assert.deepEqual(await listed(path), [drive]);
  renameSync(`${drive}-away`, drive);
  assert.equal(git(drive, "branch", "--show-current"), "travelling");
});

test("a copy cut short at any moment is made anew and leaves no registration behind", async () => {
  const { commit, copy, folder, path, registry } = project();
  // What a stop leaves: of the creation from its first write on, and of the removal once the folder had left its place.
  const own = () => join(registry, readdirSync(registry)[0]);
  const moments = {
    "before Git wrote where the copy is": () => { rmSync(copy, { recursive: true }); rmSync(join(own(), "gitdir")); },
    "before the folder had its link": () => rmSync(join(copy, ".git")) || rmSync(join(copy, "a.txt")),
    "before the registration was whole": () => { rmSync(join(own(), "commondir")); rmSync(join(own(), "HEAD")); },
    "while the files came": () => { rmSync(join(copy, "a.txt")); writeFileSync(join(copy, "half"), "written"); },
    "after the folder left its place": () => renameSync(copy, `${copy}~gone`),
    "after the registration went": () => { renameSync(copy, `${copy}~gone`); rmSync(own(), { recursive: true }); },
  };
  for (const [moment, stop] of Object.entries(moments))
    for (const next of [() => detach(path, commit, copy), () => dropDetachedIn(folder)]) {
      await detach(path, commit, copy);
      stop();
      if (await next() === copy) {
        assert.deepEqual(readdirSync(copy).sort(), [".git", "a.txt"], moment);
        assert.deepEqual(await listed(path), [copy], moment);
        await dropDetached(copy);
      }
      assert.deepEqual([readdirSync(registry), readdirSync(folder)], [[], []], moment);
    }
});

test("the next copy forgets a look that was interrupted a day after it lost its folder, and no other copy", async () => {
  const { commit, copy, folder, path, registry } = project();
  const looking = spawn(process.execPath, ["--input-type=module", "-e", `
    import { withDetached } from ${JSON.stringify(new URL("../../workflows/src/git/snapshot.mjs", import.meta.url).href)};
    await withDetached(${JSON.stringify(path)}, ${JSON.stringify(commit)}, (at) => { console.log(at); return new Promise((done) => setTimeout(done, 60_000)); });`],
  { stdio: ["ignore", "pipe", "inherit"] });
  const [printed] = await once(looking.stdout, "data");
  const left = String(printed).trim();
  looking.kill("SIGINT");
  await once(looking, "exit");
  const yesterday = () => {
    for (const name of readdirSync(registry)) utimesSync(join(registry, name, "locked"), 0, 0);
  };
  yesterday();
  await detach(path, commit, copy);
  assert.deepEqual((await listed(path)).sort(), [left, copy].sort());
  // A folder that only seems to be gone, for one in use can be out of reach of this process.
  rmSync(join(left, ".."), { recursive: true });
  utimesSync(join(registry, "checkout", "locked"), new Date(), new Date());
  await detach(path, commit, join(folder, "next"));
  assert.equal((await listed(path)).length, 3);
  await dropDetached(join(folder, "next"));
  yesterday();
  await detach(path, commit, join(folder, "next"));
  assert.deepEqual((await listed(path)).sort(), [copy, join(folder, "next")].sort());
  for (const name of [copy, join(folder, "next")]) await dropDetached(name);
});

test("a branch is fetched only once no other process has the worktrees in hand, and a refusal of origin says why", async () => {
  const { path } = project();
  const origin = join(dir, `origin-${count}.git`);
  git(dir, "clone", "-q", "--bare", path, origin);
  git(path, "remote", "set-url", "origin", origin);
  const author = join(dir, `author-${count}`);
  git(dir, "clone", "-q", origin, author);
  git(author, "commit", "-qm", "test: later", "--allow-empty");
  git(author, "push", "-q", "origin", "main");
  // Git can leave a helper running, such as its credential cache. That one keeps no lock.
  const helper = join(dir, "upload-pack");
  writeFileSync(helper, `#!/bin/sh\nsleep 3 </dev/null >/dev/null 2>&1 &\nexec git-upload-pack "$@"\n`, { mode: 0o755 });
  git(path, "config", "remote.origin.uploadpack", helper);
  assert.equal(await waitsFor(path, () => tipOf(path, "main"), "the fetch"), git(author, "rev-parse", "HEAD"));
  assert.equal(spawnSync("flock", ["--nonblock", join(path, ".git"), "true"]).status, 0);
  git(path, "remote", "set-url", "origin", join(dir, "nowhere"));
  await assert.rejects(tipOf(path, "main"), /^Error: git ls-remote origin refs\/heads\/main in .* exited 128: .*nowhere/);
});

test("a copy is made and removed, and the worktrees are listed, only once no other process has them in hand", async () => {
  const { commit, copy, path } = project();
  await waitsFor(path, () => detach(path, commit, copy), "the copy", { changes: true });
  assert.equal((await waitsFor(path, () => worktreesIn(path), "the list")).length, 2);
  await waitsFor(path, () => dropDetached(copy), "the removal", { changes: true });
  assert.deepEqual(await listed(path), []);
});

test("copies come and go in parallel, in several processes, beside a slow reader, and each stays whole until it goes", async () => {
  const { commit, copy, path, folder, registry } = project();
  git(path, "worktree", "add", "-qb", "neighbour", join(dir, "neighbour"));
  await detach(path, commit, copy); // the reader that stays
  const worker = `
    import { existsSync } from "node:fs";
    import { worktreesIn } from ${JSON.stringify(new URL("../../workflows/src/git/registry.mjs", import.meta.url).href)};
    import { detach, dropDetached } from ${JSON.stringify(new URL("../../workflows/src/git/snapshot.mjs", import.meta.url).href)};
    const [path, commit, folder, name] = process.argv.slice(1);
    for (let round = 0; round < 10; round++) await Promise.all([1, 2, 3, 4].map(async (i) => {
      const copy = folder + "/" + name + i;
      await detach(path, commit, copy);
      if (!existsSync(copy + "/a.txt") || !(await worktreesIn(path)).some((entry) => entry.path === copy)) throw new Error(copy + " is not whole");
      await dropDetached(copy);
    }));`;
  const ended = await Promise.all(["a", "b", "c"].map(async (name) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", worker, path, commit, folder, name], { stdio: ["ignore", "ignore", "pipe"] });
    const [error, [code]] = await Promise.all([text(child.stderr), once(child, "exit")]);
    return [code, error];
  }));
  assert.deepEqual(ended, [[0, ""], [0, ""], [0, ""]]);
  assert.deepEqual((await listed(path)).sort(), [copy, join(dir, "neighbour")].sort());
  assert.equal(readFileSync(join(copy, "a.txt"), "utf8"), "reviewed\n");
  await dropDetached(copy);
  assert.deepEqual([readdirSync(registry), existsSync(copy)], [["neighbour"], false]);
});
