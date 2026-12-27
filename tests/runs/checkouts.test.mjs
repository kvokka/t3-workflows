// The last word on a checkout tells the next run what the one before left there, wherever that was cut short.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { stopWrites, wordKey } from "../support/records.mjs";
import { sandbox } from "../support/repos.mjs";
import { commands, git, records, refused } from "../support/runtime.mjs";

const { ciLogs } = await import("../../workflows/src/engine/files.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { ciOf } = await import("../../workflows/src/ci/ci.mjs");
const { forgetWord, lastWord, leftByChild, noted, stillAsLeft, strayed, takenAway, takenOver } = await import("../../workflows/src/runs/checkouts.mjs");
const { asRecorded } = await import("../../workflows/src/runs/ownership.mjs");
const { attempt } = await import("../../workflows/src/sessions/brief.mjs");
const { dir, repo, cleanup } = sandbox("checkouts");
after(cleanup);

let worktree, start, runs = 0;
beforeEach(async () => {
  records.clear();
  Object.assign(commands, { on: null, threads: {}, runs: {} });
  worktree = repo(`shop-${++runs}`, { files: { f: "baseline\n" } });
  start = await tree(worktree).run();
});
const place = (more) => ({ worktree, branch: "main", ...more });
const put = (file, text = "work") => writeFileSync(join(worktree, file), text);
const now = () => tree(worktree).run();
const accept = (said) => records.set(/first run t3 workflow store set '([^']+)' true$/.exec(said)?.[1] ?? assert.fail(said), true);
const word = async (branch = "main") => { const { time, repo, ...rest } = await lastWord(worktree, branch).run() ?? {}; return time && repo ? rest : null; };
const take = async (more) => takenOver("next", place(more), await lastWord(worktree, "main").run()).run();
const said = (run) => run.then(assert.fail, ({ message }) => message);
const gone = async (branch = "main") => (await takenAway(worktree, branch, await now()).run())?.paths ?? null;
// The session `coder-2` of the cancelled run `one` has had the checkout since the state `at`, and did something last at `updatedAt`.
const writing = async (at, updatedAt = new Date().toISOString()) => {
  commands.runs.one = { run: { runId: "one", workflow: "review-loop", status: "cancelled", endedAt: "then" }, steps: [{ name: "coder-2", kind: "agent", status: "cancelled", threadId: "writer" }] };
  commands.threads.writer = { threadId: "writer", status: "interrupted", activeRunId: null, updatedAt };
  await noted("one", place(), at, "coder-2").run();
};

test("each work in a checkout has a last word of its own, by the branch it needs there", async () => {
  await noted("one", place(), { ...start, beside: { other: start } }, "coder-1").run();
  assert.deepEqual(await word(), { run: "one", at: start, writer: "coder-1" });
  put("draft");
  await noted("one", place(), await now()).run();
  await noted("two", place({ branch: "epic/e1" }), start).run();
  assert.deepEqual([await word(), await word("epic/e1")], [{ run: "one", at: await now() }, { run: "two", at: start }]);
  await forgetWord(worktree, "main").run();
  assert.deepEqual([await word(), await word("epic/e1")], [null, { run: "two", at: start }]);
});

// The step needs one record for its second look, and the next run the other. A stop between the two would let a file go without a word.
for (const [what, prefix, step] of [
  ["session", "left/", () => {
    T3.agent = { try: () => Effect.sync(() => (put("draft"), { outcome: "done", thread: { threadId: "coder" }, value: "done" })) };
    return attempt("one", "coder-1", { client: "claude", preset: "coder", project: worktree, checkout: place({ at: start }), brief: "Work" });
  }],
  ["script", "scripts/", () => ciOf(1, { logs: ciLogs("one"), setup: place(), budgets: { ci: 30 }, run: "one", at: start, ci: "echo work > draft" })],
]) test(`the store has both records of what a ${what} left, or none`, async (t) => {
  let broken = null;
  stopWrites(t, (key, value) => broken?.(key, value));
  const found = () => [...records].filter(([key, value]) => (key.startsWith(prefix) || key.startsWith("checkouts/")) && (value.at ?? value).dirty).length;
  for (const at of [prefix, "checkouts/"]) {
    broken = (key, value) => key.startsWith(at) && (value.at ?? value).dirty;
    await assert.rejects(step().run(), /stopped/);
    assert.equal(found(), 0, at);
    rmSync(join(worktree, "draft"));
    records.clear();
  }
  broken = null;
  await step().run();
  assert.equal(found(), 2);
});

