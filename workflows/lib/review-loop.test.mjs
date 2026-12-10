// That an answer of the owner reaches a coder of the same run (review-loop.mjs), what a session of it is shown of the
// history, and the refusal of a brief too large (persist.mjs), without T3: `node lib/review-loop.test.mjs`.
import assert from "node:assert/strict";
import "./test-runtime.mjs";

const briefs = {}; // name of a session -> its brief
const owner = [{ value: { choice: "answer", reason: "paint it blue" } }, null]; // the second question is withdrawn
const blocked = { status: "blocked", question: "Which colour?", report: "", til: [] };
const sessions = {
  "coder-1": blocked,
  "coder-2": blocked,
  "coder-3": { status: "done", report: "", til: [] },
  "reviewer-3": { score: 5, findings: [{ weight: "blocking", text: "a bug" }], review: "" },
  summary: "the summary",
};
const steps = {
  setup: { outcome: "done", value: { base: "b", branch: "main", worktree: "/repo" } },
  budgets: { outcome: "done", value: { ci: 300, test: 20 } },
  til: { reports: [], facts: [], keys: [] },
  faq: [],
  "ci-3": { code: 0, seconds: 1, head: "h", dirty: 0, log: "ci.log", excerpt: "", previous: [] },
  "tree-3": { head: "h", dirty: 0 },
  "end-tree": { head: "h", dirty: 0 },
};
const { step } = T3;
T3.step = (name, options, body) => (name in steps ? Effect.succeed(steps[name]) : step(name, options, body));
T3.step.try = step.try;
T3.store.transaction = (body) => body;
T3.ask = () => Effect.sync(() => owner.shift());
T3.stop = (reason) => Effect.succeed(reason);
T3.agent = { try: (name, { brief }) => Effect.sync(() => {
  assert.ok(name in sessions, `no session ${name} was expected`);
  briefs[name] = brief;
  return { outcome: "done", value: sessions[name] };
}) };
const loop = (await import("../review-loop.mjs")).default;

// An answer counts as a round; one in the last round, given or withdrawn, is followed by one round more.
const ended = await loop.body({ project: "/repo", task: "paint it", ci: "true", rounds: 2 }, { id: "loop-test" }).run();
assert.deepEqual(Object.keys(briefs), ["coder-1", "coder-2", "coder-3", "reviewer-3", "summary"]);
assert.match(briefs["coder-2"], /round 2 of 2.*paint it blue/s);
assert.match(briefs["coder-3"], /round 3 of 3.*paint it blue.*the owner left it unanswered: decide it yourself/s);
assert.match(ended, /^not passed by round 3/);

const { sinceReview } = await import("./review-loop-history.mjs");
const { tooLarge } = await import("./persist.mjs");

const history = [
  "### Round 1, coder: done\nr1",
  "### Round 1, review: 8/10, continue\nfix x",
  "### Round 2, coder: partial\nr2",
  "### Round 3, coder: done\nr3",
];
assert.equal(sinceReview(history), history.slice(1).join("\n\n"));
assert.equal(sinceReview(history.slice(0, 2)), history[1]);
assert.equal(sinceReview(history.slice(0, 1)), history[0]);
assert.equal(sinceReview([]), "(none yet)");

assert.ok(tooLarge("the agent could not be started: Could not start the thread: Message exceeds 120,000 characters after expanding quotes (it has 120,446). Shorten it and try again."));
assert.ok(!tooLarge("the agent timed out"));
assert.ok(!tooLarge(undefined));
