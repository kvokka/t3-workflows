// The copies of a commit that sessions read: what was made here goes again, whole or cut short, and nothing of others does.
// Real repositories, with other processes at work on the same one.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { after, test } from "node:test";
import { sandbox, waitsFor } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("snapshot");
after(cleanup);
const { worktreesIn } = await import("../../workflows/src/git/registry.mjs");
const { tipOf } = await import("../../workflows/src/git/source.mjs");
const { detach, dropDetached, newMark, removeDetached, withDetached } = await import("../../workflows/src/git/snapshot.mjs");

let count = 0;
// A repository with its commit, and a copy of it to be made at the place `copy` in the folder `folder`. `of(path)` is another.
const project = () => {
  const path = repo(`shop-${++count}`, { files: { "a.txt": "reviewed\n", "docs/b.txt": "too\n" } });
  const folder = join(dir, `copies-${count}`);
  const common = join(path, ".git");
  const of = (path) => ({ path, common, mark: newMark() });
  const copy = join(folder, "review");
  return { path, commit: git(path, "rev-parse", "HEAD"), folder, copy, made: of(copy), of, registry: join(common, "worktrees") };
};
const listed = async (path) => (await worktreesIn(path)).slice(1).map((entry) => entry.path);

test("a worktree or a folder that others put at the place of a copy stays with all its edits, and the refusal names it", async () => {
  const { commit, made, copy, folder, path } = project();
  git(path, "worktree", "add", "-qb", "owner", copy);
  writeFileSync(join(copy, "notes"), "editing");
  const kept = () => {
    assert.equal(readFileSync(join(copy, "notes"), "utf8"), "editing");
    return true;
  };
  const refusal = ({ message }) => kept() && message.startsWith(`${copy} was not made by this workflow, so it stays.`);
  await assert.rejects(detach(path, commit, made), refusal);
  await assert.rejects(dropDetached(made), refusal);
  assert.equal(await removeDetached(made), true);
  assert.ok(kept());
  assert.deepEqual(await listed(path), [copy]);
  // The same for a folder without Git, also after a copy had stood there.
  git(path, "worktree", "remove", "--force", copy);
  for (const before of [() => {}, () => detach(path, commit, made)]) {
    await before();
    rmSync(copy, { recursive: true, force: true });
    mkdirSync(copy, { recursive: true });
    writeFileSync(join(copy, "notes"), "editing");
    await assert.rejects(detach(path, commit, made), refusal);
    assert.deepEqual(await listed(path), []);
    rmSync(copy, { recursive: true });
  }
  assert.equal(await detach(path, commit, made), copy);
  await dropDetached(made);
  assert.deepEqual([await listed(path), readdirSync(folder)], [[], []]);
});

test("a lock that only reads like that of a copy proves nothing: the worktree under it stays, and so does its registration", async () => {
  const { commit, made, copy, path, registry } = project();
  // Somebody put a worktree of theirs at the place of the copy, with the words of the workflow for its lock.
  await detach(path, commit, made);
  const [name] = readdirSync(registry);
  const words = readFileSync(join(registry, name, "locked"), "utf8").trim();
  await dropDetached(made);
  const replaced = (reason, at) => {
    git(path, "worktree", "add", "-qb", `owner-${readdirSync(dir).length}-${at.split("/").at(-1)}`, at);
    writeFileSync(join(at, "notes"), "editing");
    git(path, "worktree", "lock", "--reason", reason, at);
  };
  replaced(words.replace(made.mark, newMark()), copy);
  await assert.rejects(detach(path, commit, made), /was not made by this workflow, so it stays/);
  assert.equal(await removeDetached(made), true);
  // The very words of the copy, which Git shows to anybody, are no proof either.
  git(path, "worktree", "unlock", copy);
  git(path, "worktree", "lock", "--reason", words, copy);
  await assert.rejects(detach(path, commit, made), /was not made by this workflow, so it stays/);
  assert.equal(await removeDetached(made), true);
  // Another one has a lock that gives a place where nothing is, and is old.
  const live = join(dir, `live-${count}`);
  replaced(words.replace(copy, join(dir, "nowhere")), live);
  for (const one of readdirSync(registry)) utimesSync(join(registry, one, "locked"), 0, 0);
  await withDetached(path, commit, () => {});
  assert.deepEqual((await listed(path)).sort(), [copy, live].sort());
  for (const at of [copy, live]) assert.equal(readFileSync(join(at, "notes"), "utf8"), "editing");
});