test("the last CI of an epic says what it left as well", async () => {
  await ciOf("final", { logs: ciLogs("one"), setup: place(), budgets: { ci: 30 }, run: "one", head: start.head, ci: "echo work > report" }).run();
  assert.deepEqual(await word(), { run: "one", at: await now() });
  rmSync(join(worktree, "report"));
  assert.deepEqual(await gone(), ["report"]);
});

test("what a run saw of the checkout after the one it started counts for the next one", async () => {
  // The child stopped before it could look at its own draft.
  commands.runs.child = { run: { runId: "child", workflow: "review-loop", status: "cancelled", endedAt: "then" }, steps: [{ name: "coder-1", kind: "agent", status: "cancelled", threadId: "writer" }] };
  commands.threads.writer = { threadId: "writer", status: "interrupted", activeRunId: null, updatedAt: new Date().toISOString() };
  await noted("child", place(), start, "coder-1").run();
  put("draft");
  assert.equal((await leftByChild("epic", "child", place(), start).run()).dirty, 1);
  renameSync(join(worktree, "draft"), join(dir, "draft"));
  assert.match(await said(take()), /Put the files of the run back, then run t3 workflow resume next/);
  renameSync(join(dir, "draft"), join(worktree, "draft"));
  assert.equal((await take()).dirty, 1);
});

test("a state that a person gave to the run is its last word from then on", async () => {
  put("draft");
  const at = await now();
  rmSync(join(worktree, "draft"));
  // Whichever way a step looks at it.
  for (const look of [() => asRecorded("epic", place(), at), () => stillAsLeft("epic", place(), at)]) {
    records.clear();
    accept(await said(look().run()));
    assert.equal((await look().run()).dirty, 0);
    assert.deepEqual(await word(), { run: "epic", at: await now() });
  }
});

test("the word of an unrelated run is none for a child that never began, and the checkout counts as its parent lent it", async () => {
  put("other");
  await noted("stranger", place(), await now()).run();
  rmSync(join(worktree, "other"));
  assert.deepEqual(await leftByChild("epic", "child", place(), start).run(), start);
  await noted("stranger", place(), { ...start, dirty: 1, work: ["w"] }).run();
  git(worktree, "commit", "-q", "--allow-empty", "-m", "docs: mine");
  assert.match(await said(leftByChild("epic", "child", place(), start).run()), /Expected a clean main in \S+ at \w+, found main/);
});

test("a run that needs another branch than the last session left asks for the switch, and goes on from the head that the person chose", async () => {
  git(worktree, "switch", "-qc", "side");
  git(worktree, "commit", "-q", "--allow-empty", "-m", "feat: aside");
  put("draft");
  await noted("one", place(), await now()).run();
  assert.match(await said(take({ base: start.head })), /^The last session in \S+ left it on side instead of main\. Switch back to main, and merge side there if its commits belong to the work, then run t3 workflow resume next$/);
  git(worktree, "switch", "-q", "main");
  renameSync(join(worktree, "draft"), join(dir, "draft"));
  assert.match(await said(take({ base: start.head })), /Put the files of the run back/);
  renameSync(join(dir, "draft"), join(worktree, "draft"));
  assert.deepEqual([(await take({ base: start.head })).head, (await now()).dirty], [start.head, 1]);
  // Any other branch is of somebody else.
  await noted("one", place(), { ...(await now()), branch: "side" }).run();
  git(worktree, "switch", "-qc", "personal");
  assert.match(await said(take()), /found personal at \w+ .*Move your work away and switch back to main/);
});

