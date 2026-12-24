// Lose the worker after publishing the accepted commit. A replacement must settle the issue before delivery.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { commands, fakeStart, fakeStep, git, records, refused, replay } from "../support/runtime.mjs";
import { fakeGitHub } from "../support/github.mjs";
import { GATE, sandbox } from "../support/repos.mjs";

const { repo, cleanup } = sandbox("program-close");
after(cleanup);
const root = repo("shop", { files: { "t3.json": GATE }, origin: true });
const origin = root + ".git";
const branch = "program/aaaa";
// GitHub: the program's issue. The milestone opened under it is closed once, and the reply to that is lost.
const hub = fakeGitHub("https://github.com/o/shop");
const issue = hub.issue(hub.url + "/issues/1", { title: "Export" }).url, ticket = hub.url + "/issues/2";
const pulls = hub.pulls, builds = [];
let closes = 0, head, milestone;
hub.on = (args, go) => {
  if (args[1] !== "close") return go();
  assert.deepEqual([args[2], args.at(-1)], [ticket, "completed"]);
  closes++;
  return go(), refused("lost close response");
};
commands.runs.aaaa = { run: { status: "cancelled", endedAt: "now" }, steps: [{ name: "onEnd", status: "completed" }] };

T3.stop = (reason) => Effect.fail(new Error(reason));
T3.runs = ({ workflow }) => Effect.succeed(workflow === "review-loop" ? builds : []);
T3.start = fakeStart(({ name }, { worktree, branch }, { key }) => {
  assert.equal(name, "review-loop");
  writeFileSync(join(worktree, "export.test"), "Export orders");
  git(worktree, "add", ".");
  git(worktree, "commit", "-qm", "export");
  head = git(worktree, "rev-parse", "HEAD");
  records.set("run-results/build", { disposition: "passed", outcome: "passed", branch, worktree, score: 10, head, summary: "" });
  builds.push({ workflow: name, key, id: "build", title: "Export", status: "completed", endedAt: "now" });
  return { runId: "build" };
});
const { default: program } = await import("../../workflows/program.mjs");
const { closureMark, milestoneLinks } = await import("../../workflows/src/program/told.mjs");
const input = { root, issue, goal: "Export orders", epic: { planReviewers: [] } };
const resume = (id, next = replay()) => {
  T3.agent = next.agent((name) => ({ outcome: "done", value: name.startsWith("completion-") ? { gaps: [] }
    : { done: true, note: "Export complete", coverage: [{ criterion: "Export", repo: "root", file: "export.test", line: 1 }] } }));
  return next.run(program.body({ ...input, program: "aaaa" }, { id }));
};

test("a worker lost after it published the accepted commit leaves the milestone open and without a report", async () => {
  const first = replay();
  T3.agent = first.agent(() => ({ outcome: "done", value: { done: false, title: "Export", task: input.goal, note: "" } }));
  const step = T3.step;
  T3.step = fakeStep((name, options, body) => name === "gh-close" ? Effect.fail(new Error("interrupted")) : step(name, options, body));
  await assert.rejects(first.run(program.body(input, { id: "aaaa" })), /interrupted/);
  assert.ok(first.journal.has("publish-1"));
  assert.equal(git(origin, "rev-parse", branch), head);
  milestone = hub.issues.get(ticket);
  assert.equal(milestone.state, "OPEN");
  assert.equal(milestone.comments.length, 0);
  await program.onEnd(input, { id: "aaaa", outcome: "cancelled" }).run();
});

test("a run that goes on with that program needs the commit on origin and the milestone not closed by hand, and records its closing before the close whose reply is lost", async () => {
  git(origin, "update-ref", "refs/heads/" + branch, "main");
  await assert.rejects(resume("lost"), /must be reachable/);
  assert.deepEqual([milestone.state, closes, pulls.length], ["OPEN", 0, 0]);
  git(root, "push", "-q", "origin", branch);
  Object.assign(milestone, { state: "CLOSED", stateReason: "NOT_PLANNED" });
  await assert.rejects(resume("manual"), /Published milestone 1 needs its original closing record/);
  Object.assign(milestone, { state: "OPEN", stateReason: null });
  await assert.rejects(resume("closing"), /lost close response/);
  assert.equal(milestone.state, "CLOSED");
  assert.ok(records.has(branch + "/closing"));
});

