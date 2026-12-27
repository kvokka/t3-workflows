// The way home of a checkout with uncommitted work. A person follows the advice of each error as it stands, and no second one asks for what the first had
// taken away. Nothing that Git ignored goes into a stash.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { program, store } from "../support/left.mjs";
import { wordKey } from "../support/records.mjs";
import { git, records } from "../support/runtime.mjs";

const { beforeTaking } = await import("../../workflows/src/program/left.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { home } = await import("../../workflows/src/program/places.mjs");

// `[what, make, advise]`: what a run left, and what a person does by the advice of each error in turn.
const moveAway = (name) => (s, advice) => { assert.match(advice, /^Move it away/); renameSync(join(s.path, name), join(s.dir, `away-${name.replaceAll("/", "-")}`)); };
const follow = (pattern) => (s, advice) => execFileSync("sh", ["-ec", pattern.exec(advice)?.[1] ?? assert.fail(advice)], { stdio: "pipe" });
const folderInPlace = (name, change) => (s) => {
  if (change) s.write(name, change), s.git("add", name);
  rmSync(join(s.path, name));
  mkdirSync(join(s.path, name));
  s.write(`${name}/part`, "work");
};
const commitIndex = (s, advice) => { assert.match(advice, /, or commit what the index has$/); s.git("commit", "-qm", "docs: keep the text of the index"); };
for (const [what, make, advise, kept] of [
  ["whose ends of lines an attribute changes", (s) => { s.write(".gitattributes", "*.txt text eol=lf\n"); s.git("add", "."); s.git("commit", "-qm", "chore: ends of lines"); s.write("draft.txt", "one\r\n"); }, [moveAway("draft.txt")], []],
  ["that a setting of Git refuses", (s) => { s.write(".gitattributes", "*.txt text eol=lf\n"); s.git("add", "."); s.git("commit", "-qm", "chore: ends of lines"); s.git("config", "core.safecrlf", "true"); s.write("draft.txt", "one\r\n"); }, [(s) => rmSync(join(s.path, "draft.txt"))], []],
  ["in a repository of its own", (s) => { mkdirSync(join(s.path, "nested")); git(join(s.path, "nested"), "init", "-q"); s.write("nested/work", "mine"); }, [moveAway("nested")], []],
  ["in a folder that took the place of a new file in the index, which goes away", folderInPlace("draft", "index-only"), [moveAway("draft"), follow(/^Run (git .*?) to get it back, or /)], [["stash:draft", "index-only"]]],
  ["in a folder that took the place of a new file in the index, which goes too", folderInPlace("draft", "index-only"), [moveAway("draft"), follow(/ to get it back, or (git .*?) to leave it out$/)], []],
  ["in a folder that took the place of a new file in the index", folderInPlace("draft", "index-only"), [commitIndex, follow(/, or run (git .*?) to keep it/)], [["epic/11111111:draft", "index-only"], ["stash:draft/part", "work"]]],
  ["in a folder that took the place of a file with a staged edit", folderInPlace("f", "index-only"), [commitIndex, follow(/, or run (git .*?) to keep it/)], [["epic/11111111:f", "index-only"], ["stash:f/part", "work"]]],
]) test(`the errors about work ${what} lead a recovery on, one after the other, and none asks for what another one had moved away`, async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.git("switch", "-q", "epic/11111111");
  make(s);
  s.write("notes", "work");
  records.set(wordKey(s.path, "epic/11111111"), { run: "one", repo: realpathSync(join(s.path, ".git")), at: await tree(s.path).run(), time: Date.now() });
  const going = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
  const { time } = records.get(wordKey(s.path, "epic/11111111"));
  for (const act of advise) {
    const { message, advice } = await going().then(assert.fail, (cause) => cause);
    const word = records.get(wordKey(s.path, "epic/11111111"));
    assert.deepEqual([word.run, word.time], ["one", time], "a stash since then can have the work");
    assert.match(message, /^(?:No stash can keep |Git can't take an uncommitted file in )/);
    act(s, advice);
  }
  await going();
  for (const [name, text] of [...kept, ["stash^3:notes", "work"]]) assert.equal(s.git("show", name), text);
});

test("a recovery asks nobody about a file that the index only meant to have, gone when its run ended or taken out after the stash", async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.git("switch", "-q", program);
  s.write("built", "of the program");
  s.git("add", "built");
  s.git("commit", "-qm", "feat: build");
  s.git("switch", "-q", "epic/11111111");
  s.write("draft", "work");
  s.git("add", "-N", "draft");
  rmSync(join(s.path, "draft"));
  s.write("notes", "work");
  // Git ignores another one of these, which stays in the folder.
  s.write("local", "work");
  s.git("add", "-N", "local");
  records.set(wordKey(s.path, "epic/11111111"), { run: "one", repo: realpathSync(join(s.path, ".git")), at: await tree(s.path).run(), time: Date.now() });
  s.write(".git/info/exclude", "built\nlocal\n");
  s.write("built", "of a person");
  const going = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
  await assert.rejects(going(), /Git would write over built/);
  assert.equal(s.git("ls-files", "draft", "local"), "");
  assert.equal(readFileSync(join(s.path, "local"), "utf8"), "work");
  for (const file of ["built", "local"]) rmSync(join(s.path, file));
  await going();
  assert.equal(s.git("branch", "--show-current"), program);
});

for (const [what, begin] of [
  ["merge", (s) => s.git("merge", program)],
  ["cherry-pick", (s) => s.git("cherry-pick", program)],
  ["revert", (s) => { s.git("commit", "-q", "--allow-empty", "-m", "docs: more"); s.write("f", "two"); s.git("commit", "-qam", "two"); s.git("revert", "--no-edit", "HEAD~2"); }],
]) test(`a recovery asks nobody about a ${what} with a conflict that a person took back by the command of its error`, async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.write("f", "roadmap");
  s.write("beside", "of the program");
  s.git("add", ".");
  s.git("commit", "-qam", "roadmap");
  s.git("switch", "-q", "epic/11111111");
  assert.throws(() => begin(s));
  s.write("notes", "work");
  assert.match(s.git("status", "--porcelain"), /^UU f$/m);
  records.set(wordKey(s.path, "epic/11111111"), { run: "one", repo: realpathSync(join(s.path, ".git")), at: await tree(s.path).run(), time: Date.now() });
  const going = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
  const { message, advice } = await going().then(assert.fail, (cause) => cause);
  assert.equal(message, `Nobody has ended the ${what} in ${s.path}`);
  execFileSync("sh", ["-ec", /.* Then run (git .*? --abort)$/.exec(advice)[1]], { stdio: "pipe" });
  await going();
  assert.equal(s.git("show", "stash^3:notes"), "work");
});