test("a session that stopped in a rebase leaves it to a person to end that", async () => {
  await noted("one", place(), { ...start, branch: "(detached)" }).run();
  git(worktree, "switch", "-q", "--detach");
  assert.match(await said(take()), /left it on \(detached\) instead of main\. Switch back to main, then run/);
  git(worktree, "switch", "-q", "main");
  put("f", "edited\n");
  git(worktree, "commit", "-qam", "feat: edit");
  execFileSync("git", ["-c", "sequence.editor=sed -i 1s/pick/edit/", "-c", "user.name=t", "-c", "user.email=t@example.org", "rebase", "-qi", "HEAD~1"], { cwd: worktree, stdio: "pipe" });
  await noted("one", place(), { ...(await now()), branch: "(detached)" }).run();
  const { groups: { command } } = /Finish the rebase of main there: resolve and stage each conflict, then run (?<command>git -C '\S+' rebase --continue)\. To take it back, first copy what you need/.exec(await said(take()));
  execFileSync("sh", ["-ec", command], { stdio: "pipe" });
  assert.equal((await take()).branch, "main");
});

test("a recovery misses each file that somebody took out after the last word, and none that is committed or that the session took out itself", async () => {
  put("draft");
  put("f", "edited\n");
  await noted("one", place(), await now()).run();
  assert.equal(await gone(), null);
  git(worktree, "restore", "f");
  assert.deepEqual(await gone(), ["f"]);
  put("f", "edited\n");
  git(worktree, "commit", "-qam", "feat: edit");
  assert.equal(await gone(), null);
  rmSync(join(worktree, "draft"));
  assert.deepEqual(await gone(), ["draft"]);
  // A session had the checkout since then. What it took out until its end is its own work.
  await writing((await word()).at);
  assert.equal(await gone(), null);
  commands.threads.writer.updatedAt = new Date(Date.now() - 60_000).toISOString();
  assert.deepEqual(await gone(), ["draft"]);
  commands.threads.writer = () => refused("no such thread");
  assert.deepEqual(await gone(), ["draft"], "nobody can tell when it ended");
});

test("a recovery misses an edit whose file somebody deleted, also where they staged that, and not one that the session deleted itself", async () => {
  put("f", "edited\n");
  put("new");
  await noted("one", place(), await now()).run();
  rmSync(join(worktree, "f"));
  git(worktree, "add", "-N", "new");
  rmSync(join(worktree, "new"));
  assert.deepEqual((await gone()).sort(), ["f", "new"]);
  git(worktree, "add", "-A");
  assert.deepEqual((await gone()).sort(), ["f", "new"]);
  await noted("one", place(), await now()).run();
  assert.equal(await gone(), null);
  git(worktree, "reset", "-q", "--hard");
  assert.deepEqual(await gone(), ["f"], "the deletion is work as well");
});

test("a recovery misses a lost edit also from another branch, whose commits have that file in another state", async () => {
  git(worktree, "switch", "-qc", "milestone");
  put("f", "milestone\n");
  git(worktree, "commit", "-qam", "feat: milestone");
  put("f", "edited\n");
  await noted("one", place({ branch: "milestone" }), await now()).run();
  git(worktree, "restore", "f");
  git(worktree, "switch", "-q", "main");
  assert.deepEqual(await gone("milestone"), ["f"]);
  // A commit on the branch of that work has it.
  git(worktree, "switch", "-q", "milestone");
  put("f", "edited\n");
  git(worktree, "commit", "-qam", "feat: edit");
  git(worktree, "switch", "-q", "main");
  assert.equal(await gone("milestone"), null);
});

