// The commands of the owner on the issue of an epic or of a review loop (github-comment.mjs), on the stage of
// lib/test-commands.mjs: `node lib/commands-epic.test.mjs`.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeStep, git } from "../support/runtime.mjs";
import { URL, apiRepo, at, cleanup, home, made, model, on, removeFiles, replies, root, run, save, stage } from "../support/commands.mjs";

after(removeFiles);
const { worktreeOf } = await import("../../workflows/src/runs/worktrees.mjs");
const { default: loop } = await import("../../workflows/review-loop.mjs");
const chosen = { push: false, task: "private task", base: "stable", architect: model, planReviewers: [model],
  approvePlan: true, reviews: 1, ciCycles: 5, seamReviewer: null };
const custom = join(home, "o", "shop work");
const usual = join(home, ".t3/worktrees/shop/epic-e0");
let api, begun, rest;

test("an epic of its own is the newest of the issue: no second one joins it, and it starts nothing after it", async () => {
  stage.issue = at(made("Feature", false), [made("<!-- t3 epic e0 started e0 -->"), made("<!-- t3 epic e1 started e1 -->"), made("<!-- t3 epic e1 plan -->"), made("thanks", false)]);
  stage.runs = [run("epic", "e1"), run("epic", "e0", { endedAt: "then" })];
  for (const start of ["/t3 epic", "/t3 program"]) {
    await on(start);
    assert.match(replies()[0], /epic `e1` is still under way/);
  }
  await on("/t3 stop");
  assert.match(replies()[0], /goes on to its end/);
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "e1"]]);

  await on("/t3 resume");
  assert.match(replies()[0], /under way and no step of it failed\. /);
});

test("that epic, once ended, does not go on while a setting of the resume is invalid or a loop of it failed its cleanup, and its uncommitted work stays", async () => {
  ({ path: api } = await worktreeOf(apiRepo, "epic/e1", git(apiRepo, "rev-parse", "HEAD"), undefined, { id: "e1" }).run());
  git(api, "commit", "-qm", "half", "--allow-empty");
  writeFileSync(join(api, "open"), "not committed");
  git(root, "switch", "-qc", "epic/e0");
  git(root, "commit", "-qm", "docs", "--allow-empty");
  git(root, "switch", "-q", "main");
  stage.runs[0].endedAt = "then";
  stage.issue.comments.nodes.push(await save("epic", "e1", { ...chosen, watcher: "gone", thread: "gone",
    waited: {}, worktrees: { api }, begun: { common: "old state", repos: {} }, token: "private" }));
  await on('/t3 resume {"ciCycles":0}');
  assert.match(replies()[0], /Cannot restore settings/);
  assert.ok(!stage.calls.some(([what]) => what === "start"));
  assert.match(git(api, "status", "--porcelain"), /open/);
  const leftover = run("review-loop", "leftover", { key: "e1/build/api", parent: "e1", endedAt: "then", status: "cancelled" });
  stage.runs.push(leftover);
  cleanup.set("leftover", "failed");
  await assert.rejects(on("/t3 resume"), /Cleanup failed.*leftover/);
  assert.match(git(api, "status", "--porcelain"), /open/);
  assert.ok(!stage.calls.some(([what]) => what === "start"));
  cleanup.clear();
});

test("a path the caller supplied and a checkout someone placed at the usual path both lack proof of creation: the owner's edit there stops the resume of that epic", async () => {
  mkdirSync(join(home, ".t3/worktrees/shop"));
  git(root, "worktree", "add", custom, "epic/e0");
  for (const path of [custom, usual]) {
    if (path !== custom) git(root, "worktree", "move", custom, path);
    writeFileSync(join(path, "owner-edit"), "pending");
    await assert.rejects(on("/t3 resume"), (e) => e.message.includes(path) && /epic\/e0.*\n\?\? owner-edit/.test(e.message));
    assert.equal(git(path, "status", "--porcelain"), "?? owner-edit");
    assert.equal(git(path, "stash", "list"), "");
    assert.ok(!stage.calls.some(([what]) => what === "start" || what === "reply"));
  }
});