test("a file that Git ignored before a person took a merge back with the rule for it goes to no stash", async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.write("f", "roadmap");
  s.git("commit", "-qam", "roadmap");
  s.git("switch", "-q", "epic/11111111");
  assert.throws(() => s.git("merge", program));
  s.write(".gitignore", ".env\n");
  s.git("add", ".gitignore");
  s.write(".env", "local");
  s.write("notes", "work");
  records.set(wordKey(s.path, "epic/11111111"), { run: "one", repo: realpathSync(join(s.path, ".git")), at: await tree(s.path).run(), time: Date.now() });
  const going = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
  await assert.rejects(going(), /Nobody has ended the merge/);
  s.git("merge", "--abort");
  await assert.rejects(going(), /Git ignored \.env in /);
  rmSync(join(s.path, ".env"));
  await going();
  assert.equal(s.git("stash", "show", "--include-untracked", "--name-only"), "notes");
});

for (const recorded of [true, false]) test(`a file that Git ignored by a commit of a cherry-pick goes to no stash once a person took that back${recorded ? "" : ", also without a word of the run before"}`, async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.write(".gitignore", ".env\n");
  s.git("add", ".gitignore");
  s.git("commit", "-qm", "chore: ignore the settings");
  s.write("f", "roadmap");
  s.git("commit", "-qam", "roadmap");
  s.git("switch", "-q", "epic/11111111");
  assert.throws(() => s.git("cherry-pick", `${program}~`, program));
  s.write(".env", "local");
  assert.equal(s.git("status", "--porcelain"), "UU f");
  if (recorded) records.set(wordKey(s.path, "epic/11111111"), { run: "one", repo: realpathSync(join(s.path, ".git")), at: await tree(s.path).run(), time: Date.now() });
  const going = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
  await assert.rejects(going(), /Nobody has ended the cherry-pick/);
  s.git("cherry-pick", "--abort");
  await assert.rejects(going(), /Git ignored \.env in /);
  assert.equal(readFileSync(join(s.path, ".env"), "utf8"), "local");
  rmSync(join(s.path, ".env"));
  await going();
  assert.equal(s.git("stash", "list"), "");
});

