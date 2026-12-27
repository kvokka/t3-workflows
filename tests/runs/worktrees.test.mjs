// The worktrees an epic and a program make for themselves, set up by the project's scripts and removed only by their
// creator, and the checkouts an epic borrows. Real repositories, without T3.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fakeGitHub } from "../support/github.mjs";
import { CRASH, provenTo, sandbox, waitsFor } from "../support/repos.mjs";
import { commands, git, NO_CONSENT, records, refused } from "../support/runtime.mjs";

const { dir: tmp, repo, cleanup } = sandbox("worktrees");
after(cleanup);
const { worktreesIn } = await import("../../workflows/src/git/registry.mjs");
const { setupOf } = await import("../../workflows/src/program/places.mjs");
const { lastWord } = await import("../../workflows/src/runs/checkouts.mjs");
const { claim } = await import("../../workflows/src/runs/ownership.mjs");
const { removeWorktree, worktreeOf } = await import("../../workflows/src/runs/worktrees.mjs");

beforeEach(() => {
  records.clear();
  commands.runs = {};
  fakeGitHub("https://github.com/o/shop"); // the program's issue keeps the starting commits of its branches
  T3.runs = () => Effect.succeed([]);
});
// A project whose new worktrees run `first` and then `setup`, which passes once the file `ready` is there. `attempts`
// names each script that ran. `epic` and `program` make the worktree of `epic/test` and of `program/test`; `kept` is
// the folder of a branch.
const scene = (name) => {
  const project = repo(name, { origin: true, files: { ".gitignore": "attempts\nready\n", "t3.json": JSON.stringify({ scripts: [
    { name: "ci", command: "true" },
    { name: "first", command: "echo first >> attempts", runOnWorktreeCreate: true },
    { name: "setup", command: "echo setup >> attempts && test -f ready", runOnWorktreeCreate: true },
  ] }) } });
  git(project, "config", "core.hooksPath", "/dev/null");
  const head = git(project, "rev-parse", "HEAD");
  const kept = (branch) => join(tmp, ".t3", "worktrees", name, branch.replace("/", "-"));
  return {
    project, head, kept,
    epic: (place) => worktreeOf(project, "epic/test", head, place, { id: "test" }).run(),
    program: (id = "test", resume) => setupOf(project, `program/${id}`, "main", "run", resume, "https://github.com/o/shop/issues/1").run(),
  };
};
const attempts = (path) => readFileSync(join(path, "attempts"), "utf8").trim().split("\n");
// The worktree of `make` with its setup passed: the first attempt fails, for want of `ready`.
const setUp = async (make, path) => {
  await assert.rejects(make(), /setup in .* exited 1/);
  writeFileSync(join(path, "ready"), "");
  return make();
};

for (const workflow of ["epic", "program"]) {
  test(`a worktree of the ${workflow} runs the committed setup again until it passes, and then never again`, async () => {
    const { project, head, kept, [workflow]: make } = scene(`setup-${workflow}`);
    const path = kept(`${workflow}/test`);
    await assert.rejects(make(), /setup in .* exited 1/);
    // A local edit left while setup was paused cannot replace the committed commands, and no script overwrites it.
    writeFileSync(join(path, "t3.json"), '{"scripts":[{"name":"setup","command":"echo wrong >> attempts","runOnWorktreeCreate":true}]}');
    await assert.rejects(make(), /changed while its setup waited, and the scripts could overwrite that\. Move your work away/);
    git(path, "restore", "t3.json");
    git(project, "worktree", "unlock", path); // a person can take the lock away, which ends no setup
    await assert.rejects(make(), /setup in .* exited 1/);
    writeFileSync(join(path, "ready"), "");
    const result = workflow === "epic"
      ? { path, base: head, created: true, creator: "epic/test" }
      : { worktree: path, heads: { platform: head }, left: null, bases: { platform: head }, planning: { platform: head }, repos: {}, places: { platform: path }, loop: true };
    assert.deepEqual(await make(), result);
    git(project, "worktree", "lock", "--reason", "owner", path);
    assert.deepEqual(await make(), result);
    assert.ok((await worktreesIn(project)).some((entry) => entry.path === path && entry.lock === "owner"));
    assert.deepEqual(attempts(path), ["first", "setup", "first", "setup", "first", "setup"]);
  });
}

