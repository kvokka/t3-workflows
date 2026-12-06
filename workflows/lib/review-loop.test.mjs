// What a session of review-loop.mjs is shown of the history, and the refusal of a brief too large (persist.mjs),
// without T3: `node lib/review-loop.test.mjs`.
import assert from "node:assert/strict";

// The modules only build their schemas and their workflow from T3's globals at import.
const any = new Proxy(function () {}, { get: () => any, apply: () => any });
Object.assign(globalThis, { Schema: any, Effect: any, T3: any, Option: any });
const { lastOf } = await import("../review-loop.mjs");
const { tooLarge } = await import("./persist.mjs");

const history = [
  "### Round 1, coder: done\nr1",
  "### Round 1, review: 8/10, continue\nfix x",
  "### Round 2, coder: partial\nr2",
  "### Round 3, coder: done\nr3",
];
assert.equal(lastOf(history, ["review"]), history[1]);
assert.equal(lastOf(history, ["review", "coder"]), `${history[1]}\n\n${history[3]}`);
assert.equal(lastOf(history.slice(0, 1), ["review"]), "(none yet)");
assert.equal(lastOf([], ["review", "coder"]), "(none yet)");

assert.ok(tooLarge("the agent could not be started: Could not start the thread: Message exceeds 120,000 characters after expanding quotes (it has 120,446). Shorten it and try again."));
assert.ok(!tooLarge("the agent timed out"));
assert.ok(!tooLarge(undefined));
