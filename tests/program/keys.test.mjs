// The keys and results of a program: the order of its runs, and what a session of the architect may give.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { fakeAgent, fakeStep, validate } from "../support/runtime.mjs";

// The home of this test, so that no provider instance of the person who runs it counts.
after(sandbox("keys").cleanup);
const { milestoneResult, newestFirst, Payload } = await import("../../workflows/src/program/keys.mjs");
const { architect } = await import("../../workflows/src/program/architect.mjs");
const { UNREVIEWED } = await import("../../workflows/src/planning/review.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");
const milestone = milestoneResult(true, UNREVIEWED);
const draft = { done: false, note: "" };
const plan = { ...draft, title: "Export", task: "Export CSV" };
const finish = { done: true, note: "Done", coverage: [{ criterion: "CSV", repo: "platform", file: "guide", line: 1 }] };

test("a program id holds no dot", () => {
  assert.match(validate(Payload, { project: "/o/shop", goal: "Export", program: "ab.c" }), /Invalid program id/);
});

test("the milestone decides the order of runs, then the attempt, then the build after QA", () => {
  const order = ["p/m2", "p/m1.1000", "p/m1.2/qa1", "p/m1.2", "p/m1/qa100", "p/m1/qa99", "p/m1"];
  assert.deepEqual(newestFirst([...order].reverse().map((key) => ({ key }))).map((r) => r.key), order);
});

test("a milestone is a plan, a question, a stop or the end, and never two of them", () => {
  for (const valid of [plan, { ...plan, title: "🐈".repeat(70) }, { ...draft, question: "Which format?" },
    { ...draft, stop: "Cancel" }, finish])
    assert.equal(validate(milestone, valid), true);
  for (const invalid of [draft, { ...plan, title: "  " }, { ...plan, title: "🐈".repeat(71) }, { ...plan, task: "\t" },
    { ...draft, question: "  " }, { ...draft, question: "Ask?", stop: "Stop" }, { ...finish, question: "More?" },
    { ...plan, question: "Ask?" }, { ...finish, task: "do more" }, { ...finish, note: " " },
    { ...finish, coverage: undefined }, { ...finish, coverage: [] }, { ...plan, prdSource: "abc" }])
    assert.notEqual(validate(milestone, invalid), true);
});

test("a blank question or stop beside a plan reaches neither GitHub nor the owner", async () => {
  T3.agent = fakeAgent(() => ({ outcome: "done", value: { ...plan, question: "  ", stop: " " } }));
  // The program's issue holds no comment, and the project has a stand.
  const read = { heard: { comments: [], remaining: 0 }, stands: true, "milestone-1/laws": { outcome: "done", value: null }, "milestone-1/laws-after": { outcome: "done", value: null }, "milestone-1/checkout": { id: "" }, "milestone-1/left": { head: "h", branch: "program/p", dirty: 0 } };
  T3.step = fakeStep((name, _, body) => name in read ? Effect.succeed(read[name]) : body);
  const result = await architect({
    endIfClosed: () => Effect.void, run: { id: "planner" }, input: { project: "/o/shop", goal: "CSV", planReviewers: [] }, issue: "https://github.com/o/shop/issues/1",
    settings: settingsFrom("", "settings.toml"),
    setup: { loop: true, worktree: "/o/shop", heads: { platform: "h" }, places: {}, repos: {} }, prompts: { milestone: "" },
    publish: () => assert.fail("a blank question must not publish"),
    asking: () => assert.fail("a blank question must not reach the owner"),
  }).run();
  assert.equal(result.task, plan.task);
});