// A project whose setup writes `config` in both of its scripts. The second one needs `ready` beside the worktree. With `cut`
// there it runs the commands in that file before it is done. `stops(n)` comes before the n-th moment of an attempt: a look at
// the worktree, or the start of a shell for a script. Where it holds, the server stops there.
const waiting = (name, [first, second] = ["echo first >> ../ran; printf default > config; printf made > made",
  "echo second >> ../ran; test ! -f ../cut || { printf cut > config; . ../cut; }; printf default > config; test -f ../ready && rm made"], files = {}) => {
  const project = repo(name, { files: { config: "default", ...files, "t3.json": JSON.stringify({ scripts: [
    { name: "ci", command: "true" }, { name: "first", command: first, runOnWorktreeCreate: true }, { name: "second", command: second, runOnWorktreeCreate: true },
  ] }) } });
  git(project, "config", "core.hooksPath", "/dev/null");
  const folder = join(tmp, ".t3", "worktrees", name);
  return {
    project, at: (file) => join(folder, "epic-test", file), beside: (file) => join(folder, file),
    make: async (stops = () => false) => {
      let moments = 0;
      const scripts = [first, second];
      commands.on = (file, args) => (file === "git" ? args.includes("--porcelain=v2") : scripts.some((script) => args.includes(script))) && stops(++moments) ? refused("the server stopped") : undefined;
      return worktreeOf(project, "epic/test", git(project, "rev-parse", "HEAD"), undefined, { id: "test" }).run().finally(() => { commands.on = null; });
    },
  };
};
const read = (path) => existsSync(path) ? readFileSync(path, "utf8") : "";

test("wherever a setup stops, what a person changes in the worktree meanwhile stays, and no script begins before they have moved it away", async () => {
  // One attempt that stops at its n-th moment, and what a person does then. Whether it stopped.
  const interrupted = async ({ at, beside, make }, n, what) => {
    const stopped = await make((look) => look === n).then(assert.fail, ({ message }) => /the server stopped/.test(message));
    const ran = read(beside("ran"));
    await setTimeout(20); // the clock of a file system ticks every few milliseconds
    writeFileSync(at("config"), "private");
    writeFileSync(at("notes"), "mine");
    await assert.rejects(make(), /changed while its setup waited, and the scripts could overwrite that\. Move your work away, then run t3 workflow resume test\./, `${what}, moment ${n}`);
    assert.deepEqual([read(at("config")), read(at("notes")), read(beside("ran"))], ["private", "mine", ran], `${what}, moment ${n}`);
    rmSync(at("notes"));
    git(at("."), "restore", "config");
    return stopped;
  };
  // Before the first look at a new worktree, before the first script and right after it.
  for (const n of [1, 2, 3]) assert.ok(await interrupted(waiting(`fresh-${n}`), n, "new"));
  const scene = waiting("again");
  await assert.rejects(scene.make(), /second in .* exited 1/);
  // After the comparison with the state from before, after the first script, and before the second one. Without a stop both
  // run, and the second one fails.
  for (const n of [2, 3, 4, 0]) assert.equal(await interrupted(scene, n, "again"), n > 0);
  writeFileSync(scene.beside("ready"), "");
  await scene.make();
});

test("what a hook of the project leaves in a new worktree is no change by a person, also for the next attempt", async (t) => {
  const { at, beside, make } = waiting("hooked");
  const hook = join(tmp, "post-checkout");
  writeFileSync(hook, "#!/bin/sh\necho made > made\n", { mode: 0o755 });
  t.after(() => rmSync(hook));
  git(join(tmp, "o/hooked"), "config", "core.hooksPath", tmp);
  await assert.rejects(make((look) => look === 1), /the server stopped/);
  assert.deepEqual([read(at("made")), read(beside("ran"))], ["made\n", ""]);
  writeFileSync(beside("ready"), "");
  await make();
  assert.equal(read(beside("ran")), "first\nsecond\n");
});

