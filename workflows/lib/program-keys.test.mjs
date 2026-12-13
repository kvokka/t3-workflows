// The order of a program's runs by their keys (lib/program-keys.mjs), without T3: `node lib/program-keys.test.mjs`.
import assert from "node:assert/strict";
import { fakeAgent, validate } from "./test-runtime.mjs";

const { milestoneResult, newestFirst, Payload } = await import("./program-keys.mjs");
const { UNREVIEWED } = await import("./plan-review.mjs");
const milestone = milestoneResult(true, UNREVIEWED);
assert.match(validate(Payload, { root: "/o/shop", goal: "Export", program: "ab.c" }), /Invalid program id/);

// The milestone decides, then the attempt, then the build after QA, however large the one after it is.
const order = ["p/m2", "p/m1.1000", "p/m1.2/qa1", "p/m1.2", "p/m1/qa100", "p/m1/qa99", "p/m1"];
assert.deepEqual(newestFirst([...order].reverse().map((key) => ({ key }))).map((r) => r.key), order);

const draft = { done: false, note: "" };
const plan = { ...draft, title: "Export", task: "Export CSV" };
const finish = { done: true, note: "Done", coverage: [{ criterion: "CSV", repo: "root", file: "guide", line: 1 }] };
for (const valid of [plan, { ...plan, title: "🐈".repeat(70) }, { ...draft, question: "Which format?" },
  { ...draft, stop: "Cancel" }, finish])
  assert.equal(validate(milestone, valid), true);
for (const invalid of [draft, { ...plan, title: "  " }, { ...plan, title: "🐈".repeat(71) }, { ...plan, task: "\t" },
  { ...draft, question: "  " }, { ...draft, question: "Ask?", stop: "Stop" }, { ...finish, question: "More?" },
  { ...plan, question: "Ask?" }, { ...finish, task: "do more" }, { ...finish, note: " " },
  { ...finish, coverage: undefined }, { ...finish, coverage: [] }, { ...plan, prdSource: "abc" }])
  assert.notEqual(validate(milestone, invalid), true);

const { architect } = await import("./program-architect.mjs");
T3.agent = fakeAgent(() => ({ outcome: "done", value: { ...plan, question: "  ", stop: " " } }));
const result = await architect({
  run: { id: "planner" }, input: { goal: "CSV", epic: { planReviewers: [] } },
  setup: { loop: true, places: {}, repos: {} }, prompts: { milestone: "" },
  publish: () => assert.fail("a blank question must not publish"),
  asking: () => assert.fail("a blank question must not reach the owner"),
}).run();
assert.equal(result.task, plan.task);