test("a checkout of another repository in the same place lacks nothing of the work of the first one", async () => {
  const [first, other, spot] = [worktree, repo("other"), join(dir, "spot")];
  git(first, "worktree", "add", "-q", "-b", "work", spot);
  worktree = spot;
  put("draft");
  await noted("one", place({ branch: "work" }), await now()).run();
  rmSync(join(spot, "draft"));
  assert.deepEqual(await gone("work"), ["draft"]);
  git(first, "worktree", "remove", spot);
  git(other, "worktree", "add", "-q", "-b", "work", spot);
  assert.deepEqual([await gone("work"), await word("work")], [null, null]);
});

test("a recovery asks about work whose commit Git has no more", async () => {
  git(worktree, "commit", "-q", "--allow-empty", "-m", "feat: work");
  put("draft");
  await noted("one", place(), await now()).run();
  git(worktree, "add", "draft");
  git(worktree, "commit", "-q", "--amend", "--no-edit");
  assert.deepEqual(await gone(), null);
  git(worktree, "reflog", "expire", "--expire=now", "--all");
  git(worktree, "gc", "-q", "--prune=now");
  assert.deepEqual(await gone(), ["draft"]);
});

test("a recovery looks for the work on the branch that needs it, also where the session had left another one", async () => {
  git(worktree, "switch", "-qc", "aside");
  put("f", "edited\n");
  await noted("one", place(), await now()).run();
  git(worktree, "commit", "-qam", "feat: edit");
  git(worktree, "switch", "-q", "main");
  assert.deepEqual(await gone(), ["f"], "the next session goes on without that commit");
  git(worktree, "merge", "-q", "--ff-only", "aside");
  assert.equal(await gone(), null);
});

test("a commit of the mode alone has no edit of the file, but a change of its mode", async () => {
  const commit = () => { git(worktree, "add", "."); git(worktree, "commit", "-qm", "chore: mode"); };
  for (const [edit, staged, missed] of [[true, false, ["f"]], [false, false, null], [false, true, null]]) {
    git(worktree, "reset", "-q", "--hard", start.head);
    if (edit) put("f", "edited\n");
    else chmodSync(join(worktree, "f"), 0o755);
    if (staged) git(worktree, "add", "f");
    await noted("one", place(), await now()).run();
    git(worktree, "restore", "--staged", "--worktree", "f");
    assert.deepEqual(await gone(), ["f"]);
    chmodSync(join(worktree, "f"), 0o755);
    commit();
    assert.deepEqual(await gone(), missed, `${edit} ${staged}`);
  }
});

test("a recovery misses staged work that somebody only took out of the index", async () => {
  // The index alone has the staged text of these two, and a stash of what is there now would have the other one.
  put("f", "staged\n");
  put("new", "staged\n");
  git(worktree, "add", ".");
  put("f", "baseline\n");
  put("new", "working\n");
  put("both", "staged\n");
  put("cut", "staged\n");
  git(worktree, "add", "both", "cut");
  rmSync(join(worktree, "cut"));
  const at = await now();
  assert.deepEqual(at.work.map((one) => one.slice(17)).sort(), ["A. both", "AD cut", "AM new", "MM f"]);
  await setTimeout(20); // the clock of a file system ticks every few milliseconds
  await writing(at, new Date(Date.now() - 5000).toISOString());
  await setTimeout(20);
  git(worktree, "reset", "-q");
  assert.equal((await now()).dirty, 2);
  assert.deepEqual((await gone()).sort(), ["cut", "f", "new"]);
  // The version of the folder in its place is no copy of it either.
  git(worktree, "add", "new");
  assert.deepEqual((await gone()).sort(), ["cut", "f", "new"]);
  git(worktree, "reset", "-q");
  accept(await said(take()));
  assert.equal((await take()).dirty, 2);
});

