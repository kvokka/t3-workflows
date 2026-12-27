// What the builds of a milestone that did not end leave for the run that goes on: their branches, the stashes of what
// was uncommitted, and where their loops stood. And a checkout brought back to the program's branch without losing any.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { after, test } from "node:test";
import { startedBy, wordKey } from "../support/records.mjs";
import { provenTo, sandbox, submoduleGone } from "../support/repos.mjs";
import { commands, git, records, refused } from "../support/runtime.mjs";

const { keptKey } = await import("../../workflows/src/loop/continue.mjs");
const { beforeTaking, leftOf } = await import("../../workflows/src/program/left.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { home } = await import("../../workflows/src/program/places.mjs");
const { begunFor } = await import("../../workflows/src/sessions/brief.mjs");

const folders = [];
after(() => folders.forEach((cleanup) => cleanup()));
const program = "program/p";
// Two epics that built the milestone, one after the other, and a review loop, from when it was the only repository.
const [one, two] = [{ id: "11111111aaaa" }, { id: "22222222bbbb" }];
const three = { id: "loop3", workflow: "review-loop", key: "p/m1.3/qa1" };
const built = "milestone/p-m1-3"; // the branch of that loop

// A repository on the program's branch, whose owner hides untracked files from the status. `stood(run, history, more)`:
// what a loop kept when it ended. `left(attempts)`: what the run that goes on is told, null for nothing.
const store = () => {
  records.clear();
  const { dir, repo, cleanup } = sandbox("program-left");
  folders.push(cleanup);
  const path = repo("store", { branch: program, files: { f: "merged" }, origin: true });
  provenTo(path, program);
  const at = (...args) => git(path, ...args);
  at("config", "status.showUntrackedFiles", "no");
  const loops = [];
  T3.runs = ({ keyPrefix }) => Effect.succeed(loops.filter((r) => r.key.startsWith(keyPrefix)));
  const kept = { worktree: path, branch: program, base: at("rev-parse", "HEAD"), common: join(path, ".git"),
    task: "build", feedback: "", gaps: [], answers: [], evidence: [], round: 1 };
  return {
    dir, path, git: at,
    file: () => readFileSync(join(path, "f"), "utf8"),
    write: (file, text) => writeFileSync(join(path, file), text),
    // The branch `name` with one commit of its own, left for the program's branch again.
    branch: (name, text) => {
      at("switch", "-qc", name);
      writeFileSync(join(path, "f"), text);
      at("commit", "-qam", text);
      at("switch", "-q", program);
    },
    stood: (run, history, more) => { loops.push(run); records.set(keptKey(run.id), { ...kept, history, ...more }); if (run.by) startedBy(run.by, run); },
    left: async (attempts) => {
      const found = await leftOf({ platform: path }, program, attempts, "resume", "setup").run();
      return found && begunFor(found);
    },
  };
};
const loopOf = (epic, id) => ({ id, workflow: "review-loop", key: `${epic.id}/build/platform`, by: epic.id });

test("attempts that left nothing are told as nothing, and a loop that changed nothing and was reviewed leaves its review", async () => {
  const s = store();
  assert.equal(await s.left([two, one]), null);
  s.stood(loopOf(one, "loop0"), ["### Round 1, review: 6/10, revise\nnothing was built"]);
  assert.match(await s.left([two, one]), /left no change in a repository[^]*6\/10/);
});

test("a loop to which somebody gave the key of an epic's loop hands nothing on: neither its reviews nor its answers", async () => {
  const s = store();
  s.stood({ ...loopOf(one, "loop0"), by: undefined }, ["### Round 1, review: 6/10, revise\nof other work"], { answers: ["Paint it black"] });
  assert.equal(await s.left([two, one]), null);
});

test("an attempt stopped in the middle of a merge with a conflict keeps its checkout as it is", async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.write("f", "roadmap");
  s.git("commit", "-qam", "roadmap");
  s.git("switch", "-q", "epic/11111111");
  assert.throws(() => s.git("merge", program));
  s.write("untracked", "work");
  const [conflicts, conflict] = [s.git("ls-files", "--unmerged"), s.file()];
  await assert.rejects(home(s.path, program, ["epic/11111111"], "next").run(), /Nobody has ended the merge in \S+store$/);
  assert.equal(s.git("ls-files", "--unmerged"), conflicts);
  assert.equal(s.file(), conflict);
  assert.equal(s.git("branch", "--show-current"), "epic/11111111");
  assert.equal(s.git("stash", "list"), "");
});