test("a folder that a person moved into a new worktree is a change of theirs, and so is one inside a submodule", async () => {
  const theirs = join(tmp, "theirs");
  mkdirSync(theirs);
  writeFileSync(join(theirs, "app"), "private");
  const part = repo("part", { files: { config: "x" } });
  const { project, at, make } = waiting("moved", ["git -c protocol.file.allow=always submodule update -q --init", "printf default > conf/app; printf default > part/config; test -f ../ready"], { "conf/app": "x" });
  git(project, "-c", "protocol.file.allow=always", "submodule", "add", "-q", part, "part");
  git(project, "commit", "-qm", "feat: add a part");
  await assert.rejects(make(() => existsSync(at("conf/app")) && read(at("conf/app")) === "default"), /second in .* exited 1/); // and no look at what it left
  await setTimeout(20);
  rmSync(at("conf"), { recursive: true });
  renameSync(theirs, at("conf"));
  await assert.rejects(make(), /Move your work away/);
  assert.equal(read(at("conf/app")), "private");
  git(at("."), "checkout", "-q", "conf");
  await assert.rejects(make(), /Move your work away/); // the submodule still has what the script left
  git(at("part"), "checkout", "-q", "config");
  await assert.rejects(make(), /exited 1/);
  writeFileSync(at("part/config"), "private");
  await assert.rejects(make(), /Move your work away/);
  assert.equal(read(at("part/config")), "private");
});

test("a person can say that all in a new worktree belongs to its setup, and one without any change needs no word", async () => {
  const { at, beside, make } = waiting("accepted");
  await assert.rejects(make(), /second in .* exited 1/);
  writeFileSync(at("notes"), "mine");
  writeFileSync(beside("ready"), "");
  const said = await make().then(assert.fail, ({ message }) => message);
  const [, key] = /If all of it belongs to the run, first run t3 workflow store set '(accepted\/test\/\w+)' true$/.exec(said) ?? assert.fail(said);
  const ran = read(beside("ran"));
  for (const other of NO_CONSENT) {
    records.set(key, other);
    await assert.rejects(make(), ({ message }) => message === said, JSON.stringify(other));
  }
  assert.deepEqual([read(at("notes")), read(beside("ran"))], ["mine", ran]);
  records.set(key, true);
  writeFileSync(at("notes"), "mine too");
  await assert.rejects(make(), /Move your work away/);
  writeFileSync(at("notes"), "mine");
  await assert.rejects(make(), /with 1 uncommitted paths/); // both scripts ran, and a worktree begins clean
  assert.equal(read(at("notes")), "mine");
  git(at("."), "stash", "-qu");
  await make();
});

// The state of a setup whose second script never came to its end. `how`: what ended it. `lost`: the server stopped too.
const cutShort = async (name, how, lost) => {
  const scene = waiting(name);
  mkdirSync(scene.beside("."), { recursive: true });
  writeFileSync(scene.beside("cut"), how);
  await assert.rejects(scene.make(() => lost && read(scene.beside("ran")).includes("second")), /second in \S+ exited 137: Command failed/);
  assert.deepEqual([read(scene.at("config")), read(scene.at("made"))], ["cut", "made"]);
  rmSync(scene.beside("cut"));
  writeFileSync(scene.beside("ready"), "");
  await setTimeout(20);
  return scene;
};
const BOTH = "first\nsecond\n";

test("a setup goes on after a script that was cut short, with whatever that left, and with nothing that a person changed since", async () => {
  for (const [n, lost] of [true, false].entries()) {
    const { at, beside, make } = await cutShort(`cut-${n}`, "kill -9 $PPID; exit", lost);
    writeFileSync(at("config"), "private");
    await assert.rejects(make(), /changed while its setup waited.*Move your work away/);
    assert.deepEqual([read(at("config")), read(at("made")), read(beside("ran"))], ["private", "made", BOTH]);
    // All that is there comes from the setup then.
    git(at("."), "restore", "config");
    await make();
    assert.deepEqual([read(at("config")), read(beside("ran"))], ["default", BOTH + BOTH]);
  }
  const { at, beside, make } = await cutShort("cut-alone", "kill -9 $PPID; exit", true);
  await make();
  assert.deepEqual([read(at("config")), read(at("made")), read(beside("ran"))], ["default", "", BOTH + BOTH]);
});

