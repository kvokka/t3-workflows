// The commands on the issue of an epic or of a review loop: a resume starts a new epic with the work of the ones before.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { wordKey } from "../support/records.mjs";
import {
  apiRepo, at, cleanup, did, home, loseStore, made, on, removeFiles, replies, root, run, save, scene, stage, startedWith, URL,
} from "../support/commands.mjs";
import { fakeStep, git, records } from "../support/runtime.mjs";

after(removeFiles);
const { worktreeOf } = await import("../../workflows/src/runs/worktrees.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { default: loop } = await import("../../workflows/review-loop.mjs");
const chosen = { push: false, task: "private task", base: "stable", roles: { architect: { effort: "xhigh" } }, planReviewers: [{ model: "sonnet" }],
  approvePlan: true, reviews: 1, ciCycles: 5, seamReview: false };
const started = (id) => made(`<!-- t3 epic ${id} started ${id} -->`);
const feature = () => at(made("Feature", false), [started("e0"), started("e1"), made("<!-- t3 epic e1 plan -->"), made("thanks", false)]);
const ended = (id, more) => run("epic", id, { endedAt: "then", ...more });

// Two ended epics of one issue. e0 left a commit in the platform, e1 a commit and an uncommitted file in its worktree of
// `api`, whose path this gives. The repositories hold nothing of another test.
const left = async (options) => {
  for (const path of [root, apiRepo]) {
    for (const [, tree] of [...git(path, "worktree", "list", "--porcelain").matchAll(/^worktree (.+)$/gm)].slice(1))
      git(path, "worktree", "remove", "--force", "--force", tree);
    for (const branch of git(path, "branch", "--format=%(refname:short)", "--list", "epic/*").split("\n").filter(Boolean)) git(path, "branch", "-qD", branch);
    git(path, "stash", "clear");
  }
  scene(feature(), [ended("e1"), ended("e0")], options);
  const { path: api } = await worktreeOf(apiRepo, "epic/e1", git(apiRepo, "rev-parse", "HEAD"), undefined, { id: "e1" }).run();
  git(api, "commit", "-qm", "half", "--allow-empty");
  writeFileSync(join(api, "open"), "not committed");
  git(root, "switch", "-qc", "epic/e0");
  git(root, "commit", "-qm", "docs", "--allow-empty");
  git(root, "switch", "-q", "main");
  stage.issue.comments.nodes.push(await save("epic", "e1", { ...chosen, thread: "gone", worktrees: { api }, parent: { run: "gone" },
    begun: { common: "old state", repos: {} }, given: null, token: "private" }));
  return api;
};
const assertBegun = ({ common, repos, ...rest }) => {
  assert.match(common, /^## The work already begun.*step `begun`.*t3 workflow show run --json/s);
  assert.match(repos.api, /`epic\/e1`: 1 commits.*what was not committed on `epic\/e1`/s);
  assert.match(repos.platform, /`epic\/e0`: 1 commits/);
  assert.deepEqual(Object.keys(repos).sort(), ["api", "platform"]);
  return rest;
};

test("an epic of its own is the newest of the issue: no second one joins it, and it starts nothing after it", async () => {
  scene(feature(), [run("epic", "e1"), ended("e0")]);
  for (const start of ["/t3 epic", "/t3 program"]) {
    await on(start);
    assert.match(replies()[0], /epic `e1` is still under way/);
    assert.deepEqual(did(), ["seen", "reply"]);
  }
  await on("/t3 stop");
  assert.match(replies()[0], /goes on to its end/);
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "e1"]]);
  await on("/t3 resume");
  assert.match(replies()[0], /under way and no step of it failed\. /);
});

test("an ended epic does not go on while a setting of the resume is invalid or a loop of it failed its cleanup, and its uncommitted work stays", async () => {
  const api = await left();
  await on('/t3 resume {"ciCycles":0}');
  assert.match(replies()[0], /Cannot restore the settings/);
  assert.deepEqual(did(), ["seen", "reply"]);
  assert.match(git(api, "status", "--porcelain"), /open/);
  stage.runs.push(run("review-loop", "leftover", { key: "e1/build/api", parent: "e1", endedAt: "then", status: "cancelled" }));
  cleanup.set("leftover", "failed");
  await assert.rejects(on("/t3 resume"), /Cleanup failed.*leftover/);
  assert.match(git(api, "status", "--porcelain"), /open/);
  assert.equal(startedWith(), undefined);
});