test("a checkout goes home once a merge there has ended, also where its result has no change", async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.write("f", "roadmap");
  s.git("commit", "-qam", "roadmap");
  s.git("switch", "-q", "epic/11111111");
  assert.throws(() => s.git("merge", program));
  s.git("checkout", "-q", "--ours", "f");
  s.git("add", "f");
  assert.equal(s.git("status", "--porcelain"), "");
  const go = () => home(s.path, program, ["epic/11111111"], "next").run();
  const { message, advice } = await go().then(assert.fail, (cause) => cause);
  assert.match(message, /^Nobody has ended the merge in \S+store$/);
  execFileSync("sh", ["-ec", /^Run (git .*?) to end it,/.exec(advice)[1]], { stdio: "pipe" });
  await go();
  assert.equal(s.git("branch", "--show-current"), program);
});

test("a recovery asks once about a file that is gone, also where the way home fails after the stash", async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.git("switch", "-q", program);
  s.write("built", "of the program");
  s.git("add", "built");
  s.git("commit", "-qm", "feat: build");
  s.git("switch", "-q", "epic/11111111");
  s.write("draft", "work");
  s.write("notes", "work");
  records.set(wordKey(s.path, "epic/11111111"), { run: "one", repo: realpathSync(join(s.path, ".git")), at: await tree(s.path).run(), time: Date.now() });
  rmSync(join(s.path, "notes"));
  s.write(".git/info/exclude", "built\n");
  s.write("built", "of a person");
  const go = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
  const { message } = await go().then(assert.fail, (cause) => cause);
  records.set(/^notes in \S+ is gone.* first run t3 workflow store set '(\S+)' true$/.exec(message)[1], true);
  await assert.rejects(go(), /Git would write over built/);
  assert.equal(s.git("stash", "list", "--format=%gs"), "On epic/11111111: left on epic/11111111");
  rmSync(join(s.path, "built"));
  await go();
  assert.equal(s.git("branch", "--show-current"), program);
});

test("staged, unstaged and untracked edits go to a stash that restores them, named with its branch even after an attempt that took nothing over", async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.git("switch", "-q", "epic/11111111");
  // The unstaged edit undoes the staged change. The worktree alone looks like HEAD.
  s.write("f", "staged");
  s.git("add", "f");
  s.write("f", "one");
  s.write("untracked", "work");
  await home(s.path, program, ["epic/11111111"], "next").run();
  assert.equal(s.git("status", "--porcelain", "-uall"), "");
  s.stood(loopOf(one, "loop1"), ["### Round 1, coder: done\nold", "### Round 1, review: 8/10, revise\nfix it"]);
  s.git("branch", "epic/22222222");
  const stash = s.git("stash", "list", "--format=%H");
  const told = await s.left([two, one]);
  assert.match(told, /`epic\/11111111`: 1 commits/);
  assert.ok(told.includes(`stash \`${stash}\``));
  assert.ok(!told.includes("`epic/22222222`"));
  assert.ok(told.includes("8/10") && !told.includes("coder: done"));
  const restored = join(s.dir, "o", "restored");
  s.git("worktree", "add", "--detach", restored, "epic/11111111");
  git(restored, "stash", "apply", "--index", stash);
  assert.equal(git(restored, "show", ":f"), "staged");
  assert.equal(readFileSync(join(restored, "f"), "utf8"), "one");
  assert.equal(readFileSync(join(restored, "untracked"), "utf8"), "work");
  assert.equal(git(restored, "status", "--porcelain", "-uall"), "MM f\n?? untracked");
});

