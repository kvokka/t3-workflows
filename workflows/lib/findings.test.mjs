// How a review's findings weigh: when a plan goes back to its architect, when the owner is asked about it and what its
// builders are left (lib/plan-review.mjs, lib/epic-plan.mjs, lib/program-architect.mjs), and what follows a review of a
// review loop (lib/findings.mjs), without T3: `node lib/findings.test.mjs`.
import assert from "node:assert/strict";
import "./test-runtime.mjs";

let sessions; // name of a session -> its result
let asked; // the questions the owner got
const models = {};
let briefs; // what sessions are told
T3.agent = { try: (name, options) => Effect.sync(() => {
  briefs[name] = options.brief;
  models[name] = options.model;
  assert.ok(name in sessions, `no session ${name} was expected`);
  return sessions[name];
}) };
// The reviews end before the keeper starts. The plan's steps see no topics of rules.
T3.wait = () => Effect.succeed({ value: null });
T3.signal = () => Effect.void;
T3.step.try = () => Effect.succeed({ outcome: "done", value: [] });
const { planOf } = await import("./epic-plan.mjs");
const { architect } = await import("./program-architect.mjs");
const { reviewEntry } = await import("./review-loop-history.mjs");

const done = (value) => ({ outcome: "done", thread: "t", value });
const dead = { outcome: "failed", reason: "the provider is down" };
const review = (...findings) => done({ findings: findings.map(([weight, text]) => ({ weight, text })) });
const task = { title: "T", criteria: ["works"], repos: [{ repo: "web", task: "build it", done: "it runs", rules: [] }], seams: [], root: "" };
const answer = { choice: "approve" };
const refused = (reason) => [{ dispute: "a check", risk: "it breaks", reason, cost: "a day" }];
const textOf = ({ facts, folded }) => [...facts, ...Object.values(folded)].join("\n");

// The plan of an epic by the results of its sessions: `{ plan, outline, questions }`.
const epic = async (results, input = {}) => {
  sessions = { "scout-web": done({ involved: true, digest: "web" }), ...results };
  asked = [];
  briefs = {};
  const owner = (question) => (asked.push(textOf(question)), Effect.succeed({ value: answer }));
  const ctx = {
    input, run: { id: "r" }, id: "findings-test",
    prompts: { scout: "", architect: "{{digests}}", "plan-review": "" },
    places: { root: { path: "/r" } }, repos: { web: { path: "/web" } }, inRepo: () => ({}),
    names: ["web"], about: () => "", owner, log: [],
  };
  const result = await planOf(ctx).run();
  return { ...result, log: ctx.log };
};
// A milestone's task, built by a review loop, likewise.
const milestone = (results) => {
  sessions = results;
  asked = [];
  briefs = {};
  const asking = (name, question) => (asked.push(textOf(question)), Effect.succeed({ value: answer }));
  return architect({ input: { goal: "g", epic: { planReviewers: [{}, {}] } }, run: { id: "findings-test" }, n: 1, headline: "h", setup: { loop: true, repos: {}, places: {} }, prompts: { milestone: "", "plan-review": "" }, where: "w", publish: () => Effect.succeed("\n\nthe pull requests"), asking, end: assert.fail }).run();
};

// An ambiguous plan goes back to the same architect before review or any work starts.
await epic({ "plan-1": done({ ...task, repos: [task.repos[0], task.repos[0]] }), "plan-2": done(task), "plan-2-review-1": review(), "plan-2-review-2": review() });
assert.match(briefs["plan-1"], /web/);
assert.match(briefs["plan-2"], /more than one task for web/);
assert.equal(briefs["plan-1-review-1"], undefined);

const { REVIEWER, CODER } = await import("./sessions.mjs");
assert.deepEqual([models["plan-2-review-1"], models["plan-2-review-2"]], [REVIEWER, CODER]);
await epic({ "plan-1": done(task) }, { planReviewers: [] });
const custom = { instanceId: "local", model: "review" };
await epic({ "plan-1": done(task), "plan-1-review-1": review() }, { planReviewers: [custom] });
assert.deepEqual(models["plan-1-review-1"], custom);

// What does not affect the work goes to the builders and the owner, and costs no session and no question.
let got = await epic({ "plan-1": done(task), "plan-1-review-1": review(["desirable", "a comma"]), "plan-1-review-2": review() });
assert.equal(asked.length, 0);
assert.match(got.plan.repos[0].task, /^build it\n\n.*a comma/s);
assert.match(got.outline, /a comma/);

// A blocking one costs a session; taken by the architect after the last review, it stops nothing, found twice or not.
const twice = { "plan-1": done(task), "plan-1-review-1": review(["blocking", "no seam"]), "plan-1-review-2": review(), "plan-2": done(task) };
await epic({ ...twice, "plan-2-review-1": review(["blocking", "no seam"], ["blocking", "no check"]), "plan-2-review-2": review(), "plan-3": done(task) });
assert.equal(asked.length, 0);
// Refused by the architect after it, it goes to the owner with the reply and the plan.
await epic({ ...twice, "plan-2-review-1": review(["blocking", "no check"]), "plan-2-review-2": review(), "plan-3": done({ ...task, replies: refused("it has one") }) });
assert.match(asked[0], /it breaks.*it has one.*a day.*no check.*build it/s);

// A review without a result is no review: it is said, and the run goes on, unless the architect refused what stood before.
got = await epic({ "plan-1": done(task), "plan-1-review-1": dead, "plan-1-review-2": dead });
assert.equal(asked.length, 0);
assert.match(got.log[0], /Review 1 of the plan did not take place.*the provider is down/);
assert.match(got.outline, /did not take place/);
await epic({ ...twice, "plan-2": done({ ...task, replies: refused("it has one") }), "plan-2-review-1": dead, "plan-2-review-2": dead });
assert.match(asked[0], /Review 2 of the plan did not take place.*it has one.*no seam/s);

// A milestone's task the same way: its task carries what is left, its note the reviewer that gave nothing.
const first = { done: false, title: "M", task: "the task", note: "n" };
let m = await milestone({ "milestone-1": done(first), "milestone-1-review-1": review(["desirable", "a comma"]), "milestone-1-review-2": dead });
assert.equal(asked.length, 0);
assert.match(m.task, /^the task\n\n.*a comma/s);
assert.match(m.note, /^n\n\n.*went without a reviewer.*reviewer 2: the provider is down/s);
const block = review(["blocking", "cannot be built"]);
m = await milestone({ "milestone-1": done(first), "milestone-1-review-1": block, "milestone-1-review-2": review(), "milestone-2": done(first), "milestone-2-review-1": block, "milestone-2-review-2": review(), "milestone-3": done({ ...first, replies: refused("it can") }) });
assert.match(asked[0], /it can.*cannot be built.*the task.*the pull requests/s);
assert.equal(m.task, "the task");

assert.match(reviewEntry(3, { score: 8, findings: [{ weight: "desirable", text: "a comma" }], review: "" }), /^### Round 3, review: 8\/10\nBlocking:\n\(none\)\n\nDesirable:\n- a comma/);
console.log("ok");