test("where the end of a script went down with its shells, a person decides about each uncommitted path before the next script", async () => {
  for (const [n, theirs] of [false, true].entries()) {
    const { at, beside, make } = await cutShort(`down-${n}`, CRASH, true);
    if (theirs) writeFileSync(at("config"), "private");
    const said = await make().then(assert.fail, ({ message }) => message);
    const [, key] = /A script of the setup in \S+ was cut short, so its 2 uncommitted paths can be of the script or of somebody else\..* first run t3 workflow store set '(accepted\/test\/\w+)' true$/.exec(said) ?? assert.fail(said);
    assert.deepEqual([read(at("config")), read(beside("ran"))], [theirs ? "private" : "cut", BOTH]);
    if (theirs) git(at("."), "stash", "-qu");
    else records.set(key, true);
    await make();
    assert.deepEqual([read(at("config")), read(at("made")), read(beside("ran"))], ["default", "", BOTH + BOTH]);
  }
});

test("whenever a person writes into a new worktree during a setup, no script overwrites it", async () => {
  // The scripts have run once, and the second one fails until `ready` is there. In the next attempt a person writes at each
  // moment, right before Git gives the state or the shell of a script starts.
  for (let moment = 1; ; moment++) {
    const { at, beside, make } = waiting(`during-${moment}`);
    await assert.rejects(make(), /second in .* exited 1/);
    writeFileSync(beside("ready"), "");
    let written = false;
    const over = await make((n) => {
      if (n === moment) writeFileSync(at("config"), "private"), written = true;
      return false;
    }).then(() => "", ({ message }) => message);
    if (!written) return assert.deepEqual([moment, over], [7, ""]);
    assert.equal(read(at("config")), "private", `moment ${moment}`);
    assert.match(over, /Move your work away|Expected a clean /, `moment ${moment}`);
  }
});

test("a passed epic removes its own clean worktree at the published commit, and none that moved, changed or is another's", async () => {
  const { project, head, kept, epic } = scene("removed");
  const branch = "epic/test";
  const path = kept(branch);
  await setUp(epic, path);
  // From its creation on the store has how the run knows it.
  const { time: _, repo: __, ...word } = await lastWord(path, branch).run();
  assert.deepEqual(word, { run: "test", at: { head, branch, dirty: 0 } });
  const remove = (at = head) => removeWorktree({ path: project, worktree: path, head: at }, branch, "test").run();
  git(path, "switch", "--detach");
  await assert.rejects(remove(), /Cannot confirm ownership/);
  git(path, "switch", "-qc", "other");
  await assert.rejects(remove(), /Cannot confirm ownership/);
  git(path, "switch", branch);
  commands.runs.test = { run: { status: "waiting", endedAt: null }, steps: [] };
  await assert.rejects(removeWorktree({ path: project, worktree: path, head }, branch, "another").run(), /belongs to run test/);
  writeFileSync(join(path, "notes"), "editing");
  await assert.rejects(remove(), /changed since publication/);
  git(path, "add", "notes");
  git(path, "commit", "-qm", "docs: add notes");
  await assert.rejects(remove(), /changed since publication/);
  assert.ok(existsSync(join(path, "notes")));
  await remove(git(path, "rev-parse", "HEAD"));
  assert.equal(existsSync(path), false);
  assert.equal(await lastWord(path, branch).run(), null);
  assert.equal((await worktreesIn(project)).length, 1);
  // The mark goes with the checkout: one the owner makes at the same path is theirs.
  git(project, "worktree", "add", path, branch);
  await assert.rejects(remove(git(path, "rev-parse", "HEAD")), /Cannot confirm ownership/);
  await assert.rejects(worktreeOf(project, branch, git(path, "rev-parse", "HEAD"), undefined, { id: "test" }).run(), /was not created/);
  assert.equal(git(path, "branch", "--show-current"), branch);
});

