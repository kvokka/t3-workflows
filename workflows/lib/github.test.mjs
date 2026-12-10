// What a run reads of an issue's comments (lib/github.mjs), without T3 or GitHub: `node lib/github.test.mjs`.
import assert from "node:assert/strict";

// The module only builds its schemas from T3's globals at import.
const any = new Proxy(function () {}, { get: () => any, apply: () => any });
Object.assign(globalThis, { Schema: any, Effect: any, T3: any, Option: any });
const { completed, fresh, marker } = await import("./github.mjs");

const c = (id, body, authorAssociation = "MEMBER", seen = false) => ({
  id,
  url: `https://github.com/o/r/issues/1#issuecomment-${id}`,
  body,
  authorAssociation,
  createdAt: `2026-01-0${id}`,
  author: { login: "owner" },
  reactionGroups: [
    { content: "THUMBS_UP", viewerHasReacted: true },
    { content: "EYES", viewerHasReacted: seen },
  ],
});
const read = fresh(
  [
    c(1, "read by an earlier run", "MEMBER", true),
    c(2, `a run's own report\n\n${marker("program", "abc", "m1", "report")}`),
    c(3, "a passer-by", "NONE"),
    c(4, " new, from the owner "),
    c(5, "x".repeat(9000), "OWNER"),
  ],
  20,
);
assert.deepEqual(read.map((r) => r.id), [4, 5]);
assert.equal(read[0].body, "new, from the owner");
// A long one is cut, and says so and how to read it whole.
assert.match(read[1].body, /^x{4000}\n\n\(.* 4000 of its 9000 characters.*gh issue view 'https:\/\/github\.com\/o\/r\/issues\/1#issuecomment-5'/);
// Only the last `limit` of them.
assert.deepEqual(fresh([c(1, "a"), c(2, "b"), c(3, "c")], 2).map((r) => r.id), [2, 3]);
// The issues a program's pull request closes: merged milestones and their repositories' issues, nothing dropped or open.
const i = (url, stateReason, subs = []) => ({ url, stateReason, subIssues: { nodes: subs } });
assert.deepEqual(
  completed([
    i("m1", "COMPLETED", [i("m1-api", "COMPLETED"), i("m1-old", "NOT_PLANNED")]),
    i("m2", "NOT_PLANNED", [i("m2-api", "NOT_PLANNED")]),
    i("m3", null, [i("m3-api", null)]),
  ]),
  ["m1", "m1-api"],
);
console.log("ok");
