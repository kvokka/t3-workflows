// The worker is lost after it published the accepted commit and before the milestone's issue is closed. The run that
// goes on closes that milestone from its saved record first, and only then plans or delivers.
import assert from "node:assert/strict";
import { plain } from "../support/records.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { GATE, sandbox } from "../support/repos.mjs";
import { commands, fakeStart, fakeStep, git, records, refused, replay } from "../support/runtime.mjs";

T3.stop = (reason) => Effect.fail(new Error(reason));
const { default: program } = await import("../../workflows/program.mjs");
const { closureMark } = await import("../../workflows/src/github/record.mjs");
const { milestoneLinks } = await import("../../workflows/src/program/told.mjs");

const { repo, cleanup } = sandbox("program-close");
after(cleanup);
commands.runs.aaaa = { run: { status: "cancelled", endedAt: "now" }, steps: [{ name: "onEnd", status: "completed" }] };
const branch = "program/aaaa";
let scenarios = 0;

// A program whose first milestone was built and published, cut off before its issue was closed, and cancelled: its
// checkout, GitHub (`hub`), the milestone's issue, the accepted commit `head` and the runs that built. The first close
// of an issue loses its reply.
const published = async () => {
  records.clear();
  const name = `shop${++scenarios}`;
  const project = repo(name, { files: { "t3.json": GATE }, origin: true });
  const hub = fakeGitHub(`https://github.com/o/${name}`);
  const issue = hub.issue(`${hub.url}/issues/1`, { title: "Export" }).url, ticket = `${hub.url}/issues/2`;
  const made = { project, origin: `${project}.git`, hub, issue, ticket, builds: [], closes: 0 };
  hub.on = (args, go) => {
    if (args[1] !== "close") return go();
    assert.deepEqual([args[2], args.at(-1)], [ticket, "completed"]);
    return go(), ++made.closes === 1 ? refused("lost close response") : "";
  };
  T3.runs = ({ workflow }) => Effect.succeed(workflow === "review-loop" ? made.builds : []);
  T3.start = fakeStart(({ name }, { worktree, parent }, { key }) => {
    assert.equal(name, "review-loop");
    writeFileSync(join(worktree, "export.test"), "Export orders");
    git(worktree, "add", ".");
    git(worktree, "commit", "-qm", "export");
    made.head = git(worktree, "rev-parse", "HEAD");
    records.set("run-results/build", { disposition: "passed", outcome: "passed", branch: parent.branch, worktree, score: 10, head: made.head, summary: "" });
    made.builds.push({ workflow: name, key, id: "build", title: "Export", status: "completed", endedAt: "now" });
    return { runId: "build" };
  });
  made.input = { project, issue, goal: "Export orders", planReviewers: [] };
  const first = replay();
  T3.agent = first.agent(() => ({ outcome: "done", value: { done: false, title: "Export", task: "Export orders", note: "" } }));
  const { step } = T3;
  T3.step = fakeStep((name, options, body) => name === "gh-close" ? Effect.fail(new Error("interrupted")) : step(name, options, body));
  await assert.rejects(first.run(program.body(made.input, { id: "aaaa" })), /interrupted/);
  assert.ok(first.journal.has("publish-1"));
  made.milestone = hub.issues.get(ticket);
  await program.onEnd(made.input, { id: "aaaa", outcome: "cancelled" }).run();
  return made;
};
// The program gone on with by the run `id`, whose architect finds the goal reached.
const resume = ({ input }, id, next = replay()) => {
  T3.agent = next.agent((name) => ({ outcome: "done", value: name.startsWith("completion-") ? { gaps: [] }
    : { done: true, note: "Export complete", coverage: [{ criterion: "Export", repo: "platform", file: "export.test", line: 1 }] } }));
  return next.run(program.body({ ...input, program: "aaaa" }, { id }));
};
const state = (issue, state, stateReason = null) => Object.assign(issue, { state, stateReason });

test("a worker lost after it published the accepted commit leaves the milestone open and unreported, and the next run records its close before it asks GitHub for it", async () => {
  const made = await published();
  const { project, origin, hub, milestone, head } = made;
  assert.equal(git(origin, "rev-parse", branch), head);
  assert.deepEqual([milestone.state, milestone.comments.length], ["OPEN", 0]);
  // The commit gone from origin, or the milestone closed by hand, and nothing is closed or delivered.
  git(origin, "update-ref", "refs/heads/" + branch, "main");
  await assert.rejects(resume(made, "lost"), /must be reachable/);
  assert.deepEqual([milestone.state, made.closes, hub.pulls.length], ["OPEN", 0, 0]);
  git(project, "push", "-q", "origin", branch);
  state(milestone, "CLOSED", "NOT_PLANNED");
  await assert.rejects(resume(made, "manual"), /Published milestone 1 needs its original closing record/);
  state(milestone, "OPEN");
  await assert.rejects(resume(made, "closing"), /lost close response/);
  assert.equal(milestone.state, "CLOSED");
  assert.ok(records.has(branch + "/closing"));
});