test("a resume from a base that a member doesn't have ends and stashes nothing", async () => {
  const api = await left();
  git(root, "branch", "next");
  try {
    await on('/t3 resume {"base":"next"}');
    assert.match(replies()[0], /next/);
    assert.deepEqual(did(), ["seen", "reply"]);
    assert.deepEqual([git(api, "status", "--porcelain"), git(api, "stash", "list")], ["?? open", ""]);
  } finally {
    git(root, "branch", "-qD", "next");
  }
});

test("a resume that loses its right in the middle of the takeover says which work it has stashed", async () => {
  const api = await left();
  const { path } = await worktreeOf(root, "epic/e0", git(root, "rev-parse", "epic/e0"), undefined, { id: "e0" }).run();
  writeFileSync(join(path, "draft"), "not committed");
  const gone = { [wordKey(api, "epic/e1")]: { run: "looped", at: { head: git(api, "rev-parse", "HEAD"), branch: "epic/e1", dirty: 1, work: ["0123456789abcdef ?? open"] } } };
  rmSync(join(api, "open"));
  await assert.rejects(on("/t3 resume", { seed: gone }), /Put it back/);
  assert.match(git(root, "stash", "list"), /left on epic\/e0/);
  const kept = Object.fromEntries([...records].filter(([key]) => /^(checkouts|stashes)\//.test(key)));
  const play = fakeStep((name, _, body) => (name === "begun" && (stage.trusted = ["someone"]), body));
  await assert.rejects(on("/t3 resume", { seed: { ...gone, ...kept }, step: play }), /stopped: owner is no longer on the list/);
  assert.match(replies()[0], /What nobody had committed in its worktrees is in the stashes `left on <branch>` there\. The command no longer stands/);
});

test("a resume whose issue somebody closes in the middle takes over nothing after that and starts nothing", async () => {
  for (const [when, status] of [["begun", "?? open"], ["start", ""]]) {
    const api = await left();
    const play = fakeStep((name, _, body) => (name === when && (stage.issue.state = "CLOSED"), body));
    await assert.rejects(on("/t3 resume", { step: play }), /This issue is closed/);
    assert.match(replies()[0], /^This issue is closed\. Open it again, then write the command again\. Nothing started\./);
    assert.deepEqual([startedWith(), git(api, "status", "--porcelain")], [undefined, status], when);
  }
});

test("a resume wakes a paused epic neither on a closed issue nor on one that somebody closes before that", async () => {
  for (const when of ["", "wake-e1"]) {
    scene(feature(), [run("epic", "e1", { status: "paused" })]);
    if (!when) stage.issue.state = "CLOSED";
    const play = fakeStep((name, _, body) => (when && name === when && (stage.issue.state = "CLOSED"), body));
    await on("/t3 resume", { step: play }).catch(({ message }) => assert.match(message, /This issue is closed/));
    assert.match(replies()[0], /^This issue is closed\. Open it again, then write the command again\. Nothing started\./);
    assert.ok(!did().includes("wake"));
    stage.issue.state = "OPEN";
    assert.ok((await on("/t3 resume")).some(([what, id]) => what === "wake" && id === "e1"));
  }
});

test("the handoff that a person wrote for the first epic goes on to each later one, once and apart from what the epics left", async () => {
  await left();
  const own = { common: "Keep CSV as the format.", repos: { api: "Use the branch draft." }, planAnswers: "The owner: no XML." };
  records.set(`inputs/epic/e1/e1 ${URL}`, { ...chosen, given: own });
  await on("/t3 resume");
  const { begun, given } = startedWith();
  assert.deepEqual(given, own);
  assert.match(begun.common, /^Keep CSV as the format\.\n\n## The work already begun/);
  assert.match(begun.repos.api, /^Use the branch draft\.\n\n.*`epic\/e1`: 1 commits/s);
  assert.equal(begun.planAnswers, "The owner: no XML.");
  assert.match(begun.repos.platform, /`epic\/e0`: 1 commits/);
});

test("a path the caller supplied and a checkout someone placed at the usual path both lack proof of creation: the owner's edit there stops the resume", async () => {
  await left();
  const custom = join(home, "o", "shop work");
  const usual = join(home, ".t3/worktrees/shop/epic-e0");
  mkdirSync(join(home, ".t3/worktrees/shop"), { recursive: true });
  git(root, "worktree", "add", "-q", custom, "epic/e0");
  for (const path of [custom, usual]) {
    if (path !== custom) git(root, "worktree", "move", custom, path);
    writeFileSync(join(path, "owner-edit"), "pending");
    await assert.rejects(on("/t3 resume"), (e) => e.message.includes(path) && /epic\/e0.*\n\?\? owner-edit/.test(e.message));
    assert.equal(git(path, "status", "--porcelain"), "?? owner-edit");
    assert.equal(git(path, "stash", "list"), "");
    assert.deepEqual(did(), ["seen"]);
  }
});

test("a resume of an ended epic starts a new one with the issue, the settings and the work of every epic before it, what was not committed too, and closes the issues of the last", async () => {
  const api = await left();
  const went = await on("/t3 resume");
  assert.deepEqual(went[1].slice(0, 2), ["start", "epic"]);
  const { begun, ...rest } = startedWith();
  assert.deepEqual(rest, { project: root, issue: URL, given: null, ...chosen });
  assert.deepEqual(assertBegun(begun), {});
  assert.equal(git(api, "status", "--porcelain"), "");
  assert.match(replies()[0], /goes on with the work of the epic `e1`[^]*<!-- t3 epic abcdef0123456789 started/);
  assert.deepEqual(went.at(-1), ["close", "part"]);
});

for (const ignored of [false, true]) test(`a resume of an ended epic waits while a folder ${ignored ? "that Git ignores " : ""}lies in the place of a tracked file, and goes on once that has moved`, async () => {
  const api = await left();
  const file = join(api, "kept"), moved = join(home, `moved-${ignored}`);
  writeFileSync(file, "tracked");
  git(api, "add", "kept");
  git(api, "commit", "-q", "--amend", "--no-edit");
  rmSync(file);
  mkdirSync(file);
  writeFileSync(join(file, "local"), "personal");
  writeFileSync(git(api, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"), ignored ? "kept/\n" : "");
  await assert.rejects(on("/t3 resume"), /No stash can keep kept in \S+epic-e1 and bring it back, since .*\. Move it away(?:, or run git .* to keep it with the work)?, then resume the run/);
  assert.equal(readFileSync(join(file, "local"), "utf8"), "personal");
  assert.deepEqual([git(api, "stash", "list"), startedWith()], ["", undefined]);
  renameSync(file, moved);
  await on("/t3 resume");
  assertBegun(startedWith().begun);
  assert.equal(readFileSync(join(moved, "local"), "utf8"), "personal");
});

test("a resume stashes no file that Git ignored before an earlier resume stashed the rule for it", async () => {
  const api = await left();
  writeFileSync(join(api, ".gitignore"), "cache/\n");
  mkdirSync(join(api, "cache"));
  writeFileSync(join(api, "cache/one"), "local");
  await on("/t3 resume");
  assertBegun(startedWith().begun);
  const seed = Object.fromEntries([...records].filter(([key]) => key.startsWith("checkouts/")));
  assert.deepEqual([git(api, "status", "--porcelain"), git(api, "stash", "show", "--include-untracked", "--name-only")], ["?? cache/", ".gitignore\nopen"]);
  // The epic that this resume started has ended as well.
  await assert.rejects(on("/t3 resume", { seed }), /^Error: Git ignored cache\/ in \S+epic-e1, and the rule for that has gone\. Move that away, or give each of these a line in \S+\/\.git\/info\/exclude, then resume the run$/);
  assert.equal(git(api, "stash", "list").split("\n").length, 1);
  renameSync(join(api, "cache"), join(home, "cache-away"));
  await on("/t3 resume", { seed });
  assertBegun(startedWith().begun);
});

test("a resume of an ended epic asks once about a file that no stash can keep, also where the epic had left it there", async () => {
  const api = await left();
  writeFileSync(join(api, ".gitattributes"), "draft text eol=lf\n");
  git(api, "add", ".gitattributes");
  git(api, "commit", "-q", "--amend", "--no-edit");
  writeFileSync(join(api, "draft"), "one\r\n");
  const seed = { [wordKey(api, "epic/e1")]: { run: "looped", at: await tree(api).run() } };
  await assert.rejects(on("/t3 resume", { seed }), /No stash can keep draft in \S+epic-e1 and bring it back, since .*\. Move it away, then resume the run/);
  const kept = Object.fromEntries([...records].filter(([key]) => key.startsWith("checkouts/")));
  renameSync(join(api, "draft"), join(home, "draft-away"));
  await on("/t3 resume", { seed: kept });
  assertBegun(startedWith().begun);
});

test("a resume of an ended epic waits for a file that somebody took out of its worktree since", async () => {
  const api = await left();
  const at = { head: git(api, "rev-parse", "HEAD"), branch: "epic/e1", dirty: 1, work: ["0123456789abcdef ?? open"] };
  const seed = { [wordKey(api, "epic/e1")]: { run: "looped", at } };
  rmSync(join(api, "open"));
  await assert.rejects(on("/t3 resume", { seed }), /^Error: open in \S+ is gone, which the run looped had left there without a commit\. Put it back, then run t3 workflow resume/);
  assert.equal(startedWith(), undefined);
  writeFileSync(join(api, "open"), "not committed");
  await on("/t3 resume", { seed });
  assertBegun(startedWith().begun);
});

test("a resume of an ended epic waits while its uncommitted work is on another branch, until that is back or the person does without it", async () => {
  const api = await left();
  const key = wordKey(api, "epic/e1");
  // The session of an interface left it, before any loop.
  const word = { run: "e1", at: { head: git(api, "rev-parse", "HEAD"), branch: "epic/e1", dirty: 1, work: ["0123456789abcdef ?? open"] } };
  git(api, "switch", "-qc", "inspect");
  const waits = /The run e1 left 1 uncommitted paths of epic\/e1 in \S+epic-e1, and that is on inspect\. Switch it to epic\/e1 with that work, then run t3 workflow resume run\. If the new epic can go on without it, first run t3 workflow store set '(accepted\/after-e1\/\w+)' true$/;
  const said = await on("/t3 resume", { seed: { [key]: word } }).then(assert.fail, ({ message }) => message);
  assert.match(said, waits);
  assert.equal(startedWith(), undefined);
  // A clean one has nothing to lose, and its commits are on the branch of the epic.
  await on("/t3 resume", { seed: { [key]: { ...word, at: { ...word.at, dirty: 0, work: undefined } } } });
  assert.match(startedWith().begun.repos.api, /`epic\/e1`: 1 commits/);
  await on("/t3 resume", { seed: { [key]: word, [waits.exec(said)[1]]: true } });
  assert.ok(startedWith());
  // The session itself can have switched, before it left that.
  const own = { ...word, at: { ...word.at, branch: "inspect" } };
  await assert.rejects(on("/t3 resume", { seed: { [key]: own } }), waits);
  git(api, "switch", "-q", "epic/e1");
  await on("/t3 resume", { seed: { [key]: own } });
  assertBegun(startedWith().begun);
  git(api, "switch", "-q", "main", "--detach");
});

test("a resume of an ended epic takes over what somebody stashes in the checkout they had lent to it, by the command of its error, and waits for one that moved", async () => {
  await left();
  const lent = join(home, "o", "lent"), moved = join(home, "o", "elsewhere");
  git(root, "worktree", "add", "-q", lent, "epic/e0");
  writeFileSync(join(lent, "draft"), "work");
  const seed = { [wordKey(lent, "epic/e0")]: { run: "e0", repo: realpathSync(join(root, ".git")), at: await tree(lent).run(), time: Date.now() } };
  git(lent, "switch", "-q", "--detach");
  git(root, "worktree", "move", lent, moved);
  // Another repository of the epic has a stash of that name, and all commits as well. The draft isn't in it.
  git(apiRepo, "fetch", "-q", root, "epic/e0");
  writeFileSync(join(apiRepo, "of-api"), "work");
  git(apiRepo, "stash", "push", "-q", "--include-untracked", "--message", "left on epic/e0");
  await assert.rejects(on("/t3 resume", { seed }), /The run e0 left 1 uncommitted paths of epic\/e0 in \S+lent, which is no worktree of the epic any more\. Move that back with git worktree move, then run t3 workflow resume run\. If the new epic can go on without it, first run t3 workflow store set 'accepted\/after-e0\/\w+' true/);
  assert.equal(startedWith(), undefined);
  git(root, "worktree", "move", moved, lent);
  git(lent, "switch", "-q", "epic/e0");
  // A stash fails with a file that the index only means to have.
  git(lent, "add", "-N", "draft");
  const said = () => on("/t3 resume", { seed }).then(assert.fail, ({ message }) => message);
  const run = (command) => execFileSync("sh", ["-ec", command[1]], { stdio: "pipe" });
  run(/A stash in \S+lent fails with draft, which the index only means to have\. Run (git .*), then resume the run$/.exec(await said()));
  run(/or run (git .*?), then resume\./.exec(await said()));
  await on("/t3 resume", { seed });
  assert.match(startedWith().begun.repos.platform, /what was not committed on `epic\/e0`/);
  // The place of the moved checkout can get one of another repository.
  git(lent, "stash", "drop", "-q");
  writeFileSync(join(lent, "draft"), "work");
  git(lent, "switch", "-q", "--detach");
  git(root, "worktree", "move", lent, moved);
  git(apiRepo, "worktree", "add", "-q", "--detach", lent);
  await assert.rejects(on("/t3 resume", { seed }), /The run e0 left 1 uncommitted paths of epic\/e0 in \S+lent, which is no worktree of the epic any more/);
  git(apiRepo, "worktree", "remove", lent);
  // Nor does a stash of something else have the draft, in whichever checkout of the branch.
  const second = join(home, "o", "second");
  git(root, "worktree", "add", "-q", second, "epic/e0");
  writeFileSync(join(second, "notes"), "other work");
  await assert.rejects(on("/t3 resume", { seed }), /The run e0 left 1 uncommitted paths/);
  git(second, "stash", "push", "-q", "--include-untracked", "--message", "left on epic/e0");
  await assert.rejects(on("/t3 resume", { seed }), /The run e0 left 1 uncommitted paths/);
  git(second, "stash", "drop", "-q");
  writeFileSync(join(second, "draft"), "another text");
  git(second, "stash", "push", "-q", "--include-untracked", "--message", "left on epic/e0");
  await assert.rejects(on("/t3 resume", { seed }), /The run e0 left 1 uncommitted paths/);
  git(second, "stash", "drop", "-q");
  // Whoever moves the checkout on its branch takes the work along.
  git(root, "worktree", "remove", second);
  git(moved, "switch", "-q", "epic/e0");
  await assert.rejects(on("/t3 resume", { seed }), /^Error: Uncommitted changes in \S+elsewhere on epic\/e0/);
  git(root, "worktree", "move", moved, lent);
  git(lent, "stash", "push", "-q", "--include-untracked", "--message", "left on epic/e0");
  // The stash has it, wherever the checkout goes then.
  git(root, "worktree", "move", lent, moved);
  await on("/t3 resume", { seed });
  assert.match(startedWith().begun.repos.platform, /what was not committed on `epic\/e0`/);
  git(root, "worktree", "move", moved, lent);
  // Nor does the error give that command where a stash would lose something.
  rmSync(join(lent, "t3.json"));
  mkdirSync(join(lent, "t3.json"));
  writeFileSync(join(lent, "t3.json/local"), "mine");
  await assert.rejects(on("/t3 resume", { seed }), /No stash can keep t3\.json in \S+lent and bring it back/);
});

test("a resume of an ended epic asks once about a file that the index only meant to have and that had gone before", async () => {
  await left();
  const lent = join(home, "o", "intended");
  git(root, "worktree", "add", "-q", lent, "epic/e0");
  writeFileSync(join(lent, "draft"), "work");
  git(lent, "add", "-N", "draft");
  rmSync(join(lent, "draft"));
  const seed = { [wordKey(lent, "epic/e0")]: { run: "e0", repo: realpathSync(join(root, ".git")), at: await tree(lent).run(), time: Date.now() } };
  const said = await on("/t3 resume", { seed }).then(assert.fail, ({ message }) => message);
  execFileSync("sh", ["-ec", /only means to have\. Run (git .*), then resume the run$/.exec(said)[1]], { stdio: "pipe" });
  await on("/t3 resume", { seed });
  assert.ok(startedWith());
});

test("a resume of an ended epic takes what a person changed in the checkout they had lent, by the commit or the stash of its error", async () => {
  await left();
  const lent = join(home, "o", "lent edits");
  git(root, "worktree", "add", "-q", lent, "epic/e0");
  writeFileSync(join(lent, "draft"), "first");
  git(lent, "add", "draft");
  writeFileSync(join(lent, "draft"), "second");
  const seed = { [wordKey(lent, "epic/e0")]: { run: "e0", repo: realpathSync(join(root, ".git")), at: await tree(lent).run(), time: Date.now() } };
  const said = (options) => on("/t3 resume", options).then(assert.fail, ({ message }) => message);
  const stash = (message) => execFileSync("sh", ["-ec", /or run (git .*?), then resume\./.exec(message)[1]], { stdio: "pipe" });
  // Each text of the file goes its own way.
  git(lent, "commit", "-qm", "docs: draft");
  stash(await said({ seed }));
  await on("/t3 resume", { seed });
  assert.match(startedWith().begun.repos.platform, /what was not committed on `epic\/e0`/);
  // An edit of the person counts as they left it at the time of the error.
  git(lent, "stash", "pop", "-q");
  seed[wordKey(lent, "epic/e0")].at = await tree(lent).run();
  writeFileSync(join(lent, "draft"), "third");
  const message = await said({ seed });
  const known = records.get(wordKey(lent, "epic/e0"));
  assert.deepEqual(known.at, await tree(lent).run());
  stash(message);
  await on("/t3 resume", { seed: { [wordKey(lent, "epic/e0")]: known } });
  assert.ok(startedWith());
});

test("the errors of a resume about a checkout that somebody had lent settle a conflict and name no credential", async (t) => {
  await left();
  process.env.NPM_TOKEN = "synthetic-name";
  t.after(() => { delete process.env.NPM_TOKEN; });
  const lent = join(home, "o", "lent conflict");
  git(root, "worktree", "add", "-q", lent, "epic/e0");
  const change = (text) => { writeFileSync(join(lent, "guide"), text); git(lent, "add", "guide"); git(lent, "commit", "-qm", "docs: guide"); };
  change("mine");
  git(lent, "switch", "-qc", "epic/other", "HEAD~");
  change("theirs");
  git(lent, "switch", "-q", "epic/e0");
  assert.throws(() => git(lent, "merge", "-q", "epic/other"));
  writeFileSync(join(lent, `draft-${process.env.NPM_TOKEN}`), "work");
  const said = () => on("/t3 resume").then(assert.fail, ({ message }) => message);
  const run = (command) => execFileSync("sh", ["-ec", command[1]], { stdio: "pipe" });
  const conflict = await said();
  assert.match(conflict, /^Nobody has ended the merge in \S+lent conflict\. Resolve the conflicts in guide and stage these files\. Then run git .* to end it\. To take it back, .* Then run git -C \S+ conflict' merge --abort, then resume the run$/);
  // Whoever takes their own side leaves nothing for a stash, and the merge is still there.
  git(lent, "checkout", "-q", "--ours", "guide");
  git(lent, "add", "guide");
  run(/^Nobody has ended the merge in \S+lent conflict\. Run (git .*?) to end it\./.exec(await said()));
  assert.equal(git(lent, "rev-list", "--count", "--merges", "HEAD"), "1");
  const next = await said();
  assert.match(next, /\?\? draft-\[secret\]/);
  assert.doesNotMatch(next, /synthetic-name/);
  run(/or run (git .*?), then resume\./.exec(next));
  await on("/t3 resume");
  assert.match(startedWith().begun.repos.platform, /what was not committed on `epic\/e0`/);
});

test("a resume of an ended epic waits for a file that somebody took out of the checkout they had lent to it", async () => {
  await left();
  const lent = join(home, "o", "lent work");
  git(root, "worktree", "add", "-q", lent, "epic/e0");
  const seed = { [wordKey(lent, "epic/e0")]: { run: "e0", at: { head: git(lent, "rev-parse", "HEAD"), branch: "epic/e0", dirty: 1, work: ["0123456789abcdef ?? draft"] } } };
  await assert.rejects(on("/t3 resume", { seed }), /^Error: draft in .*lent work is gone, which the run e0 had left there without a commit\. Put it back/);
  assert.equal(startedWith(), undefined);
});

test("the answers of its planning go on to the new epic and stay private", async () => {
  await left();
  await on("/t3 resume", { planning: { e1: "Private correction", e0: "Private answer" } });
  assert.deepEqual(assertBegun(startedWith().begun), { planAnswers: "Private answer\nPrivate correction" });
  assert.doesNotMatch(replies().join("\n"), /Private/);
});

test("a new T3, which knows none of the runs, goes on with an epic from its sealed input and what Git holds", async () => {
  await left({ identity: true });
  await loseStore();
  stage.runs = [];
  await on("/t3 resume");
  const { begun, ...rest } = startedWith();
  assert.deepEqual(rest, { project: root, issue: URL, given: null, ...chosen });
  assertBegun(begun);
});

test("an epic T3 has no version of is ended first, then goes on in a new one", async () => {
  await left();
  Object.assign(stage.runs[0], { endedAt: null, retired: true });
  const [, cancel, [what, name, { begun, ...rest }]] = await on("/t3 resume");
  assert.deepEqual([cancel, what, name], [["cancel", "e1"], "start", "epic"]);
  assert.deepEqual(rest, { project: root, issue: URL, given: null, ...chosen });
  assertBegun(begun);
});

test("an epic that passed has nothing left, and final records that disagree are reported", async () => {
  scene(feature(), [ended("e1", { status: "completed" })]);
  const { nodes } = stage.issue.comments;
  nodes.push(await save("epic", "e1", chosen));
  const success = { disposition: "passed", branch: "epic/e1", repos: [], summary: "", outcome: "done" };
  const answers = async (message, result) => {
    await on("/t3 resume", { result });
    assert.match(replies()[0], message);
    assert.deepEqual(did(), ["seen", "reply"]);
  };
  const conflict = /Conflicting final records/;
  await answers(conflict, success);
  nodes.push(made("Finished\n\n<!-- t3 epic e1 end passed -->"));
  await answers(/passed: nothing/, success);
  await answers(conflict, { ...success, disposition: "failed" });
  stage.runs[0].status = "cancelled";
  await answers(conflict, success);
  stage.runs = [];
  await answers(/passed: nothing/);
  nodes.push(made("<!-- t3 epic e1 end cancelled -->"));
  await answers(conflict);
});

test("the issue of one repository of an epic is not the epic's: nothing goes on or starts there", async () => {
  scene(at(made("<!-- t3 epic e1 api -->")));
  for (const command of ["/t3 resume", "/t3 epic", "/t3 program"]) {
    await on(command);
    assert.match(replies()[0], /belongs to the epic `e1`/);
    assert.deepEqual(did(), ["seen", "reply"]);
  }
});

test("a review loop started on an issue is woken, cut and named by the commands there, and once ended a resume says how it goes on", async () => {
  scene(at(made("Task", false)));
  T3.step = fakeStep((name, _, body) => name === "prompts" ? Effect.fail(new Error("cut")) : body);
  await assert.rejects(loop.body({ project: root, issue: URL }, { id: "deed" }).run(), /cut/);
  stage.issue.comments.nodes.push(made(replies()[0]), made("<!-- t3 ask deed owner-coder-1 -->"));
  stage.runs = [run("review-loop", "deed", { status: "paused" })];
  assert.deepEqual((await on("/t3 resume"))[1], ["wake", "deed"]);
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "deed"]]);
  await on("/t3 stop");
  assert.match(replies()[0], /review-loop.*deed/);
  stage.runs[0].endedAt = "then";
  await on("/t3 resume");
  assert.match(replies()[0], /"continue": "deed"/);
  assert.deepEqual(did(), ["seen", "reply"]);
});

test("on an issue where nothing was started, a resume says so", async () => {
  scene(at(made("New", false)));
  await on("/t3 resume");
  assert.match(replies()[0], /Nothing this T3 can vouch for was started/);
  assert.deepEqual(did(), ["seen", "reply"]);
});