test("what others put beside a copy stays, under whatever name", async () => {
  const { commit, made, copy, folder, path } = project();
  mkdirSync(folder);
  for (const [i, end] of ["~gone", "~new", "~repository"].entries()) git(path, "worktree", "add", "-qb", `owner${i}`, copy + end);
  writeFileSync(`${copy}~notes`, "mine");
  const beside = readdirSync(folder);
  await detach(path, commit, made);
  await detach(path, commit, made);
  await dropDetached(made);
  assert.deepEqual([readdirSync(folder), (await listed(path)).length], [beside, 3]);
});

test("a copy that somebody moved elsewhere is theirs from then on", async () => {
  const { commit, made, copy, path } = project();
  await detach(path, commit, made);
  const moved = join(dir, `moved-${count}`);
  git(path, "worktree", "move", "--force", "--force", copy, moved);
  assert.equal(await removeDetached(made), false);
  assert.equal(git(moved, "rev-parse", "HEAD"), commit);
  assert.deepEqual(await listed(path), [moved]);
});

test("a copy that somebody moved to a drive stays theirs while that is away, for the removal, for a retry and for every later copy", async () => {
  for (const relative of [false, true]) {
    const { commit, made, copy, folder, of, path, registry } = project();
    git(path, "config", "worktree.useRelativePaths", String(relative));
    await detach(path, commit, made);
    const drive = join(dir, `portable-${count}`);
    mkdirSync(drive);
    const moved = join(drive, "review");
    git(path, "worktree", "move", "--force", "--force", copy, moved);
    writeFileSync(join(moved, "a.txt"), "staged\n");
    git(moved, "add", "a.txt");
    writeFileSync(join(moved, "a.txt"), "edited\n");
    renameSync(drive, `${drive}-away`);
    const old = () => { for (const name of readdirSync(registry)) utimesSync(join(registry, name, "locked"), 0, 0); };
    old();
    // The removal of the copy, then another copy, then the same one once more, and its removal.
    assert.equal(await removeDetached(made), false);
    await withDetached(path, commit, () => {});
    assert.equal(await detach(path, commit, made), copy);
    old();
    assert.equal(readFileSync(join(copy, "a.txt"), "utf8"), "reviewed\n");
    await detach(path, commit, of(join(folder, "next")));
    old();
    await dropDetached(made);
    assert.ok(!existsSync(copy));
    renameSync(`${drive}-away`, drive);
    assert.deepEqual([git(moved, "show", ":a.txt"), readFileSync(join(moved, "a.txt"), "utf8")], ["staged", "edited\n"], `relative: ${relative}`);
    assert.deepEqual((await listed(path)).sort(), [join(folder, "next"), moved].sort());
  }
});

test("a link that somebody left where they moved a copy away from leads nobody to its registration", async () => {
  for (const relative of [false, true]) {
    const { commit, made, copy, path, registry } = project();
    git(path, "config", "worktree.useRelativePaths", String(relative));
    await detach(path, commit, made);
    const moved = join(dir, `linked-${count}`);
    git(path, "worktree", "move", "--force", "--force", copy, moved);
    symlinkSync(moved, copy);
    writeFileSync(join(moved, "a.txt"), "staged\n");
    git(moved, "add", "a.txt");
    for (const name of readdirSync(registry)) utimesSync(join(registry, name, "locked"), 0, 0);
    await assert.rejects(dropDetached(made), /was not made by this workflow, so it stays/);
    await withDetached(path, commit, () => {});
    assert.deepEqual([git(moved, "show", ":a.txt"), readlinkSync(copy)], ["staged", moved]);
  }
});

test("a copy that nobody can read here is in no other review's way", async () => {
  // It moved into a closed folder, its folder or its registration is another user's, or a file lies where its folder was.
  for (const close of [
    ({ copy, path }, away) => { mkdirSync(join(away, "in"), { recursive: true }); git(path, "worktree", "move", "--force", "--force", copy, join(away, "in/review")); chmodSync(away, 0); return away; },
    ({ folder }) => { chmodSync(folder, 0); return folder; },
    ({ registry }) => { const at = join(registry, readdirSync(registry)[0]); chmodSync(at, 0); return at; },
    ({ folder }) => { rmSync(folder, { recursive: true }); writeFileSync(folder, "mine"); },
  ]) {
    const scene = project();
    const { commit, made, path, registry } = scene;
    await detach(path, commit, made);
    for (const name of readdirSync(registry)) utimesSync(join(registry, name, "locked"), 0, 0);
    const closed = close(scene, join(dir, `closed-${count}`));
    try {
      assert.equal(await withDetached(path, commit, (at) => readFileSync(join(at, "a.txt"), "utf8")), "reviewed\n");
    } finally {
      if (closed) chmodSync(closed, 0o700);
    }
  }
});