test("the worktree of an epic stays while a repository that Git ignores there has work of its own, and a copy of a remote doesn't keep it", async () => {
  const { project, kept, epic } = scene("nested");
  const branch = "epic/test";
  const path = kept(branch);
  await setUp(epic, path);
  writeFileSync(join(path, ".gitignore"), "attempts\nready\nbuilt/\n");
  git(path, "add", ".gitignore");
  git(path, "commit", "-qm", "chore: ignore the build");
  const head = git(path, "rev-parse", "HEAD");
  const remove = () => removeWorktree({ path: project, worktree: path, head }, branch, "test").run();
  const nested = join(path, "built/deps/lib");
  const put = (name, text = "mine") => writeFileSync(join(nested, name), text);
  const commit = (...more) => git(nested, ...more, "commit", "-q", "--allow-empty", "-m", "docs: mine");
  const outside = join(path, "..", "outside");
  // Each kind of work that the clone can have, or that Git can't rule out.
  for (const work of [
    () => put("notes"),
    () => { git(nested, "config", "status.showUntrackedFiles", "no"); put("notes"); },
    () => { git(nested, "update-index", "--assume-unchanged", "t3.json"); put("t3.json"); },
    // An edit of the same length and time, where a setting of the person has Git trust both.
    async () => {
      const file = join(nested, "t3.json"), old = new Date(0), text = readFileSync(file, "utf8");
      git(nested, "config", "core.trustctime", "false");
      utimesSync(file, old, old);
      git(nested, "update-index", "--refresh");
      await setTimeout(1010); // Git compares the time of a change by whole seconds
      put("t3.json", text.replace(/./, "["));
      utimesSync(file, old, old);
      assert.equal(git(nested, "status", "--porcelain"), "");
    },
    () => commit(),
    () => { git(nested, "switch", "-q", "--detach"); commit(); git(nested, "switch", "-q", "-"); },
    () => { commit(); git(nested, "tag", "mine"); git(nested, "reset", "-q", "--hard", "HEAD~"); },
    () => { put("notes"); git(nested, "stash", "-qu"); },
    () => { git(nested, "switch", "-qc", "aside"); commit(); git(nested, "switch", "-q", "-"); },
    () => git(nested, "worktree", "add", "-q", "--detach", outside),
    () => mkdirSync(join(nested, ".git/modules/part"), { recursive: true }),
    () => git(nested, "remote", "remove", "origin"),
    () => { rmSync(nested, { recursive: true }); git(path, "clone", "-q", "--bare", project, nested); },
  ]) {
    git(path, "clone", "-q", project, nested);
    await work();
    await assert.rejects(remove(), /^Error: built\/deps\/lib in \S+ is a repository that can have work of its own$/, String(work));
    rmSync(nested, { recursive: true });
    rmSync(outside, { recursive: true, force: true });
  }
  git(path, "clone", "-q", project, nested);
  // Git keeps such a one out of its status, since it tracks the files of the folder here as well.
  mkdirSync(join(path, "src"));
  writeFileSync(join(path, "src/app"), "work");
  git(path, "add", "src");
  git(path, "commit", "-qm", "feat: app");
  const later = () => removeWorktree({ path: project, worktree: path, head: git(path, "rev-parse", "HEAD") }, branch, "test").run();
  git(join(path, "src"), "init", "-q");
  git(join(path, "src"), "add", ".");
  git(join(path, "src"), "commit", "-qm", "docs: mine");
  assert.equal(git(path, "status", "--porcelain"), "");
  await assert.rejects(later(), /^Error: src in \S+ is a repository that can have work of its own$/);
  rmSync(join(path, "src/.git"), { recursive: true });
  await later();
  assert.equal(existsSync(path), false);
});

