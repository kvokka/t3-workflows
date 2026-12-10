// How a review's findings weigh: when a plan goes back to its architect, when the owner is asked about it and what its
// builders are left (lib/plan-review.mjs, lib/epic-plan.mjs, lib/program-architect.mjs), and what follows a review of a
// review loop (lib/findings.mjs), without T3: `node lib/findings.test.mjs`.
import assert from "node:assert/strict";

// An effect here is run where it is yielded: `gen` runs its body to the end, and everything else is a plain value.
const effect = (run) => ({ run, *[Symbol.iterator]() { return run(); } });
const any = new Proxy(function () {}, { get: () => any, apply: () => any });
let sessions; // name of a session -> its result
let asked; // the questions the owner got
const agent = (name) =>
  effect(() => {
    assert.ok(name in sessions, `no session ${name} was expected`);
    return sessions[name];
  });
Object.assign(globalThis, {
  Schema: any,
  Option: { isSome: (o) => o !== null },
  // What a step would do is not run: its result is given below.
  Effect: new Proxy(
    { gen: (body) => effect(() => body().next().value), all: (all) => effect(() => all.map((e) => e.run())), tap: (e) => e },
    { get: (known, name) => known[name] ?? (() => effect(() => {})) },
  ),
  T3: {
    step: Object.assign(() => effect(() => []), { try: () => effect(() => done([])) }),
    agent: { try: agent },
    wait: () => effect(() => null),
    signal: () => effect(() => {}),
  },
});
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
const epic = (results, input = {}) => {
  sessions = results;
  asked = [];
  const owner = (what, text) => (asked.push({ what, text }), effect(() => ({ value: answer })));
  const ctx = { input: { planReviewers: [{}, {}], ...input }, run: { id: "r" }, id: "findings-test", prompts: { architect: "", "plan-review": "" }, places: { root: { path: "/r" } }, names: ["web"], about: () => "", owner, log: [] };
  return { ...planOf(ctx).run(), log: ctx.log };
};
// A milestone's task, built by a review loop, likewise.
const milestone = (results) => {
  sessions = results;
  asked = [];
  const asking = (name, spec) => (asked.push({ what: spec.title, text: spec.data.question }), effect(() => ({ value: answer })));
  return architect({ input: { goal: "g", epic: { planReviewers: [{}, {}] } }, run: { id: "findings-test" }, n: 1, headline: "h", setup: { loop: {}, repos: {} }, prompts: { milestone: "", "plan-review": "" }, where: "w", publish: () => effect(() => "\n\nthe pull requests"), asking, end: assert.fail }).run();
};

// What does not affect the work goes to the builders and the owner, and costs no session and no question.
let got = epic({ "plan-1": done(task), "plan-1-review-1": review(["desirable", "a comma"]), "plan-1-review-2": review() });
assert.equal(asked.length, 0);
assert.match(got.plan.repos[0].task, /^build it\n\n.*a comma/s);
assert.match(got.outline, /a comma/);

// A blocking one costs a session; taken by the architect after the last review, it stops nothing.
const twice = { "plan-1": done(task), "plan-1-review-1": review(["blocking", "no seam"]), "plan-1-review-2": review(), "plan-2": done(task) };
epic({ ...twice, "plan-2-review-1": review(["blocking", "no check"]), "plan-2-review-2": review(), "plan-3": done(task) });
assert.equal(asked.length, 0);
// Held by the last review again, or refused by the architect after it, it goes to the owner with the reply and the plan.
epic({ ...twice, "plan-2-review-1": review(["blocking", "no seam", true], ["blocking", "no check"]), "plan-2-review-2": review(), "plan-3": done(task) });
assert.equal(asked.length, 1);
assert.match(asked[0].text, /no seam.*build it/s);
assert.ok(!asked[0].text.includes("no check"));
epic({ ...twice, "plan-2-review-1": review(["blocking", "no check"]), "plan-2-review-2": review(), "plan-3": done({ ...task, replies: "it has one" }) });
assert.match(asked[0].text, /no check.*it has one.*build it/s);

// A review without a result is no review: it is said, and the run goes on, unless the architect refused what stood before.
got = epic({ "plan-1": done(task), "plan-1-review-1": dead, "plan-1-review-2": dead });
assert.equal(asked.length, 0);
assert.match(got.log[0], /Review 1 of the plan did not take place.*the provider is down/);
assert.match(got.outline, /did not take place/);
got = epic({ ...twice, "plan-2": done({ ...task, replies: "it has one" }), "plan-2-review-1": dead, "plan-2-review-2": dead });
assert.match(asked[0].text, /no seam.*it has one.*Review 2 of the plan did not take place/s);

// A milestone's task the same way: its task carries what is left, its note the reviewer that gave nothing.
const first = { done: false, title: "M", task: "the task", note: "n" };
let m = milestone({ "milestone-1": done(first), "milestone-1-review-1": review(["desirable", "a comma"]), "milestone-1-review-2": dead });
assert.equal(asked.length, 0);
assert.match(m.task, /^the task\n\n.*a comma/s);
assert.match(m.note, /^n\n\n.*went without a reviewer.*reviewer 2: the provider is down/s);
const block = review(["blocking", "cannot be built", true]);
m = milestone({ "milestone-1": done(first), "milestone-1-review-1": block, "milestone-1-review-2": review(), "milestone-2": done(first), "milestone-2-review-1": block, "milestone-2-review-2": review(), "milestone-3": done(first) });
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
