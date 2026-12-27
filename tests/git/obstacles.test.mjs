// What a stash, a switch and a merge of Git take away without a word, and what a stash can't bring back. Each case also shows what Git itself
// does, and a refusal has to give an advice that works.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { commands, git } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("obstacles");
after(cleanup);
const { workingCopy } = await import("../../workflows/src/engine/scratch.mjs");
const { tryPromise } = await import("../../workflows/src/engine/step.mjs");
const { beforeMerge, beforeMove, beforeRemoval, stashing } = await import("../../workflows/src/git/obstacles.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { shelve } = await import("../../workflows/src/program/places.mjs");
const { finishWork } = await import("../../workflows/src/runs/runs.mjs");
const beforeStash = (path, options) => stashing("next", path, (check) => tryPromise(() => check(options))).run();
const FILES = { file: "base", other: "base", "folder/one": "base", "folder/two": "base" };
const part = repo("part", { files: { work: "x", ".gitignore": "ignored\n" } });

// All files of a checkout with what they hold. Nothing is left out for its name or for the rules of Git.
const bytes = (path, name) => Buffer.concat([Buffer.from(`${path}/`), Buffer.from(name, "latin1")]);
const filesOf = (path) => Object.fromEntries(readdirSync(path, { recursive: true, encoding: "latin1" }).filter((name) => !/(?:^|\/)\.git(?:\/|$)/.test(name)).sort()
  .map((name) => [name, bytes(path, name)]).filter(([, at]) => !lstatSync(at).isDirectory())
  .map(([name, at]) => [name, lstatSync(at).isSymbolicLink() ? readlinkSync(at) : readFileSync(at, "latin1")]));
const put = (at, text = "mine") => writeFileSync(at, text);
const latin = (at, name) => Buffer.concat([Buffer.from(at(name)), Buffer.from([0xe9])]);
let made = 0;
const checkout = () => {
  const path = repo(`shop-${++made}`, { files: FILES });
  const run = (...args) => git(path, ...args);
  return { path, run, at: (name) => join(path, name), ignore: (line) => appendFileSync(join(path, ".git/info/exclude"), `${line}\n`) };
};
const addPart = ({ run }) => { run("-c", "protocol.file.allow=always", "submodule", "add", "-q", part, "part"); run("commit", "-qm", "feat: add a part"); };
const attribute = ({ at, run }, line) => { put(at(".gitattributes"), `${line}\n`); run("add", ".gitattributes"); run("commit", "-qm", "chore: set attributes"); };

// The uncommitted work that each of these leaves comes back whole from a stash. `said`: Git ends with an error though it brought all back.
const KEPT = {
  "a folder in the place of a file, all of it staged": ({ at, run }) => { rmSync(at("file")); mkdirSync(at("file")); put(at("file/part")); run("add", "--all", "file"); },
  "a folder in the place of a file whose deletion is staged": ({ at, run }) => { run("rm", "-q", "file"); mkdirSync(at("file")); put(at("file/part")); },
  "a file in the place of a folder": ({ at }) => { rmSync(at("folder"), { recursive: true }); put(at("folder")); },
  "a file in the place of a folder, staged": ({ at, run }) => { rmSync(at("folder"), { recursive: true }); put(at("folder")); run("add", "-A"); },
  "a link in the place of a file": ({ at }) => { rmSync(at("file")); symlinkSync("other", at("file")); },
  "a file that the index has lost and Git ignores, with the text of the last commit": ({ at, run, ignore }) => { run("rm", "-q", "--cached", "file"); ignore("file"); put(at("other")); },
  "a file that the index has lost": ({ at, run }) => { run("rm", "-q", "--cached", "file"); put(at("file")); return { said: true }; },
  "a file that Git ignores beside an edit": ({ at, ignore }) => { put(at("folder/one")); put(at("folder/local")); ignore("folder/local"); },
  "names that are no text or have a quote and a new line": ({ at }) => { put(latin(at, "folder/")); put(at('folder/a "b"\nc\\d')); },
  "a file that the index only means to have and that is gone": ({ at, run }) => { put(at("new")); run("add", "-N", "new"); rmSync(at("new")); put(at("file")); },
  "a deletion of a staged edit": ({ at, run }) => { put(at("file")); run("add", "file"); rmSync(at("file")); },
  "a submodule that is gone from the index and the folder": (s) => { addPart(s); s.run("rm", "-q", "part"); },
  "a submodule that is gone from the folder, beside a new file": (s) => { addPart(s); rmSync(s.at("part"), { recursive: true }); put(s.at("new")); },
  "an edit of a file whose mode Git was told not to look at": ({ at, run }) => { chmodSync(at("file"), 0o755); run("commit", "-qam", "chore: mode"); run("config", "core.fileMode", "false"); put(at("file")); },
  "a file that a filter changes both ways": (s) => { attribute(s, "*.up filter=case"); s.run("config", "filter.case.clean", "tr a-z A-Z"); s.run("config", "filter.case.smudge", "tr A-Z a-z"); put(s.at("new.up")); },
};
// None of these does. Each has the path that the error names and what a person does by its advice.
const move = (name) => ({ path, at }) => renameSync(at(name), join(dir, `away-${path.split("-").at(-1)}`));
const advised = ({ message, advice }) => execFileSync("sh", ["-ec", /(?:run|Run) (git .*?)(?: to get it back, or .*)?$/.exec(advice)?.[1] ?? assert.fail(message)], { stdio: "pipe" });
const inside = ({ at, run }, cause) => {
  assert.equal(cause.advice, "Commit the work in it, then commit it here");
  git(at("part"), "add", "-A");
  git(at("part"), "commit", "-q", "--allow-empty", "-m", "feat: more");
  run("add", "-A");
  run("commit", "-qm", "feat: move the part");
};
const empty = (s, cause) => { move("part")(s); mkdirSync(s.at("part")); advised(cause); };
const committed = (advice) => ({ run }, cause) => { assert.equal(cause.advice, advice); run("add", "-A"); run("commit", "-qm", "chore: by the advice"); };
const LOST = {
  "a folder in the place of a file": ["file", ({ at }) => { rmSync(at("file")); mkdirSync(at("file")); put(at("file/part")); }, move("file")],
  "a folder that Git ignores in the place of a file": ["file", ({ at, ignore }) => { rmSync(at("file")); mkdirSync(at("file/deep"), { recursive: true }); put(at("file/deep/local")); ignore("file/deep/"); }, move("file")],
  "a staged folder in the place of a file, with a file that Git ignores": ["$'file/\\xe9'", ({ at, run, ignore }) => {
    rmSync(at("file")); mkdirSync(at("file")); put(at("file/part")); put(latin(at, "file/")); ignore("file/[^p]*"); run("add", "-A");
  }, ({ at }) => renameSync(latin(at, "file/"), join(dir, "strange"))],
  "a folder in the place of a file that was renamed into it, with a file that Git ignores": ["file/local", ({ at, run, ignore }) => {
    run("mv", "file", "moved"); mkdirSync(at("file")); run("mv", "moved", "file/part"); put(at("file/local")); ignore("file/local");
  }, ({ at }) => renameSync(at("file/local"), join(dir, "local"))],
  "a file that Git ignores in the place of a folder": ["folder", ({ at, ignore }) => { rmSync(at("folder"), { recursive: true }); put(at("folder")); ignore("folder"); }, move("folder")],
  "a link in the place of a folder": ["folder", ({ at }) => { renameSync(at("folder"), at("moved")); symlinkSync("moved", at("folder")); }, move("folder")],
  "a link in the place of a folder that has a staged edit": ["folder", ({ at, run }) => {
    put(at("folder/one"), "index-only"); run("add", "folder/one"); renameSync(at("folder"), at("moved")); symlinkSync("moved", at("folder"));
  }, async (s, cause) => {
    assert.equal(cause.advice, "Move it away, or commit what the index has");
    s.run("commit", "-qm", "feat: one");
    const next = await beforeStash(s.path).then(assert.fail, (cause) => cause);
    assert.match(next.advice, / to keep it with the work$/);
    s.run("add", "--all", "--", "folder");
    assert.equal((await beforeStash(s.path).then(assert.fail, (cause) => cause)).advice, "Commit it");
    assert.equal(s.run("show", "HEAD:folder/one"), "index-only");
    s.run("commit", "-qm", "feat: a link");
  }],
  "a repository in the place of a file, which Git ignores": ["file", ({ at, ignore }) => {
    rmSync(at("file")); mkdirSync(at("file/deep"), { recursive: true }); ignore("file/deep/");
    git(at("file/deep"), "init", "-q"); put(at("file/deep/work")); git(at("file/deep"), "add", "."); git(at("file/deep"), "commit", "-qm", "work");
  }, move("file")],
  "a file that a setting of Git refuses": ["", (s) => { attribute(s, "new text eol=lf"); s.run("config", "core.safecrlf", "true"); put(s.at("new"), "mine\r\n"); }, move("new")],
  "a repository of its own": ["part", ({ at }) => { mkdirSync(at("part")); git(at("part"), "init", "-q"); put(at("part/work")); }, move("part")],
  "a new file that is staged and gone from the folder": ["new", ({ at, run }) => { put(at("new")); run("add", "new"); rmSync(at("new")); }, (_, cause) => advised(cause)],
  "a renamed file that is gone from the folder": ["it's new", ({ at, run }) => { run("mv", "file", "it's new"); rmSync(at("it's new")); }, (_, cause) => advised(cause)],
  "a file that a filter cuts": ["new", (s) => { attribute(s, "new filter=trim"); s.run("config", "filter.trim.clean", "sed /local/d"); put(s.at("new"), "mine\nlocal\n"); }, move("new")],
  "a file whose ends of lines an attribute changes": ["new", (s) => { attribute(s, "new text"); put(s.at("new"), "mine\r\n"); }, move("new")],
  "a tracked file whose name is no text with a folder in its place": ["$'\\xe9'", ({ path, run }) => {
    const odd = bytes(path, "\xe9"); put(odd); run("add", "."); run("commit", "-qm", "feat: odd"); rmSync(odd); mkdirSync(odd); put(Buffer.concat([odd, Buffer.from("/local")]));
  }, ({ path }) => renameSync(bytes(path, "\xe9"), join(dir, "odd"))],
  "an edit in a submodule": ["part", (s) => { addPart(s); put(s.at("part/work")); }, inside],
  "a new commit of a submodule in the index": ["part", (s) => { addPart(s); git(s.at("part"), "commit", "-q", "--allow-empty", "-m", "feat: more"); s.run("add", "part"); }, inside],
  "a new submodule": ["part", (s) => { s.run("-c", "protocol.file.allow=always", "submodule", "add", "-q", part, "part"); }, inside],
  "a submodule that is gone from the folder alone": ["part", (s) => { addPart(s); rmSync(s.at("part"), { recursive: true }); }, committed("Commit its removal")],
  "a submodule that is gone from the index alone": ["part", (s) => { addPart(s); s.run("rm", "-q", "--cached", "part"); rmSync(s.at("part"), { recursive: true }); }, committed("Commit its removal")],
  "a file in a repository of its own that the index has": ["folder", ({ at, run }) => { put(at("folder/new")); run("add", "folder/new"); rmSync(at("folder/new")); git(at("folder"), "init", "-q"); put(at("folder/work")); }, (s) => { move("folder")(s); s.run("restore", "."); }],
  "a file in the place of the folder of a staged new file that is gone": ["folder", ({ at, run }) => { put(at("folder/new")); run("add", "folder/new"); rmSync(at("folder"), { recursive: true }); put(at("folder")); }, (s, cause) => { move("folder")(s); s.run("restore", "."); assert.match(cause.message, /in the place of/); }],
  "a staged link in the place of a folder": ["folder", ({ at, run }) => { renameSync(at("folder"), at("moved")); symlinkSync("moved", at("folder")); run("add", "-A"); }, committed("Commit it")],
  "a file whose smudge filter changes it alone": ["new", (s) => { attribute(s, "new filter=loud"); s.run("config", "filter.loud.smudge", "tr a-z A-Z"); put(s.at("new")); }, move("new")],
  "a file with the ends of lines of this system where an attribute wants others": ["new", (s) => { attribute(s, "new text eol=crlf"); put(s.at("new"), "mine\n"); }, move("new")],
  "a new rule for the ends of lines beside an edit": [".gitattributes", ({ at }) => { put(at(".gitattributes"), "file text eol=crlf\n"); put(at("file"), "mine\r\n"); }, committed("Commit it")],
  "a file that Git ignores at the place of one that the index only means to have": ["folder", ({ at, run, ignore }) => { rmSync(at("folder"), { recursive: true }); put(at("folder")); run("rm", "-rq", "--cached", "folder"); run("add", "-N", "folder"); ignore("folder"); }, move("folder")],
  "a file in the place of a submodule": ["part", (s) => { addPart(s); rmSync(s.at("part"), { recursive: true }); put(s.at("part")); }, empty],
};
const stateOf = async (path) => ({ ...await tree(path).run(), files: filesOf(path) });
// Whether a stash leaves a clean checkout and brings everything back.
const returns = async ({ path, run }, said) => {
  const before = await stateOf(path);
  try {
    run("stash", "push", "-q", "--include-untracked");
  } catch {
    return false;
  }
  if ((await tree(path).run()).dirty) return false;
  try {
    run("stash", "apply", "-q", "--index");
    assert.ok(!said);
  } catch (cause) {
    if (!said) return false;
    assert.match(cause.message, /already exists, no checkout/);
  }
  return JSON.stringify(await stateOf(path)) === JSON.stringify(before);
};

for (const [what, change] of Object.entries(KEPT)) test(`a stash may take ${what}, and it comes back whole`, async () => {
  const s = checkout();
  const { said } = change(s) ?? {};
  await beforeStash(s.path);
  assert.equal(await returns(s, said), true);
});

for (const [what, change] of Object.entries({
  "that the index has lost": ({ run, ignore }) => { run("rm", "-q", "--cached", "file"); ignore("file"); },
  "at the old name of a renamed one": ({ at, run }) => { run("mv", "file", "file.example"); put(at(".gitignore"), "/file\n"); },
  "in a link at the name of a removed one": ({ at, run, ignore }) => { run("rm", "-q", "file"); symlinkSync("other", at("file")); ignore("file"); },
})) test(`no stash takes a file ${what} while Git ignores it, and none of it comes into the repository`, async () => {
  for (const [way, act] of [["away", move("file")], ["commit", ({ run }) => run("commit", "-qm", "chore: stop tracking the file")]]) {
    const s = checkout();
    change(s);
    if (!lstatSync(s.at("file"), { throwIfNoEntry: false })?.isSymbolicLink()) put(s.at("file"), `local only ${made}`);
    put(s.at("other"), "work");
    assert.equal(s.run("check-ignore", "file"), "file");
    const own = s.run("hash-object", "--no-filters", "file");
    const shelved = async () => shelve({ worktree: s.path }, await tree(s.path).run(), "next").run();
    const cause = await shelved().then(assert.fail, (cause) => cause);
    assert.deepEqual([cause.message, cause.advice], [`Git ignores file in ${s.path}, and a stash would take it, since the last commit has a file of that name`, "Move it away, or commit that removal"]);
    const inside = () => { try { s.run("cat-file", "-e", own); return s.run("cat-file", "blob", own); } catch { return null; } };
    assert.notEqual(inside(), `local only ${made}`);
    act(s);
    await shelved();
    assert.notEqual(inside(), `local only ${made}`);
    assert.equal(s.run("show", "stash:other"), "work");
    assert.equal(!!lstatSync(s.at("file"), { throwIfNoEntry: false }), true, "the last commit's, or the ignored one");
    if (way === "commit") assert.throws(() => s.run("show", "stash^3:file"));
  }
});

for (const [what, [where, change, mend]] of Object.entries(LOST)) test(`a stash waits for a person because of ${what}, and takes the rest once they followed the advice`, async () => {
  const [lost, kept] = [checkout(), checkout()];
  change(lost);
  assert.equal(await returns(lost), false);
  change(kept);
  const before = await stateOf(kept.path);
  const shelved = async () => shelve({ worktree: kept.path }, await tree(kept.path).run(), "next").run();
  const cause = await shelved().then(assert.fail, (cause) => cause);
  if (where) assert.ok(cause.message.startsWith(`No stash can keep ${where} in ${kept.path} and bring it back, since `), cause.message);
  else assert.match(cause.message, /^Git can't take an uncommitted file in \S+: .*CRLF would be replaced by LF in new/s);
  assert.equal(cause.forPerson, true);
  assert.deepEqual([await stateOf(kept.path), kept.run("stash", "list")], [before, ""]);
  await mend(kept, cause);
  await shelved();
  assert.equal((await tree(kept.path).run()).dirty, 0);
});

test("a stash takes a file that the index only means to have, as an untracked one", async () => {
  const s = checkout();
  put(s.at("it's [new]"));
  s.run("add", "--intent-to-add", ".");
  assert.throws(() => s.run("stash", "push", "-q", "--include-untracked"), /not uptodate/);
  await shelve({ worktree: s.path }, await tree(s.path).run(), "next").run();
  assert.equal((await tree(s.path).run()).dirty, 0);
  s.run("stash", "apply", "-q", "--index");
  assert.deepEqual([s.run("status", "--porcelain"), readFileSync(s.at("it's [new]"), "utf8")], ['?? "it\'s [new]"', "mine"]);
});

test("a folder that comes to the place of a file while a filter works on the copies stays", async () => {
  const s = checkout();
  attribute(s, "*.bin filter=slow");
  s.run("config", "filter.slow.smudge", "mkdir -p file; echo mine > file/local; cat");
  s.ignore("file/");
  rmSync(s.at("file"));
  put(s.at("new.bin"));
  await assert.rejects(shelve({ worktree: s.path }, await tree(s.path).run(), "next").run(), /No stash can keep file in \S+ and bring it back/);
  assert.deepEqual([readFileSync(s.at("file/local"), "utf8"), s.run("stash", "list")], ["mine\n", ""]);
});

test("a switch that would write into an ignored repository names all of it, and goes on once that has moved whole", async () => {
  const s = branched(({ at }) => put(at("deps"), "theirs"));
  s.ignore("deps");
  s.run("clone", "-q", part, "deps/lib");
  await assert.rejects(beforeMove(s.path, "next"), (cause) => cause.message === `Git would write over deps/lib in ${s.path}, and has no copy of it` && cause.advice === "Move it away");
  renameSync(s.at("deps/lib"), join(dir, "whole"));
  await beforeMove(s.path, "next");
  assert.match(git(join(dir, "whole"), "log", "--format=%s"), /./);
});

test("a stash waits for a person because of a repository without a checkout, which comes back broken", async () => {
  const [lost, kept] = [checkout(), checkout()];
  for (const { run } of [lost, kept]) run("clone", "-q", "--bare", part, "dep");
  lost.run("stash", "push", "-q", "--include-untracked");
  lost.run("stash", "apply", "-q", "--index");
  assert.throws(() => lost.run("--git-dir=dep", "log"), /not a git repository/);
  await assert.rejects(beforeStash(kept.path), (cause) => cause.message.startsWith(`No stash can keep dep in ${kept.path}`) && cause.advice === "Move it away");
  assert.match(kept.run("--git-dir=dep", "log", "--format=%s"), /./);
});

test("a check leaves no copy, the end of its run takes one that was cut short, and what others keep beside them stays", async () => {
  const s = checkout();
  put(s.at("new"));
  // A folder that an earlier version could have left has no proof, and neither has one that took the place of the run's own.
  const [cut, moved] = [await workingCopy("next", "t3-stash", s.at(".git")).run(), await workingCopy("next", "t3-stash", s.at(".git")).run()];
  put(join(cut, "index"));
  rmSync(moved, { recursive: true });
  for (const folder of [s.at(".git/t3-stash"), moved]) { mkdirSync(folder); put(join(folder, "mine")); }
  const copies = () => readdirSync(s.at(".git")).filter((name) => name.startsWith("t3-stash")).map((name) => s.at(join(".git", name))).sort();
  await beforeStash(s.path);
  s.run("add", "--intent-to-add", "new");
  await assert.rejects(beforeStash(s.path, { other: true }), /which the index only means to have/);
  assert.deepEqual(copies(), [s.at(".git/t3-stash"), cut, moved].sort());
  await finishWork({ id: "next", outcome: "completed" }).run();
  assert.deepEqual(copies(), [s.at(".git/t3-stash"), moved].sort());
  for (const folder of copies()) assert.equal(readFileSync(join(folder, "mine"), "utf8"), "mine");
});

test("a credential in the name of a file stays out of the error and its advice", async (t) => {
  const s = checkout();
  process.env.NPM_TOKEN = "synthetic-name";
  t.after(() => { delete process.env.NPM_TOKEN; });
  put(s.at(process.env.NPM_TOKEN));
  s.run("add", ".");
  rmSync(s.at(process.env.NPM_TOKEN));
  const { message, advice } = await beforeStash(s.path).then(assert.fail, (cause) => cause);
  assert.match(message + advice, /\[secret\]/);
  assert.doesNotMatch(message + advice, /synthetic-name/);
});

// Git shows no edit of such a file. A stash writes over the first kind, and the removal of a worktree takes both.
for (const [flag, check] of [["assume-unchanged", beforeStash], ["assume-unchanged", beforeRemoval], ["skip-worktree", beforeRemoval], ["assume-unchanged", (path) => beforeMove(path, "next")], ["skip-worktree", (path) => beforeMerge(path, "next")]])
  test(`an edit that ${flag} hides waits for a person before Git writes over it or deletes it`, async () => {
    const s = branched(({ at }) => put(at("file"), "theirs"));
    s.run("update-index", `--${flag}`, "file", "other");
    await check(s.path);
    put(s.at("file"), "another length"); // Git takes a file of the same length and time for unchanged
    assert.equal(s.run("status", "--porcelain"), "");
    const cause = await check(s.path).then(assert.fail, (cause) => cause);
    assert.match(cause.message, /^Git was told to show no change of file in \S+, and it has one$/);
    execFileSync("sh", ["-ec", /^Run (git .*) and look at that change$/.exec(cause.advice)[1]]);
    assert.equal(s.run("status", "--porcelain"), "M file");
  });

test("a folder that comes to the place of a file while the stash waits for its turn stays", async () => {
  const s = checkout();
  put(s.at("file"));
  s.ignore("file/");
  commands.on = (file, args) => {
    if (file !== "sh" || !args.includes("push")) return;
    commands.on = null;
    rmSync(s.at("file"));
    mkdirSync(s.at("file"));
    put(s.at("file/local"));
  };
  await assert.rejects(shelve({ worktree: s.path }, await tree(s.path).run(), "next").run(), /changed while a command waited for its turn\. Move your work away, then run t3 workflow resume next/);
  assert.equal(commands.on, null);
  assert.deepEqual([readFileSync(s.at("file/local"), "utf8"), s.run("stash", "list")], ["mine", ""]);
});

// The branch `next` gets a commit by `change`, and `main` one of its own by `own`.
const branched = (change, own = () => {}) => {
  const s = checkout();
  s.run("branch", "next");
  own(s);
  s.run("commit", "-q", "--allow-empty", "-m", "feat: own");
  s.run("switch", "-q", "next");
  change(s);
  s.run("add", "-A");
  s.run("commit", "-q", "--allow-empty", "-m", "feat: next");
  s.run("switch", "-q", "main");
  return s;
};
const merge = ({ run }) => run("merge", "-q", "--no-overwrite-ignore", "--no-edit", "next");
const swtch = ({ run }) => run("switch", "-q", "--no-overwrite-ignore", "next");
const gitlink = ({ run }) => run("update-index", "--add", "--cacheinfo", `160000,${run("rev-parse", "HEAD")},part`);

for (const [what, where, make] of [
  ["a file that Git ignores", "new", () => { const s = branched(({ at }) => put(at("new"), "theirs")); put(s.at("new")); s.ignore("new"); return s; }],
  ["a file that Git ignores in the place of a new folder", "deep", () => { const s = branched(({ at }) => { mkdirSync(at("deep")); put(at("deep/new"), "theirs"); }); put(s.at("deep")); s.ignore("deep"); return s; }],
  ["a file that Git ignores in a folder that becomes a file", "folder/local", () => { const s = branched(({ at }) => { rmSync(at("folder"), { recursive: true }); put(at("folder"), "theirs"); }); put(s.at("folder/local")); s.ignore("folder/local"); return s; }],
  ["a file that Git ignores in a folder that this branch renamed", "renamed/new", () => {
    const s = branched(({ at }) => put(at("folder/new"), "theirs"), ({ run }) => run("mv", "folder", "renamed"));
    put(s.at("renamed/new")); s.ignore("renamed/new"); return s;
  }],
]) test(`a merge that would write over ${what} waits for a person, and Git would do it without a word`, async () => {
  const s = make();
  assert.equal(s.run("status", "--porcelain"), "");
  await assert.rejects(beforeMerge(s.path, "next"), (cause) => cause.message === `Git would write over ${where} in ${s.path}, and has no copy of it` && cause.advice === "Move it away" && cause.forPerson);
  try { merge(s); } catch { /* the rename conflicts */ }
  assert.ok(!Object.values(filesOf(s.path)).includes("mine"));
});

// Git calls none of these a change, and no option of it keeps them. A new commit has a file in the place of `part`.
for (const goes of [swtch, merge]) for (const [what, own] of [["a submodule with a file that Git ignores", (s) => { addPart(s); put(s.at("part/ignored")); }],
  ["the folder of a submodule that nobody initialized", (s) => { gitlink(s); s.run("commit", "-qm", "feat: link"); mkdirSync(s.at("part")); put(s.at("part/local")); }]])
  test(`a ${goes === merge ? "merge" : "switch"} that would put a file in the place of ${what} waits until that has moved`, async () => {
    const s = checkout();
    own(s);
    put(s.at("other"), "theirs");
    s.run("update-index", "--cacheinfo", `100644,${s.run("hash-object", "-w", "other")},part`);
    s.run("restore", "other");
    s.run("branch", "next", s.run("commit-tree", s.run("write-tree"), "-p", "HEAD", "-m", "feat: next"));
    s.run("reset", "-q");
    s.run("commit", "-q", "--allow-empty", "-m", "feat: own");
    assert.equal((await tree(s.path).run()).dirty, 0);
    const check = () => goes === merge ? beforeMerge(s.path, "next") : beforeMove(s.path, "next");
    await assert.rejects(check(), /^Error: Git would write over part in \S+, and has no copy of it$/);
    renameSync(s.at("part"), join(dir, `kept-${made}`));
    mkdirSync(s.at("part"));
    await check();
    goes(s);
    assert.equal(readFileSync(s.at("part"), "utf8"), "theirs");
  });

test("a merge and a switch go on beside files that Git ignores elsewhere, with a conflict, a new state of a submodule, a new and a removed one, and nothing to do", async () => {
  const s = checkout();
  addPart(s);
  s.run("branch", "next");
  s.run("switch", "-q", "next");
  git(s.at("part"), "commit", "-q", "--allow-empty", "-m", "feat: more");
  put(s.at("file"), "theirs");
  s.run("commit", "-qam", "feat: next");
  s.run("switch", "-q", "main");
  s.run("submodule", "-q", "update");
  put(s.at("file"), "ours");
  s.run("commit", "-qam", "feat: own");
  put(s.at("part/ignored"));
  put(s.at("folder/local"));
  s.ignore("folder/local");
  assert.equal((await tree(s.path).run()).dirty, 0);
  for (const to of ["next", "HEAD~"]) {
    await beforeMerge(s.path, to);
    await beforeMove(s.path, to);
  }
  await assert.rejects(beforeMerge(s.path, "nowhere"), /nowhere/);
  // Git leaves the folder of a submodule that comes or goes.
  await beforeMove(s.path, "main~2");
  const fresh = branched(gitlink);
  mkdirSync(fresh.at("part"));
  put(fresh.at("part/local"));
  fresh.ignore("part/local");
  await beforeMerge(fresh.path, "next");
  merge(fresh);
  assert.equal(readFileSync(fresh.at("part/local"), "utf8"), "mine");
});

// The submodules go along after the switch, and that writes over what they ignore.
for (const [what, next] of [["a commit with a file at its place", (s) => { put(s.at("part/ignored"), "theirs"); git(s.at("part"), "add", "-f", "ignored"); git(s.at("part"), "commit", "-qm", "feat: take it"); s.run("add", "part"); }],
  ["no submodule any more", (s) => { s.run("rm", "-q", "part"); }]])
  test(`a switch to ${what} ${what.startsWith("a commit") ? "waits for" : "leaves"} a file that a submodule ignores`, async () => {
    const s = checkout();
    addPart(s);
    s.run("switch", "-qc", "next");
    next(s);
    s.run("commit", "-qm", "feat: next");
    s.run("switch", "-q", "main");
    s.run("-c", "protocol.file.allow=always", "submodule", "-q", "update", "--init");
    put(s.at("part/ignored"));
    assert.equal((await tree(s.path).run()).dirty, 0);
    if (what.startsWith("a commit"))
      await assert.rejects(beforeMove(s.path, "next"), (cause) => cause.message === `Git would write over ignored in ${s.at("part")}, and has no copy of it` && cause.advice === "Move it away");
    else {
      await beforeMove(s.path, "next");
      swtch(s);
    }
    assert.equal(readFileSync(s.at("part/ignored"), "utf8"), "mine");
  });

// The settings of the repository or of the submodule itself say nothing of this.
for (const [what, deep] of [["that the repository tells Git to ignore", false], ["of a submodule", true]])
  test(`a switch waits for a file that a submodule ${what} ignores`, async () => {
    const s = checkout();
    const add = (path, from) => git(path, "-c", "protocol.file.allow=always", "submodule", "add", "-q", from, "part");
    const middle = repo(`middle-${made}`, { files: { work: "x" } });
    add(middle, part);
    git(middle, "commit", "-qm", "feat: add a part");
    add(s.path, deep ? middle : part);
    if (!deep) s.run("config", "-f", ".gitmodules", "submodule.part.ignore", "all");
    s.run("add", ".gitmodules");
    s.run("commit", "-qm", "feat: add a part");
    const update = () => s.run("-c", "protocol.file.allow=always", "submodule", "-q", "update", "--init", "--recursive");
    update();
    s.run("switch", "-qc", "next");
    const inner = s.at(deep ? "part/part" : "part");
    put(join(inner, "ignored"), "theirs");
    git(inner, "add", "-f", "ignored");
    git(inner, "commit", "-qm", "feat: take it");
    if (deep) git(s.at("part"), "commit", "-qam", "feat: move the part");
    s.run("add", "-f", "part");
    s.run("commit", "-qm", "feat: next");
    s.run("switch", "-q", "main");
    update();
    put(join(inner, "ignored"));
    await assert.rejects(beforeMove(s.path, "next"), (cause) => cause.message === `Git would write over ignored in ${inner}, and has no copy of it`);
  });