// A fetch in any worktree holds that lock.
for (const [what, act] of [
  ["another worktree at its place", ({ project, path }) => {
    git(project, "worktree", "move", path, `${path}-kept`);
    git(project, "worktree", "add", "-q", "-b", "personal", path);
  }],
  ["another branch", ({ path }) => git(path, "switch", "-qc", "personal")],
  ["a repository of its own", ({ path }) => { git(path, "init", "-q", "built"); git(join(path, "built"), "commit", "-q", "--allow-empty", "-m", "docs: mine"); }],
]) test(`a worktree that gets ${what} while its removal waits for a lock stays`, async () => {
  const { project, kept, epic } = scene(`waiting-${what.split(" ").at(-1)}`);
  const branch = "epic/test";
  const path = kept(branch);
  await setUp(epic, path);
  writeFileSync(git(path, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"), "built/\nmine\n");
  const head = git(path, "rev-parse", "HEAD");
  const { promise: began, resolve } = Promise.withResolvers();
  commands.on = (file, args) => { if (file === "sh" && args.includes("remove")) resolve(); };
  const meanwhile = async () => {
    await began;
    await setTimeout(50);
    act({ project, path });
    writeFileSync(join(path, "mine"), "personal");
  };
  const removed = () => removeWorktree({ path: project, worktree: path, head }, branch, "test").run();
  await assert.rejects(waitsFor(project, removed, "the removal", { changes: true, meanwhile }).finally(() => { commands.on = null; }), /Another worktree took the place|changed while a command waited|can have work of its own/);
  assert.equal(readFileSync(join(path, "mine"), "utf8"), "personal");
});

test("the worktree of an epic stays while the folder of a submodule that nobody fetched has a file", async () => {
  const { project, kept, epic } = scene("unfetched");
  const branch = "epic/test";
  const path = kept(branch);
  await setUp(epic, path);
  git(path, "update-index", "--add", "--cacheinfo", `160000,${git(path, "rev-parse", "HEAD")},part`);
  git(path, "commit", "-qm", "feat: add a part");
  mkdirSync(join(path, "part"));
  writeFileSync(join(path, "part/notes"), "mine");
  assert.equal(git(path, "status", "--porcelain"), "");
  const remove = () => removeWorktree({ path: project, worktree: path, head: git(path, "rev-parse", "HEAD") }, branch, "test").run();
  await assert.rejects(remove(), /^Error: The folder of the submodule part in \S+ has files that Git does not show$/);
  assert.equal(readFileSync(join(path, "part/notes"), "utf8"), "mine");
});

test("a worktree is made, borrowed and removed only once no other process has those of the repository in hand", async () => {
  const { project, head, kept } = scene("held");
  const place = { path: project, worktree: kept("epic/held"), head };
  const branch = "epic/held";
  const made = () => worktreeOf(project, branch, head, undefined, { id: "held" }).run();
  await assert.rejects(waitsFor(project, made, "the new worktree", { changes: true }), /setup in .* exited 1/);
  writeFileSync(join(place.worktree, "ready"), "");
  await waitsFor(project, made, "the end of its setup");
  await waitsFor(project, () => worktreeOf(project, "epic/lent", head, place.worktree, { id: "held" }).run(), "the switch");
  git(place.worktree, "switch", "-q", branch);
  await waitsFor(project, () => removeWorktree(place, branch, "held").run(), "the removal", { changes: true });
  assert.equal((await worktreesIn(project)).length, 1);
});

test("an epic borrows a clean checkout onto its branch, again after a failed hook, and never sets it up", async () => {
  const { project, head, kept, program } = scene("borrowed");
  const path = kept("program/test");
  const result = await setUp(program, path);
  const borrow = () => worktreeOf(project, "epic/build001", head, path, { id: "run" }).run();
  const hook = join(tmp, "post-checkout");
  git(project, "config", "core.hooksPath", tmp);
  writeFileSync(hook, "#!/bin/sh\necho failed >&2\nexit 9\n", { mode: 0o755 });
  for (let i = 0; i < 2; i++) await assert.rejects(borrow(), /failed/);
  writeFileSync(hook, "#!/bin/sh\necho fixed >> attempts\n");
  for (let i = 0; i < 2; i++) assert.deepEqual(await borrow(), { path, base: head, created: false });
  assert.deepEqual(attempts(path), ["first", "setup", "first", "setup", "fixed"]);
  assert.equal(git(path, "branch", "--show-current"), "epic/build001");
  // The program takes it back only from a build it knows, and only onto its own branch.
  const resume = { repos: {}, heads: { platform: head }, builds: [{ id: "build001", workflow: "epic", key: "test/m1" }] };
  await assert.rejects(program(), /Unexpected branch/);
  git(path, "branch", "personal-work");
  writeFileSync(hook, "#!/bin/sh\ngit symbolic-ref HEAD refs/heads/personal-work\n");
  await assert.rejects(program("test", resume), /personal-work/);
  git(project, "config", "core.hooksPath", "/dev/null");
  git(path, "switch", "epic/build001");
  assert.deepEqual(await program("test", resume), result);
  assert.equal(git(path, "branch", "--show-current"), "program/test");
  assert.deepEqual(attempts(path), ["first", "setup", "first", "setup", "fixed"]);
});

test("a worktree that took the place of the one a program lent stays on its branch, and the epic starts nothing there", async () => {
  const { project, head, kept, program } = scene("lent");
  const path = kept("program/test");
  await setUp(program, path);
  await claim(path, { id: "run" }).run();
  commands.runs.run = { run: { status: "waiting", endedAt: null }, steps: [] };
  records.set("children/epic/test/m1", { parent: "run", workflow: "epic", key: "test/m1", id: "child" });
  const borrow = (more = { lender: "program/test" }) => worktreeOf(project, "epic/child", head, path, { id: "child", parent: "run", workflow: "epic", key: "test/m1", ...more }).run();
  const replace = (...add) => {
    git(project, "worktree", "remove", "--force", path);
    git(project, "worktree", "add", "-q", ...add);
  };
  replace("-b", "personal", path);
  for (const more of [{ lender: "program/test" }, {}]) await assert.rejects(borrow(more), /was not created by program\/test, so nothing in it changes|did not say who made/);
  assert.deepEqual([git(path, "branch", "--show-current"), git(project, "branch", "--list", "epic/child")], ["personal", ""]);
  // Even one on the branch of the program itself is another's.
  git(path, "switch", "-q", "--detach");
  replace(path, "program/test");
  await assert.rejects(borrow(), /was not created by/);
  assert.equal(git(path, "branch", "--show-current"), "program/test");
  provenTo(path, "program/test");
  assert.deepEqual(await borrow(), { path, base: head, created: false, creator: "program/test" });
  // The place changes after the check of the epic and before Git moves the branch.
  git(path, "switch", "-q", "program/test");
  const { on } = commands;
  commands.on = (file, args) => {
    if (file === "sh" && args.at(-6) === "checkout") replace(path, "personal");
  };
  try {
    await assert.rejects(borrow(), /Another worktree took its place/);
  } finally {
    commands.on = on;
  }
  assert.equal(git(path, "branch", "--show-current"), "personal");
});

test("a checkout lent to an epic is never moved to a branch left at another commit, nor to one of another repository", async () => {
  const { project, head } = scene("stale");
  git(project, "branch", "epic/stale", head);
  git(project, "commit", "--allow-empty", "-qm", "test: go on");
  const base = git(project, "rev-parse", "HEAD");
  await assert.rejects(worktreeOf(project, "epic/stale", base, project, { id: "stale" }).run(), /epic\/stale .* is no longer at/);
  assert.equal(git(project, "branch", "--show-current"), "main");
  for (const place of [repo("neighbour"), join(tmp, "nowhere")])
    assert.deepEqual(await worktreeOf(project, "epic/new", base, place, { id: "new" }).run(), { stop: `${place} is no worktree of ${project}` });
  assert.equal(git(project, "branch", "--list", "epic/new"), "");
});

test("a worktree the owner made at the program's path is left as it is, and the program gets no branch", async () => {
  const { project, kept, program } = scene("foreign");
  const foreign = kept("program/test");
  git(project, "worktree", "add", "-b", "owner", foreign);
  writeFileSync(join(foreign, "pending"), "editing");
  await assert.rejects(program(), /was not created/);
  assert.equal(git(foreign, "status", "--porcelain"), "?? pending");
  assert.equal(git(foreign, "stash", "list"), "");
  assert.equal(git(project, "branch", "--list", "program/test"), "");
});

test("the word of a person holds for the state that the error describes, so a change since then brings a new command", async () => {
  const { at, make } = await cutShort("mixed", CRASH, true);
  writeFileSync(at("extra"), "mine");
  const keyOf = async () => /store set '([^']+)' true/.exec(await make().then(assert.fail, ({ message }) => message))[1];
  const first = await keyOf();
  rmSync(at("extra"));
  records.set(first, true);
  const second = await keyOf();
  assert.notEqual(second, first);
  records.set(second, true);
  await make();
});

test("a script that waited beside a change names the run to resume", async () => {
  const s = waiting("locked");
  await assert.rejects(s.make(n => {
    if (n === 2) writeFileSync(s.at("notes"), "mine");
    return false;
  }), /changed while a command waited.*resume test/);
});