test("after a lost reply to the close the next run closes nothing twice, and checks the closing proof again after a pause before the pull request is ready", async () => {
  const made = await published();
  const { project, hub: { pulls }, milestone, ticket, head } = made;
  await assert.rejects(resume(made, "closing"), /lost close response/);
  const next = replay();
  const retry = () => resume(made, "resume", next);
  const { step } = T3;
  T3.step = fakeStep((name, options, body) => name === "gh-ready-end-1" ? Effect.fail(new Error("paused")) : step(name, options, body));
  await assert.rejects(retry(), /paused/);
  T3.step = step;
  assert.ok(!records.has(branch + "/closing"));
  assert.ok(pulls[0].isDraft);
  state(milestone, "OPEN");
  await assert.rejects(retry(), /Incomplete milestone history/);
  state(milestone, "CLOSED", "COMPLETED");
  const other = closureMark("aaaa", "m1", "merge", false, [{ repo: "platform", head: git(project, "rev-parse", "main") }], null);
  made.hub.comment(milestone.url, other);
  await assert.rejects(retry(), /Milestone history changed/);
  assert.ok(pulls[0].isDraft);
  milestone.comments.pop();
  const result = await retry();
  assert.deepEqual([result.milestones, milestone.state, made.closes, pulls[0].isDraft], [1, "CLOSED", 1, false]);
  assert.ok(pulls[0].body.includes("Closes " + ticket));
  assert.ok(milestone.comments[0].body.includes(head));
  assert.equal(made.builds.length, 1);
});

test("a settled milestone that was reopened is planned again, and what the run ended first is told on the program's issue and on the milestone's", async () => {
  const made = await published();
  const { project, issue, hub, milestone, ticket, input } = made;
  await assert.rejects(resume(made, "closing"), /lost close response/);
  await resume(made, "resume");
  await program.onEnd(input, { id: "resume", outcome: "completed" }).run();
  state(milestone, "OPEN");
  hub.pulls[0].isDraft = true;
  await assert.rejects(milestoneLinks(project, issue, "aaaa", 0, true).run(), /Incomplete milestone history/);
  const replan = replay();
  const { step } = T3;
  T3.step = fakeStep((name, options, body) => name === "resume-ended"
    ? Effect.succeed({ outcome: "done", value: ["epic old: it cannot go on"] }) : step(name, options, body));
  await assert.rejects(resume(made, "replan", replan), /Milestone 1 is still open/);
  assert.match(plain(hub.issues.get(issue).comments.at(-2).body), /^## The program goes on at milestone 1\n\nThe run replan ended what could not go on:\n\n- epic old: it cannot go on\n\n<!-- t3 program aaaa m1\.2 resumed -->/);
  assert.match(milestone.comments.at(-1).body, /^## Milestone 1 is planned again[^]*The run replan of the program ended:\n\n- epic old: it cannot go on[^]*<!-- t3 program aaaa m1\.2 again -->/);
  assert.equal(made.closes, 1);
  // The preview of its draft still works, and claims to close nothing.
  const [pull] = hub.pulls;
  assert.ok(pull.isDraft && pull.body.includes(ticket) && !pull.body.includes("Closes"));
});

test("a milestone that a person opened again after its close stays open and is planned again, and one opened on the advice of a run closes with a new record", async () => {
  for (const advised of [false, true]) {
    const made = await published();
    const { hub, milestone, ticket } = made;
    // GitHub closed the issue, T3 stopped before the step had its result, and somebody edited the record of it.
    await assert.rejects(resume(made, "closing"), /lost close response/);
    Object.assign(milestone.comments[0], { body: "Mine", lastEditedAt: "now" });
    if (advised) await assert.rejects(resume(made, "look"), new RegExp(`${ticket}\\. Check its closing comment or reopen the milestone`));
    hub.reopen(ticket);
    if (advised) {
      assert.equal((await resume(made, "resume")).milestones, 1);
      assert.match(milestone.comments[1].body, /^Merged into `program\/aaaa`/);
    } else await assert.rejects(resume(made, "resume"), /Milestone 1 is still open/);
    assert.deepEqual([milestone.state, made.closes, records.has(`${branch}/closing`)], advised ? ["CLOSED", 2, false] : ["OPEN", 1, false]);
  }
});

test("a recovery that fails for another reason keeps the word that a milestone was closed", async () => {
  const made = await published();
  const { hub, milestone, ticket } = made;
  await assert.rejects(resume(made, "closing"), /lost close response/);
  const { on } = hub;
  hub.on = (args, go) => args.join(" ").includes("comments(first:") && args.includes(`url=${ticket}`) ? refused("HTTP 502") : on(args, go);
  await assert.rejects(resume(made, "offline"), /HTTP 502/);
  hub.on = on;
  Object.assign(milestone.comments[0], { body: "Mine", lastEditedAt: "now" });
  hub.reopen(ticket);
  await assert.rejects(resume(made, "resume"), /Milestone 1 is still open/);
  assert.deepEqual([milestone.state, made.closes], ["OPEN", 1]);
});

test("a milestone merged with a part left out names that part on the issue of the next one, which its own issue then points to", async () => {
  const { hub, input, milestone, ticket, head } = await published();
  records.delete(branch + "/closing");
  state(milestone, "CLOSED", "COMPLETED");
  hub.comment(ticket, closureMark("aaaa", "m1", "merge", false, [{ repo: "platform", head }], "the cart"));
  const partial = replay();
  T3.agent = partial.agent(() => ({ outcome: "done", value: { done: false, title: "Cart", task: "Sell from a cart", note: "" } }));
  const { step } = T3;
  T3.step = fakeStep((name, options, body) => name === "loop-2/branch" ? Effect.fail(new Error("interrupted")) : step(name, options, body));
  await assert.rejects(partial.run(program.body({ ...input, program: "aaaa" }, { id: "partial" })), /interrupted/);
  const next = [...hub.issues.values()].find((i) => i.title === "Milestone 2: Cart");
  assert.match(next.body, new RegExp(`The milestone before it, ${ticket}, was built in part and left out: the cart\n`));
  assert.equal(plain(milestone.comments.at(-1).body), `🧩 The milestone after this one: ${next.url}\n\n<!-- t3 program aaaa m2 after -->`);
});