test("a stash with the name of the work has only what lay in the checkout then, each text of the index and the folder on its own", async () => {
  const stash = (...paths) => git(worktree, "stash", "push", "-q", "--include-untracked", "--message", "left on main", ...paths);
  put("draft");
  put("notes");
  put("both", "staged\n");
  put("f", "staged\n");
  git(worktree, "add", "both", "f");
  put("both", "working\n");
  put("f", "working\n");
  const first = await now();
  await noted("one", place(), first).run();
  renameSync(join(worktree, "draft"), join(dir, "draft"));
  git(worktree, "add", "both"); // the text of the index is gone
  stash();
  assert.deepEqual((await gone()).sort(), ["both", "draft"]);
  renameSync(join(dir, "draft"), join(worktree, "draft"));
  stash();
  assert.deepEqual(await gone(), ["both"]);
  put("both", "staged\n");
  git(worktree, "add", "both");
  put("both", "working\n");
  stash();
  assert.equal(await gone(), null);
  // A commit of the text in the index can have the rest, and only that.
  git(worktree, "stash", "clear");
  await noted("one", place(), start).run();
  put("price", "staged\n");
  git(worktree, "add", "price");
  put("price", "staged and more\n");
  await noted("one", place(), await now()).run();
  git(worktree, "commit", "-qm", "feat: set a price");
  stash();
  assert.equal(await gone(), null);
  git(worktree, "stash", "drop", "-q");
  assert.deepEqual(await gone(), ["price"]);
  git(worktree, "reset", "-q", "--hard", start.head);
  await noted("one", place(), first).run();
  // A person can take a file out of the index before the stash, or put it in.
  for (const [before, after] of [[() => git(worktree, "add", "moved", "f"), () => git(worktree, "reset", "-q")], [() => {}, () => git(worktree, "add", "moved", "f")]]) {
    git(worktree, "stash", "clear");
    put("moved");
    put("f", "edited\n");
    before();
    await noted("one", place(), await now()).run();
    after();
    stash();
    assert.equal(await gone(), null);
  }
  // One of the mode, of another text, or of an unrelated file has nothing of it.
  git(worktree, "stash", "clear");
  put("f", "edited\n");
  await noted("one", place(), await now()).run();
  put("f", "baseline\n");
  chmodSync(join(worktree, "f"), 0o755);
  stash();
  assert.deepEqual(await gone(), ["f"]);
  git(worktree, "stash", "clear");
  put("f", "another\n");
  stash();
  assert.deepEqual(await gone(), ["f"]);
  await noted("one", place(), first).run();
  git(worktree, "stash", "clear");
  put("other");
  stash();
  assert.deepEqual((await gone()).sort(), ["both", "draft", "f", "notes"]);
});

test("a stash with the name of the work says that nothing of it is missing, as long as it came after the last word", async () => {
  const stash = () => git(worktree, "stash", "push", "-q", "--include-untracked", "--message", "left on main");
  put("earlier");
  stash();
  await setTimeout(1100); // a stash has whole seconds
  put("draft");
  await noted("one", place(), await now()).run();
  rmSync(join(worktree, "draft"));
  assert.deepEqual(await gone(), ["draft"]);
  put("draft");
  stash();
  assert.equal(await gone(), null);
});

test("a recovery knows what a loop of an earlier version left, by the last one that began there", async () => {
  put("draft");
  const at = await now();
  rmSync(join(worktree, "draft"));
  const kept = (run, startedAt, more, steps = []) => {
    commands.runs[run] = { run: { runId: run, startedAt, status: "cancelled", endedAt: new Date(Date.now() - 5000).toISOString() }, steps };
    records.set(`review-loop/runs/${run}`, { worktree, branch: "main", task: "Work", ...more });
  };
  kept("second", "2026-12-02", { at });
  kept("first", "2026-12-01", { at: start });
  kept("elsewhere", "2026-12-03", { at: start, worktree: "/other" });
  kept("unplaced", "2026-12-04", {});
  assert.deepEqual(await takenAway(worktree, "main", await now()).run(), { run: "second", at, paths: ["draft"] });
  // Its last session can have ended after it had kept its position, and a stash after its end has the work.
  const step = (name, more) => ({ name, kind: "step", status: "completed", ...more });
  kept("second", "2026-12-02", { at: start }, [step("coder-1/left", { result: "none" }), step("keep-coder-1"), step("coder-2/left", { result: JSON.stringify(at) })]);
  assert.deepEqual(await gone(), ["draft"]);
  put("draft");
  git(worktree, "stash", "push", "-q", "--include-untracked", "--message", "left on main");
  assert.equal(await gone(), null);
  git(worktree, "stash", "drop", "-q");
  // A word of this version counts more.
  await noted("one", place(), start).run();
  assert.equal(await gone(), null);
  assert.ok(records.has(wordKey(worktree)));
});