test("a run knows its copy where T3's data directory lies elsewhere by now, and where a person registered a copy of the copy", async () => {
  const { commit, made, path } = project();
  const [one, two, home] = ["one", "two", "home"].map((name) => join(dir, `${name}-${count}`));
  mkdirSync(one);
  symlinkSync(one, home);
  const linked = { ...made, path: join(home, "reading/review") };
  await detach(path, commit, linked);
  renameSync(one, two);
  rmSync(home);
  symlinkSync(two, home);
  assert.equal(await detach(path, commit, linked), linked.path);
  assert.equal(readFileSync(join(linked.path, "a.txt"), "utf8"), "reviewed\n");
  await dropDetached(linked);
  assert.deepEqual(readdirSync(join(two, "reading")), []);
  // `git worktree repair` gives the registration to the folder it is told.
  const mine = join(dir, `mine-${count}`);
  await detach(path, commit, made);
  cpSync(made.path, mine, { recursive: true });
  git(path, "worktree", "repair", mine);
  await dropDetached(made);
  assert.deepEqual([existsSync(made.path), git(mine, "rev-parse", "HEAD")], [false, commit]);
});

test("a folder that somebody copied to the place of a copy, or an empty one there, is theirs", async () => {
  const { commit, made, copy, folder, path, registry } = project();
  await detach(path, commit, made);
  // It has the files and the link of the copy, which lies elsewhere by now.
  renameSync(copy, `${copy}-moved`);
  cpSync(`${copy}-moved`, copy, { recursive: true });
  writeFileSync(join(copy, "a.txt"), "edited\n");
  await assert.rejects(dropDetached(made), /was not made by this workflow, so it stays/);
  assert.equal(readFileSync(join(copy, "a.txt"), "utf8"), "edited\n");
  for (const at of [copy, `${copy}-moved`]) rmSync(at, { recursive: true });
  // An empty folder is in nobody's way. The registration of the copy goes, and a new copy can take the folder.
  await detach(path, commit, made);
  rmSync(copy, { recursive: true });
  mkdirSync(copy);
  assert.equal(await removeDetached(made), false);
  assert.deepEqual([readdirSync(folder), readdirSync(copy), readdirSync(registry)], [["review"], [], []]);
  assert.equal(await detach(path, commit, made), copy);
  await dropDetached(made);
  assert.deepEqual([readdirSync(folder), readdirSync(registry)], [[], []]);
});

test("a worktree whose folder is away keeps its registration while copies come and go", async () => {
  const { commit, made, path } = project();
  const drive = join(dir, `drive-${count}`);
  git(path, "worktree", "add", "-qb", "travelling", drive);
  renameSync(drive, `${drive}-away`);
  await detach(path, commit, made);
  await dropDetached(made);
  assert.equal(await withDetached(path, commit, (at) => readFileSync(join(at, "a.txt"), "utf8")), "reviewed\n");
  assert.deepEqual(await listed(path), [drive]);
  renameSync(`${drive}-away`, drive);
  assert.equal(git(drive, "branch", "--show-current"), "travelling");
});

test("a copy cut short at any moment is made anew and leaves no registration behind", async () => {
  const { commit, made, copy, folder, path, registry } = project();
  // What a stop leaves: of the creation from its first write on, and of the removal, which takes the link to the
  // registration last of the files, then the folder and then the registration.
  const own = () => join(registry, readdirSync(registry)[0]);
  const clear = () => { for (const name of readdirSync(copy)) rmSync(join(copy, name), { recursive: true }); };
  const moments = {
    "before Git wrote where the copy is": () => { rmSync(copy, { recursive: true }); rmSync(join(own(), "gitdir")); },
    "before the folder had its link": () => clear(),
    "before the registration was whole": () => { rmSync(join(own(), "commondir")); rmSync(join(own(), "HEAD")); },
    "while the files came": () => { rmSync(join(copy, "a.txt")); writeFileSync(join(copy, "half"), "written"); },
    "while the files went": () => rmSync(join(copy, "docs"), { recursive: true }),
    "after the last file": () => clear(),
    "after the folder": () => rmSync(copy, { recursive: true }),
    "after the registration": () => { rmSync(copy, { recursive: true }); rmSync(own(), { recursive: true }); },
  };
  for (const [moment, stop] of Object.entries(moments))
    for (const next of [() => detach(path, commit, made), () => removeDetached(made)]) {
      await detach(path, commit, made);
      stop();
      if (await next() === copy) {
        assert.deepEqual(readdirSync(copy).sort(), [".git", "a.txt", "docs"], moment);
        assert.deepEqual(await listed(path), [copy], moment);
        await dropDetached(made);
      }
      assert.deepEqual([readdirSync(registry), readdirSync(folder)], [[], []], moment);
    }
});