for (const recorded of [true, false]) test(`a file that Git ignored by a commit of a cherry-pick that stopped at an empty one goes to no stash${recorded ? "" : ", also without a word of the run before"}`, async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.write(".gitignore", ".env\n");
  s.git("add", ".gitignore");
  s.git("commit", "-qm", "chore: ignore the settings");
  s.write("f", "one");
  s.git("commit", "-qam", "the same");
  s.git("switch", "-q", "epic/11111111");
  assert.throws(() => s.git("cherry-pick", `${program}~`, program));
  s.write(".env", "local");
  assert.equal(s.git("status", "--porcelain"), "");
  if (recorded) records.set(wordKey(s.path, "epic/11111111"), { run: "one", repo: realpathSync(join(s.path, ".git")), at: await tree(s.path).run(), time: Date.now() });
  const going = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
  await assert.rejects(going(), /Nobody has ended the cherry-pick/);
  s.git("cherry-pick", "--abort");
  await assert.rejects(going(), /Git ignored \.env in /);
  rmSync(join(s.path, ".env"));
  await going();
  assert.equal(s.git("stash", "list"), "");
});

test("a file whose name has a credential goes to no stash either once the rule that ignored it has gone, and the store never has that name", async (t) => {
  const s = store();
  process.env.NPM_TOKEN = "sample-stub-123";
  t.after(() => { delete process.env.NPM_TOKEN; });
  s.branch("epic/11111111", "one");
  s.git("switch", "-q", "epic/11111111");
  s.git("rm", "-q", "f");
  s.git("commit", "-qm", "feat: remove the sample");
  s.write(".gitignore", "f\n.cache-*\n");
  for (const file of ["f", ".cache-sample-stub-123"]) s.write(file, "local");
  const going = () => home(s.path, program, ["epic/11111111"], "next").run();
  await assert.rejects(going(), /Git would write over f/);
  rmSync(join(s.path, "f"));
  await assert.rejects(going(), /Git ignored \.cache-\[secret\] in /);
  assert.equal(s.git("stash", "list").split("\n").length, 1);
  assert.doesNotMatch(JSON.stringify([...records]), /sample-stub/);
});

test("the error of a merge that nobody has ended says what the way back can delete, and a cherry-pick with nothing left goes on by its command", async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.write("f", "roadmap");
  s.git("commit", "-qam", "roadmap");
  s.git("switch", "-q", "epic/11111111");
  const going = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
  assert.throws(() => s.git("merge", program));
  const said = await going().then(assert.fail, (cause) => cause);
  assert.match(said.advice, /^Resolve the conflicts in f and stage these files\. Then run git -C \S+ commit --no-edit to end it\. To take it back, first copy what you need from there, since Git resets each staged file and can write over an ignored one\. Then run git -C \S+ merge --abort$/);
  s.git("merge", "--abort");
  s.write("f", "roadmap");
  s.git("commit", "-qam", "the same");
  assert.throws(() => s.git("cherry-pick", program));
  const { advice } = await going().then(assert.fail, (cause) => cause);
  execFileSync("sh", ["-ec", /^Run (git .*?) to end it\./.exec(advice)[1]], { stdio: "pipe" });
  await going();
  assert.equal(s.git("branch", "--show-current"), program);
});

test("a file that the index only meant to have before a rule ignored it goes to no stash", async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.git("switch", "-q", "epic/11111111");
  s.git("rm", "-q", "f");
  s.git("commit", "-qm", "feat: remove the sample");
  s.write(".env", "local");
  s.git("add", "-N", ".env");
  s.write(".gitignore", ".env\n");
  s.write(".git/info/exclude", "f\n");
  s.write("f", "local");
  records.set(wordKey(s.path, "epic/11111111"), { run: "one", repo: realpathSync(join(s.path, ".git")), at: await tree(s.path).run(), time: Date.now() });
  const going = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
  await assert.rejects(going(), /Git would write over f/);
  rmSync(join(s.path, "f"));
  await assert.rejects(going(), /Git ignored \.env in /);
  assert.equal(s.git("stash", "list").split("\n").length, 1);
});

test("a recovery asks once about a local file under the name of one that the work no longer tracks", async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.git("switch", "-q", "epic/11111111");
  s.git("rm", "-q", "--cached", "f");
  s.write(".gitignore", "f\n");
  s.write("f", "local");
  records.set(wordKey(s.path, "epic/11111111"), { run: "one", repo: realpathSync(join(s.path, ".git")), at: await tree(s.path).run(), time: Date.now() });
  const going = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
  await assert.rejects(going(), /Git ignores f in \S+, and a stash would take it/);
  renameSync(join(s.path, "f"), join(s.dir, "local"));
  await going();
  assert.deepEqual([s.git("stash", "show", "--include-untracked", "--name-only"), s.file()], [".gitignore\nf", "merged"]);
});