// Two repositories with a linked worktree each on the branch `work`. `swap()` gives the place `at` of the first one to the second, or back.
const exchanged = () => {
  const [one, two] = ["one", "two"].map((name) => {
    const path = repo(`${name}-${runs}`, { files: { f: `${name}\n` } }), tree = join(dir, `${name}-tree-${runs}`);
    git(path, "worktree", "add", "-q", "-b", "work", tree);
    return { path, tree };
  });
  const at = one.tree, places = [[one, join(dir, `aside-${runs}`)], [two, two.tree]];
  return { one: one.path, two: two.path, at, swap: () => {
    const [[now, aside], [next, from]] = places;
    git(now.path, "worktree", "move", at, aside);
    git(next.path, "worktree", "move", from, at);
    places.reverse();
    places[1][1] = aside;
  } };
};
const lack = async (at) => (await takenAway(at, "work", await tree(at).run()).run())?.paths ?? null;

test("two repositories that take turns in one place keep a last word each, through writes, a clean-up and the return of the first", async () => {
  const { one, two, at, swap } = exchanged();
  const note = async (run) => noted(run, { worktree: at, branch: "work" }, await tree(at).run()).run();
  writeFileSync(join(at, "draft"), "work");
  await note("one");
  rmSync(join(at, "draft"));
  assert.deepEqual(await lack(at), ["draft"]);
  swap();
  assert.equal(await lack(at), null);
  await note("two");
  assert.equal((await lastWord(at, "work").run()).run, "two");
  swap();
  assert.deepEqual(await lack(at), ["draft"]);
  // The run of the second one can come late with a word, and knows its repository.
  await noted("two", { worktree: at, branch: "work", project: two }, { ...start, branch: "work" }).run();
  assert.deepEqual([await lack(at), (await lastWord(at, "work").run()).run], [["draft"], "one"]);
  swap();
  assert.equal((await lastWord(at, "work").run()).at.head, start.head);
  await forgetWord(at, "work").run();
  assert.equal(await lastWord(at, "work").run(), null);
  swap();
  assert.deepEqual(await lack(at), ["draft"]);
  // The search for work that a checkout has no more finds it as well, whoever wrote there last.
  swap();
  await note("two");
  const checkouts = [one, two].map((path) => ({ repo: join(path, ".git"), path, branch: "main" }));
  assert.deepEqual((await strayed("work", checkouts).run()).map(({ cwd, run }) => [cwd, run]), [[at, "one"]]);
  swap();
  writeFileSync(join(at, "draft"), "work");
  assert.equal(await lack(at), null);
  await forgetWord(at, "work").run();
  await forgetWord(at, "work").run();
  swap();
  await forgetWord(at, "work").run();
  assert.deepEqual([...records.keys()].filter((key) => key.startsWith("checkouts/")), []);
});

test("what a loop of an earlier version left counts in its own repository alone", async () => {
  const { one, at, swap } = exchanged();
  writeFileSync(join(at, "draft"), "work");
  commands.runs.old = { run: { runId: "old", startedAt: "2026-12-02", status: "cancelled", endedAt: new Date(Date.now() - 5000).toISOString() }, steps: [] };
  records.set("review-loop/runs/old", { worktree: at, branch: "work", common: join(one, ".git"), task: "Work", at: await tree(at).run() });
  rmSync(join(at, "draft"));
  assert.deepEqual(await lack(at), ["draft"]);
  swap();
  assert.equal(await lack(at), null);
});
