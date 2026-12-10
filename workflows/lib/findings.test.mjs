// How a review's findings weigh: when a plan goes back to its architect, when the owner is asked about it and what its
// builders are left (lib/plan-review.mjs, lib/epic-plan.mjs, lib/program-architect.mjs), and what follows a review of a
// review loop (lib/findings.mjs), without T3: `node lib/findings.test.mjs`.
import assert from "node:assert/strict";
import "./test-runtime.mjs";

let sessions; // name of a session -> its result
let asked; // the questions the owner got
T3.agent = { try: (name) => Effect.sync(() => {
  assert.ok(name in sessions, `no session ${name} was expected`);
  return sessions[name];
}) };
// The reviews end before the keeper starts. The plan's steps see no topics of rules.
T3.wait = () => Effect.succeed({ value: null });
T3.signal = () => Effect.void;
T3.step = Object.assign(() => Effect.void, { try: () => Effect.succeed(done([])) });
const { planOf } = await import("./epic-plan.mjs");
const { architect } = await import("./program-architect.mjs");
const { afterReview } = await import("./findings.mjs");
const { reviewEntry } = await import("./review-loop-history.mjs");

const done = (value) => ({ outcome: "done", thread: "t", value });
const dead = { outcome: "failed", reason: "the provider is down" };
const review = (...findings) => done({ findings: findings.map(([weight, text, again = false]) => ({ weight, text, again })) });
const task = { title: "T", criteria: [], repos: [{ repo: "web", task: "build it", done: "it runs", rules: [] }], seams: [], root: "" };
const answer = { choice: "approve" };

// The plan of an epic by the results of its sessions: `{ plan, outline, questions }`.
const epic = async (results) => {
  sessions = results;
  asked = [];
  const owner = (what, text) => (asked.push({ what, text }), Effect.succeed({ value: answer }));
  const ctx = { input: { planReviewers: [{}, {}] }, run: { id: "r" }, id: "findings-test", prompts: { architect: "", "plan-review": "" }, places: { root: { path: "/r" } }, names: ["web"], about: () => "", owner, log: [] };
  const result = await planOf(ctx).run();
  return { ...result, log: ctx.log };
};
// A milestone's task, built by a review loop, likewise.
const milestone = (results) => {
  sessions = results;
  asked = [];
  const asking = (name, spec) => (asked.push({ what: spec.title, text: spec.data.question }), Effect.succeed({ value: answer }));
  return architect({ input: { goal: "g", epic: { planReviewers: [{}, {}] } }, run: { id: "findings-test" }, n: 1, headline: "h", setup: { loop: {}, repos: {} }, prompts: { milestone: "", "plan-review": "" }, where: "w", publish: () => Effect.succeed("\n\nthe pull requests"), asking, end: assert.fail }).run();
};

// What does not affect the work goes to the builders and the owner, and costs no session and no question.
let got = await epic({ "plan-1": done(task), "plan-1-review-1": review(["desirable", "a comma"]), "plan-1-review-2": review() });
assert.equal(asked.length, 0);
assert.match(got.plan.repos[0].task, /^build it\n\n.*a comma/s);
assert.match(got.outline, /a comma/);

// A blocking one costs a session; taken by the architect after the last review, it stops nothing.
const twice = { "plan-1": done(task), "plan-1-review-1": review(["blocking", "no seam"]), "plan-1-review-2": review(), "plan-2": done(task) };
await epic({ ...twice, "plan-2-review-1": review(["blocking", "no check"]), "plan-2-review-2": review(), "plan-3": done(task) });
assert.equal(asked.length, 0);
// Held by the last review again, or refused by the architect after it, it goes to the owner with the reply and the plan.
await epic({ ...twice, "plan-2-review-1": review(["blocking", "no seam", true], ["blocking", "no check"]), "plan-2-review-2": review(), "plan-3": done(task) });
assert.equal(asked.length, 1);
assert.match(asked[0].text, /no seam.*build it/s);
assert.ok(!asked[0].text.includes("no check"));
await epic({ ...twice, "plan-2-review-1": review(["blocking", "no check"]), "plan-2-review-2": review(), "plan-3": done({ ...task, replies: "it has one" }) });
assert.match(asked[0].text, /no check.*it has one.*build it/s);

// A review without a result is no review: it is said, and the run goes on, unless the architect refused what stood before.
got = await epic({ "plan-1": done(task), "plan-1-review-1": dead, "plan-1-review-2": dead });
assert.equal(asked.length, 0);
assert.match(got.log[0], /Review 1 of the plan did not take place.*the provider is down/);
assert.match(got.outline, /did not take place/);
await epic({ ...twice, "plan-2": done({ ...task, replies: "it has one" }), "plan-2-review-1": dead, "plan-2-review-2": dead });
assert.match(asked[0].text, /no seam.*it has one.*Review 2 of the plan did not take place/s);

// A milestone's task the same way: its task carries what is left, its note the reviewer that gave nothing.
const first = { done: false, title: "M", task: "the task", note: "n" };
let m = await milestone({ "milestone-1": done(first), "milestone-1-review-1": review(["desirable", "a comma"]), "milestone-1-review-2": dead });
assert.equal(asked.length, 0);
assert.match(m.task, /^the task\n\n.*a comma/s);
assert.match(m.note, /^n\n\n.*went without a reviewer.*reviewer 2: the provider is down/s);
const block = review(["blocking", "cannot be built", true]);
m = await milestone({ "milestone-1": done(first), "milestone-1-review-1": block, "milestone-1-review-2": review(), "milestone-2": done(first), "milestone-2-review-1": block, "milestone-2-review-2": review(), "milestone-3": done(first) });
assert.match(asked[0].text, /cannot be built.*the task.*the pull requests/s);
assert.equal(m.task, "the task");

// After a review of a round that does not pass: with nothing left that affects the work, no one is asked.
assert.equal(afterReview([], false, true), "take");
assert.equal(afterReview([], true, false), "take");
assert.equal(afterReview([], false, false), "more");
assert.equal(afterReview(["red"], false, true), "ask");
assert.equal(afterReview(["red"], true, true), "more");
assert.match(reviewEntry(3, { score: 8, findings: [{ weight: "desirable", text: "a comma" }], review: "" }), /^### Round 3, review: 8\/10\nBlocking:\n\(none\)\n\nDesirable:\n- a comma/);
console.log("ok");