test("a source beside a file that Git ignores goes to a later stash, also in a folder that had nothing else before", async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.git("switch", "-q", "epic/11111111");
  s.write(".gitignore", "*.log\nf\n");
  mkdirSync(join(s.path, "src"));
  s.write("src/build.log", "local");
  s.git("rm", "-q", "f");
  s.git("commit", "-qm", "feat: remove the sample");
  s.write("f", "local");
  const going = () => home(s.path, program, ["epic/11111111"], "next").run();
  await assert.rejects(going(), /Git would write over f/);
  rmSync(join(s.path, "f"));
  s.write("src/main.js", "work");
  const { message } = await going().then(assert.fail, (cause) => cause);
  assert.match(message, /^Git ignored src\/build\.log in /);
  rmSync(join(s.path, "src/build.log"));
  await going();
  assert.equal(s.git("show", "stash^3:src/main.js"), "work");
});

test("a file that Git ignored before a stash took the rule for it goes to no later stash, and waits for a person", async () => {
  for (const [i, change] of [(s) => s.write(".gitignore", "f\n.env\ncache/\n"), (s) => { s.write(".gitignore", "f\n.env\ncache/\n"); s.git("add", ".gitignore"); }].entries()) {
    const s = store();
    s.branch("epic/11111111", "one");
    s.git("switch", "-q", "epic/11111111");
    s.git("rm", "-q", "f");
    s.git("commit", "-qm", "feat: remove the sample");
    change(s);
    for (const file of ["f", ".env"]) s.write(file, "local");
    mkdirSync(join(s.path, "cache"));
    s.write("cache/one", "local");
    records.set(wordKey(s.path, "epic/11111111"), { run: "one", repo: realpathSync(join(s.path, ".git")), at: await tree(s.path).run(), time: Date.now() });
    const going = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
    await assert.rejects(going(), /Git would write over f/);
    rmSync(join(s.path, "f"));
    for (const [files, act] of [[".env, cache/", () => s.write(".git/info/exclude", ".env\n")], ["cache/", () => renameSync(join(s.path, "cache"), join(s.dir, `cache-${i}`))]]) {
      const { message, advice } = await going().then(assert.fail, (cause) => cause);
      assert.equal(message, `Git ignored ${files} in ${s.path}, and the rule for that has gone`);
      assert.equal(advice, `Move that away, or give each of these a line in ${join(realpathSync(s.path), ".git/info/exclude")}`);
      act();
    }
    // Another stash changes nothing in that, also while the file is elsewhere.
    s.write(".git/info/exclude", ".env\nf\n");
    s.write("f", "local");
    s.write(i ? ".gitignore" : "late", "work\n");
    renameSync(join(s.path, ".env"), join(s.dir, "env"));
    await assert.rejects(going(), /Git would write over f/);
    rmSync(join(s.path, "f"));
    renameSync(join(s.dir, "env"), join(s.path, ".env"));
    s.write(".git/info/exclude", "");
    await assert.rejects(going(), /Git ignored \.env in /);
    s.write(".git/info/exclude", ".env\n");
    await going();
    assert.equal(readFileSync(join(s.path, ".env"), "utf8"), "local");
    const stashes = s.git("stash", "list", "--format=%H").split("\n");
    assert.deepEqual(stashes.map((stash) => s.git("stash", "show", "--include-untracked", "--name-only", stash)), [i ? ".gitignore" : "late", ".gitignore"]);
  }
});

// The names that a check has given to the folder of its copies, one of them by an earlier version.
for (const [what, act] of [
  ["goes on", async (s, going) => { await going(); assert.equal(s.git("show", "stash^3:notes"), "work"); }],
  ["waits for a person", async (s, going) => {
    mkdirSync(join(s.path, "nested"));
    git(join(s.path, "nested"), "init", "-q");
    s.write("nested/work", "mine");
    await assert.rejects(going(), /No stash can keep nested/);
  }],
]) test(`a recovery that ${what} leaves in Git's folder what others keep there, and nothing of its own`, async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.git("switch", "-q", "epic/11111111");
  s.write("notes", "work");
  mkdirSync(join(s.path, ".git/t3-stash/files"), { recursive: true });
  s.write(".git/t3-stash/files/mine", "personal");
  await act(s, () => home(s.path, program, ["epic/11111111"], "next").run());
  assert.deepEqual(readdirSync(join(s.path, ".git")).filter((name) => name.startsWith("t3-stash")), ["t3-stash"]);
  assert.equal(readFileSync(join(s.path, ".git/t3-stash/files/mine"), "utf8"), "personal");
});