test("once a later attempt holds the earlier one, with a commit of the owner, it alone is named", async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.git("switch", "-qc", "epic/22222222", "epic/11111111");
  s.git("commit", "-q", "--allow-empty", "-m", "the owner's");
  s.git("switch", "-q", program);
  const held = await s.left([two, one]);
  assert.match(held, /the branch `epic\/22222222`: 2 commits/);
  assert.ok(!held.includes("the branch `epic/11111111`"));
});

test("an attempt a review loop built is named by its key, and its own review takes the place of an older attempt's", async () => {
  const s = store();
  s.stood(loopOf(one, "loop1"), ["### Round 1, review: 8/10, revise\nfix it"]);
  s.stood(three, ["### Round 2, review: 7/10, revise\nmore"]);
  s.branch(built, "three");
  const mixed = await s.left([three, two, one]);
  assert.match(mixed, /the branch `milestone\/p-m1-3`: 1 commits/);
  assert.ok(mixed.includes("7/10") && !mixed.includes("8/10"));
});

test("a continuation of a loop inherits the earlier answer once, and a later attempt cut before its first report adds its own", async () => {
  const s = store();
  const resumed = { ...three, id: "follow", key: "p/m1.3/qa2" };
  const later = { ...three, id: "later", key: "p/m1.4" };
  const earlier = "Use the existing file";
  s.stood(three, ["### Round 2, review: 7/10, revise\nmore"], { answers: [earlier] });
  s.stood(resumed, ["### Round 2, review: 7/10\n" + "x".repeat(7000) + "last blocker", "### Round 3, coder: blocked\nready for the format"],
    { answers: [earlier, "Write CSV"] });
  s.stood(later, [], { answers: ["Use UTF-8"] });
  const handoff = await s.left([later, resumed, three]);
  assert.match(handoff, /7\/10.*last blocker.*ready for the format.*Use the existing file.*Write CSV.*Use UTF-8/s);
  assert.equal(handoff.split(earlier).length, 2);
  for (const { id } of [later, resumed, three]) assert.ok(handoff.includes(keptKey(id)));
});

test("a commit of an attempt that is only on origin is named without moving the local branch, and both tips once they diverged", async () => {
  const s = store();
  s.branch(built, "three");
  const mirror = `${s.path}.git`;
  s.git("push", "-q", "origin", built);
  const previous = s.git("rev-parse", built);
  const remote = git(mirror, "commit-tree", `${previous}^{tree}`, "-p", previous, "-m", "test: remote owner edit");
  git(mirror, "update-ref", `refs/heads/${built}`, remote, previous);
  s.git("branch", "-f", built, program);
  const local = s.git("rev-parse", built);
  assert.ok((await s.left([three])).includes(remote));
  assert.equal(s.git("rev-parse", built), local);
  s.git("switch", "-q", built);
  s.git("commit", "-q", "--allow-empty", "-m", "another attempt");
  const divergent = await s.left([three]);
  assert.match(divergent, /diverged/);
  for (const sha of [remote, s.git("rev-parse", built)]) assert.ok(divergent.includes(sha));
  // The owner rewrites the branch on origin, which the checkout has fetched before.
  const rewritten = git(mirror, "commit-tree", `${previous}^{tree}`, "-p", s.git("rev-parse", program), "-m", "test: rewritten");
  git(mirror, "update-ref", `refs/heads/${built}`, rewritten, remote);
  const again = await s.left([three]);
  assert.match(again, /diverged/);
  assert.ok(again.includes(rewritten));
});

test("going home refuses a branch it does not know, and shelves an untracked file but never an ignored one", async () => {
  const s = store();
  s.git("switch", "-qc", built);
  s.write(".git/info/exclude", "ignored\n");
  s.write("ignored", "local state");
  s.write("new", "unfinished");
  await assert.rejects(home(s.path, program, ["epic/unrelated"], "next").run(), /Unexpected branch/);
  assert.equal(readFileSync(join(s.path, "new"), "utf8"), "unfinished");
  const at = await home(s.path, program, [built], "next").run();
  const { time, ...word } = records.get(wordKey(s.path, program));
  assert.deepEqual([word, typeof time], [{ run: "next", repo: realpathSync(join(s.path, ".git")), at }, "number"]);
  assert.equal(s.git("stash", "show", "--include-untracked", "--name-only"), "new");
  assert.equal(readFileSync(join(s.path, "ignored"), "utf8"), "local state");
  assert.equal(s.git("status", "--porcelain", "-uall"), "");
});

