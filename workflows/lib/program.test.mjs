// That program.mjs and its modules load and build the workflow, the keys a program reads its milestones from
// and the branch each is built on (lib/program-keys.mjs), the quoting of a test's name for the shell (lib/program-stack.mjs)
// and whom a cancelled run tells, without T3: `node lib/program.test.mjs`.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { records } from "./test-runtime.mjs";

// A cancelled run in a root that is not on GitHub.
T3.runs = () => Effect.succeed([]);
mock.method(childProcess, "execFile", (file, args, _, done) => {
  if (file === "t3" && args[0] === "workflow") return done(null, JSON.stringify({ steps: [] }), "");
  assert.notEqual(file, "t3");
  done(file === "gh" ? { code: 1 } : null, "", "");
});
syncBuiltinESMExports();

const { attemptOf, branchOf } = await import("./program-keys.mjs");
const program = (await import("../program.mjs")).default;

const ended = (outcome, input = {}) => program.onEnd({ root: "/repo", goal: "g", ...input }, { id: "0f1e2d3c4b5a6978", outcome, reason: "why" }).run();
await ended("cancelled", { thread: "origin" });
const key = "notifications/origin/0f1e2d3c4b5a6978/cancelled";
assert.match(records.get(key), /was cancelled\n\nwhy[^]*"program": "0f1e2d3c"/);
await ended("cancelled", { thread: "origin" });
await ended("cancelled");
await ended("stopped", { thread: "other" });
assert.deepEqual([...records.keys()].filter((k) => k.startsWith("notifications/")), [key]);
assert.equal(records.get("cancellation/0f1e2d3c4b5a6978"), "idle");

assert.deepEqual(attemptOf("a1b2c3d4/m19"), { n: 19, attempt: 1, qa: 0 });
assert.deepEqual(attemptOf("a1b2c3d4/m19.2"), { n: 19, attempt: 2, qa: 0 });
assert.deepEqual(attemptOf("a1b2c3d4/m19.2/qa1"), { n: 19, attempt: 2, qa: 1 });
assert.deepEqual(attemptOf("a1b2c3d4/m7.12"), { n: 7, attempt: 12, qa: 0 });
assert.throws(() => attemptOf("a1b2c3d4/loop/root"));
const built = (workflow, key) => branchOf({ workflow, id: "0f1e2d3c4b5a6978", key });
assert.equal(built("epic", "p/m19"), "epic/0f1e2d3c");
assert.equal(built("review-loop", "p/m19"), "milestone/p-m19");
assert.equal(built("review-loop", "p/m19.2/qa1"), "milestone/p-m19-2");
const { quoted } = await import("./program-stack.mjs");
assert.equal(quoted("deploy_gcp"), "'deploy_gcp'");
assert.equal(quoted("a'; rm -rf ~ #"), `'a'\\''; rm -rf ~ #'`);
console.log("ok");