test("a resume of that ended epic starts a new one with the issue and the work of every epic before it, what was not committed too, and closes the issues of the last", async () => {
  rmSync(join(usual, "owner-edit"));
  const went = await on("/t3 resume");
  const [, [, again, input]] = went;
  ({ begun, ...rest } = input);
  assert.equal(again, "epic");
  assert.deepEqual(rest, { root, issue: URL, ...chosen });
  assert.match(begun.common, /^## The work already begun.*step `begun`.*t3 workflow show run --json/s);
  assert.match(begun.repos.api, /`epic\/e1`: 1 commits.*what was not committed on `epic\/e1`/s);
  assert.match(begun.repos.root, /`epic\/e0`: 1 commits/);
  assert.equal(git(api, "status", "--porcelain"), "");
  assert.match(replies()[0], /goes on with the work of the epic `e1`[^]*<!-- t3 epic abcdef0123456789 started/);
  assert.deepEqual(went.at(-1), ["close", "part"]);
});

test("the answers of its planning go on to the new epic and stay private", async () => {
  const planning = { e1: "Private correction", e0: "Private answer" };
  const resumed = await on("/t3 resume", { planning });
  assert.deepEqual(resumed[1][2].begun, { ...begun, planAnswers: "Private answer\nPrivate correction" });
  assert.doesNotMatch(replies().join("\n"), /Private/);
});

test("so it does in a new T3, which knows none of the runs", async () => {
  stage.runs = [];
  assert.deepEqual((await on("/t3 resume"))[1][2].begun, begun);
});

test("an epic T3 has no version of is ended first, then goes on as above", async () => {
  stage.runs = [run("epic", "e1"), run("epic", "e0", { endedAt: "then" })];
  Object.assign(stage.runs[0], { endedAt: null, retired: true });
  const retired = await on("/t3 resume");
  assert.deepEqual(retired.slice(1, 3).map(([what, id]) => [what, id]), [["cancel", "e1"], ["start", "epic"]]);
  assert.deepEqual(retired[2][2], { ...rest, begun });
});

test("an epic that passed has nothing left, and final records that disagree are reported (the issue above)", async () => {
  const success = { disposition: "passed", branch: "epic/e1", repos: [], summary: "", outcome: "done" };
  stage.runs = [run("epic", "e1", { endedAt: "then", status: "completed" })];
  const conflict = async (result) => {
    await on("/t3 resume", { result });
    assert.match(replies()[0], /Conflicting final records/);
    assert.deepEqual(stage.calls.map(([op]) => op), ["seen", "reply"]);
  };
  await conflict(success);
  stage.issue.comments.nodes.push(made("Finished\n\n<!-- t3 epic e1 end passed -->"));
  await on("/t3 resume", { result: success });
  assert.match(replies()[0], /passed: nothing/);
  await conflict({ ...success, disposition: "failed" });
  stage.runs[0].status = "cancelled";
  await conflict(success);
  stage.runs = [];
  await on("/t3 resume");
  assert.match(replies()[0], /passed: nothing/);
  assert.deepEqual(stage.calls.map(([op]) => op), ["seen", "reply"]);
  stage.issue.comments.nodes.push(made("<!-- t3 epic e1 end cancelled -->"));
  await conflict();
});

test("the issue of one repository of an epic is not the epic's: nothing goes on or starts there", async () => {
  stage.issue = at(made("<!-- t3 epic e1 api -->"));
  await on("/t3 resume");
  assert.match(replies()[0], /belongs to the epic `e1`/);
  for (const start of ["/t3 epic", "/t3 program"]) {
    await on(start);
    assert.match(replies()[0], /belongs to the epic `e1`/);
    assert.ok(!stage.calls.some(([what]) => what === "start"));
  }
});

test("a review loop started on an issue is woken, cut and named by the commands there", async () => {
  stage.issue = at(made("Task", false));
  stage.calls = [];
  T3.step = fakeStep((name, _, body) => name === "prompts" ? Effect.fail(new Error("cut")) : body);
  await assert.rejects(loop.body({ project: root, issue: URL }, { id: "deed" }).run(), /cut/);
  stage.issue.comments.nodes.push(made(replies()[0]), made("<!-- t3 ask deed owner-coder-1 -->"));
  stage.runs = [run("review-loop", "deed", { status: "paused" })];
  assert.deepEqual((await on("/t3 resume"))[1], ["wake", "deed"]);
  assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "deed"]]);
  await on("/t3 stop");
  assert.match(replies()[0], /review-loop.*deed/);
});

test("on an issue where nothing was started, a resume says so", async () => {
  stage.issue = at(made("New", false));
  await on("/t3 resume");
  assert.match(replies()[0], /Nothing was started/);
});
