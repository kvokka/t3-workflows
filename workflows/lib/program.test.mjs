// That program.mjs and its modules load and build the workflow, the keys a program reads its milestones from
// and the branch each is built on (lib/program-keys.mjs), the quoting of a test's name for the shell (lib/program-stack.mjs)
// and whom a cancelled run tells, without T3: `node lib/program.test.mjs`.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { records } from "./test-runtime.mjs";

// The commands of a cancelled run: `gh` fails, as in a root that is not on GitHub, and `t3` exits `t3Code`.
const sent = [];
T3.runs = () => Effect.succeed([]);
let t3Code = 0;
mock.method(childProcess, "execFile", (file, args, _, done) => {
  if (file === "t3" && args[0] === "workflow") return done(null, JSON.stringify({ steps: [] }), "");
  if (file === "t3") sent.push(args);
  done(file === "gh" ? { code: 1 } : t3Code ? { code: t3Code } : null, "", "");
});
syncBuiltinESMExports();

const { attemptOf, branchOf } = await import("./program-keys.mjs");
const program = (await import("../program.mjs")).default;

const ended = (outcome, input = {}) => program.onEnd({ root: "/repo", goal: "g", ...input }, { id: "0f1e2d3c4b5a6978", outcome, reason: "why" }).run();
await ended("cancelled", { thread: "origin" });
assert.deepEqual(sent[0].slice(0, 3), ["thread", "send", "origin"]);
assert.match(sent[0][3], /was cancelled\n\nwhy[^]*"program": "0f1e2d3c"/);
await ended("cancelled");
await ended("stopped", { thread: "origin" });
assert.equal(sent.length, 1);
records.clear();
t3Code = 7;
await assert.rejects(ended("cancelled", { thread: "origin" }), /exited 7/);
assert.equal(records.get("cleanup/0f1e2d3c4b5a6978"), true);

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