test("a retry of that close checks the closing proof again after a pause between editing the draft and marking it ready", async () => {
  const next = replay();
  const retry = () => resume("resume", next);
  const original = T3.step;
  T3.step = fakeStep((name, options, body) => name === "gh-ready-end-1" ? Effect.fail(new Error("paused")) : original(name, options, body));
  await assert.rejects(retry(), /paused/);
  T3.step = original;
  assert.ok(!records.has(branch + "/closing"));
  assert.ok(pulls[0].isDraft);
  Object.assign(milestone, { state: "OPEN", stateReason: null });
  await assert.rejects(retry(), /Incomplete milestone history/);
  Object.assign(milestone, { state: "CLOSED", stateReason: "COMPLETED" });
  const other = closureMark("aaaa", "m1", "merge", false, [{ repo: "root", head: git(root, "rev-parse", "main") }], null);
  milestone.comments.push({ viewerDidAuthor: true, body: other });
  await assert.rejects(retry(), /Milestone history changed/);
  assert.ok(pulls[0].isDraft);
  milestone.comments.pop();
  const result = await retry();
  assert.deepEqual([result.milestones, milestone.state, closes, pulls[0].isDraft], [1, "CLOSED", 1, false]);
  assert.ok(pulls[0].body.includes("Closes " + ticket));
  assert.ok(milestone.comments[0].body.includes(head));
  assert.equal(builds.length, 1);
});

test("with no pending publication, that milestone reopened requires replanning, and what going on ended is told on the program's issue and on the milestone planned again", async () => {
  // Draft previews still work.
  Object.assign(milestone, { state: "OPEN", stateReason: null });
  pulls[0].isDraft = true;
  await assert.rejects(milestoneLinks(root, issue, "aaaa", 0, true).run(), /Incomplete milestone history/);
  await program.onEnd(input, { id: "resume", outcome: "completed" }).run();
  const replan = replay();
  const journalled = T3.step;
  T3.step = fakeStep((name, options, body) => name === "resume-ended"
    ? Effect.succeed({ outcome: "done", value: ["epic old: it cannot go on"] }) : journalled(name, options, body));
  await assert.rejects(resume("replan", replan), /Milestone 1 is still open/);
  assert.match(hub.issues.get(issue).comments.at(-2).body, /^## The program goes on at milestone 1\n\nThe run replan ended what could not go on:\n\n- epic old: it cannot go on\n\n<!-- t3 program aaaa m1\.2 resumed -->/);
  assert.match(milestone.comments.at(-1).body, /^## Milestone 1 is planned again[^]*The run replan of the program ended:\n\n- epic old: it cannot go on[^]*<!-- t3 program aaaa m1\.2 again -->/);
  assert.equal(closes, 1);
  assert.ok(pulls[0].isDraft && pulls[0].body.includes(ticket) && !pulls[0].body.includes("Closes"));
});

test("a milestone merged with a part left out names that part on the issue of the next one, which its own issue then points to", async () => {
  await program.onEnd(input, { id: "replan", outcome: "failed" }).run();
  Object.assign(milestone, { state: "CLOSED", stateReason: "COMPLETED" });
  milestone.comments[0].body = closureMark("aaaa", "m1", "merge", false, [{ repo: "root", head }], "the cart");
  const partial = replay();
  T3.agent = partial.agent(() => ({ outcome: "done", value: { done: false, title: "Cart", task: "Sell from a cart", note: "" } }));
  const journalled = T3.step;
  T3.step = fakeStep((name, options, body) => name === "loop-2/branch" ? Effect.fail(new Error("interrupted")) : journalled(name, options, body));
  await assert.rejects(partial.run(program.body({ ...input, program: "aaaa" }, { id: "partial" })), /interrupted/);
  const next = [...hub.issues.values()].find((i) => i.title === "Milestone 2: Cart");
  assert.match(next.body, new RegExp(`The milestone before it, ${ticket}, was built in part and left out: the cart\n`));
  assert.equal(milestone.comments.at(-1).body, `🧩 The milestone after this one: ${next.url}\n\n<!-- t3 program aaaa m2 after -->`);
});