// A person put a folder in the place of the file `f`. Git would delete what it ignores there, and it can't restore the rest.
for (const [what, ignored, own] of [["with a file", false, false], ["that Git ignores", true, false], ["with a repository that Git ignores", true, true]])
  test(`a checkout goes home only once a folder ${what} in the place of a tracked file has moved away, and nothing in it is lost`, async () => {
    const s = store();
    s.branch("epic/11111111", "one");
    s.git("switch", "-q", "epic/11111111");
    const [folder, moved] = [join(s.path, "f"), join(s.dir, "moved")];
    rmSync(folder);
    mkdirSync(join(folder, "folder"), { recursive: true });
    s.write("f/folder/local", "personal");
    if (ignored) s.write(".git/info/exclude", "f/folder/\n");
    const nested = (at) => own ? git(join(at, "folder"), "log", "--format=%s") : "";
    if (own) {
      git(join(folder, "folder"), "init", "-q");
      git(join(folder, "folder"), "commit", "-q", "--allow-empty", "-m", "docs: mine");
    }
    const before = [s.git("status", "--porcelain", "-uall"), nested(folder)];
    // The store keeps what one attempt says for the next.
    const going = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
    const said = await going().then(assert.fail, (cause) => cause);
    assert.match(said.message, /No stash can keep f in \S+ and bring it back/);
    assert.match(said.advice, ignored || own ? /^Move it away$/ : /^Move it away, or run git -C \S+ --literal-pathspecs add --all -- 'f' to keep it with the work$/);
    assert.deepEqual([s.git("status", "--porcelain", "-uall"), nested(folder)], before);
    assert.equal(readFileSync(join(folder, "folder/local"), "utf8"), "personal");
    assert.deepEqual([s.git("stash", "list"), s.git("branch", "--show-current")], ["", "epic/11111111"]);
    renameSync(folder, moved);
    await going();
    assert.deepEqual([s.git("branch", "--show-current"), s.file()], [program, "merged"]);
    assert.deepEqual([readFileSync(join(moved, "folder/local"), "utf8"), nested(moved)], ["personal", before[1]]);
  });