test("a removal that fails on a file goes on the next time, for the copy still proves whose it is", async () => {
  const { commit, made, copy, folder, path } = project();
  await detach(path, commit, made);
  chmodSync(join(copy, "docs"), 0o500);
  await assert.rejects(removeDetached(made), /EACCES/);
  chmodSync(join(copy, "docs"), 0o700);
  assert.equal(await removeDetached(made), false);
  assert.deepEqual([readdirSync(folder), await listed(path)], [[], []]);
});

test("the next copy forgets a look that was interrupted a day after it lost its folder, and no other copy", async () => {
  const { commit, made, copy, folder, of, path, registry } = project();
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
  await detach(path, commit, made);
  assert.deepEqual((await listed(path)).sort(), [left, copy].sort());
  // A folder that only seems to be gone, for one in use can be out of reach of this process.
  rmSync(join(left, ".."), { recursive: true });
  utimesSync(join(registry, "checkout", "locked"), new Date(), new Date());
  const next = of(join(folder, "next"));
  await detach(path, commit, next);
  assert.equal((await listed(path)).length, 3);
  await dropDetached(next);
  yesterday();
  await detach(path, commit, next);
  assert.deepEqual((await listed(path)).sort(), [copy, join(folder, "next")].sort());
  for (const one of [made, next]) await dropDetached(one);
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
  const { commit, made, path } = project();
  await waitsFor(path, () => detach(path, commit, made), "the copy", { changes: true });
  assert.equal((await waitsFor(path, () => worktreesIn(path), "the list")).length, 2);
  await waitsFor(path, () => dropDetached(made), "the removal", { changes: true });
  assert.deepEqual(await listed(path), []);
});

test("copies come and go in parallel, in several processes, beside a slow reader, and each stays whole until it goes", async () => {
  const { commit, made, copy, path, folder, registry } = project();
  git(path, "worktree", "add", "-qb", "neighbour", join(dir, "neighbour"));
  await detach(path, commit, made); // the reader that stays
  const worker = `
    import { existsSync } from "node:fs";
    import { worktreesIn } from ${JSON.stringify(new URL("../../workflows/src/git/registry.mjs", import.meta.url).href)};
    import { detach, dropDetached, newMark } from ${JSON.stringify(new URL("../../workflows/src/git/snapshot.mjs", import.meta.url).href)};
    const [path, commit, folder, name] = process.argv.slice(1);
    for (let round = 0; round < 5; round++) await Promise.all([1, 2, 3, 4].map(async (i) => {
      const copy = folder + "/" + name + i;
      const made = { path: copy, common: path + "/.git", mark: newMark() };
      await detach(path, commit, made);
      if (!existsSync(copy + "/a.txt") || !(await worktreesIn(path)).some((entry) => entry.path === copy)) throw new Error(copy + " is not whole");
      await dropDetached(made);
    }));`;
  const ended = await Promise.all(["a", "b", "c"].map(async (name) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", worker, path, commit, folder, name], { stdio: ["ignore", "ignore", "pipe"] });
    const [error, [code]] = await Promise.all([text(child.stderr), once(child, "exit")]);
    return [code, error];
  }));
  assert.deepEqual(ended, [[0, ""], [0, ""], [0, ""]]);
  assert.deepEqual((await listed(path)).sort(), [copy, join(dir, "neighbour")].sort());
  assert.equal(readFileSync(join(copy, "a.txt"), "utf8"), "reviewed\n");
  await dropDetached(made);
  assert.deepEqual([readdirSync(registry), existsSync(copy)], [["neighbour"], false]);
});