test("a folder that a run left in the place of a tracked file goes home with its work by the command of the error", async () => {
  const s = store();
  s.branch("epic/11111111", "one");
  s.git("switch", "-q", "epic/11111111");
  rmSync(join(s.path, "f"));
  mkdirSync(join(s.path, "f"));
  s.write("f/part", "work");
  records.set(wordKey(s.path, "epic/11111111"), { run: "one", repo: realpathSync(join(s.path, ".git")), at: await tree(s.path).run(), time: Date.now() });
  const going = () => home(s.path, program, ["epic/11111111"], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
  const { advice } = await going().then(assert.fail, (cause) => cause);
  execFileSync("sh", ["-ec", /, or run (git .*?) to keep it/.exec(advice)[1]], { stdio: "pipe" });
  await going();
  assert.equal(s.git("show", "stash@{0}:f/part"), "work");
  assert.equal(s.file(), "merged");
});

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
  for (const act of advise) {
    const { message, advice } = await going().then(assert.fail, (cause) => cause);
    assert.match(message, /^(?:No stash can keep |Git can't take an uncommitted file in )/);
    act(s, advice);
  }
  await going();
  for (const [name, text] of [...kept, ["stash^3:notes", "work"]]) assert.equal(s.git("show", name), text);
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
      assert.equal(message, `Git ignored ${files} in ${s.path}, and a stash has taken the rule for that`);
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

test("a file that somebody took out of the work of a cancelled loop waits for them before a recovery, and other changes of theirs go along", async () => {
  const s = store();
  s.branch(built, "three");
  s.git("switch", "-q", built);
  for (const file of ["draft", "second"]) s.write(file, "work");
  records.set(wordKey(s.path, built), { run: "loop3", at: await tree(s.path).run() });
  const taking = () => home(s.path, program, [built], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
  s.write("second", "mine");
  rmSync(join(s.path, "draft"));
  const said = await taking().then(assert.fail, ({ message }) => message);
  assert.match(said, /^draft in \S+ is gone, which the run loop3 had left there without a commit\. Put it back, then run t3 workflow resume next\. If the work can go on without it, first run/);
  assert.equal(s.git("stash", "list"), "");
  // A commit of it is no loss.
  s.write("draft", "work");
  s.git("add", "draft");
  s.git("commit", "-qm", "docs: keep the draft");
  assert.equal(await beforeTaking("next", s.path, built, await tree(s.path).run()).run(), undefined);
  s.git("reset", "-q", "--hard", "HEAD~");
  s.write("second", "mine");
  records.set(/set '(accepted\/after-loop3\/\w+)' true$/.exec(await taking().then(assert.fail, ({ message }) => message))[1], true);
  await taking();
  assert.equal(s.git("show", "stash^3:second"), "mine");
  // The stash has it all now, also where the run has to begin again.
  s.git("switch", "-q", built);
  await taking();
});

test("a recovery that stopped right after its stash, or after the way home, asks nobody about what that stash has", async (t) => {
  for (const where of ["switch", "word"]) {
    const s = store();
    s.branch(built, "three");
    s.git("switch", "-q", built);
    s.write("draft", "work");
    records.set(wordKey(s.path, built), { run: "loop3", at: await tree(s.path).run(), time: Date.now() });
    const taking = () => home(s.path, program, [built], "next", (build, current) => beforeTaking("next", s.path, build, current)).run();
    const { entry } = T3.store;
    let broken = true;
    const mock = t.mock.method(T3.store, "entry", (key, schema) => {
      const stored = entry(key, schema);
      return { ...stored, set: (value) => broken && key === wordKey(s.path, program) ? Effect.fail(new Error("stopped")) : stored.set(value) };
    });
    if (where === "switch") commands.on = (file, args) => file === "sh" && args.some((arg) => arg.includes("git switch")) ? refused("stopped") : undefined;
    await assert.rejects(taking(), /stopped/);
    assert.equal(s.git("branch", "--show-current"), where === "switch" ? built : program);
    commands.on = null;
    broken = false;
    assert.equal((await taking()).branch, program);
    assert.equal(s.git("show", "stash^3:draft"), "work");
    assert.deepEqual([records.has(wordKey(s.path, built)), records.get(wordKey(s.path, program)).run], [false, "next"]);
    mock.mock.restore();
  }
});

test("a recovery stashes nothing on a branch that somebody goes to while it waits for its turn", async () => {
  const s = store();
  s.branch(built, "three");
  s.git("switch", "-q", built);
  s.write("draft", "work");
  commands.on = (file, args) => {
    if (file !== "sh" || !args.includes("push")) return;
    commands.on = null;
    s.git("switch", "-qc", "personal");
    s.write("mine", "personal");
  };
  await assert.rejects(home(s.path, program, [built], "next").run(), /changed while a command waited for its turn\. Move your work away, then run t3 workflow resume next/);
  assert.equal(commands.on, null);
  assert.deepEqual([s.git("stash", "list"), readFileSync(join(s.path, "mine"), "utf8")], ["", "personal"]);
});

test("a checkout stays on the branch of a build while the folder of a submodule that the program's branch has as a file has something in it", async () => {
  const s = store();
  s.git("switch", "-qc", built);
  const next = submoduleGone(s.path);
  s.git("branch", "-f", program, next);
  const going = () => home(s.path, program, [built], "next").run();
  await assert.rejects(going(), /Git would write over part in \S+, and has no copy of it/);
  assert.deepEqual([readFileSync(join(s.path, "part/local"), "utf8"), s.git("branch", "--show-current")], ["mine", built]);
  rmSync(join(s.path, "part/local"));
  await going();
  assert.deepEqual([readFileSync(join(s.path, "part"), "utf8"), s.git("branch", "--show-current")], ["theirs", program]);
});
